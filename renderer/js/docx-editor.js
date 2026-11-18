// Editor de documentos do Word (.docx), no estilo Google Docs: página branca, barra de formatação e
// salvamento automático. O main converte .docx → HTML (main/docx.js) e grava a partir do modelo de
// blocos que `serialize` monta aqui. A edição usa contenteditable + execCommand (o Chromium ainda o
// implementa e ele mantém desfazer/refazer nativos).
import { h, ico, toast, debounce, modal, promptDialog, baseName } from './dom.js';
import { fileMeta, setFileMeta } from './state.js';
import { openFile } from './router.js';
import { domProvider } from './find.js';
import DOMPurify from '/node_modules/dompurify/dist/purify.es.mjs';
import { docxToHtml, deobfuscateFont, fontStack } from './lib/docx-read.js';

const api = window.lumen;
const zipUrl = (path, entry) => `lumen://zip/${path.split('/').map(encodeURIComponent).join('/')}?entry=${encodeURIComponent(entry)}`;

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
    if (tag === 'IMG') {
      const m = /^data:(image\/[\w+.-]+);base64,(.+)$/.exec(el.getAttribute('src') || '');
      if (!m) return;
      let w = el.width || el.naturalWidth || 200;
      let ht = el.height || el.naturalHeight || 200;
      if (w > 624) { ht = (ht * 624) / w; w = 624; }
      runs.push({ type: 'image', mime: m[1], data: m[2], width: w, height: ht });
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
  const page = h('div', { class: 'docx-page', contenteditable: 'true', spellcheck: 'true', role: 'textbox', 'aria-multiline': 'true', 'aria-label': `Documento ${baseName(path)}` });
  const canvas = h('div', { class: 'docx-canvas', 'data-scroll': 'docx' }, page);
  const words = h('span', { class: 'docx-words muted' });
  const toolbar = h('div', { class: 'docx-toolbar', role: 'toolbar', 'aria-label': 'Formatação' });
  const wrap = h('div', { class: 'docx-wrap' }, toolbar, canvas, h('div', { class: 'docx-foot' }, words));
  body.classList.add('flush');
  body.append(wrap);
  ctx.actions.prepend(status);

  const approved = () => Boolean(fileMeta(path).docxEdit);

  // ----- Seleção -----
  const inPage = (node) => node && page.contains(node);
  document.addEventListener('selectionchange', onSelection);
  ctx.cleanup.push(() => document.removeEventListener('selectionchange', onSelection));
  function onSelection() {
    const sel = document.getSelection();
    if (!sel.rangeCount || !inPage(sel.anchorNode)) return;
    savedRange = sel.getRangeAt(0).cloneRange();
    refreshToolbar();
  }
  const restoreSelection = () => {
    if (document.activeElement !== page) page.focus({ preventScroll: true });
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
    const all = [...page.querySelectorAll(TEXT_BLOCKS)].filter((b) => !b.querySelector(TEXT_BLOCKS) || b.tagName === 'LI');
    const hit = all.filter((b) => range.intersectsNode(b));
    if (hit.length) return hit;
    const start = range.startContainer.nodeType === Node.ELEMENT_NODE ? range.startContainer : range.startContainer.parentElement;
    const b = start?.closest(TEXT_BLOCKS);
    return b && page.contains(b) ? [b] : [];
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
      for (const f of page.querySelectorAll('font[size="7"]')) {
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
    return b && page.contains(b) ? b : null;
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
    if (el && page.contains(el)) {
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
          h('p', null, 'O Lumen salva o .docx automaticamente a partir do editor. Texto, títulos, listas, tabelas, imagens, links, fontes, cores e alinhamento são mantidos.'),
          h('p', { class: 'muted', style: { marginTop: '10px' } }, 'Cabeçalhos e rodapés, notas de rodapé, comentários, caixas de texto e configurações de página não são mantidos. Antes da primeira gravação, uma cópia do original é guardada nas cópias de segurança do Lumen.'),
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
  page.addEventListener('beforeinput', (e) => {
    if (approved()) return;
    e.preventDefault();
    ensureApproval().then((ok) => { if (ok) page.focus(); });
  });
  page.addEventListener('drop', (e) => { if (!approved()) { e.preventDefault(); ensureApproval(); } });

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
    }).finally(() => { saving = null; });
    await saving;
  }, 1000);

  function changed() {
    if (!page.firstElementChild) page.innerHTML = '<p><br></p>';
    dirty = true;
    paintStatus('Não salvo');
    countWords();
    updateOutline();
    save();
  }
  page.addEventListener('input', changed);

  // ----- Teclado -----
  page.addEventListener('keydown', (e) => {
    const k = e.key.toLowerCase();
    if (e.metaKey && !e.shiftKey && !e.altKey && k === 's') { e.preventDefault(); save.flush(); return; }
    if (e.metaKey && !e.shiftKey && k === 'k') { e.preventDefault(); insertLink(); return; }
    if (e.metaKey && !e.shiftKey && (k === '[' || k === ']')) { e.preventDefault(); shiftIndent(k === ']' ? 1 : -1); return; }
    if (e.metaKey && e.shiftKey) {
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
  page.addEventListener('click', (e) => {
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
  async function load() {
    const [res, info] = await Promise.all([docxToHtml(zipIo(path)), api.vault.stat(path)]);
    mtime = info.mtime;
    await registerFonts(path, res.fonts || []);
    docPage = res.page;
    docBase = { font: res.base?.font || null, size: res.base?.size || 11 };
    // Tamanho e margens da página; a base de texto do documento fica na própria página.
    for (const [k, v] of Object.entries(docPage)) page.style.setProperty(`--page-${k}`, `${v}px`);
    page.style.fontFamily = fontStack(docBase.font) || '';
    page.style.fontSize = `${docBase.size}pt`;
    page.innerHTML = DOMPurify.sanitize(res.html, { FORBID_TAGS: ['style', 'script', 'form', 'input', 'button', 'iframe', 'object', 'embed'] });
    if (!page.firstElementChild) page.innerHTML = '<p><br></p>';
    dirty = false;
    paintStatus(approved() ? '' : 'Original');
    status.title = approved() ? '' : 'Ao começar a editar, o Lumen pergunta se você quer editar o original ou uma cópia.';
    if (res.warnings?.length) toast(`Este documento tem ${res.warnings.join(', ')}. O editor não mostra esse conteúdo, que se perde ao salvar.`, { timeout: 6000 });
    countWords();
    updateOutline();
  }
  const model = () => ({ ...serialize(page, { base: docBase }), page: docPage, base: docBase });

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

