// Visualizador e editor de apresentações do PowerPoint (.pptx):
// faixa de miniaturas, palco escalado com arrastar/redimensionar, edição de texto inline (contenteditable),
// notas do apresentador, modo apresentação, salvamento automático com proteção ao original e API para o assistente.
import { h, clear, ico, toast, debounce, modal, promptDialog, contextMenu, baseName, zipUrl, isExternalPath, isModKey } from './dom.js';
import { fileMeta, setFileMeta } from './state.js';
import { openFile } from './router.js';
import DOMPurify from '/node_modules/dompurify/dist/purify.es.mjs';
import katex from '/node_modules/katex/dist/katex.mjs';
import { pptxToModel, fontStack } from './lib/pptx-read.js';
import { deobfuscateFont } from './lib/docx-read.js';
import { clampRect, rectsIntersect, formatRangeLabel, validatePptxOpInZone } from './lib/area-zone.js';

const loadedPptxFonts = new Set();
async function registerPptxFonts(path, fonts) {
  await Promise.all((fonts || []).map(async (f) => {
    const id = `${f.family}|${f.weight}|${f.style}`;
    if (loadedPptxFonts.has(id)) return;
    try {
      const r = await fetch(zipUrl(path, f.part));
      if (!r.ok) return;
      const bytes = deobfuscateFont(new Uint8Array(await r.arrayBuffer()), f.key);
      const face = new FontFace(f.family, bytes, { weight: String(f.weight), style: f.style });
      await face.load();
      document.fonts.add(face);
      loadedPptxFonts.add(id);
    } catch {}
  }));
}

const api = window.lumen;
const THUMBS_KEY = 'lumen.pptxThumbs';

// Gravações em andamento: o rename (app.js) espera por elas para não recriar o nome antigo.
export const pendingPptxSaves = new Set();

function zipIo(path) {
  const parser = new DOMParser();
  return {
    readText: async (entry) => { const r = await fetch(zipUrl(path, entry)); return r.ok ? r.text() : null; },
    readDataUrl: async (entry) => {
      const r = await fetch(zipUrl(path, entry));
      if (!r.ok) return null;
      const blob = await r.blob();
      const ext = entry.split('.').pop().toLowerCase();
      const type = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp', svg: 'image/svg+xml' }[ext];
      return new Promise((resolve) => {
        const fr = new FileReader();
        fr.onload = () => resolve(fr.result);
        fr.onerror = () => resolve(null);
        fr.readAsDataURL(type ? blob.slice(0, blob.size, type) : blob);
      });
    },
    parseXml: (text) => parser.parseFromString(text, 'application/xml'),
  };
}

const FONTS = ['Arial', 'Calibri', 'Cambria', 'Courier New', 'Georgia', 'Helvetica', 'Times New Roman', 'Verdana'];
const COLORS = [
  '#000000', '#434343', '#666666', '#999999', '#b7b7b7', '#d9d9d9', '#f3f3f3', '#ffffff',
  '#980000', '#ff0000', '#ff9900', '#ffff00', '#00ff00', '#00ffff', '#4a86e8', '#0000ff', '#9900ff', '#ff00ff',
  '#1f497d', '#4f81bd', '#c0504d', '#9bbb59', '#8064a2', '#4bacc6', '#f79646', '#2c3e50',
  '#e8f0fe', '#fce8e6', '#e6f4ea', '#fef7e0', '#f3e8fd', '#e0f2f1',
];
const FONT_SIZE_ATTR = { 1: 10, 2: 12, 3: 14, 4: 18, 5: 24, 6: 32, 7: 44 };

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
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const clone = (v) => JSON.parse(JSON.stringify(v));

// ---------- Conversão parágrafos ↔ HTML ----------
function fillCss(fill) {
  if (!fill || fill.type === 'none') return 'transparent';
  if (fill.type === 'solid') return fill.color || 'transparent';
  if (fill.type === 'gradient' && fill.stops?.length) {
    return `linear-gradient(${fill.angle ?? 180}deg, ${fill.stops.map((s) => `${s.color} ${s.pos}%`).join(', ')})`;
  }
  if (fill.type === 'image' && fill.src) return `center / cover no-repeat url("${fill.src}")`;
  return 'transparent';
}

function runToHtml(r) {
  if (r.type === 'break') return '<br>';
  if (r.type === 'math') {
    return `<span class="pptx-math" contenteditable="false" data-latex="${esc(r.latex || '')}" data-omml="${esc(r.omml || '')}"${r.display ? ' data-display="1"' : ''}>${esc(r.latex || '')}</span>`;
  }
  const st = [];
  if (r.font) st.push(`font-family:${fontStack(r.font)}`);
  if (r.size) st.push(`font-size:${r.size}pt`);
  if (r.color) st.push(`color:${r.color}`);
  if (r.background) st.push(`background-color:${r.background}`);
  if (r.bold === true) st.push('font-weight:700');
  else if (r.bold === false) st.push('font-weight:400');
  if (r.italic === true) st.push('font-style:italic');
  else if (r.italic === false) st.push('font-style:normal');
  const deco = [r.underline && 'underline', r.strike && 'line-through'].filter(Boolean).join(' ');
  if (deco) st.push(`text-decoration:${deco}`);
  if (r.caps) st.push('text-transform:uppercase');
  let html = esc(r.text || '');
  if (r.sup) html = `<sup>${html}</sup>`;
  else if (r.sub) html = `<sub>${html}</sub>`;
  if (st.length) html = `<span style="${esc(st.join(';'))}">${html}</span>`;
  if (r.link && /^(https?:|mailto:)/i.test(r.link)) html = `<a href="${esc(r.link)}">${html}</a>`;
  return html;
}

function paragraphsToHtml(paragraphs) {
  if (!paragraphs?.length) return '<p><br></p>';
  const out = [];
  let listTag = null;
  const closeList = () => { if (listTag) { out.push(`</${listTag}>`); listTag = null; } };

  for (const p of paragraphs) {
    const inner = (p.runs || []).map(runToHtml).join('') || '<br>';
    const st = [];
    if (p.align) st.push(`text-align:${p.align}`);
    if (p.level > 0 && !p.bullet) st.push(`margin-left:${p.level * 24}px`);
    const attr = st.length ? ` style="${st.join(';')}"` : '';

    if (p.bullet) {
      const want = p.bullet.kind === 'number' ? 'ol' : 'ul';
      if (listTag !== want) { closeList(); out.push(`<${want}>`); listTag = want; }
      out.push(`<li${attr}>${inner}</li>`);
    } else {
      closeList();
      out.push(`<p${attr}>${inner}</p>`);
    }
  }
  closeList();
  const clean = DOMPurify.sanitize(out.join(''), {
    ADD_ATTR: ['data-latex', 'data-omml', 'data-display', 'contenteditable'],
    FORBID_TAGS: ['style', 'script', 'form', 'input', 'button', 'iframe', 'object', 'embed'],
  });
  const tpl = document.createElement('template');
  tpl.innerHTML = clean;
  for (const el of tpl.content.querySelectorAll('.pptx-math[data-latex]')) {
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

function domToParagraphs(root) {
  const paragraphs = [];

  function walkInline(node, fmt, runs) {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.data.replace(/[\r\n]+/g, ' ');
      if (text) runs.push({ ...fmt, text });
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const tag = node.tagName;
    if (tag === 'BR') { runs.push({ type: 'break' }); return; }
    if (node.classList?.contains('pptx-math')) {
      runs.push({
        type: 'math',
        latex: node.dataset.latex || '',
        omml: node.dataset.omml || '',
        display: node.dataset.display === '1',
      });
      return;
    }
    const f = { ...fmt };
    if (tag === 'B' || tag === 'STRONG') f.bold = true;
    if (tag === 'I' || tag === 'EM') f.italic = true;
    if (tag === 'U' || tag === 'INS') f.underline = true;
    if (tag === 'S' || tag === 'STRIKE' || tag === 'DEL') f.strike = true;
    if (tag === 'SUP') f.sup = true;
    if (tag === 'SUB') f.sub = true;
    if (tag === 'A' && node.getAttribute('href')) f.link = node.getAttribute('href');
    if (tag === 'FONT') {
      if (node.getAttribute('color')) f.color = toHex(node.getAttribute('color')) || f.color;
      if (node.getAttribute('face')) f.font = firstFamily(node.getAttribute('face')) || f.font;
      if (node.getAttribute('size')) f.size = FONT_SIZE_ATTR[node.getAttribute('size')] || f.size;
    }
    const st = node.style;
    if (st.fontWeight) f.bold = st.fontWeight === 'bold' || Number(st.fontWeight) >= 600;
    if (st.fontStyle) f.italic = st.fontStyle === 'italic';
    const deco = `${st.textDecoration} ${st.textDecorationLine}`;
    if (deco.includes('underline')) f.underline = true;
    if (deco.includes('line-through')) f.strike = true;
    if (st.color) f.color = toHex(st.color) || f.color;
    if (st.backgroundColor) {
      const bg = toHex(st.backgroundColor);
      if (bg) f.background = bg; else delete f.background;
    }
    if (st.fontFamily) f.font = firstFamily(st.fontFamily) || f.font;
    if (st.fontSize) f.size = toPt(st.fontSize) || f.size;
    if (st.textTransform === 'uppercase') f.caps = true;
    for (const c of node.childNodes) walkInline(c, f, runs);
  }

  function pushPara(el, bullet) {
    const runs = [];
    for (const c of el.childNodes) {
      if (c.nodeType === Node.ELEMENT_NODE && (c.tagName === 'UL' || c.tagName === 'OL')) continue;
      walkInline(c, {}, runs);
    }
    while (runs.length && runs[runs.length - 1].type === 'break') runs.pop();
    const alignRaw = (el.style?.textAlign || el.getAttribute?.('align') || '').toLowerCase();
    const align = { left: 'left', start: 'left', center: 'center', right: 'right', end: 'right', justify: 'justify' }[alignRaw];
    const p = { runs };
    if (align) p.align = align;
    if (bullet) p.bullet = bullet;
    paragraphs.push(p);
  }

  function walkBlocks(parent, level = 0) {
    let loose = [];
    const flushLoose = () => {
      if (!loose.length) return;
      const runs = [];
      for (const n of loose) walkInline(n, {}, runs);
      while (runs.length && runs[runs.length - 1].type === 'break') runs.pop();
      if (runs.length) paragraphs.push({ runs });
      loose = [];
    };
    for (const n of parent.childNodes) {
      if (n.nodeType !== Node.ELEMENT_NODE) {
        if (n.nodeType === Node.TEXT_NODE && n.data.trim()) loose.push(n);
        continue;
      }
      const tag = n.tagName;
      if (tag === 'UL' || tag === 'OL') {
        flushLoose();
        const kind = tag === 'OL' ? 'number' : 'bullet';
        for (const li of n.children) {
          if (li.tagName === 'LI') {
            pushPara(li, { kind, level });
            for (const sub of li.children) if (sub.tagName === 'UL' || sub.tagName === 'OL') walkBlocks(sub, level + 1);
          }
        }
      } else if (['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE'].includes(tag)) {
        flushLoose();
        pushPara(n, null);
      } else {
        loose.push(n);
      }
    }
    flushLoose();
  }

  walkBlocks(root);
  return paragraphs.length ? paragraphs : [{ runs: [] }];
}

function elementPlainText(el) {
  if (el.type === 'shape') {
    return (el.paragraphs || []).map((p) => (p.runs || []).map((r) => (r.type === 'break' ? '\n' : r.type === 'math' ? (r.latex || '') : r.text || '')).join('')).join('\n').trim();
  }
  if (el.type === 'table') {
    return (el.rows || []).map((r) => (r.cells || []).map((c) =>
      (c.paragraphs || []).map((p) => (p.runs || []).map((rn) => (rn.type === 'math' ? (rn.latex || '') : rn.text || '')).join('')).join(' ').trim()).join(' | ')).join('\n').trim();
  }
  if (el.type === 'smartart') {
    return (el.shapes || []).map(elementPlainText).filter(Boolean).join('\n').trim();
  }
  if (el.type === 'chart') {
    return [el.chart?.title, ...(el.chart?.categories || [])].filter(Boolean).join(' ').trim();
  }
  if (el.type === 'media') return el.alt || '[Mídia]';
  if (el.type === 'image') return el.alt || '[Imagem]';
  return '';
}

function slideTitle(slide, idx) {
  for (const el of slide.elements || []) {
    if (el.type !== 'shape') continue;
    const t = elementPlainText(el).split('\n')[0]?.trim();
    if (t) return t.length > 48 ? `${t.slice(0, 48)}…` : t;
  }
  return `Slide ${idx + 1}`;
}

// ---------- Popovers (cor, forma, tabela) ----------
function openPopover(anchor, content) {
  const pop = h('div', { class: 'docx-pop' }, content);
  document.body.append(pop);
  const r = anchor.getBoundingClientRect();
  const pr = pop.getBoundingClientRect();
  pop.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - pr.width - 8))}px`;
  pop.style.top = `${Math.min(r.bottom + 4, window.innerHeight - pr.height - 8)}px`;
  const close = () => { pop.remove(); window.removeEventListener('pointerdown', onDown, true); window.removeEventListener('keydown', onKey); };
  const onDown = (e) => { if (!pop.contains(e.target) && !anchor.contains(e.target)) close(); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  setTimeout(() => { window.addEventListener('pointerdown', onDown, true); window.addEventListener('keydown', onKey); }, 0);
  return { close };
}

function colorPalette(onPick, allowNone) {
  return h('div', { class: 'docx-swatches' },
    allowNone && h('button', { type: 'button', class: 'docx-none', onClick: () => onPick(null) }, ico('eraser', 13), 'Sem cor'),
    h('div', { class: 'docx-grid' }, COLORS.map((c) =>
      h('button', { type: 'button', class: 'docx-swatch', style: { background: c }, title: c, 'aria-label': c, onClick: () => onPick(c) }))));
}

function tablePicker(onPick) {
  let rows = 3, cols = 3;
  const label = h('div', { class: 'docx-grid-label muted' }, '3 × 3');
  const cells = [];
  const paint = () => {
    label.textContent = `${rows} × ${cols}`;
    cells.forEach(({ el, r, c }) => el.classList.toggle('on', r <= rows && c <= cols));
  };
  const grid = h('div', { class: 'docx-table-grid' });
  for (let r = 1; r <= 6; r++) {
    for (let c = 1; c <= 8; c++) {
      const el = h('button', {
        type: 'button', class: 'docx-tcell',
        onMouseenter: () => { rows = r; cols = c; paint(); },
        onClick: () => onPick(rows, cols),
      });
      cells.push({ el, r, c });
      grid.append(el);
    }
  }
  paint();
  return h('div', null, grid, label);
}

// ---------- Formas SVG e Gráficos ----------
const SVG_NS = 'http://www.w3.org/2000/svg';
const SVG_PATHS = {
  triangle: 'M 50 2 L 98 98 L 2 98 Z',
  rtTriangle: 'M 2 2 L 98 98 L 2 98 Z',
  diamond: 'M 50 2 L 98 50 L 50 98 L 2 50 Z',
  rightArrow: 'M 2 28 L 64 28 L 64 8 L 98 50 L 64 92 L 64 72 L 2 72 Z',
  leftArrow: 'M 98 28 L 36 28 L 36 8 L 2 50 L 36 92 L 36 72 L 98 72 Z',
  upArrow: 'M 28 98 L 28 36 L 8 36 L 50 2 L 92 36 L 72 36 L 72 98 Z',
  downArrow: 'M 28 2 L 28 64 L 8 64 L 50 98 L 92 64 L 72 64 L 72 2 Z',
  star5: 'M 50 2 L 61.8 35.8 L 97.6 36.2 L 68.8 57.6 L 79.4 91.8 L 50 71 L 20.6 91.8 L 31.2 57.6 L 2.4 36.2 L 38.2 35.8 Z',
  parallelogram: 'M 18 2 L 98 2 L 82 98 L 2 98 Z',
  trapezoid: 'M 18 2 L 82 2 L 98 98 L 2 98 Z',
  chevron: 'M 2 2 L 76 2 L 98 50 L 76 98 L 2 98 L 24 50 Z',
  homePlate: 'M 2 2 L 76 2 L 98 50 L 76 98 L 2 98 Z',
  pentagon: 'M 50 2 L 98 37 L 80 98 L 20 98 L 2 37 Z',
  hexagon: 'M 22 2 L 78 2 L 98 50 L 78 98 L 22 98 L 2 50 Z',
  callout: 'M 2 2 L 98 2 L 98 76 L 44 76 L 26 98 L 30 76 L 2 76 Z',
  wedgeRectCallout: 'M 2 2 L 98 2 L 98 76 L 44 76 L 26 98 L 30 76 L 2 76 Z',
  wedgeRoundRectCallout: 'M 10 2 L 90 2 Q 98 2 98 10 L 98 68 Q 98 76 90 76 L 44 76 L 26 98 L 30 76 L 10 76 Q 2 76 2 68 L 2 10 Q 2 2 10 2 Z',
  borderCallout1: 'M 2 2 L 98 2 L 98 76 L 44 76 L 26 98 L 30 76 L 2 76 Z',
  borderCallout2: 'M 2 2 L 98 2 L 98 76 L 44 76 L 26 98 L 30 76 L 2 76 Z',
  borderCallout3: 'M 2 2 L 98 2 L 98 76 L 44 76 L 26 98 L 30 76 L 2 76 Z',
  cloudCallout: 'M 25 76 C 8 76 2 62 12 50 C 4 36 16 18 34 22 C 44 6 68 8 74 24 C 92 22 98 42 86 56 C 92 68 82 76 68 76 L 44 76 L 26 96 L 30 76 Z',
};

let svgGradSeq = 0;
function svgEl(tag, attrs = {}, children = []) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v != null && v !== false) node.setAttribute(k, String(v));
  }
  for (const c of children) if (c) node.append(c);
  return node;
}

function shadowCss(sh) {
  if (!sh) return '';
  return `${sh.dx || 0}px ${sh.dy || 0}px ${sh.blur || 0}px ${sh.color || 'rgba(0,0,0,0.35)'}`;
}

function shapeSvg(el) {
  const isCustom = el.shape === 'custom' && el.customGeom?.paths?.length;
  const presetD = SVG_PATHS[el.shape];
  if (!isCustom && !presetD) return null;

  const vw = isCustom ? (el.customGeom.w || 100) : 100;
  const vh = isCustom ? (el.customGeom.h || 100) : 100;
  const paths = isCustom ? el.customGeom.paths : [presetD];

  const svg = svgEl('svg', {
    class: 'pptx-shape-svg',
    viewBox: `0 0 ${vw} ${vh}`,
    preserveAspectRatio: 'none',
    'aria-hidden': 'true',
  });
  if (el.shadow) svg.style.filter = `drop-shadow(${shadowCss(el.shadow)})`;

  let fillVal = 'none';
  if (el.fill?.type === 'solid' && el.fill.color) {
    fillVal = el.fill.color;
  } else if (el.fill?.type === 'gradient' && el.fill.stops?.length) {
    const gid = `pptx-sg-${++svgGradSeq}`;
    const rad = ((Number(el.fill.angle) || 180) - 90) * (Math.PI / 180);
    const x1 = roundSvg(50 - Math.cos(rad) * 50);
    const y1 = roundSvg(50 - Math.sin(rad) * 50);
    const x2 = roundSvg(50 + Math.cos(rad) * 50);
    const y2 = roundSvg(50 + Math.sin(rad) * 50);
    const grad = svgEl('linearGradient', { id: gid, x1: `${x1}%`, y1: `${y1}%`, x2: `${x2}%`, y2: `${y2}%` },
      el.fill.stops.map((s) => svgEl('stop', { offset: `${s.pos}%`, 'stop-color': s.color })));
    svg.append(svgEl('defs', {}, [grad]));
    fillVal = `url(#${gid})`;
  }

  const strokeVal = el.border ? (el.border.color || '#000000') : 'none';
  const strokeW = el.border ? (el.border.width || 1) : 0;
  const dash = el.border?.style === 'dashed' ? '6 4' : el.border?.style === 'dotted' ? '2 3' : null;

  for (const d of paths) {
    svg.append(svgEl('path', {
      d,
      fill: fillVal,
      stroke: strokeVal,
      'stroke-width': strokeW || undefined,
      'stroke-dasharray': dash,
      'stroke-linejoin': 'round',
      'vector-effect': 'non-scaling-stroke',
    }));
  }
  return svg;
}
function roundSvg(n) { return Math.round(n * 100) / 100; }

function chartSvg(chart, width, height) {
  const w = Math.max(120, Math.round(width || 320));
  const hgt = Math.max(90, Math.round(height || 220));
  const svg = svgEl('svg', { class: 'pptx-chart-svg', viewBox: `0 0 ${w} ${hgt}` });
  svg.append(svgEl('rect', { x: 0, y: 0, width: w, height: hgt, fill: '#ffffff', rx: 4 }));

  const hasTitle = Boolean(chart.title);
  const cats = chart.categories || [];
  const series = chart.series || [];
  const showLegend = series.length > 1 || chart.kind === 'pie';
  const topPad = hasTitle ? 28 : 14;
  const botPad = showLegend ? 44 : 26;
  const leftPad = chart.kind === 'bar' ? 68 : 40;
  const rightPad = chart.kind === 'pie' && showLegend ? Math.min(130, Math.round(w * 0.36)) : 16;
  const pw = Math.max(40, w - leftPad - rightPad);
  const ph = Math.max(30, hgt - topPad - botPad);

  if (hasTitle) {
    const t = svgEl('text', { x: w / 2, y: 18, 'text-anchor': 'middle', 'font-size': 12, 'font-weight': 600, fill: '#1f2328' });
    t.textContent = chart.title;
    svg.append(t);
  }

  const allVals = series.flatMap((s) => s.values || []);
  const maxVal = Math.max(1, ...allVals);
  const minVal = Math.min(0, ...allVals);
  const span = Math.max(1e-6, maxVal - minVal);

  if (chart.kind === 'pie') {
    const vals = (series[0]?.values || []).map((v) => Math.max(0, v));
    const sum = vals.reduce((a, b) => a + b, 0) || 1;
    const cx = leftPad * 0.4 + pw / 2;
    const cy = topPad + ph / 2;
    const r = Math.max(16, Math.min(pw, ph) * 0.44);
    const PIE_COLORS = ['#2563eb', '#dc2626', '#16a34a', '#d97706', '#7c3aed', '#0891b2', '#db2777', '#4f46e5'];
    let ang = -Math.PI / 2;
    vals.forEach((v, i) => {
      const slice = (v / sum) * Math.PI * 2;
      const x1 = cx + r * Math.cos(ang);
      const y1 = cy + r * Math.sin(ang);
      ang += slice;
      const x2 = cx + r * Math.cos(ang);
      const y2 = cy + r * Math.sin(ang);
      const large = slice > Math.PI ? 1 : 0;
      const clr = PIE_COLORS[i % PIE_COLORS.length];
      if (vals.length === 1 || slice >= Math.PI * 1.999) {
        svg.append(svgEl('circle', { cx, cy, r, fill: clr }));
      } else if (slice > 0) {
        svg.append(svgEl('path', {
          d: `M ${cx} ${cy} L ${roundSvg(x1)} ${roundSvg(y1)} A ${r} ${r} 0 ${large} 1 ${roundSvg(x2)} ${roundSvg(y2)} Z`,
          fill: clr,
          stroke: '#ffffff',
          'stroke-width': 1.5,
        }));
      }
      if (i < 6) {
        const ly = topPad + 12 + i * 16;
        const lx = w - rightPad + 8;
        svg.append(svgEl('rect', { x: lx, y: ly - 8, width: 9, height: 9, rx: 2, fill: clr }));
        const lt = svgEl('text', { x: lx + 13, y: ly, 'font-size': 10, fill: '#374151' });
        lt.textContent = String(cats[i] ?? `Item ${i + 1}`).slice(0, 14);
        svg.append(lt);
      }
    });
    return svg;
  }

  if (chart.kind === 'bar') {
    const ticks = 4;
    for (let t = 0; t <= ticks; t++) {
      const gx = leftPad + (pw * t) / ticks;
      svg.append(svgEl('line', { x1: gx, y1: topPad, x2: gx, y2: topPad + ph, stroke: '#e5e7eb', 'stroke-width': 1 }));
      const lbl = svgEl('text', { x: gx, y: topPad + ph + 13, 'text-anchor': 'middle', 'font-size': 9.5, fill: '#6b7280' });
      lbl.textContent = String(Math.round((minVal + (span * t) / ticks) * 10) / 10);
      svg.append(lbl);
    }
    const nCat = Math.max(1, cats.length);
    const slotH = ph / nCat;
    const barH = Math.max(3, Math.min(20, (slotH * 0.72) / Math.max(1, series.length)));
    cats.forEach((cat, ci) => {
      const cy = topPad + ci * slotH + slotH / 2;
      const lbl = svgEl('text', { x: leftPad - 6, y: cy + 3, 'text-anchor': 'end', 'font-size': 10, fill: '#374151' });
      lbl.textContent = String(cat).slice(0, 10);
      svg.append(lbl);
      series.forEach((s, si) => {
        const v = Number(s.values?.[ci] ?? 0);
        const bw = Math.max(1, ((v - minVal) / span) * pw);
        const y0 = topPad + ci * slotH + (slotH - barH * series.length) / 2 + si * barH;
        svg.append(svgEl('rect', { x: leftPad, y: y0, width: bw, height: Math.max(2, barH - 1), fill: s.color || '#4f81bd', rx: 1.5 }));
      });
    });
  } else {
    // column ou line
    const ticks = 4;
    for (let t = 0; t <= ticks; t++) {
      const gy = topPad + ph - (ph * t) / ticks;
      svg.append(svgEl('line', { x1: leftPad, y1: gy, x2: leftPad + pw, y2: gy, stroke: '#e5e7eb', 'stroke-width': 1 }));
      const lbl = svgEl('text', { x: leftPad - 6, y: gy + 3, 'text-anchor': 'end', 'font-size': 9.5, fill: '#6b7280' });
      lbl.textContent = String(Math.round((minVal + (span * t) / ticks) * 10) / 10);
      svg.append(lbl);
    }
    const nCat = Math.max(1, cats.length);
    const slotW = pw / nCat;
    const zeroY = topPad + ph - ((0 - minVal) / span) * ph;

    if (chart.kind === 'line') {
      series.forEach((s) => {
        const pts = cats.map((_, ci) => {
          const v = Number(s.values?.[ci] ?? 0);
          const x = leftPad + ci * slotW + slotW / 2;
          const y = topPad + ph - ((v - minVal) / span) * ph;
          return [roundSvg(x), roundSvg(y)];
        });
        if (pts.length > 1) {
          svg.append(svgEl('polyline', {
            points: pts.map((p) => p.join(',')).join(' '),
            fill: 'none',
            stroke: s.color || '#4f81bd',
            'stroke-width': 2.2,
            'stroke-linejoin': 'round',
          }));
        }
        pts.forEach(([px, py]) => svg.append(svgEl('circle', { cx: px, cy: py, r: 3.2, fill: s.color || '#4f81bd', stroke: '#ffffff', 'stroke-width': 1 })));
      });
    } else {
      const barW = Math.max(4, Math.min(28, (slotW * 0.72) / Math.max(1, series.length)));
      cats.forEach((_, ci) => {
        series.forEach((s, si) => {
          const v = Number(s.values?.[ci] ?? 0);
          const vy = topPad + ph - ((v - minVal) / span) * ph;
          const bh = Math.max(1, Math.abs(zeroY - vy));
          const x0 = leftPad + ci * slotW + (slotW - barW * series.length) / 2 + si * barW;
          svg.append(svgEl('rect', { x: x0, y: Math.min(vy, zeroY), width: Math.max(2, barW - 1), height: bh, fill: s.color || '#4f81bd', rx: 1.5 }));
        });
      });
    }

    cats.forEach((cat, ci) => {
      const x = leftPad + ci * slotW + slotW / 2;
      const lbl = svgEl('text', { x, y: topPad + ph + 14, 'text-anchor': 'middle', 'font-size': 9.5, fill: '#374151' });
      lbl.textContent = String(cat).slice(0, 10);
      svg.append(lbl);
    });
  }

  if (showLegend) {
    let lx = leftPad;
    const ly = hgt - 10;
    series.forEach((s) => {
      if (lx > w - 40) return;
      svg.append(svgEl('rect', { x: lx, y: ly - 8, width: 9, height: 9, rx: 2, fill: s.color || '#4f81bd' }));
      const lt = svgEl('text', { x: lx + 12, y: ly, 'font-size': 9.5, fill: '#4b5563' });
      const label = (s.name || 'Série').slice(0, 14);
      lt.textContent = label;
      svg.append(lt);
      lx += 20 + label.length * 5.5;
    });
  }
  return svg;
}

// ---------- Renderização de um slide (palco, miniatura, apresentação ou PDF) ----------
function renderSlideElements(elements, { editable = false, filePath = '', selectedIdx = -1, editingIdx = -1, onSelect, onStartEdit, onElementChange, onTextInput, onPointerDrag, onResizeStart } = {}) {
  const frag = document.createDocumentFragment();
  (elements || []).forEach((el, idx) => {
    const style = {
      left: `${el.x}px`,
      top: `${el.y}px`,
      width: `${Math.max(4, el.w)}px`,
      height: `${Math.max(4, el.h)}px`,
    };
    if (el.rot) style.transform = `rotate(${el.rot}deg)`;

    const isSel = editable && idx === selectedIdx;
    const isEdit = editable && idx === editingIdx;

    if (el.type === 'image') {
      if (el.shadow) style.boxShadow = shadowCss(el.shadow);
      const box = h('div', {
        class: `pptx-el pptx-img ${isSel ? 'selected' : ''}`,
        style,
        'data-el-idx': String(idx),
      }, h('img', { src: el.src, alt: el.alt || '', draggable: 'false' }));
      if (editable) wireElementInteractions(box, idx, { isEdit: false, onSelect, onPointerDrag, onResizeStart, isSel });
      frag.append(box);
      return;
    }

    if (el.type === 'media') {
      const mediaUrl = filePath && el.mediaPart ? zipUrl(filePath, el.mediaPart) : '';
      const mediaNode = el.mediaKind === 'audio'
        ? h('div', { class: 'pptx-audio-wrap' },
          h('div', { class: 'pptx-audio-label' }, ico('volume-2', 14), el.alt || 'Áudio'),
          mediaUrl ? h('audio', { controls: true, preload: 'metadata', src: mediaUrl, onPointerdown: (e) => e.stopPropagation() }) : '')
        : (mediaUrl
          ? h('video', { controls: true, preload: 'metadata', poster: el.poster || undefined, src: mediaUrl, onPointerdown: (e) => { if (e.offsetY > Math.max(24, el.h - 42)) e.stopPropagation(); } })
          : h('div', { class: 'pptx-media-fallback' }, ico('film', 24), el.alt || 'Vídeo'));
      const box = h('div', {
        class: `pptx-el pptx-media ${isSel ? 'selected' : ''}`,
        style,
        'data-el-idx': String(idx),
      }, mediaNode);
      if (editable) wireElementInteractions(box, idx, { isEdit: false, onSelect, onPointerDrag, onResizeStart, isSel });
      frag.append(box);
      return;
    }

    if (el.type === 'smartart') {
      const box = h('div', {
        class: `pptx-el pptx-smartart ${isSel ? 'selected' : ''}`,
        style,
        'data-el-idx': String(idx),
      }, renderSlideElements(el.shapes || [], { editable: false, filePath }));
      if (editable) wireElementInteractions(box, idx, { isEdit: false, onSelect, onPointerDrag, onResizeStart, isSel });
      frag.append(box);
      return;
    }

    if (el.type === 'chart') {
      const box = h('div', {
        class: `pptx-el pptx-chart ${isSel ? 'selected' : ''}`,
        style,
        'data-el-idx': String(idx),
      }, chartSvg(el.chart, el.w, el.h));
      if (editable) wireElementInteractions(box, idx, { isEdit: false, onSelect, onPointerDrag, onResizeStart, isSel });
      frag.append(box);
      return;
    }

    if (el.type === 'table') {
      const colgroup = el.columns?.length
        ? h('colgroup', null, el.columns.map((w) => h('col', { style: { width: `${w}px` } })))
        : '';
      const tbody = h('tbody', null, (el.rows || []).map((row) =>
        h('tr', { style: row.height ? { height: `${row.height}px` } : undefined }, (row.cells || []).map((cell) => {
          const td = h('td', {
            colSpan: cell.colspan > 1 ? cell.colspan : undefined,
            rowSpan: cell.rowspan > 1 ? cell.rowspan : undefined,
            style: {
              background: cell.shade || undefined,
              verticalAlign: cell.valign || 'middle',
            },
          });
          td.innerHTML = paragraphsToHtml(cell.paragraphs);
          if (editable) {
            td.contentEditable = 'true';
            td.addEventListener('focus', () => onSelect?.(idx, true));
            td.addEventListener('input', () => {
              cell.paragraphs = domToParagraphs(td);
              onTextInput?.();
            });
            td.addEventListener('pointerdown', (e) => e.stopPropagation());
          }
          return td;
        }))));
      const box = h('div', {
        class: `pptx-el pptx-tbl-wrap ${isSel ? 'selected' : ''}`,
        style,
        'data-el-idx': String(idx),
      }, h('table', { class: 'pptx-table' }, colgroup, tbody));
      if (editable) wireElementInteractions(box, idx, { isEdit: false, onSelect, onPointerDrag, onResizeStart, isSel });
      frag.append(box);
      return;
    }

    // shape / caixa de texto
    const svg = shapeSvg(el);
    const shapeStyle = { ...style };
    if (!svg) {
      if (el.fill && el.fill.type !== 'none') shapeStyle.background = fillCss(el.fill);
      if (el.border) {
        if (el.shape === 'line') {
          shapeStyle.borderTop = `${el.border.width || 2}px ${el.border.style || 'solid'} ${el.border.color || '#000'}`;
        } else {
          shapeStyle.border = `${el.border.width || 1}px ${el.border.style || 'solid'} ${el.border.color || '#000'}`;
        }
      }
      if (el.shape === 'roundRect') shapeStyle.borderRadius = '12px';
      else if (el.shape === 'ellipse') shapeStyle.borderRadius = '50%';
      if (el.shadow) shapeStyle.boxShadow = shadowCss(el.shadow);
    }

    const justifyContent = el.valign === 'middle' ? 'center' : el.valign === 'bottom' ? 'flex-end' : 'flex-start';
    const textHost = h('div', { class: 'pptx-text', style: { justifyContent } });
    textHost.innerHTML = paragraphsToHtml(el.paragraphs);
    if (isEdit) {
      textHost.contentEditable = 'true';
      textHost.addEventListener('input', () => {
        el.paragraphs = domToParagraphs(textHost);
        onTextInput?.();
      });
      textHost.addEventListener('pointerdown', (e) => e.stopPropagation());
    }

    const box = h('div', {
      class: `pptx-el pptx-shape ${isSel ? 'selected' : ''} ${isEdit ? 'editing' : ''}`,
      style: shapeStyle,
      'data-el-idx': String(idx),
    }, svg || '', textHost);
    if (editable) {
      wireElementInteractions(box, idx, { isEdit, onSelect, onStartEdit, onPointerDrag, onResizeStart, isSel });
    }
    frag.append(box);
  });
  return frag;
}

function renderSlideContent(slide, opts = {}) {
  const frag = document.createDocumentFragment();
  if (slide.decorations?.length) {
    const decor = h('div', { class: 'pptx-decor-layer', 'aria-hidden': 'true' },
      renderSlideElements(slide.decorations, { editable: false, filePath: opts.filePath }));
    // Decorações não são elementos do slide: sem data-el-idx, senão `[data-el-idx="n"]` e a seleção
    // de área (que mapeia o índice para slide.elements) pegariam a decoração no lugar do elemento.
    decor.querySelectorAll('[data-el-idx]').forEach((n) => n.removeAttribute('data-el-idx'));
    frag.append(decor);
  }
  frag.append(renderSlideElements(slide.elements, opts));
  return frag;
}

const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
function wireElementInteractions(box, idx, { isEdit, onSelect, onStartEdit, onPointerDrag, onResizeStart, isSel }) {
  box.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.pptx-handle')) return;
    if (isEdit) return;
    e.stopPropagation();
    onSelect?.(idx, false);
    if (e.button === 0) onPointerDrag?.(e, idx);
  });
  if (onStartEdit) {
    box.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      onStartEdit(idx);
    });
  }
  if (isSel) {
    for (const dir of HANDLES) {
      const handle = h('div', { class: `pptx-handle h-${dir}`, 'data-dir': dir });
      handle.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
        e.preventDefault();
        onResizeStart?.(e, idx, dir);
      });
      box.append(handle);
    }
  }
}

// ---------- Fallback roving tabindex para toolbars sem focusgroup nativo ----------
function wireToolbarKeyboard(bar) {
  if ('focusGroup' in HTMLElement.prototype) return;
  const items = () => [...bar.querySelectorAll('button, select, input')].filter((el) => !el.hidden && el.offsetParent !== null);
  const init = items();
  init.forEach((b, i) => { b.tabIndex = i ? -1 : 0; });
  bar.addEventListener('focusin', ({ target }) => {
    const list = items();
    if (list.includes(target)) list.forEach((b) => { b.tabIndex = b === target ? 0 : -1; });
  });
  bar.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
    const list = items();
    const i = list.indexOf(document.activeElement);
    if (i < 0) return;
    const rtl = getComputedStyle(bar).direction === 'rtl';
    let next = -1;
    if (e.key === 'ArrowRight') next = (i + (rtl ? -1 : 1) + list.length) % list.length;
    else if (e.key === 'ArrowLeft') next = (i + (rtl ? 1 : -1) + list.length) % list.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = list.length - 1;
    if (next >= 0) {
      e.preventDefault();
      list[next].focus();
    }
  });
}

// ---------- Entrada principal ----------
export async function pptxView(body, path, ctx) {
  body.classList.add('flush');
  let model = { slideSize: { width: 960, height: 540 }, theme: { major: 'Arial', minor: 'Arial', colors: {} }, slides: [] };
  let activeIdx = 0;
  let selectedIdx = -1;
  let editingIdx = -1;
  let stageScale = 1;
  let mtime = 0;
  let dirty = false;
  let saving = false;
  let approvalPrompt = null;
  let pop = null;
  let showThumbs = localStorage.getItem(THUMBS_KEY) !== '0';
  let showNotes = false;
  const undoStack = [];
  const redoStack = [];
  let savedRange = null;

  // Arquivos fora do vault (abertos pelo Finder ou por "Abrir arquivo…") são somente leitura.
  const readOnly = isExternalPath(path);
  const approved = () => !readOnly && Boolean(fileMeta(path).pptxEdit);
  const currentSlide = () => model.slides[activeIdx] || null;
  const selectedEl = () => currentSlide()?.elements?.[selectedIdx] || null;

  function snapshot() {
    undoStack.push({ model: clone(model), activeIdx, selectedIdx });
    if (undoStack.length > 40) undoStack.shift();
    redoStack.length = 0;
    updateToolbarState();
  }

  // ----- Proteção ao original (igual ao docx-editor.js) -----
  function ensureApproval() {
    if (readOnly) { toast('Arquivo fora da pasta de estudo: somente leitura.'); return Promise.resolve(false); }
    if (approved()) return Promise.resolve(true);
    if (approvalPrompt) return approvalPrompt;
    approvalPrompt = new Promise((resolve) => {
      let done = false;
      const finish = (v) => { if (done) return; done = true; approvalPrompt = null; resolve(v); };
      const m = modal({
        title: 'Editar apresentação',
        body: h('p', { class: 'muted' }, 'O Lumen não altera materiais originais sem perguntar. Você quer editar este arquivo diretamente (uma cópia de segurança do original fica guardada) ou criar uma cópia editável ao lado?'),
        actions: [
          h('button', { class: 'btn', onClick: () => { finish(false); m.close(); } }, 'Cancelar'),
          h('button', { class: 'btn', onClick: async () => { m.close(); await editCopy(); finish(false); } }, 'Editar uma cópia'),
          h('button', { class: 'btn primary', onClick: () => { setFileMeta(path, { pptxEdit: true }); paintStatus(''); finish(true); m.close(); } }, 'Editar o original'),
        ],
        onClose: () => finish(false),
      });
    });
    return approvalPrompt;
  }

  async function editCopy() {
    try {
      const rel = await api.pptx.copyName(path);
      await api.pptx.write(rel, model, { sourcePath: path });
      setFileMeta(rel, { pptxEdit: true });
      toast(`Cópia criada: ${baseName(rel)}`);
      openFile(rel);
    } catch (err) { toast(err.message, { kind: 'error' }); }
  }

  // ----- Salvamento automático -----
  const statusEl = h('span', { class: 'muted', role: 'status' });
  const paintStatus = (text, err = false) => { statusEl.textContent = text; statusEl.className = err ? 'err' : 'muted'; };

  async function doSave() {
    if (!dirty || !approved()) return;
    saving = true;
    paintStatus('Salvando…');
    const p = api.pptx.write(path, model)
      .then((res) => { mtime = res.mtime; dirty = false; paintStatus('Salvo'); })
      .catch((err) => { paintStatus(`Erro ao salvar: ${err.message}`, true); toast(err.message, { kind: 'error' }); })
      .finally(() => { saving = false; pendingPptxSaves.delete(p); });
    pendingPptxSaves.add(p);
    await p;
  }
  const save = debounce(doSave, 900);

  function markDirty() {
    dirty = true;
    ctx.onDirty?.();
    paintStatus('Alterado…');
    save();
    updateOutline();
  }

  // ----- UI principal -----
  const thumbsEl = h('aside', { class: 'pptx-thumbs', 'aria-label': 'Miniaturas dos slides', 'data-scroll': 'thumbs' });
  const slideEl = h('div', { class: 'pptx-slide' });
  const slideFrame = h('div', { class: 'pptx-slide-frame' }, slideEl);
  const stageWrap = h('div', { class: 'pptx-stage-wrap' }, slideFrame);
  const notesInput = h('textarea', {
    class: 'pptx-notes-input',
    placeholder: 'Notas do apresentador para este slide…',
    'aria-label': 'Notas do apresentador',
  });
  const notesToggleBtn = h('button', { type: 'button', class: 'pptx-notes-toggle', onClick: () => { showNotes = !showNotes; paintNotesPanel(); } });
  const notesPanel = h('div', { class: 'pptx-notes' }, notesToggleBtn, notesInput);

  const slideCounter = h('span', { class: 'muted pptx-counter' });
  const prevBtn = h('button', { type: 'button', class: 'icon-btn tiny', title: 'Slide anterior', 'aria-label': 'Slide anterior', onClick: () => goToSlide(activeIdx - 1) }, ico('chevron-left', 13));
  const nextBtn = h('button', { type: 'button', class: 'icon-btn tiny', title: 'Próximo slide', 'aria-label': 'Próximo slide', onClick: () => goToSlide(activeIdx + 1) }, ico('chevron-right', 13));
  const foot = h('div', { class: 'pptx-foot' }, h('div', { class: 'pptx-foot-nav' }, prevBtn, slideCounter, nextBtn), statusEl);

  // ----- Toolbar (seguindo o guia toolbar: role="toolbar", focusgroup, role="group", aria-pressed) -----
  const tbtn = (icon, title, onClick, { toggle = false, extra } = {}) => {
    const b = h('button', {
      type: 'button',
      class: 'docx-btn',
      title,
      'aria-label': title,
      'aria-pressed': toggle ? 'false' : undefined,
      onMouseDown: (e) => e.preventDefault(),
      onClick,
    }, extra || ico(icon, 15));
    return b;
  };
  const sep = () => h('span', { class: 'docx-sep', role: 'separator', 'aria-orientation': 'vertical' });

  const fontSel = h('select', { class: 'docx-select font', title: 'Fonte', 'aria-label': 'Fonte' },
    FONTS.map((f) => h('option', { value: f, style: { fontFamily: fontStack(f) } }, f)));
  fontSel.addEventListener('change', () => execFormat('fontName', fontSel.value));

  const sizeIn = h('input', { type: 'text', class: 'docx-size', value: '18', title: 'Tamanho da fonte', 'aria-label': 'Tamanho da fonte' });
  sizeIn.addEventListener('change', () => {
    const n = Number(sizeIn.value);
    if (n >= 6 && n <= 160) applyFontSize(n);
  });

  const colorBar = h('span', { class: 'docx-colorbar', style: { background: '#000000' } });
  const hiBar = h('span', { class: 'docx-colorbar', style: { background: 'transparent' } });

  const bBold = tbtn('bold', 'Negrito (⌘B)', () => execFormat('bold'), { toggle: true });
  const bItalic = tbtn('italic', 'Itálico (⌘I)', () => execFormat('italic'), { toggle: true });
  const bUnder = tbtn('underline', 'Sublinhado (⌘U)', () => execFormat('underline'), { toggle: true });
  const bStrike = tbtn('strike', 'Tachado', () => execFormat('strikeThrough'), { toggle: true });
  const bColor = tbtn(null, 'Cor do texto', () => {
    pop?.close?.();
    pop = openPopover(bColor, colorPalette((c) => {
      pop?.close?.();
      if (c) { colorBar.style.background = c; execFormat('foreColor', c); }
    }, false));
  }, { extra: h('span', { class: 'docx-a' }, 'A', colorBar) });
  const bHi = tbtn(null, 'Cor de destaque', () => {
    pop?.close?.();
    pop = openPopover(bHi, colorPalette((c) => {
      pop?.close?.();
      hiBar.style.background = c || 'transparent';
      execFormat('hiliteColor', c || 'transparent');
    }, true));
  }, { extra: h('span', { class: 'docx-a' }, ico('highlighter', 13), hiBar) });

  const bAlignL = tbtn('align-left', 'Alinhar à esquerda', () => execFormat('justifyLeft'), { toggle: true });
  const bAlignC = tbtn('align-center', 'Centralizar', () => execFormat('justifyCenter'), { toggle: true });
  const bAlignR = tbtn('align-right', 'Alinhar à direita', () => execFormat('justifyRight'), { toggle: true });
  const bAlignJ = tbtn('align-justify', 'Justificar', () => execFormat('justifyFull'), { toggle: true });
  const bUl = tbtn('list', 'Lista com marcadores', () => execFormat('insertUnorderedList'), { toggle: true });
  const bOl = tbtn('list-ordered', 'Lista numerada', () => execFormat('insertOrderedList'), { toggle: true });
  const bLink = tbtn('link', 'Inserir link', insertLink);

  const bUndo = tbtn('undo', 'Desfazer (⌘Z)', doUndo);
  const bRedo = tbtn('redo', 'Refazer (⇧⌘Z)', doRedo);

  const bBg = tbtn('sun', 'Cor de fundo do slide', () => {
    pop?.close?.();
    pop = openPopover(bBg, colorPalette(async (c) => {
      pop?.close?.();
      if (!(await ensureApproval())) return;
      const s = currentSlide();
      if (!s) return;
      snapshot();
      s.background = { type: 'solid', color: c || '#ffffff' };
      renderStage(); renderThumbs(); markDirty();
    }, false));
  });

  const bShape = tbtn('layers', 'Inserir forma', () => {
    pop?.close?.();
    const menu = h('div', { class: 'pptx-shape-menu' },
      [
        ['rect', 'Retângulo'],
        ['roundRect', 'Retângulo arredondado'],
        ['ellipse', 'Elipse'],
        ['triangle', 'Triângulo'],
        ['diamond', 'Losango'],
        ['rightArrow', 'Seta para a direita'],
        ['star5', 'Estrela'],
        ['hexagon', 'Hexágono'],
        ['callout', 'Balão de chamada'],
      ].map(([shape, label]) => h('button', {
        type: 'button', class: 'docx-none',
        onClick: () => { pop?.close?.(); insertShape(shape); },
      }, label)));
    pop = openPopover(bShape, menu);
  });

  const bTable = tbtn('table', 'Inserir tabela', () => {
    pop?.close?.();
    pop = openPopover(bTable, tablePicker((r, c) => { pop?.close?.(); insertTable(r, c); }));
  });

  const bFill = tbtn('highlighter', 'Cor de preenchimento da forma', () => {
    if (!selectedEl() || selectedEl().type !== 'shape') return;
    pop?.close?.();
    pop = openPopover(bFill, colorPalette(async (c) => {
      pop?.close?.();
      if (!(await ensureApproval())) return;
      const el = selectedEl();
      if (!el || el.type !== 'shape') return;
      snapshot();
      el.fill = c ? { type: 'solid', color: c } : undefined;
      renderStage(); renderThumbs(); markDirty();
    }, true));
  });

  const bDelEl = tbtn('trash', 'Excluir elemento selecionado', deleteSelectedElement);
  const bThumbs = tbtn('sidebar', 'Mostrar/ocultar miniaturas (⌘⌥T)', () => toggleThumbs(), { toggle: true });
  const bPresent = tbtn('play', 'Apresentar slides', startPresentation);

  const toolbar = h('div', {
    class: 'docx-toolbar pptx-toolbar',
    role: 'toolbar',
    focusgroup: 'toolbar wrap',
    'aria-label': 'Ferramentas de apresentação',
  },
    h('div', { role: 'group', 'aria-label': 'Slides', class: 'pptx-tgroup' },
      tbtn('plus', 'Novo slide', () => addSlide(activeIdx + 1)),
      tbtn('copy', 'Duplicar slide', duplicateSlide),
      tbtn('trash', 'Excluir slide', deleteCurrentSlide),
      bBg),
    sep(),
    h('div', { role: 'group', 'aria-label': 'Histórico', class: 'pptx-tgroup' }, bUndo, bRedo),
    sep(),
    h('div', { role: 'group', 'aria-label': 'Inserir', class: 'pptx-tgroup' },
      tbtn('edit', 'Inserir caixa de texto', insertTextBox),
      bShape,
      tbtn('file-image', 'Inserir imagem', insertImageDialog),
      bTable),
    sep(),
    h('div', { role: 'group', 'aria-label': 'Fonte', class: 'pptx-tgroup' },
      fontSel,
      tbtn('minus', 'Diminuir fonte', () => bumpFontSize(-2)),
      sizeIn,
      tbtn('plus', 'Aumentar fonte', () => bumpFontSize(2)),
      bBold, bItalic, bUnder, bStrike, bColor, bHi),
    sep(),
    h('div', { role: 'group', 'aria-label': 'Parágrafo', class: 'pptx-tgroup' },
      bAlignL, bAlignC, bAlignR, bAlignJ, bUl, bOl, bLink),
    sep(),
    h('div', { role: 'group', 'aria-label': 'Elemento', class: 'pptx-tgroup' },
      bFill, bDelEl),
    sep(),
    h('div', { role: 'group', 'aria-label': 'Visualização', class: 'pptx-tgroup' },
      bThumbs, bPresent));

  wireToolbarKeyboard(toolbar);

  const center = h('div', { class: 'pptx-center' }, stageWrap, notesPanel);
  const main = h('div', { class: 'pptx-main' }, thumbsEl, center);
  const wrap = h('div', { class: 'pptx-wrap' }, toolbar, main, foot);
  body.append(wrap);

  // ----- Notas do apresentador -----
  function paintNotesPanel() {
    notesPanel.classList.toggle('open', showNotes);
    clear(notesToggleBtn).append(ico(showNotes ? 'chevron-down' : 'chevron-right', 12), 'Notas do apresentador');
    const s = currentSlide();
    notesInput.value = s?.notes || '';
  }
  notesInput.addEventListener('beforeinput', async (e) => {
    if (approved()) return;
    e.preventDefault();
    if (await ensureApproval()) notesInput.focus();
  });
  notesInput.addEventListener('input', () => {
    const s = currentSlide();
    if (!s || !approved()) return;
    s.notes = notesInput.value;
    markDirty();
  });

  // ----- Escala automática do palco -----
  function updateScale() {
    const { width: sw, height: sh } = model.slideSize;
    const availW = Math.max(120, stageWrap.clientWidth - 40);
    const availH = Math.max(100, stageWrap.clientHeight - 40);
    stageScale = Math.min(availW / sw, availH / sh, 1.5);
    slideFrame.style.width = `${Math.round(sw * stageScale)}px`;
    slideFrame.style.height = `${Math.round(sh * stageScale)}px`;
    slideEl.style.width = `${sw}px`;
    slideEl.style.height = `${sh}px`;
    slideEl.style.transform = `scale(${stageScale})`;
    ctx.onAreaLayoutChange?.();
  }
  const ro = new ResizeObserver(() => updateScale());
  ro.observe(stageWrap);
  ctx.cleanup.push(() => ro.disconnect());

  // ----- Renderização do palco e miniaturas -----
  function renderStage() {
    const slide = currentSlide();
    clear(slideEl);
    if (!slide) return;
    slideEl.style.background = fillCss(slide.background || { type: 'solid', color: '#ffffff' });
    slideEl.append(renderSlideContent(slide, {
      editable: !readOnly,
      filePath: path,
      selectedIdx,
      editingIdx,
      onSelect: (idx, isTable) => {
        if (editingIdx !== idx && !isTable) editingIdx = -1;
        selectedIdx = idx;
        renderStage();
        updateToolbarState();
      },
      onStartEdit: async (idx) => {
        if (!(await ensureApproval())) return;
        snapshot();
        selectedIdx = idx;
        editingIdx = idx;
        renderStage();
        const host = slideEl.querySelector(`[data-el-idx="${idx}"] .pptx-text`);
        if (host) { host.focus(); }
        updateToolbarState();
      },
      onTextInput: () => {
        markDirty();
        renderThumbAt(activeIdx);
      },
      onPointerDrag: startDragElement,
      onResizeStart: startResizeElement,
    }));
    updateScale();
    slideCounter.textContent = `${activeIdx + 1} / ${model.slides.length}`;
    prevBtn.disabled = activeIdx <= 0;
    nextBtn.disabled = activeIdx >= model.slides.length - 1;
    paintNotesPanel();
    updateToolbarState();
    ctx.onAreaLayoutChange?.();
  }

  let dragSlideIdx = -1;
  function buildThumbCard(slide, idx) {
    const sw = model.slideSize.width;
    const sh = model.slideSize.height;
    const thumbW = 128;
    const sc = thumbW / sw;
    const thumbH = Math.round(sh * sc);
    const preview = h('div', {
      class: 'pptx-thumb-slide',
      style: {
        width: `${sw}px`,
        height: `${sh}px`,
        transform: `scale(${sc})`,
        background: fillCss(slide.background || { type: 'solid', color: '#ffffff' }),
      },
    });
    preview.append(renderSlideContent(slide, { editable: false, filePath: path }));
    const frame = h('div', { class: 'pptx-thumb-frame', style: { width: `${thumbW}px`, height: `${thumbH}px` } }, preview);
    const card = h('div', {
      class: `pptx-thumb ${idx === activeIdx ? 'active' : ''}`,
      draggable: 'true',
      'data-slide-idx': String(idx),
      onClick: () => goToSlide(idx),
      onContextmenu: (e) => contextMenu(e, [
        { label: 'Novo slide abaixo', run: () => addSlide(idx + 1) },
        { label: 'Duplicar slide', run: () => { activeIdx = idx; duplicateSlide(); } },
        idx > 0 && { label: 'Mover para cima', run: () => moveSlide(idx, idx - 1) },
        idx < model.slides.length - 1 && { label: 'Mover para baixo', run: () => moveSlide(idx, idx + 1) },
        model.slides.length > 1 && '-',
        model.slides.length > 1 && { label: 'Excluir slide', danger: true, run: () => { activeIdx = idx; deleteCurrentSlide(); } },
      ].filter(Boolean)),
      onDragstart: (e) => { dragSlideIdx = idx; e.dataTransfer.effectAllowed = 'move'; card.classList.add('dragging'); },
      onDragend: () => { dragSlideIdx = -1; card.classList.remove('dragging'); thumbsEl.querySelectorAll('.drop-above, .drop-below').forEach((n) => n.classList.remove('drop-above', 'drop-below')); },
      onDragover: (e) => {
        if (dragSlideIdx < 0 || dragSlideIdx === idx) return;
        e.preventDefault();
        const r = card.getBoundingClientRect();
        const above = e.clientY < r.top + r.height / 2;
        card.classList.toggle('drop-above', above);
        card.classList.toggle('drop-below', !above);
      },
      onDragleave: () => card.classList.remove('drop-above', 'drop-below'),
      onDrop: (e) => {
        e.preventDefault();
        const from = dragSlideIdx;
        if (from < 0 || from === idx) return;
        const r = card.getBoundingClientRect();
        const above = e.clientY < r.top + r.height / 2;
        let to = above ? idx : idx + 1;
        if (from < to) to--;
        moveSlide(from, to);
      },
    }, h('span', { class: 'pptx-thumb-num' }, String(idx + 1)), frame);
    return card;
  }

  function renderThumbs() {
    thumbsEl.hidden = !showThumbs;
    bThumbs.setAttribute('aria-pressed', String(showThumbs));
    if (!showThumbs) return;
    clear(thumbsEl);
    model.slides.forEach((slide, idx) => thumbsEl.append(buildThumbCard(slide, idx)));
    thumbsEl.querySelector('.pptx-thumb.active')?.scrollIntoView({ block: 'nearest' });
  }

  const renderThumbAt = debounce((idx) => {
    if (!showThumbs) return;
    const old = thumbsEl.querySelector(`[data-slide-idx="${idx}"]`);
    const slide = model.slides[idx];
    if (old && slide) old.replaceWith(buildThumbCard(slide, idx));
  }, 250);

  function goToSlide(idx) {
    if (!model.slides.length) return;
    const next = Math.max(0, Math.min(model.slides.length - 1, idx));
    if (next === activeIdx && slideEl.childElementCount) return;
    activeIdx = next;
    selectedIdx = -1;
    editingIdx = -1;
    renderStage();
    thumbsEl.querySelectorAll('.pptx-thumb').forEach((el, i) => el.classList.toggle('active', i === activeIdx));
    thumbsEl.querySelector('.pptx-thumb.active')?.scrollIntoView({ block: 'nearest' });
  }

  function toggleThumbs() {
    showThumbs = !showThumbs;
    localStorage.setItem(THUMBS_KEY, showThumbs ? '1' : '0');
    renderThumbs();
    updateScale();
  }

  // ----- Arrastar e redimensionar elementos -----
  function startDragElement(e, idx) {
    const slide = currentSlide();
    const el = slide?.elements?.[idx];
    if (!el) return;
    const startX = e.clientX, startY = e.clientY;
    const origX = el.x, origY = el.y;
    let moved = false;
    let approvedMove = approved();

    const onMove = async (ev) => {
      const dx = (ev.clientX - startX) / stageScale;
      const dy = (ev.clientY - startY) / stageScale;
      if (!moved && Math.hypot(dx, dy) < 3) return;
      if (!approvedMove) {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        await ensureApproval();
        return;
      }
      if (!moved) { snapshot(); moved = true; }
      el.x = Math.round(origX + dx);
      el.y = Math.round(origY + dy);
      const node = slideEl.querySelector(`[data-el-idx="${idx}"]`);
      if (node) { node.style.left = `${el.x}px`; node.style.top = `${el.y}px`; }
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      if (moved) { markDirty(); renderThumbAt(activeIdx); }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }

  function startResizeElement(e, idx, dir) {
    const slide = currentSlide();
    const el = slide?.elements?.[idx];
    if (!el) return;
    const startX = e.clientX, startY = e.clientY;
    const orig = { x: el.x, y: el.y, w: el.w, h: el.h };
    let moved = false;
    let approvedMove = approved();

    const onMove = async (ev) => {
      const dx = (ev.clientX - startX) / stageScale;
      const dy = (ev.clientY - startY) / stageScale;
      if (!approvedMove) {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        await ensureApproval();
        return;
      }
      if (!moved) { snapshot(); moved = true; }
      let { x, y, w, h: ht } = orig;
      if (dir.includes('e')) w = Math.max(24, orig.w + dx);
      if (dir.includes('s')) ht = Math.max(20, orig.h + dy);
      if (dir.includes('w')) { const nw = Math.max(24, orig.w - dx); x = orig.x + (orig.w - nw); w = nw; }
      if (dir.includes('n')) { const nh = Math.max(20, orig.h - dy); y = orig.y + (orig.h - nh); ht = nh; }
      el.x = Math.round(x); el.y = Math.round(y); el.w = Math.round(w); el.h = Math.round(ht);
      const node = slideEl.querySelector(`[data-el-idx="${idx}"]`);
      if (node) {
        node.style.left = `${el.x}px`; node.style.top = `${el.y}px`;
        node.style.width = `${el.w}px`; node.style.height = `${el.h}px`;
      }
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      if (moved) {
        if (el.type === 'chart') renderStage();
        markDirty();
        renderThumbAt(activeIdx);
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }

  // Clique fora de elementos desmarca
  stageWrap.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.pptx-el')) return;
    if (selectedIdx !== -1 || editingIdx !== -1) {
      selectedIdx = -1;
      editingIdx = -1;
      renderStage();
    }
  });

  // ----- Formatação de texto (execCommand no elemento em edição) -----
  document.addEventListener('selectionchange', () => {
    const sel = document.getSelection();
    if (!sel?.rangeCount) return;
    const r = sel.getRangeAt(0);
    if (slideEl.contains(r.commonAncestorContainer)) {
      savedRange = r.cloneRange();
      updateToolbarState();
    }
  });

  function activeEditableHost() {
    const el = document.activeElement;
    if (el && slideEl.contains(el) && el.isContentEditable) return el;
    if (editingIdx >= 0) return slideEl.querySelector(`[data-el-idx="${editingIdx}"] .pptx-text`);
    return null;
  }

  function restoreSel(host) {
    host.focus();
    if (savedRange && host.contains(savedRange.commonAncestorContainer)) {
      const sel = document.getSelection();
      sel.removeAllRanges();
      sel.addRange(savedRange);
    }
  }

  function syncActiveHost(host) {
    const td = host.closest('td');
    if (td) {
      const elBox = td.closest('[data-el-idx]');
      const elIdx = Number(elBox?.dataset.elIdx);
      const tbl = currentSlide()?.elements?.[elIdx];
      if (tbl?.type === 'table') {
        const rIdx = td.parentElement.rowIndex;
        const cIdx = [...td.parentElement.children].indexOf(td);
        const cell = tbl.rows?.[rIdx]?.cells?.[cIdx];
        if (cell) cell.paragraphs = domToParagraphs(td);
      }
    } else if (editingIdx >= 0) {
      const el = currentSlide()?.elements?.[editingIdx];
      if (el?.type === 'shape') el.paragraphs = domToParagraphs(host);
    }
    markDirty();
    renderThumbAt(activeIdx);
  }

  async function execFormat(cmd, value = null) {
    if (!(await ensureApproval())) return;
    const host = activeEditableHost();
    if (!host) {
      // Se um shape estiver selecionado mas fora do modo texto, aplica a todos os runs dele
      const el = selectedEl();
      if (el?.type === 'shape') {
        snapshot();
        for (const p of el.paragraphs || []) {
          if (cmd === 'justifyLeft') p.align = 'left';
          else if (cmd === 'justifyCenter') p.align = 'center';
          else if (cmd === 'justifyRight') p.align = 'right';
          else if (cmd === 'justifyFull') p.align = 'justify';
          else {
            for (const r of p.runs || []) {
              if (r.type) continue;
              if (cmd === 'bold') r.bold = !r.bold;
              else if (cmd === 'italic') r.italic = !r.italic;
              else if (cmd === 'underline') r.underline = !r.underline;
              else if (cmd === 'strikeThrough') r.strike = !r.strike;
              else if (cmd === 'foreColor') r.color = value;
              else if (cmd === 'hiliteColor') r.background = value === 'transparent' ? undefined : value;
              else if (cmd === 'fontName') r.font = value;
            }
          }
        }
        renderStage(); renderThumbAt(activeIdx); markDirty();
      }
      return;
    }
    restoreSel(host);
    try { document.execCommand('styleWithCSS', false, true); } catch {}
    document.execCommand(cmd, false, value);
    syncActiveHost(host);
    updateToolbarState();
  }

  async function applyFontSize(pt) {
    if (!(await ensureApproval())) return;
    sizeIn.value = String(pt);
    const host = activeEditableHost();
    if (!host) {
      const el = selectedEl();
      if (el?.type === 'shape') {
        snapshot();
        for (const p of el.paragraphs || []) for (const r of p.runs || []) if (!r.type) r.size = pt;
        renderStage(); renderThumbAt(activeIdx); markDirty();
      }
      return;
    }
    restoreSel(host);
    try { document.execCommand('styleWithCSS', false, false); } catch {}
    document.execCommand('fontSize', false, '7');
    host.querySelectorAll('font[size="7"]').forEach((f) => {
      f.removeAttribute('size');
      f.style.fontSize = `${pt}pt`;
    });
    syncActiveHost(host);
  }

  function bumpFontSize(delta) {
    const cur = Number(sizeIn.value) || 18;
    applyFontSize(Math.max(8, Math.min(144, cur + delta)));
  }

  async function insertLink() {
    if (!(await ensureApproval())) return;
    const host = activeEditableHost();
    if (!host) { toast('Clique duas vezes em uma caixa de texto para inserir um link.'); return; }
    const url = await promptDialog({ title: 'Inserir link', label: 'URL', placeholder: 'https://…' });
    if (!url || !/^(https?:|mailto:)/i.test(url)) return;
    restoreSel(host);
    document.execCommand('createLink', false, url);
    syncActiveHost(host);
  }

  function updateToolbarState() {
    const hasEl = selectedIdx >= 0 && Boolean(selectedEl());
    const isShape = selectedEl()?.type === 'shape';
    bUndo.setAttribute('aria-disabled', String(undoStack.length === 0));
    bRedo.setAttribute('aria-disabled', String(redoStack.length === 0));
    bDelEl.setAttribute('aria-disabled', String(!hasEl));
    bFill.setAttribute('aria-disabled', String(!isShape));

    const host = activeEditableHost();
    if (host) {
      const q = (c) => { try { return document.queryCommandState(c); } catch { return false; } };
      bBold.setAttribute('aria-pressed', String(q('bold')));
      bItalic.setAttribute('aria-pressed', String(q('italic')));
      bUnder.setAttribute('aria-pressed', String(q('underline')));
      bStrike.setAttribute('aria-pressed', String(q('strikeThrough')));
      bAlignL.setAttribute('aria-pressed', String(q('justifyLeft')));
      bAlignC.setAttribute('aria-pressed', String(q('justifyCenter')));
      bAlignR.setAttribute('aria-pressed', String(q('justifyRight')));
      bAlignJ.setAttribute('aria-pressed', String(q('justifyFull')));
      bUl.setAttribute('aria-pressed', String(q('insertUnorderedList')));
      bOl.setAttribute('aria-pressed', String(q('insertOrderedList')));
      const sel = document.getSelection();
      const node = sel?.focusNode?.nodeType === 3 ? sel.focusNode.parentElement : sel?.focusNode;
      if (node && host.contains(node)) {
        const cs = getComputedStyle(node);
        const pt = toPt(cs.fontSize);
        if (pt) sizeIn.value = String(Math.round(pt));
        const fam = firstFamily(cs.fontFamily);
        if (fam && FONTS.includes(fam)) fontSel.value = fam;
      }
    } else {
      for (const b of [bBold, bItalic, bUnder, bStrike, bAlignL, bAlignC, bAlignR, bAlignJ, bUl, bOl]) {
        b.setAttribute('aria-pressed', 'false');
      }
    }
  }

  // ----- Operações em slides e elementos -----
  async function addSlide(atIdx) {
    if (!(await ensureApproval())) return;
    snapshot();
    const sw = model.slideSize.width;
    const sh = model.slideSize.height;
    const slide = {
      background: { type: 'solid', color: '#ffffff' },
      elements: [
        {
          type: 'shape', shape: 'rect', name: 'Título',
          x: Math.round(sw * 0.06), y: Math.round(sh * 0.08), w: Math.round(sw * 0.88), h: Math.round(sh * 0.16),
          valign: 'middle',
          paragraphs: [{ runs: [{ text: 'Título do slide', size: 32, bold: true, color: '#1f2328', font: 'Arial' }] }],
        },
        {
          type: 'shape', shape: 'rect', name: 'Conteúdo',
          x: Math.round(sw * 0.06), y: Math.round(sh * 0.28), w: Math.round(sw * 0.88), h: Math.round(sh * 0.62),
          valign: 'top',
          paragraphs: [{ bullet: { kind: 'bullet', char: '•', level: 0 }, runs: [{ text: 'Clique duas vezes para editar', size: 20, color: '#333333', font: 'Arial' }] }],
        },
      ],
      notes: '',
    };
    const pos = Math.max(0, Math.min(model.slides.length, atIdx));
    model.slides.splice(pos, 0, slide);
    activeIdx = pos;
    selectedIdx = -1;
    editingIdx = -1;
    renderThumbs();
    renderStage();
    markDirty();
  }

  async function duplicateSlide() {
    if (!(await ensureApproval())) return;
    const s = currentSlide();
    if (!s) return;
    snapshot();
    model.slides.splice(activeIdx + 1, 0, clone(s));
    activeIdx += 1;
    selectedIdx = -1;
    editingIdx = -1;
    renderThumbs();
    renderStage();
    markDirty();
  }

  async function deleteCurrentSlide() {
    if (model.slides.length <= 1) { toast('A apresentação precisa ter pelo menos um slide.'); return; }
    if (!(await ensureApproval())) return;
    snapshot();
    model.slides.splice(activeIdx, 1);
    activeIdx = Math.min(activeIdx, model.slides.length - 1);
    selectedIdx = -1;
    editingIdx = -1;
    renderThumbs();
    renderStage();
    markDirty();
  }

  async function moveSlide(from, to) {
    if (from === to || from < 0 || to < 0 || to >= model.slides.length) return;
    if (!(await ensureApproval())) return;
    snapshot();
    const [item] = model.slides.splice(from, 1);
    model.slides.splice(to, 0, item);
    activeIdx = to;
    selectedIdx = -1;
    editingIdx = -1;
    renderThumbs();
    renderStage();
    markDirty();
  }

  async function insertTextBox() {
    if (!(await ensureApproval())) return;
    const s = currentSlide();
    if (!s) return;
    snapshot();
    const el = {
      type: 'shape', shape: 'rect', name: 'Caixa de texto',
      x: 100, y: 120, w: 360, h: 90, valign: 'top',
      paragraphs: [{ runs: [{ text: 'Novo texto', size: 20, color: '#1f2328', font: 'Arial' }] }],
    };
    s.elements.push(el);
    selectedIdx = s.elements.length - 1;
    editingIdx = selectedIdx;
    renderStage();
    renderThumbAt(activeIdx);
    markDirty();
    slideEl.querySelector(`[data-el-idx="${editingIdx}"] .pptx-text`)?.focus();
  }

  async function insertShape(shape) {
    if (!(await ensureApproval())) return;
    const s = currentSlide();
    if (!s) return;
    snapshot();
    const el = {
      type: 'shape', shape, name: 'Forma',
      x: 160, y: 140, w: 220, h: 120, valign: 'middle',
      fill: { type: 'solid', color: '#e8f0fe' },
      border: { width: 1.5, color: '#4a86e8', style: 'solid' },
      paragraphs: [{ align: 'center', runs: [{ text: '', size: 18, color: '#1f2328', font: 'Arial' }] }],
    };
    s.elements.push(el);
    selectedIdx = s.elements.length - 1;
    editingIdx = -1;
    renderStage();
    renderThumbAt(activeIdx);
    markDirty();
  }

  function insertImageDialog() {
    const input = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/gif,image/webp,image/bmp' });
    input.addEventListener('change', async () => {
      const file = input.files?.[0];
      if (!file) return;
      if (!(await ensureApproval())) return;
      const src = await new Promise((resolve) => {
        const fr = new FileReader();
        fr.onload = () => resolve(fr.result);
        fr.onerror = () => resolve(null);
        fr.readAsDataURL(file);
      });
      if (!src) return;
      const img = new Image();
      img.onload = () => {
        const s = currentSlide();
        if (!s) return;
        snapshot();
        const maxW = Math.round(model.slideSize.width * 0.55);
        const maxH = Math.round(model.slideSize.height * 0.55);
        const ratio = Math.min(maxW / img.naturalWidth, maxH / img.naturalHeight, 1);
        const w = Math.max(40, Math.round(img.naturalWidth * ratio));
        const h2 = Math.max(40, Math.round(img.naturalHeight * ratio));
        s.elements.push({
          type: 'image',
          x: Math.round((model.slideSize.width - w) / 2),
          y: Math.round((model.slideSize.height - h2) / 2),
          w, h: h2, src, alt: file.name,
        });
        selectedIdx = s.elements.length - 1;
        editingIdx = -1;
        renderStage(); renderThumbAt(activeIdx); markDirty();
      };
      img.src = src;
    });
    input.click();
  }

  async function insertTable(rows, cols) {
    if (!(await ensureApproval())) return;
    const s = currentSlide();
    if (!s) return;
    snapshot();
    const w = Math.round(model.slideSize.width * 0.72);
    const colW = Math.round(w / cols);
    const rowH = 38;
    const el = {
      type: 'table',
      x: Math.round((model.slideSize.width - w) / 2),
      y: 120,
      w,
      h: rows * rowH,
      columns: Array.from({ length: cols }, () => colW),
      rows: Array.from({ length: rows }, (_, r) => ({
        height: rowH,
        cells: Array.from({ length: cols }, () => ({
          shade: r === 0 ? '#f1f3f4' : undefined,
          valign: 'middle',
          paragraphs: [{ runs: [{ text: '', size: 14, bold: r === 0, color: '#1f2328', font: 'Arial' }] }],
        })),
      })),
    };
    s.elements.push(el);
    selectedIdx = s.elements.length - 1;
    editingIdx = -1;
    renderStage(); renderThumbAt(activeIdx); markDirty();
  }

  async function deleteSelectedElement() {
    if (selectedIdx < 0) return;
    const s = currentSlide();
    if (!s || !s.elements[selectedIdx]) return;
    if (!(await ensureApproval())) return;
    snapshot();
    s.elements.splice(selectedIdx, 1);
    selectedIdx = -1;
    editingIdx = -1;
    renderStage(); renderThumbAt(activeIdx); markDirty();
  }

  function doUndo() {
    if (!undoStack.length) return;
    redoStack.push({ model: clone(model), activeIdx, selectedIdx });
    const prev = undoStack.pop();
    model = prev.model;
    activeIdx = Math.min(prev.activeIdx, model.slides.length - 1);
    selectedIdx = -1;
    editingIdx = -1;
    renderThumbs(); renderStage(); markDirty();
  }

  function doRedo() {
    if (!redoStack.length) return;
    undoStack.push({ model: clone(model), activeIdx, selectedIdx });
    const next = redoStack.pop();
    model = next.model;
    activeIdx = Math.min(next.activeIdx, model.slides.length - 1);
    selectedIdx = -1;
    editingIdx = -1;
    renderThumbs(); renderStage(); markDirty();
  }

  // ----- Modo Apresentação -----
  function startPresentation() {
    let idx = activeIdx;
    const presSlide = h('div', { class: 'pptx-slide' });
    const presFrame = h('div', { class: 'pptx-slide-frame' }, presSlide);
    const counter = h('span', { class: 'pptx-pres-count' });
    const overlay = h('div', { class: 'pptx-present', role: 'dialog', 'aria-label': 'Modo apresentação' },
      presFrame,
      h('div', { class: 'pptx-pres-bar' },
        h('button', { type: 'button', class: 'icon-btn', title: 'Anterior', onClick: (e) => { e.stopPropagation(); show(idx - 1); } }, ico('chevron-left', 16)),
        counter,
        h('button', { type: 'button', class: 'icon-btn', title: 'Próximo', onClick: (e) => { e.stopPropagation(); show(idx + 1); } }, ico('chevron-right', 16)),
        h('button', { type: 'button', class: 'icon-btn', title: 'Sair (Esc)', onClick: (e) => { e.stopPropagation(); close(); } }, ico('x', 16))));

    const resize = () => {
      const { width: sw, height: sh } = model.slideSize;
      const sc = Math.min((window.innerWidth - 32) / sw, (window.innerHeight - 32) / sh);
      presFrame.style.width = `${Math.round(sw * sc)}px`;
      presFrame.style.height = `${Math.round(sh * sc)}px`;
      presSlide.style.width = `${sw}px`;
      presSlide.style.height = `${sh}px`;
      presSlide.style.transform = `scale(${sc})`;
    };
    let firstShow = true;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const TR_CLASSES = ['pptx-tr-fade', 'pptx-tr-push-l', 'pptx-tr-push-r', 'pptx-tr-push-u', 'pptx-tr-push-d'];
    const show = (n) => {
      idx = Math.max(0, Math.min(model.slides.length - 1, n));
      const slide = model.slides[idx];
      clear(presSlide);
      presSlide.style.background = fillCss(slide.background || { type: 'solid', color: '#ffffff' });
      presSlide.append(renderSlideContent(slide, { editable: false, filePath: path }));
      presSlide.classList.remove(...TR_CLASSES);
      if (!firstShow && !reducedMotion && slide.transition) {
        const tr = slide.transition;
        void presSlide.offsetWidth;
        presSlide.style.setProperty('--pptx-tr-dur', `${Math.max(150, Math.min(2000, tr.duration || 400))}ms`);
        if (tr.kind === 'push' || tr.kind === 'slide') {
          const dir = ['l', 'r', 'u', 'd'].includes(tr.dir) ? tr.dir : 'l';
          presSlide.classList.add(`pptx-tr-push-${dir}`);
        } else {
          presSlide.classList.add('pptx-tr-fade');
        }
      }
      firstShow = false;
      counter.textContent = `${idx + 1} / ${model.slides.length}`;
      resize();
    };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); close(); }
      else if (['ArrowRight', 'ArrowDown', 'PageDown', ' '].includes(e.key)) { e.preventDefault(); show(idx + 1); }
      else if (['ArrowLeft', 'ArrowUp', 'PageUp'].includes(e.key)) { e.preventDefault(); show(idx - 1); }
      else if (e.key === 'Home') { e.preventDefault(); show(0); }
      else if (e.key === 'End') { e.preventDefault(); show(model.slides.length - 1); }
    };
    const close = () => {
      overlay.remove();
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', resize);
      goToSlide(idx);
    };
    overlay.addEventListener('click', () => show(idx + 1));
    document.body.append(overlay);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', resize);
    show(idx);
  }

  // ----- Atalhos de teclado -----
  const onKeyDown = (e) => {
    if (!wrap.offsetParent) return;
    if (document.querySelector('.pptx-present')) return;
    const inInput = e.target.isContentEditable || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'INPUT';
    const k = e.key.toLowerCase();
    const mod = isModKey(e);
    if (mod && !e.shiftKey && k === 's') { e.preventDefault(); save.flush(); return; }
    if (!inInput && mod && !e.shiftKey && k === 'z') { e.preventDefault(); doUndo(); return; }
    if (!inInput && mod && e.shiftKey && k === 'z') { e.preventDefault(); doRedo(); return; }
    if (e.key === 'Escape') {
      if (editingIdx >= 0) { editingIdx = -1; renderStage(); }
      else if (selectedIdx >= 0) { selectedIdx = -1; renderStage(); }
      return;
    }
    if (!inInput && (e.key === 'Backspace' || e.key === 'Delete') && selectedIdx >= 0) {
      e.preventDefault();
      deleteSelectedElement();
      return;
    }
    if (!inInput && (e.key === 'PageDown' || (e.key === 'ArrowDown' && selectedIdx < 0))) {
      e.preventDefault(); goToSlide(activeIdx + 1);
    } else if (!inInput && (e.key === 'PageUp' || (e.key === 'ArrowUp' && selectedIdx < 0))) {
      e.preventDefault(); goToSlide(activeIdx - 1);
    }
  };
  window.addEventListener('keydown', onKeyDown);
  ctx.cleanup.push(() => window.removeEventListener('keydown', onKeyDown));

  // ----- Busca no documento (⌘F) -----
  function pptxFindProvider(report) {
    let hits = [];
    let cur = -1;
    let lastQ = '';

    function focusHit(i) {
      if (!hits.length) { report(0, 0); return; }
      cur = (i + hits.length) % hits.length;
      const hit = hits[cur];
      goToSlide(hit.slideIdx);
      if (hit.elIdx >= 0) {
        selectedIdx = hit.elIdx;
        renderStage();
      } else if (hit.inNotes) {
        showNotes = true;
        paintNotesPanel();
      }
      report(cur + 1, hits.length);
    }

    return {
      search(q) {
        lastQ = String(q || '').trim().toLowerCase();
        hits = [];
        cur = -1;
        if (!lastQ) { report(0, 0); return; }
        model.slides.forEach((slide, sIdx) => {
          (slide.elements || []).forEach((el, eIdx) => {
            if (elementPlainText(el).toLowerCase().includes(lastQ)) hits.push({ slideIdx: sIdx, elIdx: eIdx });
          });
          if ((slide.notes || '').toLowerCase().includes(lastQ)) hits.push({ slideIdx: sIdx, elIdx: -1, inNotes: true });
        });
        focusHit(0);
      },
      next() { if (hits.length) focusHit(cur + 1); },
      prev() { if (hits.length) focusHit(cur - 1); },
      clear() { hits = []; cur = -1; lastQ = ''; report(0, 0); },
    };
  }

  // ----- Índice no inspetor -----
  const repaintSoon = debounce(() => ctx.repaintInspector?.(), 300);
  function updateOutline() {
    const next = model.slides.map((s, i) => ({ index: i, text: `${i + 1}. ${slideTitle(s, i)}` }));
    const sig = next.map((o) => o.text).join('|');
    if (sig === ctx.pptxOutlineSig) { ctx.pptxOutline = next; return; }
    ctx.pptxOutline = next;
    ctx.pptxOutlineSig = sig;
    repaintSoon();
  }

  // ----- API para o assistente (doc_read / doc_edit / doc_export_pdf) -----
  function createPptxDocApi() {
    const aiUndo = new Map();
    let seq = 0;
    let activeArea = null;

    function zoneInfo(m, z) {
      if (!z || z.kind !== 'pptx') return null;
      const slideNum = m.slides.indexOf(z.slideRef) + 1;
      if (slideNum <= 0) return { slide: 0, elements: new Set(), slideRect: null, inNotes: false };
      const elements = new Set();
      (z.slideRef.elements || []).forEach((el, idx) => {
        if (z.elementRefs?.has(el)) elements.add(idx + 1);
      });
      return {
        slide: slideNum,
        elements,
        slideRect: z.slideRect || null,
        inNotes: Boolean(z.inNotes),
      };
    }

    const liveZone = () => zoneInfo(model, activeArea?.zone);
    // Estado da zona para applyPptxOps; compartilha elementRefs com activeArea.zone (as mudanças ficam).
    const liveZoneState = () => (activeArea ? { ...(activeArea.zone || {}), restricted: Boolean(activeArea.restricted) } : null);

    function exportHtml() {
      const { width: sw, height: sh } = model.slideSize;
      const slidesHtml = model.slides.map((slide) => {
        const div = document.createElement('div');
        div.className = 'pptx-slide pptx-print-slide';
        div.style.width = `${sw}px`;
        div.style.height = `${sh}px`;
        div.style.background = fillCss(slide.background || { type: 'solid', color: '#ffffff' });
        div.append(renderSlideContent(slide, { editable: false, filePath: path }));
        return div.outerHTML;
      }).join('\n');
      return `<!doctype html><html><head><meta charset="utf-8"><style>
@page { size: ${sw}px ${sh}px; margin: 0; }
html, body { margin: 0; padding: 0; background: #fff; }
.pptx-print-slide { position: relative; overflow: hidden; page-break-after: always; break-after: page; font-family: Arial, Helvetica, sans-serif; color: #000; }
.pptx-print-slide:last-child { page-break-after: auto; break-after: auto; }
.pptx-decor-layer { position: absolute; inset: 0; pointer-events: none; }
.pptx-el { position: absolute; box-sizing: border-box; }
.pptx-shape { display: flex; flex-direction: column; overflow: hidden; }
.pptx-shape-svg { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; overflow: visible; }
.pptx-text { position: relative; z-index: 1; flex: 1; display: flex; flex-direction: column; padding: 5px 10px; line-height: 1.25; white-space: pre-wrap; overflow-wrap: break-word; }
.pptx-text p, .pptx-text li { margin: 0 0 0.25em; }
.pptx-text ul, .pptx-text ol { margin: 0; padding-left: 24px; }
.pptx-img img { width: 100%; height: 100%; object-fit: fill; display: block; }
.pptx-chart-svg { width: 100%; height: 100%; display: block; }
.pptx-table { width: 100%; height: 100%; border-collapse: collapse; table-layout: fixed; }
.pptx-table td { border: 1px solid #bdbdbd; padding: 4px 6px; overflow-wrap: break-word; }
.pptx-table td p { margin: 0; }
</style></head><body>${slidesHtml}</body></html>`;
    }

    function slidesPlainText(m) {
      const out = [];
      m.slides.forEach((slide, idx) => {
        out.push(`Slide ${idx + 1}:`);
        (slide.elements || []).forEach((el) => {
          const txt = elementPlainText(el).replace(/\s+/g, ' ').trim();
          if (txt) out.push(`  ${txt}`);
        });
        if (slide.notes?.trim()) out.push(`  Notas: ${slide.notes.trim()}`);
      });
      return out.join('\n');
    }

    // Aplica as operações do doc_edit em `targetModel` (o modelo real ou uma cópia, para a prévia do diff).
    // `zone`: estado da zona apontando para `targetModel` ({ restricted, kind, slideRef, elementRefs, slideRect,
    // inNotes }) ou null. A zona acompanha as operações (caixa nova entra, elemento apagado sai), igual na prévia.
    function applyPptxOps(targetModel, operations, zone = null) {
      const errors = [];
      let applied = 0;
      let jumpSlide = activeIdx;
      for (const op of operations) {
        try {
          if (zone?.restricted) {
            const check = validatePptxOpInZone(op, zoneInfo(targetModel, zone));
            if (!check.ok) throw new Error(check.error);
          }
          const sIdx = (Number(op.slide) || 1) - 1;
          switch (op.op) {
            case 'replace_text': {
              const slide = targetModel.slides[sIdx];
              const el = slide?.elements?.[(Number(op.element) || 1) - 1];
              if (!el || el.type !== 'shape') throw new Error(`Elemento ${op.slide}.${op.element} não encontrado.`);
              const find = String(op.find ?? '');
              const repl = String(op.replace ?? '');
              let count = 0;
              for (const p of el.paragraphs || []) {
                for (const r of p.runs || []) {
                  if (!r.text) continue;
                  if (op.all) {
                    if (r.text.includes(find)) { r.text = r.text.split(find).join(repl); count++; }
                  } else if (!count && r.text.includes(find)) {
                    r.text = r.text.replace(find, repl); count++;
                  }
                }
              }
              if (!count) throw new Error(`Trecho "${find.slice(0, 60)}" não encontrado no elemento ${op.slide}.${op.element}.`);
              jumpSlide = sIdx;
              applied++;
              break;
            }
            case 'set_text': {
              const slide = targetModel.slides[sIdx];
              const el = slide?.elements?.[(Number(op.element) || 1) - 1];
              if (!el || el.type !== 'shape') throw new Error(`Elemento ${op.slide}.${op.element} não encontrado.`);
              const baseRun = el.paragraphs?.[0]?.runs?.find((r) => !r.type) || { size: 20, color: '#1f2328', font: 'Arial' };
              const baseStyle = { ...baseRun }; delete baseStyle.text;
              el.paragraphs = String(op.text ?? '').split('\n').map((line) => ({
                align: el.paragraphs?.[0]?.align,
                runs: line ? [{ ...baseStyle, text: line }] : [],
              }));
              jumpSlide = sIdx;
              applied++;
              break;
            }
            case 'set_notes': {
              const slide = targetModel.slides[sIdx];
              if (!slide) throw new Error(`Slide ${op.slide} não existe.`);
              slide.notes = String(op.notes ?? '');
              jumpSlide = sIdx;
              applied++;
              break;
            }
            case 'add_slide': {
              const sw = targetModel.slideSize.width, sh = targetModel.slideSize.height;
              const elements = [];
              if (op.title) {
                elements.push({
                  type: 'shape', shape: 'rect', name: 'Título', placeholder: 'title',
                  x: Math.round(sw * 0.06), y: Math.round(sh * 0.08), w: Math.round(sw * 0.88), h: Math.round(sh * 0.16),
                  valign: 'middle',
                  paragraphs: [{ runs: [{ text: String(op.title), size: 32, bold: true, color: '#1f2328', font: 'Arial' }] }],
                });
              }
              if (op.body) {
                const lines = String(op.body).split('\n').filter((l) => l.trim());
                elements.push({
                  type: 'shape', shape: 'rect', name: 'Conteúdo', placeholder: 'body',
                  x: Math.round(sw * 0.06), y: Math.round(sh * 0.28), w: Math.round(sw * 0.88), h: Math.round(sh * 0.62),
                  valign: 'top',
                  paragraphs: lines.map((l) => {
                    const isBullet = /^[-*•]\s+/.test(l);
                    return {
                      bullet: isBullet ? { kind: 'bullet', char: '•', level: 0 } : undefined,
                      runs: [{ text: isBullet ? l.replace(/^[-*•]\s+/, '') : l, size: 20, color: '#333333', font: 'Arial' }],
                    };
                  }),
                });
              }
              const after = op.after != null ? Math.max(0, Math.min(targetModel.slides.length, Number(op.after))) : targetModel.slides.length;
              targetModel.slides.splice(after, 0, {
                background: { type: 'solid', color: op.background || '#ffffff' },
                elements,
                notes: op.notes ? String(op.notes) : '',
              });
              jumpSlide = after;
              applied++;
              break;
            }
            case 'delete_slide': {
              if (targetModel.slides.length <= 1) throw new Error('Não é possível apagar o único slide.');
              if (!targetModel.slides[sIdx]) throw new Error(`Slide ${op.slide} não existe.`);
              targetModel.slides.splice(sIdx, 1);
              jumpSlide = Math.min(sIdx, targetModel.slides.length - 1);
              applied++;
              break;
            }
            case 'add_text_box': {
              const slide = targetModel.slides[sIdx];
              if (!slide) throw new Error(`Slide ${op.slide} não existe.`);
              const sr = zone?.restricted ? zoneInfo(targetModel, zone)?.slideRect : null;
              const defX = sr ? sr.x : 80;
              const defY = sr ? sr.y : 120;
              const defW = sr ? Math.max(80, Math.min(400, sr.w)) : 400;
              const defH = sr ? Math.max(40, Math.min(120, sr.h)) : 100;
              const created = {
                type: 'shape', shape: 'rect', name: 'Caixa de texto',
                x: op.x != null ? Number(op.x) : defX,
                y: op.y != null ? Number(op.y) : defY,
                w: op.w != null ? Number(op.w) : defW,
                h: op.h != null ? Number(op.h) : defH,
                valign: 'top',
                paragraphs: String(op.text ?? '').split('\n').map((line) => ({
                  runs: [{ text: line, size: Number(op.size) || 20, bold: Boolean(op.bold), color: op.color || '#1f2328', font: 'Arial' }],
                })),
              };
              slide.elements.push(created);
              if (zone?.elementRefs && slide === zone.slideRef) zone.elementRefs.add(created);
              jumpSlide = sIdx;
              applied++;
              break;
            }
            case 'delete_element': {
              const slide = targetModel.slides[sIdx];
              const eIdx = (Number(op.element) || 1) - 1;
              if (!slide?.elements?.[eIdx]) throw new Error(`Elemento ${op.slide}.${op.element} não encontrado.`);
              const [removed] = slide.elements.splice(eIdx, 1);
              zone?.elementRefs?.delete(removed);
              jumpSlide = sIdx;
              applied++;
              break;
            }
            default:
              throw new Error(`Operação desconhecida: ${op.op}`);
          }
        } catch (err) {
          errors.push(err.message);
        }
      }
      return { applied, errors, jumpSlide };
    }

    return {
      kind: 'pptx',
      setZone(sel) { activeArea = sel || null; },
      info: () => {
        const lz = liveZone();
        return {
          arquivo: path,
          tipo: 'Apresentação do PowerPoint (.pptx)',
          editavel: true,
          slideAtual: activeIdx + 1,
          totalSlides: model.slides.length,
          selecao: (savedRange && !savedRange.collapsed && slideEl.contains(savedRange.commonAncestorContainer) ? savedRange.toString() : null),
          areaSelecionada: activeArea ? {
            label: activeArea.label,
            restrita: Boolean(activeArea.restricted),
            ...(lz ? { slide: lz.slide, elementos: [...lz.elements], notas: lz.inNotes } : {}),
          } : null,
        };
      },
      read({ from, to } = {}) {
        const total = model.slides.length;
        if (activeArea?.restricted) {
          const lz = liveZone();
          if (!lz || !lz.slide) {
            return `[MODO RESTRITO ATIVO — o slide selecionado não existe mais em ${path}.]`;
          }
          const slide = model.slides[lz.slide - 1];
          const elList = lz.elements.size ? formatRangeLabel([...lz.elements], 'elemento', 'elementos') : 'nenhum elemento';
          const out = [
            `[MODO RESTRITO ATIVO — atuação limitada exclusivamente ao Slide ${lz.slide} (${elList}${lz.inNotes ? ', notas' : ''}) de ${path}. O restante da apresentação está oculto e bloqueado para edição.]`,
            `\n=== Slide ${lz.slide} ===`,
          ];
          if (lz.slideRect) {
            out.push(`Região no slide: x=${lz.slideRect.x}, y=${lz.slideRect.y}, w=${lz.slideRect.w}, h=${lz.slideRect.h}`);
          }
          (slide.elements || []).forEach((el, i) => {
            if (!lz.elements.has(i + 1)) return;
            const label = el.type === 'table' ? `tabela ${el.rows?.length || 0}×${el.columns?.length || 0}`
              : el.type === 'image' ? 'imagem'
              : el.placeholder === 'title' || el.placeholder === 'ctrTitle' ? 'título'
              : 'texto';
            out.push(`[${lz.slide}.${i + 1}] (${label}) ${elementPlainText(el).replace(/\s+/g, ' ').trim()}`);
          });
          if (lz.inNotes) out.push(`Notas: ${slide.notes?.trim() || '(vazio)'}`);
          return out.join('\n');
        }
        const a = Math.max(1, Number(from) || 1);
        const b = Math.min(total, Number(to) || total);
        const out = [`Apresentação: ${path} — ${total} slide(s)${a > 1 || b < total ? ` (mostrando ${a}–${b})` : ''}. Slide atual: ${activeIdx + 1}.`];
        for (let s = a; s <= b; s++) {
          const slide = model.slides[s - 1];
          out.push(`\n=== Slide ${s} ===`);
          (slide.elements || []).forEach((el, i) => {
            const label = el.type === 'table' ? `tabela ${el.rows?.length || 0}×${el.columns?.length || 0}`
              : el.type === 'image' ? 'imagem'
              : el.type === 'chart' ? 'gráfico'
              : el.type === 'smartart' ? 'SmartArt'
              : el.type === 'media' ? 'mídia'
              : el.placeholder === 'title' || el.placeholder === 'ctrTitle' ? 'título'
              : 'texto';
            out.push(`[${s}.${i + 1}] (${label}) ${elementPlainText(el).replace(/\s+/g, ' ').trim()}`);
          });
          if (slide.notes?.trim()) out.push(`Notas: ${slide.notes.trim()}`);
        }
        return out.join('\n');
      },
      preview({ operations, summary }) {
        if (!Array.isArray(operations) || !operations.length) throw new Error('Nenhuma operação.');
        const before = slidesPlainText(model);
        const simModel = clone(model);
        // A zona é copiada para o slide e os elementos equivalentes da cópia (mesma ordem).
        let simZone = liveZoneState();
        if (simZone) {
          const sIdx = model.slides.indexOf(simZone.slideRef);
          const simSlide = sIdx >= 0 ? simModel.slides[sIdx] : undefined;
          const refs = simZone.elementRefs;
          simZone = {
            ...simZone,
            slideRef: simSlide,
            elementRefs: new Set(sIdx >= 0 && refs ? (model.slides[sIdx].elements || []).map((el, i) => (refs.has(el) ? simSlide.elements[i] : null)).filter(Boolean) : []),
          };
        }
        const { applied, errors } = applyPptxOps(simModel, operations, simZone);
        const after = slidesPlainText(simModel);
        return {
          before,
          after,
          applied,
          errors,
          summary: summary || '',
          result: `${applied} de ${operations.length} operações aplicadas.${errors.length ? `\nErros:\n- ${errors.join('\n- ')}` : ''}\n\nApresentação agora:\n${this.read()}`,
        };
      },
      async edit({ operations, summary }) {
        if (!Array.isArray(operations) || !operations.length) throw new Error('Nenhuma operação.');
        if (!(await ensureApproval())) throw new Error('O usuário não autorizou editar esta apresentação.');
        const before = clone(model);
        const prevZoneSlideIdx = activeArea?.zone?.slideRef ? model.slides.indexOf(activeArea.zone.slideRef) : -1;
        const prevZoneElIndices = prevZoneSlideIdx >= 0 && activeArea?.zone?.elementRefs
          ? (model.slides[prevZoneSlideIdx].elements || []).map((el, i) => (activeArea.zone.elementRefs.has(el) ? i : -1)).filter((i) => i >= 0)
          : null;
        const { applied, errors, jumpSlide } = applyPptxOps(model, operations, liveZoneState());

        if (applied) {
          activeIdx = Math.max(0, Math.min(model.slides.length - 1, jumpSlide));
          selectedIdx = -1;
          editingIdx = -1;
          renderThumbs();
          renderStage();
          markDirty();
        }
        const token = ++seq;
        if (applied) aiUndo.set(token, { model: before, slideIdx: prevZoneSlideIdx, elIndices: prevZoneElIndices });
        return {
          applied,
          errors,
          token: applied ? token : null,
          summary: summary || '',
          result: `${applied} de ${operations.length} operações aplicadas.${errors.length ? `\nErros:\n- ${errors.join('\n- ')}` : ''}\n\nApresentação agora:\n${this.read()}`,
        };
      },
      undo(token) {
        const entry = aiUndo.get(token);
        if (!entry) return false;
        model = entry.model;
        aiUndo.delete(token);
        if (activeArea?.zone && entry.slideIdx >= 0 && model.slides[entry.slideIdx]) {
          const slide = model.slides[entry.slideIdx];
          activeArea.zone.slideRef = slide;
          if (entry.elIndices) {
            activeArea.zone.elementRefs = new Set(entry.elIndices.map((i) => slide.elements?.[i]).filter(Boolean));
          }
        }
        activeIdx = Math.min(activeIdx, model.slides.length - 1);
        selectedIdx = -1;
        editingIdx = -1;
        renderThumbs();
        renderStage();
        markDirty();
        return true;
      },
      async exportPdf(name) {
        const base = (name || baseName(path).replace(/\.pptx$/i, '')).replace(/[\\/:*?"<>|]/g, '-');
        const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : '';
        return api.doc.exportPdf(`${dir}${base}.pdf`, exportHtml());
      },
    };
  }

  // ----- Carregar arquivo -----
  async function load() {
    const [res, info] = await Promise.all([pptxToModel(zipIo(path)), api.vault.stat(path)]);
    mtime = info.mtime;
    await registerPptxFonts(path, res.fonts || []);
    model = res;
    if (!model.slides.length) {
      model.slides = [{ background: { type: 'solid', color: '#ffffff' }, elements: [], notes: '' }];
    }
    activeIdx = Math.min(activeIdx, model.slides.length - 1);
    selectedIdx = -1;
    editingIdx = -1;
    dirty = false;
    paintStatus(approved() ? '' : 'Original');
    statusEl.title = approved() ? '' : 'Ao começar a editar, o Lumen pergunta se você quer editar o original ou uma cópia.';
    if (res.warnings?.length) {
      toast(`Esta apresentação tem ${res.warnings.join(', ')}. O editor não mostra esse conteúdo, que se perde ao salvar.`, { timeout: 6000 });
    }
    renderThumbs();
    renderStage();
    updateOutline();
  }

  ctx.findProvider = (report) => (ctx.pptxFind ||= pptxFindProvider(report));
  ctx.toggleThumbs = toggleThumbs;
  ctx.scrollToSlide = (i) => goToSlide(i);
  ctx.onExternalChange = async () => {
    try {
      const s = await api.vault.stat(path);
      if (s.mtime === mtime || saving) return;
      if (dirty) { paintStatus('Alterado no disco (mantendo a sua versão)'); return; }
      await load();
    } catch {}
  };
  ctx.cleanup.push(() => { save.flush(); pop?.close?.(); });
  ctx.docApi = createPptxDocApi();
  ctx.areaAdapter = {
    extract(rect) {
      const slide = currentSlide();
      if (!slide) return null;
      const sIdx = activeIdx + 1;
      const sr = slideEl.getBoundingClientRect();
      const hitSlide = rectsIntersect(sr, rect);
      const hitNotes = showNotes && rectsIntersect(notesInput.getBoundingClientRect(), rect);
      if (!hitSlide && !hitNotes) return null;

      const elementRefs = new Set();
      const elIndices = [];
      const textParts = [];
      const els = slide.elements || [];
      if (hitSlide) {
        for (const node of slideEl.querySelectorAll('.pptx-el')) {
          if (!rectsIntersect(node.getBoundingClientRect(), rect)) continue;
          const idx = Number(node.dataset.elIdx);
          const el = els[idx];
          if (!el) continue;
          elementRefs.add(el);
          elIndices.push(idx + 1);
          const t = elementPlainText(el).replace(/\s+/g, ' ').trim();
          if (t) textParts.push(`[${sIdx}.${idx + 1}] ${t}`);
        }
      }
      if (hitNotes && slide.notes?.trim()) textParts.push(`Notas: ${slide.notes.trim()}`);
      let slideRect = null;
      if (hitSlide && sr.width > 0 && sr.height > 0) {
        const cl = clampRect(rect, sr);
        const sc = stageScale || 1;
        slideRect = {
          x: Math.round((cl.left - sr.left) / sc),
          y: Math.round((cl.top - sr.top) / sc),
          w: Math.round(cl.width / sc),
          h: Math.round(cl.height / sc),
        };
      }
      const elLabel = formatRangeLabel(elIndices, 'elemento', 'elementos');
      const label = hitNotes && !elIndices.length
        ? `Slide ${sIdx} · Notas`
        : elLabel ? `Slide ${sIdx} · ${elLabel}` : `Slide ${sIdx} · Área`;
      return {
        label,
        scopeDetail: label,
        text: textParts.join('\n'),
        zone: { kind: 'pptx', slideRef: slide, elementRefs, slideRect, inNotes: hitNotes },
      };
    },
    isVisible(sel) {
      const z = sel?.zone;
      if (!z || z.kind !== 'pptx') return true;
      return currentSlide() === z.slideRef;
    },
    jumpTo(sel) {
      const z = sel?.zone;
      if (!z?.slideRef) return;
      const idx = model.slides.indexOf(z.slideRef);
      if (idx >= 0) {
        goToSlide(idx);
        if (z.inNotes && !showNotes) { showNotes = true; paintNotesPanel(); }
      }
    },
    refresh(sel) {
      const z = sel?.zone;
      if (!z || z.kind !== 'pptx' || !z.slideRef) return null;
      const sIdx = model.slides.indexOf(z.slideRef) + 1;
      if (sIdx <= 0) return null;
      const elIndices = [];
      const textParts = [];
      (z.slideRef.elements || []).forEach((el, idx) => {
        if (!z.elementRefs?.has(el)) return;
        elIndices.push(idx + 1);
        const t = elementPlainText(el).replace(/\s+/g, ' ').trim();
        if (t) textParts.push(`[${sIdx}.${idx + 1}] ${t}`);
      });
      if (z.inNotes && z.slideRef.notes?.trim()) textParts.push(`Notas: ${z.slideRef.notes.trim()}`);
      const elLabel = formatRangeLabel(elIndices, 'elemento', 'elementos');
      const label = z.inNotes && !elIndices.length ? `Slide ${sIdx} · Notas` : elLabel ? `Slide ${sIdx} · ${elLabel}` : `Slide ${sIdx} · Área`;
      return { label, scopeDetail: label, text: textParts.join('\n') };
    },
  };
  if (window.__lumen) (window.__lumen.docApis ||= {})[path] = ctx.docApi;
  return load();
}

// Cria uma apresentação vazia e a abre.
export async function createPptxIn(dir) {
  const name = await promptDialog({ title: 'Nova apresentação', label: `Em ${dir || 'pasta de estudo'}`, placeholder: 'Apresentação sem título' });
  if (!name) return null;
  try {
    const rel = await api.pptx.create(dir, name);
    setFileMeta(rel, { pptxEdit: true });
    openFile(rel);
    return rel;
  } catch (err) { toast(err.message, { kind: 'error' }); return null; }
}
