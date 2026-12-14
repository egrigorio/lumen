// Início: um chat com o assistente sobre a pasta de estudo inteira, no estilo de um app de IA.
// À esquerda, as conversas (nova e anteriores); no centro, a conversa ativa. Sem mensagens, mostra
// só os 3 últimos arquivos vistos para usar como contexto, logo acima da caixa de texto.
import { h, clear, ico, relativeTime, baseName, stripExt, contextMenu, confirmDialog } from '../dom.js';
import { state, on, subject, subjectOf, recentFiles } from '../state.js';
import { kindOf } from '../lib/filetypes.js';
import { openSettings } from './settings.js';
import {
  onHomeChat, setEmptyView, conversations, activeConversation, loadConversations,
  newConversation, openConversation, deleteConversation, ensureActive,
} from '../home-chat.js';

// Estado vazio da conversa (chamado pelo assistente sempre que o contexto muda).
function emptyView({ files, attachFile, removeFile }) {
  const recent = recentFiles(3);
  return h('div', { class: 'home-empty' },
    !state.ai.available ? h('div', { class: 'home-warn' },
      ico('alert', 14),
      h('span', null, 'No built-in AI connected. Connect Claude, Antigravity, or install the default agent (OpenCode) in Settings.'),
      h('button', {
        type: 'button',
        class: 'btn small',
        onClick: () => openSettings({ section: 'ai' }),
      }, 'Configure AI')) : '',
    recent.length ? h('div', { class: 'home-ctx' },
      h('span', { class: 'home-ctx-label' }, 'Recently viewed files'),
      h('div', { class: 'home-ctx-list' }, recent.map((p) => {
        const picked = files.includes(p);
        const sid = subjectOf(p);
        return h('button', {
          class: `home-file ${picked ? 'on' : ''}`,
          title: picked ? `Remove ${p} from context` : `Add ${p} to context`,
          'aria-pressed': String(picked),
          style: { '--subject': sid ? subject(sid).color : 'var(--accent)' },
          onClick: () => (picked ? removeFile(p) : attachFile(p)),
        }, h('span', { class: 'home-file-ico' }, ico(kindOf(p).icon, 14)),
        h('span', { class: 'home-file-text' }, h('strong', null, stripExt(baseName(p))), h('span', { class: 'muted small' }, sid ? subject(sid).name : '')),
        ico(picked ? 'check' : 'plus', 13, 'home-file-add'));
      }))) : '');
}
setEmptyView(emptyView);

export function renderHome(container) {
  const historyList = h('div', { class: 'home-history-list' });
  const side = h('aside', { class: 'home-history', 'aria-label': 'Conversations' },
    h('button', { class: 'btn home-new', onClick: () => newConversation() }, ico('edit', 14), 'New conversation'),
    h('div', { class: 'home-history-label' }, 'Previous conversations'),
    historyList);
  const main = h('div', { class: 'home-main' });
  container.append(h('div', { class: 'home-page' }, side, main));

  const paintHistory = () => {
    const act = activeConversation();
    const items = conversations();
    clear(historyList);
    if (!items.length) { historyList.append(h('p', { class: 'muted small home-history-empty' }, 'Conversations appear here.')); return; }
    for (const c of items) {
      historyList.append(h('button', {
        class: `home-conv ${act?.data.id === c.id ? 'active' : ''}`,
        title: c.title,
        onClick: () => openConversation(c.id),
        onContextmenu: (e) => contextMenu(e, [
          { label: 'Delete conversation', icon: 'trash', danger: true, run: async () => {
            if (await confirmDialog({ title: 'Delete this conversation?', message: `"${c.title}" will be removed from history. This cannot be undone.`, confirmLabel: 'Delete', danger: true })) deleteConversation(c.id);
          } },
        ]),
      }, h('span', { class: 'home-conv-title' }, c.title), h('span', { class: 'muted small' }, relativeTime(c.updatedAt))));
    }
  };

  // Só move o elemento do assistente: a conversa continua viva quando a vista é destruída.
  const paintMain = () => {
    const entry = ensureActive();
    if (main.firstChild !== entry.assistant.el) clear(main).append(entry.assistant.el);
  };

  const paint = () => { paintMain(); paintHistory(); };
  paint();
  loadConversations();
  const offs = [onHomeChat(paint), on('index', () => { const e = activeConversation(); if (e && !e.data.messages.length) e.assistant.ready(); })];
  requestAnimationFrame(() => activeConversation()?.assistant.el.querySelector('.chat-input')?.focus());
  return () => {
    offs.forEach((f) => f());
    activeConversation()?.assistant.el.remove();
  };
}

