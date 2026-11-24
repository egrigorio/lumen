// Conjuntos de estudo em JSON (<cadeira>/lumen/*.flashcards.json e *.quiz.json), escritos por agentes
// de IA (via servidor MCP ou diretamente) e importados automaticamente pelo app.
// A validação espelha mcp/format.js — mantenha os dois em sincronia.
import { state, on, subjectOf, hasFeature, syncFileCards, syncFileQuiz, pruneStudyFiles } from './state.js';
import { toast, baseName } from './dom.js';

const api = window.lumen;
const str = (v) => (typeof v === 'string' ? v.trim() : '');

export function studyKind(path) {
  const lower = path.toLowerCase();
  if (lower.endsWith('.flashcards.json')) return 'flashcards';
  if (lower.endsWith('.quiz.json')) return 'quiz';
  return null;
}

export function parseStudySet(kind, text) {
  let json;
  try { json = JSON.parse(text); } catch (err) { return { ok: false, errors: [`JSON inválido: ${err.message}`] }; }
  const errors = [];
  const title = str(json?.title);
  const source = str(json?.source) || null;
  if (kind === 'flashcards') {
    if (!Array.isArray(json?.cards)) return { ok: false, errors: ['Falta a lista "cards".'] };
    const cards = [];
    json.cards.slice(0, 500).forEach((c, i) => {
      const front = str(c?.front);
      const back = str(c?.back);
      if (!front || !back) { errors.push(`Cartão ${i + 1}: "front" e "back" são obrigatórios.`); return; }
      cards.push({ front, back, topic: str(c.topic) });
    });
    return { ok: cards.length > 0, kind, title: title || 'Flashcards', source, cards, errors: cards.length ? errors : [...errors, 'Nenhum cartão válido.'] };
  }
  if (!Array.isArray(json?.questions)) return { ok: false, errors: ['Falta a lista "questions".'] };
  const questions = [];
  json.questions.slice(0, 500).forEach((item, i) => {
    const q = str(item?.q);
    const options = Array.isArray(item?.options) ? item.options.map((o) => str(typeof o === 'number' ? String(o) : o)) : [];
    if (!q) { errors.push(`Pergunta ${i + 1}: falta "q".`); return; }
    if (options.length < 2 || options.length > 6 || options.some((o) => !o) || new Set(options).size !== options.length) {
      errors.push(`Pergunta ${i + 1}: "options" precisa de 2 a 6 opções distintas.`); return;
    }
    if (!Number.isInteger(item.answer) || item.answer < 0 || item.answer >= options.length) {
      errors.push(`Pergunta ${i + 1}: "answer" deve ser o índice (a partir de 0) da opção correta.`); return;
    }
    questions.push({ q, options, answer: item.answer, explain: str(item.explain), topic: str(item.topic) });
  });
  return { ok: questions.length > 0, kind, title: title || 'Quiz', source, questions, errors: questions.length ? errors : [...errors, 'Nenhuma pergunta válida.'] };
}

async function syncOne(path, { announce }) {
  const kind = studyKind(path);
  const subjectId = subjectOf(path);
  if (!kind || !subjectId) return;
  let text;
  try { text = (await api.vault.readText(path)).text; } catch { return; }
  const set = parseStudySet(kind, text);
  if (!set.ok) { if (announce) toast(`${baseName(path)}: ${set.errors[0]}`, { kind: 'error', timeout: 6000 }); return; }
  // A origem só vale se apontar para um arquivo conhecido do vault.
  const source = set.source && state.index.includes(set.source) ? set.source : null;
  if (kind === 'flashcards') {
    const r = syncFileCards(path, { subjectId, source, cards: set.cards });
    if (announce && r.added) toast(`${r.added} ${r.added === 1 ? 'flashcard importado' : 'flashcards importados'} de "${set.title}"`, { kind: 'success', timeout: 5000 });
  } else {
    const r = syncFileQuiz(path, { subjectId, source, title: set.title, questions: set.questions });
    if (announce && (r.added || r.updated)) toast(`Quiz "${set.title}" ${r.added ? 'importado' : 'atualizado'} (${set.questions.length} perguntas)`, { kind: 'success', timeout: 5000 });
  }
}

export const studyFiles = () => state.index.filter((p) => studyKind(p));

export async function syncAllStudyFiles({ announce = false } = {}) {
  // Sem espaço ativo (tela de Espaços depois de remover o ativo) não há a quem atribuir os conjuntos: sincronizar
  // com o índice de outra pasta apagaria os cartões de um espaço de estudo. Vault indisponível ou modo sem
  // conjuntos também não apaga nada.
  if (!state.data.activeSpaceId || !hasFeature('studyFiles') || !state.index.length) return;
  const files = studyFiles();
  pruneStudyFiles(files, state.data.activeSpaceId);
  for (const f of files) await syncOne(f, { announce });
}

// Durante um rename o watcher pode avisar "arquivo sumiu" antes de os caminhos serem migrados;
// sincronizar nesse intervalo apagaria os cartões. Segura a sincronização e roda uma vez no fim.
let holds = 0;
export async function withStudySyncHeld(fn) {
  holds++;
  try { return await fn(); } finally { holds--; if (!holds) syncAllStudyFiles({ announce: false }).catch((err) => console.error(err)); }
}

export function initStudyFiles() {
  let first = true;
  // 'index' é emitido no arranque e a cada mudança no vault (ver sidebar.js).
  on('index', () => {
    if (holds) return;
    const announce = !first;
    first = false;
    syncAllStudyFiles({ announce }).catch((err) => console.error(err));
  });
  return syncAllStudyFiles({ announce: false }).then(() => { first = false; });
}
