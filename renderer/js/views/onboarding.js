// Onboarding de primeira utilização: guia limpo e pulável em 4 passos (boas-vindas, espaço, agente e atalhos).
import { h, clear, ico, toast, baseName } from '../dom.js';
import { spaces, addSpace, updateSettings, getSubjectIds, subject } from '../state.js';
import { MODE_LIST, shortenHomePath } from '../lib/modes.js';
import { onboardingPrompt, copyText } from '../agent-prompts.js';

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
      h('h1', { id: 'onb-title' }, 'Escolha seu primeiro espaço'),
      h('p', { class: 'onb-lead' }, 'Cada pasta adicionada funciona como um espaço separado por modo.')),
    h('div', { class: 'onb-modes' }, modeCards),
    folderBox);
}

function renderAgentStep({
  clients,
  selectedClientId,
  installing,
  installedPath,
  onSelectClient,
  onInstallMcp,
  onChooseFile,
  onCopyContext,
}) {
  const selected = clients.find((c) => c.id === selectedClientId) || clients[0] || null;

  const grid = h('div', { class: 'onb-agents' },
    clients.map((c) => {
      const active = selected && selected.id === c.id;
      const badge = c.installed
        ? h('span', { class: 'onb-agent-badge ok' }, 'Instalado')
        : c.detected
          ? h('span', { class: 'onb-agent-badge' }, 'Detectado')
          : '';
      return h('button', {
        type: 'button',
        class: `onb-agent-card ${active ? 'is-selected' : ''}`,
        'aria-pressed': String(active),
        onClick: () => onSelectClient(c.id),
      },
      h('div', { class: 'onb-agent-top' },
        h('strong', null, c.name),
        badge),
      h('span', { class: 'onb-agent-hint' }, c.hint));
    }));

  const actionBox = selected ? h('div', { class: 'onb-install-box' },
    h('div', { class: 'onb-install-path' },
      ico(selected.installed || installedPath ? 'check' : 'folder', 14),
      h('span', null, installedPath
        ? `Conectado em ${shortenHomePath(installedPath)}`
        : selected.detected
          ? `Configuração encontrada em ${shortenHomePath(selected.configPath)}`
          : `Será salvo em ${shortenHomePath(selected.configPath)}`)),
    h('div', { class: 'onb-install-actions' },
      h('button', {
        type: 'button',
        class: 'btn primary small',
        disabled: installing,
        onClick: () => onInstallMcp(selected.id),
      }, installing ? 'Conectando…' : (selected.installed ? 'Atualizar conexão' : 'Conectar agente')),
      h('button', {
        type: 'button',
        class: 'btn small',
        onClick: onCopyContext,
      }, ico('copy', 12), 'Copiar instruções'),
      h('button', {
        type: 'button',
        class: 'btn ghost small',
        disabled: installing,
        onClick: () => onChooseFile(selected.id),
      }, 'Outro arquivo…'))) : '';

  return h('div', { class: 'onb-step' },
    h('div', { class: 'onb-step-head' },
      h('h1', { id: 'onb-title' }, 'Conecte seu agente favorito'),
      h('p', { class: 'onb-lead' }, 'Permita que seu agente de IA leia suas pastas, crie flashcards e quizzes dos seus materiais e tire dúvidas sobre o Lumen.')),
    clients.length ? grid : h('p', { class: 'onb-lead' }, 'Procurando agentes instalados…'),
    actionBox);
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
  let selectedClientId = localStorage.getItem('lumen.agentClient') || '';
  let installing = false;
  let installedPath = '';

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
      const list = await api.agent.detectClients();
      clients = Array.isArray(list) ? list : [];
      if (!clients.some((c) => c.id === selectedClientId)) {
        const firstDetected = clients.find((c) => c.installed) || clients.find((c) => c.detected) || clients[0];
        selectedClientId = firstDetected ? firstDetected.id : '';
      }
      if (step === 2) paint();
    } catch {}
  };
  refreshClients();

  const installMcp = async (clientId, customPath = null) => {
    installing = true;
    paint();
    try {
      const res = await api.agent.installMcp({ clientId, customPath });
      installedPath = res.configPath;
      localStorage.setItem('lumen.agentClient', clientId);
      await refreshClients();
      toast('MCP do Lumen instalado! Reinicie seu agente se ele já estiver aberto.', { kind: 'success' });
    } catch (err) {
      toast(err.message || 'Não foi possível instalar o MCP.', { kind: 'error' });
    } finally {
      installing = false;
      paint();
    }
  };

  const chooseCustomMcpFile = async (clientId) => {
    try {
      const file = await api.agent.chooseMcpFile();
      if (file) await installMcp(clientId, file);
    } catch (err) {
      toast(err.message, { kind: 'error' });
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
        selectedClientId,
        installing,
        installedPath,
        onSelectClient: (id) => {
          selectedClientId = id;
          installedPath = '';
          localStorage.setItem('lumen.agentClient', id);
          paint();
        },
        onInstallMcp: (id) => installMcp(id),
        onChooseFile: (id) => chooseCustomMcpFile(id),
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
