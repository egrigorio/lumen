// Leitor de .docx → HTML para o editor, com a formatação resolvida como o Word faz:
// padrões do documento → cadeia de estilos (basedOn) → estilo de caractere → formatação direta.
// Módulo puro: recebe o acesso ao zip e um parser de XML, então roda no renderer (DOMParser + lumen://zip)
// e nos testes (Node + @xmldom/xmldom + jszip).
//
//   docxToHtml({ readText(name) → Promise<string|null>, readDataUrl(name) → Promise<string|null>, parseXml(str) → Document })
//   → { html, page: { width, height, top, right, bottom, left } (px), base: { font, size, color }, warnings: string[], fonts: [...] }
//
// O HTML carrega a formatação em estilos inline: o bloco (p, h1…, li) recebe espaçamento, alinhamento e a
// formatação de caractere vinda do estilo do parágrafo; cada trecho (span) recebe só o que difere disso.
// `serialize` em docx-editor.js lê exatamente esses estilos de volta.

// ---------- XML ----------
const kids = (el, name) => {
  const out = [];
  for (let n = el?.firstChild; n; n = n.nextSibling) if (n.nodeType === 1 && (!name || n.localName === name)) out.push(n);
  return out;
};
const kid = (el, name) => {
  for (let n = el?.firstChild; n; n = n.nextSibling) if (n.nodeType === 1 && n.localName === name) return n;
  return null;
};
const at = (el, name) => (el && el.hasAttribute(name) ? el.getAttribute(name) : null);
const val = (el) => at(el, 'w:val');
const num = (v) => (v == null || v === '' ? null : Number.parseFloat(v));
function descendants(el, name, out = []) {
  for (let n = el?.firstChild; n; n = n.nextSibling) {
    if (n.nodeType !== 1) continue;
    if (n.localName === name) out.push(n);
    descendants(n, name, out);
  }
  return out;
}
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ---------- Unidades e cores ----------
const twipPx = (t) => (t == null ? null : Math.round((t / 15) * 100) / 100); // 1440 twips = 96 px
const emuPx = (e) => Math.round(e / 9525);

export const HIGHLIGHT = {
  yellow: '#ffff00', green: '#00ff00', cyan: '#00ffff', magenta: '#ff00ff', blue: '#0000ff', red: '#ff0000',
  darkBlue: '#000080', darkCyan: '#008080', darkGreen: '#008000', darkMagenta: '#800080', darkRed: '#800000',
  darkYellow: '#808000', darkGray: '#808080', lightGray: '#c0c0c0', black: '#000000', white: '#ffffff',
};
const THEME_COLOR_NAME = { text1: 'dk1', text2: 'dk2', background1: 'lt1', background2: 'lt2', dark1: 'dk1', dark2: 'dk2', light1: 'lt1', light2: 'lt2' };

function tintShade(hex, tint, shade) {
  let rgb = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
  if (tint != null) rgb = rgb.map((c) => Math.round(c + (255 - c) * (1 - tint / 255)));
  if (shade != null) rgb = rgb.map((c) => Math.round((c * shade) / 255));
  return `#${rgb.map((c) => Math.max(0, Math.min(255, c)).toString(16).padStart(2, '0')).join('')}`;
}

// Fonte com alternativas do mesmo tipo, para não cair na serifada padrão quando ela não está instalada.
const SERIF = /times|georgia|cambria|garamond|book|serif|palatino|baskerville|minion|constantia|didot|merriweather|lora/i;
const MONO = /courier|consolas|mono|menlo|code|lucida console/i;
export function fontStack(name) {
  if (!name) return null;
  const generic = MONO.test(name) ? '"Courier New", monospace' : SERIF.test(name) && !/sans/i.test(name) ? '"Times New Roman", serif' : 'Arial, Helvetica, sans-serif';
  return `"${name.replace(/"/g, '')}", ${generic}`;
}

// ---------- Propriedades ----------
const on = (el) => el != null && !['0', 'false', 'off', 'none'].includes(val(el));

function readRPr(rPr, theme) {
  const p = {};
  if (!rPr) return p;
  const f = kid(rPr, 'rFonts');
  if (f) {
    const face = at(f, 'w:ascii') || at(f, 'w:hAnsi');
    const th = at(f, 'w:asciiTheme') || at(f, 'w:hAnsiTheme');
    if (face) p.font = face;
    else if (th) p.font = /^major/.test(th) ? theme.major : theme.minor;
  }
  const sz = num(val(kid(rPr, 'sz')));
  if (sz) p.size = sz / 2;
  const c = kid(rPr, 'color');
  if (c) {
    const tc = at(c, 'w:themeColor');
    const v = val(c);
    let hex = null;
    if (tc && theme.colors[THEME_COLOR_NAME[tc] || tc]) hex = theme.colors[THEME_COLOR_NAME[tc] || tc];
    else if (v && /^[0-9a-f]{6}$/i.test(v)) hex = `#${v.toLowerCase()}`;
    else if (v === 'auto') p.color = null;
    if (hex) p.color = tintShade(hex, num(at(c, 'w:themeTint') && Number.parseInt(at(c, 'w:themeTint'), 16)), num(at(c, 'w:themeShade') && Number.parseInt(at(c, 'w:themeShade'), 16)));
  }
  for (const [tag, key] of [['b', 'bold'], ['i', 'italic'], ['caps', 'caps'], ['smallCaps', 'smallCaps'], ['vanish', 'hidden']]) {
    const el = kid(rPr, tag);
    if (el) p[key] = on(el);
  }
  const strike = kid(rPr, 'strike') || kid(rPr, 'dstrike');
  if (strike) p.strike = on(strike);
  const u = kid(rPr, 'u');
  if (u) p.underline = on(u);
  const va = val(kid(rPr, 'vertAlign'));
  if (va) p.vert = va === 'superscript' ? 'super' : va === 'subscript' ? 'sub' : null;
  const hl = val(kid(rPr, 'highlight'));
  if (hl) p.highlight = HIGHLIGHT[hl] || null;
  const shd = at(kid(rPr, 'shd'), 'w:fill');
  if (shd && /^[0-9a-f]{6}$/i.test(shd)) p.shade = `#${shd.toLowerCase()}`;
  return p;
}

function readBorder(el) {
  if (!el) return undefined;
  const v = val(el);
  if (!v || v === 'nil' || v === 'none') return null;
  const color = at(el, 'w:color');
  const sz = num(at(el, 'w:sz')) || 4;
  return { width: Math.max(1, Math.round(((sz / 8) * 96) / 72 * 100) / 100), color: color && /^[0-9a-f]{6}$/i.test(color) ? `#${color.toLowerCase()}` : '#000000', style: /dash/.test(v) ? 'dashed' : /dot/.test(v) ? 'dotted' : v === 'double' ? 'double' : 'solid' };
}

function readPPr(pPr) {
  const p = {};
  if (!pPr) return p;
  const jc = val(kid(pPr, 'jc'));
  if (jc) p.align = { both: 'justify', distribute: 'justify', center: 'center', right: 'right', end: 'right', left: 'left', start: 'left' }[jc] || null;
  const ind = kid(pPr, 'ind');
  if (ind) {
    const l = num(at(ind, 'w:left') ?? at(ind, 'w:start'));
    const r = num(at(ind, 'w:right') ?? at(ind, 'w:end'));
    const fl = num(at(ind, 'w:firstLine'));
    const hg = num(at(ind, 'w:hanging'));
    if (l != null) p.left = l;
    if (r != null) p.right = r;
    if (fl != null) { p.firstLine = fl; p.hanging = 0; }
    if (hg != null) { p.hanging = hg; p.firstLine = 0; }
  }
  const sp = kid(pPr, 'spacing');
  if (sp) {
    if (at(sp, 'w:before') != null) p.before = num(at(sp, 'w:before'));
    if (at(sp, 'w:after') != null) p.after = num(at(sp, 'w:after'));
    if (sp.hasAttribute('w:beforeAutospacing') && !['0', 'false'].includes(at(sp, 'w:beforeAutospacing'))) p.before = 280;
    if (sp.hasAttribute('w:afterAutospacing') && !['0', 'false'].includes(at(sp, 'w:afterAutospacing'))) p.after = 280;
    if (at(sp, 'w:line') != null) { p.line = num(at(sp, 'w:line')); p.lineRule = at(sp, 'w:lineRule') || 'auto'; }
  }
  const cs = kid(pPr, 'contextualSpacing');
  if (cs) p.contextual = on(cs);
  const numPr = kid(pPr, 'numPr');
  if (numPr) {
    const id = val(kid(numPr, 'numId'));
    if (id != null) p.numId = id;
    const lvl = val(kid(numPr, 'ilvl'));
    if (lvl != null) p.ilvl = Number(lvl);
  }
  const shd = at(kid(pPr, 'shd'), 'w:fill');
  if (shd && /^[0-9a-f]{6}$/i.test(shd)) p.shade = `#${shd.toLowerCase()}`;
  const bdr = kid(pPr, 'pBdr');
  if (bdr) for (const side of ['top', 'bottom', 'left', 'right']) { const b = readBorder(kid(bdr, side)); if (b !== undefined) p[`border_${side}`] = b; }
  if (kid(pPr, 'pageBreakBefore')) p.pageBreakBefore = on(kid(pPr, 'pageBreakBefore'));
  return p;
}

// ---------- Partes do pacote ----------
function resolveTarget(base, target) {
  if (target.startsWith('/')) return target.slice(1);
  const parts = base.split('/').slice(0, -1);
  for (const seg of target.split('/')) {
    if (seg === '..') parts.pop();
    else if (seg && seg !== '.') parts.push(seg);
  }
  return parts.join('/');
}

async function readRels(io, part) {
  const dir = part.split('/').slice(0, -1).join('/');
  const file = `${dir ? `${dir}/` : ''}_rels/${part.split('/').pop()}.rels`;
  const map = new Map();
  const text = await io.readText(file);
  if (!text) return map;
  for (const r of kids(io.parseXml(text).documentElement, 'Relationship')) {
    const external = at(r, 'TargetMode') === 'External';
    map.set(at(r, 'Id'), { type: at(r, 'Type') || '', target: external ? at(r, 'Target') : resolveTarget(part, at(r, 'Target') || ''), external });
  }
  return map;
}

async function readTheme(io, rels) {
  const theme = { colors: {}, major: null, minor: null };
  const rel = [...rels.values()].find((r) => r.type.endsWith('/theme'));
  const text = rel && await io.readText(rel.target);
  if (!text) return theme;
  const root = io.parseXml(text).documentElement;
  const scheme = descendants(root, 'clrScheme')[0];
  for (const c of kids(scheme)) {
    const srgb = kid(c, 'srgbClr');
    const sys = kid(c, 'sysClr');
    const v = srgb ? at(srgb, 'val') : sys ? at(sys, 'lastClr') : null;
    if (v) theme.colors[c.localName] = `#${v.toLowerCase()}`;
  }
  theme.colors.hyperlink = theme.colors.hlink;
  theme.colors.followedHyperlink = theme.colors.folHlink;
  theme.major = at(kid(descendants(root, 'majorFont')[0], 'latin'), 'typeface') || null;
  theme.minor = at(kid(descendants(root, 'minorFont')[0], 'latin'), 'typeface') || null;
  return theme;
}

async function readStyles(io, rels) {
  const out = { byId: new Map(), defaults: { rPr: null, pPr: null }, defaultPara: null, defaultTable: null };
  const rel = [...rels.values()].find((r) => r.type.endsWith('/styles'));
  const text = rel && await io.readText(rel.target);
  if (!text) return out;
  const root = io.parseXml(text).documentElement;
  const dd = kid(root, 'docDefaults');
  out.defaults.rPr = kid(kid(dd, 'rPrDefault'), 'rPr');
  out.defaults.pPr = kid(kid(dd, 'pPrDefault'), 'pPr');
  for (const s of kids(root, 'style')) {
    const id = at(s, 'w:styleId');
    const st = { id, type: at(s, 'w:type'), name: val(kid(s, 'name')) || id, basedOn: val(kid(s, 'basedOn')), pPr: kid(s, 'pPr'), rPr: kid(s, 'rPr'), tblPr: kid(s, 'tblPr') };
    out.byId.set(id, st);
    if (at(s, 'w:default') === '1' || at(s, 'w:default') === 'true') {
      if (st.type === 'paragraph') out.defaultPara = id;
      if (st.type === 'table') out.defaultTable = id;
    }
  }
  return out;
}

function styleChain(styles, id) {
  const chain = [];
  const seen = new Set();
  for (let s = styles.byId.get(id); s && !seen.has(s.id); s = styles.byId.get(s.basedOn)) { seen.add(s.id); chain.unshift(s); }
  return chain;
}

async function readNumbering(io, rels) {
  const abstract = new Map();
  const nums = new Map();
  const rel = [...rels.values()].find((r) => r.type.endsWith('/numbering'));
  const text = rel && await io.readText(rel.target);
  if (!text) return { abstract, nums };
  const root = io.parseXml(text).documentElement;
  for (const a of kids(root, 'abstractNum')) {
    const levels = [];
    for (const l of kids(a, 'lvl')) {
      const ind = kid(kid(l, 'pPr'), 'ind');
      const fonts = kid(kid(l, 'rPr'), 'rFonts');
      levels[Number(at(l, 'w:ilvl'))] = {
        fmt: val(kid(l, 'numFmt')) || 'decimal',
        text: val(kid(l, 'lvlText')) ?? '',
        start: num(val(kid(l, 'start'))) ?? 1,
        left: num(at(ind, 'w:left') ?? at(ind, 'w:start')),
        hanging: num(at(ind, 'w:hanging')),
        font: at(fonts, 'w:ascii') || at(fonts, 'w:hAnsi'),
      };
    }
    abstract.set(at(a, 'w:abstractNumId'), levels);
  }
  for (const n of kids(root, 'num')) {
    const overrides = {};
    for (const o of kids(n, 'lvlOverride')) {
      const s = num(val(kid(o, 'startOverride')));
      if (s != null) overrides[Number(at(o, 'w:ilvl'))] = s;
    }
    nums.set(at(n, 'w:numId'), { abstractId: val(kid(n, 'abstractNumId')), overrides });
  }
  return { abstract, nums };
}

const LIST_STYLE = { decimal: 'decimal', decimalZero: 'decimal-leading-zero', lowerLetter: 'lower-alpha', upperLetter: 'upper-alpha', lowerRoman: 'lower-roman', upperRoman: 'upper-roman' };
// Marcadores em fontes de símbolos (Symbol, Wingdings) usam caracteres da área privada: troca pelo equivalente.
function bulletFor(level, lvl) {
  const t = lvl?.text || '';
  const symbolFont = /symbol|wingdings/i.test(lvl?.font || '');
  if (!t || symbolFont || /[-]/.test(t)) return ['disc', 'circle', 'square'][level % 3];
  if (t === 'o') return 'circle';
  return `"${t.replace(/"/g, '')} "`;
}

// ---------- Conversão ----------
export async function docxToHtml(io) {
  const MAIN = 'word/document.xml';
  const pkgRels = await readRels(io, '');
  const mainPart = [...pkgRels.values()].find((r) => /officeDocument$/.test(r.type))?.target || MAIN;
  const docText = await io.readText(mainPart);
  if (!docText) throw new Error('Este arquivo não parece ser um documento do Word (.docx).');
  const rels = await readRels(io, mainPart);
  const [theme, styles, numbering] = await Promise.all([readTheme(io, rels), readStyles(io, rels), readNumbering(io, rels)]);
  const doc = io.parseXml(docText).documentElement;
  const body = kid(doc, 'body');
  const warnings = new Set();
  const images = new Map();

  // Base do documento: padrões + estilo de parágrafo padrão.
  const baseR = { font: theme.minor || null, size: 10, color: null };
  Object.assign(baseR, readRPr(styles.defaults.rPr, theme));
  const baseP = readPPr(styles.defaults.pPr);
  for (const s of styleChain(styles, styles.defaultPara)) { Object.assign(baseP, readPPr(s.pPr)); Object.assign(baseR, readRPr(s.rPr, theme)); }

  // Página (última seção).
  const sect = kid(body, 'sectPr');
  const pgSz = kid(sect, 'pgSz');
  const pgMar = kid(sect, 'pgMar');
  const page = {
    width: twipPx(num(at(pgSz, 'w:w')) || 12240), height: twipPx(num(at(pgSz, 'w:h')) || 15840),
    top: twipPx(num(at(pgMar, 'w:top')) ?? 1440), right: twipPx(num(at(pgMar, 'w:right')) ?? 1440),
    bottom: twipPx(num(at(pgMar, 'w:bottom')) ?? 1440), left: twipPx(num(at(pgMar, 'w:left')) ?? 1440),
  };
  if (kid(sect, 'headerReference') || kid(sect, 'footerReference')) warnings.add('cabeçalhos ou rodapés');

  const paraStyle = (p) => {
    const pPr = kid(p, 'pPr');
    const id = val(kid(pPr, 'pStyle')) || styles.defaultPara;
    const chain = styleChain(styles, id);
    const P = { ...baseP };
    const R = { ...baseR };
    for (const s of chain) { Object.assign(P, readPPr(s.pPr)); Object.assign(R, readRPr(s.rPr, theme)); }
    Object.assign(P, readPPr(pPr));
    const name = (chain[chain.length - 1]?.name || '').toLowerCase();
    const mark = readRPr(kid(pPr, 'rPr'), theme);
    return { P, R, name, id, mark };
  };

  const blockTag = (name) => {
    const m = /^(?:heading|título|titulo)\s*([1-6])$/.exec(name);
    if (m) return [`h${m[1]}`, ''];
    if (/^(title|título|titulo)$/.test(name)) return ['h1', 'doc-title'];
    if (/^(subtitle|subtítulo|subtitulo)$/.test(name)) return ['p', 'doc-subtitle'];
    return ['p', ''];
  };

  const runCss = (r, base) => {
    const css = [];
    if (r.font && r.font !== base.font) css.push(`font-family:${fontStack(r.font).replace(/"/g, "'")}`);
    if (r.size && r.size !== base.size) css.push(`font-size:${r.size}pt`);
    if ((r.color || null) !== (base.color || null)) css.push(`color:${r.color || '#000000'}`);
    if (Boolean(r.bold) !== Boolean(base.bold)) css.push(`font-weight:${r.bold ? 700 : 400}`);
    if (Boolean(r.italic) !== Boolean(base.italic)) css.push(`font-style:${r.italic ? 'italic' : 'normal'}`);
    const bg = r.highlight || r.shade;
    if (bg && bg !== (base.highlight || base.shade)) css.push(`background-color:${bg}`);
    if (r.caps && !base.caps) css.push('text-transform:uppercase');
    if (r.smallCaps && !base.smallCaps) css.push('font-variant:small-caps');
    return css;
  };

  async function imageHtml(drawing) {
    const blip = descendants(drawing, 'blip')[0] || descendants(drawing, 'imagedata')[0];
    if (descendants(drawing, 'txbx').length || descendants(drawing, 'txbxContent').length) warnings.add('caixas de texto');
    if (!blip) return '';
    const id = at(blip, 'r:embed') || at(blip, 'r:id') || at(blip, 'r:link');
    const rel = rels.get(id);
    if (!rel || rel.external) return '';
    if (!/\.(png|jpe?g|gif|bmp)$/i.test(rel.target)) { warnings.add('imagens em formato não suportado (EMF/WMF/TIFF)'); return ''; }
    if (!images.has(rel.target)) images.set(rel.target, await io.readDataUrl(rel.target));
    const src = images.get(rel.target);
    if (!src) return '';
    const ext = descendants(drawing, 'extent')[0];
    let w = ext ? emuPx(num(at(ext, 'cx'))) : null;
    let h = ext ? emuPx(num(at(ext, 'cy'))) : null;
    if (!ext) {
      const shape = descendants(drawing, 'shape')[0];
      const style = at(shape, 'style') || '';
      const mw = /width:([\d.]+)pt/.exec(style);
      const mh = /height:([\d.]+)pt/.exec(style);
      if (mw) w = Math.round(Number(mw[1]) * (4 / 3));
      if (mh) h = Math.round(Number(mh[1]) * (4 / 3));
    }
    const alt = at(descendants(drawing, 'docPr')[0], 'descr') || '';
    return `<img src="${src}"${w ? ` width="${w}"` : ''}${h ? ` height="${h}"` : ''} alt="${esc(alt)}">`;
  }

  // Conteúdo de um parágrafo: runs, links, campos, controles de conteúdo, revisões.
  async function inlineHtml(container, base, out, state) {
    for (const n of kids(container)) {
      const name = n.localName;
      if (name === 'r') {
        const rPr = kid(n, 'rPr');
        const R = { ...base };
        const rs = val(kid(rPr, 'rStyle'));
        if (rs) for (const s of styleChain(styles, rs)) Object.assign(R, readRPr(s.rPr, theme));
        Object.assign(R, readRPr(rPr, theme));
        if (R.hidden) continue;
        let text = '';
        for (const c of kids(n)) {
          const cn = c.localName;
          if (cn === 'fldChar') { const t = at(c, 'w:fldCharType'); if (t === 'begin') state.instr = true; else if (t === 'separate' || t === 'end') state.instr = false; }
          else if (state.instr) continue;
          else if (cn === 't') text += esc(c.textContent);
          else if (cn === 'tab' || cn === 'ptab') text += '\t';
          else if (cn === 'br' || cn === 'cr') text += at(c, 'w:type') === 'page' ? '<hr class="page-break">' : '<br>';
          else if (cn === 'noBreakHyphen') text += '‑';
          else if (cn === 'softHyphen') text += '';
          else if (cn === 'drawing' || cn === 'pict' || cn === 'object') text += await imageHtml(c);
          else if (cn === 'footnoteReference' || cn === 'endnoteReference') warnings.add('notas de rodapé');
          else if (cn === 'commentReference') warnings.add('comentários');
          else if (cn === 'sym') { const ch = Number.parseInt(at(c, 'w:char') || '', 16); if (ch && ch < 0xf000) text += String.fromCodePoint(ch); }
        }
        if (!text) continue;
        let html = text;
        if (R.underline) html = `<u>${html}</u>`;
        if (R.strike) html = `<s>${html}</s>`;
        if (R.vert === 'super') html = `<sup>${html}</sup>`;
        if (R.vert === 'sub') html = `<sub>${html}</sub>`;
        const css = runCss(R, base);
        out.push(css.length ? `<span style="${css.join(';')}">${html}</span>` : html);
      } else if (name === 'hyperlink') {
        const rel = rels.get(at(n, 'r:id'));
        const href = rel?.external ? rel.target : at(n, 'w:anchor') ? `#${at(n, 'w:anchor')}` : '';
        const inner = [];
        await inlineHtml(n, base, inner, state);
        out.push(href && /^(https?:|mailto:|#)/i.test(href) ? `<a href="${esc(href)}">${inner.join('')}</a>` : inner.join(''));
      } else if (name === 'fldSimple' || name === 'smartTag' || name === 'customXml' || name === 'ins' || name === 'moveTo' || name === 'dir' || name === 'bdo') {
        await inlineHtml(n, base, out, state);
      } else if (name === 'sdt') {
        await inlineHtml(kid(n, 'sdtContent'), base, out, state);
      } else if (name === 'oMath' || name === 'oMathPara') {
        out.push(esc(n.textContent));
      }
    }
  }

  function blockCss(P, R, { inList = false, prevSame = false, nextSame = false } = {}) {
    const css = [];
    if (P.align && P.align !== 'left') css.push(`text-align:${P.align}`);
    if (!inList) {
      if (P.left) css.push(`margin-left:${twipPx(P.left)}px`);
      const ti = (P.firstLine || 0) - (P.hanging || 0);
      if (ti) css.push(`text-indent:${twipPx(ti)}px`);
    }
    if (P.right) css.push(`margin-right:${twipPx(P.right)}px`);
    const before = P.contextual && prevSame ? 0 : P.before || 0;
    const after = P.contextual && nextSame ? 0 : P.after || 0;
    if (before) css.push(`padding-top:${twipPx(before)}px`);
    if (after) css.push(`padding-bottom:${twipPx(after)}px`);
    if (P.line) {
      if (P.lineRule === 'auto') css.push(`line-height:${Math.round((P.line / 240) * 1.15 * 1000) / 1000}`);
      else css.push(`line-height:${Math.round((P.line / 20) * 100) / 100}pt`);
    }
    if (P.shade) css.push(`background-color:${P.shade}`);
    for (const side of ['top', 'bottom', 'left', 'right']) {
      const b = P[`border_${side}`];
      if (b) css.push(`border-${side}:${b.width}px ${b.style} ${b.color}`);
    }
    if (R.font) css.push(`font-family:${fontStack(R.font).replace(/"/g, "'")}`);
    if (R.size) css.push(`font-size:${R.size}pt`);
    if (R.color) css.push(`color:${R.color}`);
    css.push(`font-weight:${R.bold ? 700 : 400}`);
    if (R.italic) css.push('font-style:italic');
    if (R.caps) css.push('text-transform:uppercase');
    return css;
  }

  // ----- Listas -----
  const counters = new Map(); // numId → contagem por nível
  function listInfo(P) {
    if (P.numId == null || P.numId === '0') return null;
    const n = numbering.nums.get(P.numId);
    const levels = n && numbering.abstract.get(n.abstractId);
    if (!levels) return null;
    const level = Math.max(0, Math.min(8, P.ilvl || 0));
    const lvl = levels[level] || { fmt: 'bullet', start: 1 };
    if (lvl.fmt === 'none') return null;
    const key = `${n.abstractId}`;
    if (!counters.has(key)) counters.set(key, []);
    const c = counters.get(key);
    const start = n.overrides[level] ?? lvl.start ?? 1;
    c[level] = c[level] == null ? start : c[level] + 1;
    c.length = level + 1; // níveis abaixo recomeçam
    return {
      numId: P.numId, level, ordered: lvl.fmt !== 'bullet', value: c[level],
      type: lvl.fmt === 'bullet' ? bulletFor(level, lvl) : LIST_STYLE[lvl.fmt] || 'decimal',
      left: twipPx(lvl.left ?? 720 * (level + 1)),
    };
  }

  // ----- Blocos -----
  async function blocksHtml(container) {
    const out = [];
    const stack = []; // listas abertas: { numId, level, tag, left }
    const closeTo = (level, numId) => {
      while (stack.length) {
        const top = stack[stack.length - 1];
        if (top.level > level || (top.level === level && top.numId !== numId) || level < 0) out.push(`</li></${stack.pop().tag}>`);
        else break;
      }
    };
    const items = kids(container).flatMap((n) => (n.localName === 'sdt' ? kids(kid(n, 'sdtContent')) : n.localName === 'customXml' ? kids(n) : [n]));
    const paraInfo = items.map((n) => (n.localName === 'p' ? paraStyle(n) : null));
    for (let i = 0; i < items.length; i++) {
      const node = items[i];
      if (node.localName === 'p') {
        const { P, R, name, id, mark } = paraInfo[i];
        const prevSame = paraInfo[i - 1]?.id === id;
        const nextSame = paraInfo[i + 1]?.id === id;
        if (P.pageBreakBefore) { closeTo(-1); out.push('<hr class="page-break">'); }
        const inner = [];
        await inlineHtml(node, R, inner, { instr: false });
        const empty = !inner.length;
        const list = empty ? null : listInfo(P);
        const [tag, cls] = blockTag(name);
        if (list) {
          closeTo(list.level, list.numId);
          const top = stack[stack.length - 1];
          const ltag = list.ordered ? 'ol' : 'ul';
          if (top && top.level === list.level) out.push('</li>');
          else {
            const parentLeft = top ? top.left : 0;
            const pad = Math.max(18, list.left - parentLeft);
            stack.push({ numId: list.numId, level: list.level, tag: ltag, left: list.left });
            out.push(`<${ltag} style="list-style-type:${list.type};padding-left:${pad}px"${list.ordered && list.value !== 1 ? ` start="${list.value}"` : ''}>`);
          }
          out.push(`<li style="${blockCss(P, R, { inList: true, prevSame, nextSame }).join(';')}">${inner.join('')}`);
          continue;
        }
        closeTo(-1);
        const css = blockCss(P, { ...R, size: empty && mark.size ? mark.size : R.size }, { prevSame, nextSame });
        out.push(`<${tag}${cls ? ` class="${cls}"` : ''} style="${css.join(';')}">${inner.join('') || '<br>'}</${tag}>`);
        if (kid(kid(node, 'pPr'), 'sectPr')) out.push('<hr class="page-break">');
      } else if (node.localName === 'tbl') {
        closeTo(-1);
        out.push(await tableHtml(node));
      }
    }
    closeTo(-1);
    return out.join('');
  }

  // ----- Tabelas -----
  async function tableHtml(tbl) {
    const tblPr = kid(tbl, 'tblPr');
    const styleId = val(kid(tblPr, 'tblStyle')) || styles.defaultTable;
    const borders = {};
    const margins = { top: 0, bottom: 0, left: 108, right: 108 };
    const applyTblPr = (pr) => {
      const b = kid(pr, 'tblBorders');
      if (b) for (const side of ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']) {
        const v = readBorder(kid(b, side) || kid(b, side === 'left' ? 'start' : side === 'right' ? 'end' : '_'));
        if (v !== undefined) borders[side] = v;
      }
      const m = kid(pr, 'tblCellMar');
      if (m) for (const side of ['top', 'left', 'bottom', 'right']) {
        const e = kid(m, side) || kid(m, side === 'left' ? 'start' : side === 'right' ? 'end' : '_');
        if (e && at(e, 'w:w') != null) margins[side] = num(at(e, 'w:w'));
      }
    };
    for (const s of styleChain(styles, styleId)) applyTblPr(s.tblPr);
    applyTblPr(tblPr);
    const grid = kids(kid(tbl, 'tblGrid'), 'gridCol').map((g) => twipPx(num(at(g, 'w:w')) || 0));
    const total = grid.reduce((a, b) => a + b, 0);
    const css = ['border-collapse:collapse', 'table-layout:fixed'];
    if (total) css.push(`width:${Math.round(total)}px`);
    const jc = val(kid(tblPr, 'jc'));
    if (jc === 'center') css.push('margin-left:auto', 'margin-right:auto');
    const ind = num(at(kid(tblPr, 'tblInd'), 'w:w'));
    if (ind && jc !== 'center') css.push(`margin-left:${twipPx(ind)}px`);

    const rows = kids(tbl, 'tr');
    // Mapa da grade para resolver mesclagens verticais (vMerge).
    const layout = rows.map((tr) => {
      let col = 0;
      return kids(tr, 'tc').map((tc) => {
        const tcPr = kid(tc, 'tcPr');
        const span = num(val(kid(tcPr, 'gridSpan'))) || 1;
        const vm = kid(tcPr, 'vMerge');
        const cell = { tc, tcPr, col, span, vMerge: vm ? (val(vm) === 'restart' ? 'restart' : 'continue') : null };
        col += span;
        return cell;
      });
    });
    const html = [`<table style="${css.join(';')}">`];
    if (grid.length) html.push(`<colgroup>${grid.map((w) => `<col style="width:${w}px">`).join('')}</colgroup>`);
    html.push('<tbody>');
    for (let r = 0; r < rows.length; r++) {
      const trPr = kid(rows[r], 'trPr');
      const hgt = num(at(kid(trPr, 'trHeight'), 'w:val'));
      html.push(`<tr${hgt ? ` style="height:${twipPx(hgt)}px"` : ''}>`);
      for (const cell of layout[r]) {
        if (cell.vMerge === 'continue') continue;
        let rowspan = 1;
        if (cell.vMerge === 'restart') {
          for (let k = r + 1; k < rows.length; k++) {
            if (layout[k].some((c) => c.col === cell.col && c.vMerge === 'continue')) rowspan++;
            else break;
          }
        }
        const last = r + rowspan - 1;
        const edge = {
          top: r === 0 ? borders.top : borders.insideH,
          bottom: last === rows.length - 1 ? borders.bottom : borders.insideH,
          left: cell.col === 0 ? borders.left : borders.insideV,
          right: cell.col + cell.span >= (grid.length || cell.col + cell.span) ? borders.right : borders.insideV,
        };
        const tcB = kid(cell.tcPr, 'tcBorders');
        if (tcB) for (const side of ['top', 'bottom', 'left', 'right']) {
          const v = readBorder(kid(tcB, side) || kid(tcB, side === 'left' ? 'start' : side === 'right' ? 'end' : '_'));
          if (v !== undefined) edge[side] = v;
        }
        const tcss = [];
        for (const side of ['top', 'right', 'bottom', 'left']) {
          const b = edge[side];
          tcss.push(b ? `border-${side}:${b.width}px ${b.style} ${b.color}` : `border-${side}:none`);
        }
        const cm = { ...margins };
        const tcMar = kid(cell.tcPr, 'tcMar');
        if (tcMar) for (const side of ['top', 'left', 'bottom', 'right']) { const e = kid(tcMar, side); if (e && at(e, 'w:w') != null) cm[side] = num(at(e, 'w:w')); }
        tcss.push(`padding:${twipPx(cm.top)}px ${twipPx(cm.right)}px ${twipPx(cm.bottom)}px ${twipPx(cm.left)}px`);
        const shd = at(kid(cell.tcPr, 'shd'), 'w:fill');
        if (shd && /^[0-9a-f]{6}$/i.test(shd)) tcss.push(`background-color:#${shd.toLowerCase()}`);
        const va = val(kid(cell.tcPr, 'vAlign'));
        tcss.push(`vertical-align:${va === 'center' ? 'middle' : va === 'bottom' ? 'bottom' : 'top'}`);
        const attrs = [cell.span > 1 && `colspan="${cell.span}"`, rowspan > 1 && `rowspan="${rowspan}"`].filter(Boolean).join(' ');
        html.push(`<td${attrs ? ` ${attrs}` : ''} style="${tcss.join(';')}">${(await blocksHtml(cell.tc)) || '<p><br></p>'}</td>`);
      }
      html.push('</tr>');
    }
    html.push('</tbody></table>');
    return html.join('');
  }

  const html = await blocksHtml(body);

  // Fontes embutidas (word/fonts/*): o renderer as registra com FontFace.
  const fonts = [];
  const fontRel = [...rels.values()].find((r) => r.type.endsWith('/fontTable'));
  if (fontRel) {
    const ft = await io.readText(fontRel.target);
    const frels = ft ? await readRels(io, fontRel.target) : new Map();
    if (ft) for (const f of kids(io.parseXml(ft).documentElement, 'font')) {
      for (const [tag, weight, style] of [['embedRegular', 400, 'normal'], ['embedBold', 700, 'normal'], ['embedItalic', 400, 'italic'], ['embedBoldItalic', 700, 'italic']]) {
        const e = kid(f, tag);
        const rel = e && frels.get(at(e, 'r:id'));
        if (rel) fonts.push({ family: at(f, 'w:name'), weight, style, part: rel.target, key: at(e, 'w:fontKey') });
      }
    }
  }

  return { html: html || '<p><br></p>', page, base: baseR, warnings: [...warnings], fonts };
}

// Fontes embutidas podem vir ofuscadas (ECMA-376 §17.8.1): os 32 primeiros bytes passam por XOR com a chave (GUID).
export function deobfuscateFont(bytes, key) {
  if (!key) return bytes;
  const hex = key.replace(/[{}-]/g, '');
  if (hex.length !== 32) return bytes;
  const k = [];
  for (let i = 30; i >= 0; i -= 2) k.push(Number.parseInt(hex.slice(i, i + 2), 16));
  const out = new Uint8Array(bytes);
  for (let i = 0; i < 32 && i < out.length; i++) out[i] ^= k[i % 16];
  return out;
}
