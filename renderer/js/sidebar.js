// Barra lateral: navegação principal e árvore de arquivos (carregada pasta a pasta).
import { h, clear, ico, contextMenu, promptDialog, toast, baseName, dirName } from './dom.js';
import { state, on, subject, subjectOf, setSubjectIds, cardCounts, streak, levelInfo, today, refreshIndex, fileMeta, spaces, activeSpace, activeMode, hasFeature, isViewEnabled, spaceCards, spaceQuizzes } from './state.js';
import { getMode } from './lib/modes.js';
import { isDue } from './lib/srs.js';
import { ui, openView, openFile } from './router.js';
import { openSettings } from './views/settings.js';
import { kindOf } from './lib/filetypes.js';
import { openGenerate } from './generate.js';
import { createDocxIn } from './docx-editor.js';
import { createPptxIn } from './pptx-editor.js';
import { attachFolderToChat } from './assistant.js';
import { askInHome } from './home-chat.js';
import { openCardEditor } from './views/cards.js';

const api = window.lumen;
// Progresso e Agente de IA saíram da navegação: ficam no rodapé (sequência) e em Configurações.
const NAV = [
  { name: 'home', label: 'Início', icon: 'home' },
];
const REVIEW_MAX = 8; // itens por linha da seção Revisão antes de "Ver todos"
const SUBJECT_ROW_H = 34;
const TREE_ROW_H = 32;
const MAX_STICKY_DEPTH = 4;
const stickyTopFor = (depth) => (depth === 0 ? 0 : SUBJECT_ROW_H + (depth - 1) * TREE_ROW_H);
const reviewOpen = new Set((() => { try { return JSON.parse(localStorage.getItem('lumen.reviewOpen') || '["cards","quiz"]'); } catch { return ['cards', 'quiz']; } })());

let expandedKey = 'lumen.expanded';
const readExpanded = (key) => {
  try {
    const raw = localStorage.getItem(key);
    if (raw) return new Set(JSON.parse(raw));
    if (key === 'lumen.expanded.study-default') return new Set(JSON.parse(localStorage.getItem('lumen.expanded') || '[]'));
  } catch {}
  return new Set();
};
let expanded = readExpanded(expandedKey);
const children = new Map(); // dir -> entries
let navEl; let treeEl; let footerEl; let reviewEl; let reviewLabelEl; let treeHeadLabelEl; let spaceBtnEl;
let openHubCb = () => {};
let switchSpaceCb = () => {};

const saveExpanded = () => localStorage.setItem(expandedKey, JSON.stringify([...expanded]));

const GEN_KINDS = ['markdown', 'pdf', 'text', 'code', 'notebook', 'docx', 'pptx'];

async function load(dir) {
  try { children.set(dir, await api.vault.list(dir)); } catch { children.delete(dir); expanded.delete(dir); }
  return children.get(dir) || [];
}

export async function createNoteIn(dir) {
  const name = await promptDialog({ title: 'Nova nota', label: `Em ${dir || activeMode().rootLabel}`, placeholder: 'Título da nota' });
  if (!name) return;
  try {
    const rel = await api.vault.createNote(dir, name);
    await revealPath(rel);
    openFile(rel);
  } catch (err) { toast(err.message, { kind: 'error' }); }
}

export async function importInto(dir, sources) {
  try {
    const added = await api.vault.importFiles(dir, sources);
    if (added.length) {
      toast(added.length === 1 ? `"${baseName(added[0])}" adicionado` : `${added.length} arquivos adicionados`, { kind: 'success' });
      expanded.add(dir);
      await load(dir);
      renderTree();
    }
  } catch (err) { toast(err.message, { kind: 'error' }); }
}

function rowMenu(event, entry) {
  const dir = entry.dir ? entry.path : dirName(entry.path);
  const kind = entry.dir ? null : kindOf(entry.name).kind;
  contextMenu(event, [
    !entry.dir && { label: 'Abrir', icon: 'file', run: () => openFile(entry.path) },
    !entry.dir && { label: 'Abrir ao lado', icon: 'columns', run: () => openFile(entry.path, { side: true }) },
    !entry.dir && { label: 'Abrir no app padrão', icon: 'external', run: () => api.shell.open(entry.path) },
    { label: 'Mostrar no Finder', icon: 'folder-open', run: () => api.shell.reveal(entry.path) },
    entry.dir && { label: 'Perguntar ao assistente sobre esta pasta', icon: 'brain', run: () => {
      if (!attachFolderToChat(entry.path)) askInHome('', { context: { folder: entry.path } });
    } },
    '-',
    { label: 'Nova nota aqui', icon: 'edit', run: () => createNoteIn(dir) },
    { label: 'Novo documento do Word aqui', icon: 'file-doc', run: () => createDocxIn(dir) },
    { label: 'Nova apresentação aqui', icon: 'file-slides', run: () => createPptxIn(dir) },
    { label: 'Nova pasta…', icon: 'folder', run: async () => {
      const name = await promptDialog({ title: 'Nova pasta', label: `Em ${dir || activeMode().rootLabel}`, placeholder: 'Nome da pasta' });
      if (!name) return;
      try { await api.vault.createFolder(dir, name); expanded.add(dir); await load(dir); renderTree(); } catch (err) { toast(err.message, { kind: 'error' }); }
    } },
    { label: 'Adicionar conteúdo…', icon: 'plus', run: () => importInto(dir) },
    !entry.dir && GEN_KINDS.includes(kind) && '-',
    !entry.dir && GEN_KINDS.includes(kind) && hasFeature('aiGenerateStudy') && { label: 'Gerar flashcards…', icon: 'sparkles', run: () => openGenerate({ path: entry.path, kind: 'cards' }) },
    !entry.dir && GEN_KINDS.includes(kind) && hasFeature('aiGenerateStudy') && { label: 'Gerar quiz…', icon: 'quiz', run: () => openGenerate({ path: entry.path, kind: 'quiz' }) },
    !entry.dir && GEN_KINDS.includes(kind) && { label: 'Gerar resumo…', icon: 'file-text', run: () => openGenerate({ path: entry.path, kind: 'summary' }) },
    !entry.dir && GEN_KINDS.includes(kind) && { label: 'Perguntar ao agy…', icon: 'brain', run: () => openGenerate({ path: entry.path, kind: 'ask' }) },
  ]);
}

function row(entry, depth) {
  const mode = activeMode();
  const isSubject = depth === 0 && entry.dir;
  const open = expanded.has(entry.path);
  const active = ui.route.type === 'file' && ui.route.path === entry.path;
  const meta = entry.dir ? null : fileMeta(entry.path);
  let leading;
  if (isSubject && mode.useSubjectEmoji && isViewEnabled('subjectEmojis')) leading = h('span', { class: 'tree-emoji' }, subject(entry.path).emoji);
  else if (entry.dir) leading = ico(open ? 'folder-open' : 'folder', 15, 'tree-ico');
  else leading = ico(kindOf(entry.name).icon, 15, 'tree-ico');

  const sticky = entry.dir && open && depth < MAX_STICKY_DEPTH;
  const stickyTop = stickyTopFor(Math.min(depth, MAX_STICKY_DEPTH));
  const due = isSubject && hasFeature('review') ? cardCounts(entry.path).due : 0;
  const el = h('div', {
    class: `tree-row ${entry.dir ? 'dir' : 'file'} ${active ? 'active' : ''} ${isSubject ? 'subject' : ''} ${sticky ? 'sticky' : ''}`,
    style: {
      paddingLeft: `${8 + depth * 14}px`,
      scrollMarginTop: `${stickyTop}px`,
      ...(sticky ? { '--sticky-top': `${stickyTop}px`, '--sticky-z': String(20 - depth) } : {}),
    },
    role: 'treeitem',
    tabIndex: 0,
    title: entry.path,
    'aria-expanded': entry.dir ? String(open) : null,
    dataset: { path: entry.path },
    onClick: async (e) => {
      if (entry.dir) {
        const treeRect = treeEl?.getBoundingClientRect();
        const elRect = el.getBoundingClientRect();
        const wasSticky = sticky && treeRect && elRect.top <= treeRect.top + stickyTop + 1;
        const prevOffset = treeRect ? elRect.top - treeRect.top : 0;
        if (open) expanded.delete(entry.path); else { expanded.add(entry.path); await load(entry.path); }
        saveExpanded();
        renderTree();
        if (wasSticky) {
          const nextEl = treeEl.querySelector(`[data-path="${CSS.escape(entry.path)}"]`);
          if (nextEl) {
            const nextOffset = nextEl.getBoundingClientRect().top - treeEl.getBoundingClientRect().top;
            treeEl.scrollTop = Math.max(0, treeEl.scrollTop + nextOffset - prevOffset);
          }
        }
      } else openFile(entry.path, { side: e.altKey, preview: e.detail < 2 });
    },
    onKeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); el.click(); } },
    onContextmenu: (e) => rowMenu(e, entry),
    // Arrastar um arquivo para a área de leitura: metade direita abre ao lado.
    // Pastas arrastadas só servem para anexar ao chat do assistente (tipo próprio, não abre ao lado).
    draggable: 'true',
    onDragstart: (e) => {
      e.dataTransfer.setData(entry.dir ? 'text/lumen-folder' : 'text/lumen-path', entry.path);
      e.dataTransfer.effectAllowed = 'copyMove';
    },
  },
  entry.dir ? ico(open ? 'chevron-down' : 'chevron-right', 12, 'twisty') : h('span', { class: 'twisty' }),
  leading,
  h('span', { class: 'tree-name' }, isSubject ? subject(entry.path).name : entry.name),
  hasFeature('studyStatus') && isViewEnabled('studyStatus') && meta?.status === 'done' && ico('check', 12, 'tree-done'),
  meta?.starred && ico('star-filled', 11, 'tree-star'),
  due > 0 && h('span', { class: 'badge' }, due));

  if (entry.dir) {
    el.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); el.classList.add('drop'); } });
    el.addEventListener('dragleave', () => el.classList.remove('drop'));
    el.addEventListener('drop', (e) => {
      e.preventDefault();
      el.classList.remove('drop');
      const paths = [...e.dataTransfer.files].map((f) => api.system.pathForFile(f)).filter(Boolean);
      if (paths.length) importInto(entry.path, paths);
    });
  }
  return el;
}

function renderLevel(dir, depth, container) {
  for (const entry of children.get(dir) || []) {
    if (entry.dir && expanded.has(entry.path)) {
      const group = h('div', { class: 'tree-group', role: 'group' }, row(entry, depth));
      container.append(group);
      if (!children.has(entry.path)) { load(entry.path).then(renderTree); continue; }
      renderLevel(entry.path, depth + 1, group);
    } else {
      container.append(row(entry, depth));
    }
  }
}

function renderTree() {
  if (!treeEl) return;
  const scroll = treeEl.scrollTop;
  clear(treeEl);
  if (!state.data.settings.vaultPath) return;
  renderLevel('', 0, treeEl);
  if (!(children.get('') || []).length) treeEl.append(h('div', { class: 'tree-empty muted' }, 'Pasta vazia'));
  treeEl.scrollTop = scroll;
}

function renderNav() {
  clear(navEl);
  const due = cardCounts().due;
  for (const item of NAV) {
    const active = ui.route.type === 'view' && (ui.route.name === item.name || (item.name === 'cards' && ui.route.name === 'review'));
    navEl.append(h('button', { class: `nav-item ${active ? 'active' : ''}`, onClick: () => openView(item.name) },
      ico(item.icon, 16), h('span', null, item.label),
      item.name === 'cards' && due > 0 && h('span', { class: 'badge accent' }, due)));
  }
}

// ---------- Revisão: flashcards e quizzes que já existem ----------
// Conjuntos de flashcards: um por arquivo .flashcards.json, por nota de origem, ou "avulsos" por cadeira.
function flashcardSets() {
  const now = Date.now();
  const sets = new Map();
  for (const c of spaceCards()) {
    let key; let label; let params;
    if (c.file) { key = `f:${c.file}`; label = baseName(c.file).replace(/\.flashcards\.json$/i, ''); params = { file: c.file }; }
    else if (c.source) { key = `s:${c.source}`; label = baseName(c.source).replace(/\.[^.]+$/, ''); params = { source: c.source }; }
    else { key = `m:${c.subject}`; label = `${subject(c.subject).name} · avulsos`; params = { subject: c.subject, loose: true }; }
    let set = sets.get(key);
    if (!set) { set = { key, label, params, subject: c.subject, total: 0, due: 0, last: 0 }; sets.set(key, set); }
    set.total += 1;
    if (isDue(c.srs, now)) set.due += 1;
    set.last = Math.max(set.last, c.srs?.lastReview || c.created || 0);
  }
  return [...sets.values()].sort((a, b) => b.due - a.due || b.last - a.last || a.label.localeCompare(b.label));
}

function createMenu(event, kind) {
  const sid = subjectOf(currentDir()) || currentDir() || null;
  contextMenu(event, kind === 'cards' ? [
    { label: 'Gerar com o assistente…', icon: 'sparkles', run: () => askInHome('Crie flashcards sobre ') },
    { label: 'Escrever um cartão', icon: 'edit', run: () => openCardEditor({ subjectId: sid }) },
  ] : [
    { label: 'Gerar com o assistente…', icon: 'sparkles', run: () => askInHome('Crie um quiz de 10 perguntas sobre ') },
    { label: 'Prática rápida dos flashcards', icon: 'play', run: () => openView('quiz') },
  ]);
}

function reviewRow({ key, label, icon, badge, items, empty, view }) {
  const open = reviewOpen.has(key);
  const active = ui.route.type === 'view' && (ui.route.name === view || (view === 'cards' && ui.route.name === 'review') || (view === 'quiz' && ui.route.name === 'quiz-run'));
  const head = h('div', { class: `nav-item review-head ${active ? 'active' : ''}`, role: 'button', tabIndex: 0, 'aria-expanded': String(open),
    onClick: () => { if (open) reviewOpen.delete(key); else reviewOpen.add(key); localStorage.setItem('lumen.reviewOpen', JSON.stringify([...reviewOpen])); renderReview(); },
    onKeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.currentTarget.click(); } } },
  ico(open ? 'chevron-down' : 'chevron-right', 12, 'twisty'), ico(icon, 16), h('span', null, label),
  badge ? h('span', { class: 'badge accent' }, badge) : '',
  h('button', { class: 'icon-btn tiny review-add', title: `Criar ${key === 'cards' ? 'flashcards' : 'quiz'}`, 'aria-label': `Criar ${key === 'cards' ? 'flashcards' : 'quiz'}`,
    onClick: (e) => { e.stopPropagation(); createMenu(e, key); } }, ico('plus', 13)));
  const box = h('div', { class: 'review-items', hidden: !open });
  if (!items.length) {
    box.append(h('button', { class: 'tree-row review-item review-create', onClick: (e) => createMenu(e, key) }, ico('plus', 13, 'tree-ico'), h('span', { class: 'tree-name' }, empty)));
  } else {
    for (const it of items.slice(0, REVIEW_MAX)) box.append(it);
    box.append(h('button', { class: 'tree-row review-item review-all', onClick: () => openView(view) }, h('span', { class: 'tree-name muted' }, items.length > REVIEW_MAX ? `Ver todos (${items.length})` : 'Ver todos')));
  }
  return [head, box];
}

function renderSpaceHeader() {
  if (!spaceBtnEl) return;
  const sp = activeSpace();
  const mode = activeMode();
  clear(spaceBtnEl).append(
    ico(mode.icon, 15),
    h('span', { class: 'side-space-name' }, sp ? sp.name : mode.label),
    ico('grid', 13, 'side-space-switch'),
  );
  spaceBtnEl.title = `${sp ? `${sp.name} · ` : ''}${mode.label} (clique para ver todos os espaços)`;
}

function renderReview() {
  if (!reviewEl || !reviewLabelEl) return;
  const show = hasFeature('review') && isViewEnabled('review');
  reviewLabelEl.hidden = !show;
  reviewEl.hidden = !show;
  clear(reviewEl);
  if (!show) return;
  const sets = flashcardSets();
  const cardItems = sets.map((set) => h('button', {
    class: 'tree-row review-item', title: set.due ? `${set.label}: ${set.due} para revisar` : `${set.label}: ${set.total} cartões em dia (praticar)`,
    onClick: () => openView('review', set.due ? set.params : { ...set.params, cram: true }),
  }, h('span', { class: 'dot', style: { background: subject(set.subject).color } }), h('span', { class: 'tree-name' }, set.label),
  set.due ? h('span', { class: 'badge' }, set.due) : h('span', { class: 'review-count muted' }, set.total)));
  const quizItems = spaceQuizzes().map((q) => h('button', {
    class: 'tree-row review-item', title: `${q.title} · ${q.questions.length} perguntas`,
    onClick: () => openView('quiz-run', { id: q.id }),
  }, h('span', { class: 'dot', style: { background: subject(q.subject).color } }), h('span', { class: 'tree-name' }, q.title),
  h('span', { class: 'review-count muted' }, q.questions.length)));
  reviewEl.append(
    ...reviewRow({ key: 'cards', label: 'Flashcards', icon: 'cards', badge: cardCounts().due, items: cardItems, empty: 'Criar flashcards…', view: 'cards' }),
    ...reviewRow({ key: 'quiz', label: 'Quizzes', icon: 'quiz', badge: 0, items: quizItems, empty: 'Criar quiz…', view: 'quiz' }),
  );
}

function renderFooter() {
  clear(footerEl);
  if (!hasFeature('gamification') || !isViewEnabled('streak')) {
    footerEl.append(
      h('button', { class: 'side-footer-simple', title: 'Configurações (⌘,)', onClick: () => openSettings() },
        ico('settings', 15), h('span', null, 'Configurações')),
    );
    return;
  }
  const s = streak();
  const lvl = levelInfo();
  const goal = state.data.settings.dailyGoalXp;
  const pct = Math.min(1, today().xp / goal);
  footerEl.append(
    h('button', { class: 'side-stat', title: 'Ver progresso', onClick: () => openView('stats') },
      h('span', { class: `streak-chip ${s.todayActive ? 'on' : ''}` }, ico('flame', 14), String(s.count)),
      h('span', { class: 'side-level' },
        h('span', { class: 'side-level-row' }, h('strong', null, `Nível ${lvl.level}`), h('span', { class: 'muted' }, `${today().xp}/${goal} XP hoje`)),
        h('span', { class: 'progress thin' }, h('span', { style: { width: `${pct * 100}%` } })))),
    h('button', { class: 'icon-btn', title: 'Configurações (⌘,)', 'aria-label': 'Configurações', onClick: () => openSettings() }, ico('settings', 16)),
  );
}

export async function revealPath(path) {
  const parts = path.split('/');
  let dir = '';
  for (let i = 0; i < parts.length - 1; i++) {
    dir = dir ? `${dir}/${parts[i]}` : parts[i];
    expanded.add(dir);
    if (!children.has(dir)) await load(dir);
  }
  await load(dirName(path));
  saveExpanded();
  renderTree();
  const el = treeEl.querySelector(`[data-path="${CSS.escape(path)}"]`);
  if (el) el.scrollIntoView({ block: 'nearest' });
}

export async function reloadTree() {
  children.clear();
  const top = await load('');
  setSubjectIds(top.filter((e) => e.dir).map((e) => e.path));
  await Promise.all([...expanded].map((d) => load(d)));
  renderTree();
  renderNav();
}

export async function switchSidebarSpace(spaceId) {
  expandedKey = spaceId ? `lumen.expanded.${spaceId}` : 'lumen.expanded';
  expanded = readExpanded(expandedKey);
  renderSpaceHeader();
  if (treeHeadLabelEl) treeHeadLabelEl.textContent = activeMode().folderLabel;
  renderReview();
  renderFooter();
  await reloadTree();
}

export async function initSidebar(root, { onOpenHub, onSwitchSpace } = {}) {
  openHubCb = onOpenHub || (() => {});
  switchSpaceCb = onSwitchSpace || (() => {});
  spaceBtnEl = h('button', {
    class: 'side-space-btn',
    type: 'button',
    onClick: () => openHubCb(),
    onContextmenu: (e) => {
      const cur = activeSpace();
      const others = spaces('study').filter((s) => s.id !== cur?.id);
      contextMenu(e, [
        ...others.map((s) => ({ label: `${s.name} (${getMode(s.mode).label})`, icon: getMode(s.mode).icon, run: () => switchSpaceCb(s.id) })),
        others.length && '-',
        { label: 'Todos os espaços…', icon: 'grid', run: () => openHubCb() },
      ]);
    },
  });
  navEl = h('nav', { class: 'nav' });
  treeEl = h('div', { class: 'tree', role: 'tree' });
  footerEl = h('div', { class: 'side-footer' });
  treeHeadLabelEl = h('span', null, activeMode().folderLabel);
  const head = h('div', { class: 'section-label' }, treeHeadLabelEl,
    h('span', { class: 'section-actions' },
      h('button', { class: 'icon-btn tiny', title: 'Nova nota (⌘N)', 'aria-label': 'Nova nota', onClick: () => createNoteIn(currentDir()) }, ico('edit', 13)),
      h('button', { class: 'icon-btn tiny', title: 'Adicionar conteúdo', 'aria-label': 'Adicionar conteúdo', onClick: () => importInto(currentDir()) }, ico('plus', 14))));
  reviewLabelEl = h('div', { class: 'section-label' }, h('span', null, 'Revisão'));
  reviewEl = h('div', { class: 'review-section' });
  root.append(h('div', { class: 'side-drag' }), h('div', { class: 'side-space-wrap' }, spaceBtnEl), navEl, reviewLabelEl, reviewEl, head, treeEl, footerEl);

  // Duplo clique em um arquivo na árvore abre ou promove diretamente para aba fixa.
  treeEl.addEventListener('dblclick', (e) => {
    const target = e.target.closest('.tree-row.file');
    if (!target?.dataset.path) return;
    e.preventDefault();
    openFile(target.dataset.path, { side: e.altKey, preview: false });
  });

  // Soltar arquivos no espaço vazio da árvore importa para a pasta atual.
  treeEl.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); });
  treeEl.addEventListener('drop', (e) => {
    if (e.target.closest('.tree-row.dir')) return;
    e.preventDefault();
    const paths = [...e.dataTransfer.files].map((f) => api.system.pathForFile(f)).filter(Boolean);
    if (paths.length) importInto(currentDir(), paths);
  });

  on('route', () => { renderNav(); renderReview(); renderTree(); if (ui.route.type === 'file') revealPath(ui.route.path); });
  on('change', (what) => {
    renderSpaceHeader();
    if (treeHeadLabelEl) treeHeadLabelEl.textContent = activeMode().folderLabel;
    renderFooter();
    if (what !== 'time') { renderNav(); renderReview(); renderTree(); }
  });

  api.vault.onChanged(async (paths) => {
    const dirs = new Set(paths.map(dirName));
    for (const p of paths) dirs.add(dirName(dirName(p)));
    await Promise.all([...dirs].filter((d) => children.has(d)).map((d) => load(d)));
    setSubjectIds((children.get('') || []).filter((e) => e.dir).map((e) => e.path));
    renderTree();
    await refreshIndex();
  });

  renderSpaceHeader();
  await reloadTree();
  renderReview();
  renderFooter();
}

// Pasta "atual" para criar notas/importar: a do arquivo aberto, ou a primeira cadeira.
export function currentDir() {
  if (ui.route.type === 'file') return dirName(ui.route.path);
  if (ui.route.params?.subject) return ui.route.params.subject;
  const first = (children.get('') || []).find((e) => e.dir);
  return first ? first.path : '';
}
