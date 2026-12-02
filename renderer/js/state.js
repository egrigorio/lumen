// Estado do app no renderer: fonte de verdade dos dados de estudo. Cada mutação
// emite 'change' e agenda o salvamento no processo principal.
import { dayKey, uid, debounce, baseName, stripExt } from './dom.js';
import { newSrs, schedule, isDue } from './lib/srs.js';
import { hashKey } from './lib/cards-parser.js';
import { getMode, modeHasFeature } from './lib/modes.js';
import { getAccentPreset, getFontSizePreset, getReadingSizePreset, isViewFlagEnabled, DEFAULT_VIEWS } from './lib/preferences.js';
import { aggregateTopicStats } from './lib/quiz-metrics.js';

const api = window.lumen;
const listeners = new Map();

export const state = {
  data: null,
  index: [], // caminhos relativos de todos os arquivos visíveis do vault
  ai: { available: false, provider: 'agy', providers: { agy: false, claude: false, opencode: false } },
};

// Paleta categórica validada (claro/escuro definidos em CSS); a ordem é fixa e a cor segue a cadeira.
export const SUBJECT_COLORS = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => `var(--series-${n})`);
const SUBJECT_EMOJI = ['📘', '📙', '📗', '📕', '📓', '📔', '📒', '📚'];

export function on(event, fn) {
  if (!listeners.has(event)) listeners.set(event, new Set());
  listeners.get(event).add(fn);
  return () => listeners.get(event).delete(fn);
}

export function emit(event, payload) {
  for (const fn of listeners.get(event) || []) {
    try { fn(payload); } catch (err) { console.error(`[${event}]`, err); }
  }
}

const persist = debounce(() => api.data.save(state.data).catch((e) => console.error(e)), 300);

export function commit(what = 'data') {
  persist();
  emit('change', what);
}

export async function init() {
  state.data = await api.data.load();
  state.ai = await api.ai.status().catch(() => ({ available: false }));
  applyAppearance(state.data.settings);
  window.addEventListener('beforeunload', () => { persist.cancel(); api.data.saveSync(state.data); });
  await refreshIndex();
}

export async function refreshIndex() {
  if (!state.data.settings.vaultPath) { state.index = []; emit('index'); return; }
  try { state.index = await api.vault.index(); } catch { state.index = []; }
  emit('index');
}

// ---------- Modos e Espaços ----------
export function spaces(modeId = null) {
  const list = Array.isArray(state.data?.spaces) ? state.data.spaces : [];
  return modeId ? list.filter((s) => s.mode === modeId) : list;
}

export function activeSpace() {
  const id = state.data?.activeSpaceId;
  if (!id) return null;
  return spaces().find((s) => s.id === id) || null;
}

export function activeMode() {
  return getMode(activeSpace()?.mode || 'study');
}

export function hasFeature(name) {
  return modeHasFeature(activeMode(), name);
}

export function addSpace({ mode = 'study', name, path }) {
  const now = Date.now();
  const m = getMode(mode);
  const space = {
    id: uid(),
    mode: m.id,
    name: (name && name.trim()) || baseName(path) || m.label,
    path,
    createdAt: now,
    lastOpenedAt: now,
  };
  if (!Array.isArray(state.data.spaces)) state.data.spaces = [];
  state.data.spaces.push(space);
  commit('spaces');
  return space;
}

export function updateSpace(id, patch) {
  const s = spaces().find((x) => x.id === id);
  if (!s) return null;
  Object.assign(s, patch);
  if (state.data.activeSpaceId === id && patch.path) {
    state.data.settings.vaultPath = patch.path;
  }
  commit('spaces');
  return s;
}

export function removeSpace(id) {
  state.data.spaces = spaces().filter((s) => s.id !== id);
  if (state.data.activeSpaceId === id) {
    // Sem espaço ativo, sem pasta: o índice e o watcher não ficam numa pasta que não é o espaço aberto.
    state.data.activeSpaceId = null;
    state.data.settings.vaultPath = null;
  }
  commit('spaces');
}

export async function setActiveSpace(id) {
  const s = id ? spaces().find((x) => x.id === id) || null : null;
  state.data.activeSpaceId = s ? s.id : null;
  if (s) {
    s.lastOpenedAt = Date.now();
    state.data.settings.vaultPath = s.path;
  }
  persist.cancel();
  await api.data.save(state.data);
  emit('change', 'spaces');
  return s;
}

// ---------- Dados de estudo por espaço ----------
// Cartões, quizzes, revisões, tentativas e metadados de arquivo pertencem a um espaço. Os antigos
// (sem spaceId, de antes dos espaços) são do espaço migrado da pasta de estudo única ('study-default').
// XP, sequência, conquistas e tempo por dia continuam globais: são do usuário, não da pasta.
export const DEFAULT_SPACE = 'study-default';
export const currentSpaceId = () => state.data?.activeSpaceId || DEFAULT_SPACE;
export const inSpace = (item, spaceId = currentSpaceId()) => (item?.spaceId || DEFAULT_SPACE) === spaceId;
export const spaceCards = () => state.data.cards.filter((c) => inSpace(c));
export const spaceQuizzes = () => state.data.quizzes.filter((q) => inSpace(q));
export const spaceReviews = () => state.data.reviews.filter((r) => inSpace(r));
export const spaceQuizAttempts = () => state.data.quizAttempts.filter((a) => inSpace(a));

// fileMeta é indexado por caminho relativo; caminhos iguais em espaços diferentes não podem se misturar
// (estado de estudo, tempo e, principalmente, a aprovação "Editar o original"). O espaço migrado e os
// arquivos externos (caminho absoluto) usam o caminho puro, compatível com os dados de antes dos espaços.
const META_SEP = '::';
function metaKey(path, spaceId = currentSpaceId()) {
  return spaceId === DEFAULT_SPACE || String(path).startsWith('/') ? path : `${spaceId}${META_SEP}${path}`;
}
function metaEntries(spaceId = currentSpaceId()) {
  const prefix = `${spaceId}${META_SEP}`;
  const out = [];
  for (const [k, m] of Object.entries(state.data.fileMeta)) {
    if (k.startsWith('/')) continue;
    if (spaceId === DEFAULT_SPACE) { if (!k.includes(META_SEP)) out.push([k, m]); }
    else if (k.startsWith(prefix)) out.push([k.slice(prefix.length), m]);
  }
  return out;
}

// ---------- Cadeiras ----------
export const subjectOf = (path) => (path && !path.startsWith('/') && path.includes('/') ? path.slice(0, path.indexOf('/')) : null);

let subjectIds = [];
export function setSubjectIds(ids) { subjectIds = ids; }
export function getSubjectIds() { return subjectIds; }

export function subject(id) {
  const meta = state.data.settings.subjects[id] || {};
  const i = Math.max(0, subjectIds.indexOf(id));
  return {
    id,
    name: meta.name || id,
    emoji: meta.emoji || SUBJECT_EMOJI[i % SUBJECT_EMOJI.length],
    color: meta.color || SUBJECT_COLORS[i % SUBJECT_COLORS.length],
  };
}

export function updateSubject(id, patch) {
  const s = state.data.settings.subjects;
  s[id] = { ...(s[id] || {}), ...patch };
  commit('settings');
}

export function applyAppearance(settings = state.data?.settings) {
  if (!settings || typeof document === 'undefined') return;
  const root = document.documentElement;
  const accent = getAccentPreset(settings.accentColor);
  const uiFont = getFontSizePreset(settings.fontSize);
  const mdFont = getReadingSizePreset(settings.readingFontSize);

  if (accent.id === 'blue') root.removeAttribute('data-accent');
  else root.setAttribute('data-accent', accent.id);

  root.style.setProperty('--ui-font-size', `${uiFont.px}px`);
  root.style.setProperty('--md-font-size', `${mdFont.px}px`);

  const meta = document.querySelector('meta[name="color-scheme"]');
  if (meta) {
    meta.content = settings.theme === 'dark' ? 'dark' : settings.theme === 'light' ? 'light' : 'light dark';
  }
}

export function isViewEnabled(key) {
  return isViewFlagEnabled(state.data?.settings, key);
}

export function updateViewSetting(key, enabled) {
  const cur = state.data.settings.views || { ...DEFAULT_VIEWS };
  state.data.settings.views = { ...DEFAULT_VIEWS, ...cur, [key]: Boolean(enabled) };
  commit('settings');
}

export async function refreshAiStatus() {
  state.ai = await api.ai.status().catch(() => ({ available: false, provider: 'agy', providers: { agy: false, claude: false, opencode: false } }));
  emit('change', 'settings');
  return state.ai;
}

export function updateSettings(patch) {
  const providerChanged = Object.prototype.hasOwnProperty.call(patch, 'aiProvider')
    && patch.aiProvider !== state.data.settings.aiProvider;
  Object.assign(state.data.settings, patch);
  applyAppearance(state.data.settings);
  if (providerChanged) {
    persist.cancel();
    api.data.save(state.data)
      .then(() => refreshAiStatus())
      .catch((e) => console.error(e));
    emit('change', 'settings');
    return;
  }
  commit('settings');
}

// ---------- Dias, XP, sequência ----------
function day(key = dayKey()) {
  const days = state.data.days;
  if (!days[key]) days[key] = { xp: 0, seconds: 0, reviews: 0, correct: 0, quizQ: 0, quizCorrect: 0, bySubject: {} };
  return days[key];
}

export const today = () => state.data.days[dayKey()] || { xp: 0, seconds: 0, reviews: 0, correct: 0, quizQ: 0, quizCorrect: 0, bySubject: {} };

export function totalXp() {
  let xp = 0;
  for (const d of Object.values(state.data.days)) xp += d.xp || 0;
  return xp;
}

// Nível L exige 50·L·(L+1) XP acumulados: 100, 300, 600, 1000…
export function levelInfo(xp = totalXp()) {
  let level = 0;
  while (50 * (level + 1) * (level + 2) <= xp) level++;
  const floor = 50 * level * (level + 1);
  const ceil = 50 * (level + 1) * (level + 2);
  return { level: level + 1, xp, into: xp - floor, span: ceil - floor, progress: (xp - floor) / (ceil - floor) };
}

export function streak() {
  const days = state.data.days;
  const active = (k) => (days[k]?.xp || 0) > 0;
  const d = new Date();
  const todayActive = active(dayKey(d));
  if (!todayActive) d.setDate(d.getDate() - 1);
  let count = 0;
  while (active(dayKey(d))) { count++; d.setDate(d.getDate() - 1); }
  let best = 0;
  let run = 0;
  let prev = null;
  for (const k of Object.keys(days).sort()) {
    if (!active(k)) continue;
    const t = new Date(`${k}T12:00:00`).getTime();
    run = prev && Math.round((t - prev) / 86400000) === 1 ? run + 1 : 1;
    best = Math.max(best, run);
    prev = t;
  }
  return { count, todayActive, best: Math.max(best, count) };
}

function awardXp(amount) {
  const before = levelInfo().level;
  const d = day();
  const goal = state.data.settings.dailyGoalXp;
  const wasBelow = d.xp < goal;
  d.xp += amount;
  if (wasBelow && d.xp >= goal) emit('celebrate', { kind: 'goal' });
  const after = levelInfo().level;
  if (after > before) emit('celebrate', { kind: 'level', level: after });
  checkAchievements();
}

export const ACHIEVEMENTS = [
  { id: 'first-review', icon: 'cards', name: 'Primeiro cartão', desc: 'Revise o seu primeiro flashcard', test: (s) => s.reviews >= 1 },
  { id: 'reviews-100', icon: 'layers', name: 'Centena', desc: '100 revisões feitas', test: (s) => s.reviews >= 100 },
  { id: 'reviews-1000', icon: 'brain', name: 'Memória de elefante', desc: '1000 revisões feitas', test: (s) => s.reviews >= 1000 },
  { id: 'streak-3', icon: 'flame', name: 'Aquecendo', desc: '3 dias seguidos', test: (s) => s.streak >= 3 },
  { id: 'streak-7', icon: 'flame', name: 'Semana perfeita', desc: '7 dias seguidos', test: (s) => s.streak >= 7 },
  { id: 'streak-30', icon: 'trophy', name: 'Imparável', desc: '30 dias seguidos', test: (s) => s.streak >= 30 },
  { id: 'quiz-first', icon: 'quiz', name: 'Posto à prova', desc: 'Termine um quiz', test: (s) => s.quizzes >= 1 },
  { id: 'quiz-perfect', icon: 'star', name: 'Nota máxima', desc: '100% em um quiz com 5+ perguntas', test: (s) => s.perfect },
  { id: 'hours-10', icon: 'clock', name: 'Dez horas', desc: '10 horas de estudo registradas', test: (s) => s.seconds >= 36000 },
  { id: 'cards-50', icon: 'sparkles', name: 'Colecionador', desc: '50 flashcards criados', test: (s) => s.cards >= 50 },
  { id: 'level-5', icon: 'bolt', name: 'Nível 5', desc: 'Chegue ao nível 5', test: (s) => s.level >= 5 },
];

function checkAchievements() {
  const d = state.data;
  const snapshot = {
    reviews: d.reviews.length,
    streak: streak().count,
    quizzes: d.quizAttempts.length,
    perfect: d.quizAttempts.some((a) => a.total >= 5 && a.score === a.total),
    seconds: Object.values(d.days).reduce((n, x) => n + (x.seconds || 0), 0),
    cards: d.cards.length,
    level: levelInfo().level,
  };
  for (const a of ACHIEVEMENTS) {
    if (!d.achievements[a.id] && a.test(snapshot)) {
      d.achievements[a.id] = Date.now();
      emit('celebrate', { kind: 'achievement', achievement: a });
    }
  }
}

// ---------- Tempo de estudo ----------
export function addStudySeconds(seconds, { path = null, subjectId = null } = {}) {
  const d = day();
  const minutesBefore = Math.floor(d.seconds / 60);
  d.seconds += seconds;
  const sid = subjectId || subjectOf(path);
  if (sid) d.bySubject[sid] = (d.bySubject[sid] || 0) + seconds;
  if (path) {
    const meta = fileMeta(path, true);
    meta.seconds = (meta.seconds || 0) + seconds;
  }
  const gained = Math.floor(d.seconds / 60) - minutesBefore;
  if (gained > 0) awardXp(gained);
  commit('time');
}

// ---------- Metadados de arquivos ----------
export function fileMeta(path, create = false) {
  const all = state.data.fileMeta;
  const key = metaKey(path);
  if (!all[key] && create) all[key] = {};
  return all[key] || {};
}

export function setFileMeta(path, patch) {
  Object.assign(fileMeta(path, true), patch);
  commit('fileMeta');
}

export function touchFile(path) {
  fileMeta(path, true).lastOpened = Date.now();
  commit('fileMeta');
}

export function recentFiles(limit = 8) {
  const known = new Set(state.index);
  return metaEntries()
    .filter(([p, m]) => m.lastOpened && (known.size === 0 || known.has(p)))
    .sort((a, b) => b[1].lastOpened - a[1].lastOpened)
    .slice(0, limit)
    .map(([p]) => p);
}

// Arquivo renomeado: move tudo o que é indexado por caminho (metadados, cartões, quizzes) para o novo.
export function movePath(from, to) {
  const meta = state.data.fileMeta;
  const kFrom = metaKey(from);
  const kTo = metaKey(to);
  if (meta[kFrom]) { meta[kTo] = { ...meta[kFrom], ...(meta[kTo] || {}) }; delete meta[kFrom]; }
  for (const list of [spaceCards(), spaceQuizzes()]) {
    for (const item of list) {
      if (item.source === from) item.source = to;
      if (item.file === from) item.file = to;
    }
  }
  commit('fileMeta');
  commit('cards');
  commit('quizzes');
}

// ---------- Flashcards ----------
export const topicOf = (card) => card.topic || (card.source ? stripExt(baseName(card.source)) : 'Geral');

export function addCards(cards, { subjectId, source = null, origin = 'manual' }) {
  const now = Date.now();
  const existing = new Set(spaceCards().filter((c) => c.subject === subjectId).map((c) => c.key));
  let added = 0;
  for (const c of cards) {
    const type = c.type || 'basic';
    const key = c.key || hashKey(`${type}|${c.front}`);
    if (existing.has(key)) continue;
    existing.add(key);
    state.data.cards.push({
      id: uid(), key, spaceId: currentSpaceId(), subject: subjectId, source, origin, type,
      front: c.front, back: c.back, topic: c.topic || '', created: now, srs: newSrs(now),
    });
    added++;
  }
  if (added) { checkAchievements(); commit('cards'); }
  return added;
}

export function updateCard(id, patch) {
  const card = state.data.cards.find((c) => c.id === id);
  if (!card) return;
  Object.assign(card, patch);
  if (patch.front) card.key = hashKey(`${card.type}|${card.front}`);
  commit('cards');
}

export function deleteCards(ids) {
  const set = new Set(ids);
  state.data.cards = state.data.cards.filter((c) => !set.has(c.id));
  commit('cards');
}

// Sincroniza os cartões escritos em uma nota (Q:/A:, ::, ==cloze==) preservando o agendamento dos que já existiam.
export function syncNoteCards(path, parsed) {
  const subjectId = subjectOf(path) || '_';
  const mine = spaceCards().filter((c) => c.origin === 'note' && c.source === path);
  const byKey = new Map(mine.map((c) => [c.key, c]));
  const keep = new Set();
  let added = 0;
  let changed = false;
  const now = Date.now();
  for (const p of parsed) {
    keep.add(p.key);
    const current = byKey.get(p.key);
    if (current) {
      if (current.back !== p.back || current.topic !== p.topic) { current.back = p.back; current.topic = p.topic; changed = true; }
    } else {
      state.data.cards.push({ id: uid(), key: p.key, spaceId: currentSpaceId(), subject: subjectId, source: path, origin: 'note', type: p.type,
        front: p.front, back: p.back, topic: p.topic, created: now, srs: newSrs(now) });
      added++;
    }
  }
  const removed = mine.filter((c) => !keep.has(c.key));
  if (removed.length) {
    const gone = new Set(removed.map((c) => c.id));
    state.data.cards = state.data.cards.filter((c) => !gone.has(c.id));
  }
  if (added || removed.length || changed) commit('cards');
  return { added, removed: removed.length };
}

// Cartões vindos de um conjunto JSON (<cadeira>/lumen/*.flashcards.json). O arquivo é o dono:
// o que sai do arquivo sai do baralho; o agendamento dos que continuam é preservado.
export function syncFileCards(file, { subjectId, source = null, cards }) {
  const spaceId = currentSpaceId();
  const mine = state.data.cards.filter((c) => c.origin === 'file' && c.file === file && inSpace(c, spaceId));
  const byKey = new Map(mine.map((c) => [c.key, c]));
  const foreign = new Set(state.data.cards.filter((c) => c.subject === subjectId && inSpace(c, spaceId) && !(c.origin === 'file' && c.file === file)).map((c) => c.key));
  const keep = new Set();
  const now = Date.now();
  let added = 0;
  let changed = false;
  for (const p of cards) {
    const key = hashKey(`basic|${p.front}`);
    if (keep.has(key)) continue;
    keep.add(key);
    const current = byKey.get(key);
    if (current) {
      if (current.back !== p.back || current.topic !== p.topic || current.source !== (source || file) || current.subject !== subjectId || current.spaceId !== spaceId) {
        Object.assign(current, { back: p.back, topic: p.topic, source: source || file, subject: subjectId, spaceId });
        changed = true;
      }
    } else if (!foreign.has(key)) {
      state.data.cards.push({ id: uid(), key, spaceId, subject: subjectId, source: source || file, file, origin: 'file', type: 'basic',
        front: p.front, back: p.back, topic: p.topic, created: now, srs: newSrs(now) });
      added++;
    }
  }
  const gone = new Set(mine.filter((c) => !keep.has(c.key)).map((c) => c.id));
  if (gone.size) state.data.cards = state.data.cards.filter((c) => !gone.has(c.id));
  if (added || gone.size || changed) { checkAchievements(); commit('cards'); }
  return { added, removed: gone.size };
}

export function syncFileQuiz(file, { subjectId, source = null, title, questions }) {
  const spaceId = currentSpaceId();
  const existing = state.data.quizzes.find((q) => q.origin === 'file' && q.file === file && inSpace(q, spaceId));
  const signature = JSON.stringify([title, source, subjectId, questions]);
  if (existing) {
    if (existing.signature === signature && existing.spaceId === spaceId) return { added: 0, updated: false };
    Object.assign(existing, { title, spaceId, subject: subjectId, source: source || file, signature, questions: questions.map((q) => ({ id: uid(), ...q })) });
    commit('quizzes');
    return { added: 0, updated: true };
  }
  state.data.quizzes.unshift({ id: uid(), title, spaceId, subject: subjectId, source: source || file, file, origin: 'file', created: Date.now(), signature,
    questions: questions.map((q) => ({ id: uid(), ...q })) });
  commit('quizzes');
  return { added: 1, updated: false };
}

// Conjuntos cujo arquivo JSON deixou de existir saem do app (o histórico de revisões fica).
// Só remove itens do espaço atual para não apagar conjuntos de outros espaços de estudo.
export function pruneStudyFiles(existingFiles, spaceId = currentSpaceId()) {
  const alive = new Set(existingFiles);
  const cardsBefore = state.data.cards.length;
  const quizzesBefore = state.data.quizzes.length;
  state.data.cards = state.data.cards.filter((c) => c.origin !== 'file' || !inSpace(c, spaceId) || alive.has(c.file));
  state.data.quizzes = state.data.quizzes.filter((q) => q.origin !== 'file' || !inSpace(q, spaceId) || alive.has(q.file));
  if (state.data.cards.length !== cardsBefore) commit('cards');
  if (state.data.quizzes.length !== quizzesBefore) commit('quizzes');
}

export const noteHasSyncedCards = (path) => spaceCards().some((c) => c.origin === 'note' && c.source === path);

export function dueCards({ subjectId = null, now = Date.now() } = {}) {
  return spaceCards().filter((c) => (!subjectId || c.subject === subjectId) && isDue(c.srs, now));
}

export function cardCounts(subjectId = null, now = Date.now()) {
  const counts = { total: 0, due: 0, fresh: 0, learning: 0, mature: 0 };
  for (const c of spaceCards()) {
    if (subjectId && c.subject !== subjectId) continue;
    counts.total++;
    if (isDue(c.srs, now)) counts.due++;
    if (c.srs.state === 'new') counts.fresh++;
    else if (c.srs.state === 'review' && c.srs.interval >= 21) counts.mature++;
    else counts.learning++;
  }
  return counts;
}

const GRADE_XP = { 1: 2, 2: 6, 3: 10, 4: 10 };

// `cram`: prática livre de um cartão que não está agendado para hoje — conta para as
// estatísticas mas não mexe no agendamento (exceto se o usuário errar).
export function reviewCard(id, grade, { cram = false } = {}) {
  const card = state.data.cards.find((c) => c.id === id);
  if (!card) return null;
  const now = Date.now();
  if (!cram || grade === 1) card.srs = schedule(card.srs, grade, now);
  state.data.reviews.push({ t: now, c: id, spaceId: card.spaceId || DEFAULT_SPACE, s: card.subject, tp: topicOf(card), g: grade });
  const d = day();
  d.reviews++;
  if (grade > 1) d.correct++;
  awardXp(GRADE_XP[grade] || 0);
  commit('review');
  return card;
}

// ---------- Quizzes ----------
export function addQuiz({ title, subjectId, source = null, questions, origin = 'ai' }) {
  const quiz = {
    id: uid(), title: title || 'Quiz', spaceId: currentSpaceId(), subject: subjectId, source, origin, created: Date.now(),
    questions: questions.map((q) => ({ id: uid(), ...q })),
  };
  state.data.quizzes.unshift(quiz);
  commit('quizzes');
  return quiz;
}

export function deleteQuiz(id) {
  state.data.quizzes = state.data.quizzes.filter((q) => q.id !== id);
  commit('quizzes');
}

export function recordQuizAnswer(quiz, question, correct) {
  const d = day();
  d.quizQ++;
  if (correct) d.quizCorrect++;
  awardXp(correct ? 12 : 3);
  commit('quiz');
}

export function recordQuizAttempt(quiz, answers) {
  const score = answers.filter((a) => a.correct).length;
  state.data.quizAttempts.push({
    t: Date.now(), quizId: quiz.id, spaceId: quiz.spaceId || currentSpaceId(), title: quiz.title, subject: quiz.subject, score, total: answers.length,
    answers: answers.map((a) => ({ topic: a.topic || quiz.title, correct: a.correct })),
  });
  checkAchievements();
  commit('quiz');
  return { score, total: answers.length };
}

export function getSubjectIndexCache(subjectId) {
  const map = state.data?.subjectIndex || {};
  const key = `${currentSpaceId()}::${subjectId}`;
  return map[key] || { files: {}, fileTopics: {}, topics: [], hasExams: false, examFiles: [], updatedAt: 0 };
}

export async function refreshSubjectIndex(subjectId, opts = {}) {
  if (!subjectId || !api.vault?.indexSubject) return getSubjectIndexCache(subjectId);
  const res = await api.vault.indexSubject(subjectId, opts);
  if (!state.data.subjectIndex || typeof state.data.subjectIndex !== 'object') state.data.subjectIndex = {};
  state.data.subjectIndex[`${currentSpaceId()}::${subjectId}`] = {
    files: res.files || {},
    fileTopics: res.fileTopics || {},
    topics: Array.isArray(res.topics) ? res.topics : [],
    hasExams: Boolean(res.hasExams),
    examFiles: Array.isArray(res.examFiles) ? res.examFiles : [],
    aiSynthesized: Boolean(res.aiSynthesized),
    updatedAt: res.updatedAt || Date.now(),
  };
  return state.data.subjectIndex[`${currentSpaceId()}::${subjectId}`];
}

export function topicStatsForSubject(subjectId) {
  return aggregateTopicStats(state.data?.quizAttempts || [], {
    spaceId: currentSpaceId(),
    subjectId,
  });
}

// Quiz local a partir de flashcards: as respostas de outros cartões servem de distratores.
export function buildQuizFromCards(subjectId, count = 10) {
  const pool = spaceCards().filter((c) => c.subject === subjectId && c.type === 'basic' && c.back.length <= 220);
  if (pool.length < 4) return null;
  const shuffled = shuffle([...pool]);
  // Dá prioridade aos cartões com mais falhas.
  shuffled.sort((a, b) => (b.srs.lapses || 0) - (a.srs.lapses || 0));
  const chosen = shuffle(shuffled.slice(0, Math.min(count, shuffled.length)));
  const questions = chosen.map((card) => {
    const others = shuffle(pool.filter((c) => c.id !== card.id && c.back !== card.back));
    const sameTopic = others.filter((c) => topicOf(c) === topicOf(card));
    const distractors = [...new Set([...sameTopic, ...others].map((c) => c.back))].slice(0, 3);
    const options = shuffle([card.back, ...distractors]);
    return { q: card.front, options, answer: options.indexOf(card.back), explain: '', topic: topicOf(card), cardId: card.id };
  }).filter((q) => q.options.length >= 2);
  return { title: `Prática · ${subject(subjectId).name}`, subject: subjectId, questions, transient: true, id: `local-${uid()}` };
}

export function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// ---------- Análise: domínio e pontos fracos ----------
// Junta revisões de flashcards e respostas de quiz por (cadeira, tema).
export function topicStats({ subjectId = null, sinceDays = 60 } = {}) {
  const since = Date.now() - sinceDays * 86400000;
  const map = new Map();
  const get = (s, tp) => {
    const key = `${s}\u0000${tp}`;
    if (!map.has(key)) map.set(key, { subject: s, topic: tp, total: 0, correct: 0, lapses: 0, cards: 0, last: 0 });
    return map.get(key);
  };
  for (const r of spaceReviews()) {
    if (r.t < since || (subjectId && r.s !== subjectId)) continue;
    const e = get(r.s, r.tp);
    e.total++;
    if (r.g > 1) e.correct++;
    e.last = Math.max(e.last, r.t);
  }
  for (const a of spaceQuizAttempts()) {
    if (a.t < since || (subjectId && a.subject !== subjectId)) continue;
    for (const ans of a.answers) {
      const e = get(a.subject, ans.topic);
      e.total++;
      if (ans.correct) e.correct++;
      e.last = Math.max(e.last, a.t);
    }
  }
  for (const c of spaceCards()) {
    if (subjectId && c.subject !== subjectId) continue;
    const key = `${c.subject}\u0000${topicOf(c)}`;
    if (!map.has(key)) continue;
    const e = map.get(key);
    e.cards++;
    e.lapses += c.srs.lapses || 0;
  }
  return [...map.values()].map((e) => ({ ...e, accuracy: e.total ? e.correct / e.total : 0 }));
}

export function weakTopics({ subjectId = null, limit = 6, minAttempts = 3 } = {}) {
  return topicStats({ subjectId })
    .filter((e) => e.total >= minAttempts && e.accuracy < 0.8)
    // Menos acerto primeiro; em empate, mais tentativas (mais evidência) primeiro.
    .sort((a, b) => a.accuracy - b.accuracy || b.total - a.total)
    .slice(0, limit);
}

// Domínio de uma cadeira (0..1) ou null se ainda não há dados:
// maturidade dos cartões (intervalo até 21 dias) e acerto recente em quizzes.
export function mastery(subjectId) {
  const cards = spaceCards().filter((c) => c.subject === subjectId);
  const seen = cards.filter((c) => c.srs.state !== 'new');
  const attempts = spaceQuizAttempts().filter((a) => a.subject === subjectId).slice(-8);
  let cardScore = null;
  if (seen.length) {
    const maturity = seen.reduce((n, c) => n + Math.min(1, (c.srs.interval || 0) / 21), 0) / seen.length;
    cardScore = maturity * (seen.length / cards.length);
  }
  let quizScore = null;
  if (attempts.length) {
    const total = attempts.reduce((n, a) => n + a.total, 0);
    quizScore = total ? attempts.reduce((n, a) => n + a.score, 0) / total : null;
  }
  if (cardScore == null && quizScore == null) return null;
  if (cardScore == null) return quizScore;
  if (quizScore == null) return cardScore;
  return 0.6 * cardScore + 0.4 * quizScore;
}

export function retention(days = 30) {
  const since = Date.now() - days * 86400000;
  let total = 0;
  let ok = 0;
  for (const r of spaceReviews()) {
    if (r.t < since) continue;
    total++;
    if (r.g > 1) ok++;
  }
  return total ? ok / total : null;
}

export function secondsInLastDays(n, subjectId = null) {
  let total = 0;
  const d = new Date();
  for (let i = 0; i < n; i++) {
    const rec = state.data.days[dayKey(d)];
    if (rec) total += subjectId ? (rec.bySubject?.[subjectId] || 0) : (rec.seconds || 0);
    d.setDate(d.getDate() - 1);
  }
  return total;
}
