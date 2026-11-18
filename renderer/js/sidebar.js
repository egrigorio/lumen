// Barra lateral: navegação principal e árvore de arquivos (carregada pasta a pasta).
import { h, clear, ico, contextMenu, promptDialog, toast, baseName, dirName } from './dom.js';
import { state, on, subject, setSubjectIds, cardCounts, streak, levelInfo, today, refreshIndex, fileMeta } from './state.js';
import { ui, openView, openFile } from './router.js';
import { kindOf } from './lib/filetypes.js';
import { openGenerate } from './generate.js';
import { createDocxIn } from './docx-editor.js';
import { attachFolderToChat } from './assistant.js';

const api = window.lumen;
const NAV = [
  { name: 'home', label: 'Início', icon: 'home' },
  { name: 'cards', label: 'Flashcards', icon: 'cards' },
  { name: 'quiz', label: 'Quizzes', icon: 'quiz' },
  { name: 'stats', label: 'Progresso', icon: 'chart' },
  { name: 'agent', label: 'Agente de IA', icon: 'sparkles' },
];

const expanded = new Set((() => { try { return JSON.parse(localStorage.getItem('lumen.expanded') || '[]'); } catch { return []; } })());
const children = new Map(); // dir -> entries
let navEl; let treeEl; let footerEl;

const saveExpanded = () => localStorage.setItem('lumen.expanded', JSON.stringify([...expanded]));

const GEN_KINDS = ['markdown', 'pdf', 'text', 'code', 'notebook', 'docx'];

async function load(dir) {
  try { children.set(dir, await api.vault.list(dir)); } catch { children.delete(dir); expanded.delete(dir); }
  return children.get(dir) || [];
}

export async function createNoteIn(dir) {
  const name = await promptDialog({ title: 'Nova nota', label: `Em ${dir || 'pasta de estudo'}`, placeholder: 'Título da nota' });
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
      if (!attachFolderToChat(entry.path)) toast('Abra um arquivo para conversar: o assistente fica no painel ao lado dele.');
    } },
    '-',
    { label: 'Nova nota aqui', icon: 'edit', run: () => createNoteIn(dir) },
    { label: 'Novo documento do Word aqui', icon: 'file-doc', run: () => createDocxIn(dir) },
    { label: 'Nova pasta…', icon: 'folder', run: async () => {
      const name = await promptDialog({ title: 'Nova pasta', label: `Em ${dir || 'pasta de estudo'}`, placeholder: 'Nome da pasta' });
      if (!name) return;
      try { await api.vault.createFolder(dir, name); expanded.add(dir); await load(dir); renderTree(); } catch (err) { toast(err.message, { kind: 'error' }); }
    } },
    { label: 'Adicionar conteúdo…', icon: 'plus', run: () => importInto(dir) },
    !entry.dir && GEN_KINDS.includes(kind) && '-',
    !entry.dir && GEN_KINDS.includes(kind) && { label: 'Gerar flashcards…', icon: 'sparkles', run: () => openGenerate({ path: entry.path, kind: 'cards' }) },
    !entry.dir && GEN_KINDS.includes(kind) && { label: 'Gerar quiz…', icon: 'quiz', run: () => openGenerate({ path: entry.path, kind: 'quiz' }) },
    !entry.dir && GEN_KINDS.includes(kind) && { label: 'Gerar resumo…', icon: 'file-text', run: () => openGenerate({ path: entry.path, kind: 'summary' }) },
    !entry.dir && GEN_KINDS.includes(kind) && { label: 'Perguntar ao agy…', icon: 'brain', run: () => openGenerate({ path: entry.path, kind: 'ask' }) },
  ]);
}

function row(entry, depth) {
  const isSubject = depth === 0 && entry.dir;
  const open = expanded.has(entry.path);
  const active = ui.route.type === 'file' && ui.route.path === entry.path;
  const meta = entry.dir ? null : fileMeta(entry.path);
  let leading;
  if (isSubject) leading = h('span', { class: 'tree-emoji' }, subject(entry.path).emoji);
  else if (entry.dir) leading = ico(open ? 'folder-open' : 'folder', 15, 'tree-ico');
  else leading = ico(kindOf(entry.name).icon, 15, 'tree-ico');

  const due = isSubject ? cardCounts(entry.path).due : 0;
  const el = h('div', {
    class: `tree-row ${entry.dir ? 'dir' : 'file'} ${active ? 'active' : ''} ${isSubject ? 'subject' : ''}`,
    style: { paddingLeft: `${8 + depth * 14}px` },
    role: 'treeitem',
    tabIndex: 0,
    title: entry.path,
    'aria-expanded': entry.dir ? String(open) : null,
    dataset: { path: entry.path },
    onClick: async (e) => {
      if (entry.dir) {
        if (open) expanded.delete(entry.path); else { expanded.add(entry.path); await load(entry.path); }
        saveExpanded();
        renderTree();
      } else openFile(entry.path, { side: e.altKey });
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
  meta?.status === 'done' && ico('check', 12, 'tree-done'),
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
    container.append(row(entry, depth));
    if (entry.dir && expanded.has(entry.path)) {
      if (!children.has(entry.path)) { load(entry.path).then(renderTree); continue; }
      renderLevel(entry.path, depth + 1, container);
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

function renderFooter() {
  clear(footerEl);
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
    h('button', { class: 'icon-btn', title: 'Configurações (⌘,)', 'aria-label': 'Configurações', onClick: () => openView('settings') }, ico('settings', 16)),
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

export async function initSidebar(root) {
  navEl = h('nav', { class: 'nav' });
  treeEl = h('div', { class: 'tree', role: 'tree' });
  footerEl = h('div', { class: 'side-footer' });
  const head = h('div', { class: 'section-label' }, h('span', null, 'Cadeiras'),
    h('span', { class: 'section-actions' },
      h('button', { class: 'icon-btn tiny', title: 'Nova nota (⌘N)', 'aria-label': 'Nova nota', onClick: () => createNoteIn(currentDir()) }, ico('edit', 13)),
      h('button', { class: 'icon-btn tiny', title: 'Adicionar conteúdo', 'aria-label': 'Adicionar conteúdo', onClick: () => importInto(currentDir()) }, ico('plus', 14))));
  root.append(h('div', { class: 'side-drag' }), navEl, head, treeEl, footerEl);

  // Soltar arquivos no espaço vazio da árvore importa para a pasta atual.
  treeEl.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); });
  treeEl.addEventListener('drop', (e) => {
    if (e.target.closest('.tree-row.dir')) return;
    e.preventDefault();
    const paths = [...e.dataTransfer.files].map((f) => api.system.pathForFile(f)).filter(Boolean);
    if (paths.length) importInto(currentDir(), paths);
  });

  on('route', () => { renderNav(); renderTree(); if (ui.route.type === 'file') revealPath(ui.route.path); });
  on('change', (what) => {
    renderFooter();
    if (what !== 'time') { renderNav(); renderTree(); }
  });

  api.vault.onChanged(async (paths) => {
    const dirs = new Set(paths.map(dirName));
    for (const p of paths) dirs.add(dirName(dirName(p)));
    await Promise.all([...dirs].filter((d) => children.has(d)).map((d) => load(d)));
    setSubjectIds((children.get('') || []).filter((e) => e.dir).map((e) => e.path));
    renderTree();
    await refreshIndex();
  });

  await reloadTree();
  renderFooter();
}

// Pasta "atual" para criar notas/importar: a do arquivo aberto, ou a primeira cadeira.
export function currentDir() {
  if (ui.route.type === 'file') return dirName(ui.route.path);
  if (ui.route.params?.subject) return ui.route.params.subject;
  const first = (children.get('') || []).find((e) => e.dir);
  return first ? first.path : '';
}
