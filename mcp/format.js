// Formato dos "conjuntos de estudo" do Lumen: arquivos JSON que qualquer agente pode escrever.
//   <cadeira>/lumen/<nome>.flashcards.json   { lumen: "flashcards", version: 1, title, source?, cards: [{ front, back, topic? }] }
//   <cadeira>/lumen/<nome>.quiz.json         { lumen: "quiz", version: 1, title, source?, questions: [{ q, options[2..6], answer, explain?, topic? }] }
// Este módulo é CommonJS sem dependências: é usado pelo servidor MCP (fora do app) e pelos testes.
// O renderer tem a mesma validação em renderer/js/studyfiles.js — mantenha os dois em sincronia.

const SUFFIX = { flashcards: '.flashcards.json', quiz: '.quiz.json' };
const MAX_ITEMS = 500;

const str = (v) => (typeof v === 'string' ? v.trim() : '');

function kindOfPath(p) {
  const lower = String(p).toLowerCase();
  if (lower.endsWith(SUFFIX.flashcards)) return 'flashcards';
  if (lower.endsWith(SUFFIX.quiz)) return 'quiz';
  return null;
}

function slugify(title) {
  const slug = String(title || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-')
    .slice(0, 60).replace(/^-+|-+$/g, '');
  return slug || 'conjunto';
}

// Devolve { ok, value, errors, skipped }: itens inválidos são descartados e relatados, não derrubam o conjunto.
function normalizeFlashcards(input) {
  const errors = [];
  const cards = [];
  const seen = new Set();
  let skipped = 0;
  const list = Array.isArray(input?.cards) ? input.cards : null;
  if (!list) return { ok: false, errors: ['"cards" must be an array of { front, back, topic? }.'], skipped: 0 };
  list.slice(0, MAX_ITEMS).forEach((c, i) => {
    const front = str(c?.front);
    const back = str(c?.back);
    if (!front || !back) { skipped++; errors.push(`cards[${i}]: "front" and "back" are required non-empty strings.`); return; }
    if (seen.has(front)) { skipped++; errors.push(`cards[${i}]: duplicate front, skipped.`); return; }
    seen.add(front);
    cards.push({ front, back, topic: str(c.topic) });
  });
  if (list.length > MAX_ITEMS) errors.push(`Only the first ${MAX_ITEMS} cards were kept.`);
  if (!cards.length) return { ok: false, errors: errors.length ? errors : ['No valid cards.'], skipped };
  const value = { lumen: 'flashcards', version: 1, title: str(input.title) || 'Flashcards', cards };
  if (str(input.source)) value.source = str(input.source);
  return { ok: true, value, errors, skipped };
}

function normalizeQuiz(input) {
  const errors = [];
  const questions = [];
  let skipped = 0;
  const list = Array.isArray(input?.questions) ? input.questions : null;
  if (!list) return { ok: false, errors: ['"questions" must be an array of { q, options, answer, explain?, topic? }.'], skipped: 0 };
  list.slice(0, MAX_ITEMS).forEach((item, i) => {
    const q = str(item?.q);
    const options = Array.isArray(item?.options) ? item.options.map((o) => str(typeof o === 'number' ? String(o) : o)).filter(Boolean) : [];
    const answer = item?.answer;
    if (!q) { skipped++; errors.push(`questions[${i}]: "q" is required.`); return; }
    if (options.length < 2 || options.length > 6 || options.length !== (item.options || []).length) {
      skipped++; errors.push(`questions[${i}]: "options" must have 2 to 6 non-empty strings.`); return;
    }
    if (new Set(options).size !== options.length) { skipped++; errors.push(`questions[${i}]: options must be distinct.`); return; }
    if (!Number.isInteger(answer) || answer < 0 || answer >= options.length) {
      skipped++; errors.push(`questions[${i}]: "answer" must be the 0-based index of the correct option.`); return;
    }
    questions.push({ q, options, answer, explain: str(item.explain), topic: str(item.topic) });
  });
  if (list.length > MAX_ITEMS) errors.push(`Only the first ${MAX_ITEMS} questions were kept.`);
  if (!questions.length) return { ok: false, errors: errors.length ? errors : ['No valid questions.'], skipped };
  const value = { lumen: 'quiz', version: 1, title: str(input.title) || 'Quiz', questions };
  if (str(input.source)) value.source = str(input.source);
  return { ok: true, value, errors, skipped };
}

const normalize = (kind, input) => (kind === 'quiz' ? normalizeQuiz(input) : normalizeFlashcards(input));

module.exports = { SUFFIX, MAX_ITEMS, kindOfPath, slugify, normalize, normalizeFlashcards, normalizeQuiz };
