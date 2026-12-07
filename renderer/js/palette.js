// Paleta de comandos: abrir arquivos rapidamente (⌘P) e buscar texto dentro das notas (⌘⇧F).
import { h, clear, ico, baseName, dirName, debounce } from './dom.js';
import { state, subject, subjectOf, recentFiles, hasFeature } from './state.js';
import { openFile, openView } from './router.js';
import { openSettings } from './views/settings.js';
import { kindOf } from './lib/filetypes.js';

const api = window.lumen;
let open = null;

function buildCommands(onSpaces) {
  return [
    onSpaces && { label: 'Todos os espaços', icon: 'grid', run: onSpaces },
    { label: 'Início', icon: 'home', run: () => openView('home') },
    hasFeature('review') && { label: 'Flashcards', icon: 'cards', run: () => openView('cards') },
    hasFeature('review') && { label: 'Revisar cartões de hoje', icon: 'play', run: () => openView('review', {}) },
    hasFeature('review') && { label: 'Quizzes', icon: 'quiz', run: () => openView('quiz') },
    hasFeature('gamification') && { label: 'Progresso', icon: 'chart', run: () => openView('stats') },
    { label: 'Configurações', icon: 'settings', run: () => openSettings() },
  ].filter(Boolean);
}

function scoreFile(path, tokens) {
  const lower = path.toLowerCase();
  const name = baseName(lower);
  let score = 0;
  for (const t of tokens) {
    const inName = name.indexOf(t);
    if (inName !== -1) score += inName === 0 ? 30 : 20;
    else if (lower.includes(t)) score += 5;
    else return -1;
  }
  return score - path.length / 200;
}

export function openPalette(mode = 'files', { onSpaces = null } = {}) {
  if (open) { open.setMode(mode); return; }
  const COMMANDS = buildCommands(onSpaces);
  let items = [];
  let selected = 0;
  let currentMode = mode;
  let searchToken = 0;
  const input = h('input', { class: 'palette-input', spellcheck: false, autocomplete: 'off', 'aria-label': 'Buscar' });
  const list = h('div', { class: 'palette-list', role: 'listbox' });
  const hint = h('div', { class: 'palette-hint muted small' });
  const modeBtn = (m, label) => h('button', { class: `palette-mode ${currentMode === m ? 'active' : ''}`, onClick: () => setMode(m) }, label);
  const modes = h('div', { class: 'palette-modes' });
  const box = h('div', { class: 'palette', role: 'dialog', 'aria-label': 'Abrir rapidamente' },
    h('div', { class: 'palette-top' }, ico('search', 16), input, modes), list, hint);
  const backdrop = h('div', { class: 'palette-backdrop', onMousedown: (e) => { if (e.target === backdrop) close(); } }, box);

  const close = () => { backdrop.remove(); open = null; };
  const choose = (item) => { close(); item.run(); };

  const paint = () => {
    clear(list);
    if (!items.length) {
      list.append(h('div', { class: 'palette-empty muted' }, input.value.trim()
        ? (currentMode === 'search' ? 'Nada encontrado nas notas.' : 'Nenhum arquivo corresponde.')
        : (currentMode === 'search' ? 'Digite pelo menos 2 letras para buscar no texto das notas.' : 'Digite para procurar.')));
      return;
    }
    items.forEach((item, i) => {
      const el = h('div', { class: `palette-item ${i === selected ? 'selected' : ''}`, role: 'option', 'aria-selected': String(i === selected),
        onMousemove: () => { if (selected !== i) { selected = i; paint(); } }, onClick: () => choose(item) },
      ico(item.icon, 16), h('div', { class: 'palette-item-text' }, h('span', { class: 'palette-title' }, item.title), item.sub && h('span', { class: 'palette-sub muted' }, item.sub)),
      item.tag && h('span', { class: 'pill' }, item.tag));
      list.append(el);
      if (i === selected) el.scrollIntoView({ block: 'nearest' });
    });
  };

  const fileItem = (path) => {
    const sid = subjectOf(path);
    return { title: baseName(path), sub: dirName(path), icon: kindOf(baseName(path)).icon, tag: sid ? subject(sid).name : null, run: () => openFile(path) };
  };

  const updateFiles = () => {
    const q = input.value.trim().toLowerCase();
    if (!q) {
      items = [...recentFiles(8).map(fileItem), ...COMMANDS.map((c) => ({ title: c.label, icon: c.icon, tag: 'Ir para', run: c.run }))];
    } else {
      const tokens = q.split(/\s+/);
      const scored = [];
      for (const p of state.index) { const s = scoreFile(p, tokens); if (s >= 0) scored.push([s, p]); }
      scored.sort((a, b) => b[0] - a[0]);
      items = [
        ...COMMANDS.filter((c) => c.label.toLowerCase().includes(q)).map((c) => ({ title: c.label, icon: c.icon, tag: 'Ir para', run: c.run })),
        ...scored.slice(0, 40).map(([, p]) => fileItem(p)),
      ];
    }
    selected = 0;
    paint();
  };

  const updateSearch = debounce(async () => {
    const q = input.value.trim();
    const token = ++searchToken;
    if (q.length < 2) { items = []; paint(); return; }
    let results = [];
    try { results = await api.vault.search(q); } catch {}
    if (token !== searchToken) return;
    items = results.flatMap((r) => r.matches.map((m) => ({
      title: h('span', null, m.before, h('mark', null, m.match), m.after),
      sub: `${r.path} · linha ${m.line}`,
      icon: 'file-text',
      run: () => openFile(r.path, { find: { query: m.match || q, line: m.line } }),
    })));
    selected = 0;
    paint();
  }, 160);

  const update = () => (currentMode === 'search' ? updateSearch() : updateFiles());

  function setMode(m) {
    currentMode = m;
    clear(modes).append(modeBtn('files', 'Arquivos'), modeBtn('search', 'Texto das notas'));
    input.placeholder = m === 'search' ? 'Buscar dentro das notas…' : 'Abrir arquivo ou ir para…';
    hint.textContent = '↑↓ navegar · ↩ abrir · esc fechar';
    items = [];
    update();
    input.focus();
  }

  input.addEventListener('input', update);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); selected = Math.min(items.length - 1, selected + 1); paint(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); selected = Math.max(0, selected - 1); paint(); }
    else if (e.key === 'Enter') { e.preventDefault(); if (items[selected]) choose(items[selected]); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === 'Tab') { e.preventDefault(); setMode(currentMode === 'files' ? 'search' : 'files'); }
  });

  document.getElementById('modals').append(backdrop);
  open = { setMode };
  setMode(mode);
}
