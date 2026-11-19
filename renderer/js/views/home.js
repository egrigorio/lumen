// Início: um chat com o assistente sobre a pasta de estudo inteira, no estilo de um app de IA.
// À esquerda, as conversas (nova e anteriores); no centro, a conversa ativa. Sem mensagens, mostra
// "Por onde começamos?" com os últimos arquivos vistos para usar como contexto e sugestões.
import { h, clear, ico, relativeTime, baseName, stripExt, contextMenu, confirmDialog } from '../dom.js';
import { state, on, subject, subjectOf, getSubjectIds, recentFiles, cardCounts } from '../state.js';
import { kindOf } from '../lib/filetypes.js';
import {
  onHomeChat, setEmptyView, conversations, activeConversation, loadConversations,
  newConversation, openConversation, deleteConversation, ensureActive,
} from '../home-chat.js';

function greeting() {
  const hour = new Date().getHours();
  return hour < 5 ? 'Boa madrugada' : hour < 12 ? 'Bom dia' : hour < 19 ? 'Boa tarde' : 'Boa noite';
}

// Estado vazio da conversa (chamado pelo assistente sempre que o contexto muda).
function emptyView({ files, attachFile, removeFile, send }) {
  const recent = recentFiles(6);
  const ids = getSubjectIds();
  const first = ids[0] ? subject(ids[0]).name : null;
  const due = cardCounts().due;
  const suggestions = [
    'O que eu estudei nesta semana? Faça um resumo curto.',
    'Em que pontos estou mais fraco e o que devo rever?',
    first ? `Explique os conceitos principais de ${first}.` : 'Explique os conceitos principais das minhas cadeiras.',
    'Monte um plano de estudo para a próxima prova.',
    due ? `Tenho ${due} cartões para revisar: por onde começo?` : 'Crie flashcards do último material que abri.',
  ];
  return h('div', { class: 'home-empty' },
    h('p', { class: 'home-hello muted' }, greeting()),
    h('h1', null, 'Por onde começamos?'),
    h('p', { class: 'muted' }, 'Pergunte sobre qualquer cadeira: o assistente consulta a pasta de estudo inteira. Para focar, adicione arquivos como contexto.'),
    !state.ai.available ? h('p', { class: 'home-warn' }, ico('alert', 13), h('span', null, 'O Antigravity CLI (agy) não foi encontrado. Instale-o e entre na sua conta para usar o assistente.')) : '',
    recent.length ? h('div', { class: 'home-ctx' },
      h('span', { class: 'home-ctx-label' }, 'Últimos arquivos vistos'),
      h('div', { class: 'home-ctx-list' }, recent.map((p) => {
        const picked = files.includes(p);
        const sid = subjectOf(p);
        return h('button', {
          class: `home-file ${picked ? 'on' : ''}`,
          title: picked ? `Remover ${p} do contexto` : `Adicionar ${p} ao contexto`,
          'aria-pressed': String(picked),
          style: { '--subject': sid ? subject(sid).color : 'var(--accent)' },
          onClick: () => (picked ? removeFile(p) : attachFile(p)),
        }, h('span', { class: 'home-file-ico' }, ico(kindOf(p).icon, 14)),
        h('span', { class: 'home-file-text' }, h('strong', null, stripExt(baseName(p))), h('span', { class: 'muted small' }, sid ? subject(sid).name : '')),
        ico(picked ? 'check' : 'plus', 13, 'home-file-add'));
      }))) : '',
    h('div', { class: 'chat-suggestions home-sugg' }, suggestions.map((s) => h('button', { class: 'chip', onClick: () => send(s) }, s))));
}
setEmptyView(emptyView);

export function renderHome(container) {
  const historyList = h('div', { class: 'home-history-list' });
  const side = h('aside', { class: 'home-history', 'aria-label': 'Conversas' },
    h('button', { class: 'btn home-new', onClick: () => newConversation() }, ico('edit', 14), 'Nova conversa'),
    h('div', { class: 'home-history-label' }, 'Conversas anteriores'),
    historyList);
  const main = h('div', { class: 'home-main' });
  container.append(h('div', { class: 'home-page' }, side, main));

  const paintHistory = () => {
    const act = activeConversation();
    const items = conversations();
    clear(historyList);
    if (!items.length) { historyList.append(h('p', { class: 'muted small home-history-empty' }, 'As conversas aparecem aqui.')); return; }
    for (const c of items) {
      historyList.append(h('button', {
        class: `home-conv ${act?.data.id === c.id ? 'active' : ''}`,
        title: c.title,
        onClick: () => openConversation(c.id),
        onContextmenu: (e) => contextMenu(e, [
          { label: 'Excluir conversa', icon: 'trash', danger: true, run: async () => {
            if (await confirmDialog({ title: 'Excluir esta conversa?', message: `"${c.title}" sai do histórico. Não dá para desfazer.`, confirmLabel: 'Excluir', danger: true })) deleteConversation(c.id);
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

