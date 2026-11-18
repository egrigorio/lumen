// Vista de arquivo: leitor/editor de notas Markdown, PDF, imagens, vídeo, código, notebooks — e o inspetor lateral.
import { h, clear, ico, toast, debounce, segmented, emptyState, baseName, dirName, stripExt, vaultUrl, formatDuration, relativeTime, esc } from './dom.js';
import { state, on, subject, subjectOf, fileMeta, setFileMeta, touchFile, syncNoteCards, noteHasSyncedCards, dueCards } from './state.js';
import { openFile, openView, ui } from './router.js';
import { kindOf, formatBytes } from './lib/filetypes.js';
import { renderNotebook } from './lib/ipynb.js';
import { parseCards } from './lib/cards-parser.js';
import { renderMarkdown, outlineOf, highlight, sanitize } from './md.js';
import { openGenerate } from './generate.js';
import { zipView, studySetView } from './viewer-extra.js';
import { studyKind } from './studyfiles.js';
import { pdfView } from './pdf.js';
import { docxView } from './docx-editor.js';
import { createFindBar, domProvider, textareaProvider } from './find.js';
import { getPosition, setPosition } from './positions.js';

const api = window.lumen;
const GENERATABLE = ['markdown', 'pdf', 'text', 'code', 'notebook', 'docx'];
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
  let mode = localStorage.getItem('lumen.noteMode') || 'read';
  const status = h('span', { class: 'save-state muted' });
  const textarea = h('textarea', { class: 'editor', 'data-scroll': 'editor', spellcheck: true, placeholder: 'Escreva em Markdown…\n\nFlashcards: "Pergunta :: Resposta", blocos "Q: … / A: …" ou ==destaques== para lacunas.' });
  const preview = h('article', { class: 'md preview', 'data-scroll': 'preview' });
  const wrap = h('div', { class: 'note-wrap', 'data-scroll': 'wrap' });
  bindContentLinks(preview, path);

  const renderPreview = () => { preview.innerHTML = renderMarkdown(text, { path }); ctx.onText(text); };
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
  const modeControl = segmented([
    { value: 'read', label: 'Ler', icon: 'eye' },
    { value: 'edit', label: 'Editar', icon: 'edit' },
    { value: 'split', label: 'Dividido', icon: 'columns' },
  ], mode, (v) => { mode = v; localStorage.setItem('lumen.noteMode', v); applyMode(); });
  ctx.actions.prepend(status, modeControl);
  ctx.toggleEdit = () => { mode = mode === 'read' ? 'edit' : 'read'; modeControl.setValue(mode); localStorage.setItem('lumen.noteMode', mode); applyMode(); };

  const replaceSelection = (before, after = before) => {
    const { selectionStart: s, selectionEnd: e, value } = textarea;
    textarea.setRangeText(before + value.slice(s, e) + after, s, e, 'select');
    textarea.selectionStart = s + before.length;
    textarea.selectionEnd = e + before.length;
    textarea.dispatchEvent(new Event('input'));
  };
  textarea.addEventListener('input', () => {
    text = textarea.value;
    ctx.onText(text);
    status.textContent = 'Não salvo';
    save();
    if (mode === 'split') renderPreviewSoon();
  });
  textarea.addEventListener('keydown', (e) => {
    if (e.key === 'Tab') { e.preventDefault(); replaceSelection('  ', ''); }
    else if (e.metaKey && e.key === 'b') { e.preventDefault(); replaceSelection('**'); }
    else if (e.metaKey && e.key === 'i') { e.preventDefault(); replaceSelection('*'); }
    else if (e.metaKey && e.key === 's') { e.preventDefault(); save.flush(); }
    else if (e.key === 'Enter' && !e.shiftKey && !e.metaKey && !e.isComposing) {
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
    textarea.readOnly = res.truncated;
    status.textContent = res.truncated ? 'Arquivo grande: somente leitura' : '';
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
  ctx.scrollToHeading = (id) => {
    if (mode === 'edit') { mode = 'read'; modeControl.setValue(mode); applyMode(); }
    preview.querySelector(`#${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  body.append(wrap);
  return loadText();
}

async function textView(body, path, kind) {
  const res = await api.vault.readText(path);
  const lang = kindOf(baseName(path)).lang;
  const code = h('code', { class: 'hljs', html: kind === 'code' || lang ? highlight(res.text, lang) : esc(res.text) });
  body.append(h('pre', { class: 'code-view' }, code),
    res.truncated && h('p', { class: 'muted center' }, 'Arquivo grande: mostrando apenas o início.'));
}

async function notebookView(body, path) {
  const res = await api.vault.readText(path);
  let nb = null;
  try { nb = JSON.parse(res.text); } catch {}
  const html = renderNotebook(nb, { renderMarkdown: (src) => renderMarkdown(src, { path }), highlight });
  body.append(h('article', { class: 'md notebook', html: sanitize(html) }));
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

function section(title, ...content) {
  return h('section', { class: 'insp-section' }, h('h3', { class: 'insp-title' }, title), content);
}

function renderInspector(root, path, kind, info, ctx) {
  clear(root);
  const meta = fileMeta(path);
  const sid = subjectOf(path);
  const cards = state.data.cards.filter((c) => c.source === path);
  const due = cards.filter((c) => dueCards().includes(c)).length;
  const quizzes = state.data.quizzes.filter((q) => q.source === path);
  const detected = kind === 'markdown' && ctx.text != null ? parseCards(ctx.text).length : 0;
  const synced = noteHasSyncedCards(path);

  root.append(section('Estudo',
    h('div', { class: 'insp-field' }, h('span', { class: 'muted' }, 'Estado'),
      segmented(STATUS, meta.status || 'none', (v) => setFileMeta(path, { status: v }))),
    h('div', { class: 'insp-field' }, h('span', { class: 'muted' }, 'Confiança'),
      stars(meta.confidence, (v) => setFileMeta(path, { confidence: v }))),
    h('dl', { class: 'insp-list' },
      h('dt', null, 'Tempo de estudo'), h('dd', null, meta.seconds ? formatDuration(meta.seconds) : '—'),
      sid && h('dt', null, 'Cadeira'), sid && h('dd', null, `${subject(sid).emoji} ${subject(sid).name}`),
      info && h('dt', null, 'Tamanho'), info && h('dd', null, formatBytes(info.size)),
      info && h('dt', null, 'Modificado'), info && h('dd', null, relativeTime(info.mtime)))));

  const cardBits = [];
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
  if (GENERATABLE.includes(kind) && !studyKind(path)) {
    cardBits.push(h('button', { class: 'btn small', onClick: () => openGenerate({ path, kind: 'cards' }) }, ico('sparkles', 12), 'Gerar flashcards'));
    cardBits.push(h('button', { class: 'btn small', onClick: () => openGenerate({ path, kind: 'quiz' }) }, ico('quiz', 12), 'Gerar quiz'));
    cardBits.push(h('button', { class: 'btn small', onClick: () => openGenerate({ path, kind: 'summary' }) }, ico('file-text', 12), 'Gerar resumo'));
    cardBits.push(h('button', { class: 'btn small', onClick: () => openGenerate({ path, kind: 'ask' }) }, ico('brain', 12), 'Perguntar ao agy'));
  }
  if (cardBits.length) root.append(section('Flashcards, quizzes e resumos', h('div', { class: 'insp-actions' }, cardBits),
    quizzes.length > 0 && h('div', { class: 'insp-links' }, quizzes.map((q) =>
      h('button', { class: 'link-row', onClick: () => openView('quiz-run', { id: q.id }) }, ico('quiz', 13), h('span', null, q.title))))));

  if (ctx.pdf) root.append(...ctx.pdf.inspectorSections(section));

  if (kind === 'docx' && ctx.docOutline?.length) {
    root.append(section('Índice', h('div', { class: 'outline' }, ctx.docOutline.map((o) =>
      h('button', { class: 'outline-item', style: { paddingLeft: `${(o.level - 1) * 12 + 6}px` }, onClick: () => ctx.scrollToHeading?.(o.el) }, o.text)))));
  }

  if (kind === 'markdown' && ctx.text != null) {
    const outline = outlineOf(ctx.text);
    if (outline.length) {
      root.append(section('Índice', h('div', { class: 'outline' }, outline.map((o) =>
        h('button', { class: 'outline-item', style: { paddingLeft: `${(o.level - 1) * 12 + 6}px` }, onClick: () => ctx.scrollToHeading?.(o.id) }, o.text)))));
    }
    const back = h('div', { class: 'insp-links' }, h('p', { class: 'muted small' }, 'Procurando…'));
    root.append(section('Referido em', back));
    api.vault.backlinks(path).then((links) => {
      clear(back);
      if (!links.length) back.append(h('p', { class: 'muted small' }, 'Nenhuma nota liga a esta.'));
      for (const l of links) back.append(h('button', { class: 'link-row', title: l, onClick: () => openFile(l) }, ico('link', 13), h('span', null, stripExt(baseName(l)))));
    }).catch(() => clear(back));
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
  const ctx = { cleanup: [], text: null, actions: null, onText: () => {}, pdf: null, findBar: null, findProvider: null };
  const parts = path.split('/');
  const crumbs = h('div', { class: 'crumbs' }, parts.map((p, i) => [
    i > 0 && ico('chevron-right', 11, 'crumb-sep'),
    h('span', { class: i === parts.length - 1 ? 'crumb current' : 'crumb' }, i === 0 && parts.length > 1 ? subject(p).name : p),
  ]));
  const starBtn = h('button', { class: 'icon-btn', 'aria-label': 'Favorito', title: 'Marcar como favorito' });
  const paintStar = () => { clear(starBtn).append(ico(fileMeta(path).starred ? 'star-filled' : 'star', 15)); starBtn.classList.toggle('on', Boolean(fileMeta(path).starred)); };
  starBtn.addEventListener('click', () => { setFileMeta(path, { starred: !fileMeta(path).starred }); paintStar(); });
  paintStar();
  ctx.actions = h('div', { class: 'file-actions' }, starBtn,
    h('button', { class: 'icon-btn', title: 'Abrir no app padrão', 'aria-label': 'Abrir no app padrão', onClick: () => api.shell.open(path) }, ico('external', 15)),
    opts.onSplit && h('button', { class: 'icon-btn split-btn', title: 'Abrir ao lado (⇧⌘\\)', 'aria-label': 'Abrir ao lado', onClick: opts.onSplit }, ico('columns', 15)),
    opts.onClosePane && h('button', { class: 'icon-btn', title: 'Fechar painel (⇧⌘\\)', 'aria-label': 'Fechar painel ao lado', onClick: opts.onClosePane }, ico('x', 15)));
  const body = h('div', { class: 'file-body' });
  const view = h('div', { class: 'file-view' }, h('div', { class: 'file-bar' }, crumbs, ctx.actions), body);
  container.append(view);

  let info = null;
  const paintInspector = () => renderInspector(inspectorRoot, path, kind, info, ctx);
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

  (async () => {
    try {
      info = await api.vault.stat(path);
      touchFile(path);
      if (studyKind(path)) await studySetView(body, path, studyKind(path));
      else if (/\.zip$/i.test(name)) await zipView(body, path);
      else if (kind === 'markdown') await noteView(body, path, ctx);
      else if (kind === 'docx') await docxView(body, path, ctx);
      else if (kind === 'pdf') { ctx.pdf = pdfView(body, path, ctx); ctx.cleanup.push(() => ctx.pdf.cleanup()); await ctx.pdf.ready; }
      else if (kind === 'image') body.append(h('div', { class: 'media-view' }, h('img', { src: vaultUrl(path), alt: name })));
      else if (kind === 'video') body.append(h('div', { class: 'media-view' }, h('video', { src: vaultUrl(path), controls: true })));
      else if (kind === 'audio') body.append(h('div', { class: 'media-view' }, h('audio', { src: vaultUrl(path), controls: true })));
      else if (kind === 'notebook') await notebookView(body, path);
      else if (kind === 'code' || kind === 'text') await textView(body, path, kind);
      else externalView(body, path, kind);
      position.restore();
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
    toggleThumbs: () => ctx.pdf?.toggleThumbs(),
    find: (kind) => ctx.findBar.command(kind),
    onHide: () => { position.save(); position.pauseMedia(); ctx.findBar.suspend(); },
    onShow: () => { ctx.findBar.resume(); },
  };
}
