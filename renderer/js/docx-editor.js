// Editor de documentos do Word (.docx), no estilo Google Docs: página branca, barra de formatação e
// salvamento automático. O main converte .docx → HTML (main/docx.js) e grava a partir do modelo de
// blocos que `serialize` monta aqui. A edição usa contenteditable + execCommand (o Chromium ainda o
// implementa e ele mantém desfazer/refazer nativos).
import { h, clear, ico, toast, debounce, modal, promptDialog, baseName, zipUrl, isExternalPath, isModKey } from './dom.js';
import { fileMeta, setFileMeta } from './state.js';
import { openFile } from './router.js';
import { domProvider } from './find.js';
import DOMPurify from '/node_modules/dompurify/dist/purify.es.mjs';
import katex from '/node_modules/katex/dist/katex.mjs';
import { docxToHtml, deobfuscateFont, fontStack } from './lib/docx-read.js';
import { rectsIntersect, formatRangeLabel, validateDocxOpInZone } from './lib/area-zone.js';
import { renderMarkdown } from './md.js';

function sanitizeDocxHtml(html) {
  const clean = DOMPurify.sanitize(html || '', {
    ADD_ATTR: ['data-latex', 'data-omml', 'data-display', 'data-fn-id', 'data-comment-id', 'contenteditable'],
    FORBID_TAGS: ['style', 'script', 'form', 'input', 'button', 'iframe', 'object', 'embed'],
  });
  const tpl = document.createElement('template');
  tpl.innerHTML = clean;
  for (const el of tpl.content.querySelectorAll('.docx-math[data-latex]')) {
    const tex = el.dataset.latex || el.textContent || '';
    const displayMode = el.dataset.display === '1';
    try {
      el.innerHTML = katex.renderToString(tex, { displayMode, throwOnError: false, output: 'html' });
    } catch {
      el.textContent = tex;
    }
  }
  return tpl.innerHTML;
}

const api = window.lumen;

// Acesso às partes do .docx pelo protocolo lumen://zip (ver main/main.js).
function zipIo(path) {
  const parser = new DOMParser();
  return {
    readText: async (entry) => { const r = await fetch(zipUrl(path, entry)); return r.ok ? r.text() : null; },
    readDataUrl: async (entry) => {
      const r = await fetch(zipUrl(path, entry));
      if (!r.ok) return null;
      const blob = await r.blob();
      const type = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp' }[entry.split('.').pop().toLowerCase()];
      return new Promise((resolve) => { const fr = new FileReader(); fr.onload = () => resolve(fr.result); fr.onerror = () => resolve(null); fr.readAsDataURL(type ? blob.slice(0, blob.size, type) : blob); });
    },
    parseXml: (text) => parser.parseFromString(text, 'application/xml'),
  };
}

// Fontes embutidas no documento (ex.: exportados do Google Docs) são registradas uma vez por sessão.
const loadedFonts = new Set();
const fontData = new Map(); // família → [{ weight, style, url }] (para o PDF exportado)
const bytesToDataUrl = (bytes, type) => new Promise((resolve) => {
  const fr = new FileReader();
  fr.onload = () => resolve(fr.result);
  fr.readAsDataURL(new Blob([bytes], { type }));
});
async function registerFonts(path, fonts) {
  await Promise.all(fonts.map(async (f) => {
    const id = `${f.family}|${f.weight}|${f.style}`;
    if (loadedFonts.has(id)) return;
    try {
      const r = await fetch(zipUrl(path, f.part));
      if (!r.ok) return;
      const bytes = deobfuscateFont(new Uint8Array(await r.arrayBuffer()), f.key);
      const face = new FontFace(f.family, bytes, { weight: String(f.weight), style: f.style });
      await face.load();
      document.fonts.add(face);
      loadedFonts.add(id);
      if (!fontData.has(f.family)) fontData.set(f.family, []);
      fontData.get(f.family).push({ weight: f.weight, style: f.style, url: await bytesToDataUrl(bytes, 'font/ttf') });
    } catch {}
  }));
}

const FONTS = ['Arial', 'Calibri', 'Cambria', 'Courier New', 'Georgia', 'Helvetica', 'Times New Roman', 'Verdana'];
const STYLES = [
  { value: 'p', label: 'Texto normal' },
  { value: 'title', label: 'Título' },
  { value: 'subtitle', label: 'Subtítulo' },
  { value: 'h1', label: 'Título 1' },
  { value: 'h2', label: 'Título 2' },
  { value: 'h3', label: 'Título 3' },
  { value: 'h4', label: 'Título 4' },
];
const TEXT_COLORS = [
  '#000000', '#434343', '#666666', '#999999', '#b7b7b7', '#d9d9d9', '#ffffff',
  '#980000', '#ff0000', '#ff9900', '#ffff00', '#00ff00', '#00ffff', '#4a86e8', '#0000ff', '#9900ff', '#ff00ff',
  '#cc4125', '#e06666', '#f6b26b', '#ffd966', '#93c47d', '#76a5af', '#6d9eeb', '#6fa8dc', '#8e7cc3', '#c27ba0',
  '#a61c00', '#cc0000', '#e69138', '#f1c232', '#6aa84f', '#45818e', '#3c78d8', '#3d85c6', '#674ea7', '#a64d79',
];
// O realce do Word só aceita estas cores (nome → CSS); ver main/docx.js.
const HIGHLIGHTS = [
  ['yellow', '#ffff00'], ['green', '#00ff00'], ['cyan', '#00ffff'], ['magenta', '#ff00ff'], ['blue', '#0000ff'], ['red', '#ff0000'],
  ['lightGray', '#c0c0c0'], ['darkYellow', '#808000'], ['darkGreen', '#008000'], ['darkCyan', '#008080'], ['darkBlue', '#000080'],
  ['darkMagenta', '#800080'], ['darkRed', '#800000'], ['darkGray', '#808080'],
];
const BLOCK_TAGS = new Set(['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI', 'UL', 'OL', 'TABLE', 'BLOCKQUOTE', 'PRE', 'HR', 'SECTION', 'ARTICLE', 'HEADER', 'FOOTER', 'FIGURE', 'TBODY', 'THEAD', 'TR', 'TD', 'TH']);
const TEXT_BLOCKS = 'p, h1, h2, h3, h4, h5, h6, li, div, blockquote, pre';
const INDENT_STEP = 48; // px (0,5 pol.)

// ---------- Utilidades de cor e medida ----------
function toHex(css) {
  if (!css) return null;
  const s = String(css).trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(s)) return s;
  if (/^#[0-9a-f]{3}$/.test(s)) return `#${[...s.slice(1)].map((c) => c + c).join('')}`;
  const m = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([\d.]+))?\s*\)$/.exec(s);
  if (!m) return null;
  if (m[4] != null && Number(m[4]) === 0) return null;
  return `#${[m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, '0')).join('')}`;
}
function toPt(css) {
  const m = /^([\d.]+)(px|pt)$/.exec(String(css || '').trim());
  if (!m) return null;
  return m[2] === 'pt' ? Number(m[1]) : Math.round(Number(m[1]) * 0.75 * 2) / 2;
}
const firstFamily = (css) => String(css || '').split(',')[0].trim().replace(/^["']|["']$/g, '') || null;
const FONT_SIZE_ATTR = { 1: 7.5, 2: 10, 3: 12, 4: 13.5, 5: 18, 6: 24, 7: 36 };

// ---------- Serialização: DOM do editor → modelo de blocos (formato em main/docx.js) ----------
// Gravações em andamento: o rename espera por elas para não recriar o nome antigo.
export const pendingDocxSaves = new Set();

export function serialize(root, opts = {}) {
  const blocks = [];
  let listSeq = 0;

  function inline(node, fmt, runs) {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.data.replace(/[\n\r]+/g, ' ');
      if (text) runs.push({ text, ...fmt });
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node;
    const tag = el.tagName;
    if (tag === 'BR') { runs.push({ type: 'break' }); return; }
    if (el.classList?.contains('docx-math')) {
      runs.push({ type: 'math', latex: el.dataset.latex || '', omml: el.dataset.omml || '', display: el.dataset.display === '1' });
      return;
    }
    if (el.classList?.contains('docx-fn-ref')) {
      if (el.dataset.fnId) runs.push({ type: 'footnoteRef', id: el.dataset.fnId });
      return;
    }
    if (el.classList?.contains('docx-comment-start')) {
      if (el.dataset.commentId != null) runs.push({ type: 'commentStart', id: el.dataset.commentId });
      return;
    }
    if (el.classList?.contains('docx-comment-end')) {
      if (el.dataset.commentId != null) runs.push({ type: 'commentEnd', id: el.dataset.commentId });
      return;
    }
    if (el.classList?.contains('docx-comment-ref')) {
      if (el.dataset.commentId != null) runs.push({ type: 'commentRef', id: el.dataset.commentId });
      return;
    }
    if (tag === 'IMG') {
      const m = /^data:(image\/[\w+.-]+);base64,(.+)$/.exec(el.getAttribute('src') || '');
      if (!m) return;
      let w = parseFloat(el.style.width) || el.width || Number(el.getAttribute('width')) || el.naturalWidth || 200;
      let ht = parseFloat(el.style.height) || el.height || Number(el.getAttribute('height')) || el.naturalHeight || 200;
      if (w > 624) { ht = (ht * 624) / w; w = 624; }
      runs.push({ type: 'image', mime: m[1], data: m[2], width: Math.round(w), height: Math.round(ht) });
      return;
    }
    const f = { ...fmt };
    if (tag === 'B' || tag === 'STRONG') f.bold = true;
    if (tag === 'I' || tag === 'EM') f.italic = true;
    if (tag === 'U' || tag === 'INS') f.underline = true;
    if (tag === 'S' || tag === 'STRIKE' || tag === 'DEL') f.strike = true;
    if (tag === 'SUP') f.sup = true;
    if (tag === 'SUB') f.sub = true;
    if (tag === 'MARK') f.background = '#ffff00';
    if (tag === 'A' && el.getAttribute('href')) f.link = el.getAttribute('href');
    if (tag === 'FONT') {
      if (el.getAttribute('color')) f.color = toHex(el.getAttribute('color')) || f.color;
      if (el.getAttribute('face')) f.font = firstFamily(el.getAttribute('face'));
      if (el.getAttribute('size')) f.size = FONT_SIZE_ATTR[el.getAttribute('size')] || f.size;
    }
    const st = el.style;
    if (st.fontWeight) f.bold = st.fontWeight === 'bold' || Number(st.fontWeight) >= 600;
    if (st.fontStyle) f.italic = st.fontStyle === 'italic';
    const deco = `${st.textDecoration} ${st.textDecorationLine}`;
    if (deco.includes('underline')) f.underline = true;
    if (deco.includes('line-through')) f.strike = true;
    if (st.color) f.color = toHex(st.color) || f.color;
    if (st.backgroundColor) { const bg = toHex(st.backgroundColor); if (bg && bg !== '#ffffff') f.background = bg; else delete f.background; }
    if (st.fontFamily) f.font = firstFamily(st.fontFamily);
    if (st.fontSize) f.size = toPt(st.fontSize) || f.size;
    if (st.verticalAlign === 'super') f.sup = true;
    if (st.verticalAlign === 'sub') f.sub = true;
    for (const c of el.childNodes) {
      if (c.nodeType === Node.ELEMENT_NODE && BLOCK_TAGS.has(c.tagName)) continue; // bloco dentro de inline: raro, ignorado
      inline(c, f, runs);
    }
  }

  // Formatação de caractere herdada do bloco (o leitor põe no bloco a que vem do estilo do parágrafo).
  function blockFmt(el) {
    const st = el.style;
    const f = {};
    if (!st) return f;
    if (st.fontFamily) f.font = firstFamily(st.fontFamily);
    if (st.fontSize) f.size = toPt(st.fontSize) || undefined;
    if (st.color) f.color = toHex(st.color) || undefined;
    if (st.fontWeight) f.bold = st.fontWeight === 'bold' || Number(st.fontWeight) >= 600;
    if (st.fontStyle) f.italic = st.fontStyle === 'italic';
    if (st.textTransform === 'uppercase') f.caps = true;
    for (const k of Object.keys(f)) if (f[k] === undefined) delete f[k];
    return f;
  }

  function paragraphFor(el, ctx) {
    const tag = el.tagName;
    const st = el.style || {};
    const b = { type: 'paragraph', runs: [], base: { ...(ctx.base || {}), ...blockFmt(el) } };
    if (/^H[1-6]$/.test(tag)) b.style = el.classList.contains('doc-title') ? 'title' : tag.toLowerCase();
    else if (el.classList?.contains('doc-subtitle')) b.style = 'subtitle';
    const align = (st.textAlign || el.getAttribute?.('align') || '').toLowerCase();
    b.align = { start: 'left', end: 'right', center: 'center', right: 'right', justify: 'justify', left: 'left' }[align];
    if (ctx.list) b.list = ctx.list;
    else {
      const ml = parseFloat(st.marginLeft) || (tag === 'BLOCKQUOTE' ? INDENT_STEP : 0);
      if (ml > 0) b.indent = ml;
      const ti = parseFloat(st.textIndent);
      if (ti) b.firstLine = ti;
    }
    const mr = parseFloat(st.marginRight);
    if (mr > 0) b.right = mr;
    const pt = parseFloat(st.paddingTop);
    const pb = parseFloat(st.paddingBottom);
    if (pt > 0) b.before = pt;
    if (pb > 0) b.after = pb;
    if (st.lineHeight) {
      const m = /^([\d.]+)(pt|px)?$/.exec(st.lineHeight);
      if (m && !m[2]) b.line = { multiple: Math.round((Number(m[1]) / 1.15) * 100) / 100 };
      else if (m) b.line = { exact: m[2] === 'pt' ? Number(m[1]) : Number(m[1]) * 0.75 };
    }
    const bg = toHex(st.backgroundColor);
    if (bg && bg !== '#ffffff') b.shade = bg;
    return b;
  }

  // Borda de uma célula a partir do estilo inline (o leitor sempre escreve as quatro).
  function cellBorder(td, side) {
    const st = td.style;
    const w = st[`border${side}Width`];
    const style = st[`border${side}Style`];
    if (!style) return undefined;
    if (style === 'none' || style === 'hidden' || !parseFloat(w)) return null;
    return { width: parseFloat(w), style, color: toHex(st[`border${side}Color`]) || '#000000' };
  }

  function finish(b, out) {
    while (b.runs.length && b.runs[b.runs.length - 1].type === 'break') b.runs.pop(); // <br> de preenchimento do Chromium
    // Parágrafo vazio guarda o tamanho da fonte (define a altura da linha).
    if (!b.runs.length && b.base.size) b.runs.push({ text: '', ...b.base });
    delete b.base;
    out.push(b);
  }

  function walkList(list, level, id, out, base) {
    const kind = list.tagName === 'OL' ? 'number' : 'bullet';
    const format = list.style.listStyleType || undefined;
    const start = list.tagName === 'OL' && list.hasAttribute('start') ? Number(list.getAttribute('start')) || 1 : undefined;
    for (const child of list.children) {
      if (child.tagName === 'LI') walkContainer(child, out, { list: { kind, level, id, format, start }, base });
      else if (child.tagName === 'UL' || child.tagName === 'OL') walkList(child, level + 1, id, out, base);
    }
  }

  function walkBlock(el, out, ctx) {
    const tag = el.tagName;
    if (tag === 'UL' || tag === 'OL') {
      if (ctx.list) walkList(el, ctx.list.level + 1, ctx.list.id, out, ctx.base);
      else walkList(el, 0, ++listSeq, out, ctx.base);
    } else if (tag === 'TABLE') {
      const cols = [...el.querySelectorAll(':scope > colgroup > col')].map((c) => parseFloat(c.style.width) || c.getBoundingClientRect().width);
      const firstRow = el.rows[0];
      const columns = cols.length ? cols : firstRow ? [...firstRow.cells].map((td) => td.getBoundingClientRect().width) : [];
      const first = el.rows[0]?.cells[0];
      const margins = first?.style.paddingLeft ? {
        top: parseFloat(first.style.paddingTop) || 0, right: parseFloat(first.style.paddingRight) || 0,
        bottom: parseFloat(first.style.paddingBottom) || 0, left: parseFloat(first.style.paddingLeft) || 0,
      } : undefined;
      const rows = [...el.rows].map((tr) => ({
        height: parseFloat(tr.style.height) || undefined,
        cells: [...tr.cells].map((td) => {
          const inner = [];
          walkContainer(td, inner, { base: ctx.base }, true);
          const borders = { top: cellBorder(td, 'Top'), right: cellBorder(td, 'Right'), bottom: cellBorder(td, 'Bottom'), left: cellBorder(td, 'Left') };
          const bg = toHex(td.style.backgroundColor);
          return {
            blocks: inner, colspan: td.colSpan, rowspan: td.rowSpan,
            borders: Object.values(borders).some((v) => v !== undefined) ? borders : undefined,
            shade: bg && bg !== '#ffffff' ? bg : undefined,
            valign: td.style.verticalAlign || undefined,
          };
        }),
      }));
      out.push({ type: 'table', rows, columns, margins });
    } else if (tag === 'HR') {
      if (el.classList.contains('page-break')) out.push({ type: 'pagebreak' });
    } else if (el.classList?.contains('docx-textbox')) {
      const inner = [];
      walkContainer(el, inner, { base: ctx.base });
      out.push({ type: 'textbox', blocks: inner });
    } else walkContainer(el, out, ctx);
  }

  // Conteúdo solto (inline) de um elemento vira um parágrafo com os atributos dele; filhos de bloco
  // são tratados à parte. `cell` = célula de tabela (o próprio td não dá atributos ao parágrafo).
  function walkContainer(el, out, ctx, cell = false) {
    let cur = null;
    const flush = () => { if (cur) { finish(cur, out); cur = null; } };
    for (const child of el.childNodes) {
      if (child.nodeType === Node.ELEMENT_NODE && BLOCK_TAGS.has(child.tagName)) {
        flush();
        walkBlock(child, out, child.tagName === 'LI' ? ctx : { list: ctx.list, base: ctx.base });
        continue;
      }
      if (!cur && child.nodeType === Node.TEXT_NODE && !child.data.trim()) continue;
      cur ||= paragraphFor(el === root || cell ? document.createElement('p') : el, ctx);
      inline(child, cur.base, cur.runs);
    }
    flush();
  }

  walkContainer(root, blocks, { base: opts.base || {} });
  return { blocks };
}

// ---------- Popovers da barra ----------
function popover(anchor, content, onClose) {
  document.querySelectorAll('.docx-pop').forEach((p) => p.remove());
  const pop = h('div', { class: 'docx-pop', onMousedown: (e) => { if (!e.target.closest('input')) e.preventDefault(); } }, content);
  document.body.append(pop);
  const r = anchor.getBoundingClientRect();
  const pr = pop.getBoundingClientRect();
  pop.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - pr.width - 8))}px`;
  pop.style.top = `${r.bottom + 4}px`;
  const close = () => {
    pop.remove();
    document.removeEventListener('mousedown', outside, true);
    document.removeEventListener('keydown', esc, true);
    onClose?.();
  };
  const outside = (e) => { if (!pop.contains(e.target) && !anchor.contains(e.target)) close(); };
  const esc = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  setTimeout(() => {
    document.addEventListener('mousedown', outside, true);
    document.addEventListener('keydown', esc, true);
  }, 0);
  return { close, el: pop };
}

// ---------- Vista ----------
export function docxView(body, path, ctx) {
  let mtime = 0;
  let dirty = false;
  let saving = null;
  let savedRange = null;
  let approval = null; // promessa do diálogo "editar original/cópia" em andamento
  const status = h('span', { class: 'save-state muted' });
  const readOnly = isExternalPath(path);
  const headerEl = h('div', { class: 'docx-header', contenteditable: readOnly ? 'false' : 'true', spellcheck: readOnly ? 'false' : 'true', 'data-placeholder': 'Cabeçalho', 'aria-label': 'Cabeçalho do documento' });
  const page = h('div', { class: 'docx-page', contenteditable: readOnly ? 'false' : 'true', spellcheck: readOnly ? 'false' : 'true', role: 'textbox', 'aria-multiline': 'true', 'aria-label': `Documento ${baseName(path)}` });
  const footnotesEl = h('section', { class: 'docx-footnotes', hidden: true, 'aria-label': 'Notas de rodapé' });
  const footerEl = h('div', { class: 'docx-footer', contenteditable: readOnly ? 'false' : 'true', spellcheck: readOnly ? 'false' : 'true', 'data-placeholder': 'Rodapé', 'aria-label': 'Rodapé do documento' });
  const resizer = h('div', { class: 'docx-img-resizer', hidden: true },
    ...['nw', 'ne', 'sw', 'se'].map((dir) => h('div', { class: `docx-img-handle h-${dir}`, 'data-dir': dir })));
  const sheet = h('div', { class: 'docx-sheet' }, headerEl, page, footnotesEl, footerEl, resizer);
  const canvas = h('div', { class: 'docx-canvas', 'data-scroll': 'docx' }, sheet);
  const words = h('span', { class: 'docx-words muted' });
  const toolbar = h('div', { class: 'docx-toolbar', role: 'toolbar', 'aria-label': 'Formatação' });
  const wrap = h('div', { class: 'docx-wrap' }, toolbar, canvas, h('div', { class: 'docx-foot' }, words));
  body.classList.add('flush');
  body.append(wrap);
  ctx.actions.prepend(status);

  const approved = () => Boolean(fileMeta(path).docxEdit);

  // ----- Seleção -----
  const inEditor = (node) => node && (page.contains(node) || headerEl.contains(node) || footerEl.contains(node) || footnotesEl.contains(node));
  const activeEditableHost = () => {
    const n = savedRange?.startContainer;
    if (n && headerEl.contains(n)) return headerEl;
    if (n && footerEl.contains(n)) return footerEl;
    if (n && footnotesEl.contains(n)) {
      const el = n.nodeType === Node.ELEMENT_NODE ? n : n.parentElement;
      return el?.closest('.docx-fn-body') || page;
    }
    return page;
  };
  document.addEventListener('selectionchange', onSelection);
  ctx.cleanup.push(() => document.removeEventListener('selectionchange', onSelection));
  function onSelection() {
    const sel = document.getSelection();
    if (!sel.rangeCount || !inEditor(sel.anchorNode)) return;
    savedRange = sel.getRangeAt(0).cloneRange();
    refreshToolbar();
  }
  const restoreSelection = () => {
    const host = activeEditableHost();
    if (document.activeElement !== host) host.focus({ preventScroll: true });
    if (savedRange) {
      const sel = document.getSelection();
      sel.removeAllRanges();
      sel.addRange(savedRange);
    }
  };
  const selectedBlocks = () => {
    const sel = document.getSelection();
    if (!sel.rangeCount) return [];
    const range = sel.getRangeAt(0);
    const host = activeEditableHost();
    const all = [...host.querySelectorAll(TEXT_BLOCKS)].filter((b) => !b.querySelector(TEXT_BLOCKS) || b.tagName === 'LI');
    const hit = all.filter((b) => range.intersectsNode(b));
    if (hit.length) return hit;
    const start = range.startContainer.nodeType === Node.ELEMENT_NODE ? range.startContainer : range.startContainer.parentElement;
    const b = start?.closest(TEXT_BLOCKS);
    return b && host.contains(b) ? [b] : [];
  };

  // ----- Comandos -----
  // Toda alteração passa por aqui: garante a decisão "original ou cópia" antes de mexer.
  async function edit(fn) {
    if (!(await ensureApproval())) return;
    restoreSelection();
    document.execCommand('styleWithCSS', false, true);
    fn();
    changed();
  }
  const exec = (cmd, value = null) => edit(() => document.execCommand(cmd, false, value));

  function setBlockStyle(v) {
    edit(() => {
      if (v === 'title' || v === 'subtitle') {
        document.execCommand('formatBlock', false, v === 'title' ? 'h1' : 'p');
        for (const b of selectedBlocks()) { b.classList.remove('doc-title', 'doc-subtitle'); b.classList.add(`doc-${v}`); }
      } else {
        document.execCommand('formatBlock', false, v);
        for (const b of selectedBlocks()) { b.classList.remove('doc-title', 'doc-subtitle'); if (!b.classList.length) b.removeAttribute('class'); }
      }
    });
  }

  // execCommand('fontSize') só aceita 1–7: aplica 7 e troca pelo tamanho em pt.
  function setFontSize(pt) {
    const size = Math.max(1, Math.min(400, Math.round(pt * 2) / 2));
    edit(() => {
      document.execCommand('styleWithCSS', false, false);
      document.execCommand('fontSize', false, '7');
      for (const f of sheet.querySelectorAll('font[size="7"]')) {
        f.removeAttribute('size');
        f.style.fontSize = `${size}pt`;
        for (const inner of f.querySelectorAll('[style]')) inner.style.removeProperty('font-size');
      }
      document.execCommand('styleWithCSS', false, true);
    });
  }

  function shiftIndent(dir) {
    edit(() => {
      const blocks = selectedBlocks();
      if (blocks.some((b) => b.closest('li'))) { document.execCommand(dir > 0 ? 'indent' : 'outdent'); return; }
      for (const b of blocks) {
        const next = Math.max(0, Math.min(INDENT_STEP * 10, (parseFloat(b.style.marginLeft) || 0) + dir * INDENT_STEP));
        b.style.marginLeft = next ? `${next}px` : '';
        if (!b.getAttribute('style')) b.removeAttribute('style');
      }
    });
  }

  async function insertLink() {
    const existing = savedRange && (savedRange.startContainer.parentElement?.closest('a'));
    const url = await promptDialog({ title: 'Inserir link', label: 'Endereço (https://…)', value: existing?.getAttribute('href') || 'https://', confirmLabel: 'Aplicar' });
    if (!url) return;
    const href = /^(https?:|mailto:)/i.test(url) ? url : `https://${url}`;
    edit(() => {
      if (savedRange?.collapsed && !existing) document.execCommand('insertHTML', false, `<a href="${href.replace(/"/g, '&quot;')}">${href.replace(/</g, '&lt;')}</a>`);
      else document.execCommand('createLink', false, href);
    });
  }

  function insertImageFile(file) {
    if (!file || !/^image\/(png|jpe?g|gif|bmp)$/.test(file.type)) { toast('Use uma imagem PNG, JPEG, GIF ou BMP.', { kind: 'error' }); return; }
    const reader = new FileReader();
    reader.onload = () => edit(() => document.execCommand('insertImage', false, reader.result));
    reader.readAsDataURL(file);
  }

  function insertTable(rows, cols) {
    const row = `<tr>${'<td><p><br></p></td>'.repeat(cols)}</tr>`;
    edit(() => document.execCommand('insertHTML', false, `<table><tbody>${row.repeat(rows)}</tbody></table><p><br></p>`));
  }

  // ----- Barra -----
  const btn = (iconName, title, run, opts = {}) => {
    const b = h('button', { class: 'docx-btn', title, 'aria-label': title, type: 'button', onMousedown: (e) => e.preventDefault(), onClick: (e) => run(e) },
      opts.content || ico(iconName, 16));
    if (opts.state) stateButtons.push([b, opts.state]);
    return b;
  };
  const sep = () => h('span', { class: 'docx-sep' });
  const stateButtons = [];

  const styleSelect = h('select', { class: 'docx-select style', title: 'Estilo', 'aria-label': 'Estilo do parágrafo', onChange: () => setBlockStyle(styleSelect.value) },
    STYLES.map((s) => h('option', { value: s.value }, s.label)));
  const fontSelect = h('select', { class: 'docx-select font', title: 'Fonte', 'aria-label': 'Fonte', onChange: () => exec('fontName', fontSelect.value) },
    FONTS.map((f) => h('option', { value: f, style: { fontFamily: f } }, f)));
  const sizeInput = h('input', { class: 'docx-size', type: 'text', inputmode: 'decimal', value: '11', title: 'Tamanho da fonte', 'aria-label': 'Tamanho da fonte' });
  sizeInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); const v = parseFloat(sizeInput.value.replace(',', '.')); if (v > 0) setFontSize(v); }
    if (e.key === 'Escape') { e.preventDefault(); restoreSelection(); }
  });
  const currentSize = () => parseFloat(sizeInput.value.replace(',', '.')) || 11;
  const SIZE_STEPS = [6, 7, 8, 9, 10, 11, 12, 14, 18, 24, 30, 36, 48, 60, 72, 96];
  const bump = (dir) => {
    const cur = currentSize();
    const next = dir > 0 ? SIZE_STEPS.find((s) => s > cur) || cur + 12 : [...SIZE_STEPS].reverse().find((s) => s < cur) || Math.max(1, cur - 1);
    sizeInput.value = String(next);
    setFontSize(next);
  };

  const colorBar = h('span', { class: 'docx-colorbar', style: { background: '#000000' } });
  const markBar = h('span', { class: 'docx-colorbar', style: { background: '#ffff00' } });
  const swatches = (colors, onPick, none) => h('div', { class: 'docx-swatches' },
    none && h('button', { class: 'docx-none', type: 'button', onClick: none.run }, ico('x', 12), none.label),
    h('div', { class: 'docx-grid' }, colors.map(([value, css, label]) => h('button', {
      class: 'docx-swatch', type: 'button', title: label || css, 'aria-label': label || css, style: { background: css }, onClick: () => onPick(value, css),
    }))));
  let pop = null;
  const colorBtn = btn(null, 'Cor do texto', () => {
    pop = popover(colorBtn, swatches(TEXT_COLORS.map((c) => [c, c]), (c) => { pop.close(); colorBar.style.background = c; exec('foreColor', c); },
      { label: 'Automática', run: () => { pop.close(); colorBar.style.background = '#000000'; exec('foreColor', '#202124'); } }));
  }, { content: h('span', { class: 'docx-a' }, h('span', null, 'A'), colorBar) });
  const markBtn = btn(null, 'Cor de realce', () => {
    pop = popover(markBtn, swatches(HIGHLIGHTS.map(([n, c]) => [n, c, n]), (_n, c) => { pop.close(); markBar.style.background = c; exec('hiliteColor', c); },
      { label: 'Nenhuma', run: () => { pop.close(); exec('hiliteColor', 'transparent'); } }));
  }, { content: h('span', { class: 'docx-a' }, ico('highlighter', 15), markBar) });

  const tableBtn = btn('table', 'Inserir tabela', () => {
    const label = h('div', { class: 'docx-grid-label muted' }, 'Tabela');
    const cells = [];
    const grid = h('div', { class: 'docx-table-grid' });
    for (let r = 1; r <= 8; r++) for (let c = 1; c <= 8; c++) {
      const cell = h('button', { type: 'button', class: 'docx-tcell', 'aria-label': `${r} × ${c}`,
        onMouseenter: () => { label.textContent = `${r} × ${c}`; cells.forEach((x) => x.el.classList.toggle('on', x.r <= r && x.c <= c)); },
        onClick: () => { pop.close(); insertTable(r, c); } });
      cells.push({ el: cell, r, c });
      grid.append(cell);
    }
    pop = popover(tableBtn, h('div', null, grid, label));
  });
  const fileInput = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/gif,image/bmp', hidden: true, onChange: () => { insertImageFile(fileInput.files[0]); fileInput.value = ''; } });

  const alignBtn = (a, iconName, title) => btn(iconName, title, () => exec(`justify${a}`), { state: () => currentAlign() === a.toLowerCase() });
  toolbar.append(
    btn('undo', 'Desfazer (⌘Z)', () => exec('undo')),
    btn('redo', 'Refazer (⇧⌘Z)', () => exec('redo')),
    sep(),
    styleSelect,
    sep(),
    fontSelect,
    sep(),
    btn('minus', 'Diminuir fonte (⇧⌘,)', () => bump(-1)),
    sizeInput,
    btn('plus', 'Aumentar fonte (⇧⌘.)', () => bump(1)),
    sep(),
    btn('bold', 'Negrito (⌘B)', () => exec('bold'), { state: () => document.queryCommandState('bold') }),
    btn('italic', 'Itálico (⌘I)', () => exec('italic'), { state: () => document.queryCommandState('italic') }),
    btn('underline', 'Sublinhado (⌘U)', () => exec('underline'), { state: () => document.queryCommandState('underline') }),
    btn('strike', 'Tachado (⇧⌘X)', () => exec('strikeThrough'), { state: () => document.queryCommandState('strikeThrough') }),
    colorBtn,
    markBtn,
    sep(),
    btn('link', 'Inserir link (⌘K)', insertLink),
    btn('file-image', 'Inserir imagem', () => fileInput.click()),
    tableBtn,
    sep(),
    alignBtn('Left', 'align-left', 'Alinhar à esquerda (⇧⌘L)'),
    alignBtn('Center', 'align-center', 'Centralizar (⇧⌘E)'),
    alignBtn('Right', 'align-right', 'Alinhar à direita (⇧⌘R)'),
    alignBtn('Full', 'align-justify', 'Justificar (⇧⌘J)'),
    sep(),
    btn('list-ordered', 'Lista numerada (⇧⌘7)', () => exec('insertOrderedList'), { state: () => document.queryCommandState('insertOrderedList') }),
    btn('list', 'Lista com marcadores (⇧⌘8)', () => exec('insertUnorderedList'), { state: () => document.queryCommandState('insertUnorderedList') }),
    btn('outdent', 'Diminuir recuo (⌘[)', () => shiftIndent(-1)),
    btn('indent', 'Aumentar recuo (⌘])', () => shiftIndent(1)),
    sep(),
    btn('eraser', 'Limpar formatação', () => exec('removeFormat')),
    fileInput,
  );

  function currentBlock() {
    const n = savedRange?.startContainer;
    const el = n?.nodeType === Node.ELEMENT_NODE ? n : n?.parentElement;
    const b = el?.closest(TEXT_BLOCKS);
    return b && inEditor(b) ? b : null;
  }
  function currentAlign() {
    const b = currentBlock();
    const a = b ? getComputedStyle(b).textAlign : 'left';
    return { start: 'left', end: 'right', justify: 'full' }[a] || a;
  }
  function refreshToolbar() {
    for (const [b, test] of stateButtons) b.classList.toggle('on', Boolean(test()));
    const b = currentBlock();
    if (b) {
      const tag = b.tagName.toLowerCase();
      styleSelect.value = b.classList.contains('doc-title') ? 'title' : b.classList.contains('doc-subtitle') ? 'subtitle'
        : STYLES.some((s) => s.value === tag) ? tag : 'p';
    }
    const n = savedRange?.startContainer;
    const el = n?.nodeType === Node.ELEMENT_NODE ? n : n?.parentElement;
    if (el && inEditor(el)) {
      const cs = getComputedStyle(el);
      const fam = firstFamily(cs.fontFamily);
      if (!FONTS.includes(fam) && fam && ![...fontSelect.options].some((o) => o.value === fam)) fontSelect.append(h('option', { value: fam }, fam));
      fontSelect.value = fam;
      if (document.activeElement !== sizeInput) sizeInput.value = String(toPt(cs.fontSize) || 11).replace('.', ',');
    }
  }

  // ----- Decisão: editar o original ou uma cópia -----
  function ensureApproval() {
    if (approved()) return Promise.resolve(true);
    if (approval) return approval;
    approval = new Promise((resolve) => {
      let done = false;
      const finish = (v) => { if (!done) { done = true; approval = null; resolve(v); } };
      const m = modal({
        title: 'Editar este documento?',
        width: 460,
        body: [
          h('p', null, 'O Lumen salva o .docx automaticamente a partir do editor. Texto, títulos, listas, tabelas, imagens, equações, cabeçalho, rodapé, notas de rodapé, comentários e caixas de texto são mantidos.'),
          h('p', { class: 'muted', style: { marginTop: '10px' } }, 'Antes da primeira gravação, uma cópia do original é guardada nas cópias de segurança do Lumen.'),
        ],
        footer: [
          h('button', { class: 'btn', onClick: () => { finish(false); m.close(); } }, 'Cancelar'),
          h('button', { class: 'btn', onClick: async () => { m.close(); finish(false); await editCopy(); } }, 'Editar uma cópia'),
          h('button', { class: 'btn primary', onClick: () => { setFileMeta(path, { docxEdit: true }); finish(true); m.close(); } }, 'Editar o original'),
        ],
        onClose: () => finish(false),
      });
    });
    return approval;
  }

  async function editCopy() {
    try {
      const rel = await api.docx.copyName(path);
      await api.docx.write(rel, model());
      setFileMeta(rel, { docxEdit: true });
      toast(`Cópia criada: ${baseName(rel)}`, { kind: 'success' });
      openFile(rel);
    } catch (err) { toast(err.message, { kind: 'error' }); }
  }

  // Intercepta digitação/colagem antes de acontecer enquanto não houver aprovação.
  for (const host of [headerEl, page, footnotesEl, footerEl]) {
    host.addEventListener('beforeinput', (e) => {
      if (approved()) return;
      e.preventDefault();
      ensureApproval().then((ok) => { if (ok) host.focus(); });
    });
    host.addEventListener('drop', (e) => { if (!approved()) { e.preventDefault(); ensureApproval(); } });
  }

  // ----- Salvamento -----
  const paintStatus = (t) => { status.textContent = t; };
  const countWords = debounce(() => {
    // Junta o texto por bloco (innerText fica vazio enquanto a vista está escondida).
    const parts = [];
    let lastBlock = null;
    const walker = document.createTreeWalker(page, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const b = n.parentElement.closest(TEXT_BLOCKS + ', td');
      parts.push(b !== lastBlock ? ' ' : '', n.data);
      lastBlock = b;
    }
    const n = (parts.join('').match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu) || []).length;
    words.textContent = `${n.toLocaleString('pt-BR')} ${n === 1 ? 'palavra' : 'palavras'}`;
  }, 300);

  const save = debounce(async () => {
    if (!dirty || !approved()) return;
    if (saving) { await saving; if (!dirty) return; }
    dirty = false;
    paintStatus('Salvando…');
    saving = api.docx.write(path, model()).then((res) => {
      mtime = res.mtime;
      if (!dirty) paintStatus('Salvo');
    }).catch((err) => {
      dirty = true;
      paintStatus('Erro ao salvar');
      toast(err.message, { kind: 'error' });
    }).finally(() => { saving = null; pendingDocxSaves.delete(saving0); });
    const saving0 = saving;
    pendingDocxSaves.add(saving0);
    await saving;
  }, 1000);

  // ----- Redimensionamento de imagens -----
  let selectedImg = null;
  function positionResizer() {
    if (!selectedImg || !selectedImg.isConnected) {
      selectedImg = null;
      resizer.hidden = true;
      return;
    }
    const ir = selectedImg.getBoundingClientRect();
    const sr = sheet.getBoundingClientRect();
    if (!ir.width || !ir.height) { resizer.hidden = true; return; }
    resizer.style.left = `${ir.left - sr.left}px`;
    resizer.style.top = `${ir.top - sr.top}px`;
    resizer.style.width = `${ir.width}px`;
    resizer.style.height = `${ir.height}px`;
    resizer.hidden = false;
  }
  const clearSelectedImg = () => { selectedImg = null; resizer.hidden = true; };

  resizer.addEventListener('pointerdown', async (e) => {
    const handle = e.target.closest('.docx-img-handle');
    if (!handle || !selectedImg) return;
    e.preventDefault();
    e.stopPropagation();
    if (!(await ensureApproval())) return;
    const dir = handle.dataset.dir;
    const startX = e.clientX;
    const startY = e.clientY;
    const startW = selectedImg.getBoundingClientRect().width || selectedImg.width || 200;
    const startH = selectedImg.getBoundingClientRect().height || selectedImg.height || 200;
    const aspect = startH / Math.max(1, startW);
    const cs = getComputedStyle(page);
    const maxW = Math.max(80, page.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight));
    const img = selectedImg;
    const onMove = (ev) => {
      const dx = (dir.includes('e') ? 1 : -1) * (ev.clientX - startX);
      const dy = (dir.includes('s') ? 1 : -1) * (ev.clientY - startY);
      let nextW = Math.max(24, Math.min(maxW, startW + dx));
      let nextH = ev.shiftKey ? Math.max(24, startH + dy) : Math.max(24, Math.round(nextW * aspect));
      if (!ev.shiftKey && Math.abs(dy) > Math.abs(dx)) {
        nextH = Math.max(24, startH + dy);
        nextW = Math.max(24, Math.min(maxW, Math.round(nextH / aspect)));
        nextH = Math.round(nextW * aspect);
      }
      nextW = Math.round(nextW);
      nextH = Math.round(nextH);
      img.width = nextW;
      img.height = nextH;
      img.style.width = `${nextW}px`;
      img.style.height = `${nextH}px`;
      positionResizer();
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      changed();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  });

  const ro = new ResizeObserver(() => { if (selectedImg) positionResizer(); });
  ro.observe(sheet);
  ctx.cleanup.push(() => ro.disconnect());

  function changed() {
    if (!page.firstElementChild) page.innerHTML = '<p><br></p>';
    dirty = true;
    ctx.onDirty?.();
    paintStatus('Não salvo');
    countWords();
    updateOutline();
    if (selectedImg) positionResizer();
    save();
  }
  for (const host of [headerEl, page, footnotesEl, footerEl]) host.addEventListener('input', changed);

  // ----- Teclado -----
  sheet.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && selectedImg) { clearSelectedImg(); return; }
    const k = e.key.toLowerCase();
    const mod = isModKey(e);
    if (mod && !e.shiftKey && !e.altKey && k === 's') { e.preventDefault(); save.flush(); return; }
    if (mod && !e.shiftKey && k === 'k') { e.preventDefault(); insertLink(); return; }
    if (mod && !e.shiftKey && (k === '[' || k === ']')) { e.preventDefault(); shiftIndent(k === ']' ? 1 : -1); return; }
    if (mod && e.shiftKey) {
      const map = { x: () => exec('strikeThrough'), 7: () => exec('insertOrderedList'), '&': () => exec('insertOrderedList'), 8: () => exec('insertUnorderedList'), '*': () => exec('insertUnorderedList'),
        l: () => exec('justifyLeft'), e: () => exec('justifyCenter'), r: () => exec('justifyRight'), j: () => exec('justifyFull'),
        '.': () => bump(1), '>': () => bump(1), ',': () => bump(-1), '<': () => bump(-1) };
      const code = e.code.replace(/^(Key|Digit)/, '').toLowerCase();
      const fn = map[code] || map[k];
      if (fn) { e.preventDefault(); fn(); return; }
    }
    if (e.metaKey && e.altKey && /^Digit[0-4]$/.test(e.code)) {
      e.preventDefault();
      const n = Number(e.code.slice(5));
      setBlockStyle(n === 0 ? 'p' : `h${n}`);
      return;
    }
    if (e.key === 'Tab' && !e.metaKey && !e.altKey) {
      e.preventDefault();
      const inList = selectedBlocks().some((b) => b.closest('li'));
      if (inList) shiftIndent(e.shiftKey ? -1 : 1);
      else if (!e.shiftKey) exec('insertText', '\t');
    }
  });

  page.addEventListener('paste', (e) => {
    const file = [...(e.clipboardData?.files || [])].find((f) => f.type.startsWith('image/'));
    if (file) { e.preventDefault(); insertImageFile(file); }
  });
  sheet.addEventListener('click', (e) => {
    if (!readOnly && e.target.tagName === 'IMG' && page.contains(e.target)) {
      selectedImg = e.target;
      positionResizer();
      return;
    }
    if (!e.target.closest('.docx-img-resizer')) clearSelectedImg();
    const fnRef = e.target.closest('.docx-fn-ref');
    if (fnRef) {
      const target = footnotesEl.querySelector(`.docx-fn-item[data-fn-id="${CSS.escape(fnRef.dataset.fnId || '')}"]`);
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        target.classList.add('ai-flash');
        setTimeout(() => target.classList.remove('ai-flash'), 1800);
      }
      return;
    }
    const a = e.target.closest('a[href]');
    if (a && (e.metaKey || !approved())) { e.preventDefault(); if (/^(https?:|mailto:)/.test(a.href)) api.shell.external(a.href); }
  });

  // ----- Índice (inspetor) -----
  function updateOutline() {
    const next = [...page.querySelectorAll('h1, h2, h3')].map((el) => ({ el, level: Number(el.tagName[1]), text: el.textContent.trim() })).filter((o) => o.text);
    const sig = next.map((o) => `${o.level}${o.text}`).join('|');
    if (sig === ctx.docOutlineSig) { ctx.docOutline = next; return; }
    ctx.docOutline = next;
    ctx.docOutlineSig = sig;
    repaintSoon();
  }
  const repaintSoon = debounce(() => ctx.repaintInspector?.(), 400);

  // ----- Carregar -----
  let docPage = null;
  let docBase = {};
  let docComments = [];
  function renderFootnotes(list) {
    clear(footnotesEl);
    if (!list?.length) { footnotesEl.hidden = true; return; }
    footnotesEl.hidden = false;
    footnotesEl.append(h('div', { class: 'docx-fn-title' }, 'Notas de rodapé'));
    for (const fn of list) {
      const fnBody = h('div', { class: 'docx-fn-body', contenteditable: readOnly ? 'false' : 'true', spellcheck: readOnly ? 'false' : 'true' });
      fnBody.innerHTML = sanitizeDocxHtml(fn.html);
      footnotesEl.append(h('div', { class: 'docx-fn-item', 'data-fn-id': fn.id },
        h('span', { class: 'docx-fn-num', contenteditable: 'false' }, `${fn.id}.`),
        fnBody));
    }
  }
  async function load() {
    const [res, info] = await Promise.all([docxToHtml(zipIo(path)), api.vault.stat(path)]);
    mtime = info.mtime;
    await registerFonts(path, res.fonts || []);
    docPage = res.page;
    docBase = { font: res.base?.font || null, size: res.base?.size || 11 };
    // Tamanho e margens da página; a base de texto do documento fica na própria folha.
    for (const [k, v] of Object.entries(docPage)) sheet.style.setProperty(`--page-${k}`, `${v}px`);
    sheet.style.fontFamily = fontStack(docBase.font) || '';
    sheet.style.fontSize = `${docBase.size}pt`;
    clearSelectedImg();
    headerEl.innerHTML = res.header?.html ? sanitizeDocxHtml(res.header.html) : '';
    footerEl.innerHTML = res.footer?.html ? sanitizeDocxHtml(res.footer.html) : '';
    page.innerHTML = sanitizeDocxHtml(res.html);
    if (!page.firstElementChild) page.innerHTML = '<p><br></p>';
    renderFootnotes(res.footnotes || []);
    docComments = res.comments || [];
    ctx.docComments = docComments.map((c) => ({
      ...c,
      scrollTo: () => {
        const hit = page.querySelector(`.docx-comment-hl[data-comment-id="${CSS.escape(c.id)}"], .docx-comment-ref[data-comment-id="${CSS.escape(c.id)}"], .docx-comment-start[data-comment-id="${CSS.escape(c.id)}"]`);
        if (hit) {
          hit.scrollIntoView({ behavior: 'smooth', block: 'center' });
          hit.classList.add('ai-flash');
          setTimeout(() => hit.classList.remove('ai-flash'), 1800);
        }
      },
    }));
    dirty = false;
    paintStatus(approved() ? '' : 'Original');
    status.title = approved() ? '' : 'Ao começar a editar, o Lumen pergunta se você quer editar o original ou uma cópia.';
    if (res.warnings?.length) toast(`Este documento tem ${res.warnings.join(', ')}. O editor não mostra esse conteúdo, que se perde ao salvar.`, { timeout: 6000 });
    countWords();
    updateOutline();
    ctx.repaintInspector?.();
  }
  const hasRichContent = (el) => Boolean(el.textContent.trim() || el.querySelector('img, table, .docx-math'));
  const model = () => ({
    ...serialize(page, { base: docBase }),
    header: hasRichContent(headerEl) ? serialize(headerEl, { base: docBase }) : undefined,
    footer: hasRichContent(footerEl) ? serialize(footerEl, { base: docBase }) : undefined,
    footnotes: [...footnotesEl.querySelectorAll('.docx-fn-item')].map((item) => ({
      id: item.dataset.fnId,
      blocks: serialize(item.querySelector('.docx-fn-body'), { base: docBase }).blocks,
    })),
    comments: docComments.length ? docComments : undefined,
    page: docPage,
    base: docBase,
  });

  try { document.execCommand('defaultParagraphSeparator', false, 'p'); } catch {}
  ctx.findProvider = (report) => (ctx.docFind ||= domProvider(() => page, report));
  ctx.toggleEdit = () => page.focus();
  ctx.scrollToHeading = (el) => el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  ctx.onExternalChange = async () => {
    try {
      const s = await api.vault.stat(path);
      if (s.mtime === mtime || saving) return;
      if (dirty) { paintStatus('Alterado no disco (mantendo a sua versão)'); return; }
      await load();
    } catch {}
  };
  ctx.cleanup.push(() => { save.flush(); pop?.close?.(); });
  ctx.docApi = createDocApi({ page, path, ensureApproval, changed, getSelection: () => (savedRange && !savedRange.collapsed && page.contains(savedRange.commonAncestorContainer) ? savedRange.toString() : ''), getPage: () => docPage, getBase: () => docBase });
  const formatZoneBlocks = (els) => {
    const all = leafBlocks(page);
    const nums = [];
    const parts = [];
    all.forEach((el, idx) => {
      if (!els.has(el)) return;
      nums.push(idx + 1);
      const t = blockText(el).replace(/\s+/g, ' ').trim();
      if (t) parts.push(`[${idx + 1}] (${describe(el)}) ${t}`);
    });
    const label = formatRangeLabel(nums, 'Bloco', 'Blocos') || 'Área no documento';
    return { label, text: parts.join('\n') };
  };
  ctx.areaAdapter = {
    extract(rect) {
      const hit = new Set(leafBlocks(page).filter((el) => rectsIntersect(el.getBoundingClientRect(), rect)));
      if (!hit.size) {
        if (rectsIntersect(page.getBoundingClientRect(), rect)) {
          return { label: 'Área no documento', scopeDetail: 'Área sem blocos editáveis', text: '', zone: { kind: 'docx', elements: new Set() } };
        }
        return null;
      }
      const { label, text } = formatZoneBlocks(hit);
      return { label, scopeDetail: label, text, zone: { kind: 'docx', elements: hit } };
    },
    refresh(sel) {
      const els = sel?.zone?.elements;
      if (!els) return null;
      const { label, text } = formatZoneBlocks(els);
      return { label, scopeDetail: label, text };
    },
  };
  if (window.__lumen) (window.__lumen.docApis ||= {})[path] = ctx.docApi; // gancho do teste de fumaça
  return load();
}

// Cria um documento vazio e o abre.
export async function createDocxIn(dir) {
  const name = await promptDialog({ title: 'Novo documento', label: `Em ${dir || 'pasta de estudo'}`, placeholder: 'Documento sem título' });
  if (!name) return null;
  try {
    const rel = await api.docx.create(dir, name);
    setFileMeta(rel, { docxEdit: true });
    openFile(rel);
    return rel;
  } catch (err) { toast(err.message, { kind: 'error' }); return null; }
}


// ---------- API para o assistente (ferramentas doc_read / doc_edit / doc_export_pdf) ----------
// Os blocos são numerados na ordem do documento a cada leitura; doc_edit resolve todos os números
// contra a mesma numeração antes de aplicar, então apagar um bloco não desloca os outros da lista.
const LEAF = 'p, h1, h2, h3, h4, h5, h6, li, pre, blockquote, div, hr.page-break';

function leafBlocks(page) {
  return [...page.querySelectorAll(LEAF)].filter((el) => {
    if (el.matches('hr')) return true;
    if (el.tagName === 'LI') return true;
    return !el.querySelector('p, h1, h2, h3, h4, h5, h6, li, pre, blockquote, div');
  });
}

// Texto do bloco sem as listas aninhadas (num item de lista).
function ownTextNodes(el) {
  const out = [];
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement.closest('ul, ol') !== el.closest('ul, ol') && el.tagName === 'LI' ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  for (let n = walker.nextNode(); n; n = walker.nextNode()) out.push(n);
  return out;
}
const blockText = (el) => ownTextNodes(el).map((n) => n.data).join('');

function describe(el) {
  if (el.matches('hr')) return 'quebra de página';
  const tag = el.tagName;
  let type = el.classList.contains('doc-title') ? 'título do documento' : el.classList.contains('doc-subtitle') ? 'subtítulo'
    : /^H[1-6]$/.test(tag) ? `título ${tag[1]}` : tag === 'LI' ? null : 'parágrafo';
  if (tag === 'LI') {
    let level = 0;
    for (let l = el.parentElement?.parentElement?.closest('ul, ol'); l; l = l.parentElement?.closest('ul, ol')) level++;
    type = `item de lista ${el.parentElement.tagName === 'OL' ? 'numerada' : 'com marcadores'}${level ? `, nível ${level + 1}` : ''}`;
  }
  const align = el.style.textAlign;
  if (align && align !== 'left' && align !== 'start') type += `, ${{ center: 'centralizado', right: 'à direita', justify: 'justificado' }[align] || align}`;
  const td = el.closest('td, th');
  if (td) {
    const table = td.closest('table');
    const tables = [...el.closest('.docx-page').querySelectorAll('table')];
    type = `tabela ${tables.indexOf(table) + 1}, linha ${td.parentElement.rowIndex + 1}, coluna ${td.cellIndex + 1}: ${type}`;
  }
  return type;
}

// Range de um trecho do bloco (o texto pode estar dividido entre vários nós de formatação).
function findRange(el, needle, from = 0) {
  const nodes = ownTextNodes(el);
  const full = nodes.map((n) => n.data).join('');
  const norm = (t) => t.replace(/ /g, ' ');
  let i = norm(full).indexOf(norm(needle), from);
  if (i < 0) i = norm(full).toLowerCase().indexOf(norm(needle).toLowerCase(), from);
  if (i < 0 || !needle) return null;
  const end = i + needle.length;
  const range = document.createRange();
  let pos = 0;
  let started = false;
  for (const n of nodes) {
    const len = n.data.length;
    if (!started && i <= pos + len) { range.setStart(n, i - pos); started = true; }
    if (started && end <= pos + len) { range.setEnd(n, end - pos); return { range, index: i }; }
    pos += len;
  }
  return null;
}

function wholeRange(el) {
  const nodes = ownTextNodes(el);
  if (!nodes.length) return null;
  const range = document.createRange();
  range.setStart(nodes[0], 0);
  range.setEnd(nodes[nodes.length - 1], nodes[nodes.length - 1].data.length);
  return range;
}

// Troca o conteúdo do range por texto, herdando a formatação do ponto inicial. A posição é lida ANTES de
// apagar: quando o range atravessa vários nós, deleteContents() move o início para o elemento pai.
function replaceRange(range, text) {
  const start = range.startContainer;
  const offset = range.startOffset;
  range.deleteContents();
  if (start.nodeType === Node.TEXT_NODE && start.parentNode) start.insertData(Math.min(offset, start.length), text);
  else range.insertNode(document.createTextNode(text));
}

function createDocApi({ page, path, ensureApproval, changed, getSelection, getPage, getBase }) {
  const undoStack = new Map();
  let seq = 0;
  let activeArea = null;

  const liveAllowedSet = (blocks) => {
    if (!activeArea?.restricted) return null;
    const zEls = activeArea.zone?.elements;
    const out = new Set();
    if (!zEls) return out;
    blocks.forEach((el, idx) => { if (zEls.has(el)) out.add(idx + 1); });
    return out;
  };

  // Estilo de um bloco do mesmo tipo já presente no documento, para o conteúdo novo combinar com ele.
  const exampleStyle = (tag, cls) => {
    const sel = cls ? `${tag}.${cls}` : tag === 'p' ? 'p:not(.doc-subtitle)' : tag === 'h1' ? 'h1:not(.doc-title)' : tag;
    return page.querySelector(`${sel}[style]`)?.getAttribute('style') || null;
  };

  function fromMarkdown(md) {
    const tpl = document.createElement('template');
    tpl.innerHTML = renderMarkdown(String(md || ''));
    for (const el of tpl.content.querySelectorAll('*')) { el.removeAttribute('id'); el.removeAttribute('class'); }
    for (const el of tpl.content.querySelectorAll('p, h1, h2, h3, h4, h5, h6, li')) {
      const st = exampleStyle(el.tagName.toLowerCase());
      if (st) el.setAttribute('style', st.replace(/text-align:[^;]+;?/, ''));
    }
    for (const t of tpl.content.querySelectorAll('table')) t.style.width = '100%';
    return [...tpl.content.childNodes].filter((n) => n.nodeType === Node.ELEMENT_NODE);
  }

  const topOf = (el, root = page) => {
    // Inserir depois de um item de lista que não é lista vai para depois da lista inteira.
    let top = el;
    while (top.parentElement && top.parentElement !== root && !top.parentElement.matches('td, th')) top = top.parentElement;
    return top;
  };

  function applyOp(op, blocks, touched, root = page) {
    const get = (n) => {
      const el = blocks[Number(n) - 1];
      if (!el || !root.contains(el)) throw new Error(`Bloco ${n} não existe (o documento tem ${blocks.length} blocos; releia com doc_read).`);
      return el;
    };
    switch (op.op) {
      case 'replace_text': {
        const el = get(op.block);
        if (!op.find && !blockText(el).trim()) return applyOp({ op: 'set_text', block: op.block, text: op.replace }, blocks, touched, root);
        let count = 0;
        let from = 0;
        for (;;) {
          const hit = findRange(el, String(op.find ?? ''), from);
          if (!hit) break;
          replaceRange(hit.range, String(op.replace ?? ''));
          from = hit.index + String(op.replace ?? '').length;
          count++;
          if (!op.all) break;
        }
        if (!count) throw new Error(`Trecho não encontrado no bloco ${op.block}: "${String(op.find).slice(0, 80)}"`);
        touched.add(el);
        return;
      }
      case 'set_text': {
        const el = get(op.block);
        const r = wholeRange(el);
        if (r) replaceRange(r, String(op.text ?? ''));
        else {
          el.querySelectorAll(':scope > br').forEach((b) => b.remove());
          const nested = el.tagName === 'LI' ? el.querySelector(':scope > ul, :scope > ol') : null;
          el.insertBefore(document.createTextNode(String(op.text ?? '')), nested || el.firstChild);
        }
        touched.add(el);
        return;
      }
      case 'insert': {
        const nodes = fromMarkdown(op.markdown);
        if (!nodes.length) throw new Error('Markdown vazio.');
        const ref = op.after != null ? Number(op.after) : op.before != null ? Number(op.before) : null;
        if (ref == null) throw new Error('Informe "after" ou "before".');
        if (ref === 0) root.prepend(...nodes);
        else {
          const el = get(ref);
          const isList = (n) => n.matches('ul, ol');
          if (el.tagName === 'LI' && nodes.every(isList)) {
            const items = nodes.flatMap((l) => [...l.children]);
            if (op.after != null) el.after(...items); else el.before(...items);
            items.forEach((i) => touched.add(i));
            return;
          }
          const anchor = topOf(el, root);
          if (op.after != null) anchor.after(...nodes); else anchor.before(...nodes);
        }
        nodes.forEach((n) => touched.add(n));
        return;
      }
      case 'delete': {
        for (const n of op.blocks || []) {
          const el = get(n);
          const list = el.closest('ul, ol');
          const cell = el.closest('td, th');
          el.remove();
          if (list && !list.querySelector('li')) list.remove();
          if (cell && !cell.firstElementChild) cell.innerHTML = '<p><br></p>';
        }
        return;
      }
      case 'set_style': {
        const el = get(op.block);
        const style = String(op.style || 'normal');
        const tag = style === 'title' ? 'h1' : /^h[1-6]$/.test(style) ? style : 'p';
        const cls = style === 'title' ? 'doc-title' : style === 'subtitle' ? 'doc-subtitle' : null;
        if (el.tagName === 'LI') throw new Error('Itens de lista não têm estilo de parágrafo.');
        const next = document.createElement(tag);
        if (cls) next.className = cls;
        const st = exampleStyle(tag, cls);
        if (st) next.setAttribute('style', st);
        if (el.style.textAlign) next.style.textAlign = el.style.textAlign;
        next.append(...el.childNodes);
        // A formatação de caractere do estilo antigo ficava no bloco; trechos com estilo próprio continuam.
        el.replaceWith(next);
        touched.add(next);
        return;
      }
      case 'format': {
        const el = get(op.block);
        const hit = op.find ? findRange(el, String(op.find)) : { range: wholeRange(el) };
        if (!hit?.range) throw new Error(`Trecho não encontrado no bloco ${op.block}: "${String(op.find).slice(0, 80)}"`);
        const span = document.createElement('span');
        if (op.bold != null) span.style.fontWeight = op.bold ? '700' : '400';
        if (op.italic != null) span.style.fontStyle = op.italic ? 'italic' : 'normal';
        const deco = [op.underline && 'underline', op.strike && 'line-through'].filter(Boolean).join(' ');
        if (deco) span.style.textDecoration = deco;
        if (op.color) span.style.color = op.color;
        if (op.highlight !== undefined) span.style.backgroundColor = op.highlight || 'transparent';
        if (op.size) span.style.fontSize = `${Number(op.size)}pt`;
        if (op.font) span.style.fontFamily = fontStack(String(op.font));
        span.append(hit.range.extractContents());
        hit.range.insertNode(span);
        touched.add(el);
        return;
      }
      case 'align': {
        const el = get(op.block);
        el.style.textAlign = { left: '', center: 'center', right: 'right', justify: 'justify' }[op.align] ?? '';
        touched.add(el);
        return;
      }
      default:
        throw new Error(`Operação desconhecida: ${op.op}`);
    }
  }

  function exportHtml() {
    const p = getPage() || { width: 816, height: 1056, top: 96, right: 96, bottom: 96, left: 96 };
    const base = getBase() || {};
    const rules = [];
    for (const sheet of document.styleSheets) {
      let list;
      try { list = sheet.cssRules; } catch { continue; }
      for (const r of list) if (r.selectorText === ':root' || r.selectorText?.includes('.docx-page')) rules.push(r.cssText); // :root de fora de @media = tema claro
    }
    const faces = [...fontData].flatMap(([family, list]) => list.map((f) => `@font-face{font-family:"${family}";font-weight:${f.weight};font-style:${f.style};src:url(${f.url})}`));
    const body = page.cloneNode(true);
    body.removeAttribute('contenteditable');
    body.querySelectorAll('.ai-flash').forEach((e) => e.classList.remove('ai-flash'));
    return `<!doctype html><html><head><meta charset="utf-8"><style>
@page { size: ${p.width}px ${p.height}px; margin: ${p.top}px ${p.right}px ${p.bottom}px ${p.left}px; }
html, body { margin: 0; background: #fff; }
${faces.join('\n')}
${rules.join('\n')}
.docx-page { width: auto !important; min-height: 0 !important; padding: 0 !important; margin: 0 !important; box-shadow: none !important; font-family: ${fontStack(base.font) || 'Arial, sans-serif'}; font-size: ${base.size || 11}pt; }
.docx-page hr.page-break { border: 0; margin: 0; break-after: page; }
table, tr, img { break-inside: avoid; }
</style></head><body>${body.outerHTML}</body></html>`;
  }

  // Aplica as operações do doc_edit em `root` (a página real ou uma cópia, para a prévia do diff).
  // `zEls`: null sem restrição; com restrição, o conjunto de blocos permitidos de `root`, atualizado
  // conforme as operações (insert acrescenta, delete remove), igual na prévia e na edição real.
  function runOps(root, operations, zEls = null) {
    const blocks = leafBlocks(root);
    const allowedNums = zEls ? new Set(blocks.map((el, idx) => (zEls.has(el) ? idx + 1 : 0)).filter(Boolean)) : null;
    const touched = new Set();
    const errors = [];
    let applied = 0;
    for (const op of operations) {
      if (allowedNums) {
        const check = validateDocxOpInZone(op, allowedNums);
        if (!check.ok) { errors.push(`${op.op || '?'}: ${check.error}`); continue; }
      }
      // Cada operação é atômica: se falhar, os blocos que ela tocaria voltam como estavam.
      const targets = [op.block, ...(op.blocks || [])].map((n) => blocks[Number(n) - 1]).filter((el) => el && root.contains(el));
      const saved = targets.map((el) => [el, el.innerHTML]);
      const opTouched = new Set();
      try {
        applyOp(op, blocks, opTouched, root);
        for (const n of opTouched) touched.add(n);
        if (zEls) {
          if (op.op === 'set_style') {
            const oldEl = blocks[Number(op.block) - 1];
            if (zEls.has(oldEl)) {
              zEls.delete(oldEl);
              for (const n of opTouched) zEls.add(n);
            }
          } else if (op.op === 'insert') {
            for (const n of opTouched) {
              if (n.matches(LEAF) && !n.querySelector('p, h1, h2, h3, h4, h5, h6, li, pre, blockquote, div')) zEls.add(n);
              else n.querySelectorAll(LEAF).forEach((k) => {
                if (!k.querySelector('p, h1, h2, h3, h4, h5, h6, li, pre, blockquote, div')) zEls.add(k);
              });
            }
          } else if (op.op === 'delete') {
            for (const n of op.blocks || []) zEls.delete(blocks[Number(n) - 1]);
          }
        }
        applied++;
      } catch (err) {
        for (const [el, html] of saved) if (root.contains(el)) el.innerHTML = html;
        const internal = err instanceof DOMException || !/bloco|trecho|operação|markdown|informe|lista/i.test(err.message);
        errors.push(`${op.op || '?'} no bloco ${op.block ?? (op.blocks || []).join(', ')}: ${internal ? 'o Lumen não conseguiu aplicar esta operação (nada foi alterado neste bloco). Tente outra forma: replace_text com um trecho menor, ou insert + delete.' : err.message}`);
        if (internal) console.error('[assistente] doc_edit', op, err);
      }
    }
    if (!root.firstElementChild) root.innerHTML = '<p><br></p>';
    return { applied, errors, touched };
  }

  // Zona restrita viva: null sem restrição; restrita sem blocos = conjunto vazio (bloqueia tudo).
  const liveZoneEls = () => (activeArea?.restricted ? (activeArea.zone?.elements || new Set()) : null);

  const blocksPlainText = (root) => leafBlocks(root).map((el) => blockText(el).replace(/\s+/g, ' ').trim()).join('\n');

  return {
    kind: 'docx',
    setZone(sel) { activeArea = sel || null; },
    info: () => {
      const blocks = leafBlocks(page);
      const allowed = liveAllowedSet(blocks);
      return {
        arquivo: path,
        tipo: 'Documento do Word (.docx)',
        editavel: true,
        selecao: getSelection() || null,
        areaSelecionada: activeArea ? {
          label: activeArea.label,
          restrita: Boolean(activeArea.restricted),
          blocos: allowed ? [...allowed] : null,
        } : null,
      };
    },
    read({ from, to } = {}) {
      const blocks = leafBlocks(page);
      const a = Math.max(1, Number(from) || 1);
      const b = Math.min(blocks.length, Number(to) || blocks.length);
      if (activeArea?.restricted) {
        const zEls = activeArea.zone?.elements;
        const lines = [];
        const allowedNums = [];
        if (zEls) {
          for (let i = 1; i <= blocks.length; i++) {
            const el = blocks[i - 1];
            if (!zEls.has(el)) continue;
            allowedNums.push(i);
            if (i >= a && i <= b) {
              lines.push(`[${i}] (${describe(el)}) ${blockText(el).replace(/\s+/g, ' ').trim()}`);
            }
          }
        }
        const scope = formatRangeLabel(allowedNums, 'bloco', 'blocos') || 'nenhum bloco editável';
        return `[MODO RESTRITO ATIVO — atuação limitada exclusivamente a: ${scope} de ${blocks.length} blocos em ${path}. O restante do documento está oculto e bloqueado para edição.]\n\n${lines.join('\n') || '(Nenhum bloco na área selecionada.)'}`;
      }
      const lines = [];
      for (let i = a; i <= b; i++) {
        const el = blocks[i - 1];
        lines.push(`[${i}] (${describe(el)}) ${blockText(el).replace(/\s+/g, ' ').trim()}`);
      }
      const sel = getSelection();
      return `Documento: ${path} — ${blocks.length} blocos${a > 1 || b < blocks.length ? ` (mostrando ${a}–${b})` : ''}.${sel ? `\nSeleção do usuário: "${sel.slice(0, 2000)}"` : ''}\n\n${lines.join('\n')}`;
    },
    preview({ operations, summary }) {
      if (!Array.isArray(operations) || !operations.length) throw new Error('Nenhuma operação.');
      const before = blocksPlainText(page);
      const simPage = page.cloneNode(true);
      // A zona é copiada para os blocos equivalentes da cópia (mesma ordem de leafBlocks).
      const zEls = liveZoneEls();
      let simZone = null;
      if (zEls) {
        const real = leafBlocks(page);
        const sim = leafBlocks(simPage);
        simZone = new Set(real.map((el, idx) => (zEls.has(el) ? sim[idx] : null)).filter(Boolean));
      }
      const { applied, errors } = runOps(simPage, operations, simZone);
      const after = blocksPlainText(simPage);
      return {
        before,
        after,
        applied,
        errors,
        summary: summary || '',
        result: `${applied} de ${operations.length} operações aplicadas.${errors.length ? `\nErros:\n- ${errors.join('\n- ')}` : ''}\n\nDocumento agora:\n${this.read()}`,
      };
    },
    async edit({ operations, summary }) {
      if (!Array.isArray(operations) || !operations.length) throw new Error('Nenhuma operação.');
      if (!(await ensureApproval())) throw new Error('O usuário não autorizou editar este documento.');
      const before = page.innerHTML;
      const zEls = liveZoneEls();
      const prevZoneIndices = zEls ? leafBlocks(page).map((el, idx) => (zEls.has(el) ? idx : -1)).filter((i) => i >= 0) : null;
      const { applied, errors, touched } = runOps(page, operations, zEls);
      if (applied) {
        for (const el of touched) if (el.isConnected) { el.classList.add('ai-flash'); setTimeout(() => { el.classList.remove('ai-flash'); if (!el.classList.length) el.removeAttribute('class'); }, 2400); }
        [...touched].find((el) => el.isConnected)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        changed();
      }
      const token = ++seq;
      if (applied) undoStack.set(token, { html: before, zoneIndices: prevZoneIndices });
      return { applied, errors, token: applied ? token : null, summary: summary || '', result: `${applied} de ${operations.length} operações aplicadas.${errors.length ? `\nErros:\n- ${errors.join('\n- ')}` : ''}\n\nDocumento agora:\n${this.read()}` };
    },
    undo(token) {
      const entry = undoStack.get(token);
      if (entry == null) return false;
      page.innerHTML = entry.html;
      if (entry.zoneIndices && activeArea?.zone) {
        const restored = leafBlocks(page);
        activeArea.zone.elements = new Set(entry.zoneIndices.map((idx) => restored[idx]).filter(Boolean));
      }
      undoStack.delete(token);
      changed();
      return true;
    },
    async exportPdf(name) {
      const base = (name || baseName(path).replace(/\.docx$/i, '')).replace(/[\\/:*?"<>|]/g, '-');
      const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : '';
      return api.doc.exportPdf(`${dir}${base}.pdf`, exportHtml());
    },
  };
}
