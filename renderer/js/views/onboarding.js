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
      title: 'Suas pastas, no seu ritmo',
      desc: 'Abra PDFs, notas Markdown, Word, slides e código direto do disco, sem nuvem obrigatória.',
    },
    {
      icon: 'cards',
      title: 'Estudo ativo integrado',
      desc: 'Flashcards com repetição espaçada, quizzes e acompanhamento diário ligados aos seus arquivos.',
    },
    {
      icon: 'sparkles',
      title: 'Assistente nos seus materiais',
      desc: 'Peça resumos, explicações ou cartões de estudo a partir do documento que estiver lendo.',
    },
  ];

  return h('div', { class: 'onb-step' },
    h('div', { class: 'onb-hero' },
      h('span', { class: 'onb-hero-ico', 'aria-hidden': 'true' }, ico('sparkles', 22)),
      h('h1', { id: 'onb-title' }, 'Bem-vindo ao Lumen'),
      h('p', { class: 'onb-lead' }, 'Um espaço calmo para ler, anotar e revisar seus materiais em pastas locais.')),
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
      h('button', { type: 'button', class: 'btn small', onClick: onPickFolder }, 'Trocar'))
    : h('div', { class: 'onb-pick-row' },
      h('button', { type: 'button', class: 'btn', onClick: onPickFolder },
        ico('folder-open', 15), `Escolher pasta de ${activeModeObj.singular}…`),
      h('span', { class: 'onb-pick-hint' }, 'Opcional. Você também pode adicionar depois na tela inicial.'));

  return h('div', { class: 'onb-step' },
    h('div', { class: 'onb-step-head' },
      h('h1', { id: 'onb-title' }, MODE_LIST.length > 1 ? 'Escolha seu primeiro espaço' : 'Escolha a pasta do seu ambiente de estudo'),
      h('p', { class: 'onb-lead' }, MODE_LIST.length > 1
        ? 'Cada pasta adicionada funciona como um espaço separado por modo.'
        : 'Selecione a pasta onde ficam suas cadeiras, PDFs e notas.')),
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
        claudeConnected ? badge('Conectado', true) : (claudeDetected ? badge('Detectado') : '')),
      h('p', { class: 'onb-simple-card-desc' }, 'Usa sua conta Claude no app e conecta o Claude Desktop / Claude Code às suas pastas.'),
      h('div', { class: 'onb-simple-card-actions' },
        h('button', {
          type: 'button',
          class: 'btn primary small',
          disabled: Boolean(busyAction),
          onClick: onConnectClaude,
        }, busyAction === 'claude' ? 'Conectando…' : (claudeConnected ? 'Atualizar conexão' : 'Conectar Claude')),
        h('button', {
          type: 'button',
          class: 'btn small',
          disabled: Boolean(busyAction),
          onClick: onCopyContext,
        }, ico('copy', 12), 'Copiar instruções'))),

    h('div', { class: `onb-simple-card ${agyConnected ? 'is-connected' : ''}` },
      h('div', { class: 'onb-simple-card-head' },
        h('strong', null, 'Antigravity'),
        agyConnected ? badge('Conectado', true) : (agyDetected ? badge('Detectado') : '')),
      h('p', { class: 'onb-simple-card-desc' }, 'Usa sua conta Google ou chave de API do Gemini direto no Lumen.'),
      h('div', { class: 'onb-simple-card-actions' },
        h('button', {
          type: 'button',
          class: 'btn primary small',
          disabled: Boolean(busyAction),
          onClick: onConnectAntigravity,
        }, busyAction === 'agy' ? 'Conectando…' : (agyConnected ? 'Trocar conta' : 'Conectar Antigravity')))),

    h('div', { class: `onb-simple-card ${opencodeReady ? 'is-connected' : ''}` },
      h('div', { class: 'onb-simple-card-head' },
        h('strong', null, 'Usar agente padrão (OpenCode)'),
        opencodeReady ? badge('Pronto', true) : (opencodeInstalled ? badge('Instalado') : '')),
      h('p', { class: 'onb-simple-card-desc' }, 'Instala o agente padrão gratuito no seu computador e deixa tudo pronto automaticamente.'),
      h('div', { class: 'onb-simple-card-actions' },
        h('button', {
          type: 'button',
          class: 'btn primary small',
          disabled: Boolean(busyAction),
          onClick: onSetupDefaultAgent,
        }, busyAction === 'opencode'
          ? 'Instalando agente padrão…'
          : (opencodeReady ? 'Agente padrão ativo' : (opencodeInstalled ? 'Ativar agente padrão' : 'Instalar agente padrão'))))),
  ];

  return h('div', { class: 'onb-step' },
    h('div', { class: 'onb-step-head' },
      h('h1', { id: 'onb-title' }, 'Escolha seu agente de IA'),
      h('p', { class: 'onb-lead' }, 'Conecte o assistente que preferir para conversar sobre suas pastas e criar resumos, flashcards e quizzes.')),
    h('div', { class: 'onb-simple-agents' }, cards),
    h('p', { class: 'onb-simple-note' }, 'A conexão externa (como no Claude Desktop) permite conversar sobre suas pastas no app do Claude; já o Claude Code, o Antigravity e o agente padrão também ativam o chat dentro do Lumen.'));
}

function renderShortcutsStep() {
  const tips = [
    {
      keys: '1× / 2×',
      title: 'Abas temporárias na barra lateral',
      desc: 'Um clique pré-visualiza o arquivo sem poluir as abas; dois cliques fixam a aba.',
    },
    {
      keys: fmtShortcut('⌘P'),
      title: 'Abrir rapidamente',
      desc: 'Busque qualquer arquivo, nota ou ação pelo nome sem tirar as mãos do teclado.',
    },
    {
      keys: fmtShortcut('⌘\\'),
      title: 'Foco na leitura',
      desc: 'Oculte a barra lateral a qualquer momento ou abra dois arquivos lado a lado.',
    },
  ];

  return h('div', { class: 'onb-step' },
    h('div', { class: 'onb-step-head' },
      h('h1', { id: 'onb-title' }, 'Três atalhos para navegar melhor'),
      h('p', { class: 'onb-lead' }, 'Pequenos gestos que mantêm sua área de estudo limpa e rápida.')),
    h('div', { class: 'onb-shortcuts' },
      tips.map((tip) => h('div', { class: 'onb-shortcut-row' },
        h('kbd', { class: 'onb-kbd' }, tip.keys),
        h('div', { class: 'onb-point-text' },
          h('strong', null, tip.title),
          h('p', null, tip.desc))))),
    h('div', { class: 'onb-help-note' },
      ico('quiz', 15),
      h('span', null,
        'Ficou com alguma dúvida sobre o app? Pressione ',
        h('kbd', { class: 'onb-kbd-inline' }, fmtShortcut('⌘,')),
        ' para abrir as Configurações e acesse a aba ',
        h('strong', null, 'Ajuda'),
        ' para conversar com nosso assistente exclusivo.')));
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
  const dots = h('div', { class: 'onb-dots', role: 'tablist', 'aria-label': 'Etapas do onboarding' });
  const backBtn = h('button', { type: 'button', class: 'btn', onClick: () => { if (step > 0) { step -= 1; paint(); } } }, 'Voltar');
  const nextBtn = h('button', { type: 'button', class: 'btn primary' });
  const skipBtn = h('button', { type: 'button', class: 'btn ghost small onb-skip' }, 'Pular');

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
        throw firstErr || new Error('Não foi possível conectar o Claude.');
      }
      localStorage.setItem('lumen.agentClient', 'claude-desktop');
      claudeDone = true;
      await refreshClients();
      if (state.ai.providers?.claude) {
        updateSettings({ aiProvider: 'claude' });
      } else {
        updateSettings({ aiProvider: 'auto' });
      }
      toast('Claude conectado! Reinicie o Claude Desktop se ele já estiver aberto.', { kind: 'success' });
    } catch (err) {
      toast(err.message || 'Não foi possível conectar o Claude.', { kind: 'error' });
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
          throw new Error('Instalador automático indisponível nesta versão.');
        }
        await api.ai.installOpenCode();
      } else {
        await api.agent.installMcp({ clientId: 'opencode' });
      }
      localStorage.setItem('lumen.agentClient', 'opencode');
      opencodeDone = true;
      await refreshClients();
      updateSettings({ aiProvider: 'opencode' });
      toast('Agente padrão (OpenCode) instalado e pronto para uso!', { kind: 'success' });
    } catch (err) {
      toast(err.message || 'Não foi possível instalar o agente padrão.', { kind: 'error' });
    } finally {
      busyAction = '';
      paint();
    }
  };

  const copyAgentContext = async () => {
    const vaultPath = createdSpace?.path || spaces()[0]?.path || null;
    const subjects = getSubjectIds().map((id) => ({ id, name: subject(id).name }));
    const ok = await copyText(onboardingPrompt({ vaultPath, subjects }));
    toast(ok ? 'Contexto do Lumen copiado! Cole no seu agente.' : 'Não foi possível copiar o contexto.', { kind: ok ? 'success' : 'error' });
  };

  function paint() {
    clear(dots);
    for (let i = 0; i < TOTAL_STEPS; i += 1) {
      dots.append(h('button', {
        type: 'button',
        class: `onb-dot ${i === step ? 'active' : i < step ? 'done' : ''}`,
        'aria-label': `Etapa ${i + 1} de ${TOTAL_STEPS}`,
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
      nextBtn.textContent = 'Continuar';
    } else {
      nextBtn.textContent = createdSpace ? 'Abrir espaço' : 'Começar';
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
