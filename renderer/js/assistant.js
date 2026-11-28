// Assistente no inspetor: conversa com o agente do agy (ACP, ver main/agent.js) sobre o arquivo aberto.
// O agente lê e edita o documento pelas ferramentas doc_* (executadas aqui, via ctx.docApi) e usa o
// servidor MCP do Lumen para a pasta de estudo. As edições aparecem no editor na hora e podem ser desfeitas.
import { h, clear, ico, toast, uid, debounce, modal, contextMenu, baseName, dirName } from './dom.js';
import { state, updateSettings, recentFiles, getSubjectIds, subject, activeMode, hasFeature } from './state.js';
import { openFile, openView } from './router.js';
import { renderMarkdown } from './md.js';
import { openGenerate } from './generate.js';
import { isNearBottom, makeQuote, addQuote, buildPrefix, formatReplay, MAX_AREA_TEXT_CHARS } from './lib/chat-context.js';
import { kindOf } from './lib/filetypes.js';
import { sideBySideDiff } from './lib/diff.js';

const api = window.lumen;
const chats = new Map(); // chatId → instância
const instances = new Set(); // painéis de assistente vivos (para anexar pasta/citação de fora)

const isVisible = (inst) => inst.el.isConnected && inst.el.getClientRects().length > 0 && getComputedStyle(inst.el).visibility !== 'hidden';

// Anexa uma pasta do vault ao assistente que está à vista (usado pela árvore). Devolve false se não houver um.
export function attachFolderToChat(rel) {
  const inst = [...instances].reverse().find(isVisible);
  if (!inst) return false;
  inst.attachFolder(rel);
  inst.focus();
  return true;
}

// ---------- Citar ----------
// Um único botão flutuante "Citar" para a página toda: aparece ao selecionar texto numa resposta do assistente
// ou no documento aberto, e entrega a citação ao assistente dono daquele texto.
let quoteBtn = null;
let quoteTarget = null; // { inst, quote }
function hideQuoteBtn() { if (quoteBtn) quoteBtn.hidden = true; quoteTarget = null; }
function quoteOwner(node) {
  const elm = node?.nodeType === 1 ? node : node?.parentElement;
  if (!elm || elm.closest('.chat-compose, textarea, input')) return null;
  const bot = elm.closest('.msg.bot');
  if (bot) { const inst = [...instances].find((i) => i.el.contains(bot)); return inst ? { inst, source: 'resposta do assistente' } : null; }
  const view = elm.closest('.file-view');
  if (!view?.dataset.path) return null;
  const inst = [...instances].reverse().find((i) => i.path === view.dataset.path && isVisible(i));
  return inst ? { inst, source: view.dataset.path } : null;
}
function updateQuoteBtn() {
  const sel = document.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return hideQuoteBtn();
  const owner = quoteOwner(sel.anchorNode);
  const q = owner && makeQuote(sel.toString(), owner.source);
  if (!q) return hideQuoteBtn();
  if (!quoteBtn) {
    quoteBtn = h('button', { class: 'quote-fab', type: 'button', hidden: true }, ico('quote', 12), h('span', null, 'Citar'));
    // mousedown: evita perder a seleção antes do clique
    quoteBtn.addEventListener('mousedown', (e) => e.preventDefault());
    quoteBtn.addEventListener('click', () => {
      if (quoteTarget) { quoteTarget.inst.addQuote(quoteTarget.quote); document.getSelection()?.removeAllRanges(); }
      hideQuoteBtn();
    });
    document.body.append(quoteBtn);
  }
  const rect = sel.getRangeAt(0).getBoundingClientRect();
  quoteTarget = { inst: owner.inst, quote: q };
  quoteBtn.hidden = false;
  quoteBtn.style.left = `${Math.max(8, Math.min(window.innerWidth - 80, rect.left + rect.width / 2 - 30))}px`;
  quoteBtn.style.top = `${Math.max(8, rect.top - 34)}px`;
}
let quoteWired = false;
function wireQuote() {
  if (quoteWired) return;
  quoteWired = true;
  document.addEventListener('mouseup', () => setTimeout(updateQuoteBtn, 0));
  document.addEventListener('keyup', (e) => { if (e.shiftKey || e.key === 'Escape') updateQuoteBtn(); });
  document.addEventListener('selectionchange', () => { const s = document.getSelection(); if (!s || s.isCollapsed) hideQuoteBtn(); });
  document.addEventListener('scroll', hideQuoteBtn, true);
}

// Modelos padrão do Google por configuração (antes da sessão existir, quando ainda não sabemos a lista do agy).
const DEFAULT_MODEL = { fast: 'gemini-3.8-flash', quality: 'gemini-4-neon' };
const isGoogleModel = (id) => /^(?:google\/)?gemini[-_]/i.test(String(id || '').trim());
const filterGoogleOptions = (opts) => (Array.isArray(opts) ? opts.map((o) => {
  if (!o || o.id !== 'model' || !Array.isArray(o.options)) return o;
  const filtered = o.options.filter((m) => m && isGoogleModel(m.value));
  if (!filtered.length) return o;
  const hasCur = filtered.some((m) => m.value === o.currentValue);
  const fallback = filtered.find((m) => /^gemini-3\.8-flash/i.test(m.value)) || filtered[0];
  return { ...o, options: filtered, currentValue: hasCur ? o.currentValue : fallback.value };
}) : []);
const knownModels = () => { try { return filterGoogleOptions(JSON.parse(localStorage.getItem('lumen.agentModels')) || []); } catch { return []; } };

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
        h('p', null, 'O assistente usa o Antigravity CLI (agy) com a sua conta. O que você escrever e o conteúdo do arquivo aberto são enviados ao provedor do modelo (Google).'),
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
// scope 'file': painel do inspetor, ao lado de um arquivo (path/kind/ctx).
// scope 'vault': chat do Início, sem arquivo; o contexto é a pasta de estudo inteira. Aceita `history`
// (mensagens salvas, mostradas e retomadas com session/load), `sessionId`, `onRecord(msg)` e `onSession(id)`.
export function createAssistant({ path = null, kind = null, ctx = {}, collapsed = false, onToggle, scope = 'file', history = null, sessionId: savedSession = null, context = null, onRecord, onSession, emptyView = null, onAreaClear = null, onAreaRestrict = null, onAreaClick = null, onBeforeSendArea = null }) {
  wire();
  wireQuote();
  const vault = scope === 'vault';
  let chatId = null;
  let lastSessionId = savedSession || null;
  let started = null; // promessa da sessão
  let running = false;
  let wasCancelled = false;
  let current = null; // mensagem do assistente sendo escrita
  let configOptions = knownModels();
  const tools = new Map(); // toolCallId → elemento
  let stick = true; // acompanha o fim da lista enquanto o usuário não rolar para cima
  let quotes = []; // citações anexadas à próxima mensagem
  let area = null; // área selecionada com o cursor sobre a vista
  let folders = []; // pastas do vault anexadas à conversa
  let announced = new Set(); // pastas cuja lista de arquivos o agente já recebeu
  let files = []; // arquivos do vault anexados como contexto (Início)
  if (context) { folders = (context.folders || []).slice(0, 5); files = (context.files || []).slice(0, 12); }
  let replay = ''; // histórico a mandar uma vez, se a sessão antiga não puder ser retomada
  let queued = null; // { msg, quotes, area } aguardando fim do turno atual
  const turnBots = []; // respostas do assistente na mensagem em andamento (para o histórico)
  const pendingDiffs = new Set(); // revisões de diff abertas (para cancelar no dispose)

  const list = h('div', { class: 'chat-list', role: 'log', 'aria-live': 'polite' });
  const input = h('textarea', { class: 'chat-input', rows: 1, placeholder: vault ? activeMode().askPlaceholder : 'Pergunte ou peça uma alteração…', 'aria-label': 'Mensagem para o assistente' });
  const sendBtn = h('button', { class: 'chat-send', title: 'Enviar (↩)', 'aria-label': 'Enviar' }, ico('arrow-up', 15));
  const steerBtn = h('button', { class: 'chat-send steer', type: 'button', hidden: true, title: 'Enviar durante a resposta (↩)', 'aria-label': 'Enviar durante a resposta' }, ico('arrow-up', 15));
  const ctxChip = h('span', { class: 'chat-ctx muted' });
  const modelSel = h('select', { class: 'chat-model', 'aria-label': 'Modelo', title: 'Modelo' });
  const thinkingLabel = h('span', null, 'Pensando…');
  const thinking = h('div', { class: 'chat-status muted', hidden: true }, h('span', { class: 'chat-dots' }, h('i'), h('i'), h('i')), thinkingLabel);
  const menuBtn = h('button', { class: 'icon-btn tiny', title: 'Mais ações', 'aria-label': 'Mais ações do assistente' }, ico('more', 15));
  const chevron = h('button', { class: 'icon-btn tiny insp-chevron', title: 'Recolher', 'aria-label': 'Recolher o assistente', 'aria-expanded': String(!collapsed) }, ico('chevron-down', 13));

  const jumpBtn = h('button', { class: 'chat-jump', type: 'button', hidden: true, title: 'Ir para o fim', 'aria-label': 'Ir para o fim da conversa' }, ico('chevron-down', 13), h('span', null, 'Novo conteúdo'));
  const attachBtn = h('button', { class: 'icon-btn tiny', title: vault ? 'Adicionar contexto' : 'Anexar pasta como contexto', 'aria-label': vault ? 'Adicionar contexto' : 'Anexar pasta como contexto' }, ico('plus', 14));
  const chips = h('div', { class: 'chat-chips', hidden: true });
  const queuedBar = h('div', { class: 'chat-queued', hidden: true });
  const compose = h('div', { class: 'chat-compose' },
    queuedBar,
    chips,
    input,
    h('div', { class: 'chat-compose-foot' }, attachBtn, ctxChip, h('span', { class: 'spacer' }), modelSel, steerBtn, sendBtn));
  const body = h('div', { class: 'chat-body' },
    h('div', { class: 'chat-list-wrap' }, list, jumpBtn), thinking, compose);
  const el = vault
    ? h('section', { class: 'assistant home-chat' }, body)
    : h('section', { class: `insp-section assistant ${collapsed ? 'collapsed' : ''}` },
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
    const filtered = filterGoogleOptions(configOptions);
    const model = filtered.find((o) => o.id === 'model');
    const wanted = model?.currentValue || DEFAULT_MODEL[state.data.settings.aiModel] || DEFAULT_MODEL.fast;
    const options = model?.options || [{ value: DEFAULT_MODEL.fast, name: 'Gemini 3.8 Flash' }, { value: DEFAULT_MODEL.quality, name: 'Gemini 4 Neon' }];
    clear(modelSel).append(...options.map((o) => h('option', { value: o.value, selected: o.value === wanted }, o.name.replace(/\s*\(.*\)$/, ''))));
  }
  paintModels();
  modelSel.addEventListener('change', async () => {
    if (!chatId || !started) return;
    try { configOptions = await api.agent.setConfig({ chatId, configId: 'model', value: modelSel.value }); } catch (err) { toast(err.message, { kind: 'error' }); }
  });

  // ----- Contexto (seleção / área) -----
  const paintCtx = () => {
    ctxChip.classList.remove('restricted');
    if (vault) {
      const m = activeMode();
      clear(ctxChip).append(ico('folder', 11), h('span', null, m.vaultChip));
      ctxChip.title = m.vaultChipTitle;
      return;
    }
    if (area) {
      clear(ctxChip).append(
        ico(area.restricted ? 'lock' : 'area-select', 11),
        h('span', null, area.restricted ? `Restrito: ${area.label}` : `Foco: ${area.label}`),
      );
      ctxChip.classList.toggle('restricted', Boolean(area.restricted));
      ctxChip.title = area.restricted
        ? `Atuação restrita a esta zona (${area.scopeDetail || area.label})`
        : `Área selecionada como contexto (${area.scopeDetail || area.label})`;
      return;
    }
    const sel = ctx.docApi?.info?.().selecao;
    clear(ctxChip).append(ico(sel ? 'edit' : 'file', 11), h('span', null, sel ? `Seleção (${sel.length} car.)` : baseName(path)));
    ctxChip.title = sel ? `O assistente recebe o texto selecionado:\n${sel.slice(0, 300)}` : 'O assistente vê o arquivo aberto';
  };
  paintCtx();
  const onSel = debounce(paintCtx, 250);
  if (!vault) document.addEventListener('selectionchange', onSel);

  // ----- Mensagens -----
  // Auto-scroll inteligente: só acompanha o fim se o usuário já estava perto dele.
  const toEnd = () => { list.scrollTop = list.scrollHeight; stick = true; jumpBtn.hidden = true; };
  const scrollDown = () => { if (stick) toEnd(); else jumpBtn.hidden = false; };
  list.addEventListener('scroll', () => {
    stick = isNearBottom(list);
    if (stick) jumpBtn.hidden = true;
  }, { passive: true });
  jumpBtn.addEventListener('click', toEnd);
  function addUser(text, usedQuotes = [], usedArea = null) {
    list.append(h('div', { class: 'msg user' },
      usedArea && h('div', { class: `msg-area ${usedArea.restricted ? 'restricted' : ''}`, title: usedArea.scopeDetail || usedArea.label },
        usedArea.image?.dataUrl && h('img', { class: 'msg-area-thumb', src: usedArea.image.dataUrl, alt: '' }),
        ico(usedArea.restricted ? 'lock' : 'area-select', 11),
        h('span', null, usedArea.label)),
      usedQuotes.map((q) => h('blockquote', { class: 'msg-quote', title: q.source }, q.text.length > 160 ? `${q.text.slice(0, 160)}…` : q.text)),
      text));
    toEnd();
  }

  // ----- Chips de contexto: área, pastas e citações -----
  function paintChips() {
    chips.hidden = !area && !quotes.length && !folders.length && !files.length;
    const areaChip = area ? h('span', {
      class: `ctx-chip area ${area.restricted ? 'restricted' : ''}`,
      title: `${area.scopeDetail || area.label}${area.text ? `\n\n${area.text.slice(0, 300)}` : ''}`,
    },
    area.image?.dataUrl && h('img', { class: 'ctx-area-thumb', src: area.image.dataUrl, alt: '' }),
    h('button', {
      type: 'button',
      class: 'ctx-area-main',
      title: 'Ir para a área selecionada no documento',
      onClick: () => onAreaClick?.(),
    }, ico('area-select', 11), h('span', null, area.label)),
    h('button', {
      type: 'button',
      class: 'ctx-area-lock',
      'aria-pressed': String(Boolean(area.restricted)),
      'aria-label': 'Restringir IA a esta zona',
      title: area.restricted ? 'Restrito a esta zona (clique para liberar)' : 'Restringir IA a esta zona',
      onClick: (e) => { e.stopPropagation(); onAreaRestrict?.(!area.restricted); },
    }, ico(area.restricted ? 'lock' : 'unlock', 11)),
    h('button', {
      type: 'button',
      class: 'ctx-area-remove',
      'aria-label': 'Remover área selecionada',
      title: 'Limpar seleção',
      onClick: (e) => { e.stopPropagation(); onAreaClear?.(); },
    }, ico('x', 10))) : null;

    clear(chips).append(
      areaChip || '',
      ...files.map((f) => h('span', { class: 'ctx-chip file', title: `Arquivo anexado: ${f}` }, ico(kindOf(f).icon, 11), h('span', null, baseName(f)),
        h('button', { type: 'button', 'aria-label': `Remover ${baseName(f)}`, onClick: () => removeFile(f) }, ico('x', 10)))),
      ...folders.map((f) => h('span', { class: 'ctx-chip folder', title: `Pasta anexada: ${f}` }, ico('folder', 11), h('span', null, baseName(f) || f),
        h('button', { type: 'button', 'aria-label': `Remover a pasta ${f}`, onClick: () => { folders = folders.filter((x) => x !== f); announced.delete(f); paintChips(); } }, ico('x', 10)))),
      ...quotes.map((q, i) => h('span', { class: 'ctx-chip quote', title: `${q.source}

${q.text.slice(0, 400)}` }, ico('quote', 11), h('span', null, q.text.replace(/\s+/g, ' ').slice(0, 60)),
        h('button', { type: 'button', 'aria-label': 'Remover a citação', onClick: () => { quotes = quotes.filter((_, j) => j !== i); paintChips(); } }, ico('x', 10)))));
  }
  function attachFolder(rel) {
    if (folders.includes(rel)) return;
    folders = [...folders, rel].slice(-5);
    paintChips();
    changed();
  }
  function attachFile(rel) {
    if (files.includes(rel)) return;
    files = [...files, rel].slice(-12);
    paintChips();
    changed();
  }
  function removeFile(rel) { files = files.filter((x) => x !== rel); paintChips(); changed(); }
  const changed = () => { self?.onContextChange?.(); if (list.querySelector('.chat-empty')) emptyState(); };
  function addQuoteItem(q) { quotes = addQuote(quotes, q); paintChips(); }
  attachBtn.addEventListener('click', async (e) => {
    const r = attachBtn.getBoundingClientRect();
    const here = path ? dirName(path) : '';
    let top = [];
    try { top = (await api.vault.list('')).filter((x) => x.dir); } catch {}
    const recent = vault ? recentFiles(6).filter((f) => !files.includes(f)) : [];
    contextMenu({ preventDefault() {}, clientX: r.left, clientY: r.top - 4 }, [
      here && { label: `Pasta deste arquivo (${baseName(here)})`, icon: 'folder', run: () => attachFolder(here) },
      ...recent.map((f) => ({ label: baseName(f), icon: kindOf(f).icon, run: () => attachFile(f) })),
      recent.length && top.length && '-',
      ...top.map((d) => ({ label: `${activeMode().itemLabel}: ${subject(d.path).name || baseName(d.path)}`, icon: 'folder', run: () => attachFolder(d.path) })),
      !here && !top.length && !recent.length && { label: 'Nenhuma pasta disponível', icon: 'folder', run: () => {} },
    ]);
    e.stopPropagation();
  });
  // Arrastar uma pasta da árvore para o chat.
  compose.addEventListener('dragover', (e) => {
    const t = e.dataTransfer.types;
    if (t.includes('text/lumen-folder') || (vault && t.includes('text/lumen-path'))) { e.preventDefault(); e.stopPropagation(); compose.classList.add('drop'); }
  });
  compose.addEventListener('dragleave', () => compose.classList.remove('drop'));
  compose.addEventListener('drop', (e) => {
    compose.classList.remove('drop');
    const f = e.dataTransfer.getData('text/lumen-folder');
    if (f) { e.preventDefault(); attachFolder(f); return; }
    const p = vault && e.dataTransfer.getData('text/lumen-path');
    if (p) { e.preventDefault(); attachFile(p); }
  });
  function assistantMsg() {
    if (!current) {
      current = { text: '', el: h('div', { class: 'msg bot md' }) };
      list.append(current.el);
      turnBots.push(current);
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
    if (vault) {
      clear(list).append(h('div', { class: 'chat-empty' }, emptyView?.({ files, attachFile, removeFile, send, setDraft }) || ''));
      return;
    }
    const suggestions = ctx.docApi?.kind === 'docx'
      ? ['Revise a ortografia e a gramática', 'Resuma este documento em 5 tópicos', 'Deixe os títulos com o mesmo estilo', 'Exporte para PDF']
      : ctx.docApi?.kind === 'pptx'
        ? ['Resuma os slides em tópicos', 'Revise a ortografia dos slides', 'Adicione um slide de conclusão', 'Exporte para PDF']
        : ctx.docApi?.kind === 'markdown'
          ? ['Organize esta nota com títulos', 'Explique a parte selecionada', hasFeature('aiGenerateStudy') && 'Crie flashcards desta nota'].filter(Boolean)
          : kind === 'image'
            ? ['Descreva esta imagem em detalhes', 'Explique a área selecionada', hasFeature('aiGenerateStudy') && 'Crie flashcards sobre o conteúdo visual'].filter(Boolean)
            : kind === 'video' || kind === 'audio'
              ? ['Explique a área selecionada', 'Resuma os conceitos principais', hasFeature('aiGenerateStudy') && 'Crie perguntas de revisão sobre este tópico'].filter(Boolean)
              : ['Explique este material', 'Quais são os conceitos principais?', hasFeature('aiGenerateStudy') && 'Crie flashcards sobre isto'].filter(Boolean);
    clear(list).append(h('div', { class: 'chat-empty' },
      h('p', { class: 'muted' }, ctx.docApi?.kind ? 'Peça para explicar, revisar ou alterar o documento. O assistente edita direto no editor e você pode desfazer.' : 'Pergunte sobre este material.'),
      h('div', { class: 'chat-suggestions' }, suggestions.map((s) => h('button', { class: 'chip', onClick: () => send(s) }, s)))));
  }
  function setDraft(text) { input.value = text; autosize(); input.focus(); input.setSelectionRange(text.length, text.length); }

  // Histórico salvo (conversa anterior do Início).
  function addBot(text) {
    const m = h('div', { class: 'msg bot md' });
    m.innerHTML = renderMarkdown(text, { path });
    list.append(m);
  }
  if (history?.length) {
    for (const m of history) {
      if (m.role === 'user') list.append(h('div', { class: 'msg user' },
        (m.quotes || []).map((q) => h('blockquote', { class: 'msg-quote', title: q.source }, q.text.length > 160 ? `${q.text.slice(0, 160)}…` : q.text)), m.text));
      else if (m.role === 'bot') addBot(m.text);
    }
    requestAnimationFrame(toEnd);
  } else emptyState();

  function paintSteerBtn() {
    steerBtn.hidden = !running || !input.value.trim();
  }
  function paintQueued() {
    queuedBar.hidden = !queued;
    if (!queued) { clear(queuedBar); return; }
    const preview = queued.msg.replace(/\s+/g, ' ').slice(0, 70);
    clear(queuedBar).append(
      ico('clock', 11),
      h('span', { class: 'chat-queued-text' }, `Na fila: ${preview}${queued.msg.length > 70 ? '…' : ''}`),
      h('button', { type: 'button', class: 'icon-btn tiny', title: 'Remover da fila', 'aria-label': 'Remover mensagem da fila', onClick: () => { queued = null; paintQueued(); } }, ico('x', 11)),
    );
  }
  function setRunning(on) {
    running = on;
    if (!on) thinkingLabel.textContent = 'Pensando…';
    thinking.hidden = !on;
    clear(sendBtn).append(ico(on ? 'stop' : 'arrow-up', 15));
    sendBtn.title = on ? 'Parar' : 'Enviar (↩)';
    sendBtn.classList.toggle('stop', on);
    paintSteerBtn();
  }

  // ----- Eventos do agente -----
  const instance = {
    onUpdate(u) {
      switch (u.sessionUpdate) {
        case 'agent_message_chunk':
          if (u.content?.type === 'text') { assistantMsg().text += u.content.text; paintCurrent(); }
          thinkingLabel.textContent = 'Pensando…';
          thinking.hidden = true;
          break;
        case 'agent_thought_chunk':
          thinkingLabel.textContent = 'Pensando…';
          if (running) thinking.hidden = false;
          break;
        case 'lumen_status':
          thinkingLabel.textContent = u.text || 'Pensando…';
          if (running) thinking.hidden = !u.text;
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
          configOptions = filterGoogleOptions(u.configOptions || configOptions);
          paintModels();
          break;
        case 'lumen_blocked':
          note([ico('lock', 12), h('span', null, 'Bloqueado: o assistente não usa o terminal, agendamentos nem escreve arquivos diretamente.')], 'muted');
          break;
        case 'lumen_zone_blocked':
          note([ico('lock', 12), h('span', null, 'Bloqueado: a atuação está restrita à zona selecionada.')], 'muted');
          break;
        case 'lumen_stopped':
          started = null;
          chatId = null;
          if (u.sessionId) { lastSessionId = u.sessionId; savedSession = u.sessionId; }
          if (running) {
            setRunning(false);
            note('O processo do agy foi encerrado. A próxima mensagem tenta retomar a conversa.', 'warn');
          }
          break;
        default:
      }
    },

    async runTool(name, args) {
      const api2 = ctx.docApi;
      if (name === 'doc_info') {
        if (api2) return api2.info();
        return {
          arquivo: path,
          tipo: kind,
          editavel: false,
          selecao: area?.restricted ? null : (String(document.getSelection() || '') || null),
          areaSelecionada: area ? { label: area.label, restrita: Boolean(area.restricted), local: area.scopeDetail } : null,
        };
      }
      if (!api2) {
        if (name === 'doc_read') {
          if (area?.restricted) {
            const text = String(area.text || '').slice(0, MAX_AREA_TEXT_CHARS);
            return `[MODO RESTRITO ATIVO — atuação limitada à zona "${area.scopeDetail || area.label}" em "${path}".]\n\n${text || '(Recorte visual da zona selecionada anexado na conversa; não há texto extraível.)'}`;
          }
          return `O arquivo "${path}" (${kind}) não tem leitura pelo Lumen: use a cópia na pasta de trabalho ou lumen_read_file.`;
        }
        throw new Error('Este tipo de arquivo não pode ser editado pelo assistente.');
      }
      if (name === 'doc_read') return api2.read(args);
      if (name === 'doc_edit') {
        if (typeof api2.preview !== 'function') {
          const r = await api2.edit(args);
          if (r.applied) {
            note([
              ico('edit', 12),
              h('span', null, r.summary || `${r.applied} ${r.applied === 1 ? 'alteração' : 'alterações'} no documento`),
              h('button', { class: 'link-btn', onClick: (e) => {
                if (api2.undo(r.token)) { e.target.replaceWith(h('span', { class: 'muted' }, 'desfeito')); toast('Alteração desfeita'); }
              } }, 'Desfazer'),
            ], 'edit');
          }
          return r.result;
        }

        const prev = api2.preview(args);
        if (!prev.applied) return prev.result;

        const diff = sideBySideDiff(prev.before, prev.after, { context: 2 });
        const summary = prev.summary || args.summary || '';
        const { decision, finishCard } = await askDiffApproval({ path, summary, diff, operations: args.operations });

        if (decision.action === 'approve') {
          try {
            const r = await api2.edit(args);
            if (r.applied) {
              finishCard('Autorizado', r.token ? h('button', {
                class: 'link-btn',
                onClick: (e) => {
                  if (api2.undo(r.token)) { e.target.replaceWith(h('span', { class: 'muted' }, 'desfeito')); toast('Alteração desfeita'); }
                },
              }, 'Desfazer') : null);
            } else {
              finishCard('Não aplicado');
            }
            return r.result;
          } catch (err) {
            finishCard('Cancelado');
            return `Não foi possível aplicar a edição: ${err.message}`;
          }
        }

        if (decision.action === 'suggest') {
          finishCard(`Sugestão: «${decision.suggestion}»`);
          return `O usuário não autorizou esta edição ainda e enviou a seguinte sugestão para você refazer a alteração:\n<sugestao>\n${decision.suggestion}\n</sugestao>\nAplique uma nova chamada a doc_edit seguindo essa sugestão.`;
        }

        finishCard('Recusado');
        return 'O usuário recusou esta edição no documento. Nenhuma alteração foi aplicada. Não tente aplicar a mesma edição novamente; pergunte se deseja outra abordagem ou aguarde novas instruções.';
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

  function renderDiffSegments(segs, tag) {
    if (!segs || !segs.length) return '';
    return segs.map((s) => (s.type === 'eq' ? s.text : h(tag, { class: tag === 'del' ? 'diff-word-del' : 'diff-word-add' }, s.text)));
  }

  function buildDiffTable(diff, operations, { showAll = false, onExpand } = {}) {
    if (!diff.hasChanges) {
      const opsDesc = (operations || []).map((o) => o.op).filter(Boolean).join(', ');
      return h('div', { class: 'diff-format-note' },
        h('p', null, 'Alteração de formatação ou estilo (sem mudança no texto).'),
        opsDesc && h('p', { class: 'muted small' }, `Operações: ${opsDesc}`));
    }

    const items = showAll ? diff.rows : diff.hunks;
    const rowsEl = items.map((row) => {
      if (row.type === 'gap') {
        return h('button', { class: 'diff-gap', type: 'button', onClick: () => onExpand?.() },
          `⋯ ${row.count} ${row.count === 1 ? 'linha sem alteração' : 'linhas sem alteração'} (mostrar tudo)`);
      }
      const leftEmpty = row.leftText == null;
      const rightEmpty = row.rightText == null;
      const leftCls = row.type === 'del' || row.type === 'change' ? 'diff-cell diff-del' : leftEmpty ? 'diff-cell diff-empty' : 'diff-cell';
      const rightCls = row.type === 'add' || row.type === 'change' ? 'diff-cell diff-add' : rightEmpty ? 'diff-cell diff-empty' : 'diff-cell';
      const leftContent = row.inline ? renderDiffSegments(row.inline.left, 'del') : (row.leftText ?? '');
      const rightContent = row.inline ? renderDiffSegments(row.inline.right, 'ins') : (row.rightText ?? '');
      return h('div', { class: `diff-row diff-row-${row.type}` },
        h('span', { class: 'diff-num' }, row.leftNum ?? ''),
        h('div', { class: leftCls }, leftContent),
        h('span', { class: 'diff-num' }, row.rightNum ?? ''),
        h('div', { class: rightCls }, rightContent));
    });

    return h('div', { class: 'diff-sbs' },
      h('div', { class: 'diff-sbs-head' },
        h('span', { class: 'diff-num' }),
        h('span', { class: 'diff-col-title' }, 'Atual'),
        h('span', { class: 'diff-num' }),
        h('span', { class: 'diff-col-title' }, 'Proposto')),
      h('div', { class: 'diff-sbs-body' }, rowsEl));
  }

  function askDiffApproval({ path: filePath, summary, diff, operations }) {
    return new Promise((resolve) => {
      current = null;
      let settled = false;
      let activeModal = null;
      let showAll = false;

      const statsBadge = h('span', { class: 'diff-stats' },
        diff.stats.added > 0 && h('span', { class: 'diff-stat-add' }, `+${diff.stats.added}`),
        diff.stats.removed > 0 && h('span', { class: 'diff-stat-del' }, `−${diff.stats.removed}`));

      const actionsRow = h('div', { class: 'row diff-card-actions' });
      const card = h('div', { class: 'msg perm diff-card' },
        h('div', { class: 'diff-card-head' },
          ico('edit', 12),
          h('strong', null, 'Alteração proposta'),
          statsBadge),
        summary && h('div', { class: 'diff-card-summary' }, summary),
        actionsRow);

      const finishCard = (label, extra = null) => {
        const status = h('span', { class: 'diff-card-status muted small' }, label);
        actionsRow.replaceWith(extra ? h('div', { class: 'row', style: { gap: '8px', alignItems: 'center' } }, status, extra) : status);
      };

      const decide = (decision) => {
        if (settled) return;
        settled = true;
        pendingDiffs.delete(cancelPending);
        if (activeModal) { const m = activeModal; activeModal = null; m.close(); }
        resolve({ decision, finishCard });
      };

      const cancelPending = () => decide({ action: 'reject' });
      pendingDiffs.add(cancelPending);

      const openModal = ({ focusSuggest = false } = {}) => {
        if (settled) return;
        if (activeModal) { activeModal.close(); activeModal = null; }

        const tableWrap = h('div', { class: 'diff-table-wrap' });
        const repaintTable = () => {
          clear(tableWrap).append(buildDiffTable(diff, operations, {
            showAll,
            onExpand: () => { showAll = true; repaintTable(); },
          }));
        };
        repaintTable();

        const suggestInput = h('textarea', {
          class: 'diff-suggest-input',
          rows: 2,
          placeholder: 'Descreva o que você quer ajustar nesta edição (ex.: manter o segundo parágrafo, mudar o tom…)',
        });
        const sendSuggestBtn = h('button', {
          class: 'btn primary small',
          type: 'button',
          disabled: true,
          onClick: () => {
            const text = suggestInput.value.trim();
            if (text) decide({ action: 'suggest', suggestion: text });
          },
        }, 'Enviar sugestão');
        suggestInput.addEventListener('input', () => {
          sendSuggestBtn.disabled = !suggestInput.value.trim();
        });
        suggestInput.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            const text = suggestInput.value.trim();
            if (text) decide({ action: 'suggest', suggestion: text });
          }
        });

        const suggestBox = h('div', { class: 'diff-suggest-box', hidden: !focusSuggest },
          suggestInput,
          h('div', { class: 'diff-suggest-foot' },
            h('span', { class: 'muted small' }, '⌘↩ para enviar à IA'),
            sendSuggestBtn));

        const toggleSuggestBtn = h('button', {
          class: 'btn',
          type: 'button',
          onClick: () => {
            suggestBox.hidden = !suggestBox.hidden;
            if (!suggestBox.hidden) suggestInput.focus();
          },
        }, 'Sugerir…');

        const m = modal({
          title: h('span', { class: 'diff-modal-title' },
            h('span', null, 'Revisar alteração'),
            filePath && h('span', { class: 'muted small', style: { fontWeight: 400 } }, baseName(filePath)),
            statsBadge.cloneNode(true)),
          width: 960,
          body: [
            summary && h('p', { class: 'diff-modal-summary' }, summary),
            tableWrap,
            suggestBox,
          ],
          footer: [
            h('button', { class: 'btn', type: 'button', onClick: () => decide({ action: 'reject' }) }, 'Recusar'),
            toggleSuggestBtn,
            h('button', { class: 'btn primary', type: 'button', onClick: () => decide({ action: 'approve' }) }, 'Autorizar'),
          ],
          onClose: () => { activeModal = null; },
        });
        activeModal = m;
        if (focusSuggest) setTimeout(() => suggestInput.focus(), 0);
      };

      actionsRow.append(
        h('button', { class: 'btn small', type: 'button', onClick: () => openModal() }, 'Ver diff'),
        h('button', { class: 'btn small', type: 'button', onClick: () => openModal({ focusSuggest: true }) }, 'Sugerir'),
        h('button', { class: 'btn small', type: 'button', onClick: () => decide({ action: 'reject' }) }, 'Recusar'),
        h('button', { class: 'btn small primary', type: 'button', onClick: () => decide({ action: 'approve' }) }, 'Autorizar'));

      list.append(card);
      scrollDown();
      openModal();
    });
  }

  // ----- Envio -----
  async function ensureSession() {
    if (started) return started;
    chatId = uid();
    chats.set(chatId, instance);
    const initial = folders.slice();
    const modeId = activeMode().id;
    const fresh = () => api.agent.newChat({ chatId, path, model: modelSel.value, folders: initial, scope, mode: modeId });
    const sessionToResume = savedSession || lastSessionId;
    // Conversa existente: tenta retomar; só recorre a replay + nova sessão se a sessão realmente não existir mais.
    const resume = sessionToResume
      ? api.agent.resume({ chatId, sessionId: sessionToResume, model: modelSel.value, scope, mode: modeId }).then((r) => {
        if (r && r.resumed === false) {
          replay = formatReplay(history);
          return fresh();
        }
        return r;
      })
      : null;
    if (sessionToResume) for (const f of initial) announced.add(f);
    started = (resume || fresh()).then((r) => {
      if (r.sessionId) {
        if (r.sessionId !== lastSessionId) onSession?.(r.sessionId);
        lastSessionId = r.sessionId;
      }
      savedSession = null;
      configOptions = r.configOptions?.length ? filterGoogleOptions(r.configOptions) : configOptions;
      try { localStorage.setItem('lumen.agentModels', JSON.stringify(configOptions.filter((o) => o.id === 'model'))); } catch {}
      for (const f of initial) announced.add(f);
      paintModels();
    });
    started.catch(() => { chats.delete(chatId); started = null; chatId = null; });
    return started;
  }

  async function buildPromptPayload(msg, usedQuotes, usedArea) {
    const info = vault ? null : (ctx.docApi?.info?.() || { arquivo: path, tipo: kind });
    const folderTexts = [];
    for (const f of folders) {
      if (announced.has(f)) continue;
      try { folderTexts.push(await api.agent.folder(f)); announced.add(f); } catch (err) { note(`Pasta "${f}": ${err.message}`, 'warn'); }
    }
    const prefix = buildPrefix({
      info,
      hasDocTools: Boolean(ctx.docApi),
      quotes: usedQuotes,
      folderTexts,
      files,
      replay,
      area: usedArea ? { ...usedArea, hasImage: Boolean(usedArea.image?.data) } : null,
    });
    replay = '';
    const images = usedArea?.image?.data ? [{ data: usedArea.image.data, mimeType: usedArea.image.mimeType || 'image/png' }] : [];
    return {
      text: `${prefix}\n\n${msg}`,
      images,
      restricted: Boolean(usedArea?.restricted),
    };
  }

  function renderDiagnosticNote(diag, retryPayload) {
    const actions = [];
    if (diag.actionUrl) {
      actions.push(h('button', { type: 'button', class: 'btn small primary', onClick: () => api.shell.external(diag.actionUrl) }, 'Abrir verificação'));
    }
    if (diag.code === 'auth' && api.agent.signIn) {
      const signBtn = h('button', {
        type: 'button',
        class: 'btn small primary',
        onClick: async () => {
          signBtn.disabled = true;
          signBtn.textContent = 'Entrando…';
          try {
            await api.agent.signIn();
            toast('Conta conectada.', { kind: 'success' });
            signBtn.replaceWith(h('span', { class: 'muted small' }, 'Conectado'));
          } catch (e) {
            signBtn.disabled = false;
            signBtn.textContent = 'Entrar na conta';
            toast(e.message, { kind: 'error' });
          }
        },
      }, 'Entrar na conta');
      actions.push(signBtn);
    }
    if (diag.recoverable !== false && retryPayload) {
      actions.push(h('button', {
        type: 'button',
        class: 'link-btn',
        onClick: () => {
          if (!running) send(retryPayload.msg, { quotesOverride: retryPayload.quotes, areaOverride: retryPayload.area, skipUserBubble: true });
        },
      }, 'Tentar de novo'));
    }
    const cls = diag.code === 'verification' || diag.code === 'rate_limit' || diag.code === 'capacity' ? 'warn' : 'error';
    const noteEl = note([
      ico('alert', 13),
      h('span', { class: 'note-msg' }, diag.message),
      actions.length ? h('div', { class: 'note-actions' }, actions) : '',
    ], cls);
    return noteEl;
  }

  async function trySteerOrQueue() {
    const msg = input.value.trim();
    if (!msg || !running) return;
    input.value = '';
    autosize();
    paintSteerBtn();
    onBeforeSendArea?.();
    const usedQuotes = quotes;
    const usedArea = area ? { ...area } : null;
    quotes = [];
    paintChips();
    const payload = await buildPromptPayload(msg, usedQuotes, usedArea);
    try {
      const r = chatId ? await api.agent.steer({ chatId, ...payload }) : { accepted: false };
      if (r?.accepted) {
        current = null;
        addUser(msg, usedQuotes, usedArea);
        onRecord?.({ role: 'user', text: msg, quotes: usedQuotes, t: Date.now() });
        return;
      }
    } catch {}
    queued = { msg, quotes: usedQuotes, area: usedArea };
    paintQueued();
  }

  async function send(text, opts = {}) {
    if (running && text === undefined && !opts.skipUserBubble) {
      await trySteerOrQueue();
      return;
    }
    const msg = String(text ?? input.value).trim();
    if (!msg || running) return;
    if (!(await consent())) return;
    if (list.querySelector('.chat-empty')) clear(list);
    if (text === undefined) { input.value = ''; autosize(); }
    onBeforeSendArea?.();
    const usedQuotes = opts.quotesOverride ?? quotes;
    const usedArea = opts.areaOverride !== undefined ? opts.areaOverride : (area ? { ...area } : null);
    if (!opts.quotesOverride) { quotes = []; paintChips(); }
    if (!opts.skipUserBubble) {
      addUser(msg, usedQuotes, usedArea);
      onRecord?.({ role: 'user', text: msg, quotes: usedQuotes, t: Date.now() });
    }
    current = null;
    turnBots.length = 0;
    wasCancelled = false;
    setRunning(true);
    let discardPartial = false;
    const retryPayload = { msg, quotes: usedQuotes, area: usedArea };
    try {
      await ensureSession();
      const payload = await buildPromptPayload(msg, usedQuotes, usedArea);
      const res = await api.agent.prompt({ chatId, ...payload });
      if (res?.stopReason === 'cancelled') {
        note('Interrompido.', 'muted');
      } else if (res?.stopReason === 'max_tokens') {
        note('A resposta foi cortada (limite do modelo).', 'warn');
      } else if (res?.stopReason === 'error' && res.diagnostic) {
        discardPartial = Boolean(res.diagnostic.discardPartial);
        renderDiagnosticNote(res.diagnostic, retryPayload);
      } else if (res?.mcpWarning) {
        note([ico('alert', 13), h('span', null, 'As ferramentas do Lumen não responderam a tempo nesta sessão. A próxima mensagem vai reconectar automaticamente.')], 'warn');
      }
    } catch (err) {
      discardPartial = true;
      renderDiagnosticNote({
        code: err.code || 'unknown',
        message: err.message,
        actionUrl: err.actionUrl || null,
        recoverable: true,
      }, retryPayload);
    } finally {
      paintCurrent.flush?.();
      if (discardPartial) {
        for (const b of turnBots) {
          if (!b.text.trim()) b.el.remove();
        }
        turnBots.length = 0;
      }
      current = null;
      setRunning(false);
      for (const b of turnBots) if (b.text.trim()) onRecord?.({ role: 'bot', text: b.text, t: Date.now() });
      turnBots.length = 0;
      if (!wasCancelled && queued) {
        const next = queued;
        queued = null;
        paintQueued();
        setTimeout(() => { send(next.msg, { quotesOverride: next.quotes, areaOverride: next.area }); }, 0);
      }
    }
  }

  const autosize = () => { input.style.height = 'auto'; input.style.height = `${Math.min(160, input.scrollHeight)}px`; };
  input.addEventListener('input', () => { autosize(); paintSteerBtn(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
  });
  steerBtn.addEventListener('click', () => { if (running) trySteerOrQueue(); });
  sendBtn.addEventListener('click', () => {
    if (running) {
      wasCancelled = true;
      queued = null;
      paintQueued();
      if (chatId) api.agent.cancel(chatId);
    } else {
      send();
    }
  });

  async function reset() {
    queued = null;
    paintQueued();
    if (chatId) { api.agent.close(chatId); chats.delete(chatId); }
    chatId = null;
    lastSessionId = null;
    savedSession = null;
    started = null;
    tools.clear();
    current = null;
    announced = new Set(); // a próxima sessão recebe as pastas de novo
    setRunning(false);
    emptyState();
  }

  // ----- Menu ⋯ -----
  async function copyContext() {
    onBeforeSendArea?.();
    const vaultRoot = state.data.settings.vaultPath || '';
    const info = ctx.docApi?.info?.() || { arquivo: path, tipo: kind };
    let content = '';
    try { content = ctx.docApi ? ctx.docApi.read() : ''; } catch {}
    const areaLine = area
      ? `${area.restricted ? '[RESTRIÇÃO DE ZONA ATIVA] ' : ''}Área selecionada (${area.scopeDetail || area.label}):\n"""\n${area.text || '(recorte visual)'}\n"""`
      : null;
    const text = [
      'Contexto do Lumen (app de estudo)',
      `Arquivo: ${vaultRoot ? `${vaultRoot}/` : ''}${path}`,
      `Tipo: ${info.tipo}`,
      areaLine,
      !area?.restricted && info.selecao ? `Texto selecionado:\n"""\n${info.selecao}\n"""` : null,
      content ? `Conteúdo atual${ctx.docApi?.kind === 'docx' ? ' (um bloco por linha, "[n] (tipo) texto")' : ''}:\n${content.slice(0, 120000)}` : null,
      ctx.docApi?.kind === 'docx' ? 'Para alterar o documento, responda com as mudanças por número de bloco (o Lumen edita o .docx; não gere o arquivo).' : null,
    ].filter(Boolean).join('\n\n');
    if (await copyText(text)) toast('Contexto copiado. Cole no seu agente.', { kind: 'success' });
    else toast('Não foi possível copiar.', { kind: 'error' });
  }

  menuBtn.addEventListener('click', (e) => {
    const r = menuBtn.getBoundingClientRect();
    const canGenerate = ['markdown', 'pdf', 'text', 'code', 'notebook', 'docx', 'pptx'].includes(kind);
    contextMenu({ preventDefault() {}, clientX: r.left, clientY: r.bottom + 4 }, [
      { label: 'Nova conversa', icon: 'plus', run: reset },
      '-',
      canGenerate && hasFeature('aiGenerateStudy') && { label: 'Gerar flashcards…', icon: 'sparkles', run: () => openGenerate({ path, kind: 'cards' }) },
      canGenerate && hasFeature('aiGenerateStudy') && { label: 'Gerar quiz…', icon: 'quiz', run: () => openGenerate({ path, kind: 'quiz' }) },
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

  paintChips();
  const self = {
    el,
    path,
    scope,
    attachFolder,
    attachFile,
    setDraft,
    get context() { return { files: files.slice(), folders: folders.slice() }; },
    get running() { return running; },
    onContextChange: null,
    addQuote: addQuoteItem,
    setArea(sel) {
      area = sel || null;
      ctx.docApi?.setZone?.(area);
      paintChips();
      paintCtx();
      if (area && !vault) toggle(false);
    },
    setAreaRestricted(on) {
      if (!area) return;
      area.restricted = Boolean(on);
      if (area.zone) area.zone.restricted = Boolean(on);
      ctx.docApi?.setZone?.(area);
      paintChips();
      paintCtx();
    },
    focus: () => { toggle(false); input.focus(); },
    // Chamado quando o arquivo terminou de carregar (ctx.docApi passa a existir).
    ready() { if (list.querySelector('.chat-empty')) emptyState(); ctx.docApi?.setZone?.(area); paintCtx(); },
    dispose() {
      for (const cancel of [...pendingDiffs]) cancel();
      document.removeEventListener('selectionchange', onSel);
      instances.delete(self);
      if (chatId) { api.agent.close(chatId); chats.delete(chatId); }
    },
  };
  instances.add(self);
  return self;
}
