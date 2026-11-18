// Assistente no inspetor: conversa com o agente do agy (ACP, ver main/agent.js) sobre o arquivo aberto.
// O agente lê e edita o documento pelas ferramentas doc_* (executadas aqui, via ctx.docApi) e usa o
// servidor MCP do Lumen para a pasta de estudo. As edições aparecem no editor na hora e podem ser desfeitas.
import { h, clear, ico, toast, uid, debounce, modal, contextMenu, baseName } from './dom.js';
import { state, updateSettings } from './state.js';
import { openFile, openView } from './router.js';
import { renderMarkdown } from './md.js';
import { openGenerate } from './generate.js';

const api = window.lumen;
const chats = new Map(); // chatId → instância

// Modelos padrão por configuração (antes da sessão existir, quando ainda não sabemos a lista do agy).
const DEFAULT_MODEL = { fast: 'gemini-3.8-flash', quality: 'claude-sonnet-4-6' };
const knownModels = () => { try { return JSON.parse(localStorage.getItem('lumen.agentModels')) || null; } catch { return null; } };

const TOOL_LABEL = {
  doc_info: 'Vendo o arquivo e a seleção', doc_read: 'Lendo o documento', doc_edit: 'Editando o documento', doc_export_pdf: 'Exportando PDF',
  lumen_overview: 'Consultando a pasta de estudo', lumen_list_files: 'Listando arquivos', lumen_read_file: 'Lendo um material',
  lumen_search: 'Buscando nas notas', lumen_list_study_sets: 'Vendo os conjuntos de estudo',
  lumen_create_flashcards: 'Criando flashcards', lumen_create_quiz: 'Criando quiz',
};
function toolLabel(call) {
  const name = String(call.name || '').replace(/^mcp_lumen_doc_|^mcp_lumen_/, '');
  return TOOL_LABEL[name] || call.title || name || 'Ferramenta';
}

// ---------- Roteamento global (main → chat certo) ----------
let wired = false;
function wire() {
  if (wired || !api.agent) return;
  wired = true;
  api.agent.onUpdate(({ chatId, update }) => chats.get(chatId)?.onUpdate(update));
  api.agent.onRequest('agent:tool', ({ chatId, name, args }) => {
    const chat = chats.get(chatId);
    if (!chat) throw new Error('A conversa não está mais aberta no Lumen.');
    return chat.runTool(name, args);
  });
  api.agent.onRequest('agent:permission', ({ chatId, toolCall, options }) => {
    const chat = chats.get(chatId);
    return chat ? chat.askPermission(toolCall, options) : null;
  });
}

function consent() {
  if (state.data.settings.aiConsent) return Promise.resolve(true);
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    const remember = h('input', { type: 'checkbox', checked: true });
    const m = modal({
      title: 'Usar o assistente?',
      width: 440,
      body: [
        h('p', null, 'O assistente usa o Antigravity CLI (agy) com a sua conta. O que você escrever e o conteúdo do arquivo aberto são enviados ao provedor do modelo escolhido (Google ou Anthropic).'),
        h('label', { class: 'row', style: { gap: '8px', marginTop: '10px' } }, remember, h('span', null, 'Não perguntar de novo')),
      ],
      footer: [
        h('button', { class: 'btn', onClick: () => { finish(false); m.close(); } }, 'Cancelar'),
        h('button', { class: 'btn primary', onClick: () => { if (remember.checked) updateSettings({ aiConsent: true }); finish(true); m.close(); } }, 'Continuar'),
      ],
      onClose: () => finish(false),
    });
  });
}

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
}

// ---------- Painel ----------
export function createAssistant({ path, kind, ctx, collapsed, onToggle }) {
  wire();
  let chatId = null;
  let started = null; // promessa da sessão
  let running = false;
  let current = null; // mensagem do assistente sendo escrita
  let configOptions = knownModels() || [];
  const tools = new Map(); // toolCallId → elemento

  const list = h('div', { class: 'chat-list', role: 'log', 'aria-live': 'polite' });
  const input = h('textarea', { class: 'chat-input', rows: 1, placeholder: 'Pergunte ou peça uma alteração…', 'aria-label': 'Mensagem para o assistente' });
  const sendBtn = h('button', { class: 'chat-send', title: 'Enviar (↩)', 'aria-label': 'Enviar' }, ico('arrow-up', 15));
  const ctxChip = h('span', { class: 'chat-ctx muted' });
  const modelSel = h('select', { class: 'chat-model', 'aria-label': 'Modelo', title: 'Modelo' });
  const thinking = h('div', { class: 'chat-status muted', hidden: true }, h('span', { class: 'chat-dots' }, h('i'), h('i'), h('i')), h('span', null, 'Pensando…'));
  const menuBtn = h('button', { class: 'icon-btn tiny', title: 'Mais ações', 'aria-label': 'Mais ações do assistente' }, ico('more', 15));
  const chevron = h('button', { class: 'icon-btn tiny insp-chevron', title: 'Recolher', 'aria-label': 'Recolher o assistente', 'aria-expanded': String(!collapsed) }, ico('chevron-down', 13));

  const body = h('div', { class: 'chat-body' },
    list, thinking,
    h('div', { class: 'chat-compose' },
      input,
      h('div', { class: 'chat-compose-foot' }, ctxChip, h('span', { class: 'spacer' }), modelSel, sendBtn)));
  const el = h('section', { class: `insp-section assistant ${collapsed ? 'collapsed' : ''}` },
    h('div', { class: 'insp-head' },
      h('button', { class: 'insp-title-btn', onClick: () => toggle() }, h('span', { class: 'insp-title' }, 'Assistente')),
      h('span', { class: 'spacer' }), menuBtn, chevron),
    body);
  chevron.addEventListener('click', () => toggle());
  function toggle(force) {
    const c = force ?? !el.classList.contains('collapsed');
    el.classList.toggle('collapsed', c);
    chevron.setAttribute('aria-expanded', String(!c));
    onToggle?.(c);
  }

  // ----- Modelo -----
  function paintModels() {
    const model = configOptions.find((o) => o.id === 'model');
    const wanted = model?.currentValue || DEFAULT_MODEL[state.data.settings.aiModel] || DEFAULT_MODEL.fast;
    const options = model?.options || [{ value: DEFAULT_MODEL.fast, name: 'Gemini 3.8 Flash' }, { value: DEFAULT_MODEL.quality, name: 'Claude Sonnet 4.6' }];
    clear(modelSel).append(...options.map((o) => h('option', { value: o.value, selected: o.value === wanted }, o.name.replace(/\s*\(.*\)$/, ''))));
  }
  paintModels();
  modelSel.addEventListener('change', async () => {
    if (!chatId || !started) return;
    try { configOptions = await api.agent.setConfig({ chatId, configId: 'model', value: modelSel.value }); } catch (err) { toast(err.message, { kind: 'error' }); }
  });

  // ----- Contexto (seleção) -----
  const paintCtx = () => {
    const sel = ctx.docApi?.info?.().selecao;
    clear(ctxChip).append(ico(sel ? 'edit' : 'file', 11), h('span', null, sel ? `Seleção (${sel.length} car.)` : baseName(path)));
    ctxChip.title = sel ? `O assistente recebe o texto selecionado:\n${sel.slice(0, 300)}` : 'O assistente vê o arquivo aberto';
  };
  paintCtx();
  const onSel = debounce(paintCtx, 250);
  document.addEventListener('selectionchange', onSel);

  // ----- Mensagens -----
  const scrollDown = () => { list.scrollTop = list.scrollHeight; };
  function addUser(text) {
    list.append(h('div', { class: 'msg user' }, text));
    scrollDown();
  }
  function assistantMsg() {
    if (!current) {
      current = { text: '', el: h('div', { class: 'msg bot md' }) };
      list.append(current.el);
    }
    return current;
  }
  const paintCurrent = debounce(() => { if (current) { current.el.innerHTML = renderMarkdown(current.text, { path }); scrollDown(); } }, 60);
  function note(content, cls = '') {
    current = null;
    const n = h('div', { class: `msg note ${cls}` }, content);
    list.append(n);
    scrollDown();
    return n;
  }
  function emptyState() {
    const suggestions = ctx.docApi?.kind === 'docx'
      ? ['Revise a ortografia e a gramática', 'Resuma este documento em 5 tópicos', 'Deixe os títulos com o mesmo estilo', 'Exporte para PDF']
      : ctx.docApi?.kind === 'markdown'
        ? ['Organize esta nota com títulos', 'Explique a parte selecionada', 'Crie flashcards desta nota']
        : ['Explique este material', 'Quais são os conceitos principais?', 'Crie flashcards sobre isto'];
    clear(list).append(h('div', { class: 'chat-empty' },
      h('p', { class: 'muted' }, ctx.docApi?.kind ? 'Peça para explicar, revisar ou alterar o documento. O assistente edita direto no editor e você pode desfazer.' : 'Pergunte sobre este material.'),
      h('div', { class: 'chat-suggestions' }, suggestions.map((s) => h('button', { class: 'chip', onClick: () => send(s) }, s)))));
  }
  emptyState();

  function setRunning(on) {
    running = on;
    thinking.hidden = !on;
    clear(sendBtn).append(ico(on ? 'stop' : 'arrow-up', 15));
    sendBtn.title = on ? 'Parar' : 'Enviar (↩)';
    sendBtn.classList.toggle('stop', on);
  }

  // ----- Eventos do agente -----
  const instance = {
    onUpdate(u) {
      switch (u.sessionUpdate) {
        case 'agent_message_chunk':
          if (u.content?.type === 'text') { assistantMsg().text += u.content.text; paintCurrent(); }
          thinking.hidden = true;
          break;
        case 'agent_thought_chunk':
          if (running) thinking.hidden = false;
          break;
        case 'tool_call':
        case 'tool_call_update': {
          let t = tools.get(u.toolCallId);
          if (!t) {
            current = null;
            t = h('div', { class: 'msg tool' }, h('span', { class: 'tool-ico' }), h('span', { class: 'tool-label' }));
            tools.set(u.toolCallId, t);
            list.append(t);
          }
          const status = u.status || 'in_progress';
          t.dataset.status = status;
          const label = toolLabel(u);
          t.querySelector('.tool-label').textContent = label.length > 90 ? `${label.slice(0, 90)}…` : label;
          t.title = label;
          clear(t.querySelector('.tool-ico')).append(ico(status === 'completed' ? 'check' : status === 'failed' ? 'alert' : 'refresh', 12));
          thinking.hidden = status === 'completed' ? !running : true;
          scrollDown();
          break;
        }
        case 'config_option_update':
          configOptions = u.configOptions || configOptions;
          paintModels();
          break;
        case 'lumen_blocked':
          note([ico('lock', 12), h('span', null, 'Bloqueado: o assistente não usa o terminal nem escreve arquivos.')], 'muted');
          break;
        case 'lumen_stopped':
          started = null;
          chatId = null;
          if (running) { setRunning(false); note('O agy foi encerrado. A próxima mensagem começa uma conversa nova.', 'warn'); }
          break;
        default:
      }
    },

    async runTool(name, args) {
      const api2 = ctx.docApi;
      if (name === 'doc_info') return api2 ? api2.info() : { arquivo: path, tipo: kind, editavel: false, selecao: String(document.getSelection() || '') || null };
      if (!api2) {
        if (name === 'doc_read') return `O arquivo "${path}" (${kind}) não tem leitura pelo Lumen: use a cópia na pasta de trabalho ou lumen_read_file.`;
        throw new Error('Este tipo de arquivo não pode ser editado pelo assistente.');
      }
      if (name === 'doc_read') return api2.read(args);
      if (name === 'doc_edit') {
        const r = await api2.edit(args);
        if (r.applied) {
          const card = note([
            ico('edit', 12),
            h('span', null, r.summary || `${r.applied} ${r.applied === 1 ? 'alteração' : 'alterações'} no documento`),
            h('button', { class: 'link-btn', onClick: (e) => {
              if (api2.undo(r.token)) { e.target.replaceWith(h('span', { class: 'muted' }, 'desfeito')); toast('Alteração desfeita'); }
            } }, 'Desfazer'),
          ], 'edit');
          void card;
        }
        return r.result;
      }
      if (name === 'doc_export_pdf') {
        const rel = await api2.exportPdf(args.name);
        note([ico('file-pdf', 12), h('span', null, baseName(rel)), h('button', { class: 'link-btn', onClick: () => openFile(rel) }, 'Abrir')], 'edit');
        return `PDF criado em "${rel}".`;
      }
      throw new Error(`Ferramenta desconhecida: ${name}`);
    },

    askPermission(toolCall, options) {
      return new Promise((resolve) => {
        current = null;
        const raw = toolCall?.rawInput || toolCall?.args || {};
        const detail = raw.CommandLine || raw.command || raw.TargetFile || raw.path || raw.toolSummary || '';
        const card = h('div', { class: 'msg perm' },
          h('div', null, h('strong', null, 'O agente quer usar: '), toolCall?.title || toolCall?.name || 'uma ferramenta'),
          detail && h('code', null, String(detail).slice(0, 400)),
          h('div', { class: 'row' }, options.map((o) => h('button', {
            class: `btn small ${/allow/.test(o.kind) ? 'primary' : ''}`,
            onClick: () => { card.querySelector('.row').replaceWith(h('span', { class: 'muted small' }, o.name)); resolve(o.optionId); },
          }, o.name))));
        list.append(card);
        scrollDown();
      });
    },
  };

  // ----- Envio -----
  async function ensureSession() {
    if (started) return started;
    chatId = uid();
    chats.set(chatId, instance);
    started = api.agent.newChat({ chatId, path, model: modelSel.value }).then((r) => {
      configOptions = r.configOptions?.length ? r.configOptions : configOptions;
      try { localStorage.setItem('lumen.agentModels', JSON.stringify(configOptions.filter((o) => o.id === 'model'))); } catch {}
      paintModels();
    });
    started.catch(() => { chats.delete(chatId); started = null; chatId = null; });
    return started;
  }

  async function send(text) {
    const msg = String(text ?? input.value).trim();
    if (!msg || running) return;
    if (!(await consent())) return;
    if (list.querySelector('.chat-empty')) clear(list);
    input.value = '';
    autosize();
    addUser(msg);
    current = null;
    setRunning(true);
    try {
      await ensureSession();
      const info = ctx.docApi?.info?.() || { arquivo: path, tipo: kind };
      const sel = info.selecao;
      const prefix = `[Contexto do Lumen: arquivo aberto "${info.arquivo}" (${info.tipo}).${sel ? ` Texto selecionado pelo usuário: """${sel.slice(0, 4000)}""".` : ''}${ctx.docApi ? ' Use as ferramentas do servidor lumen_doc para ler ou editar.' : ''}]`;
      const res = await api.agent.prompt({ chatId, text: `${prefix}\n\n${msg}` });
      if (res?.stopReason === 'cancelled') note('Interrompido.', 'muted');
      else if (res?.stopReason === 'max_tokens') note('A resposta foi cortada (limite do modelo).', 'warn');
    } catch (err) {
      note(err.message, 'error');
    } finally {
      paintCurrent.flush?.();
      current = null;
      setRunning(false);
    }
  }

  const autosize = () => { input.style.height = 'auto'; input.style.height = `${Math.min(160, input.scrollHeight)}px`; };
  input.addEventListener('input', autosize);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
  });
  sendBtn.addEventListener('click', () => { if (running) { if (chatId) api.agent.cancel(chatId); } else send(); });

  async function reset() {
    if (chatId) { api.agent.close(chatId); chats.delete(chatId); }
    chatId = null;
    started = null;
    tools.clear();
    current = null;
    setRunning(false);
    emptyState();
  }

  // ----- Menu ⋯ -----
  async function copyContext() {
    const vault = state.data.settings.vaultPath || '';
    const info = ctx.docApi?.info?.() || { arquivo: path, tipo: kind };
    let content = '';
    try { content = ctx.docApi ? ctx.docApi.read() : ''; } catch {}
    const text = [
      'Contexto do Lumen (app de estudo)',
      `Arquivo: ${vault ? `${vault}/` : ''}${path}`,
      `Tipo: ${info.tipo}`,
      info.selecao ? `Texto selecionado:\n"""\n${info.selecao}\n"""` : null,
      content ? `Conteúdo atual${ctx.docApi?.kind === 'docx' ? ' (um bloco por linha, "[n] (tipo) texto")' : ''}:\n${content.slice(0, 120000)}` : null,
      ctx.docApi?.kind === 'docx' ? 'Para alterar o documento, responda com as mudanças por número de bloco (o Lumen edita o .docx; não gere o arquivo).' : null,
    ].filter(Boolean).join('\n\n');
    if (await copyText(text)) toast('Contexto copiado. Cole no seu agente.', { kind: 'success' });
    else toast('Não foi possível copiar.', { kind: 'error' });
  }

  menuBtn.addEventListener('click', (e) => {
    const r = menuBtn.getBoundingClientRect();
    const canGenerate = ['markdown', 'pdf', 'text', 'code', 'notebook', 'docx'].includes(kind);
    contextMenu({ preventDefault() {}, clientX: r.left, clientY: r.bottom + 4 }, [
      { label: 'Nova conversa', icon: 'plus', run: reset },
      '-',
      canGenerate && { label: 'Gerar flashcards…', icon: 'sparkles', run: () => openGenerate({ path, kind: 'cards' }) },
      canGenerate && { label: 'Gerar quiz…', icon: 'quiz', run: () => openGenerate({ path, kind: 'quiz' }) },
      canGenerate && { label: 'Gerar resumo…', icon: 'file-text', run: () => openGenerate({ path, kind: 'summary' }) },
      canGenerate && '-',
      { label: 'Copiar contexto para outro agente', icon: 'copy', run: copyContext },
      ctx.docApi && { label: 'Exportar como PDF', icon: 'file-pdf', run: async () => {
        try { const rel = await ctx.docApi.exportPdf(); toast(`PDF criado: ${baseName(rel)}`, { kind: 'success', action: { label: 'Abrir', run: () => openFile(rel) } }); } catch (err) { toast(err.message, { kind: 'error' }); }
      } },
      { label: 'Conectar outro agente (MCP)…', icon: 'brain', run: () => openView('agent') },
    ]);
    e.stopPropagation();
  });

  return {
    el,
    focus: () => { toggle(false); input.focus(); },
    // Chamado quando o arquivo terminou de carregar (ctx.docApi passa a existir).
    ready() { if (list.querySelector('.chat-empty')) emptyState(); paintCtx(); },
    dispose() {
      document.removeEventListener('selectionchange', onSel);
      if (chatId) { api.agent.close(chatId); chats.delete(chatId); }
    },
  };
}
