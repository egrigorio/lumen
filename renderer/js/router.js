// Navegação: vistas fixas (início, flashcards, quizzes, progresso…) e abas de arquivos.
import { emit } from './state.js';

const saved = (() => { try { return JSON.parse(localStorage.getItem('lumen.ui') || '{}'); } catch { return {}; } })();

export const ui = {
  route: { type: 'view', name: 'home', params: {} },
  tabs: Array.isArray(saved.tabs) ? saved.tabs : [],
  sidebarHidden: Boolean(saved.sidebarHidden),
  inspectorHidden: Boolean(saved.inspectorHidden),
  history: [],
  future: [],
};

export function saveUi() {
  try {
    localStorage.setItem('lumen.ui', JSON.stringify({ tabs: ui.tabs, sidebarHidden: ui.sidebarHidden, inspectorHidden: ui.inspectorHidden }));
  } catch {}
}

const sameRoute = (a, b) => a.type === b.type && a.name === b.name && a.path === b.path
  && JSON.stringify(a.params || {}) === JSON.stringify(b.params || {});

// Uma vista pode registrar um guarda (ex.: sessão de revisão no meio) que é chamado antes de sair.
let leaveGuard = null;
export function setLeaveGuard(fn) { leaveGuard = fn; }

export function navigate(route, { record = true } = {}) {
  const next = { params: {}, ...route };
  if (sameRoute(next, ui.route)) return;
  if (leaveGuard) { const g = leaveGuard; leaveGuard = null; g(); }
  if (record) { ui.history.push(ui.route); ui.future = []; if (ui.history.length > 100) ui.history.shift(); }
  ui.route = next;
  if (next.type === 'file' && !ui.tabs.includes(next.path)) ui.tabs.push(next.path);
  saveUi();
  emit('route', next);
}

export const openView = (name, params = {}) => navigate({ type: 'view', name, params });
export const openFile = (path) => navigate({ type: 'file', path });

export function closeTab(path) {
  const i = ui.tabs.indexOf(path);
  if (i === -1) return;
  ui.tabs.splice(i, 1);
  ui.history = ui.history.filter((r) => r.path !== path);
  ui.future = ui.future.filter((r) => r.path !== path);
  if (ui.route.type === 'file' && ui.route.path === path) {
    const neighbour = ui.tabs[i] || ui.tabs[i - 1];
    navigate(neighbour ? { type: 'file', path: neighbour } : { type: 'view', name: 'home' }, { record: false });
  } else {
    saveUi();
    emit('tabs');
  }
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
