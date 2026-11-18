// Documentos do Word (.docx): leitura para HTML editável e gravação a partir de um modelo de blocos.
//
// Leitura: o mammoth monta a árvore do documento (parágrafos, runs, listas, tabelas, imagens); o HTML é
// gerado aqui para manter o que o editor sabe editar: alinhamento, recuo, fonte, tamanho, realce, cor.
// Gravação: o renderer serializa o editor num modelo simples (ver `writeDocx`) e a biblioteca `docx`
// monta o arquivo. A ida e volta perde o que o editor não representa (cabeçalhos/rodapés, notas,
// comentários, caixas de texto, configuração de página), por isso o renderer avisa antes de gravar
// por cima de um original e aqui fica uma cópia de segurança.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const mammoth = require('mammoth');
const docx = require('docx');

// ---------- Leitura ----------

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// Cores de realce do Word (w:highlight) e o valor CSS correspondente.
const HIGHLIGHT = {
  yellow: '#ffff00', green: '#00ff00', cyan: '#00ffff', magenta: '#ff00ff', blue: '#0000ff', red: '#ff0000',
  darkBlue: '#000080', darkCyan: '#008080', darkGreen: '#008000', darkMagenta: '#800080', darkRed: '#800000',
  darkYellow: '#808000', darkGray: '#808080', lightGray: '#c0c0c0', black: '#000000', white: '#ffffff',
};

// O mammoth não lê a cor direta dos runs; o Lumen grava a cor também como estilo de caractere
// "Lumen cor RRGGBB", que volta aqui pelo nome do estilo.
const COLOR_STYLE = /^Lumen cor ([0-9A-Fa-f]{6})$/;
const colorStyleId = (hex) => `LumenCor${hex.toUpperCase()}`;

const TWIP_PX = 1 / 15; // 1440 twips por polegada, 96 px por polegada

function paragraphTag(p) {
  const name = String(p.styleName || p.styleId || '').trim();
  const m = /^(?:heading|título|titulo|ttulo)\s*([1-6])$/i.exec(name) || /^Heading([1-6])$/.exec(p.styleId || '');
  if (m) return `h${m[1]}`;
  if (/^(title|título|titulo|ttulo)$/i.test(name)) return 'h1 class="doc-title"';
  if (/^(subtitle|subtítulo|subtitulo)$/i.test(name)) return 'p class="doc-subtitle"';
  return 'p';
}

function paragraphStyle(p, inList) {
  const css = [];
  const align = { center: 'center', right: 'right', end: 'right', both: 'justify', distribute: 'justify' }[p.alignment];
  if (align) css.push(`text-align:${align}`);
  if (!inList) {
    const start = Number(p.indent?.start) || 0;
    if (start > 0) css.push(`margin-left:${Math.round(start * TWIP_PX)}px`);
    const first = Number(p.indent?.firstLine) || 0;
    if (first > 0) css.push(`text-indent:${Math.round(first * TWIP_PX)}px`);
  }
  return css.length ? ` style="${css.join(';')}"` : '';
}

async function renderInline(nodes, out) {
  for (const n of nodes) {
    if (n.type === 'text') out.push(esc(n.value));
    else if (n.type === 'tab') out.push('\t');
    else if (n.type === 'break') out.push(n.breakType === 'page' ? '<hr class="page-break">' : '<br>');
    else if (n.type === 'checkbox') out.push(n.checked ? '☒' : '☐');
    else if (n.type === 'image') {
      try {
        const data = await n.readAsBase64String();
        const type = n.contentType || 'image/png';
        if (/^image\/(png|jpe?g|gif|bmp)$/.test(type)) out.push(`<img src="data:${type};base64,${data}" alt="${esc(n.altText || '')}">`);
      } catch {}
    } else if (n.type === 'hyperlink') {
      const href = n.href || (n.anchor ? `#${n.anchor}` : '');
      const inner = [];
      await renderInline(n.children || [], inner);
      out.push(href ? `<a href="${esc(href)}">${inner.join('')}</a>` : inner.join(''));
    } else if (n.type === 'run') {
      const inner = [];
      await renderInline(n.children || [], inner);
      let html = inner.join('');
      if (!html) continue;
      const css = [];
      const color = COLOR_STYLE.exec(n.styleName || '');
      if (color) css.push(`color:#${color[1].toLowerCase()}`);
      if (n.font) css.push(`font-family:${esc(JSON.stringify(n.font))}`);
      if (n.fontSize) css.push(`font-size:${n.fontSize}pt`);
      if (n.highlight && HIGHLIGHT[n.highlight]) css.push(`background-color:${HIGHLIGHT[n.highlight]}`);
      if (n.isAllCaps) css.push('text-transform:uppercase');
      if (n.isSmallCaps) css.push('font-variant:small-caps');
      if (n.isBold) html = `<b>${html}</b>`;
      if (n.isItalic) html = `<i>${html}</i>`;
      if (n.isUnderline) html = `<u>${html}</u>`;
      if (n.isStrikethrough) html = `<s>${html}</s>`;
      if (n.verticalAlignment === 'superscript') html = `<sup>${html}</sup>`;
      if (n.verticalAlignment === 'subscript') html = `<sub>${html}</sub>`;
      out.push(css.length ? `<span style="${css.join(';')}">${html}</span>` : html);
    } else if (n.children) {
      await renderInline(n.children, out);
    }
  }
}

async function renderParagraphInner(p) {
  const inner = [];
  await renderInline(p.children || [], inner);
  return inner.join('') || '<br>';
}

async function renderParagraph(p) {
  const tag = paragraphTag(p);
  return `<${tag}${paragraphStyle(p, false)}>${await renderParagraphInner(p)}</${tag.split(' ')[0]}>`;
}

// Converte uma sequência de elementos de corpo, agrupando parágrafos numerados em listas aninhadas.
async function renderBlocks(children) {
  const out = [];
  const stack = []; // listas abertas: { tag, level }
  const closeTo = (level) => {
    while (stack.length && stack[stack.length - 1].level > level) out.push(`</li></${stack.pop().tag}>`);
  };
  for (const node of children) {
    if (node.type === 'paragraph' && node.numbering) {
      const level = Number(node.numbering.level) || 0;
      const tag = node.numbering.isOrdered ? 'ol' : 'ul';
      closeTo(level);
      const top = stack[stack.length - 1];
      if (top && top.level === level && top.tag !== tag) { out.push(`</li></${stack.pop().tag}>`); }
      const cur = stack[stack.length - 1];
      if (cur && cur.level === level) out.push('</li>');
      else { stack.push({ tag, level }); out.push(`<${tag}>`); }
      out.push(`<li${paragraphStyle(node, true)}>${await renderParagraphInner(node)}`);
      continue;
    }
    closeTo(-1);
    if (node.type === 'paragraph') out.push(await renderParagraph(node));
    else if (node.type === 'table') out.push(await renderTable(node));
    else if (node.children) out.push(await renderBlocks(node.children));
  }
  closeTo(-1);
  return out.join('');
}

async function renderTable(table) {
  const rows = [];
  for (const row of table.children || []) {
    if (row.type !== 'tableRow') continue;
    const cells = [];
    for (const cell of row.children || []) {
      if (cell.type !== 'tableCell') continue;
      const span = [cell.colSpan > 1 && `colspan="${cell.colSpan}"`, cell.rowSpan > 1 && `rowspan="${cell.rowSpan}"`].filter(Boolean).join(' ');
      cells.push(`<td${span ? ` ${span}` : ''}>${(await renderBlocks(cell.children || [])) || '<p><br></p>'}</td>`);
    }
    rows.push(`<tr>${cells.join('')}</tr>`);
  }
  return `<table><tbody>${rows.join('')}</tbody></table>`;
}

// Abre o .docx e devolve { html, warnings }. Avisa sobre conteúdo que o editor não mantém.
async function readDocx(abs) {
  let tree = null;
  const buffer = await fsp.readFile(abs);
  const res = await mammoth.convertToHtml({ buffer }, {
    // Só queremos a árvore: o HTML do mammoth é descartado (devolver um documento vazio poupa o trabalho).
    transformDocument: (doc) => { tree = doc; return { ...doc, children: [] }; },
  });
  const warnings = new Set();
  const visit = (n) => {
    if (n.type === 'noteReference') warnings.add('notas de rodapé');
    if (n.type === 'commentReference') warnings.add('comentários');
    (n.children || []).forEach(visit);
  };
  if (tree) visit(tree);
  for (const m of res.messages || []) if (/text ?box|wps:txbx/i.test(m.message)) warnings.add('caixas de texto');
  const html = tree ? await renderBlocks(tree.children || []) : '';
  return { html: html || '<p><br></p>', warnings: [...warnings] };
}

async function extractText(abs) {
  const res = await mammoth.extractRawText({ path: abs });
  return res.value;
}

// ---------- Gravação ----------
//
// Modelo (vem do renderer, `renderer/js/docx-editor.js`):
//   { blocks: Block[] }
//   Block = { type: 'paragraph', style?: 'normal'|'title'|'subtitle'|'h1'..'h6', align?, indent? (px),
//             firstLine? (px), list?: { kind: 'bullet'|'number', level, id }, runs: Run[] }
//         | { type: 'table', rows: [{ cells: [{ blocks: Block[], colspan?, rowspan? }] }] }
//         | { type: 'pagebreak' }
//   Run   = { text, bold?, italic?, underline?, strike?, sup?, sub?, color? ('#rrggbb'), highlight? (nome do Word),
//             background? ('#rrggbb'), font?, size? (pt), link? }
//         | { type: 'break' } | { type: 'tab' }
//         | { type: 'image', data (base64), mime, width, height }

const PX_TWIP = 15;
const HEADINGS = {
  title: docx.HeadingLevel.TITLE, h1: docx.HeadingLevel.HEADING_1, h2: docx.HeadingLevel.HEADING_2,
  h3: docx.HeadingLevel.HEADING_3, h4: docx.HeadingLevel.HEADING_4, h5: docx.HeadingLevel.HEADING_5, h6: docx.HeadingLevel.HEADING_6,
};
const ALIGN = { center: docx.AlignmentType.CENTER, right: docx.AlignmentType.RIGHT, justify: docx.AlignmentType.JUSTIFIED, left: docx.AlignmentType.LEFT };
const IMAGE_TYPE = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/gif': 'gif', 'image/bmp': 'bmp' };
const HEX = /^#?([0-9a-f]{6})$/i;

// Realce: o nome do Word mais próximo da cor pedida (o realce do Word só tem essas cores).
function nearestHighlight(hex) {
  const m = HEX.exec(hex || '');
  if (!m) return null;
  const rgb = (h) => [0, 2, 4].map((i) => Number.parseInt(h.replace('#', '').slice(i, i + 2), 16));
  const [r, g, b] = rgb(m[1]);
  let best = null;
  let bestD = Infinity;
  for (const [name, css] of Object.entries(HIGHLIGHT)) {
    if (name === 'black' || name === 'white') continue;
    const [R, G, B] = rgb(css);
    const d = (r - R) ** 2 + (g - G) ** 2 + (b - B) ** 2;
    if (d < bestD) { bestD = d; best = name; }
  }
  return best;
}

function buildRuns(runs, ctx) {
  const out = [];
  let linkGroup = null;
  const push = (child, link) => {
    if (link) {
      if (!linkGroup || linkGroup.link !== link) {
        linkGroup = { link, children: [] };
        out.push(linkGroup);
      }
      linkGroup.children.push(child);
    } else {
      linkGroup = null;
      out.push(child);
    }
  };
  for (const r of runs || []) {
    if (r.type === 'break') { push(new docx.TextRun({ break: 1 }), null); continue; }
    if (r.type === 'tab') { push(new docx.TextRun({ children: [new docx.Tab()] }), null); continue; }
    if (r.type === 'image') {
      const type = IMAGE_TYPE[r.mime];
      if (!type || !r.data) continue;
      push(new docx.ImageRun({
        type,
        data: Buffer.from(r.data, 'base64'),
        transformation: { width: Math.max(1, Math.round(r.width || 200)), height: Math.max(1, Math.round(r.height || 200)) },
      }), null);
      continue;
    }
    if (!r.text) continue;
    const color = HEX.exec(r.color || '')?.[1]?.toUpperCase();
    if (color) ctx.colors.add(color);
    const highlight = r.highlight && HIGHLIGHT[r.highlight] ? r.highlight : nearestHighlight(r.background);
    const parts = String(r.text).split('\t');
    const children = [];
    parts.forEach((t, i) => { if (i) children.push(new docx.Tab()); if (t) children.push(t); });
    push(new docx.TextRun({
      children,
      bold: Boolean(r.bold) || undefined,
      italics: Boolean(r.italic) || undefined,
      underline: r.underline ? {} : undefined,
      strike: Boolean(r.strike) || undefined,
      superScript: Boolean(r.sup) || undefined,
      subScript: Boolean(r.sub) || undefined,
      color: color || (r.link ? '1155CC' : undefined),
      style: color ? colorStyleId(color) : undefined,
      highlight: highlight || undefined,
      font: r.font || undefined,
      size: r.size ? Math.round(Number(r.size) * 2) : undefined,
    }), r.link && /^(https?:|mailto:)/i.test(r.link) ? r.link : null);
  }
  return out.map((x) => (x instanceof docx.TextRun || x instanceof docx.ImageRun ? x
    : new docx.ExternalHyperlink({ link: x.link, children: x.children.map((c) => c) })));
}

function buildParagraph(b, ctx) {
  const opts = { children: buildRuns(b.runs, ctx) };
  if (HEADINGS[b.style]) opts.heading = HEADINGS[b.style];
  if (b.style === 'subtitle') opts.style = 'Subtitle';
  if (ALIGN[b.align]) opts.alignment = ALIGN[b.align];
  if (b.list) {
    const level = Math.min(8, Math.max(0, Number(b.list.level) || 0));
    if (b.list.kind === 'number') {
      if (!ctx.listInstances.has(b.list.id)) ctx.listInstances.set(b.list.id, ctx.listInstances.size + 1);
      opts.numbering = { reference: 'lumen-number', level, instance: ctx.listInstances.get(b.list.id) };
    } else {
      opts.numbering = { reference: 'lumen-bullet', level };
    }
  } else if (b.indent > 0 || b.firstLine > 0) {
    opts.indent = { left: Math.round((b.indent || 0) * PX_TWIP) || undefined, firstLine: Math.round((b.firstLine || 0) * PX_TWIP) || undefined };
  }
  return new docx.Paragraph(opts);
}

function buildBlocks(blocks, ctx) {
  const out = [];
  for (const b of blocks || []) {
    if (b.type === 'pagebreak') out.push(new docx.Paragraph({ children: [new docx.PageBreak()] }));
    else if (b.type === 'table') {
      const rows = (b.rows || []).filter((r) => r.cells?.length).map((r) => new docx.TableRow({
        children: r.cells.map((c) => new docx.TableCell({
          children: (() => { const k = buildBlocks(c.blocks, ctx); return k.length ? k : [new docx.Paragraph('')]; })(),
          columnSpan: c.colspan > 1 ? c.colspan : undefined,
          rowSpan: c.rowspan > 1 ? c.rowspan : undefined,
        })),
      }));
      if (rows.length) {
        out.push(new docx.Table({ rows, width: { size: 100, type: docx.WidthType.PERCENTAGE } }));
        out.push(new docx.Paragraph('')); // o Word exige um parágrafo depois de uma tabela no fim de uma célula/documento
      }
    } else out.push(buildParagraph(b, ctx));
  }
  return out;
}

const BULLETS = ['●', '○', '■'];
function listLevels(kind) {
  return Array.from({ length: 9 }, (_, level) => ({
    level,
    format: kind === 'number' ? [docx.LevelFormat.DECIMAL, docx.LevelFormat.LOWER_LETTER, docx.LevelFormat.LOWER_ROMAN][level % 3] : docx.LevelFormat.BULLET,
    text: kind === 'number' ? `%${level + 1}.` : BULLETS[level % 3],
    alignment: docx.AlignmentType.LEFT,
    style: { paragraph: { indent: { left: 720 * (level + 1), hanging: 360 } } },
  }));
}

async function buildDocx(model) {
  const ctx = { colors: new Set(), listInstances: new Map() };
  const children = buildBlocks(model?.blocks, ctx);
  const doc = new docx.Document({
    creator: 'Lumen',
    styles: {
      default: { document: { run: { font: 'Arial', size: 22 } } },
      characterStyles: [...ctx.colors].map((hex) => ({
        id: colorStyleId(hex), name: `Lumen cor ${hex}`, basedOn: 'DefaultParagraphFont', run: { color: hex },
      })),
    },
    numbering: {
      config: [
        { reference: 'lumen-bullet', levels: listLevels('bullet') },
        { reference: 'lumen-number', levels: listLevels('number') },
      ],
    },
    sections: [{ children: children.length ? children : [new docx.Paragraph('')] }],
  });
  return docx.Packer.toBuffer(doc);
}

// Grava de forma atômica. Antes da primeira gravação de um arquivo que já existia nesta execução,
// guarda uma cópia do original em `backupDir`.
const backedUp = new Set();
async function writeDocx(abs, model, { backupDir } = {}) {
  if (!/\.docx$/i.test(abs)) throw new Error('Só é possível salvar arquivos .docx.');
  const buffer = await buildDocx(model);
  if (backupDir && !backedUp.has(abs) && fs.existsSync(abs)) {
    await fsp.mkdir(backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    await fsp.copyFile(abs, path.join(backupDir, `${stamp} ${path.basename(abs)}`));
    backedUp.add(abs);
  }
  await fsp.mkdir(path.dirname(abs), { recursive: true });
  const tmp = `${abs}.lumen-tmp`;
  await fsp.writeFile(tmp, buffer);
  await fsp.rename(tmp, abs);
  backedUp.add(abs);
  const s = await fsp.stat(abs);
  return { mtime: s.mtimeMs };
}

module.exports = { readDocx, writeDocx, buildDocx, extractText, nearestHighlight, HIGHLIGHT };
