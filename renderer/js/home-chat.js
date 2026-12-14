// Conversas do Início: chat com o agy sobre a pasta de estudo inteira.
// As vistas fixas são recriadas a cada visita, então as conversas vivem aqui (fora da vista): sair do
// Início no meio de uma resposta não interrompe nada. O histórico fica em userData/chats (main/chats.js).
import { uid, debounce, toast } from './dom.js';
import { createAssistant } from './assistant.js';
import { chatTitle } from './lib/chat-context.js';
import { truncateHistoryAt } from './lib/chat-rich.js';
import { openView } from './router.js';
import { activeSpace } from './state.js';

const api = window.lumen;
const MAX_LIVE = 5; // conversas com sessão aberta no agy ao mesmo tempo
const live = new Map(); // id → { data, assistant }
const listeners = new Set();
let activeId = null;
let summaries = []; // [{ id, title, createdAt, updatedAt, count }]
let emptyView = null; // função que desenha o estado vazio (definida pela vista do Início)

const emit = () => { for (const fn of listeners) { try { fn(); } catch (e) { console.error(e); } } };
export function onHomeChat(fn) { listeners.add(fn); return () => listeners.delete(fn); }
export function setEmptyView(fn) { emptyView = fn; }
export const conversations = () => summaries;
export const activeConversation = () => live.get(activeId) || null;

export async function loadConversations() {
  const sid = activeSpace()?.id || null;
  try {
    const all = await api.chats.list();
    summaries = sid ? all.filter((c) => (c.spaceId || 'study-default') === sid) : all;
  } catch { summaries = []; }
  emit();
  return summaries;
}

export function resetHomeChats() {
  for (const e of live.values()) {
    try { e.assistant.dispose(); } catch {}
    e.assistant.el.remove();
  }
  live.clear();
  for (const fn of savers.values()) fn.cancel?.();
  savers.clear();
  activeId = null;
  summaries = [];
  emit();
}

const savers = new Map();
function save(entry) {
  if (!entry.data.messages.length) return; // conversa vazia não vai para o histórico
  let fn = savers.get(entry.data.id);
  if (!fn) {
    fn = debounce(() => api.chats.save(entry.data).catch((err) => toast(`Could not save conversation: ${err.message}`, { kind: 'error' })), 400);
    savers.set(entry.data.id, fn);
  }
  fn();
  const meta = { id: entry.data.id, spaceId: entry.data.spaceId || null, title: entry.data.title, createdAt: entry.data.createdAt, updatedAt: entry.data.updatedAt, count: entry.data.messages.length };
  summaries = [meta, ...summaries.filter((s) => s.id !== meta.id)].sort((a, b) => b.updatedAt - a.updatedAt);
  emit();
}

function mount(data) {
  const entry = { data, assistant: null };
  entry.assistant = createAssistant({
    scope: 'vault',
    history: data.messages,
    sessionId: data.sessionId || null,
    context: data.context,
    emptyView: (args) => emptyView?.(args),
    onRecord: (msg) => {
      data.messages.push(msg);
      if (msg.role === 'user' && (!data.title || data.title === 'New conversation' || data.title === 'Nova conversa')) data.title = chatTitle(msg.text || 'Attached image');
      data.updatedAt = Date.now();
      save(entry);
    },
    onTruncate: (index) => {
      data.messages = truncateHistoryAt(data.messages, index);
      data.sessionId = null;
      data.updatedAt = Date.now();
      save(entry);
    },
    onSession: (sessionId) => { data.sessionId = sessionId; save(entry); },
  });
  entry.assistant.onContextChange = () => { data.context = entry.assistant.context; save(entry); };
  live.set(data.id, entry);
  // Limita as sessões abertas: descarta as mais antigas que não estão respondendo.
  if (live.size > MAX_LIVE) {
    for (const [id, e] of live) {
      if (live.size <= MAX_LIVE) break;
      if (id === data.id || e.assistant.running) continue;
      e.assistant.dispose();
      e.assistant.el.remove();
      live.delete(id);
    }
  }
  return entry;
}

// Conversa nova (reaproveita a ativa se ela ainda estiver vazia).
export function newConversation() {
  const cur = activeConversation();
  if (cur && !cur.data.messages.length) { emit(); return cur; }
  const now = Date.now();
  const entry = mount({ id: uid(), spaceId: activeSpace()?.id || null, title: 'New conversation', createdAt: now, updatedAt: now, sessionId: null, context: { files: [], folders: [] }, messages: [] });
  activeId = entry.data.id;
  emit();
  return entry;
}

export async function openConversation(id) {
  if (!live.has(id)) {
    const data = await api.chats.get(id);
    if (!data) { toast('This conversation no longer exists.', { kind: 'error' }); await loadConversations(); return null; }
    data.messages ||= [];
    data.context ||= { files: [], folders: [] };
    mount(data);
  }
  activeId = id;
  emit();
  return live.get(id);
}

export async function deleteConversation(id) {
  const e = live.get(id);
  if (e) { e.assistant.dispose(); e.assistant.el.remove(); live.delete(id); }
  savers.get(id)?.cancel?.();
  savers.delete(id);
  await api.chats.delete(id).catch(() => {});
  summaries = summaries.filter((s) => s.id !== id);
  if (activeId === id) { activeId = null; newConversation(); } else emit();
}

// A conversa à vista no Início (cria uma se não houver).
export function ensureActive() { return activeConversation() || newConversation(); }

// Abre o Início com um texto pronto no campo (ex.: "Crie um quiz sobre…"), numa conversa vazia.
export function askInHome(draft = '', { context } = {}) {
  const cur = activeConversation();
  const entry = cur && !cur.data.messages.length ? cur : newConversation();
  openView('home');
  requestAnimationFrame(() => {
    if (context?.folder) entry.assistant.attachFolder(context.folder);
    if (context?.file) entry.assistant.attachFile(context.file);
    entry.assistant.setDraft(draft);
  });
}
