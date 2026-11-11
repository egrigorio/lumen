// Inicialização do renderer: shell (barra lateral, barra de ferramentas, abas), rotas, atalhos e contador de estudo.
import { h, clear, ico, toast, baseName, stripExt, contextMenu } from './dom.js';
import * as store from './state.js';
import { ui, openView, openFile, closeTab, goBack, goForward, toggleSidebar, toggleInspector, navigate } from './router.js';
import { initSidebar, createNoteIn, importInto, currentDir } from './sidebar.js';
import { renderFile } from './viewer.js';
import { openPalette } from './palette.js';
import { renderHome } from './views/home.js';
import { renderCards, renderReview, openCardEditor } from './views/cards.js';
import { renderQuizList, renderQuizRun } from './views/quiz.js';
import { renderStats } from './views/stats.js';
import { renderSettings, chooseVault } from './views/settings.js';
import { renderAgent } from './views/agent.js';
import { initStudyFiles } from './studyfiles.js';
import { kindOf } from './lib/filetypes.js';

const api = window.lumen;
const VIEWS = {
  home: renderHome,
  cards: renderCards,
  review: renderReview,
  quiz: renderQuizList,
  'quiz-run': renderQuizRun,
  stats: renderStats,
  settings: renderSettings,
  agent: renderAgent,
};
const VIEW_TITLES = { home: 'Início', cards: 'Flashcards', review: 'Revisão', quiz: 'Quizzes', 'quiz-run': 'Quiz', stats: 'Progresso', settings: 'Configurações', agent: 'Agente de IA' };
const TICK_SECONDS = 15;
const IDLE_LIMIT = 120;

let current = null; // { cleanup, onExternalChange, toggleEdit }
let els = {};

function renderTabs() {
  clear(els.tabs);
  for (const path of ui.tabs) {
    const active = ui.route.type === 'file' && ui.route.path === path;
    const tab = h('div', { class: `tab ${active ? 'active' : ''}`, title: path, role: 'tab', 'aria-selected': String(active),
      onClick: () => openFile(path),
      onAuxclick: (e) => { if (e.button === 1) closeTab(path); },
      onContextmenu: (e) => contextMenu(e, [
        { label: 'Fechar aba', run: () => closeTab(path) },
        { label: 'Fechar as outras', run: () => { for (const p of [...ui.tabs]) if (p !== path) closeTab(p); } },
        '-',
        { label: 'Mostrar no Finder', run: () => api.shell.reveal(path) },
      ]) },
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
  const isFile = ui.route.type === 'file';
  document.body.classList.toggle('sidebar-hidden', ui.sidebarHidden);
  document.body.classList.toggle('inspector-hidden', ui.inspectorHidden || !isFile);
  els.inspectorToggle.hidden = !isFile;
}

function renderRoute() {
  if (current?.cleanup) { try { current.cleanup(); } catch (err) { console.error(err); } }
  current = null;
  clear(els.content);
  clear(els.inspector);
  els.content.scrollTop = 0;
  const route = ui.route;
  if (route.type === 'file') {
    current = renderFile(els.content, route.path, els.inspector);
  } else {
    const render = VIEWS[route.name] || renderHome;
    const cleanup = render(els.content, route.params || {});
    current = { cleanup: typeof cleanup === 'function' ? cleanup : null };
  }
  renderTabs();
  applyLayout();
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
  const route = ui.route;
  const studying = route.type === 'file' || (route.type === 'view' && ['review', 'quiz-run'].includes(route.name));
  if (!studying) return;
  let activity;
  try { activity = await api.system.activity(); } catch { return; }
  if (!activity.focused || activity.idle > IDLE_LIMIT) return;
  if (route.type === 'file') store.addStudySeconds(TICK_SECONDS, { path: route.path });
  else store.addStudySeconds(TICK_SECONDS, { subjectId: route.params?.subject || null });
}

function celebrate(event) {
  if (event.kind === 'goal') toast('Meta diária cumprida!', { kind: 'celebrate', timeout: 5000 });
  else if (event.kind === 'level') toast(`Você subiu para o nível ${event.level}!`, { kind: 'celebrate', timeout: 5000 });
  else if (event.kind === 'achievement') toast(`Conquista desbloqueada: ${event.achievement.name}`, { kind: 'celebrate', timeout: 5000 });
}

function handleCommand(id) {
  switch (id) {
    case 'settings': return openView('settings');
    case 'new-note': return createNoteIn(currentDir());
    case 'new-card': return openCardEditor({ subjectId: ui.route.type === 'file' ? store.subjectOf(ui.route.path) : null, source: ui.route.type === 'file' ? ui.route.path : null });
    case 'quick-open': return openPalette('files');
    case 'search': return openPalette('search');
    case 'import': return importInto(currentDir());
    case 'choose-vault': return chooseVault();
    case 'close-tab': return ui.route.type === 'file' ? closeTab(ui.route.path) : null;
    case 'go-home': return openView('home');
    case 'go-cards': return openView('cards');
    case 'go-quiz': return openView('quiz');
    case 'go-stats': return openView('stats');
    case 'go-agent': return openView('agent');
    case 'toggle-sidebar': return toggleSidebar();
    case 'toggle-inspector': return toggleInspector();
    case 'toggle-edit': return current?.toggleEdit?.();
    case 'review-due': return openView('review', {});
    default: return null;
  }
}

function onboarding(root) {
  root.append(h('div', { class: 'onboarding' },
    h('div', { class: 'side-drag full' }),
    h('div', { class: 'onboarding-card' },
      h('div', { class: 'app-mark' }, ico('graduation', 40)),
      h('h1', null, 'Bem-vindo ao Lumen'),
      h('p', { class: 'muted' }, 'Escolha a pasta onde estão os materiais das suas cadeiras. Cada subpasta vira uma cadeira, e tudo o que você adicionar lá aparece aqui automaticamente.'),
      h('button', { class: 'btn primary large', onClick: chooseVault }, 'Escolher pasta de estudo…'),
      h('p', { class: 'muted small' }, 'O Lumen nunca altera os seus arquivos originais — só cria e edita notas Markdown.'))));
}

async function main() {
  if (new URLSearchParams(location.search).has('solid')) document.body.classList.add('solid');
  await store.init();
  const root = document.getElementById('app');
  if (!store.state.data.settings.vaultPath) { onboarding(root); api.onMenu((id) => { if (id === 'choose-vault') chooseVault(); }); return; }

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
  els.inspectorToggle = h('button', { class: 'icon-btn', title: 'Inspetor (⌥⌘I)', 'aria-label': 'Mostrar ou ocultar inspetor', onClick: toggleInspector }, ico('sidebar', 16, 'flip'));
  els.content = h('div', { id: 'content' });
  els.inspector = h('aside', { id: 'inspector', 'aria-label': 'Inspetor' });
  const toolbar = h('header', { id: 'toolbar' },
    h('div', { class: 'toolbar-left' },
      h('button', { class: 'icon-btn', title: 'Barra lateral (⌘\\)', 'aria-label': 'Mostrar ou ocultar barra lateral', onClick: toggleSidebar }, ico('sidebar', 16)),
      els.back, els.forward),
    els.title, els.tabs,
    h('div', { class: 'toolbar-right' },
      els.focus,
      h('button', { class: 'search-chip', title: 'Abrir rapidamente (⌘P)', onClick: () => openPalette('files') }, ico('search', 14), h('span', null, 'Buscar'), h('kbd', null, '⌘P')),
      els.inspectorToggle));
  root.append(els.sidebar, h('main', { id: 'main' }, toolbar, h('div', { id: 'stage' }, els.content, els.inspector)));

  await initSidebar(els.sidebar);
  await initStudyFiles();
  // Abas de arquivos que deixaram de existir são descartadas.
  if (store.state.index.length) ui.tabs = ui.tabs.filter((p) => store.state.index.includes(p));

  store.on('route', renderRoute);
  store.on('tabs', renderTabs);
  store.on('layout', applyLayout);
  store.on('celebrate', celebrate);
  api.onMenu(handleCommand);
  api.onFullscreen((on) => document.body.classList.toggle('fullscreen', on));
  api.vault.onChanged((paths) => {
    if (ui.route.type === 'file' && paths.includes(ui.route.path)) current?.onExternalChange?.();
  });

  document.addEventListener('keydown', (e) => {
    if (e.metaKey && e.key === 'k') { e.preventDefault(); openPalette('files'); }
    else if (e.metaKey && e.key === '[') { e.preventDefault(); goBack(); }
    else if (e.metaKey && e.key === ']') { e.preventDefault(); goForward(); }
    else if (e.metaKey && e.altKey && (e.key === 'ArrowRight' || e.key === 'ArrowLeft') && ui.tabs.length) {
      e.preventDefault();
      const i = ui.route.type === 'file' ? ui.tabs.indexOf(ui.route.path) : -1;
      const next = (i + (e.key === 'ArrowRight' ? 1 : -1) + ui.tabs.length) % ui.tabs.length;
      openFile(ui.tabs[next]);
    }
  });
  // Arrastar arquivos para a janela não deve navegar para eles.
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => e.preventDefault());

  paintFocus();
  renderRoute();
  setInterval(tick, TICK_SECONDS * 1000);
  // Exposto para depuração e testes de fumaça.
  window.__lumen = { store, ui, navigate, openView, openFile };
}

main().catch((err) => {
  console.error(err);
  document.getElementById('app').append(h('div', { class: 'empty' }, h('h3', null, 'O Lumen não conseguiu iniciar'), h('p', null, err.message)));
});
