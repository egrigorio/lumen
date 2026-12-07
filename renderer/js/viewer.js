// Vista de arquivo: leitor/editor de notas Markdown, PDF, imagens, vídeo, código, notebooks — e o inspetor lateral.
import { h, clear, ico, toast, debounce, segmented, modal, emptyState, baseName, dirName, stripExt, vaultUrl, isExternalPath, formatDuration, relativeTime, esc, isModKey } from './dom.js';
import { state, on, subject, subjectOf, fileMeta, setFileMeta, touchFile, syncNoteCards, noteHasSyncedCards, dueCards, activeMode, hasFeature, spaceCards, spaceQuizzes } from './state.js';
import { openFile, openView, ui, showInspector, pinTab } from './router.js';
import { kindOf, formatBytes } from './lib/filetypes.js';
import { renderNotebook } from './lib/ipynb.js';
import { parseCards } from './lib/cards-parser.js';
import { renderMarkdown, outlineOf, highlight, sanitize } from './md.js';
import { zipView, studySetView } from './viewer-extra.js';
import { studyKind } from './studyfiles.js';
import { pdfView } from './pdf.js';
import { docxView } from './docx-editor.js';
import { pptxView } from './pptx-editor.js';
import { createFindBar, domProvider, textareaProvider } from './find.js';
import { getPosition, setPosition } from './positions.js';
import { createAssistant } from './assistant.js';
import { createAreaSelector, extractTextareaLines } from './area-select.js';
import { readMarkdownLines, applyMarkdownEdit, rectsIntersect } from './lib/area-zone.js';

const api = window.lumen;
const STATUS = [
  { value: 'none', label: 'Para estudar' },
  { value: 'studying', label: 'Estudando' },
  { value: 'done', label: 'Dominado' },
];

// Resolve um [[wikilink]] pelo nome do arquivo (com ou sem extensão), preferindo a mesma cadeira.
function resolveWikilink(target, fromPath) {
  const wanted = target.toLowerCase();
  const matches = state.index.filter((p) => {
    const name = baseName(p).toLowerCase();
    return name === wanted || stripExt(name) === wanted || p.toLowerCase() === wanted;
  });
  if (!matches.length) return null;
  const sid = subjectOf(fromPath);
  return matches.find((p) => p.endsWith('.md') && subjectOf(p) === sid) || matches.find((p) => subjectOf(p) === sid) || matches[0];
}

export function bindContentLinks(el, path) {
  el.addEventListener('click', async (e) => {
    const a = e.target.closest('a');
    if (!a) return;
    if (a.dataset.wikilink) {
      e.preventDefault();
      const found = resolveWikilink(a.dataset.wikilink, path);
      if (found) return openFile(found);
      try {
        const rel = await api.vault.createNote(dirName(path), a.dataset.wikilink);
        toast(`Nota "${a.dataset.wikilink}" criada`, { kind: 'success' });
        openFile(rel);
      } catch (err) { toast(err.message, { kind: 'error' }); }
    } else if (a.dataset.path) {
      e.preventDefault();
      try { await api.vault.stat(a.dataset.path); openFile(a.dataset.path); } catch { toast('Arquivo não encontrado na pasta de estudo.', { kind: 'error' }); }
    } else if (a.getAttribute('href')?.startsWith('#')) {
      e.preventDefault();
      el.querySelector(a.getAttribute('href'))?.scrollIntoView({ behavior: 'smooth' });
    }
  });
}

// ---------- Editor de notas ----------
function noteView(body, path, ctx) {
  let text = '';
  let savedText = '';
  let mtime = 0;
  const readOnly = isExternalPath(path);
  let mode = readOnly ? 'read' : (localStorage.getItem('lumen.noteMode') || 'read');
  const status = h('span', { class: 'save-state muted' });
  const textarea = h('textarea', { class: 'editor', 'data-scroll': 'editor', spellcheck: true, placeholder: hasFeature('review')
    ? 'Escreva em Markdown…\n\nFlashcards: "Pergunta :: Resposta", blocos "Q: … / A: …" ou ==destaques== para lacunas.'
    : 'Escreva em Markdown…' });
  const preview = h('article', { class: 'md preview', 'data-scroll': 'preview' });
  const wrap = h('div', { class: 'note-wrap', 'data-scroll': 'wrap' });
  bindContentLinks(preview, path);

  const renderPreview = () => { preview.innerHTML = renderMarkdown(text, { path, lineMap: true }); ctx.onText(text); };
  const renderPreviewSoon = debounce(renderPreview, 180);

  const save = debounce(async () => {
    if (text === savedText) return;
    const snapshot = text;
    try {
      status.textContent = 'Salvando…';
      const res = await api.vault.writeNote(path, snapshot);
      mtime = res.mtime;
      savedText = snapshot;
      status.textContent = 'Salvo';
      if (noteHasSyncedCards(path)) {
        const r = syncNoteCards(path, parseCards(snapshot));
        if (r.added) toast(`${r.added} ${r.added === 1 ? 'novo flashcard' : 'novos flashcards'} a partir da nota`, { kind: 'success' });
      }
    } catch (err) { status.textContent = 'Erro ao salvar'; toast(err.message, { kind: 'error' }); }
  }, 700);

  const applyMode = () => {
    wrap.className = `note-wrap mode-${mode}`;
    clear(wrap);
    if (mode === 'edit') wrap.append(textarea);
    else if (mode === 'split') wrap.append(textarea, preview);
    else wrap.append(preview);
    if (mode !== 'edit') renderPreview();
    if (mode !== 'read') textarea.focus({ preventScroll: true });
    ctx.findBar?.refresh();
  };
  let domFind = null;
  let areaFind = null;
  ctx.findProvider = (report) => (mode === 'edit'
    ? (areaFind ||= textareaProvider(textarea, report))
    : (domFind ||= domProvider(() => preview, report)));
  const modeControl = readOnly ? null : segmented([
    { value: 'read', label: 'Ler', icon: 'eye' },
    { value: 'edit', label: 'Editar', icon: 'edit' },
    { value: 'split', label: 'Dividido', icon: 'columns' },
  ], mode, (v) => { mode = v; localStorage.setItem('lumen.noteMode', v); applyMode(); });
  ctx.actions.prepend(status, modeControl || '');
  if (!readOnly) ctx.toggleEdit = () => { mode = mode === 'read' ? 'edit' : 'read'; modeControl.setValue(mode); localStorage.setItem('lumen.noteMode', mode); applyMode(); };

  const replaceSelection = (before, after = before) => {
    const { selectionStart: s, selectionEnd: e, value } = textarea;
    textarea.setRangeText(before + value.slice(s, e) + after, s, e, 'select');
    textarea.selectionStart = s + before.length;
    textarea.selectionEnd = e + before.length;
    textarea.dispatchEvent(new Event('input'));
  };
  textarea.addEventListener('input', () => {
    text = textarea.value;
    ctx.onDirty?.();
    ctx.onText(text);
    status.textContent = 'Não salvo';
    save();
    if (mode === 'split') renderPreviewSoon();
  });
  textarea.addEventListener('keydown', (e) => {
    const mod = isModKey(e);
    if (e.key === 'Tab') { e.preventDefault(); replaceSelection('  ', ''); }
    else if (mod && e.key === 'b') { e.preventDefault(); replaceSelection('**'); }
    else if (mod && e.key === 'i') { e.preventDefault(); replaceSelection('*'); }
    else if (mod && e.key === 's') { e.preventDefault(); save.flush(); }
    else if (e.key === 'Enter' && !e.shiftKey && !mod && !e.isComposing) {
      // Continua listas e listas de tarefas automaticamente.
      const { selectionStart: s, value } = textarea;
      const lineStart = value.lastIndexOf('\n', s - 1) + 1;
      const line = value.slice(lineStart, s);
      const m = /^(\s*)([-*]|\d+\.)(\s+\[[ x]\])?\s+(.*)$/.exec(line);
      if (!m) return;
      e.preventDefault();
      if (!m[4]) { textarea.setRangeText('', lineStart, s, 'end'); }
      else {
        const marker = /\d+/.test(m[2]) ? `${Number.parseInt(m[2], 10) + 1}.` : m[2];
        textarea.setRangeText(`\n${m[1]}${marker}${m[3] ? ' [ ]' : ''} `, s, textarea.selectionEnd, 'end');
      }
      textarea.dispatchEvent(new Event('input'));
    }
  });

  const loadText = async () => {
    const res = await api.vault.readText(path);
    text = savedText = res.text;
    mtime = res.mtime;
    textarea.value = text;
    textarea.readOnly = readOnly || res.truncated;
    status.textContent = readOnly ? 'Somente leitura' : res.truncated ? 'Arquivo grande: somente leitura' : '';
    applyMode();
    ctx.onText(text);
    if (noteHasSyncedCards(path)) syncNoteCards(path, parseCards(text));
  };

  ctx.onExternalChange = async () => {
    try {
      const s = await api.vault.stat(path);
      if (s.mtime === mtime) return;
      if (text !== savedText) { status.textContent = 'Alterado no disco (mantendo a sua versão)'; return; }
      await loadText();
    } catch {}
  };
  ctx.cleanup.push(() => save.flush());
  ctx.docApi = noteDocApi({ path, getText: () => text, setText: (t) => { textarea.value = t; textarea.dispatchEvent(new Event('input')); if (mode !== 'edit') renderPreview(); },
    getSelection: () => (mode !== 'read' && textarea.selectionEnd > textarea.selectionStart ? textarea.value.slice(textarea.selectionStart, textarea.selectionEnd) : String(document.getSelection() || '').trim()),
    getPreview: () => renderMarkdown(text, { path }) });
  if (window.__lumen) (window.__lumen.docApis ||= {})[path] = ctx.docApi;
  ctx.areaAdapter = {
    extract(rect) {
      if (mode !== 'read' && rectsIntersect(textarea.getBoundingClientRect(), rect)) {
        const r = extractTextareaLines(textarea, rect);
        if (r) return { ...r, zone: { kind: 'markdown', from: r.zone.from, to: r.zone.to, empty: false } };
      }
      if (mode !== 'edit') {
        const mapped = [...preview.querySelectorAll('[data-src-start]')];
        const hitLis = new Set(mapped.filter((el) => el.tagName === 'LI' && rectsIntersect(el.getBoundingClientRect(), rect)));
        const hit = mapped.filter((el) => {
          if ((el.tagName === 'UL' || el.tagName === 'OL') && [...el.children].some((c) => hitLis.has(c))) return false;
          return rectsIntersect(el.getBoundingClientRect(), rect);
        });
        if (hit.length) {
          let from = Infinity;
          let to = 0;
          for (const el of hit) {
            const s = Number(el.dataset.srcStart);
            const e = Number(el.dataset.srcEnd);
            if (s > 0 && s < from) from = s;
            if (e > to) to = e;
          }
          if (to >= from && from < Infinity) {
            const lines = text.replace(/\r\n?/g, '\n').split('\n');
            const label = from === to ? `Linha ${from}` : `Linhas ${from}–${to}`;
            return {
              label,
              scopeDetail: `${label} da nota`,
              text: lines.slice(from - 1, to).join('\n'),
              zone: { kind: 'markdown', from, to, empty: false },
            };
          }
        }
        if (rectsIntersect(preview.getBoundingClientRect(), rect)) {
          return { label: 'Área selecionada', scopeDetail: 'Área sem linhas mapeadas', text: '', zone: { kind: 'markdown', empty: true } };
        }
      }
      return null;
    },
    refresh(sel) {
      const z = sel?.zone;
      if (!z || z.kind !== 'markdown' || z.empty || !z.from || !z.to) return null;
      const lines = text.replace(/\r\n?/g, '\n').split('\n');
      const from = Math.max(1, Math.min(lines.length, z.from));
      const to = Math.max(from, Math.min(lines.length, z.to));
      const label = from === to ? `Linha ${from}` : `Linhas ${from}–${to}`;
      return { label, scopeDetail: `${label} da nota`, text: lines.slice(from - 1, to).join('\n') };
    },
  };
  ctx.scrollToHeading = (id) => {
    if (mode === 'edit') { mode = 'read'; modeControl.setValue(mode); applyMode(); }
    preview.querySelector(`#${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  body.append(wrap);
  return loadText();
}

// API do assistente para notas Markdown (as notas são do usuário/Lumen: editáveis sem confirmação).
function noteDocApi({ path, getText, setText, getSelection, getPreview }) {
  const undo = new Map();
  let seq = 0;
  let activeArea = null;
  return {
    kind: 'markdown',
    setZone(sel) { activeArea = sel || null; },
    info: () => ({
      arquivo: path,
      tipo: 'Nota Markdown',
      editavel: true,
      selecao: activeArea?.restricted ? null : (getSelection() || null),
      areaSelecionada: activeArea ? {
        label: activeArea.label,
        restrita: Boolean(activeArea.restricted),
        linhas: activeArea.zone?.empty ? null : [activeArea.zone?.from, activeArea.zone?.to],
      } : null,
    }),
    read({ from, to } = {}) {
      return readMarkdownLines(getText(), {
        from,
        to,
        path,
        selection: activeArea?.restricted ? null : getSelection(),
        zone: activeArea?.restricted ? activeArea.zone : null,
      });
    },
    // Simula a edição sem gravar, com as mesmas regras de zona do edit(), para o diff de aprovação.
    preview({ operations, summary }) {
      const before = getText();
      const { text: after, applied, errors } = applyMarkdownEdit(before, operations, activeArea?.restricted ? activeArea.zone : null);
      return {
        before,
        after,
        applied,
        errors,
        summary: summary || '',
        result: `${applied} de ${(operations || []).length} operações aplicadas.${errors.length ? `\nErros:\n- ${errors.join('\n- ')}` : ''}`,
      };
    },
    async edit({ operations, summary }) {
      const before = getText();
      const beforeZone = activeArea?.zone ? { ...activeArea.zone } : null;
      const res = applyMarkdownEdit(before, operations, activeArea?.restricted ? activeArea.zone : null);
      if (activeArea?.restricted && activeArea.zone && res.zone) {
        activeArea.zone = { ...res.zone, restricted: true };
      }
      const token = ++seq;
      if (res.applied) { undo.set(token, { text: before, zone: beforeZone }); setText(res.text); }
      return {
        applied: res.applied,
        errors: res.errors,
        token: res.applied ? token : null,
        summary: summary || '',
        result: `${res.applied} de ${(operations || []).length} operações aplicadas.${res.errors.length ? `\nErros:\n- ${res.errors.join('\n- ')}` : ''}`,
      };
    },
    undo(token) {
      const entry = undo.get(token);
      if (!entry) return false;
      setText(entry.text);
      if (activeArea && entry.zone) activeArea.zone = { ...entry.zone, restricted: Boolean(activeArea.restricted) };
      undo.delete(token);
      return true;
    },
    async exportPdf(name) {
      const css = [];
      for (const sheet of document.styleSheets) {
        let list;
        try { list = sheet.cssRules; } catch { continue; }
        for (const r of list) if (r.selectorText === ':root' || (r.selectorText && /(^|[\s,])\.md\b|\.hljs|\.katex/.test(r.selectorText))) css.push(r.cssText); // :root de fora de @media = tema claro
      }
      const html = `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="lumen://app/node_modules/katex/dist/katex.min.css"><style>
@page { size: A4; margin: 2cm; }
html, body { margin: 0; background: #fff; color: #1d1d1f; font: 11pt -apple-system, "Helvetica Neue", sans-serif; }
${css.join('\n')}
.md { max-width: none !important; padding: 0 !important; margin: 0 !important; }
pre, table, img { break-inside: avoid; }
</style></head><body><article class="md">${getPreview()}</article></body></html>`;
      const base = (name || stripExt(baseName(path))).replace(/[\\/:*?"<>|]/g, '-');
      const dir = dirName(path);
      return api.doc.exportPdf(`${dir ? `${dir}/` : ''}${base}.pdf`, html);
    },
  };
}

async function textView(body, path, kind) {
  const res = await api.vault.readText(path);
  const lang = kindOf(baseName(path)).lang;
  body.append(codeBlock(res.text, { plain: !(kind === 'code' || lang), lang }),
    res.truncated && h('p', { class: 'muted center' }, 'Arquivo grande: mostrando apenas o início.'));
}

// Bloco de código com gutter de números de linha (os números saem de `data-n` via ::before: não são
// texto, então não entram na seleção/cópia nem na busca ⌘F). Mesma fonte e line-height do código.
function codeBlock(text, { plain = false, lang } = {}) {
  const code = h('code', { class: 'hljs', html: plain ? esc(text) : highlight(text, lang) });
  const lines = text.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n').length;
  const gutter = h('pre', { class: 'code-gutter', 'aria-hidden': 'true' });
  const frag = document.createDocumentFragment();
  for (let i = 1; i <= lines; i++) { const l = document.createElement('span'); l.dataset.n = i; frag.append(l); }
  gutter.append(frag);
  gutter.style.minWidth = `${String(lines).length + 2}ch`;
  return h('div', { class: 'code-view' }, gutter, h('pre', { class: 'code-text' }, code));
}

async function notebookView(body, path, ctx) {
  const res = await api.vault.readText(path, 64 * 1024 * 1024); // saídas com imagens deixam o .ipynb grande
  let text = res.text;
  let savedText = text;
  // Editar um arquivo cortado (acima de 64 MB) ou externo gravaria só o começo/fora do vault: nesse caso não há edição.
  const editable = !res.truncated && !isExternalPath(path);
  const RAW_MAX = 2 * 1024 * 1024; // realçar dezenas de MB travaria a janela
  const host = h('div', { class: 'nb-host' });
  const textarea = h('textarea', { class: 'editor nb-editor', spellcheck: false, 'aria-label': 'JSON do notebook' });
  const status = h('span', { class: 'save-state muted' });
  body.append(host);

  let mode = 'formatted';
  try { const m = localStorage.getItem('lumen.nbMode'); if (m === 'raw' || (m === 'edit' && editable)) mode = m; } catch {}
  let stale = true; // as vistas de leitura precisam ser refeitas a partir de `text`
  let formatted = null;
  let raw = null;
  let saving = null;
  let approval = null;
  const approved = () => Boolean(fileMeta(path).ipynbEdit);

  function build() {
    let nb = null;
    try { nb = JSON.parse(text); } catch {}
    formatted = h('article', { class: 'md notebook', html: renderNotebook(nb, { renderMarkdown: (src) => renderMarkdown(src, { path }), highlight, sanitizeHtml: sanitize }) });
    // Se veio minificado numa linha só, indenta como o Jupyter (1 espaço) para dar para ler.
    let rawText = nb && text.split('\n').length < 3 ? JSON.stringify(nb, null, 1) : text;
    const cut = rawText.length > RAW_MAX;
    if (cut) rawText = rawText.slice(0, RAW_MAX);
    raw = h('div', { class: 'nb-raw' }, codeBlock(rawText, { lang: 'json' }),
      (cut || res.truncated) && h('p', { class: 'muted center' }, 'Arquivo grande: mostrando apenas o início.'));
    stale = false;
  }

  function paint() {
    if (mode === 'edit') {
      clear(host).append(textarea);
      if (textarea.value !== text) textarea.value = text;
      textarea.focus({ preventScroll: true });
    } else {
      if (stale) build();
      clear(host).append(mode === 'raw' ? raw : formatted);
    }
    ctx.findBar?.refresh?.();
  }

  const options = [
    { value: 'formatted', label: 'Formatado', icon: 'eye' },
    { value: 'raw', label: 'Bruto', icon: 'file-code' },
  ];
  if (editable) options.push({ value: 'edit', label: 'Editar', icon: 'edit' });
  const control = segmented(options, mode, (v) => set(v));
  function set(v) {
    mode = v;
    try { localStorage.setItem('lumen.nbMode', v); } catch {}
    control.setValue?.(v);
    paint();
  }

  // ----- Edição do JSON -----
  const paintStatus = (t, bad) => { status.textContent = t; status.classList.toggle('bad', Boolean(bad)); };
  function validate() {
    try { JSON.parse(text); return null; } catch (err) { return err.message; }
  }
  const save = debounce(async () => {
    if (text === savedText || !approved()) return;
    const err = validate();
    if (err) { paintStatus('JSON inválido: não salvo', true); status.title = err; return; }
    if (saving) { await saving; if (text === savedText) return; }
    const sending = text;
    paintStatus('Salvando…');
    saving = api.ipynb.write(path, sending).then(() => {
      savedText = sending;
      stale = true;
      paintStatus(text === savedText ? 'Salvo' : '');
      status.title = '';
    }).catch((e) => { paintStatus('Erro ao salvar', true); toast(e.message, { kind: 'error' }); })
      .finally(() => { saving = null; });
    await saving;
  }, 800);

  async function editCopy() {
    try {
      const rel = await api.ipynb.copyName(path);
      await api.ipynb.write(rel, text);
      setFileMeta(rel, { ipynbEdit: true });
      toast(`Cópia criada: ${baseName(rel)}`, { kind: 'success' });
      openFile(rel);
    } catch (err) { toast(err.message, { kind: 'error' }); }
  }

  function ensureApproval() {
    if (approved()) return Promise.resolve(true);
    if (approval) return approval;
    approval = new Promise((resolve) => {
      let done = false;
      const finish = (v) => { if (!done) { done = true; approval = null; resolve(v); } };
      const m = modal({
        title: 'Editar este notebook?',
        width: 460,
        body: [
          h('p', null, 'O Lumen salva o JSON do .ipynb automaticamente enquanto você edita, e só grava se o JSON for válido.'),
          h('p', { class: 'muted', style: { marginTop: '10px' } }, 'Antes da primeira gravação, uma cópia do original é guardada nas cópias de segurança do Lumen.'),
        ],
        footer: [
          h('button', { class: 'btn', onClick: () => { finish(false); m.close(); } }, 'Cancelar'),
          h('button', { class: 'btn', onClick: async () => { m.close(); finish(false); await editCopy(); } }, 'Editar uma cópia'),
          h('button', { class: 'btn primary', onClick: () => { setFileMeta(path, { ipynbEdit: true }); finish(true); m.close(); } }, 'Editar o original'),
        ],
        onClose: () => finish(false),
      });
    });
    return approval;
  }

  // Antes de a edição ser aprovada, a digitação é cancelada e o diálogo pergunta original ou cópia.
  textarea.addEventListener('beforeinput', (e) => { if (!approved()) { e.preventDefault(); ensureApproval(); } });
  textarea.addEventListener('paste', (e) => { if (!approved()) { e.preventDefault(); ensureApproval(); } });
  textarea.addEventListener('keydown', (e) => {
    if (isModKey(e) && e.key === 's') { e.preventDefault(); save.flush(); }
  });
  textarea.addEventListener('input', () => {
    text = textarea.value;
    stale = true;
    ctx.onDirty?.();
    const err = validate();
    paintStatus(err ? 'JSON inválido' : 'Editando…', Boolean(err));
    status.title = err || '';
    save();
  });
  ctx.cleanup.push(() => { save.flush(); });

  let areaFind = null;
  let domFind = null;
  ctx.findProvider = (report) => (mode === 'edit'
    ? (areaFind ||= textareaProvider(textarea, report))
    : (domFind ||= domProvider(() => host, report)));

  ctx.actions.prepend(status, control);
  if (editable) {
    paintStatus(approved() ? '' : 'Original');
    status.title = approved() ? '' : 'Ao começar a editar, o Lumen pergunta se você quer editar o original ou uma cópia.';
  }
  ctx.toggleEdit = () => { if (editable) set(mode === 'edit' ? 'formatted' : 'edit'); };
  paint();
}

// Typst: pré-visualização compilada pelo CLI `typst` (no main) e mostrada no leitor de PDF, ou o código-fonte.
// Recompila quando o arquivo muda no disco (editado em outro editor), mantendo a página (posição por caminho).
async function typstView(body, path, ctx) {
  let mode = 'preview';
  try { if (localStorage.getItem('lumen.typMode') === 'source') mode = 'source'; } catch {}
  const status = h('span', { class: 'save-state muted' });
  let seq = 0; // descarta resultados de compilações antigas

  function dropPdf() {
    if (!ctx.pdf) return;
    const pdf = ctx.pdf;
    ctx.pdf = null;
    try { pdf.cleanup(); } catch (err) { console.error(err); }
  }

  async function showSource() {
    dropPdf();
    const res = await api.vault.readText(path);
    if (mode !== 'source') return;
    clear(body).append(codeBlock(res.text, { plain: true }),
      res.truncated ? h('p', { class: 'muted center' }, 'Arquivo grande: mostrando apenas o início.') : '');
  }

  async function showPreview() {
    const my = ++seq;
    status.textContent = 'Compilando…';
    status.classList.remove('bad');
    let res;
    try { res = await api.typst.compile(path); } catch (err) { res = { ok: false, error: err.message }; }
    if (my !== seq || mode !== 'preview') return;
    status.textContent = '';
    if (res.missing) {
      dropPdf();
      clear(body).append(emptyState('alert', 'Typst não encontrado', 'Para pré-visualizar arquivos .typ, instale o compilador do Typst (por exemplo, "brew install typst" no Terminal) e abra o arquivo de novo.',
        h('button', { class: 'btn', onClick: () => set('source') }, 'Ver o código-fonte')));
      return;
    }
    if (!res.ok) {
      // Com um PDF já aberto, mantém a última versão boa e só avisa na barra.
      if (ctx.pdf) { status.textContent = 'Erro ao compilar'; status.classList.add('bad'); status.title = res.error; return; }
      await showError(res);
      return;
    }
    status.title = '';
    dropPdf();
    clear(body);
    ctx.pdf = pdfView(body, path, ctx, { data: res.pdf });
    await ctx.pdf.ready;
    ctx.repaintInspector?.();
  }

  // Erro de compilação: explica o problema, oferece uma saída e mostra o código-fonte abaixo,
  // para a tela nunca ficar sem o conteúdo do arquivo.
  async function showError(res) {
    dropPdf();
    const p = res.problem || {};
    const text = {
      outdated: [`Este arquivo precisa do Typst ${p.need} ou mais novo`, `Você tem o Typst ${p.current}. Algum pacote importado pelo arquivo exige uma versão mais nova do compilador.`],
      network: ['Não foi possível baixar um pacote do Typst', 'Os pacotes (#import "@preview/…") são baixados na primeira compilação. Verifique a conexão e tente de novo.'],
      package: ['Pacote do Typst não encontrado', 'Confira o nome e a versão do pacote no #import.'],
      file: ['Um arquivo usado pelo documento não foi encontrado', 'Confira os caminhos de #import, #include e imagens. Caminhos que começam com "/" partem da pasta de estudo.'],
      font: ['Fonte não encontrada', 'Instale a fonte usada no documento ou troque-a no #set text(font: …).'],
    }[p.kind] || ['O Typst não conseguiu compilar este arquivo', 'Corrija o erro abaixo no seu editor; o Lumen recompila sozinho quando o arquivo é salvo.'];
    const actions = h('div', { class: 'row' });
    const retry = h('button', { class: 'btn', onClick: () => set('preview') }, ico('refresh', 14), 'Tentar de novo');
    if (p.kind === 'outdated' && res.canUpgrade) {
      const up = h('button', { class: 'btn primary' }, 'Atualizar o Typst');
      up.addEventListener('click', async () => {
        up.disabled = true; retry.disabled = true;
        up.textContent = 'Atualizando… (pode levar alguns minutos)';
        try {
          const r = await api.typst.upgrade();
          toast(r.after && r.after !== r.before ? `Typst atualizado para ${r.after}` : 'O Typst já está na versão mais nova disponível', { kind: 'success' });
          set('preview');
        } catch (err) {
          toast(err.message, { kind: 'error' });
          up.disabled = false; retry.disabled = false; up.textContent = 'Atualizar o Typst';
        }
      });
      actions.append(up);
    } else if (p.kind === 'outdated') {
      actions.append(h('span', { class: 'muted small' }, 'Atualize o Typst pelo mesmo meio em que ele foi instalado.'));
    }
    actions.append(retry);
    let src = null;
    try { src = await api.vault.readText(path); } catch {}
    if (mode !== 'preview') return;
    clear(body).append(h('div', { class: 'typst-error' },
      h('p', null, h('strong', null, text[0])),
      h('p', { class: 'muted' }, text[1]),
      actions,
      h('details', { open: p.kind === 'syntax' || p.kind === 'file' || p.kind === 'other' || !p.kind },
        h('summary', null, 'Mensagem do Typst'), h('pre', null, res.error))),
      src ? h('div', { class: 'typst-src' }, h('p', { class: 'muted small' }, 'Código-fonte'), codeBlock(src.text, { plain: true })) : '');
  }

  const control = segmented([
    { value: 'preview', label: 'Pré-visualização', icon: 'eye' },
    { value: 'source', label: 'Fonte', icon: 'file-code' },
  ], mode, (v) => set(v));
  function set(v) {
    mode = v;
    try { localStorage.setItem('lumen.typMode', v); } catch {}
    control.setValue?.(v);
    status.textContent = '';
    const run = v === 'source' ? showSource() : showPreview();
    run.then(() => ctx.findBar?.refresh?.()).catch((err) => toast(err.message, { kind: 'error' }));
  }

  ctx.actions.prepend(status, control);
  ctx.toggleEdit = () => set(mode === 'source' ? 'preview' : 'source');
  ctx.onExternalChange = () => set(mode);
  ctx.cleanup.push(() => { seq++; dropPdf(); });
  if (mode === 'source') await showSource(); else await showPreview();
}

function externalView(body, path, kind) {
  const label = { office: 'Documento do Office/iWork', archive: 'Arquivo comprimido' }[kind] || 'Este tipo de arquivo';
  body.append(emptyState(kindOf(baseName(path)).icon, baseName(path), `${label} não tem pré-visualização no Lumen.`,
    h('div', { class: 'row center' },
      h('button', { class: 'btn primary', onClick: () => api.shell.open(path) }, 'Abrir no app padrão'),
      h('button', { class: 'btn', onClick: () => api.shell.reveal(path) }, 'Mostrar no Finder'))));
}

// ---------- Inspetor ----------
function stars(value, onChange) {
  const el = h('div', { class: 'stars', role: 'radiogroup', 'aria-label': 'Confiança' });
  const render = (v) => {
    clear(el);
    for (let i = 1; i <= 5; i++) {
      el.append(h('button', {
        class: i <= v ? 'on' : '',
        role: 'radio',
        'aria-checked': String(i === v),
        'aria-label': `${i} de 5`,
        onClick: () => { const next = i === v ? 0 : i; render(next); onChange(next); },
      }, ico(i <= v ? 'star-filled' : 'star', 16)));
    }
  };
  render(value || 0);
  return el;
}

// Seções recolhíveis; o estado vale para todos os arquivos.
const collapsedKeys = () => { try { return new Set(JSON.parse(localStorage.getItem('lumen.inspCollapsed')) || []); } catch { return new Set(); } };
function setCollapsed(key, on) {
  const set = collapsedKeys();
  if (on) set.add(key); else set.delete(key);
  try { localStorage.setItem('lumen.inspCollapsed', JSON.stringify([...set])); } catch {}
}
function section(title, ...content) {
  const collapsed = collapsedKeys().has(title);
  const btn = h('button', { class: 'insp-title-btn', 'aria-expanded': String(!collapsed) },
    h('span', { class: 'insp-title' }, title), h('span', { class: 'spacer' }), ico('chevron-down', 13, 'insp-chev'));
  const el = h('section', { class: `insp-section ${collapsed ? 'collapsed' : ''}` }, h('div', { class: 'insp-head' }, btn), h('div', { class: 'insp-content' }, content));
  btn.addEventListener('click', () => {
    const c = !el.classList.contains('collapsed');
    el.classList.toggle('collapsed', c);
    btn.setAttribute('aria-expanded', String(!c));
    setCollapsed(title, c);
  });
  return el;
}

function renderInspector(root, path, kind, info, ctx) {
  clear(root);
  const meta = fileMeta(path);
  const sid = subjectOf(path);
  const mode = activeMode();
  const cards = spaceCards().filter((c) => c.source === path);
  const due = cards.filter((c) => dueCards().includes(c)).length;
  const quizzes = spaceQuizzes().filter((q) => q.source === path);
  const detected = kind === 'markdown' && ctx.text != null ? parseCards(ctx.text).length : 0;
  const synced = noteHasSyncedCards(path);

  if (hasFeature('studyStatus')) {
    root.append(section('Estudo',
      h('div', { class: 'insp-field' }, h('span', { class: 'muted' }, 'Estado'),
        segmented(STATUS, meta.status || 'none', (v) => setFileMeta(path, { status: v }))),
      h('div', { class: 'insp-field' }, h('span', { class: 'muted' }, 'Confiança'),
        stars(meta.confidence, (v) => setFileMeta(path, { confidence: v }))),
      h('dl', { class: 'insp-list' },
        h('dt', null, 'Tempo de estudo'), h('dd', null, meta.seconds ? formatDuration(meta.seconds) : '—'),
        sid && h('dt', null, mode.itemLabel), sid && h('dd', null, `${mode.useSubjectEmoji ? `${subject(sid).emoji} ` : ''}${subject(sid).name}`),
        info && h('dt', null, 'Tamanho'), info && h('dd', null, formatBytes(info.size)),
        info && h('dt', null, 'Modificado'), info && h('dd', null, relativeTime(info.mtime)))));
  } else {
    root.append(section('Detalhes',
      h('dl', { class: 'insp-list' },
        sid && h('dt', null, mode.itemLabel), sid && h('dd', null, subject(sid).name),
        info && h('dt', null, 'Tamanho'), info && h('dd', null, formatBytes(info.size)),
        info && h('dt', null, 'Modificado'), info && h('dd', null, relativeTime(info.mtime)))));
  }

  const cardBits = [];
  if (hasFeature('review')) {
    if (cards.length) {
      cardBits.push(h('p', null, h('strong', null, cards.length), ` ${cards.length === 1 ? 'cartão' : 'cartões'}`, due ? ` · ${due} para revisar` : ''));
      cardBits.push(h('button', { class: 'btn small', onClick: () => openView('review', { source: path, cram: due === 0 }) }, ico('play', 12), due ? 'Revisar agora' : 'Praticar'));
    }
    if (detected && !synced) {
      cardBits.push(h('p', { class: 'muted' }, `${detected} ${detected === 1 ? 'cartão detectado' : 'cartões detectados'} nesta nota.`));
      cardBits.push(h('button', { class: 'btn small', onClick: () => {
        const r = syncNoteCards(path, parseCards(ctx.text));
        toast(`${r.added} flashcards importados e sincronizados com a nota`, { kind: 'success' });
      } }, ico('refresh', 12), 'Importar e sincronizar'));
    } else if (synced) {
      cardBits.push(h('p', { class: 'muted small' }, 'Sincronizado com a nota: editar a nota atualiza os cartões.'));
    }
    if ((cardBits.length || quizzes.length) && !studyKind(path)) root.append(section('Flashcards e quizzes', h('div', { class: 'insp-actions' }, cardBits),
      quizzes.length > 0 && h('div', { class: 'insp-links' }, quizzes.map((q) =>
        h('button', { class: 'link-row', onClick: () => openView('quiz-run', { id: q.id }) }, ico('quiz', 13), h('span', null, q.title))))));
  }

  if (ctx.pdf) root.append(...ctx.pdf.inspectorSections(section));

  if (kind === 'docx' && ctx.docOutline?.length) {
    root.append(section('Índice', h('div', { class: 'outline' }, ctx.docOutline.map((o) =>
      h('button', { class: 'outline-item', style: { paddingLeft: `${(o.level - 1) * 12 + 6}px` }, onClick: () => ctx.scrollToHeading?.(o.el) }, o.text)))));
  }

  if (kind === 'docx' && ctx.docComments?.length) {
    const fmtDate = (d) => {
      if (!d) return '';
      const dt = new Date(d);
      return Number.isNaN(dt.getTime()) ? '' : dt.toLocaleDateString('pt-BR');
    };
    root.append(section('Comentários', h('div', { class: 'docx-comments' }, ctx.docComments.map((c) =>
      h('button', { type: 'button', class: 'docx-comment-item', onClick: () => c.scrollTo?.() },
        h('div', { class: 'docx-comment-meta' },
          h('strong', null, c.author || 'Comentário'),
          c.date ? h('span', { class: 'muted' }, fmtDate(c.date)) : ''),
        h('div', { class: 'docx-comment-text' }, c.text))))));
  }

  if (kind === 'pptx' && ctx.pptxOutline?.length) {
    root.append(section('Slides', h('div', { class: 'outline' }, ctx.pptxOutline.map((o) =>
      h('button', { class: 'outline-item', onClick: () => ctx.scrollToSlide?.(o.index) }, o.text)))));
  }

  if (kind === 'markdown' && ctx.text != null) {
    const outline = outlineOf(ctx.text);
    if (outline.length) {
      root.append(section('Índice', h('div', { class: 'outline' }, outline.map((o) =>
        h('button', { class: 'outline-item', style: { paddingLeft: `${(o.level - 1) * 12 + 6}px` }, onClick: () => ctx.scrollToHeading?.(o.id) }, o.text)))));
    }
    if (!isExternalPath(path)) {
      const back = h('div', { class: 'insp-links' }, h('p', { class: 'muted small' }, 'Procurando…'));
      root.append(section('Referido em', back));
      api.vault.backlinks(path).then((links) => {
        clear(back);
        if (!links.length) back.append(h('p', { class: 'muted small' }, 'Nenhuma nota liga a esta.'));
        for (const l of links) back.append(h('button', { class: 'link-row', title: l, onClick: () => openFile(l) }, ico('link', 13), h('span', null, stripExt(baseName(l)))));
      }).catch(() => clear(back));
    }
  }
}

// ---------- Posição de leitura ----------
// Rolagens marcadas com data-scroll (além do corpo) e tempo de mídia; o PDF guarda a sua própria posição.
function positionKeeper(body, path, ctx) {
  let ready = false;
  const scrollers = () => [body, ...body.querySelectorAll('[data-scroll]')];
  const keyOf = (el) => (el === body ? 'body' : el.dataset.scroll);
  const media = () => body.querySelector('video, audio');
  const save = () => {
    if (!ready || ctx.pdf) return;
    const scroll = {};
    for (const el of scrollers()) if (el.scrollTop || el.scrollLeft) scroll[keyOf(el)] = [Math.round(el.scrollTop), Math.round(el.scrollLeft)];
    const pos = { scroll };
    const m = media();
    if (m?.currentTime) pos.time = m.currentTime;
    setPosition(path, pos);
  };
  const saveSoon = debounce(save, 400);
  body.addEventListener('scroll', saveSoon, { capture: true, passive: true });
  const apply = (scroll) => {
    for (const el of scrollers()) {
      const v = scroll?.[keyOf(el)];
      if (v) { el.scrollTop = v[0]; el.scrollLeft = v[1]; }
    }
  };
  return {
    // Chamado depois que o conteúdo carregou.
    restore() {
      ready = true;
      const pos = getPosition(path);
      if (!pos || ctx.pdf) return;
      apply(pos.scroll);
      // Imagens e fórmulas mudam a altura ao terminar de carregar: reaplica se o usuário ainda não rolou.
      const snapshot = JSON.stringify(scrollers().map((el) => el.scrollTop));
      setTimeout(() => { if (JSON.stringify(scrollers().map((el) => el.scrollTop)) === snapshot) apply(pos.scroll); }, 400);
      const m = media();
      if (m && pos.time) {
        const seek = () => { if (pos.time < m.duration - 1) m.currentTime = pos.time; };
        if (m.readyState >= 1) seek(); else m.addEventListener('loadedmetadata', seek, { once: true });
      }
    },
    save,
    pauseMedia() { media()?.pause(); },
  };
}

// ---------- Entrada ----------
// Retorna o controle da vista. O app mantém a vista viva enquanto a aba estiver aberta (só esconde/mostra),
// então trocar de aba não recarrega nada; `positionKeeper` cobre reinícios do app.
export function renderFile(container, path, inspectorRoot, opts = {}) {
  const name = baseName(path);
  const { kind } = kindOf(name);
  const ctx = { cleanup: [], text: null, actions: null, onText: () => {}, onDirty: () => pinTab(path), pdf: null, findBar: null, findProvider: null };
  const parts = isExternalPath(path) ? [baseName(dirName(path)) || 'Arquivo externo', name] : path.split('/');
  const crumbs = h('div', { class: 'crumbs' }, parts.map((p, i) => [
    i > 0 && ico('chevron-right', 11, 'crumb-sep'),
    h('span', { class: i === parts.length - 1 ? 'crumb current' : 'crumb' }, !isExternalPath(path) && i === 0 && parts.length > 1 ? subject(p).name : p),
  ]));
  const areaBtn = h('button', {
    type: 'button',
    class: 'icon-btn area-select-btn',
    'aria-pressed': 'false',
    title: 'Selecionar área com o cursor para a IA (⌥⌘S)',
    'aria-label': 'Selecionar área para a IA',
  }, ico('area-select', 15));
  const starBtn = h('button', { class: 'icon-btn', 'aria-label': 'Favorito', title: 'Marcar como favorito' });
  const paintStar = () => { clear(starBtn).append(ico(fileMeta(path).starred ? 'star-filled' : 'star', 15)); starBtn.classList.toggle('on', Boolean(fileMeta(path).starred)); };
  starBtn.addEventListener('click', () => { setFileMeta(path, { starred: !fileMeta(path).starred }); paintStar(); });
  paintStar();
  ctx.actions = h('div', { class: 'file-actions' }, areaBtn, starBtn,
    h('button', { class: 'icon-btn', title: 'Abrir no app padrão', 'aria-label': 'Abrir no app padrão', onClick: () => api.shell.open(path) }, ico('external', 15)),
    opts.onSplit && h('button', { class: 'icon-btn split-btn', title: 'Abrir ao lado (⇧⌘\\)', 'aria-label': 'Abrir ao lado', onClick: opts.onSplit }, ico('columns', 15)),
    opts.onClosePane && h('button', { class: 'icon-btn', title: 'Fechar painel (⇧⌘\\)', 'aria-label': 'Fechar painel ao lado', onClick: opts.onClosePane }, ico('x', 15)));
  const body = h('div', { class: 'file-body' });
  const stage = h('div', { class: 'file-stage' }, body);
  const view = h('div', { class: 'file-view' }, h('div', { class: 'file-bar' }, crumbs, ctx.actions), stage);
  view.dataset.path = path; // o assistente usa para saber de qual arquivo vem um texto selecionado (Citar)
  container.append(view);

  let info = null;
  let areaSelect = null;
  // O inspetor tem as seções (redesenhadas a cada mudança) e o assistente, que fica sempre o mesmo elemento.
  const inspTop = h('div', { class: 'insp-top' });
  const assistant = createAssistant({
    path,
    kind,
    ctx,
    collapsed: collapsedKeys().has('Assistente'),
    onToggle: (c) => setCollapsed('Assistente', c),
    onAreaClear: () => areaSelect?.clear(),
    onAreaRestrict: (on) => areaSelect?.setRestricted(on),
    onAreaClick: () => areaSelect?.reveal(),
    onBeforeSendArea: () => areaSelect?.refreshContext(),
  });
  inspectorRoot.append(inspTop, assistant.el);
  ctx.cleanup.push(() => assistant.dispose());

  areaSelect = createAreaSelector({
    stage,
    body,
    button: areaBtn,
    path,
    kind,
    ctx,
    onSelect: (sel) => {
      assistant.setArea(sel);
      if (sel) showInspector();
    },
    onRestrictChange: (on) => assistant.setAreaRestricted(on),
    onAsk: () => {
      showInspector();
      assistant.focus();
    },
  });
  ctx.cleanup.push(() => areaSelect.dispose());
  const paintInspector = () => renderInspector(inspTop, path, kind, info, ctx);
  ctx.repaintInspector = paintInspector;
  ctx.onText = debounce((t) => { ctx.text = t; paintInspector(); }, 250);
  const offChange = on('change', (what) => { if (['cards', 'quizzes', 'review'].includes(what)) paintInspector(); });
  ctx.cleanup.push(offChange, () => clear(inspectorRoot));

  let bodyFind = null;
  ctx.findBar = createFindBar({
    host: view,
    getProvider: (report) => (ctx.pdf ? ctx.pdf.findProvider(report)
      : ctx.findProvider ? ctx.findProvider(report)
      : (bodyFind ||= domProvider(() => body, report))),
  });
  ctx.cleanup.push(() => ctx.findBar.close());

  const position = positionKeeper(body, path, ctx);
  ctx.cleanup.push(() => position.save());

  let loaded = false;
  let pendingFind = null;

  (async () => {
    try {
      info = await api.vault.stat(path);
      touchFile(path);
      if (studyKind(path)) await studySetView(body, path, studyKind(path));
      else if (/\.zip$/i.test(name)) await zipView(body, path);
      else if (kind === 'markdown') await noteView(body, path, ctx);
      else if (kind === 'docx') await docxView(body, path, ctx);
      else if (kind === 'pptx') await pptxView(body, path, ctx);
      else if (kind === 'pdf') { ctx.pdf = pdfView(body, path, ctx); ctx.cleanup.push(() => ctx.pdf.cleanup()); await ctx.pdf.ready; }
      else if (kind === 'image') body.append(h('div', { class: 'media-view' }, h('img', { src: vaultUrl(path), alt: name })));
      else if (kind === 'video') body.append(h('div', { class: 'media-view' }, h('video', { src: vaultUrl(path), controls: true })));
      else if (kind === 'audio') body.append(h('div', { class: 'media-view' }, h('audio', { src: vaultUrl(path), controls: true })));
      else if (kind === 'typst') await typstView(body, path, ctx);
      else if (kind === 'notebook') await notebookView(body, path, ctx);
      else if (kind === 'code' || kind === 'text') await textView(body, path, kind);
      else externalView(body, path, kind);
      loaded = true;
      assistant?.ready();
      if (pendingFind) {
        const hit = pendingFind;
        pendingFind = null;
        requestAnimationFrame(() => ctx.findBar.openQuery(hit.q, hit.opts));
      } else {
        position.restore();
      }
    } catch (err) {
      body.classList.remove('flush');
      clear(body).append(emptyState('alert', 'Não foi possível abrir', err.message,
        h('button', { class: 'btn', onClick: () => api.shell.reveal(path) }, 'Mostrar no Finder')));
    }
    paintInspector();
  })();

  return {
    cleanup: () => ctx.cleanup.forEach((fn) => { try { fn(); } catch (err) { console.error(err); } }),
    onExternalChange: () => ctx.onExternalChange?.(),
    toggleEdit: () => ctx.toggleEdit?.(),
    toggleAreaSelect: () => areaSelect.toggleMode(),
    toggleThumbs: () => (ctx.pdf?.toggleThumbs?.() ?? ctx.toggleThumbs?.()),
    zoom: (dir) => ctx.pdf?.zoom?.(dir),
    find: (kind) => ctx.findBar.command(kind),
    findQuery: (q, opts = {}) => {
      if (loaded) requestAnimationFrame(() => ctx.findBar.openQuery(q, opts));
      else pendingFind = { q, opts };
    },
    focusAssistant: () => assistant?.focus?.(),
    onHide: () => { areaSelect.onHide(); position.save(); position.pauseMedia(); ctx.findBar.suspend(); },
    onShow: () => { areaSelect.onShow(); ctx.findBar.resume(); },
  };
}
