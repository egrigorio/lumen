// Documentos do Word (.docx): gravação a partir do modelo de blocos do editor e extração de texto.
//
// A leitura (.docx → HTML) fica em `renderer/js/lib/docx-read.js`, que roda no renderer lendo as partes
// do pacote por lumen://zip. Aqui, o renderer manda o modelo montado por `serialize` (docx-editor.js) e
// a biblioteca `docx` monta o arquivo. Antes da primeira gravação por cima de um arquivo existente nesta
// execução, aqui fica uma cópia de segurança em `backupDir`.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const mammoth = require('mammoth');
const docx = require('docx');
const JSZip = require('jszip');

async function extractText(abs) {
  const res = await mammoth.extractRawText({ path: abs });
  return res.value;
}

// ---------- Modelo ----------
//   { page?: { width, height, top, right, bottom, left } (px), base?: { font, size (pt) }, blocks: Block[] }
//   Block = { type: 'paragraph', style?: 'normal'|'title'|'subtitle'|'h1'..'h6', align?, indent? (px), right? (px),
//             firstLine? (px, negativo = deslocamento), before? (px), after? (px),
//             line?: { multiple } | { exact (pt) }, shade? ('#rrggbb'),
//             list?: { kind: 'bullet'|'number', level, id, format?, start? }, runs: Run[] }
//         | { type: 'table', width? (px), columns?: px[], margins?: { top, right, bottom, left } (px),
//             rows: [{ height? (px), cells: [{ blocks, colspan?, rowspan?, shade?, valign?,
//                                              borders?: { top|right|bottom|left: { width (px), color, style } | null } }] }] }
//         | { type: 'pagebreak' }
//   Run   = { text, bold?, italic?, underline?, strike?, sup?, sub?, color?, background?, font?, size? (pt), caps?, link? }
//         | { type: 'break' } | { type: 'tab' } | { type: 'image', data (base64), mime, width, height }

const PX_TWIP = 15;
const twip = (px) => Math.round((Number(px) || 0) * PX_TWIP);
const HEADINGS = {
  title: docx.HeadingLevel.TITLE, h1: docx.HeadingLevel.HEADING_1, h2: docx.HeadingLevel.HEADING_2,
  h3: docx.HeadingLevel.HEADING_3, h4: docx.HeadingLevel.HEADING_4, h5: docx.HeadingLevel.HEADING_5, h6: docx.HeadingLevel.HEADING_6,
};
const ALIGN = { center: docx.AlignmentType.CENTER, right: docx.AlignmentType.RIGHT, justify: docx.AlignmentType.JUSTIFIED, left: docx.AlignmentType.LEFT };
const IMAGE_TYPE = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/gif': 'gif', 'image/bmp': 'bmp' };
const HEX = /^#?([0-9a-f]{6})$/i;
const hex = (c) => HEX.exec(c || '')?.[1]?.toUpperCase();

// Cores de realce do Word: um fundo igual a uma delas vira realce; os demais viram sombreamento do trecho.
const HIGHLIGHT = {
  yellow: 'FFFF00', green: '00FF00', cyan: '00FFFF', magenta: 'FF00FF', blue: '0000FF', red: 'FF0000',
  darkBlue: '000080', darkCyan: '008080', darkGreen: '008000', darkMagenta: '800080', darkRed: '800000',
  darkYellow: '808000', darkGray: '808080', lightGray: 'C0C0C0', black: '000000',
};
const HIGHLIGHT_BY_HEX = Object.fromEntries(Object.entries(HIGHLIGHT).map(([k, v]) => [v, k]));

const toggle = (v) => (v === true ? true : v === false ? false : undefined);

function buildRuns(runs, ctx) {
  const out = [];
  let group = null;
  const push = (child, link) => {
    if (link) {
      if (!group || group.link !== link) { group = { isLinkGroup: true, link, children: [] }; out.push(group); }
      group.children.push(child);
    } else { group = null; out.push(child); }
  };
  for (const r of runs || []) {
    if (r.type === 'break') { push(new docx.TextRun({ break: 1 }), null); continue; }
    if (r.type === 'tab') { push(new docx.TextRun({ children: [new docx.Tab()] }), null); continue; }
    if (r.type === 'footnoteRef') {
      if (r.id != null && ctx?.footnoteIds?.has(String(r.id))) push(new docx.FootnoteReferenceRun(Number(r.id)), null);
      continue;
    }
    if (r.type === 'commentStart') {
      if (r.id != null && ctx?.commentIds?.has(String(r.id))) push(new docx.CommentRangeStart(Number(r.id)), null);
      continue;
    }
    if (r.type === 'commentEnd') {
      if (r.id != null && ctx?.commentIds?.has(String(r.id))) push(new docx.CommentRangeEnd(Number(r.id)), null);
      continue;
    }
    if (r.type === 'commentRef') {
      if (r.id != null && ctx?.commentIds?.has(String(r.id))) push(new docx.CommentReference(Number(r.id)), null);
      continue;
    }
    if (r.type === 'math') {
      if (r.omml) {
        try {
          const comp = docx.ImportedXmlComponent.fromXmlString(r.omml);
          if (comp?.root?.[0]) { push(comp.root[0], null); continue; }
        } catch {}
      }
      if (r.latex) push(new docx.TextRun(r.latex), null);
      continue;
    }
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
    const bg = hex(r.background);
    const parts = String(r.text).split('\t');
    const children = [];
    parts.forEach((t, i) => { if (i) children.push(new docx.Tab()); if (t) children.push(t); });
    const link = r.link && /^(https?:|mailto:)/i.test(r.link) ? r.link : null;
    push(new docx.TextRun({
      children,
      bold: toggle(r.bold),
      italics: toggle(r.italic),
      underline: r.underline ? {} : undefined,
      strike: r.strike ? true : undefined,
      superScript: r.sup ? true : undefined,
      subScript: r.sub ? true : undefined,
      allCaps: r.caps ? true : undefined,
      color: hex(r.color) || (link ? '1155CC' : undefined),
      highlight: bg && HIGHLIGHT_BY_HEX[bg] ? HIGHLIGHT_BY_HEX[bg] : undefined,
      shading: bg && !HIGHLIGHT_BY_HEX[bg] ? { type: docx.ShadingType.CLEAR, fill: bg, color: 'auto' } : undefined,
      font: r.font || undefined,
      size: r.size ? Math.round(Number(r.size) * 2) : undefined,
    }), link);
  }
  return out.map((x) => (x?.isLinkGroup ? new docx.ExternalHyperlink({ link: x.link, children: x.children }) : x));
}

function buildParagraph(b, ctx) {
  const opts = { children: buildRuns(b.runs, ctx) };
  if (HEADINGS[b.style]) opts.heading = HEADINGS[b.style];
  if (b.style === 'subtitle') opts.style = 'Subtitle';
  if (ALIGN[b.align]) opts.alignment = ALIGN[b.align];
  const spacing = {};
  if (b.before) spacing.before = twip(b.before);
  if (b.after) spacing.after = twip(b.after);
  if (b.line?.multiple) { spacing.line = Math.round(b.line.multiple * 240); spacing.lineRule = docx.LineRuleType.AUTO; }
  else if (b.line?.exact) { spacing.line = Math.round(b.line.exact * 20); spacing.lineRule = docx.LineRuleType.EXACT; }
  // Sem espaçamento explícito, zera o do estilo (o editor mostra o que está no bloco).
  opts.spacing = { before: spacing.before || 0, after: spacing.after || 0, ...spacing };
  if (hex(b.shade)) opts.shading = { type: docx.ShadingType.CLEAR, fill: hex(b.shade), color: 'auto' };
  if (b.list) {
    const level = Math.min(8, Math.max(0, Number(b.list.level) || 0));
    opts.numbering = { reference: ctx.listRef(b.list), level };
  } else {
    const indent = {};
    if (b.indent > 0) indent.left = twip(b.indent);
    if (b.right > 0) indent.right = twip(b.right);
    if (b.firstLine > 0) indent.firstLine = twip(b.firstLine);
    if (b.firstLine < 0) indent.hanging = twip(-b.firstLine);
    if (Object.keys(indent).length) opts.indent = indent;
  }
  return new docx.Paragraph(opts);
}

const BORDER_STYLE = { solid: docx.BorderStyle.SINGLE, dashed: docx.BorderStyle.DASHED, dotted: docx.BorderStyle.DOTTED, double: docx.BorderStyle.DOUBLE };
function border(b) {
  if (!b) return { style: docx.BorderStyle.NONE, size: 0, color: 'auto' };
  return { style: BORDER_STYLE[b.style] || docx.BorderStyle.SINGLE, size: Math.max(2, Math.round(Number(b.width || 1) * 0.75 * 8)), color: hex(b.color) || '000000' };
}

function buildTable(b, ctx) {
  const rows = (b.rows || []).filter((r) => r.cells?.length);
  if (!rows.length) return [];
  const cols = Math.max(...rows.map((r) => r.cells.reduce((n, c) => n + (c.colspan || 1), 0)));
  const widths = b.columns?.length === cols ? b.columns.map(twip) : Array.from({ length: cols }, () => Math.round(9026 / cols));
  const m = b.margins || {};
  const table = new docx.Table({
    width: { size: widths.reduce((a, c) => a + c, 0), type: docx.WidthType.DXA },
    columnWidths: widths,
    layout: docx.TableLayoutType.FIXED,
    margins: { top: twip(m.top || 0), bottom: twip(m.bottom || 0), left: twip(m.left ?? 7.2), right: twip(m.right ?? 7.2) },
    rows: rows.map((r) => new docx.TableRow({
      height: r.height ? { value: twip(r.height), rule: docx.HeightRule.ATLEAST } : undefined,
      children: r.cells.map((c) => new docx.TableCell({
        children: (() => { const k = buildBlocks(c.blocks, ctx); return k.length ? k : [new docx.Paragraph('')]; })(),
        columnSpan: c.colspan > 1 ? c.colspan : undefined,
        rowSpan: c.rowspan > 1 ? c.rowspan : undefined,
        shading: hex(c.shade) ? { type: docx.ShadingType.CLEAR, fill: hex(c.shade), color: 'auto' } : undefined,
        verticalAlign: c.valign === 'middle' ? docx.VerticalAlign.CENTER : c.valign === 'bottom' ? docx.VerticalAlign.BOTTOM : docx.VerticalAlign.TOP,
        borders: c.borders ? { top: border(c.borders.top), bottom: border(c.borders.bottom), left: border(c.borders.left), right: border(c.borders.right) } : undefined,
      })),
    })),
  });
  return [table];
}

function buildTextbox(b, ctx) {
  const inner = buildBlocks(b.blocks, ctx);
  const bdr = { style: docx.BorderStyle.SINGLE, size: 6, color: 'CBD5E1' };
  return new docx.Table({
    width: { size: 9026, type: docx.WidthType.DXA },
    columnWidths: [9026],
    layout: docx.TableLayoutType.FIXED,
    margins: { top: 120, bottom: 120, left: 160, right: 160 },
    rows: [new docx.TableRow({
      children: [new docx.TableCell({
        children: inner.length ? inner : [new docx.Paragraph('')],
        shading: { type: docx.ShadingType.CLEAR, fill: 'F8FAFC', color: 'auto' },
        borders: { top: bdr, bottom: bdr, left: bdr, right: bdr },
      })],
    })],
  });
}

function buildBlocks(blocks, ctx) {
  const out = [];
  for (const b of blocks || []) {
    const prevTable = out[out.length - 1] instanceof docx.Table;
    if (b.type === 'pagebreak') out.push(new docx.Paragraph({ children: [new docx.PageBreak()] }));
    else if (b.type === 'table') {
      if (prevTable) out.push(new docx.Paragraph('')); // duas tabelas seguidas se fundiriam no Word
      out.push(...buildTable(b, ctx));
    } else if (b.type === 'textbox') {
      if (prevTable) out.push(new docx.Paragraph(''));
      out.push(buildTextbox(b, ctx));
    } else out.push(buildParagraph(b, ctx));
  }
  // O Word exige um parágrafo depois de uma tabela no fim do documento ou de uma célula.
  if (out[out.length - 1] instanceof docx.Table) out.push(new docx.Paragraph(''));
  return out;
}

// Cada lista vira uma definição de numeração própria, com o formato e o início de cada nível.
const NUM_FORMAT = {
  decimal: docx.LevelFormat.DECIMAL, 'decimal-leading-zero': docx.LevelFormat.DECIMAL_ZERO, 'lower-alpha': docx.LevelFormat.LOWER_LETTER,
  'upper-alpha': docx.LevelFormat.UPPER_LETTER, 'lower-roman': docx.LevelFormat.LOWER_ROMAN, 'upper-roman': docx.LevelFormat.UPPER_ROMAN,
  'lower-latin': docx.LevelFormat.LOWER_LETTER, 'upper-latin': docx.LevelFormat.UPPER_LETTER,
};
const BULLET_CHAR = { disc: '●', circle: '○', square: '■' };
const DEFAULT_NUM = ['decimal', 'lower-alpha', 'lower-roman'];
const DEFAULT_BULLET = ['disc', 'circle', 'square'];

function listLevels(info) {
  return Array.from({ length: 9 }, (_, level) => {
    const l = info.levels[level] || {};
    const kind = l.kind || info.kind;
    const fmt = l.format || (kind === 'number' ? DEFAULT_NUM[level % 3] : DEFAULT_BULLET[level % 3]);
    const numbered = kind === 'number' && NUM_FORMAT[fmt];
    const custom = /^"(.*)"$/.exec(fmt);
    return {
      level,
      format: numbered ? NUM_FORMAT[fmt] : docx.LevelFormat.BULLET,
      text: numbered ? `%${level + 1}.` : custom ? custom[1].trim() || '•' : BULLET_CHAR[fmt] || '●',
      start: numbered ? l.start || 1 : undefined,
      alignment: docx.AlignmentType.LEFT,
      style: { paragraph: { indent: { left: 720 * (level + 1), hanging: 360 } } },
    };
  });
}

// Fontes embutidas no arquivo atual (ex.: exportados do Google Docs) passam para o arquivo novo,
// senão o documento perde a fonte em outro computador. A biblioteca só embute o peso regular.
async function embeddedFonts(abs) {
  let zip;
  try { zip = await JSZip.loadAsync(await fsp.readFile(abs)); } catch { return []; }
  const table = await zip.file('word/fontTable.xml')?.async('string');
  const rels = await zip.file('word/_rels/fontTable.xml.rels')?.async('string');
  if (!table || !rels) return [];
  const targets = new Map([...rels.matchAll(/<Relationship\b[^>]*>/g)].map(([tag]) => [/Id="([^"]+)"/.exec(tag)?.[1], /Target="([^"]+)"/.exec(tag)?.[1]]));
  const fonts = [];
  for (const [, attrs, body] of table.matchAll(/<w:font\b([^>]*?)(?<!\/)>([\s\S]*?)<\/w:font>/g)) {
    const name = /w:name="([^"]+)"/.exec(attrs)?.[1];
    const embed = /<w:embedRegular\b([^>]*)\/>/.exec(body)?.[1];
    if (!name || !embed) continue;
    const target = targets.get(/r:id="([^"]+)"/.exec(embed)?.[1]);
    const file = target && zip.file(path.posix.join('word', target));
    if (!file) continue;
    const data = Buffer.from(await file.async('uint8array'));
    const key = /w:fontKey="([^"]+)"/.exec(embed)?.[1];
    const hex = key?.replace(/[{}-]/g, '');
    if (hex?.length === 32) { // desfaz a ofuscação (ECMA-376 §17.8.1); a biblioteca ofusca de novo
      const k = [];
      for (let i = 30; i >= 0; i -= 2) k.push(Number.parseInt(hex.slice(i, i + 2), 16));
      for (let i = 0; i < 32 && i < data.length; i++) data[i] ^= k[i % 16];
    }
    fonts.push({ name, data });
  }
  return fonts;
}

async function buildDocx(model, { fonts = [] } = {}) {
  const lists = new Map();
  const footnoteIds = new Set();
  for (const fn of model?.footnotes || []) {
    const id = Number(fn?.id);
    if (Number.isFinite(id) && id > 0) footnoteIds.add(String(fn.id));
  }
  const commentIds = new Set();
  const commentsList = [];
  for (const c of model?.comments || []) {
    const id = Number(c?.id);
    if (!Number.isFinite(id)) continue;
    commentIds.add(String(c.id));
    const dt = c.date ? new Date(c.date) : new Date();
    commentsList.push({
      id,
      author: c.author || 'Lumen',
      date: Number.isNaN(dt.getTime()) ? new Date() : dt,
      children: String(c.text || '').split(/\r?\n/).map((line) => new docx.Paragraph(line)),
    });
  }

  const ctx = {
    footnoteIds,
    commentIds,
    listRef(list) {
      const id = `lumen-list-${list.id}`;
      if (!lists.has(id)) lists.set(id, { kind: list.kind, levels: [] });
      const info = lists.get(id);
      const lv = info.levels[list.level] ||= { kind: list.kind, format: list.format, start: list.start };
      if (!lv.format && list.format) lv.format = list.format;
      return id;
    },
  };

  const footnotesObj = {};
  for (const fn of model?.footnotes || []) {
    const id = Number(fn?.id);
    if (!Number.isFinite(id) || id <= 0) continue;
    const fnChildren = buildBlocks(fn.blocks, ctx);
    footnotesObj[id] = { children: fnChildren.length ? fnChildren : [new docx.Paragraph('')] };
  }

  const headerChildren = model?.header?.blocks?.length ? buildBlocks(model.header.blocks, ctx) : null;
  const footerChildren = model?.footer?.blocks?.length ? buildBlocks(model.footer.blocks, ctx) : null;
  const children = buildBlocks(model?.blocks, ctx);
  const p = model?.page;
  const base = model?.base || {};
  const plainHeading = (id, name) => ({ id, name, basedOn: 'Normal', next: 'Normal', quickFormat: true, run: {}, paragraph: { spacing: { before: 0, after: 0 } } });
  const doc = new docx.Document({
    creator: 'Lumen',
    fonts: fonts.length ? fonts : undefined,
    footnotes: Object.keys(footnotesObj).length ? footnotesObj : undefined,
    comments: commentsList.length ? { children: commentsList } : undefined,
    styles: {
      default: { document: { run: { font: base.font || 'Arial', size: Math.round((base.size || 11) * 2) }, paragraph: { spacing: { before: 0, after: 0 } } } },
      // Os títulos levam a formatação nos próprios trechos; os estilos ficam neutros para não somar cor/tamanho.
      paragraphStyles: [
        plainHeading('Title', 'Title'), plainHeading('Subtitle', 'Subtitle'),
        ...[1, 2, 3, 4, 5, 6].map((n) => plainHeading(`Heading${n}`, `heading ${n}`)),
      ],
    },
    numbering: { config: [...lists].map(([reference, info]) => ({ reference, levels: listLevels(info) })) },
    sections: [{
      properties: p ? {
        page: {
          size: { width: twip(p.width), height: twip(p.height) },
          margin: { top: twip(p.top), right: twip(p.right), bottom: twip(p.bottom), left: twip(p.left) },
        },
      } : undefined,
      headers: headerChildren?.length ? { default: new docx.Header({ children: headerChildren }) } : undefined,
      footers: footerChildren?.length ? { default: new docx.Footer({ children: footerChildren }) } : undefined,
      children: children.length ? children : [new docx.Paragraph('')],
    }],
  });
  return docx.Packer.toBuffer(doc);
}

// Grava de forma atômica. Antes da primeira gravação de um arquivo que já existia nesta execução,
// guarda uma cópia do original em `backupDir`.
const backedUp = new Set();
async function writeDocx(abs, model, { backupDir } = {}) {
  if (!/\.docx$/i.test(abs)) throw new Error('Só é possível salvar arquivos .docx.');
  const buffer = await buildDocx(model, { fonts: await embeddedFonts(abs) });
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

module.exports = { writeDocx, buildDocx, extractText };
