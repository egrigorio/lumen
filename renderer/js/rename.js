// Renomear arquivo no lugar: troca o texto do título por um campo editável (Enter confirma, Esc cancela).
// A extensão fica fora do campo; quem grava no disco é `onCommit` (app.js → vault:rename).
import { h, toast, baseName } from './dom.js';
import { state } from './state.js';

// Mesma regra de main/vault.js (fixedSuffix): conjuntos de estudo mantêm ".flashcards.json" / ".quiz.json".
export function splitName(name) {
  const m = /\.(flashcards|quiz)\.json$/i.exec(name);
  if (m) return { base: name.slice(0, m.index), suffix: m[0] };
  const i = name.lastIndexOf('.');
  return i > 0 ? { base: name.slice(0, i), suffix: name.slice(i) } : { base: name, suffix: '' };
}

// Devolve a mensagem de erro ou null. Mesmas regras de Vault.checkBaseName, mais a checagem de duplicado pelo índice.
export function validateBase(path, raw) {
  const base = raw.trim();
  if (!base) return 'O nome não pode ficar vazio.';
  if (/[\\/:*?"<>|\u0000-\u001f]/.test(base)) return 'O nome não pode ter / \\ : * ? " < > |';
  if (base.startsWith('.')) return 'O nome não pode começar com ponto.';
  if (/[. ]$/.test(base)) return 'O nome não pode terminar com espaço ou ponto.';
  if (new TextEncoder().encode(base).length > 200) return 'O nome é longo demais.';
  const { base: cur, suffix } = splitName(baseName(path));
  const next = base + suffix;
  if (next.toLowerCase() !== (cur + suffix).toLowerCase()) {
    const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : '';
    const clash = (state.index || []).some((p) => p.toLowerCase() === (dir + next).toLowerCase());
    if (clash) return `Já existe um arquivo chamado "${next}".`;
  }
  return null;
}

let active = null;

// `el` é o elemento com o texto do nome; `shown` é o texto a editar (nome sem extensão);
// `onCommit(base)` pode ser assíncrono e lançar erro (o campo some de qualquer jeito).
export function startRename(el, path, onCommit, { onDone } = {}) {
  if (active) active.finish(false);
  const { base: original } = splitName(baseName(path));
  const input = h('input', { class: 'rename-input', type: 'text', value: original, spellcheck: 'false', 'aria-label': 'Novo nome do arquivo' });
  const prev = el.textContent;
  el.textContent = '';
  el.classList.add('renaming');
  el.append(input);
  let done = false;
  const finish = (commit) => {
    if (done) return;
    done = true;
    active = null;
    const value = input.value;
    el.classList.remove('renaming');
    input.remove();
    el.textContent = prev;
    onDone?.();
    if (commit && value.trim() !== original) {
      Promise.resolve(onCommit(value.trim())).catch((err) => toast(err.message || String(err), { kind: 'error' }));
    }
  };
  active = { finish };
  const stop = (e) => e.stopPropagation();
  for (const ev of ['click', 'mousedown', 'dblclick', 'auxclick', 'contextmenu', 'dragstart']) input.addEventListener(ev, stop);
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      const err = value_ok(path, input.value);
      if (err) { input.classList.add('invalid'); input.title = err; toast(err, { kind: 'error' }); return; }
      finish(true);
    }
  });
  input.addEventListener('input', () => {
    const err = input.value.trim() === original ? null : validateBase(path, input.value);
    input.classList.toggle('invalid', Boolean(err));
    input.title = err || '';
  });
  // Perder o foco confirma, a menos que o nome seja inválido (então cancela, sem gravar nada).
  input.addEventListener('blur', () => finish(!validateBase(path, input.value) || input.value.trim() === original));
  input.focus();
  input.select();
  return () => finish(false);
}

function value_ok(path, raw) {
  return raw.trim() === splitName(baseName(path)).base ? null : validateBase(path, raw);
}
