// Inicialização do renderer: shell (barra lateral, barra de ferramentas, abas), rotas, atalhos e contador de estudo.
import { h, clear, ico, toast, baseName, stripExt, contextMenu, PLATFORM, isModKey, fmtShortcut } from './dom.js';
import * as store from './state.js';
import { ui, openView, openFile, openSide, closeTab, closeSplit, toggleSplit, setFocus, focusedPath, goBack, goForward, toggleSidebar, toggleInspector, navigate, renamePath, moveTab, loadSpaceUi, pinTab, consumePendingFind } from './router.js';
import { startRename } from './rename.js';
import { movePosition } from './positions.js';
import { initSidebar, switchSidebarSpace, createNoteIn, importInto, currentDir, reloadTree } from './sidebar.js';
import { renderFile } from './viewer.js';
import { openPalette } from './palette.js';
import { renderHome } from './views/home.js';
import { renderCards, renderReview, openCardEditor } from './views/cards.js';
import { renderQuizList, renderQuizRun } from './views/quiz.js';
import { renderStats } from './views/stats.js';
import { openSettings, closeSettings, chooseVault } from './views/settings.js';
import { renderAgent } from './views/agent.js';
import { renderSpacesHub } from './views/spaces.js';
import { openOnboarding } from './views/onboarding.js';
import { resetHomeChats } from './home-chat.js';
import { initStudyFiles, withStudySyncHeld } from './studyfiles.js';
import { pendingDocxSaves } from './docx-editor.js';
import { pendingPptxSaves } from './pptx-editor.js';
import { createWebDock } from './web-dock.js';
import { kindOf } from './lib/filetypes.js';

const api = window.lumen;
const VIEWS = {
  home: renderHome,
  cards: renderCards,
  review: renderReview,
  quiz: renderQuizList,
  'quiz-run': renderQuizRun,
  stats: renderStats,
  agent: renderAgent,
};
const VIEW_TITLES = { home: 'Início', cards: 'Flashcards', review: 'Revisão', quiz: 'Quizzes', 'quiz-run': 'Quiz', stats: 'Progresso', agent: 'Agente de IA' };
const TICK_SECONDS = 15;
const IDLE_LIMIT = 120;

const MAX_CACHED_VIEWS = 10;

let els = {};
let inHub = true;
let hubCleanup = null;

// ---------- Painéis ----------
// Cada arquivo aberto vira uma vista viva (DOM, PDF carregado, posição de rolagem) guardada em `cache`.
// Trocar de aba só esconde/mostra a vista: nada é recarregado. Vistas fixas (Início, Flashcards…) são recriadas.
const cache = new Map(); // chave `${pane}\n${path}` → { key, pane, path, host, insp, handle, used }
const panes = { main: { name: 'main', el: null, current: null }, side: { name: 'side', el: null, current: null } };

const focusedEntry = () => {
  const cur = panes[ui.split && ui.focus === 'side' ? 'side' : 'main'].current;
  return cur && cur.path ? cur : null;
};

function destroyEntry(entry) {
  try { entry.handle?.cleanup?.(); } catch (err) { console.error(err); }
  entry.host.remove();
  if (entry.key) cache.delete(entry.key);
}

function hideEntry(entry) {
  if (!entry) return;
  if (!entry.path) { destroyEntry(entry); return; }
  try { entry.handle?.onHide?.(); } catch (err) { console.error(err); }
  entry.host.classList.add('is-hidden');
}

function showEntry(pane, entry) {
  if (pane.current === entry) return;
  hideEntry(pane.current);
  pane.current = entry;
  entry.host.classList.remove('is-hidden');
  entry.used = Date.now();
  try { entry.handle?.onShow?.(); } catch (err) { console.error(err); }
}

function showFileIn(pane, path) {
  const key = `${pane.name}\n${path}`;
  let entry = cache.get(key);
  if (!entry) {
    const host = h('div', { class: 'view-host is-hidden' });
    const insp = h('div', { class: 'insp-host' });
    pane.el.append(host);
    entry = { key, pane: pane.name, path, host, insp, used: Date.now() };
    cache.set(key, entry);
    entry.handle = renderFile(host, path, insp, {
      pane: pane.name,
      onClosePane: pane.name === 'side' ? closeSplit : null,
      onSplit: pane.name === 'main' ? toggleSplit : null,
    });
  }
  showEntry(pane, entry);
  const hit = consumePendingFind(path);
  if (hit) entry.handle.findQuery?.(hit.query, { line: hit.line });
}

function showViewIn(pane, route) {
  const host = h('div', { class: 'view-host' });
  pane.el.append(host);
  const entry = { host, used: Date.now() };
  hideEntry(pane.current);
  pane.current = entry;
  const render = VIEWS[route.name] || renderHome;
  const cleanup = render(host, route.params || {});
  entry.handle = { cleanup: typeof cleanup === 'function' ? cleanup : null };
}

// Descarta vistas de abas fechadas e, acima do limite, as menos usadas que não estão à vista.
function evictViews() {
  const visible = new Set([panes.main.current, panes.side.current]);
  for (const entry of [...cache.values()]) {
    if (!visible.has(entry) && !ui.tabs.includes(entry.path)) destroyEntry(entry);
  }
  const hidden = [...cache.values()].filter((e) => !visible.has(e)).sort((a, b) => a.used - b.used);
  while (cache.size > MAX_CACHED_VIEWS && hidden.length) destroyEntry(hidden.shift());
}

function syncInspector() {
  const entry = focusedEntry();
  if (els.inspector.firstChild !== entry?.insp) {
    clear(els.inspector);
    if (entry) els.inspector.append(entry.insp);
  }
}

// ---------- Reordenar abas e renomear ----------
let dragTab = null; // caminho da aba que está sendo arrastada (só quando vem da barra de abas)
let lastPinned = null; // evita iniciar renomeação logo após fixar uma aba temporária com duplo clique

function clearTabDrop() {
  for (const t of els.tabs.querySelectorAll('.drop-before, .drop-after')) t.classList.remove('drop-before', 'drop-after');
}

// Posição de inserção (0..n, na lista original) para o cursor em `x`, e o índice final da aba depois de movida.
function tabSlot(x) {
  const tabs = [...els.tabs.querySelectorAll('.tab')];
  let slot = tabs.length;
  for (let i = 0; i < tabs.length; i++) {
    const r = tabs[i].getBoundingClientRect();
    if (x < r.left + r.width / 2) { slot = i; break; }
  }
  const from = ui.tabs.indexOf(dragTab);
  return { tabs, slot, final: from !== -1 && from < slot ? slot - 1 : slot, from };
}

function setupTabDnd() {
  els.tabs.addEventListener('dragover', (e) => {
    if (!dragTab) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    clearTabDrop();
    const { tabs, slot, final, from } = tabSlot(e.clientX);
    if (final === from) return; // não mudaria nada
    if (slot < tabs.length) tabs[slot].classList.add('drop-before');
    else tabs[tabs.length - 1]?.classList.add('drop-after');
  });
  els.tabs.addEventListener('dragleave', (e) => { if (!els.tabs.contains(e.relatedTarget)) clearTabDrop(); });
  els.tabs.addEventListener('drop', (e) => {
    if (!dragTab) return;
    e.preventDefault();
    const { final, from } = tabSlot(e.clientX);
    const path = dragTab;
    dragTab = null;
    clearTabDrop();
    if (final !== from) moveTab(path, final);
  });
  // Duplo clique numa aba temporária fixa a aba; numa aba fixa, renomeia o arquivo (no título ou na barra do arquivo).
  // Delegado: as abas são redesenhadas a cada clique, então um ouvinte por elemento perderia o evento.
  els.tabs.addEventListener('dblclick', (e) => {
    if (e.target.closest('.tab-close')) return;
    const tab = e.target.closest('.tab');
    const path = tab?.dataset.path;
    if (!path) return;
    if (ui.previewTab === path) { e.preventDefault(); pinTab(path); return; }
    if (lastPinned && lastPinned.path === path && Date.now() - lastPinned.at < 400) {
      lastPinned = null;
      e.preventDefault();
      return;
    }
    const title = e.target.closest('.tab-title');
    if (title) { e.preventDefault(); beginRename(title, path); }
  });
  els.panes.addEventListener('dblclick', (e) => {
    const crumb = e.target.closest('.crumb.current');
    if (!crumb) return;
    const pane = Object.values(panes).find((p) => p.el.contains(crumb));
    const path = pane?.current?.path;
    if (path) { e.preventDefault(); beginRename(crumb, path); }
  });
}

function beginRename(el, path) {
  if (!store.state.index.includes(path)) return;
  startRename(el, path, (base) => doRename(path, base));
}

// Renomeia no vault e atualiza tudo o que apontava para o caminho antigo. Só renomeia: o main recusa sobrescrever.
async function doRename(path, base) {
  return withStudySyncHeld(() => doRenameInner(path, base));
}

async function doRenameInner(path, base) {
  // As vistas do arquivo são descartadas antes (o cleanup grava posição e salva edições pendentes no caminho antigo).
  const dropped = [...cache.values()].filter((e) => e.path === path);
  for (const entry of dropped) {
    for (const p of Object.values(panes)) if (p.current === entry) p.current = null;
    destroyEntry(entry);
  }
  while (pendingDocxSaves.size) await Promise.allSettled([...pendingDocxSaves]);
  while (pendingPptxSaves.size) await Promise.allSettled([...pendingPptxSaves]);
  let to;
  try {
    to = await api.vault.rename(path, base);
  } catch (err) {
    renderRoute(); renderSplit();
    throw err;
  }
  if (to !== path) {
    movePosition(path, to);
    store.movePath(path, to);
    renamePath(path, to);
  }
  renderRoute();
  renderSplit();
  await store.refreshIndex();
  store.commit('fileMeta'); // a árvore da barra lateral se redesenha
  if (to !== path) toast(`Renomeado para ${baseName(to)}`);
}

function renderTabs() {
  clear(els.tabs);
  const mainPath = ui.route.type === 'file' ? ui.route.path : null;
  const focused = focusedPath();
  for (const path of ui.tabs) {
    const active = path === focused;
    const visible = !active && (path === mainPath || path === ui.split);
    const isPreview = path === ui.previewTab;
    const tab = h('div', { class: `tab ${active ? 'active' : ''} ${visible ? 'visible' : ''} ${isPreview ? 'is-preview' : ''}`, title: isPreview ? `${path}\nPré-visualização · ⌥ clique: abrir ao lado · duplo clique: fixar aba` : `${path}\n⌥ clique: abrir ao lado · duplo clique: renomear`, role: 'tab', 'aria-selected': String(active), draggable: 'true', 'data-path': path,
      onClick: (e) => {
        if (isPreview && e.detail >= 2) {
          lastPinned = { path, at: Date.now() };
          pinTab(path);
          return;
        }
        openFile(path, { side: e.altKey, preview: isPreview });
      },
      onAuxclick: (e) => { if (e.button === 1) closeTab(path); },
      onDragstart: (e) => {
        e.dataTransfer.setData('text/lumen-path', path);
        e.dataTransfer.setData('text/lumen-tab', path);
        e.dataTransfer.effectAllowed = 'move';
        dragTab = path;
        document.body.classList.add('dragging-tab');
      },
      onDragend: () => { dragTab = null; clearTabDrop(); document.body.classList.remove('dragging-tab'); els.dropHint.className = 'drop-hint'; },
      onContextmenu: (e) => contextMenu(e, [
        isPreview && { label: 'Fixar aba', run: () => pinTab(path) },
        isPreview && '-',
        { label: 'Abrir ao lado', run: () => openSide(path) },
        ui.split && { label: 'Abrir no painel esquerdo', run: () => openFile(path, { side: false }) },
        '-',
        { label: 'Fechar aba', run: () => closeTab(path) },
        { label: 'Fechar as outras', run: () => { for (const p of [...ui.tabs]) if (p !== path) closeTab(p); } },
        '-',
        { label: 'Mostrar no Finder', run: () => api.shell.reveal(path) },
      ].filter(Boolean)) },
    ico(kindOf(baseName(path)).icon, 13),
    h('span', { class: 'tab-title' }, stripExt(baseName(path))),
    h('button', { class: 'tab-close', 'aria-label': 'Fechar aba', onClick: (e) => { e.stopPropagation(); closeTab(path); } }, ico('x', 11)));
    els.tabs.append(tab);
    if (active) tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  const isView = ui.route.type === 'view';
  els.title.textContent = isView ? VIEW_TITLES[ui.route.name] || '' : '';
  els.title.hidden = !isView || ui.tabs.length > 0;
  els.back.disabled = ui.history.length === 0;
  els.forward.disabled = ui.future.length === 0;
}

function applyLayout() {
  const hasFile = Boolean(focusedEntry());
  document.body.classList.toggle('sidebar-hidden', ui.sidebarHidden);
  // Alternar barra lateral, voltar e avançar ficam no topo da barra lateral (ao lado dos semáforos);
  // com ela oculta, voltam para o começo da barra de abas.
  const navHost = ui.sidebarHidden ? els.toolbar : els.sidebar.querySelector('.side-drag');
  if (navHost && els.navGroup.parentNode !== navHost) {
    if (navHost === els.toolbar) els.toolbar.prepend(els.navGroup); else navHost.append(els.navGroup);
  }
  document.body.classList.toggle('inspector-hidden', ui.inspectorHidden || !hasFile);
  document.body.classList.toggle('split', Boolean(ui.split));
  els.inspectorToggle.hidden = !hasFile;
  els.focus.hidden = !store.isViewEnabled('focusTimer');
  panes.main.el.classList.toggle('focused', Boolean(ui.split) && ui.focus === 'main');
  panes.side.el.classList.toggle('focused', Boolean(ui.split) && ui.focus === 'side');
}

function renderRoute() {
  const route = ui.route;
  if (route.type === 'file') showFileIn(panes.main, route.path);
  else showViewIn(panes.main, route);
  evictViews();
  syncInspector();
  renderTabs();
  applyLayout();
}

function renderSplit() {
  if (ui.split) showFileIn(panes.side, ui.split);
  else { hideEntry(panes.side.current); panes.side.current = null; }
  evictViews();
  syncInspector();
  renderTabs();
  applyLayout();
}

function onFocusChange() {
  syncInspector();
  renderTabs();
  applyLayout();
}

// Alça para arrastar a largura do inspetor (o assistente precisa de espaço); guardada entre sessões.
function inspectorResizer() {
  const apply = (w) => document.documentElement.style.setProperty('--insp-w', `${w}px`);
  try { const w = Number(localStorage.getItem('lumen.inspWidth')); if (w) apply(w); } catch {}
  const handle = h('div', { class: 'insp-resizer', role: 'separator', 'aria-orientation': 'vertical', 'aria-label': 'Largura do inspetor', title: 'Arraste para mudar a largura' });
  handle.addEventListener('mousedown', (e) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = els.inspector.getBoundingClientRect().width;
    let w = startW;
    document.body.classList.add('resizing');
    const move = (ev) => { w = Math.max(240, Math.min(Math.round(window.innerWidth * 0.55), startW + startX - ev.clientX)); apply(w); };
    const up = () => {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
      document.body.classList.remove('resizing');
      try { localStorage.setItem('lumen.inspWidth', String(w)); } catch {}
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
  });
  handle.addEventListener('dblclick', () => { apply(320); try { localStorage.removeItem('lumen.inspWidth'); } catch {} });
  return handle;
}

function setupPanes() {
  panes.main.el = h('section', { class: 'pane pane-main', 'aria-label': 'Painel principal' });
  panes.side.el = h('section', { class: 'pane pane-side', 'aria-label': 'Painel ao lado' });
  for (const pane of Object.values(panes)) pane.el.addEventListener('pointerdown', () => setFocus(pane.name), true);

  const ratio = Number(localStorage.getItem('lumen.splitRatio')) || 0.5;
  els.panes = h('div', { id: 'panes' });
  els.panes.style.setProperty('--split', String(ratio));
  const divider = h('div', { class: 'pane-divider', role: 'separator', 'aria-orientation': 'vertical', title: 'Arraste para redimensionar · duplo clique: 50/50' });
  divider.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    divider.setPointerCapture(e.pointerId);
    document.body.classList.add('resizing');
    const rect = els.panes.getBoundingClientRect();
    const move = (ev) => {
      const r = Math.min(0.8, Math.max(0.2, (ev.clientX - rect.left) / rect.width));
      els.panes.style.setProperty('--split', r.toFixed(4));
    };
    const up = () => {
      divider.removeEventListener('pointermove', move);
      document.body.classList.remove('resizing');
      try { localStorage.setItem('lumen.splitRatio', els.panes.style.getPropertyValue('--split')); } catch {}
    };
    divider.addEventListener('pointermove', move);
    divider.addEventListener('pointerup', up, { once: true });
  });
  divider.addEventListener('dblclick', () => { els.panes.style.setProperty('--split', '0.5'); try { localStorage.setItem('lumen.splitRatio', '0.5'); } catch {} });

  // Arrastar uma aba para a metade direita abre ao lado; para a esquerda, no painel principal.
  els.dropHint = h('div', { class: 'drop-hint' });
  const sideOf = (e) => (e.clientX - els.panes.getBoundingClientRect().left > els.panes.clientWidth / 2 ? 'side' : 'main');
  els.panes.addEventListener('dragover', (e) => {
    if (!e.dataTransfer.types.includes('text/lumen-path')) return;
    e.preventDefault();
    els.dropHint.className = `drop-hint show ${sideOf(e)}`;
  });
  els.panes.addEventListener('dragleave', (e) => { if (!els.panes.contains(e.relatedTarget)) els.dropHint.className = 'drop-hint'; });
  els.panes.addEventListener('drop', (e) => {
    const path = e.dataTransfer.getData('text/lumen-path');
    els.dropHint.className = 'drop-hint';
    if (!path) return;
    e.preventDefault();
    if (sideOf(e) === 'side') openSide(path); else openFile(path, { side: false });
  });
  els.panes.append(panes.main.el, divider, panes.side.el, els.dropHint);
  return els.panes;
}

// ---------- Temporizador de foco (pomodoro) ----------
const focus = { total: 25 * 60, left: 25 * 60, running: false, timer: null };
function paintFocus() {
  const m = Math.floor(focus.left / 60);
  const s = focus.left % 60;
  clear(els.focus).append(ico(focus.running ? 'pause' : 'timer', 14), h('span', null, `${m}:${String(s).padStart(2, '0')}`));
  els.focus.classList.toggle('running', focus.running);
  els.focus.title = focus.running ? 'Pausar foco' : 'Iniciar sessão de foco (clique direito para opções)';
}
function toggleFocus() {
  focus.running = !focus.running;
  clearInterval(focus.timer);
  if (focus.running) {
    focus.timer = setInterval(() => {
      focus.left--;
      if (focus.left <= 0) {
        clearInterval(focus.timer);
        focus.running = false;
        focus.left = focus.total;
        toast('Sessão de foco concluída. Faça uma pausa!', { kind: 'success', timeout: 8000 });
        try { new Notification('Lumen', { body: 'Sessão de foco concluída. Hora de uma pausa.' }); } catch {}
      }
      paintFocus();
    }, 1000);
  }
  paintFocus();
}
function setFocusLength(minutes) {
  clearInterval(focus.timer);
  focus.running = false;
  focus.total = focus.left = minutes * 60;
  paintFocus();
}

// ---------- Contador automático de tempo de estudo ----------
async function tick() {
  if (inHub || !store.hasFeature('studyTimer') || !store.isViewEnabled('studyTimer')) return;
  const route = ui.route;
  const studying = Boolean(focusedPath()) || (route.type === 'view' && ['review', 'quiz-run'].includes(route.name));
  if (!studying) return;
  let activity;
  try { activity = await api.system.activity(); } catch { return; }
  if (!activity.focused || activity.idle > IDLE_LIMIT) return;
  const path = focusedPath();
  if (path) store.addStudySeconds(TICK_SECONDS, { path });
  else store.addStudySeconds(TICK_SECONDS, { subjectId: route.params?.subject || null });
}

// ---------- Atualização (ver main/updater.js) ----------
function paintUpdate(status) {
  const ready = status?.state === 'ready';
  els.update.hidden = !ready;
  els.update.disabled = false;
  els.update.querySelector('.update-label').textContent = 'Reiniciar para atualizar';
  if (ready) els.update.title = `Nova versão pronta${status.message ? `: ${status.message}` : ''}`;
}
async function applyUpdate() {
  els.update.disabled = true;
  els.update.querySelector('.update-label').textContent = 'Reiniciando…';
  try { await api.update.apply(); } catch (err) {
    toast(err.message, { kind: 'error', timeout: 8000 });
    paintUpdate(await api.update.status().catch(() => null));
  }
}
function onUpdateStatus(status) {
  paintUpdate(status);
  // Configurações escuta este evento para mostrar o estado da atualização.
  window.dispatchEvent(new CustomEvent('lumen:update', { detail: status }));
  if (!status?.manual) return;
  if (status.state === 'idle' && status.upToDate) toast('O Lumen está atualizado.', { kind: 'success' });
  else if (status.state === 'preparing') toast('Nova versão encontrada. Preparando em segundo plano: o botão aparece quando estiver pronta.', { timeout: 6000 });
  else if (status.state === 'error') toast(`Não foi possível atualizar: ${status.error}`, { kind: 'error', timeout: 10000 });
}
async function checkUpdates() {
  const status = await api.update.status().catch(() => null);
  if (status?.state === 'disabled') return toast('A atualização automática só funciona no Lumen instalado (gerado com npm run dist).', { timeout: 6000 });
  if (status?.state === 'ready') return toast('Já há uma atualização pronta: clique em "Reiniciar para atualizar".');
  if (status?.state === 'preparing') return toast('A atualização já está sendo preparada.');
  toast('Procurando atualizações…');
  api.update.check().catch((err) => toast(err.message, { kind: 'error' }));
}

function celebrate(event) {
  if (!store.isViewEnabled('celebrations')) return;
  if (event.kind === 'goal') toast('Meta diária cumprida!', { kind: 'celebrate', timeout: 5000 });
  else if (event.kind === 'level') toast(`Você subiu para o nível ${event.level}!`, { kind: 'celebrate', timeout: 5000 });
  else if (event.kind === 'achievement') toast(`Conquista desbloqueada: ${event.achievement.name}`, { kind: 'celebrate', timeout: 5000 });
}

let lastZoomAt = 0;
function runZoom(dir) {
  const now = Date.now();
  if (now - lastZoomAt < 60) return null;
  lastZoomAt = now;
  if (!inHub && focusedEntry()?.handle.zoom?.(dir)) return null;
  return api.zoomUI(dir);
}

function handleCommand(id) {
  if (id === 'settings') return openSettings();
  if (id === 'go-spaces') return enterHub();
  if (id === 'check-updates') return checkUpdates();
  if (inHub) {
    if (id === 'open-file') {
      return api.app.openDialog().then(async (files) => {
        if (!files.length) return;
        const first = store.spaces('study')[0];
        if (first) { await enterSpace(first.id); files.forEach((f) => openFile(f)); }
      });
    }
    if (['zoom-in', 'zoom-out', 'zoom-reset'].includes(id)) {
      return runZoom(id === 'zoom-in' ? 'in' : id === 'zoom-out' ? 'out' : 'reset');
    }
    return null;
  }
  switch (id) {
    case 'new-note': return createNoteIn(currentDir());
    case 'new-card': {
      if (!store.hasFeature('review')) return null;
      const p = focusedPath();
      return openCardEditor({ subjectId: p ? store.subjectOf(p) : null, source: p });
    }
    case 'quick-open': return openPalette('files', { onSpaces: enterHub });
    case 'search': return openPalette('search', { onSpaces: enterHub });
    case 'open-file': return api.app.openDialog().then((files) => files.forEach((f) => openFile(f)));
    case 'import': return importInto(currentDir());
    case 'choose-vault': return chooseVault();
    case 'close-tab': { const p = focusedPath(); return p ? closeTab(p) : null; }
    case 'go-home': return openView('home');
    case 'go-cards': return store.hasFeature('review') ? openView('cards') : null;
    case 'go-quiz': return store.hasFeature('review') ? openView('quiz') : null;
    case 'go-stats': return store.hasFeature('gamification') ? openView('stats') : null;
    case 'go-agent': return openView('agent');
    case 'open-assistant': {
      const entry = focusedEntry();
      if (entry) {
        if (ui.inspectorHidden) toggleInspector();
        requestAnimationFrame(() => entry.handle.focusAssistant?.());
      } else {
        openView('home');
        requestAnimationFrame(() => document.querySelector('.home-chat .chat-input')?.focus());
      }
      return null;
    }
    case 'toggle-sidebar': return toggleSidebar();
    case 'toggle-inspector': return toggleInspector();
    case 'toggle-edit': return focusedEntry()?.handle.toggleEdit?.();
    case 'toggle-area-select': return focusedEntry()?.handle.toggleAreaSelect?.();
    case 'find': return focusedEntry()?.handle.find?.('open');
    case 'zoom-in': case 'zoom-out': case 'zoom-reset': {
      // Com um PDF em foco, o zoom é do PDF; senão, da interface.
      return runZoom(id === 'zoom-in' ? 'in' : id === 'zoom-out' ? 'out' : 'reset');
    }
    case 'find-next': return focusedEntry()?.handle.find?.('next');
    case 'find-prev': return focusedEntry()?.handle.find?.('prev');
    case 'toggle-split': return toggleSplit();
    case 'toggle-thumbs': return focusedEntry()?.handle.toggleThumbs?.();
    case 'review-due': return store.hasFeature('review') ? openView('review', {}) : null;
    default: return null;
  }
}

function clearAllViews() {
  for (const entry of [...cache.values()]) destroyEntry(entry);
  for (const p of Object.values(panes)) {
    if (p.current && !p.current.path) destroyEntry(p.current);
    p.current = null;
  }
}

function enterHub() {
  inHub = true;
  clearAllViews();
  document.body.classList.add('in-hub');
  hubCleanup?.();
  hubCleanup = renderSpacesHub(els.hub, { onEnterSpace: enterSpace });
}

async function enterSpace(spaceId) {
  const target = store.spaces().find((s) => s.id === spaceId);
  if (!target) { enterHub(); return; }
  hubCleanup?.();
  hubCleanup = null;
  clearAllViews();
  await store.setActiveSpace(spaceId);
  loadSpaceUi(spaceId);
  resetHomeChats();
  await withStudySyncHeld(() => store.refreshIndex());
  await switchSidebarSpace(spaceId);
  if (store.state.index.length) {
    ui.tabs = ui.tabs.filter((p) => store.state.index.includes(p));
    if (ui.previewTab && !ui.tabs.includes(ui.previewTab)) ui.previewTab = null;
  }
  inHub = false;
  document.body.classList.remove('in-hub');
  paintFocus();
  renderRoute();
  if (ui.split) renderSplit();
}

async function main() {
  document.documentElement.classList.add(`platform-${PLATFORM}`);
  if (new URLSearchParams(location.search).has('solid')) document.body.classList.add('solid');
  await store.init();
  const root = document.getElementById('app');

  els.hub = h('div', { id: 'hub' });
  els.sidebar = h('aside', { id: 'sidebar', 'aria-label': 'Navegação' });
  els.tabs = h('div', { class: 'tabs', role: 'tablist' });
  els.title = h('div', { class: 'toolbar-title' });
  els.back = h('button', { class: 'icon-btn', title: 'Voltar (⌘[)', 'aria-label': 'Voltar', onClick: goBack }, ico('chevron-left', 17));
  els.forward = h('button', { class: 'icon-btn', title: 'Avançar (⌘])', 'aria-label': 'Avançar', onClick: goForward }, ico('chevron-right', 17));
  els.focus = h('button', { class: 'focus-chip', onClick: toggleFocus, onContextmenu: (e) => contextMenu(e, [
    { label: 'Foco de 25 min', run: () => setFocusLength(25) },
    { label: 'Foco de 50 min', run: () => setFocusLength(50) },
    { label: 'Pausa de 5 min', run: () => setFocusLength(5) },
    '-',
    { label: 'Reiniciar', run: () => setFocusLength(focus.total / 60) },
  ]) });
  els.update = h('button', { class: 'update-chip', hidden: true, onClick: applyUpdate }, ico('refresh', 13), h('span', { class: 'update-label' }, 'Reiniciar para atualizar'));
  els.inspectorToggle = h('button', { class: 'icon-btn', title: 'Inspetor (⌥⌘I)', 'aria-label': 'Mostrar ou ocultar inspetor', onClick: toggleInspector }, ico('sidebar', 16, 'flip'));
  els.inspector = h('aside', { id: 'inspector', 'aria-label': 'Inspetor' });
  els.navGroup = h('div', { class: 'toolbar-left' },
    h('button', { class: 'icon-btn', title: 'Barra lateral (⌘\\)', 'aria-label': 'Mostrar ou ocultar barra lateral', onClick: toggleSidebar }, ico('sidebar', 16)),
    els.back, els.forward);
  const toolbar = els.toolbar = h('header', { id: 'toolbar' },
    els.navGroup,
    els.title, els.tabs,
    h('div', { class: 'toolbar-right' },
      els.update,
      els.focus,
      h('button', { class: 'search-chip', title: 'Abrir rapidamente (⌘P)', onClick: () => openPalette('files', { onSpaces: enterHub }) }, ico('search', 14), h('span', null, 'Buscar'), h('kbd', null, fmtShortcut('⌘P'))),
      els.inspectorToggle));
  els.webDock = createWebDock();
  root.append(els.hub, els.sidebar, h('main', { id: 'main' }, toolbar, h('div', { id: 'stage' }, setupPanes(), inspectorResizer(), els.inspector, els.webDock.el)));

  setupTabDnd();
  setFocusLength(store.state.data.settings.focusMinutes || 25);
  await initSidebar(els.sidebar, { onOpenHub: enterHub, onSwitchSpace: enterSpace });
  applyLayout();
  await initStudyFiles();

  store.on('route', renderRoute);
  store.on('tabs', () => { evictViews(); renderTabs(); });
  store.on('split', renderSplit);
  store.on('focus', onFocusChange);
  store.on('layout', applyLayout);
  store.on('change', (what) => {
    if (what !== 'settings') return;
    applyLayout();
    const mins = store.state.data.settings.focusMinutes || 25;
    if (!focus.running && focus.total !== mins * 60) setFocusLength(mins);
  });
  store.on('celebrate', celebrate);
  api.onMenu(handleCommand);
  window.addEventListener('lumen:open-hub', enterHub);
  window.addEventListener('lumen:open-onboarding', () => openOnboarding({ onEnterSpace: enterSpace }));
  window.addEventListener('lumen:reload-tree', () => reloadTree());
  api.update.onStatus(onUpdateStatus);
  api.update.status().then(paintUpdate).catch(() => {});
  api.onFullscreen((on) => document.body.classList.toggle('fullscreen', on));
  api.vault.onChanged((paths) => {
    for (const entry of cache.values()) if (paths.includes(entry.path)) entry.handle?.onExternalChange?.();
  });

  document.addEventListener('keydown', (e) => {
    const mod = isModKey(e);
    if (mod && !e.altKey) {
      if (e.key === '+' || e.key === '=' || e.code === 'Equal' || e.code === 'NumpadAdd') {
        e.preventDefault();
        handleCommand('zoom-in');
        return;
      }
      if (e.key === '-' || e.key === '_' || e.code === 'Minus' || e.code === 'NumpadSubtract') {
        e.preventDefault();
        handleCommand('zoom-out');
        return;
      }
      if (e.key === '0' || e.code === 'Digit0' || e.code === 'Numpad0') {
        e.preventDefault();
        handleCommand('zoom-reset');
        return;
      }
    }
    if (inHub) return;
    const keyLower = String(e.key || '').toLowerCase();
    if (mod && e.shiftKey && !e.altKey && (keyLower === 'p' || keyLower === 'f')) {
      e.preventDefault();
      openPalette('search', { onSpaces: enterHub });
    } else if (mod && !e.shiftKey && !e.altKey && keyLower === 'l') {
      e.preventDefault();
      handleCommand('open-assistant');
    } else if (mod && !e.shiftKey && keyLower === 'k') {
      e.preventDefault();
      openPalette('files', { onSpaces: enterHub });
    } else if (mod && e.key === '[') { e.preventDefault(); goBack(); }
    else if (mod && e.key === ']') { e.preventDefault(); goForward(); }
    else if (mod && e.altKey && (e.key === 'ArrowRight' || e.key === 'ArrowLeft') && ui.tabs.length) {
      e.preventDefault();
      const i = ui.tabs.indexOf(focusedPath());
      const next = (i + (e.key === 'ArrowRight' ? 1 : -1) + ui.tabs.length) % ui.tabs.length;
      const target = ui.tabs[next];
      openFile(target, { preview: ui.previewTab === target });
    } else if (mod && e.altKey && e.code === 'Backslash' && ui.split) {
      // ⌥⌘\ alterna o foco entre os dois painéis.
      e.preventDefault();
      setFocus(ui.focus === 'side' ? 'main' : 'side');
    }
  });
  // Arrastar arquivos para a janela não deve navegar para eles.
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => e.preventDefault());

  const studySpaces = store.spaces('study').slice().sort((a, b) => (b.lastOpenedAt || 0) - (a.lastOpenedAt || 0));
  const active = store.activeSpace();
  const bootSpace = (active && active.mode === 'study') ? active : studySpaces[0] || null;
  if (bootSpace) {
    await enterSpace(bootSpace.id);
  } else {
    enterHub();
  }

  const openExternalOrVaultFile = async (p) => {
    if (inHub) {
      const act = store.activeSpace();
      const target = (act && act.mode === 'study') ? act : store.spaces('study')[0];
      if (target) await enterSpace(target.id);
      else return;
    }
    openFile(p);
  };
  api.app.onOpenFile((p) => openExternalOrVaultFile(p));
  const initialFiles = await api.app.ready();
  for (const p of initialFiles) await openExternalOrVaultFile(p);
  if (!initialFiles.length && !store.state.data.settings.onboardingDone) {
    openOnboarding({ onEnterSpace: enterSpace });
  }
  setInterval(tick, TICK_SECONDS * 1000);
  // Exposto para depuração e testes de fumaça.
  window.__lumen = { store, ui, navigate, openView, openFile, pinTab, enterHub, enterSpace, openSettings, closeSettings, openOnboarding: () => openOnboarding({ onEnterSpace: enterSpace }), command: handleCommand };
}

main().catch((err) => {
  console.error(err);
  document.getElementById('app').append(h('div', { class: 'empty' }, h('h3', null, 'O Lumen não conseguiu iniciar'), h('p', null, err.message)));
});
