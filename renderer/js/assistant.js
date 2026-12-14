// Assistente no inspetor: conversa com o agente do agy (ACP, ver main/agent.js) sobre o arquivo aberto.
// O agente lê e edita o documento pelas ferramentas doc_* (executadas aqui, via ctx.docApi) e usa o
// servidor MCP do Lumen para a pasta de estudo. As edições aparecem no editor na hora e podem ser desfeitas.
import { h, clear, ico, toast, uid, debounce, modal, contextMenu, baseName, dirName, fmtShortcut } from './dom.js';
import { state, updateSettings, recentFiles, getSubjectIds, subject, activeMode, hasFeature } from './state.js';
import { openFile, openView } from './router.js';
import { renderMarkdown } from './md.js';
import { openGenerate } from './generate.js';
import { openAgyAuthModal, isAuthRequiredError } from './views/agy-auth-modal.js';
import { isNearBottom, makeQuote, addQuote, buildPrefix, formatReplay, MAX_AREA_TEXT_CHARS } from './lib/chat-context.js';
import {
  MAX_CHAT_IMAGES,
  CHAT_IMAGE_ACCEPT,
  isAcceptedImageFile,
  isHeicImage,
  parseDataUrl,
  toAgentImagePayload,
  truncateHistoryAt,
  detectModelBrand,
  modelBrandSvg,
  findEffortConfig,
  classifyVizBlock,
  buildVizSrcdoc,
} from './lib/chat-rich.js';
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
  if (bot) { const inst = [...instances].find((i) => i.el.contains(bot)); return inst ? { inst, source: 'assistant response' } : null; }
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
    quoteBtn = h('button', { class: 'quote-fab', type: 'button', hidden: true }, ico('quote', 12), h('span', null, 'Quote'));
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

// Modelos padrão por configuração (antes da sessão existir, quando ainda não sabemos a lista do agente).
const DEFAULT_MODEL = { fast: 'gemini-2.5-flash', quality: 'claude-sonnet-4-6' };
const currentProvider = () => (state.ai?.provider === 'opencode' ? 'opencode' : state.ai?.provider === 'claude' ? 'claude' : 'agy');
const modelsStorageKey = (provider = currentProvider()) => `lumen.agentModels.${provider}`;
const knownModels = (provider = currentProvider()) => {
  try {
    return JSON.parse(localStorage.getItem(modelsStorageKey(provider)))
      || (provider === 'agy' ? JSON.parse(localStorage.getItem('lumen.agentModels')) : null)
      || null;
  } catch { return null; }
};

const TOOL_LABEL = {
  doc_info: 'Checking file and selection', doc_read: 'Reading document', doc_edit: 'Editing document', doc_export_pdf: 'Exporting PDF',
  lumen_overview: 'Checking study folder', lumen_list_files: 'Listing files', lumen_list_dir: 'Listing folder',
  lumen_mkdir: 'Creating folder', lumen_move_file: 'Organizing file', lumen_read_file: 'Reading material',
  lumen_search: 'Searching notes', lumen_list_study_sets: 'Checking study sets',
  lumen_create_flashcards: 'Creating flashcards', lumen_create_quiz: 'Creating quiz', lumen_write_note: 'Saving Markdown note', lumen_create_pdf: 'Generating PDF',
  web_open: 'Opening page in portal tab', web_snapshot: 'Reading page content', web_act: 'Interacting with page',
  web_run_script: 'Extracting module content', web_close: 'Closing portal tab', web_save_site_hint: 'Saving navigation hint',
  web_browse: 'Browsing web portal', web_download: 'Downloading material to folder', web_login: 'Opening portal login window',
};
const WEB_LIVE_TOOLS = new Set(['web_open', 'web_snapshot', 'web_act', 'web_run_script', 'web_download', 'web_browse', 'web_login']);
function shortDomain(rawUrl) {
  try { return new URL(String(rawUrl || '')).hostname.replace(/^www\./, ''); } catch { return ''; }
}
function toolLabel(call) {
  const name = String(call.name || '').replace(/^mcp_+lumen_doc_+|^mcp_+lumen_+/, '');
  return TOOL_LABEL[name] || call.title || name || 'Tool';
}

// ---------- Roteamento global (main → chat certo) ----------
let wired = false;
function wire() {
  if (wired || !api.agent) return;
  wired = true;
  api.agent.onUpdate(({ chatId, update }) => chats.get(chatId)?.onUpdate(update));
  api.agent.onRequest('agent:tool', ({ chatId, name, args }) => {
    const chat = chats.get(chatId);
    if (!chat) throw new Error('This conversation is no longer open in Lumen.');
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
      title: 'Use the Assistant?',
      width: 440,
      body: [
        h('p', null, currentProvider() === 'opencode'
          ? 'The Assistant uses the OpenCode CLI (opencode) with the models configured on your machine. What you type and the open file content are sent to the chosen model provider.'
          : 'The Assistant uses the Antigravity CLI (agy) with your account. What you type and the open file content are sent to the chosen model provider (Google or Anthropic).'),
        h('label', { class: 'row', style: { gap: '8px', marginTop: '10px' } }, remember, h('span', null, 'Don’t ask again')),
      ],
      footer: [
        h('button', { class: 'btn', onClick: () => { finish(false); m.close(); } }, 'Cancel'),
        h('button', { class: 'btn primary', onClick: () => { if (remember.checked) updateSettings({ aiConsent: true }); finish(true); m.close(); } }, 'Continue'),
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
export function createAssistant({ path = null, kind = null, ctx = {}, collapsed = false, onToggle, scope = 'file', history = null, sessionId: savedSession = null, context = null, onRecord, onTruncate = null, onSession, emptyView = null, onAreaClear = null, onAreaRestrict = null, onAreaClick = null, onBeforeSendArea = null }) {
  wire();
  wireQuote();
  const vault = scope === 'vault';
  let chatId = null;
  let started = null; // promessa da sessão
  let running = false;
  let current = null; // mensagem do assistente sendo escrita
  let configOptions = knownModels() || [];
  let savedEffort = (() => { try { return localStorage.getItem('lumen.agentEffort') || ''; } catch { return ''; } })();
  const tools = new Map(); // toolCallId → { item, group }
  let activeToolGroup = null;
  let stick = true; // acompanha o fim da lista enquanto o usuário não rolar para cima
  let quotes = []; // citações anexadas à próxima mensagem
  let pendingImages = []; // imagens coladas/anexadas à próxima mensagem (até 4)
  let editing = null; // { wrapEl, msgIndex } quando editando uma mensagem do usuário
  let localMessages = Array.isArray(history) ? history.slice() : [];
  let area = null; // área selecionada com o cursor sobre a vista
  let folders = []; // pastas do vault anexadas à conversa
  let announced = new Set(); // pastas cuja lista de arquivos o agente já recebeu
  let files = []; // arquivos do vault anexados como contexto (Início)
  if (context) { folders = (context.folders || []).slice(0, 5); files = (context.files || []).slice(0, 12); }
  let replay = ''; // histórico a mandar uma vez, se a sessão antiga não puder ser retomada
  const turnBots = []; // respostas do assistente na mensagem em andamento (para o histórico)
  const pendingDiffs = new Set(); // revisões de diff abertas (para cancelar no dispose)

  const list = h('div', { class: 'chat-list', role: 'log', 'aria-live': 'polite' });
  const input = h('textarea', { class: 'chat-input', rows: 1, placeholder: vault ? activeMode().askPlaceholder : 'Ask or request a change…', 'aria-label': 'Message for Assistant' });
  const sendBtn = h('button', { class: 'chat-send', title: 'Send (↩)', 'aria-label': 'Send' }, ico('arrow-up', 15));
  const ctxChip = h('span', { class: 'chat-ctx muted' });
  const modelLogo = h('span', { class: 'chat-model-logo', 'aria-hidden': 'true' });
  const modelSel = h('select', { class: 'chat-model', 'aria-label': 'Model', title: 'Model' });
  const modelWrap = h('span', { class: 'chat-model-wrap' }, modelLogo, modelSel);
  const effortSel = h('select', { class: 'chat-effort', 'aria-label': 'Effort level', title: 'Reasoning effort', hidden: true });
  const thinking = h('div', { class: 'chat-status muted', hidden: true }, h('span', { class: 'chat-dots' }, h('i'), h('i'), h('i')), h('span', null, 'Thinking…'));
  const menuBtn = h('button', { class: 'icon-btn tiny', title: 'More actions', 'aria-label': 'More Assistant actions' }, ico('more', 15));
  const chevron = h('button', { class: 'icon-btn tiny insp-chevron', title: 'Collapse', 'aria-label': 'Collapse Assistant', 'aria-expanded': String(!collapsed) }, ico('chevron-down', 13));

  const jumpBtn = h('button', { class: 'chat-jump', type: 'button', hidden: true, title: 'Jump to bottom', 'aria-label': 'Jump to bottom of conversation' }, ico('chevron-down', 13), h('span', null, 'New content'));
  const attachBtn = h('button', { class: 'icon-btn tiny', title: vault ? 'Add context or image' : 'Attach folder or image', 'aria-label': vault ? 'Add context or image' : 'Attach folder or image' }, ico('plus', 14));
  const chips = h('div', { class: 'chat-chips', hidden: true });
  const imgStrip = h('div', { class: 'chat-img-strip', hidden: true });
  const imgFileInput = h('input', { type: 'file', accept: CHAT_IMAGE_ACCEPT, multiple: true, hidden: true });
  const cancelEditBtn = h('button', { type: 'button', class: 'link-btn small', onClick: () => cancelEdit() }, 'Cancel');
  const editBanner = h('div', { class: 'chat-edit-banner', hidden: true },
    ico('edit', 12),
    h('span', null, 'Editing message — sending will replace following responses'),
    cancelEditBtn);
  const compose = h('div', { class: 'chat-compose' },
    editBanner,
    chips,
    imgStrip,
    input,
    imgFileInput,
    h('div', { class: 'chat-compose-foot' }, attachBtn, ctxChip, h('span', { class: 'spacer' }), modelWrap, effortSel, sendBtn));
  const webLiveText = h('span', { class: 'chat-web-live-text' });
  const webLiveBtn = h('button', {
    type: 'button',
    class: 'btn tiny',
    onClick: () => api.web?.setDockVisible?.(!webDockState.visible),
  }, 'View live');
  const webLiveBar = h('div', { class: 'chat-web-live', hidden: true },
    ico('external', 13),
    webLiveText,
    webLiveBtn);
  let webDockState = { visible: false, mode: 'agent', url: '', action: '', hasTab: false };
  let webToolActive = false;

  function paintWebLive() {
    const isTakeover = webDockState.mode === 'takeover';
    const show = isTakeover || (running && (webToolActive || webDockState.hasTab));
    webLiveBar.hidden = !show;
    webLiveBar.classList.toggle('takeover', isTakeover);
    if (!show) return;
    const domain = shortDomain(webDockState.url) || 'Web portal';
    if (isTakeover) {
      webLiveText.textContent = `Login required on ${domain} — complete it in the side panel.`;
    } else {
      const act = webDockState.action || 'Browsing…';
      webLiveText.textContent = `${domain} · ${act}`;
    }
    webLiveBtn.textContent = webDockState.visible ? 'Hide' : 'View live';
  }

  const unsubWebDock = api.web?.onDockState?.((st) => {
    webDockState = { ...webDockState, ...(st || {}) };
    paintWebLive();
  }) || null;

  const body = h('div', { class: 'chat-body' },
    h('div', { class: 'chat-list-wrap' }, list, jumpBtn), thinking, webLiveBar, compose);
  const el = vault
    ? h('section', { class: 'assistant home-chat' }, body)
    : h('section', { class: `insp-section assistant ${collapsed ? 'collapsed' : ''}` },
      h('div', { class: 'insp-head' },
        h('button', { class: 'insp-title-btn', onClick: () => toggle() }, h('span', { class: 'insp-title' }, 'Assistant')),
        h('span', { class: 'spacer' }), menuBtn, chevron),
      body);
  chevron.addEventListener('click', () => toggle());
  function toggle(force) {
    const c = force ?? !el.classList.contains('collapsed');
    el.classList.toggle('collapsed', c);
    chevron.setAttribute('aria-expanded', String(!c));
    onToggle?.(c);
  }

  // ----- Modelo + Logo + Esforço dinâmico -----
  function paintModelLogo() {
    const selectedOpt = modelSel.options[modelSel.selectedIndex];
    const brand = detectModelBrand(modelSel.value, selectedOpt?.textContent || '', currentProvider());
    modelLogo.innerHTML = modelBrandSvg(brand);
  }
  function activeEffortConfig() {
    const found = findEffortConfig(configOptions);
    if (found) return found;
    if (currentProvider() === 'claude') {
      return {
        id: 'effort',
        currentValue: savedEffort || 'medium',
        options: [
          { value: 'low', label: 'Low' },
          { value: 'medium', label: 'Medium' },
          { value: 'high', label: 'High' },
        ],
      };
    }
    return null;
  }
  function paintEffort() {
    const cfg = activeEffortConfig();
    if (!cfg) {
      effortSel.hidden = true;
      return;
    }
    const wanted = cfg.options.some((o) => o.value === savedEffort) ? savedEffort : cfg.currentValue;
    clear(effortSel).append(...cfg.options.map((o) => h('option', { value: o.value, selected: o.value === wanted }, o.label)));
    effortSel.dataset.configId = cfg.id;
    effortSel.hidden = false;
  }
  function paintModels() {
    const provider = currentProvider();
    const model = configOptions.find((o) => o.id === 'model');
    if (provider === 'opencode') {
      const wanted = model?.currentValue || state.data.settings.opencodeModel || '';
      const options = model?.options?.length
        ? model.options
        : [{ value: wanted, name: wanted || 'OpenCode default' }];
      clear(modelSel).append(...options.map((o) => h('option', { value: o.value, selected: o.value === wanted }, o.name.replace(/\s*\(.*\)$/, ''))));
      paintModelLogo();
      paintEffort();
      return;
    }
    if (provider === 'claude') {
      const wanted = model?.currentValue || 'sonnet';
      const options = model?.options?.length
        ? model.options
        : [{ value: 'sonnet', name: 'Claude Sonnet' }, { value: 'haiku', name: 'Claude Haiku' }, { value: 'opus', name: 'Claude Opus' }];
      clear(modelSel).append(...options.map((o) => h('option', { value: o.value, selected: o.value === wanted }, o.name)));
      paintModelLogo();
      paintEffort();
      return;
    }
    const rawOptions = (model?.options || [{ value: DEFAULT_MODEL.fast, name: 'Gemini 2.5 Flash' }, { value: DEFAULT_MODEL.quality, name: 'Claude Sonnet 4.6' }])
      .filter((o) => !/gemini-3\.8-flash/i.test(String(o?.value || '')));
    const options = rawOptions.length ? rawOptions : [{ value: DEFAULT_MODEL.fast, name: 'Gemini 2.5 Flash' }, { value: DEFAULT_MODEL.quality, name: 'Claude Sonnet 4.6' }];
    const rawWanted = model?.currentValue && !/gemini-3\.8-flash/i.test(model.currentValue)
      ? model.currentValue
      : (DEFAULT_MODEL[state.data.settings.aiModel] || DEFAULT_MODEL.fast);
    const wanted = options.some((o) => o.value === rawWanted) ? rawWanted : options[0].value;
    clear(modelSel).append(...options.map((o) => h('option', { value: o.value, selected: o.value === wanted }, o.name.replace(/\s*\(.*\)$/, ''))));
    paintModelLogo();
    paintEffort();
  }
  paintModels();
  modelSel.addEventListener('change', async () => {
    paintModelLogo();
    if (!chatId || !started) return;
    try {
      configOptions = await api.agent.setConfig({ chatId, configId: 'model', value: modelSel.value });
      paintEffort();
    } catch (err) { toast(err.message, { kind: 'error' }); }
  });
  effortSel.addEventListener('change', async () => {
    savedEffort = effortSel.value;
    try { localStorage.setItem('lumen.agentEffort', savedEffort); } catch {}
    const cfgId = effortSel.dataset.configId || 'effort';
    if (!chatId || !started) return;
    try {
      configOptions = await api.agent.setConfig({ chatId, configId: cfgId, value: effortSel.value });
      paintEffort();
    } catch (err) { toast(err.message, { kind: 'error' }); }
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
        h('span', null, area.restricted ? `Restricted: ${area.label}` : `Focus: ${area.label}`),
      );
      ctxChip.classList.toggle('restricted', Boolean(area.restricted));
      ctxChip.title = area.restricted
        ? `Actions restricted to this area (${area.scopeDetail || area.label})`
        : `Selected area as context (${area.scopeDetail || area.label})`;
      return;
    }
    const sel = ctx.docApi?.info?.().selecao;
    clear(ctxChip).append(ico(sel ? 'edit' : 'file', 11), h('span', null, sel ? `Selection (${sel.length} chars)` : baseName(path)));
    ctxChip.title = sel ? `Assistant receives the selected text:\n${sel.slice(0, 300)}` : 'Assistant sees the open file';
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
  // ----- Imagens anexadas (colar ⌘V, arrastar ou +) -----
  function openImageLightbox(src, title = 'Attached image') {
    const m = modal({
      title,
      width: 780,
      body: [
        h('div', { class: 'chat-img-lightbox' },
          h('img', { src, alt: title })),
      ],
      footer: [h('button', { type: 'button', class: 'btn', onClick: () => m.close() }, 'Close')],
    });
  }

  function paintImgStrip() {
    imgStrip.hidden = pendingImages.length === 0;
    clear(imgStrip).append(...pendingImages.map((img) => h('div', { class: 'chat-img-thumb-wrap' },
      h('img', {
        class: 'chat-img-thumb',
        src: img.dataUrl,
        alt: img.name || 'Attached image',
        title: img.name || 'Click to enlarge',
        onClick: () => openImageLightbox(img.dataUrl, img.name || 'Attached image'),
      }),
      h('button', {
        type: 'button',
        class: 'chat-img-remove',
        'aria-label': 'Remove image',
        title: 'Remove image',
        onClick: () => { pendingImages = pendingImages.filter((x) => x.id !== img.id); paintImgStrip(); },
      }, ico('x', 10)))));
  }

  function resizeImageDataUrl(rawUrl, parsed, name) {
    return new Promise((resolve) => {
      // Redimensiona imagens grandes (exceto GIF) para manter histórico e envio leves.
      if (parsed.mimeType !== 'image/gif' && typeof Image === 'function') {
        const im = new Image();
        im.onload = () => {
          const maxDim = 1600;
          if (im.naturalWidth > maxDim || im.naturalHeight > maxDim) {
            const scale = maxDim / Math.max(im.naturalWidth, im.naturalHeight);
            const canvas = document.createElement('canvas');
            canvas.width = Math.round(im.naturalWidth * scale);
            canvas.height = Math.round(im.naturalHeight * scale);
            canvas.getContext('2d')?.drawImage(im, 0, 0, canvas.width, canvas.height);
            const outMime = parsed.mimeType === 'image/png' ? 'image/png' : 'image/jpeg';
            const outUrl = canvas.toDataURL(outMime, 0.88);
            const outParsed = parseDataUrl(outUrl) || parsed;
            resolve({ id: uid(), name, mimeType: outParsed.mimeType, data: outParsed.data, dataUrl: outUrl });
            return;
          }
          resolve({ id: uid(), name, mimeType: parsed.mimeType, data: parsed.data, dataUrl: rawUrl });
        };
        im.onerror = () => resolve({ id: uid(), name, mimeType: parsed.mimeType, data: parsed.data, dataUrl: rawUrl });
        im.src = rawUrl;
        return;
      }
      resolve({ id: uid(), name, mimeType: parsed.mimeType, data: parsed.data, dataUrl: rawUrl });
    });
  }

  function readFileAsDataUrl(file) {
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => resolve('');
      reader.readAsDataURL(file);
    });
  }

  async function readImageFile(file) {
    const rawUrl = await readFileAsDataUrl(file);
    if (!rawUrl) return null;
    const name = file.name || 'image.png';
    if (isHeicImage(file)) {
      const comma = rawUrl.indexOf(',');
      const base64 = comma >= 0 ? rawUrl.slice(comma + 1).trim() : '';
      if (!base64 || !api.chats?.convertHeic) {
        return { error: `Could not convert ${name}.` };
      }
      try {
        const converted = await api.chats.convertHeic({ data: base64, name });
        if (!converted?.data) return { error: `Could not convert ${name}.` };
        const mimeType = converted.mimeType || 'image/jpeg';
        const dataUrl = `data:${mimeType};base64,${converted.data}`;
        return resizeImageDataUrl(dataUrl, { mimeType, data: converted.data }, name);
      } catch (err) {
        return { error: err?.message || `Could not convert ${name}.` };
      }
    }
    const parsed = parseDataUrl(rawUrl);
    if (!parsed) return null;
    return resizeImageDataUrl(rawUrl, parsed, name);
  }

  async function addImageFiles(fileList) {
    const imgs = [...(fileList || [])].filter((f) => isAcceptedImageFile(f));
    if (!imgs.length) return;
    const room = MAX_CHAT_IMAGES - pendingImages.length;
    if (room <= 0) {
      toast(`Limit of ${MAX_CHAT_IMAGES} images per message.`, { kind: 'info' });
      return;
    }
    if (imgs.length > room) {
      toast(`Limit of ${MAX_CHAT_IMAGES} images per message.`, { kind: 'info' });
    }
    const chosen = imgs.slice(0, room);
    for (const file of chosen) {
      const item = await readImageFile(file);
      if (item?.error) {
        toast(item.error, { kind: 'error' });
      } else if (item) {
        pendingImages.push(item);
      }
    }
    paintImgStrip();
  }

  imgFileInput.addEventListener('change', () => {
    if (imgFileInput.files?.length) addImageFiles(imgFileInput.files);
    imgFileInput.value = '';
  });

  // ----- Edição de mensagem do usuário -----
  function cancelEdit({ clearInput = true } = {}) {
    if (!editing) return;
    editing.wrapEl?.classList.remove('editing');
    editing = null;
    editBanner.hidden = true;
    if (clearInput) {
      input.value = '';
      autosize();
      pendingImages = [];
      paintImgStrip();
    }
  }

  function startEdit({ wrapEl, msgIndex, text, usedQuotes = [], usedImages = [] }) {
    if (running) {
      toast('Stop the current response before editing.', { kind: 'info' });
      return;
    }
    cancelEdit({ clearInput: false });
    editing = { wrapEl, msgIndex };
    wrapEl.classList.add('editing');
    editBanner.hidden = false;
    quotes = usedQuotes.slice();
    pendingImages = usedImages
      .map((im) => {
        const parsed = toAgentImagePayload(im);
        if (!parsed) return null;
        return { id: uid(), name: im.name || 'image.png', mimeType: parsed.mimeType, data: parsed.data, dataUrl: im.dataUrl || `data:${parsed.mimeType};base64,${parsed.data}` };
      })
      .filter(Boolean)
      .slice(0, MAX_CHAT_IMAGES);
    paintChips();
    paintImgStrip();
    setDraft(text);
  }

  function addUser(text, usedQuotes = [], usedArea = null, usedImages = [], msgIndex = null) {
    const idx = msgIndex ?? localMessages.length;
    const copyBtn = h('button', {
      type: 'button',
      class: 'icon-btn tiny',
      title: 'Copy',
      'aria-label': 'Copy message',
      onClick: async () => {
        if (await copyText(text)) toast('Message copied');
        else toast('Could not copy.', { kind: 'error' });
      },
    }, ico('copy', 12));
    const editBtn = h('button', {
      type: 'button',
      class: 'icon-btn tiny',
      title: 'Edit and resend',
      'aria-label': 'Edit and resend message',
      onClick: () => startEdit({ wrapEl: wrap, msgIndex: idx, text, usedQuotes, usedImages }),
    }, ico('edit', 12));
    const imgsEl = usedImages?.length
      ? h('div', { class: 'msg-images' }, usedImages.map((im) => {
        const src = im.dataUrl || (im.data ? `data:${im.mimeType || 'image/png'};base64,${im.data}` : '');
        return src ? h('img', {
          class: 'msg-image',
          src,
          alt: im.name || 'Attached image',
          onClick: () => openImageLightbox(src, im.name || 'Attached image'),
        }) : null;
      }))
      : null;
    const bubble = h('div', { class: 'msg user' },
      usedArea && h('div', { class: `msg-area ${usedArea.restricted ? 'restricted' : ''}`, title: usedArea.scopeDetail || usedArea.label },
        usedArea.image?.dataUrl && h('img', { class: 'msg-area-thumb', src: usedArea.image.dataUrl, alt: '' }),
        ico(usedArea.restricted ? 'lock' : 'area-select', 11),
        h('span', null, usedArea.label)),
      imgsEl,
      usedQuotes.map((q) => h('blockquote', { class: 'msg-quote', title: q.source }, q.text.length > 160 ? `${q.text.slice(0, 160)}…` : q.text)),
      text);
    const wrap = h('div', { class: 'msg-user-wrap', dataset: { msgIndex: String(idx) } },
      bubble,
      h('div', { class: 'msg-actions' }, copyBtn, editBtn));
    list.append(wrap);
    toEnd();
    return wrap;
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
      title: 'Jump to selected area in document',
      onClick: () => onAreaClick?.(),
    }, ico('area-select', 11), h('span', null, area.label)),
    h('button', {
      type: 'button',
      class: 'ctx-area-lock',
      'aria-pressed': String(Boolean(area.restricted)),
      'aria-label': 'Restrict AI to this area',
      title: area.restricted ? 'Restricted to this area (click to unlock)' : 'Restrict AI to this area',
      onClick: (e) => { e.stopPropagation(); onAreaRestrict?.(!area.restricted); },
    }, ico(area.restricted ? 'lock' : 'unlock', 11)),
    h('button', {
      type: 'button',
      class: 'ctx-area-remove',
      'aria-label': 'Remove selected area',
      title: 'Clear selection',
      onClick: (e) => { e.stopPropagation(); onAreaClear?.(); },
    }, ico('x', 10))) : null;

    clear(chips).append(
      areaChip || '',
      ...files.map((f) => h('span', { class: 'ctx-chip file', title: `Attached file: ${f}` }, ico(kindOf(f).icon, 11), h('span', null, baseName(f)),
        h('button', { type: 'button', 'aria-label': `Remove ${baseName(f)}`, onClick: () => removeFile(f) }, ico('x', 10)))),
      ...folders.map((f) => h('span', { class: 'ctx-chip folder', title: `Attached folder: ${f}` }, ico('folder', 11), h('span', null, baseName(f) || f),
        h('button', { type: 'button', 'aria-label': `Remove folder ${f}`, onClick: () => { folders = folders.filter((x) => x !== f); announced.delete(f); paintChips(); } }, ico('x', 10)))),
      ...quotes.map((q, i) => h('span', { class: 'ctx-chip quote', title: `${q.source}

${q.text.slice(0, 400)}` }, ico('quote', 11), h('span', null, q.text.replace(/\s+/g, ' ').slice(0, 60)),
        h('button', { type: 'button', 'aria-label': 'Remove quote', onClick: () => { quotes = quotes.filter((_, j) => j !== i); paintChips(); } }, ico('x', 10)))));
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
      { label: 'Attach image…', icon: 'file-image', run: () => imgFileInput.click() },
      (here || recent.length || top.length) && '-',
      here && { label: `Folder of this file (${baseName(here)})`, icon: 'folder', run: () => attachFolder(here) },
      ...recent.map((f) => ({ label: baseName(f), icon: kindOf(f).icon, run: () => attachFile(f) })),
      recent.length && top.length && '-',
      ...top.map((d) => ({ label: `${activeMode().itemLabel}: ${subject(d.path).name || baseName(d.path)}`, icon: 'folder', run: () => attachFolder(d.path) })),
    ]);
    e.stopPropagation();
  });
  // Arrastar pasta/arquivo da árvore ou imagens para o chat.
  compose.addEventListener('dragover', (e) => {
    const t = e.dataTransfer.types;
    if (t.includes('text/lumen-folder') || (vault && t.includes('text/lumen-path')) || t.includes('Files')) { e.preventDefault(); e.stopPropagation(); compose.classList.add('drop'); }
  });
  compose.addEventListener('dragleave', () => compose.classList.remove('drop'));
  compose.addEventListener('drop', (e) => {
    compose.classList.remove('drop');
    const f = e.dataTransfer.getData('text/lumen-folder');
    if (f) { e.preventDefault(); attachFolder(f); return; }
    const p = vault && e.dataTransfer.getData('text/lumen-path');
    if (p) { e.preventDefault(); attachFile(p); return; }
    if (e.dataTransfer.files?.length) {
      const imgFiles = [...e.dataTransfer.files].filter((file) => isAcceptedImageFile(file));
      if (imgFiles.length) { e.preventDefault(); addImageFiles(imgFiles); }
    }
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
      ? ['Check spelling and grammar', 'Summarize this document in 5 bullet points', 'Make headings use the same style', 'Export to PDF']
      : ctx.docApi?.kind === 'pptx'
        ? ['Summarize slides into bullet points', 'Check slide spelling', 'Add a conclusion slide', 'Export to PDF']
        : ctx.docApi?.kind === 'markdown'
          ? ['Organize this note with headings', 'Explain the selected part', hasFeature('aiGenerateStudy') && 'Create flashcards from this note'].filter(Boolean)
          : kind === 'image'
            ? ['Describe this image in detail', 'Explain the selected area', hasFeature('aiGenerateStudy') && 'Create flashcards about the visual content'].filter(Boolean)
            : kind === 'video' || kind === 'audio'
              ? ['Explain the selected area', 'Summarize the main concepts', hasFeature('aiGenerateStudy') && 'Create review questions on this topic'].filter(Boolean)
              : ['Explain this material', 'What are the main concepts?', hasFeature('aiGenerateStudy') && 'Create flashcards about this'].filter(Boolean);
    clear(list).append(h('div', { class: 'chat-empty' },
      h('p', { class: 'muted' }, ctx.docApi?.kind ? 'Ask to explain, review, or edit the document. The Assistant edits directly in the editor and you can undo.' : 'Ask about this material.'),
      h('div', { class: 'chat-suggestions' }, suggestions.map((s) => h('button', { class: 'chip', onClick: () => send(s) }, s)))));
  }
  function setDraft(text) { input.value = text; autosize(); input.focus(); input.setSelectionRange(text.length, text.length); }

  // ----- Renderização rica em sandbox (SVG e HTML+JS) -----
  function openVizModal(label, vizKind, rawCode) {
    const dlg = h('dialog', { class: 'viz-modal', 'aria-label': label });
    const close = () => { try { dlg.close(); } catch {} dlg.remove(); };
    const frame = h('iframe', {
      class: 'chat-viz-frame viz-modal-frame',
      sandbox: 'allow-scripts',
      referrerpolicy: 'no-referrer',
      title: label,
    });
    frame.srcdoc = buildVizSrcdoc(vizKind, rawCode);
    dlg.append(
      h('div', { class: 'viz-modal-head' },
        h('span', { class: 'viz-modal-title' }, label),
        h('button', { type: 'button', class: 'icon-btn tiny', 'aria-label': 'Close', title: 'Close', onClick: close }, ico('x', 14))),
      h('div', { class: 'viz-modal-body' }, frame));
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
    dlg.addEventListener('click', (e) => { if (e.target === dlg) close(); });
    document.body.append(dlg);
    dlg.showModal();
  }

  function enhanceRichBlocks(botEl) {
    if (!botEl) return;
    for (const pre of [...botEl.querySelectorAll('pre')]) {
      if (pre.closest('.chat-viz')) continue;
      const codeEl = pre.querySelector('code');
      if (!codeEl) continue;
      const langFromAttr = codeEl.getAttribute('data-lang') || '';
      const langFromCls = (codeEl.className.match(/\blanguage-([a-z0-9_+-]+)/i) || [])[1] || '';
      const lang = langFromAttr || langFromCls;
      const rawCode = codeEl.textContent || '';
      const vizKind = classifyVizBlock(lang, rawCode);
      if (!vizKind) continue;

      const label = vizKind === 'svg' ? 'SVG Diagram' : 'Interactive visualization';
      const frame = h('iframe', {
        class: 'chat-viz-frame',
        sandbox: 'allow-scripts',
        referrerpolicy: 'no-referrer',
        title: label,
      });
      frame.srcdoc = buildVizSrcdoc(vizKind, rawCode);

      let mode = 'preview';
      const btnPreview = h('button', { type: 'button', class: 'active', onClick: () => setMode('preview') }, 'Preview');
      const btnCode = h('button', { type: 'button', onClick: () => setMode('code') }, 'Code');
      const expandBtn = h('button', {
        type: 'button',
        class: 'icon-btn tiny',
        title: 'Expand',
        'aria-label': 'Expand visualization',
        onClick: () => openVizModal(label, vizKind, rawCode),
      }, ico('external', 12));

      const body = h('div', { class: 'chat-viz-body' }, frame);
      const wrap = h('div', { class: 'chat-viz' },
        h('div', { class: 'chat-viz-head' },
          h('span', { class: 'chat-viz-label' }, label),
          h('span', { class: 'spacer' }),
          h('div', { class: 'segmented small' }, btnPreview, btnCode),
          expandBtn),
        body);

      function setMode(next) {
        mode = next;
        btnPreview.classList.toggle('active', mode === 'preview');
        btnCode.classList.toggle('active', mode === 'code');
        frame.hidden = mode !== 'preview';
        pre.hidden = mode !== 'code';
      }

      pre.replaceWith(wrap);
      pre.hidden = true;
      body.append(pre);
    }
  }

  // Histórico salvo (conversa anterior do Início).
  function addBot(text) {
    const m = h('div', { class: 'msg bot md' });
    m.innerHTML = renderMarkdown(text, { path });
    enhanceRichBlocks(m);
    list.append(m);
  }
  if (history?.length) {
    history.forEach((m, i) => {
      if (m.role === 'user') addUser(m.text || '', m.quotes || [], null, m.images || [], i);
      else if (m.role === 'bot') addBot(m.text);
    });
    requestAnimationFrame(toEnd);
  } else emptyState();

  function setRunning(on) {
    running = on;
    if (!on) webToolActive = false;
    thinking.hidden = !on;
    clear(sendBtn).append(ico(on ? 'stop' : 'arrow-up', 15));
    sendBtn.title = on ? 'Stop response' : 'Send (↩)';
    sendBtn.setAttribute('aria-label', on ? 'Stop response' : 'Send');
    sendBtn.classList.toggle('stop', on);
    paintWebLive();
  }

  function createToolGroup() {
    const items = [];
    let expanded = false;
    const icoEl = h('span', { class: 'tool-ico' });
    const summaryEl = h('span', { class: 'tool-group-summary' });
    const chevEl = h('span', { class: 'tool-group-chev' }, ico('chevron-right', 12));
    const toggle = h('button', {
      type: 'button',
      class: 'tool-group-toggle',
      'aria-expanded': 'false',
    }, icoEl, summaryEl, chevEl);
    const body = h('div', { class: 'tool-group-list', hidden: true });
    const el = h('div', { class: 'msg tool-group' }, toggle, body);
    toggle.addEventListener('click', () => {
      expanded = !expanded;
      toggle.setAttribute('aria-expanded', String(expanded));
      el.classList.toggle('expanded', expanded);
      body.hidden = !expanded;
    });
    return { el, body, icoEl, summaryEl, items };
  }

  function updateToolGroup(group) {
    const total = group.items.length;
    const active = group.items.filter((i) => i.status !== 'completed' && i.status !== 'failed');
    const failed = group.items.filter((i) => i.status === 'failed').length;
    let stateName = 'completed';
    let iconName = 'check';
    let summary = '';
    if (active.length) {
      stateName = 'in_progress';
      iconName = 'refresh';
      const cur = active[active.length - 1];
      summary = total > 1 ? `${cur.label}… (${total} steps)` : `${cur.label}…`;
    } else if (failed > 0) {
      stateName = 'failed';
      iconName = 'alert';
      summary = total === 1
        ? `${group.items[0].label} (failed)`
        : `${total} steps (${failed} ${failed === 1 ? 'error' : 'errors'})`;
    } else {
      summary = total === 1 ? group.items[0].label : `${total} steps completed`;
    }
    group.el.dataset.status = stateName;
    clear(group.icoEl).append(ico(iconName, 12));
    group.summaryEl.textContent = summary;
  }

  function toolDetail(u, label) {
    const raw = u?.rawInput || u?.args || {};
    const arg = raw.path || raw.url || raw.query || raw.title || '';
    if (arg && typeof arg === 'string' && arg !== label) {
      return arg.length > 60 ? `${arg.slice(0, 60)}…` : arg;
    }
    if (u?.title && u.title !== label && u.title !== u.name) {
      return u.title.length > 60 ? `${u.title.slice(0, 60)}…` : u.title;
    }
    return '';
  }

  // ----- Eventos do agente -----
  const instance = {
    onUpdate(u) {
      switch (u.sessionUpdate) {
        case 'agent_message_chunk':
          activeToolGroup = null;
          if (u.content?.type === 'text') { assistantMsg().text += u.content.text; paintCurrent(); }
          thinking.hidden = true;
          break;
        case 'agent_thought_chunk':
          if (running) thinking.hidden = false;
          break;
        case 'tool_call':
        case 'tool_call_update': {
          let entry = tools.get(u.toolCallId);
          if (!entry) {
            current = null;
            if (!activeToolGroup) {
              activeToolGroup = createToolGroup();
              list.append(activeToolGroup.el);
            }
            const itemEl = h('div', { class: 'msg tool' },
              h('span', { class: 'tool-ico' }),
              h('span', { class: 'tool-label' }),
              h('span', { class: 'tool-detail' }));
            const item = { el: itemEl, label: '', status: 'in_progress' };
            activeToolGroup.items.push(item);
            activeToolGroup.body.append(itemEl);
            entry = { item, group: activeToolGroup };
            tools.set(u.toolCallId, entry);
          }
          const status = u.status || 'in_progress';
          const rawToolName = String(u.name || '').replace(/^mcp_+lumen_doc_+|^mcp_+lumen_+/, '');
          const label = toolLabel(u);
          if (WEB_LIVE_TOOLS.has(rawToolName)) {
            webToolActive = true;
            const rawUrl = u?.rawInput?.url || u?.args?.url || '';
            if (rawUrl && !webDockState.url) webDockState.url = rawUrl;
            if (status !== 'completed') webDockState.action = label;
            paintWebLive();
          }
          const shortLabel = label.length > 90 ? `${label.slice(0, 90)}…` : label;
          entry.item.status = status;
          entry.item.label = shortLabel;
          entry.item.el.dataset.status = status;
          entry.item.el.querySelector('.tool-label').textContent = shortLabel;
          const detail = toolDetail(u, label);
          const detailEl = entry.item.el.querySelector('.tool-detail');
          detailEl.textContent = detail;
          detailEl.hidden = !detail;
          entry.item.el.title = detail ? `${label} — ${detail}` : label;
          clear(entry.item.el.querySelector('.tool-ico')).append(ico(status === 'completed' ? 'check' : status === 'failed' ? 'alert' : 'refresh', 12));
          updateToolGroup(entry.group);
          thinking.hidden = status === 'completed' ? !running : true;
          scrollDown();
          break;
        }
        case 'config_option_update':
          configOptions = u.configOptions || configOptions;
          paintModels();
          break;
        case 'lumen_blocked':
          note([ico('lock', 12), h('span', null, 'Blocked: the Assistant cannot use the terminal or write files.')], 'muted');
          break;
        case 'lumen_zone_blocked':
          note([ico('lock', 12), h('span', null, 'Blocked: actions are restricted to the selected area.')], 'muted');
          break;
        case 'lumen_stopped':
          started = null;
          chatId = null;
          if (running) { setRunning(false); note('agy was stopped. Your next message will start a new conversation.', 'warn'); }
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
            return `[RESTRICTED MODE ACTIVE — actions limited to area "${area.scopeDetail || area.label}" in "${path}".]\n\n${text || '(Visual crop of the selected area attached in the conversation; no extractable text.)'}`;
          }
          return `File "${path}" (${kind}) cannot be read directly by Lumen: use the copy in the workspace or lumen_read_file.`;
        }
        throw new Error('This file type cannot be edited by the Assistant.');
      }
      if (name === 'doc_read') return api2.read(args);
      if (name === 'doc_edit') {
        if (typeof api2.preview !== 'function') {
          const r = await api2.edit(args);
          if (r.applied) {
            note([
              ico('edit', 12),
              h('span', null, r.summary || `${r.applied} ${r.applied === 1 ? 'change' : 'changes'} in document`),
              h('button', { class: 'link-btn', onClick: (e) => {
                if (api2.undo(r.token)) { e.target.replaceWith(h('span', { class: 'muted' }, 'undone')); toast('Change undone'); }
              } }, 'Undo'),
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
              finishCard('Approved', r.token ? h('button', {
                class: 'link-btn',
                onClick: (e) => {
                  if (api2.undo(r.token)) { e.target.replaceWith(h('span', { class: 'muted' }, 'undone')); toast('Change undone'); }
                },
              }, 'Undo') : null);
            } else {
              finishCard('Not applied');
            }
            return r.result;
          } catch (err) {
            finishCard('Cancelled');
            return `Could not apply edit: ${err.message}`;
          }
        }

        if (decision.action === 'suggest') {
          finishCard(`Suggestion: “${decision.suggestion}”`);
          return `The user has not approved this edit yet and sent the following suggestion for you to redo the change:\n<suggestion>\n${decision.suggestion}\n</suggestion>\nMake a new doc_edit call following this suggestion.`;
        }

        finishCard('Rejected');
        return 'The user rejected this document edit. No changes were applied. Do not retry the same edit; ask if they want another approach or wait for further instructions.';
      }
      if (name === 'doc_export_pdf') {
        const rel = await api2.exportPdf(args.name);
        note([ico('file-pdf', 12), h('span', null, baseName(rel)), h('button', { class: 'link-btn', onClick: () => openFile(rel) }, 'Open')], 'edit');
        return `PDF created at "${rel}".`;
      }
      throw new Error(`Unknown tool: ${name}`);
    },

    askPermission(toolCall, options) {
      return new Promise((resolve) => {
        current = null;
        const raw = toolCall?.rawInput || toolCall?.args || {};
        const detail = raw.CommandLine || raw.command || raw.TargetFile || raw.path || raw.toolSummary || '';
        const card = h('div', { class: 'msg perm' },
          h('div', null, h('strong', null, 'Agent wants to use: '), toolCall?.title || toolCall?.name || 'a tool'),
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
        h('p', null, 'Formatting or style change (no text changes).'),
        opsDesc && h('p', { class: 'muted small' }, `Operations: ${opsDesc}`));
    }

    const items = showAll ? diff.rows : diff.hunks;
    const rowsEl = items.map((row) => {
      if (row.type === 'gap') {
        return h('button', { class: 'diff-gap', type: 'button', onClick: () => onExpand?.() },
          `⋯ ${row.count} ${row.count === 1 ? 'unchanged line' : 'unchanged lines'} (show all)`);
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
        h('span', { class: 'diff-col-title' }, 'Current'),
        h('span', { class: 'diff-num' }),
        h('span', { class: 'diff-col-title' }, 'Proposed')),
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
          h('strong', null, 'Proposed change'),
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
          placeholder: 'Describe what you want to adjust in this edit (e.g., keep the second paragraph, change the tone…)',
        });
        const sendSuggestBtn = h('button', {
          class: 'btn primary small',
          type: 'button',
          disabled: true,
          onClick: () => {
            const text = suggestInput.value.trim();
            if (text) decide({ action: 'suggest', suggestion: text });
          },
        }, 'Send suggestion');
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
            h('span', { class: 'muted small' }, fmtShortcut('⌘↩ to send to AI')),
            sendSuggestBtn));

        const toggleSuggestBtn = h('button', {
          class: 'btn',
          type: 'button',
          onClick: () => {
            suggestBox.hidden = !suggestBox.hidden;
            if (!suggestBox.hidden) suggestInput.focus();
          },
        }, 'Suggest…');

        const m = modal({
          title: h('span', { class: 'diff-modal-title' },
            h('span', null, 'Review change'),
            filePath && h('span', { class: 'muted small', style: { fontWeight: 400 } }, baseName(filePath)),
            statsBadge.cloneNode(true)),
          width: 960,
          body: [
            summary && h('p', { class: 'diff-modal-summary' }, summary),
            tableWrap,
            suggestBox,
          ],
          footer: [
            h('button', { class: 'btn', type: 'button', onClick: () => decide({ action: 'reject' }) }, 'Reject'),
            toggleSuggestBtn,
            h('button', { class: 'btn primary', type: 'button', onClick: () => decide({ action: 'approve' }) }, 'Approve'),
          ],
          onClose: () => { activeModal = null; },
        });
        activeModal = m;
        if (focusSuggest) setTimeout(() => suggestInput.focus(), 0);
      };

      actionsRow.append(
        h('button', { class: 'btn small', type: 'button', onClick: () => openModal() }, 'View diff'),
        h('button', { class: 'btn small', type: 'button', onClick: () => openModal({ focusSuggest: true }) }, 'Suggest'),
        h('button', { class: 'btn small', type: 'button', onClick: () => decide({ action: 'reject' }) }, 'Reject'),
        h('button', { class: 'btn small primary', type: 'button', onClick: () => decide({ action: 'approve' }) }, 'Approve'));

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
    const effortVal = !effortSel.hidden ? effortSel.value : (savedEffort || null);
    const fresh = () => api.agent.newChat({ chatId, path, model: modelSel.value, effort: effortVal, folders: initial, scope, mode: modeId });
    // Conversa antiga: tenta retomar a sessão do agy; se não der, começa outra e manda o histórico uma vez.
    const resume = savedSession
      ? api.agent.resume({ chatId, sessionId: savedSession, model: modelSel.value, effort: effortVal, scope, mode: modeId }).catch(() => {
        replay = formatReplay(localMessages);
        return fresh();
      })
      : null;
    if (savedSession) for (const f of initial) announced.add(f); // a sessão antiga já recebeu estas pastas
    started = (resume || fresh()).then((r) => {
      if (r.sessionId && r.sessionId !== savedSession) onSession?.(r.sessionId);
      savedSession = null;
      configOptions = r.configOptions?.length ? r.configOptions : configOptions;
      try {
        const cached = configOptions.filter((o) => o.id === 'model' || /(^|[_-])(effort|reasoning|thinking)/i.test(o.id || ''));
        localStorage.setItem(modelsStorageKey(r.provider || currentProvider()), JSON.stringify(cached));
      } catch {}
      for (const f of initial) announced.add(f); // já foram no prompt de sistema
      paintModels();
    });
    started.catch(() => { chats.delete(chatId); started = null; chatId = null; });
    return started;
  }

  let autoOpenedAuth = false;

  function renderAuthCard(retryPayload) {
    current = null;
    const retry = () => {
      card.remove();
      send(retryPayload.msg, { retry: retryPayload });
    };
    const openModal = () => openAgyAuthModal({
      onSuccess: () => retry(),
    });
    const card = h('div', { class: 'chat-auth-card' },
      h('div', { class: 'chat-auth-top' },
        h('span', { class: 'chat-auth-ico', 'aria-hidden': 'true' }, ico('lock', 15)),
        h('div', { class: 'chat-auth-copy' },
          h('strong', null, 'Connect Antigravity to continue'),
          h('p', null, 'Sign in with your Google account or enter an API key in seconds.'))),
      h('div', { class: 'row chat-auth-actions' },
        h('button', { type: 'button', class: 'btn primary small', onClick: openModal }, 'Connect Antigravity'),
        h('button', { type: 'button', class: 'btn small', onClick: retry }, 'Try again')));
    list.append(card);
    scrollDown();
    if (!autoOpenedAuth) {
      autoOpenedAuth = true;
      openModal();
    }
  }

  async function send(text, { retry = null } = {}) {
    const rawMsg = String(text ?? input.value).trim();
    const hasImages = retry ? Boolean(retry.usedImages?.length) : pendingImages.length > 0;
    if ((!rawMsg && !hasImages) || running) return;
    const msg = rawMsg || 'Analyze the attached image.';
    activeToolGroup = null;
    if (!retry && !(await consent())) return;
    if (list.querySelector('.chat-empty')) clear(list);
    let usedQuotes;
    let usedArea;
    let usedImages;
    if (retry) {
      usedQuotes = retry.usedQuotes || [];
      usedArea = retry.usedArea || null;
      usedImages = retry.usedImages || [];
    } else {
      // Se estamos editando uma mensagem anterior, remove do DOM e do histórico ela e todas as posteriores.
      if (editing) {
        const { wrapEl, msgIndex } = editing;
        if (wrapEl && wrapEl.parentNode === list) {
          let node = wrapEl;
          while (node) {
            const next = node.nextSibling;
            node.remove();
            node = next;
          }
        }
        localMessages = truncateHistoryAt(localMessages, msgIndex);
        onTruncate?.(msgIndex);
        if (chatId) {
          api.agent.close(chatId);
          chats.delete(chatId);
          chatId = null;
          started = null;
          announced = new Set();
        }
        savedSession = null;
        replay = formatReplay(localMessages);
        editing = null;
        editBanner.hidden = true;
      }
      input.value = '';
      autosize();
      onBeforeSendArea?.();
      usedQuotes = quotes;
      usedArea = area ? { ...area } : null;
      usedImages = pendingImages.slice();
      quotes = [];
      pendingImages = [];
      paintChips();
      paintImgStrip();
      const userRecord = {
        role: 'user',
        text: rawMsg,
        quotes: usedQuotes,
        images: usedImages.map((im) => ({ name: im.name, mimeType: im.mimeType, dataUrl: im.dataUrl })),
        t: Date.now(),
      };
      const nextIdx = localMessages.length;
      addUser(rawMsg, usedQuotes, usedArea, usedImages, nextIdx);
      localMessages.push(userRecord);
      onRecord?.(userRecord);
    }
    current = null;
    turnBots.length = 0;
    setRunning(true);
    try {
      await ensureSession();
      const info = vault ? null : (ctx.docApi?.info?.() || { arquivo: path, tipo: kind });
      // Pastas anexadas depois de a sessão existir: a lista de arquivos vai uma vez, junto da mensagem.
      const folderTexts = [];
      for (const f of folders) {
        if (announced.has(f)) continue;
        try { folderTexts.push(await api.agent.folder(f)); announced.add(f); } catch (err) { note(`Folder "${f}": ${err.message}`, 'warn'); }
      }
      const images = [];
      if (usedArea?.image?.data) {
        images.push({ data: usedArea.image.data, mimeType: usedArea.image.mimeType || 'image/png' });
      }
      for (const im of usedImages) {
        const payload = toAgentImagePayload(im);
        if (payload) images.push(payload);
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
      const res = await api.agent.prompt({
        chatId,
        text: `${prefix}\n\n${msg}`,
        images,
        restricted: Boolean(usedArea?.restricted),
      });
      if (res?.stopReason === 'cancelled') note('Stopped.', 'muted');
      else if (res?.stopReason === 'max_tokens') note('Response was cut off (model limit).', 'warn');
    } catch (err) {
      if (isAuthRequiredError(err) && currentProvider() === 'agy') {
        renderAuthCard({ msg, usedQuotes, usedArea, usedImages });
      } else {
        note(err.message, 'error');
      }
    } finally {
      paintCurrent.flush?.();
      for (const b of turnBots) {
        enhanceRichBlocks(b.el);
        if (b.text.trim()) {
          const botRec = { role: 'bot', text: b.text, t: Date.now() };
          localMessages.push(botRec);
          onRecord?.(botRec);
        }
      }
      current = null;
      setRunning(false);
      turnBots.length = 0;
    }
  }

  const autosize = () => { input.style.height = 'auto'; input.style.height = `${Math.min(160, input.scrollHeight)}px`; };
  input.addEventListener('input', autosize);
  input.addEventListener('paste', (e) => {
    const items = [...(e.clipboardData?.items || [])];
    const imageFiles = items
      .filter((it) => it.kind === 'file')
      .map((it) => it.getAsFile())
      .filter((file) => isAcceptedImageFile(file));
    if (!imageFiles.length) return;
    const plain = e.clipboardData?.getData('text/plain') || '';
    if (!plain) e.preventDefault();
    addImageFiles(imageFiles);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && editing) { e.preventDefault(); cancelEdit(); return; }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
  });
  sendBtn.addEventListener('click', () => { if (running) { if (chatId) api.agent.cancel(chatId); } else send(); });

  async function reset() {
    if (chatId) { api.agent.close(chatId); chats.delete(chatId); }
    chatId = null;
    started = null;
    tools.clear();
    activeToolGroup = null;
    current = null;
    cancelEdit({ clearInput: true });
    pendingImages = [];
    paintImgStrip();
    localMessages = [];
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
      ? `${area.restricted ? '[AREA RESTRICTION ACTIVE] ' : ''}Selected area (${area.scopeDetail || area.label}):\n"""\n${area.text || '(visual crop)'}\n"""`
      : null;
    const text = [
      'Lumen Context (study app)',
      `File: ${vaultRoot ? `${vaultRoot}/` : ''}${path}`,
      `Type: ${info.tipo}`,
      areaLine,
      !area?.restricted && info.selecao ? `Selected text:\n"""\n${info.selecao}\n"""` : null,
      content ? `Current content${ctx.docApi?.kind === 'docx' ? ' (one block per line, "[n] (type) text")' : ''}:\n${content.slice(0, 120000)}` : null,
      ctx.docApi?.kind === 'docx' ? 'To edit the document, reply with changes by block number (Lumen edits the .docx; do not generate the file).' : null,
    ].filter(Boolean).join('\n\n');
    if (await copyText(text)) toast('Context copied. Paste it into your agent.', { kind: 'success' });
    else toast('Could not copy.', { kind: 'error' });
  }

  menuBtn.addEventListener('click', (e) => {
    const r = menuBtn.getBoundingClientRect();
    const canGenerate = ['markdown', 'pdf', 'text', 'code', 'notebook', 'docx', 'pptx'].includes(kind);
    contextMenu({ preventDefault() {}, clientX: r.left, clientY: r.bottom + 4 }, [
      { label: 'New chat', icon: 'plus', run: reset },
      '-',
      canGenerate && hasFeature('aiGenerateStudy') && { label: 'Generate flashcards…', icon: 'sparkles', run: () => openGenerate({ path, kind: 'cards' }) },
      canGenerate && hasFeature('aiGenerateStudy') && { label: 'Generate quiz…', icon: 'quiz', run: () => openGenerate({ path, kind: 'quiz' }) },
      canGenerate && { label: 'Generate summary…', icon: 'file-text', run: () => openGenerate({ path, kind: 'summary' }) },
      canGenerate && '-',
      { label: 'Copy context for another agent', icon: 'copy', run: copyContext },
      ctx.docApi && { label: 'Export as PDF', icon: 'file-pdf', run: async () => {
        try { const rel = await ctx.docApi.exportPdf(); toast(`PDF created: ${baseName(rel)}`, { kind: 'success', action: { label: 'Open', run: () => openFile(rel) } }); } catch (err) { toast(err.message, { kind: 'error' }); }
      } },
      { label: 'Connect another agent (MCP)…', icon: 'brain', run: () => openView('agent') },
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
      unsubWebDock?.();
      for (const cancel of [...pendingDiffs]) cancel();
      document.removeEventListener('selectionchange', onSel);
      instances.delete(self);
      if (chatId) { api.agent.close(chatId); chats.delete(chatId); }
    },
  };
  instances.add(self);
  return self;
}
