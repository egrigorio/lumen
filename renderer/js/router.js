// Navegação: vistas fixas (início, flashcards, quizzes, progresso…), abas de arquivos e painel lateral (abas lado a lado).
import { emit } from './state.js';

let currentSpaceKey = 'lumen.ui';
const readSaved = (spaceId) => {
  const key = spaceId ? `lumen.ui.${spaceId}` : 'lumen.ui';
  try {
    const raw = localStorage.getItem(key);
    if (raw) return JSON.parse(raw);
    if (spaceId === 'study-default') return JSON.parse(localStorage.getItem('lumen.ui') || '{}');
    // Layout global (barra lateral/inspetor) permanece se ainda não houver entrada para este espaço.
    const fallback = JSON.parse(localStorage.getItem('lumen.ui') || '{}');
    return { sidebarHidden: fallback.sidebarHidden, inspectorHidden: fallback.inspectorHidden };
  } catch { return {}; }
};
const saved = readSaved(null);

export const ui = {
  route: { type: 'view', name: 'home', params: {} },
  tabs: Array.isArray(saved.tabs) ? saved.tabs : [],
  // Aba temporária (pré-visualização, estilo VS Code): no máximo uma por vez; substituída por clique simples.
  previewTab: typeof saved.previewTab === 'string' ? saved.previewTab : null,
  sidebarHidden: Boolean(saved.sidebarHidden),
  inspectorHidden: Boolean(saved.inspectorHidden),
  // Painel da direita: caminho do arquivo mostrado ao lado (ou null). O painel principal segue `route`.
  split: typeof saved.split === 'string' ? saved.split : null,
  // Painel ativo ('main' ou 'side'): recebe os arquivos abertos, o ⌘F, o ⌘E e o inspetor.
  focus: 'main',
  history: [],
  future: [],
};
if (ui.split && !ui.tabs.includes(ui.split)) ui.split = null;
if (ui.previewTab && !ui.tabs.includes(ui.previewTab)) ui.previewTab = null;

export function saveUi() {
  try {
    localStorage.setItem(currentSpaceKey, JSON.stringify({
      tabs: ui.tabs, previewTab: ui.previewTab, sidebarHidden: ui.sidebarHidden, inspectorHidden: ui.inspectorHidden, split: ui.split,
    }));
  } catch {}
}

export function loadSpaceUi(spaceId) {
  currentSpaceKey = spaceId ? `lumen.ui.${spaceId}` : 'lumen.ui';
  const s = readSaved(spaceId);
  leaveGuard = null;
  ui.route = { type: 'view', name: 'home', params: {} };
  ui.tabs = Array.isArray(s.tabs) ? s.tabs : [];
  ui.previewTab = typeof s.previewTab === 'string' && ui.tabs.includes(s.previewTab) ? s.previewTab : null;
  ui.split = typeof s.split === 'string' && ui.tabs.includes(s.split) ? s.split : null;
  if (typeof s.sidebarHidden === 'boolean') ui.sidebarHidden = s.sidebarHidden;
  if (typeof s.inspectorHidden === 'boolean') ui.inspectorHidden = s.inspectorHidden;
  ui.focus = 'main';
  ui.history = [];
  ui.future = [];
  saveUi();
}

const sameRoute = (a, b) => a.type === b.type && a.name === b.name && a.path === b.path
  && JSON.stringify(a.params || {}) === JSON.stringify(b.params || {});

// Uma vista pode registrar um guarda (ex.: sessão de revisão no meio) que é chamado antes de sair.
let leaveGuard = null;
export function setLeaveGuard(fn) { leaveGuard = fn; }

function setFocusQuiet(pane) {
  if (ui.focus === pane) return false;
  ui.focus = pane;
  return true;
}

function upsertTab(path, { preview = false, otherPanePath = null } = {}) {
  if (ui.tabs.includes(path)) {
    if (!preview && ui.previewTab === path) {
      ui.previewTab = null;
      return { pinned: true };
    }
    return { pinned: false };
  }
  if (preview) {
    const old = ui.previewTab;
    const idx = old ? ui.tabs.indexOf(old) : -1;
    if (idx !== -1 && old !== otherPanePath) ui.tabs[idx] = path;
    else ui.tabs.push(path);
    ui.previewTab = path;
  } else {
    ui.tabs.push(path);
  }
  return { pinned: false };
}

export function isPreviewTab(path) {
  return Boolean(path) && ui.previewTab === path;
}

// Promove a aba temporária atual para aba fixa.
export function pinTab(path) {
  if (!path || ui.previewTab !== path) return false;
  ui.previewTab = null;
  saveUi();
  emit('tabs');
  return true;
}

export function navigate(route, { record = true, preview = false } = {}) {
  const next = { params: {}, ...route };
  const focusChanged = setFocusQuiet('main');
  if (sameRoute(next, ui.route)) {
    const promoted = next.type === 'file' && !preview && ui.previewTab === next.path;
    if (promoted) { ui.previewTab = null; saveUi(); emit('tabs'); }
    if (focusChanged) emit('focus');
    return;
  }
  if (leaveGuard) { const g = leaveGuard; leaveGuard = null; g(); }
  if (record) { ui.history.push(ui.route); ui.future = []; if (ui.history.length > 100) ui.history.shift(); }
  ui.route = next;
  if (next.type === 'file') upsertTab(next.path, { preview, otherPanePath: ui.split });
  saveUi();
  emit('route', next);
  if (focusChanged) emit('focus');
}

export const openView = (name, params = {}) => navigate({ type: 'view', name, params });

let pendingFind = null;
export function consumePendingFind(path) {
  if (!pendingFind || pendingFind.path !== path) return null;
  const hit = pendingFind;
  pendingFind = null;
  return hit;
}

// Abre no painel ativo. `side: true` força o painel da direita (cria a divisão se preciso).
export function openFile(path, { side = false, preview = false, find = null } = {}) {
  if (find && find.query) {
    pendingFind = { path, query: String(find.query), line: Number.isInteger(find.line) ? find.line : null };
  }
  if (side || (ui.split && ui.focus === 'side')) {
    const res = openSide(path, { preview });
    if (find && ui.split === path) emit('split');
    return res;
  }
  const same = ui.route.type === 'file' && ui.route.path === path;
  const res = navigate({ type: 'file', path }, { preview });
  if (find && same) emit('route', ui.route);
  return res;
}

export function openSide(path, { preview = false } = {}) {
  const mainPath = ui.route.type === 'file' ? ui.route.path : null;
  const { pinned } = upsertTab(path, { preview, otherPanePath: mainPath });
  const changed = ui.split !== path;
  ui.split = path;
  const focusChanged = setFocusQuiet('side');
  saveUi();
  if (changed) emit('split');
  else {
    if (pinned) emit('tabs');
    if (focusChanged) emit('focus');
  }
}

export function closeSplit() {
  if (!ui.split) return;
  ui.split = null;
  ui.focus = 'main';
  saveUi();
  emit('split');
}

// Divide a tela: mostra ao lado a aba vizinha (ou o mesmo arquivo, se for a única aba).
export function toggleSplit() {
  if (ui.split) return closeSplit();
  const mainPath = ui.route.type === 'file' ? ui.route.path : null;
  const other = ui.tabs.find((p) => p !== mainPath) || mainPath;
  if (other) openSide(other);
}

export function setFocus(pane) {
  if (pane === 'side' && !ui.split) pane = 'main';
  if (setFocusQuiet(pane)) emit('focus');
}

export const focusedPath = () => (ui.focus === 'side' && ui.split ? ui.split : ui.route.type === 'file' ? ui.route.path : null);

export function closeTab(path) {
  const i = ui.tabs.indexOf(path);
  if (i === -1) return;
  ui.tabs.splice(i, 1);
  if (ui.previewTab === path) ui.previewTab = null;
  ui.history = ui.history.filter((r) => r.path !== path);
  ui.future = ui.future.filter((r) => r.path !== path);
  if (ui.split === path) { ui.split = null; ui.focus = 'main'; emit('split'); }
  if (ui.route.type === 'file' && ui.route.path === path) {
    const neighbour = ui.tabs[i] || ui.tabs[i - 1];
    navigate(neighbour ? { type: 'file', path: neighbour } : { type: 'view', name: 'home' }, { record: false });
  } else {
    saveUi();
    emit('tabs');
  }
}

// Arquivo renomeado: troca o caminho nas abas, no painel lateral, na rota e no histórico (não emite; o app redesenha).
export function renamePath(from, to) {
  ui.tabs = ui.tabs.map((p) => (p === from ? to : p)).filter((p, i, a) => a.indexOf(p) === i);
  if (ui.previewTab === from) ui.previewTab = to;
  if (ui.split === from) ui.split = to;
  const fix = (r) => (r.type === 'file' && r.path === from ? { ...r, path: to } : r);
  ui.route = fix(ui.route);
  ui.history = ui.history.map(fix);
  ui.future = ui.future.map(fix);
  saveUi();
}

// Move uma aba para `index` (posição final na lista, já sem a própria aba).
export function moveTab(path, index) {
  const from = ui.tabs.indexOf(path);
  if (from === -1) return;
  ui.tabs.splice(from, 1);
  ui.tabs.splice(Math.max(0, Math.min(index, ui.tabs.length)), 0, path);
  if (ui.previewTab === path) ui.previewTab = null;
  saveUi();
  emit('tabs');
}

export function goBack() {
  const prev = ui.history.pop();
  if (!prev) return;
  ui.future.push(ui.route);
  navigate(prev, { record: false });
}

export function goForward() {
  const next = ui.future.pop();
  if (!next) return;
  ui.history.push(ui.route);
  navigate(next, { record: false });
}

export function toggleSidebar() {
  ui.sidebarHidden = !ui.sidebarHidden;
  saveUi();
  emit('layout');
}

export function toggleInspector() {
  ui.inspectorHidden = !ui.inspectorHidden;
  saveUi();
  emit('layout');
}

export function showInspector() {
  if (!ui.inspectorHidden) return;
  ui.inspectorHidden = false;
  saveUi();
  emit('layout');
}
