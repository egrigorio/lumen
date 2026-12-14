// Onboarding de primeira utilização: guia limpo e pulável em 4 passos (boas-vindas, espaço, agente e atalhos).
import { h, clear, ico, toast, baseName } from '../dom.js';
import { state, spaces, addSpace, updateSettings, getSubjectIds, subject, refreshAiStatus } from '../state.js';
import { MODE_LIST, shortenHomePath } from '../lib/modes.js';
import { onboardingPrompt, copyText } from '../agent-prompts.js';
import { openAgyAuthModal } from './agy-auth-modal.js';

const IS_WIN = (typeof window !== 'undefined' && window.lumen?.platform === 'win32')
  || (typeof navigator !== 'undefined' && /Win/i.test(navigator.platform));
const fmtShortcut = (label) => (IS_WIN ? label.replace(/⌘/g, 'Ctrl+') : label);

const api = window.lumen;
const TOTAL_STEPS = 4;

let activeDialog = null;

function attachLightDismiss(dialog, onDismiss) {
  let pressedOutside = false;
  const isOutside = (e) => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  dialog.addEventListener('pointerdown', (e) => {
    pressedOutside = e.target === dialog && isOutside(e);
  });
  dialog.addEventListener('click', (e) => {
    if (pressedOutside && e.target === dialog && isOutside(e)) onDismiss();
    pressedOutside = false;
  });
}

function renderWelcomeStep() {
  const points = [
    {
      icon: 'folder-open',
      title: 'Your folders, at your pace',
      desc: 'Open PDFs, Markdown notes, Word docs, slides, and code straight from disk — no cloud required.',
    },
    {
      icon: 'cards',
      title: 'Built-in active study',
      desc: 'Spaced-repetition flashcards, quizzes, and daily tracking linked directly to your files.',
    },
    {
      icon: 'sparkles',
      title: 'Assistant for your materials',
      desc: 'Ask for summaries, explanations, or study cards based on the document you are reading.',
    },
  ];

  return h('div', { class: 'onb-step' },
    h('div', { class: 'onb-hero' },
      h('span', { class: 'onb-hero-ico', 'aria-hidden': 'true' }, ico('sparkles', 22)),
      h('h1', { id: 'onb-title' }, 'Welcome to Lumen'),
      h('p', { class: 'onb-lead' }, 'A calm space to read, take notes, and review your materials in local folders.')),
    h('div', { class: 'onb-points' },
      points.map((pt) => h('div', { class: 'onb-point' },
        h('span', { class: 'onb-point-ico', 'aria-hidden': 'true' }, ico(pt.icon, 16)),
        h('div', { class: 'onb-point-text' },
          h('strong', null, pt.title),
          h('p', null, pt.desc))))));
}

function renderSpaceStep({ selectedMode, createdSpace, onSelectMode, onPickFolder }) {
  const modeCards = MODE_LIST.map((mode) => {
    const active = selectedMode === mode.id;
    return h('button', {
      type: 'button',
      class: `onb-mode-card ${active ? 'is-selected' : ''}`,
      'aria-pressed': String(active),
      onClick: () => onSelectMode(mode.id),
    },
    h('span', { class: 'onb-mode-ico', 'aria-hidden': 'true' }, ico(mode.icon, 18)),
    h('span', { class: 'onb-mode-body' },
      h('strong', null, mode.label),
      h('span', { class: 'onb-mode-desc' }, mode.description)),
    h('span', { class: 'onb-mode-check', 'aria-hidden': 'true' }, active ? ico('check', 14) : ''));
  });

  const activeModeObj = MODE_LIST.find((m) => m.id === selectedMode) || MODE_LIST[0];

  const folderBox = createdSpace
    ? h('div', { class: 'onb-picked' },
      h('span', { class: 'onb-picked-ico', 'aria-hidden': 'true' }, ico('check', 15)),
      h('div', { class: 'onb-picked-info' },
        h('strong', null, createdSpace.name),
        h('span', null, shortenHomePath(createdSpace.path))),
      h('button', { type: 'button', class: 'btn small', onClick: onPickFolder }, 'Change'))
    : h('div', { class: 'onb-pick-row' },
      h('button', { type: 'button', class: 'btn', onClick: onPickFolder },
        ico('folder-open', 15), `Choose ${activeModeObj.singular} folder…`),
      h('span', { class: 'onb-pick-hint' }, 'Optional. You can also add one later from the start screen.'));

  return h('div', { class: 'onb-step' },
    h('div', { class: 'onb-step-head' },
      h('h1', { id: 'onb-title' }, MODE_LIST.length > 1 ? 'Choose your first space' : 'Choose your study workspace folder'),
      h('p', { class: 'onb-lead' }, MODE_LIST.length > 1
        ? 'Each added folder works as a separate space by mode.'
        : 'Select the folder containing your courses, PDFs, and notes.')),
    MODE_LIST.length > 1 ? h('div', { class: 'onb-modes' }, modeCards) : '',
    folderBox);
}

function renderAgentStep({
  clients,
  busyAction,
  claudeDone,
  opencodeDone,
  onConnectClaude,
  onConnectAntigravity,
  onSetupDefaultAgent,
  onCopyContext,
}) {
  const claudeDesktop = clients.find((c) => c.id === 'claude-desktop');
  const claudeCode = clients.find((c) => c.id === 'claude-code');
  const agyClient = clients.find((c) => c.id === 'antigravity');
  const opencodeClient = clients.find((c) => c.id === 'opencode');

  const claudeConnected = Boolean(claudeDone || claudeDesktop?.installed || claudeCode?.installed);
  const claudeDetected = Boolean(state.ai.providers?.claude || claudeDesktop?.detected || claudeCode?.detected);

  const agyConnected = Boolean(state.ai.agy?.authenticated);
  const agyDetected = Boolean(state.ai.providers?.agy || agyClient?.detected || agyClient?.installed);

  const opencodeInstalled = Boolean(state.ai.providers?.opencode);
  const opencodeReady = Boolean(opencodeInstalled && (opencodeDone || opencodeClient?.installed));

  const badge = (label, ok = false) => h('span', { class: `onb-agent-badge ${ok ? 'ok' : ''}` }, label);

  const cards = [
    h('div', { class: `onb-simple-card ${claudeConnected ? 'is-connected' : ''}` },
      h('div', { class: 'onb-simple-card-head' },
        h('strong', null, 'Claude'),
        claudeConnected ? badge('Connected', true) : (claudeDetected ? badge('Detected') : '')),
      h('p', { class: 'onb-simple-card-desc' }, 'Uses your Claude account in the app and connects Claude Desktop / Claude Code to your folders.'),
      h('div', { class: 'onb-simple-card-actions' },
        h('button', {
          type: 'button',
          class: 'btn primary small',
          disabled: Boolean(busyAction),
          onClick: onConnectClaude,
        }, busyAction === 'claude' ? 'Connecting…' : (claudeConnected ? 'Update connection' : 'Connect Claude')),
        h('button', {
          type: 'button',
          class: 'btn small',
          disabled: Boolean(busyAction),
          onClick: onCopyContext,
        }, ico('copy', 12), 'Copy instructions'))),

    h('div', { class: `onb-simple-card ${agyConnected ? 'is-connected' : ''}` },
      h('div', { class: 'onb-simple-card-head' },
        h('strong', null, 'Antigravity'),
        agyConnected ? badge('Connected', true) : (agyDetected ? badge('Detected') : '')),
      h('p', { class: 'onb-simple-card-desc' }, 'Uses your Google account or Gemini API key directly in Lumen.'),
      h('div', { class: 'onb-simple-card-actions' },
        h('button', {
          type: 'button',
          class: 'btn primary small',
          disabled: Boolean(busyAction),
          onClick: onConnectAntigravity,
        }, busyAction === 'agy' ? 'Connecting…' : (agyConnected ? 'Switch account' : 'Connect Antigravity')))),

    h('div', { class: `onb-simple-card ${opencodeReady ? 'is-connected' : ''}` },
      h('div', { class: 'onb-simple-card-head' },
        h('strong', null, 'Use default agent (OpenCode)'),
        opencodeReady ? badge('Ready', true) : (opencodeInstalled ? badge('Installed') : '')),
      h('p', { class: 'onb-simple-card-desc' }, 'Installs the free default agent on your computer and sets everything up automatically.'),
      h('div', { class: 'onb-simple-card-actions' },
        h('button', {
          type: 'button',
          class: 'btn primary small',
          disabled: Boolean(busyAction),
          onClick: onSetupDefaultAgent,
        }, busyAction === 'opencode'
          ? 'Installing default agent…'
          : (opencodeReady ? 'Default agent active' : (opencodeInstalled ? 'Enable default agent' : 'Install default agent'))))),
  ];

  return h('div', { class: 'onb-step' },
    h('div', { class: 'onb-step-head' },
      h('h1', { id: 'onb-title' }, 'Choose your AI agent'),
      h('p', { class: 'onb-lead' }, 'Connect your preferred assistant to chat about your folders and create summaries, flashcards, and quizzes.')),
    h('div', { class: 'onb-simple-agents' }, cards),
    h('p', { class: 'onb-simple-note' }, 'External connections (like Claude Desktop) let you chat about your folders in the Claude app; Claude Code, Antigravity, and the default agent also enable built-in chat inside Lumen.'));
}

function renderShortcutsStep() {
  const tips = [
    {
      keys: '1× / 2×',
      title: 'Preview tabs in the sidebar',
      desc: 'Single-click previews a file without cluttering your tabs; double-click pins the tab.',
    },
    {
      keys: fmtShortcut('⌘P'),
      title: 'Quick open',
      desc: 'Search any file, note, or action by name without lifting your hands from the keyboard.',
    },
    {
      keys: fmtShortcut('⌘\\'),
      title: 'Reading focus',
      desc: 'Hide the sidebar anytime or open two files side by side.',
    },
  ];

  return h('div', { class: 'onb-step' },
    h('div', { class: 'onb-step-head' },
      h('h1', { id: 'onb-title' }, 'Three shortcuts to navigate faster'),
      h('p', { class: 'onb-lead' }, 'Small gestures that keep your study workspace clean and fast.')),
    h('div', { class: 'onb-shortcuts' },
      tips.map((tip) => h('div', { class: 'onb-shortcut-row' },
        h('kbd', { class: 'onb-kbd' }, tip.keys),
        h('div', { class: 'onb-point-text' },
          h('strong', null, tip.title),
          h('p', null, tip.desc))))),
    h('div', { class: 'onb-help-note' },
      ico('quiz', 15),
      h('span', null,
        'Have a question about the app? Press ',
        h('kbd', { class: 'onb-kbd-inline' }, fmtShortcut('⌘,')),
        ' to open Settings and visit the ',
        h('strong', null, 'Help'),
        ' tab to chat with our dedicated assistant.')));
}

export function openOnboarding({ onEnterSpace } = {}) {
  if (activeDialog && activeDialog.open) return activeDialog;

  let step = 0;
  let selectedMode = 'study';
  let createdSpace = null;
  let finished = false;
  let clients = [];
  let busyAction = '';
  let claudeDone = false;
  let opencodeDone = false;

  const dialog = h('dialog', {
    class: 'onboarding-dialog',
    'aria-labelledby': 'onb-title',
    'aria-modal': 'true',
  });
  activeDialog = dialog;

  const content = h('div', { class: 'onb-body' });
  const dots = h('div', { class: 'onb-dots', role: 'tablist', 'aria-label': 'Onboarding steps' });
  const backBtn = h('button', { type: 'button', class: 'btn', onClick: () => { if (step > 0) { step -= 1; paint(); } } }, 'Back');
  const nextBtn = h('button', { type: 'button', class: 'btn primary' });
  const skipBtn = h('button', { type: 'button', class: 'btn ghost small onb-skip' }, 'Skip');

  const closeAndPersist = ({ enterCreated = false } = {}) => {
    if (finished) return;
    finished = true;
    updateSettings({ onboardingDone: true });
    if (dialog.open) dialog.close();
    dialog.remove();
    if (activeDialog === dialog) activeDialog = null;
    if (enterCreated && createdSpace && typeof onEnterSpace === 'function') {
      onEnterSpace(createdSpace.id);
    }
  };

  skipBtn.addEventListener('click', () => closeAndPersist({ enterCreated: false }));
  nextBtn.addEventListener('click', () => {
    if (step < TOTAL_STEPS - 1) {
      step += 1;
      paint();
      return;
    }
    closeAndPersist({ enterCreated: Boolean(createdSpace) });
  });

  dialog.addEventListener('cancel', (e) => {
    e.preventDefault();
    closeAndPersist({ enterCreated: false });
  });
  attachLightDismiss(dialog, () => closeAndPersist({ enterCreated: false }));

  const pickFolder = async () => {
    const mode = MODE_LIST.find((m) => m.id === selectedMode) || MODE_LIST[0];
    try {
      const dir = await api.vault.choose({ title: mode.chooseTitle, message: mode.chooseMessage });
      if (!dir) return;
      const existing = spaces(mode.id).find((s) => s.path === dir);
      if (existing) {
        createdSpace = existing;
      } else {
        createdSpace = addSpace({ mode: mode.id, name: baseName(dir) || mode.label, path: dir });
      }
      paint();
    } catch (err) {
      toast(err.message, { kind: 'error' });
    }
  };

  const refreshClients = async () => {
    try {
      const [list] = await Promise.all([
        api.agent.detectClients(),
        refreshAiStatus(),
      ]);
      clients = Array.isArray(list) ? list : [];
      if (step === 2) paint();
    } catch {}
  };
  refreshClients();

  const connectClaude = async () => {
    busyAction = 'claude';
    paint();
    try {
      const targets = ['claude-desktop', 'claude-code'];
      const results = await Promise.allSettled(targets.map((clientId) => api.agent.installMcp({ clientId })));
      const succeeded = results.filter((r) => r.status === 'fulfilled').length;
      if (!succeeded) {
        const firstErr = results.find((r) => r.status === 'rejected')?.reason;
        throw firstErr || new Error('Could not connect Claude.');
      }
      localStorage.setItem('lumen.agentClient', 'claude-desktop');
      claudeDone = true;
      await refreshClients();
      if (state.ai.providers?.claude) {
        updateSettings({ aiProvider: 'claude' });
      } else {
        updateSettings({ aiProvider: 'auto' });
      }
      toast('Claude connected! Restart Claude Desktop if it is already open.', { kind: 'success' });
    } catch (err) {
      toast(err.message || 'Could not connect Claude.', { kind: 'error' });
    } finally {
      busyAction = '';
      paint();
    }
  };

  const connectAntigravity = async () => {
    busyAction = 'agy';
    paint();
    try {
      try {
        await api.agent.installMcp({ clientId: 'antigravity' });
      } catch {}
      localStorage.setItem('lumen.agentClient', 'antigravity');
      updateSettings({ aiProvider: 'agy' });
      await refreshClients();
    } finally {
      busyAction = '';
      paint();
    }
    openAgyAuthModal({
      onSuccess: async () => {
        await refreshClients();
        paint();
      },
    });
  };

  const setupDefaultAgent = async () => {
    busyAction = 'opencode';
    paint();
    try {
      if (!state.ai.providers?.opencode) {
        if (!api.ai?.installOpenCode) {
          throw new Error('Automatic installer unavailable in this version.');
        }
        await api.ai.installOpenCode();
      } else {
        await api.agent.installMcp({ clientId: 'opencode' });
      }
      localStorage.setItem('lumen.agentClient', 'opencode');
      opencodeDone = true;
      await refreshClients();
      updateSettings({ aiProvider: 'opencode' });
      toast('Default agent (OpenCode) installed and ready!', { kind: 'success' });
    } catch (err) {
      toast(err.message || 'Could not install the default agent.', { kind: 'error' });
    } finally {
      busyAction = '';
      paint();
    }
  };

  const copyAgentContext = async () => {
    const vaultPath = createdSpace?.path || spaces()[0]?.path || null;
    const subjects = getSubjectIds().map((id) => ({ id, name: subject(id).name }));
    const ok = await copyText(onboardingPrompt({ vaultPath, subjects }));
    toast(ok ? 'Lumen context copied! Paste it into your agent.' : 'Could not copy context.', { kind: ok ? 'success' : 'error' });
  };

  function paint() {
    clear(dots);
    for (let i = 0; i < TOTAL_STEPS; i += 1) {
      dots.append(h('button', {
        type: 'button',
        class: `onb-dot ${i === step ? 'active' : i < step ? 'done' : ''}`,
        'aria-label': `Step ${i + 1} of ${TOTAL_STEPS}`,
        'aria-current': i === step ? 'step' : null,
        onClick: () => { step = i; paint(); },
      }));
    }

    clear(content);
    if (step === 0) content.append(renderWelcomeStep());
    else if (step === 1) {
      content.append(renderSpaceStep({
        selectedMode,
        createdSpace,
        onSelectMode: (m) => { selectedMode = m; paint(); },
        onPickFolder: pickFolder,
      }));
    } else if (step === 2) {
      content.append(renderAgentStep({
        clients,
        busyAction,
        claudeDone,
        opencodeDone,
        onConnectClaude: connectClaude,
        onConnectAntigravity: connectAntigravity,
        onSetupDefaultAgent: setupDefaultAgent,
        onCopyContext: copyAgentContext,
      }));
    } else {
      content.append(renderShortcutsStep());
    }

    backBtn.style.visibility = step === 0 ? 'hidden' : 'visible';
    backBtn.tabIndex = step === 0 ? -1 : 0;

    if (step < TOTAL_STEPS - 1) {
      nextBtn.textContent = 'Continue';
    } else {
      nextBtn.textContent = createdSpace ? 'Open space' : 'Get started';
    }
  }

  dialog.append(
    h('header', { class: 'onb-header' }, dots, skipBtn),
    content,
    h('footer', { class: 'onb-footer' }, backBtn, nextBtn),
  );

  paint();
  (document.getElementById('modals') || document.body).append(dialog);
  dialog.showModal();
  return dialog;
}
