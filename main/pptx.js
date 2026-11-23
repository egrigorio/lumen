// Apresentações do PowerPoint (.pptx): gravação OOXML a partir do modelo do editor e extração de texto.
//
// A leitura (.pptx → modelo) fica em `renderer/js/lib/pptx-read.js`, que roda no renderer lendo as partes
// do pacote por lumen://zip. Aqui, o renderer manda o modelo de slides e montamos um .pptx válido via JSZip.
// Quando há um arquivo original (`origZip`), preservamos partes que o editor não edita diretamente
// (tema, masters, layouts, fontes, gráficos, SmartArt, mídia, transições e animações).
// Antes da primeira gravação por cima de um arquivo existente nesta execução, guardamos uma cópia do original
// em `backupDir` (userData/pptx-backups).
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const JSZip = require('jszip');

const NS_A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS_P = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const NS_MC = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
const NS_P14 = 'http://schemas.microsoft.com/office/powerpoint/2010/main';
const NS_A14 = 'http://schemas.microsoft.com/office/drawing/2010/main';
const NS_DGM = 'http://schemas.openxmlformats.org/drawingml/2006/diagram';
const NS_C = 'http://schemas.openxmlformats.org/drawingml/2006/chart';
const NS_RELS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const NS_CT = 'http://schemas.openxmlformats.org/package/2006/content-types';

const REL_SLIDE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide';
const REL_MASTER = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster';
const REL_LAYOUT = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout';
const REL_THEME = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme';
const REL_IMAGE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image';
const REL_HLINK = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink';
const REL_NOTES = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide';
const REL_OFFICE_DOC = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

const pxEmu = (px) => Math.max(0, Math.round((Number(px) || 0) * 9525));
const degAng = (deg) => Math.round(((Number(deg) || 0) % 360) * 60000);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const escRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function parseColor(css) {
  if (!css) return null;
  const s = String(css).trim();
  const hexM = /^#?([0-9a-f]{6})$/i.exec(s);
  if (hexM) return { hex: hexM[1].toUpperCase(), alpha: null };
  const hex3 = /^#([0-9a-f]{3})$/i.exec(s);
  if (hex3) return { hex: [...hex3[1]].map((c) => c + c).join('').toUpperCase(), alpha: null };
  const rgbM = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([\d.]+))?\s*\)$/i.exec(s);
  if (rgbM) {
    const a = rgbM[4] != null ? Number(rgbM[4]) : 1;
    if (a <= 0) return null;
    const h = [rgbM[1], rgbM[2], rgbM[3]].map((n) => Math.max(0, Math.min(255, Number(n))).toString(16).padStart(2, '0')).join('').toUpperCase();
    return { hex: h, alpha: a < 1 ? Math.round(a * 100000) : null };
  }
  return null;
}

function srgbXml(css) {
  const c = parseColor(css);
  if (!c) return '';
  return c.alpha != null
    ? `<a:srgbClr val="${c.hex}"><a:alpha val="${c.alpha}"/></a:srgbClr>`
    : `<a:srgbClr val="${c.hex}"/>`;
}

function fillXml(fill) {
  if (!fill || fill.type === 'none') return '<a:noFill/>';
  if (fill.type === 'solid') {
    const c = srgbXml(fill.color);
    return c ? `<a:solidFill>${c}</a:solidFill>` : '<a:noFill/>';
  }
  if (fill.type === 'gradient' && fill.stops?.length) {
    const gs = fill.stops.map((s) => `<a:gs pos="${Math.max(0, Math.min(100000, Math.round((s.pos || 0) * 1000)))}">${srgbXml(s.color) || '<a:srgbClr val="FFFFFF"/>'}</a:gs>`).join('');
    // CSS deg → OOXML ang: (deg - 90 + 360) % 360
    const ang = (((Number(fill.angle) || 180) - 90 + 360) % 360) * 60000;
    return `<a:gradFill><a:gsLst>${gs}</a:gsLst><a:lin ang="${ang}" scaled="1"/></a:gradFill>`;
  }
  return '<a:noFill/>';
}

function lineXml(border) {
  if (!border) return '<a:ln><a:noFill/></a:ln>';
  const c = srgbXml(border.color || '#000000');
  const w = Math.max(6350, Math.round((Number(border.width) || 1) * 12700));
  const dash = border.style === 'dashed' ? '<a:prstDash val="dash"/>' : border.style === 'dotted' ? '<a:prstDash val="dot"/>' : '';
  return `<a:ln w="${w}"><a:solidFill>${c || '<a:srgbClr val="000000"/>'}</a:solidFill>${dash}</a:ln>`;
}

function shadowXml(sh) {
  if (!sh) return '';
  const blurRad = Math.max(0, Math.round((Number(sh.blur) || 0) * 9525));
  const dx = Number(sh.dx) || 0;
  const dy = Number(sh.dy) || 0;
  const dist = Math.max(0, Math.round(Math.hypot(dx, dy) * 9525));
  const dir = Math.round((((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360) * 60000);
  const clr = srgbXml(sh.color) || '<a:srgbClr val="000000"><a:alpha val="35000"/></a:srgbClr>';
  return `<a:effectLst><a:outerShdw blurRad="${blurRad}" dist="${dist}" dir="${dir}">${clr}</a:outerShdw></a:effectLst>`;
}

const MIME_EXT = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/jpg': 'jpg',
  'image/gif': 'gif', 'image/bmp': 'bmp', 'image/webp': 'webp', 'image/svg+xml': 'svg',
};

function parseDataUrl(src) {
  const m = /^data:(image\/[\w+.-]+);base64,(.+)$/i.exec(String(src || ''));
  if (!m) return null;
  const ext = MIME_EXT[m[1].toLowerCase()];
  if (!ext) return null;
  return { ext, buf: Buffer.from(m[2], 'base64') };
}

const ALIGN_MAP = { left: 'l', center: 'ctr', right: 'r', justify: 'just' };
const NUM_FORMAT_MAP = {
  decimal: 'arabicPeriod',
  'lower-alpha': 'alphaLcPeriod',
  'upper-alpha': 'alphaUcPeriod',
  'lower-roman': 'romanLcPeriod',
  'upper-roman': 'romanUcPeriod',
};

function paragraphXml(para, addRel) {
  const algn = ALIGN_MAP[para.align] ? ` algn="${ALIGN_MAP[para.align]}"` : '';
  const lvl = para.level > 0 ? ` lvl="${Math.min(8, para.level)}"` : '';
  let bulletXml = '<a:buNone/>';
  if (para.bullet?.kind === 'bullet') {
    bulletXml = `<a:buChar char="${esc(para.bullet.char || '•')}"/>`;
  } else if (para.bullet?.kind === 'number') {
    const type = NUM_FORMAT_MAP[para.bullet.format] || 'arabicPeriod';
    bulletXml = `<a:buAutoNum type="${type}"/>`;
  }
  const pPr = `<a:pPr${algn}${lvl}>${bulletXml}</a:pPr>`;

  const runsXml = (para.runs || []).map((r) => {
    if (r.type === 'break') return '<a:br/>';
    if (r.type === 'math') {
      if (r.omml) {
        return `<mc:AlternateContent xmlns:mc="${NS_MC}"><mc:Choice Requires="a14" xmlns:a14="${NS_A14}"><a14:m>${r.omml}</a14:m></mc:Choice><mc:Fallback><a:r><a:rPr lang="pt-BR"/><a:t>${esc(r.latex || '')}</a:t></a:r></mc:Fallback></mc:AlternateContent>`;
      }
      return r.latex ? `<a:r><a:rPr lang="pt-BR"/><a:t>${esc(r.latex)}</a:t></a:r>` : '';
    }
    const text = String(r.text ?? '');
    if (!text) return '';
    const attrs = ['lang="pt-BR"'];
    if (r.size) attrs.push(`sz="${Math.max(100, Math.round(Number(r.size) * 100))}"`);
    if (r.bold === true) attrs.push('b="1"');
    else if (r.bold === false) attrs.push('b="0"');
    if (r.italic === true) attrs.push('i="1"');
    else if (r.italic === false) attrs.push('i="0"');
    if (r.underline) attrs.push('u="sng"');
    if (r.strike) attrs.push('strike="sngStrike"');
    if (r.sup) attrs.push('baseline="30000"');
    else if (r.sub) attrs.push('baseline="-25000"');
    if (r.caps) attrs.push('cap="all"');

    let inner = '';
    if (r.color) {
      const c = srgbXml(r.color);
      if (c) inner += `<a:solidFill>${c}</a:solidFill>`;
    }
    if (r.background) {
      const bg = srgbXml(r.background);
      if (bg) inner += `<a:highlight>${bg}</a:highlight>`;
    }
    if (r.font) {
      const f = esc(r.font);
      inner += `<a:latin typeface="${f}"/><a:ea typeface="${f}"/><a:cs typeface="${f}"/>`;
    }
    if (r.link && /^(https?:|mailto:)/i.test(r.link)) {
      const rid = addRel(REL_HLINK, r.link, true);
      inner += `<a:hlinkClick r:id="${rid}"/>`;
    }
    return `<a:r><a:rPr ${attrs.join(' ')}>${inner}</a:rPr><a:t>${esc(text)}</a:t></a:r>`;
  }).join('');

  return `<a:p>${pPr}${runsXml}<a:endParaRPr lang="pt-BR"/></a:p>`;
}

function shapeXml(el, id, addRel) {
  const rot = el.rot ? ` rot="${degAng(el.rot)}"` : '';
  const geom = esc(el.shape || 'rect');
  const geomXml = el.origGeomXml || `<a:prstGeom prst="${geom}"><a:avLst/></a:prstGeom>`;
  const anchor = { top: 't', middle: 'ctr', bottom: 'b' }[el.valign] || 't';
  const paras = (el.paragraphs?.length ? el.paragraphs : [{ runs: [] }]).map((p) => paragraphXml(p, addRel)).join('');
  return `<p:sp>
    <p:nvSpPr>
      <p:cNvPr id="${id}" name="${esc(el.name || `Forma ${id}`)}"/>
      <p:cNvSpPr${el.shape === 'rect' && !el.fill && !el.border ? ' txBox="1"' : ''}/>
      <p:nvPr/>
    </p:nvSpPr>
    <p:spPr>
      <a:xfrm${rot}><a:off x="${pxEmu(el.x)}" y="${pxEmu(el.y)}"/><a:ext cx="${pxEmu(el.w)}" cy="${pxEmu(el.h)}"/></a:xfrm>
      ${geomXml}
      ${fillXml(el.fill)}
      ${lineXml(el.border)}
      ${shadowXml(el.shadow)}
    </p:spPr>
    <p:txBody>
      <a:bodyPr wrap="square" anchor="${anchor}" lIns="91440" tIns="45720" rIns="91440" bIns="45720"/>
      <a:lstStyle/>
      ${paras}
    </p:txBody>
  </p:sp>`;
}

function imageXml(el, id, addMedia, addRel) {
  const img = parseDataUrl(el.src);
  if (!img) return '';
  const mediaTarget = addMedia(img.ext, img.buf);
  const rid = addRel(REL_IMAGE, `../media/${mediaTarget}`, false);
  const rot = el.rot ? ` rot="${degAng(el.rot)}"` : '';
  return `<p:pic>
    <p:nvPicPr>
      <p:cNvPr id="${id}" name="${esc(el.alt || `Imagem ${id}`)}" descr="${esc(el.alt || '')}"/>
      <p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr>
      <p:nvPr/>
    </p:nvPicPr>
    <p:blipFill>
      <a:blip r:embed="${rid}"/>
      <a:stretch><a:fillRect/></a:stretch>
    </p:blipFill>
    <p:spPr>
      <a:xfrm${rot}><a:off x="${pxEmu(el.x)}" y="${pxEmu(el.y)}"/><a:ext cx="${pxEmu(el.w)}" cy="${pxEmu(el.h)}"/></a:xfrm>
      <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
      ${shadowXml(el.shadow)}
    </p:spPr>
  </p:pic>`;
}

function tableXml(el, id, addRel) {
  const rows = (el.rows || []).filter((r) => r.cells?.length);
  if (!rows.length) return '';
  const colCount = Math.max(1, el.columns?.length || Math.max(...rows.map((r) => r.cells.reduce((n, c) => n + (c.colspan || 1), 0))));
  const colWidths = el.columns?.length === colCount
    ? el.columns.map(pxEmu)
    : Array.from({ length: colCount }, () => Math.max(95250, Math.round(pxEmu(el.w || 400) / colCount)));

  const gridCols = colWidths.map((w) => `<a:gridCol w="${w}"/>`).join('');

  // Expande células considerando colspan e rowspan para emitir hMerge/vMerge corretos
  const grid = Array.from({ length: rows.length }, () => Array(colCount).fill(null));
  rows.forEach((row, rIdx) => {
    let cIdx = 0;
    for (const cell of row.cells) {
      while (cIdx < colCount && grid[rIdx][cIdx]) cIdx++;
      if (cIdx >= colCount) break;
      const cs = Math.max(1, Math.min(colCount - cIdx, Number(cell.colspan) || 1));
      const rs = Math.max(1, Math.min(rows.length - rIdx, Number(cell.rowspan) || 1));
      for (let dr = 0; dr < rs; dr++) {
        for (let dc = 0; dc < cs; dc++) {
          grid[rIdx + dr][cIdx + dc] = dr === 0 && dc === 0
            ? { cell, cs, rs }
            : { hMerge: dc > 0, vMerge: dr > 0 };
        }
      }
      cIdx += cs;
    }
  });

  const cellBorder = '<a:lnL w="12700"><a:solidFill><a:srgbClr val="BDBDBD"/></a:solidFill></a:lnL>'
    + '<a:lnR w="12700"><a:solidFill><a:srgbClr val="BDBDBD"/></a:solidFill></a:lnR>'
    + '<a:lnT w="12700"><a:solidFill><a:srgbClr val="BDBDBD"/></a:solidFill></a:lnT>'
    + '<a:lnB w="12700"><a:solidFill><a:srgbClr val="BDBDBD"/></a:solidFill></a:lnB>';

  const trXml = rows.map((row, rIdx) => {
    const h = Math.max(190500, pxEmu(row.height || 36));
    const tcs = grid[rIdx].map((slot) => {
      if (!slot || slot.hMerge || slot.vMerge) {
        const attrs = [slot?.hMerge && 'hMerge="1"', slot?.vMerge && 'vMerge="1"'].filter(Boolean).join(' ');
        return `<a:tc${attrs ? ` ${attrs}` : ''}><a:txBody><a:bodyPr/><a:lstStyle/><a:p/></a:txBody><a:tcPr>${cellBorder}</a:tcPr></a:tc>`;
      }
      const { cell, cs, rs } = slot;
      const attrs = [cs > 1 && `gridSpan="${cs}"`, rs > 1 && `rowSpan="${rs}"`].filter(Boolean).join(' ');
      const anchor = { top: 't', middle: 'ctr', bottom: 'b' }[cell.valign] || 'ctr';
      const fill = cell.shade ? `<a:solidFill>${srgbXml(cell.shade)}</a:solidFill>` : '';
      const paras = (cell.paragraphs?.length ? cell.paragraphs : [{ runs: [] }]).map((p) => paragraphXml(p, addRel)).join('');
      return `<a:tc${attrs ? ` ${attrs}` : ''}><a:txBody><a:bodyPr/><a:lstStyle/>${paras}</a:txBody><a:tcPr anchor="${anchor}">${cellBorder}${fill}</a:tcPr></a:tc>`;
    }).join('');
    return `<a:tr h="${h}">${tcs}</a:tr>`;
  }).join('');

  return `<p:graphicFrame>
    <p:nvGraphicFramePr>
      <p:cNvPr id="${id}" name="Tabela ${id}"/>
      <p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr>
      <p:nvPr/>
    </p:nvGraphicFramePr>
    <p:xfrm><a:off x="${pxEmu(el.x)}" y="${pxEmu(el.y)}"/><a:ext cx="${pxEmu(el.w)}" cy="${pxEmu(el.h)}"/></p:xfrm>
    <a:graphic>
      <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">
        <a:tbl>
          <a:tblPr firstRow="1" bandRow="1"/>
          <a:tblGrid>${gridCols}</a:tblGrid>
          ${trXml}
        </a:tbl>
      </a:graphicData>
    </a:graphic>
  </p:graphicFrame>`;
}

function slideBgXml(bg, addMedia, addRel) {
  if (!bg) return '';
  if (bg.type === 'image' && bg.src) {
    const img = parseDataUrl(bg.src);
    if (img) {
      const mediaTarget = addMedia(img.ext, img.buf);
      const rid = addRel(REL_IMAGE, `../media/${mediaTarget}`, false);
      return `<p:bg><p:bgPr><a:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></a:blipFill><a:effectLst/></p:bgPr></p:bg>`;
    }
  }
  if (bg.type === 'solid' || bg.type === 'gradient') {
    return `<p:bg><p:bgPr>${fillXml(bg)}<a:effectLst/></p:bgPr></p:bg>`;
  }
  return '';
}

function notesSlideXml(notes) {
  const paras = String(notes || '').split(/\r?\n/).map((line) =>
    `<a:p><a:r><a:rPr lang="pt-BR"/><a:t>${esc(line)}</a:t></a:r></a:p>`).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:notes xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}">
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr/>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Notas"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>
        <p:spPr/>
        <p:txBody><a:bodyPr/><a:lstStyle/>${paras}</p:txBody>
      </p:sp>
    </p:spTree>
  </p:cSld>
</p:notes>`;
}

function relsXml(rels) {
  const items = rels.map((r) =>
    `<Relationship Id="${esc(r.id)}" Type="${esc(r.type)}" Target="${esc(r.target)}"${r.external ? ' TargetMode="External"' : ''}/>`).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="${NS_RELS}">${items}</Relationships>`;
}

function parseRelsXml(xml) {
  const list = [];
  for (const [tag] of String(xml || '').matchAll(/<Relationship\b[^>]*>/g)) {
    const id = /Id="([^"]+)"/.exec(tag)?.[1];
    const type = /Type="([^"]+)"/.exec(tag)?.[1];
    const target = /Target="([^"]+)"/.exec(tag)?.[1];
    const external = /TargetMode="External"/i.test(tag);
    if (id && type && target) list.push({ id, type, target, external });
  }
  return list;
}

function parseOrigContentTypes(xml) {
  const defaults = new Map();
  const overrides = new Map();
  for (const [tag] of String(xml || '').matchAll(/<Default\b[^>]*>/g)) {
    const ext = /Extension="([^"]+)"/.exec(tag)?.[1]?.toLowerCase();
    const ct = /ContentType="([^"]+)"/.exec(tag)?.[1];
    if (ext && ct) defaults.set(ext, ct);
  }
  for (const [tag] of String(xml || '').matchAll(/<Override\b[^>]*>/g)) {
    const part = /PartName="\/?([^"]+)"/.exec(tag)?.[1];
    const ct = /ContentType="([^"]+)"/.exec(tag)?.[1];
    if (part && ct) overrides.set(part, ct);
  }
  return { defaults, overrides };
}

function themeXml(theme) {
  const c = theme?.colors || {};
  const hex = (k, def) => (parseColor(c[k])?.hex || def);
  const major = esc(theme?.major || 'Arial');
  const minor = esc(theme?.minor || 'Arial');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="${NS_A}" name="Lumen">
  <a:themeElements>
    <a:clrScheme name="Lumen">
      <a:dk1><a:srgbClr val="${hex('dk1', '000000')}"/></a:dk1>
      <a:lt1><a:srgbClr val="${hex('lt1', 'FFFFFF')}"/></a:lt1>
      <a:dk2><a:srgbClr val="${hex('dk2', '1F497D')}"/></a:dk2>
      <a:lt2><a:srgbClr val="${hex('lt2', 'EEECE1')}"/></a:lt2>
      <a:accent1><a:srgbClr val="${hex('accent1', '4F81BD')}"/></a:accent1>
      <a:accent2><a:srgbClr val="${hex('accent2', 'C0504D')}"/></a:accent2>
      <a:accent3><a:srgbClr val="${hex('accent3', '9BBB59')}"/></a:accent3>
      <a:accent4><a:srgbClr val="${hex('accent4', '8064A2')}"/></a:accent4>
      <a:accent5><a:srgbClr val="${hex('accent5', '4BACC6')}"/></a:accent5>
      <a:accent6><a:srgbClr val="${hex('accent6', 'F79646')}"/></a:accent6>
      <a:hlink><a:srgbClr val="${hex('hlink', '1155CC')}"/></a:hlink>
      <a:folHlink><a:srgbClr val="${hex('folHlink', '800080')}"/></a:folHlink>
    </a:clrScheme>
    <a:fontScheme name="Lumen">
      <a:majorFont><a:latin typeface="${major}"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont>
      <a:minorFont><a:latin typeface="${minor}"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont>
    </a:fontScheme>
    <a:fmtScheme name="Lumen">
      <a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst>
      <a:lnStyleLst><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst>
      <a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>
      <a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst>
    </a:fmtScheme>
  </a:themeElements>
</a:theme>`;
}

const SLIDE_MASTER_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldMaster xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}">
  <p:cSld>
    <p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr/>
    </p:spTree>
  </p:cSld>
  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
  <p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>
</p:sldMaster>`;

const SLIDE_LAYOUT_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldLayout xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}" type="blank" preserve="1">
  <p:cSld name="Em branco">
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr/>
    </p:spTree>
  </p:cSld>
</p:sldLayout>`;

function emptyModel() {
  return {
    slideSize: { width: 960, height: 540 },
    theme: { major: 'Arial', minor: 'Arial', colors: {} },
    slides: [{
      background: { type: 'solid', color: '#ffffff' },
      elements: [
        {
          type: 'shape', shape: 'rect', name: 'Título', placeholder: 'ctrTitle',
          x: 80, y: 150, w: 800, h: 90, valign: 'bottom',
          paragraphs: [{ align: 'center', runs: [{ text: 'Clique para adicionar título', size: 40, bold: true, color: '#1f2328', font: 'Arial' }] }],
        },
        {
          type: 'shape', shape: 'rect', name: 'Subtítulo', placeholder: 'subTitle',
          x: 120, y: 260, w: 720, h: 60, valign: 'top',
          paragraphs: [{ align: 'center', runs: [{ text: 'Clique para adicionar subtítulo', size: 20, color: '#59636e', font: 'Arial' }] }],
        },
      ],
      notes: '',
    }],
  };
}

function inferContentType(part) {
  if (/^ppt\/slideMasters\/.+\.xml$/i.test(part)) return 'application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml';
  if (/^ppt\/slideLayouts\/.+\.xml$/i.test(part)) return 'application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml';
  if (/^ppt\/theme\/.+\.xml$/i.test(part)) return 'application/vnd.openxmlformats-officedocument.theme+xml';
  if (/^ppt\/charts\/chart\d+\.xml$/i.test(part)) return 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml';
  if (/^ppt\/charts\/colors\d+\.xml$/i.test(part)) return 'application/vnd.ms-office.chartcolorstyle+xml';
  if (/^ppt\/charts\/style\d+\.xml$/i.test(part)) return 'application/vnd.ms-office.chartstyle+xml';
  if (/^ppt\/diagrams\/data\d+\.xml$/i.test(part)) return 'application/vnd.openxmlformats-officedocument.drawingml.diagramData+xml';
  if (/^ppt\/diagrams\/layout\d+\.xml$/i.test(part)) return 'application/vnd.openxmlformats-officedocument.drawingml.diagramLayout+xml';
  if (/^ppt\/diagrams\/quickStyle\d+\.xml$/i.test(part)) return 'application/vnd.openxmlformats-officedocument.drawingml.diagramStyle+xml';
  if (/^ppt\/diagrams\/colors\d+\.xml$/i.test(part)) return 'application/vnd.openxmlformats-officedocument.drawingml.diagramColors+xml';
  if (/^ppt\/diagrams\/drawing\d+\.xml$/i.test(part)) return 'application/vnd.ms-office.drawingml.diagramDrawing+xml';
  return null;
}

function updatePreservedXfrm(xml, el, id) {
  let out = String(xml || '');
  out = out.replace(/<p:cNvPr\b([^>]*?)id="[^"]*"/, `<p:cNvPr$1id="${id}"`);
  out = out.replace(/<a:off\b[^>]*\/>/, `<a:off x="${pxEmu(el.x)}" y="${pxEmu(el.y)}"/>`);
  out = out.replace(/<a:ext\b[^>]*\/>/, `<a:ext cx="${pxEmu(el.w)}" cy="${pxEmu(el.h)}"/>`);
  return out;
}

async function buildPptx(model, { origZip = null } = {}) {
  const m = model && Array.isArray(model.slides) && model.slides.length ? model : emptyModel();
  const width = Math.max(320, Number(m.slideSize?.width) || 960);
  const height = Math.max(240, Number(m.slideSize?.height) || 540);
  const zip = new JSZip();

  const defaultMimes = {
    rels: 'application/vnd.openxmlformats-package.relationships+xml',
    xml: 'application/xml',
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp', svg: 'image/svg+xml',
    mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm',
    mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', ogg: 'audio/ogg', flac: 'audio/flac',
    fntdata: 'application/x-fontdata', odttf: 'application/vnd.openxmlformats-officedocument.obfuscatedFont',
    ttf: 'font/ttf', otf: 'font/otf', woff: 'font/woff', woff2: 'font/woff2',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', bin: 'application/octet-stream',
  };
  const ctDefaultsSet = new Set(['rels', 'xml']);
  const ctOverrides = new Map([
    ['ppt/presentation.xml', 'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml'],
  ]);

  const origCt = origZip?.file('[Content_Types].xml')
    ? parseOrigContentTypes(await origZip.file('[Content_Types].xml').async('string'))
    : { defaults: new Map(), overrides: new Map() };

  const copiedParts = new Set();
  async function copyPartTree(part) {
    if (!origZip || !part) return false;
    const norm = path.posix.normalize(part.replace(/^\/+/, ''));
    if (copiedParts.has(norm)) return true;
    const file = origZip.file(norm);
    if (!file) return false;
    copiedParts.add(norm);
    zip.file(norm, await file.async('nodebuffer'));

    const ext = path.posix.extname(norm).slice(1).toLowerCase();
    if (ext) {
      if (!defaultMimes[ext] && origCt.defaults.has(ext)) defaultMimes[ext] = origCt.defaults.get(ext);
      ctDefaultsSet.add(ext);
    }
    const ov = origCt.overrides.get(norm) || inferContentType(norm);
    if (ov) ctOverrides.set(norm, ov);

    const relsPart = norm.replace(/(^|\/)([^/]+)$/, '$1_rels/$2.rels');
    const rf = origZip.file(relsPart);
    if (rf) {
      const rXml = await rf.async('string');
      zip.file(relsPart, rXml);
      for (const r of parseRelsXml(rXml)) {
        if (r.external) continue;
        const target = r.target.startsWith('/') ? r.target.slice(1) : path.posix.normalize(path.posix.join(path.posix.dirname(norm), r.target));
        await copyPartTree(target);
      }
    }
    return true;
  }

  // Preserva tema, slideMasters, slideLayouts e fontes do arquivo original quando disponíveis.
  let presRels = [];
  let sldMasterIdLstXml = '<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>';
  let notesMasterIdLstXml = '';
  let embeddedFontLstXml = '';
  let hasPreservedMasters = false;

  if (origZip?.file('ppt/presentation.xml') && origZip?.file('ppt/_rels/presentation.xml.rels')) {
    const origPresXml = await origZip.file('ppt/presentation.xml').async('string');
    const origPresRels = parseRelsXml(await origZip.file('ppt/_rels/presentation.xml.rels').async('string'));
    const keptRels = origPresRels.filter((r) => r.type !== REL_SLIDE && !r.type.endsWith('/slide'));
    for (const r of keptRels) {
      if (!r.external) {
        const absTarget = r.target.startsWith('/') ? r.target.slice(1) : path.posix.normalize(path.posix.join('ppt', r.target));
        await copyPartTree(absTarget);
      }
      presRels.push(r);
    }
    const mLst = /<p:sldMasterIdLst\b[^>]*>[\s\S]*?<\/p:sldMasterIdLst>/.exec(origPresXml);
    const lParts = Object.keys(zip.files).filter((f) => /^ppt\/slideLayouts\/.+\.xml$/i.test(f));
    if (mLst && lParts.length) {
      sldMasterIdLstXml = mLst[0];
      hasPreservedMasters = true;
      const nLst = /<p:notesMasterIdLst\b[^>]*>[\s\S]*?<\/p:notesMasterIdLst>/.exec(origPresXml);
      if (nLst) notesMasterIdLstXml = nLst[0];
      const fLst = /<p:embeddedFontLst\b[^>]*>[\s\S]*?<\/p:embeddedFontLst>/.exec(origPresXml);
      if (fLst) embeddedFontLstXml = fLst[0];
    } else {
      presRels = [];
    }
  }

  if (!hasPreservedMasters) {
    ctOverrides.set('ppt/slideMasters/slideMaster1.xml', 'application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml');
    ctOverrides.set('ppt/slideLayouts/slideLayout1.xml', 'application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml');
    ctOverrides.set('ppt/theme/theme1.xml', 'application/vnd.openxmlformats-officedocument.theme+xml');
    presRels = [
      { id: 'rId1', type: REL_MASTER, target: 'slideMasters/slideMaster1.xml' },
      { id: 'rId2', type: REL_THEME, target: 'theme/theme1.xml' },
    ];
    zip.file('ppt/theme/theme1.xml', themeXml(m.theme));
    zip.file('ppt/slideMasters/slideMaster1.xml', SLIDE_MASTER_XML);
    zip.file('ppt/slideMasters/_rels/slideMaster1.xml.rels', relsXml([
      { id: 'rId1', type: REL_LAYOUT, target: '../slideLayouts/slideLayout1.xml' },
      { id: 'rId2', type: REL_THEME, target: '../theme/theme1.xml' },
    ]));
    zip.file('ppt/slideLayouts/slideLayout1.xml', SLIDE_LAYOUT_XML);
    zip.file('ppt/slideLayouts/_rels/slideLayout1.xml.rels', relsXml([
      { id: 'rId1', type: REL_MASTER, target: '../slideMasters/slideMaster1.xml' },
    ]));
  }

  let mediaSeq = 0;
  const addMedia = (ext, buf) => {
    let name;
    do { name = `image${++mediaSeq}.${ext}`; } while (zip.file(`ppt/media/${name}`));
    ctDefaultsSet.add(ext);
    zip.file(`ppt/media/${name}`, buf);
    return name;
  };

  let presRidSeq = Math.max(2, ...presRels.map((r) => Number(/\d+/.exec(r.id)?.[0] || 0)));
  const fallbackLayoutPart = Object.keys(zip.files).find((f) => /^ppt\/slideLayouts\/.+\.xml$/i.test(f)) || 'ppt/slideLayouts/slideLayout1.xml';
  const sldIdEntries = [];

  for (let idx = 0; idx < m.slides.length; idx++) {
    const slide = m.slides[idx];
    const n = idx + 1;
    const presRid = `rId${++presRidSeq}`;
    presRels.push({ id: presRid, type: REL_SLIDE, target: `slides/slide${n}.xml` });
    sldIdEntries.push(`<p:sldId id="${256 + idx}" r:id="${presRid}"/>`);
    ctOverrides.set(`ppt/slides/slide${n}.xml`, 'application/vnd.openxmlformats-officedocument.presentationml.slide+xml');

    const layoutPart = slide.origLayoutPart && zip.file(slide.origLayoutPart) ? slide.origLayoutPart : fallbackLayoutPart;
    const layoutTarget = path.posix.relative('ppt/slides', layoutPart);
    const slideRels = [{ id: 'rId1', type: REL_LAYOUT, target: layoutTarget }];
    let relSeq = 1;
    const usedRids = new Set(['rId1']);
    const addRel = (type, target, external = false, preferredId = null) => {
      let id = preferredId && !usedRids.has(preferredId) ? preferredId : null;
      if (!id) {
        do { id = `rId${++relSeq}`; } while (usedRids.has(id));
      }
      usedRids.add(id);
      slideRels.push({ id, type, target, external });
      return id;
    };

    const bg = slideBgXml(slide.background, addMedia, addRel);
    let shapeSeq = 1;
    const bodyParts = [];
    for (const el of slide.elements || []) {
      const id = ++shapeSeq;
      if ((el.type === 'chart' || el.type === 'smartart' || el.type === 'media') && el.origXml && origZip) {
        if (el.drawingPart) await copyPartTree(el.drawingPart);
        const remaps = [];
        for (const [oldRid, info] of Object.entries(el.origRels || {})) {
          if (!info?.target) continue;
          let relTarget = info.target;
          if (!info.external) {
            await copyPartTree(info.target);
            relTarget = path.posix.relative('ppt/slides', info.target);
          }
          const newRid = addRel(info.type, relTarget, Boolean(info.external), oldRid);
          if (newRid !== oldRid) remaps.push([oldRid, newRid]);
        }
        let xml = updatePreservedXfrm(el.origXml, el, id);
        for (const [oldRid, newRid] of remaps) {
          xml = xml.replace(new RegExp(`="${escRe(oldRid)}"`, 'g'), `="${newRid}"`);
        }
        bodyParts.push(xml);
        continue;
      }
      if (el.type === 'image') bodyParts.push(imageXml(el, id, addMedia, addRel));
      else if (el.type === 'table') bodyParts.push(tableXml(el, id, addRel));
      else if (el.type === 'shape') bodyParts.push(shapeXml(el, id, addRel));
    }
    const body = bodyParts.join('');

    if (slide.notes && String(slide.notes).trim()) {
      addRel(REL_NOTES, `../notesSlides/notesSlide${n}.xml`, false);
      ctOverrides.set(`ppt/notesSlides/notesSlide${n}.xml`, 'application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml');
      zip.file(`ppt/notesSlides/notesSlide${n}.xml`, notesSlideXml(slide.notes));
      zip.file(`ppt/notesSlides/_rels/notesSlide${n}.xml.rels`, relsXml([
        { id: 'rId1', type: REL_SLIDE, target: `../slides/slide${n}.xml` },
      ]));
    }

    const slideXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}" xmlns:mc="${NS_MC}" xmlns:p14="${NS_P14}" xmlns:a14="${NS_A14}" xmlns:dgm="${NS_DGM}" xmlns:c="${NS_C}">
  <p:cSld>
    ${bg}
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
      ${body}
    </p:spTree>
  </p:cSld>
  ${slide.transitionXml || ''}
  ${slide.timingXml || ''}
</p:sld>`;

    zip.file(`ppt/slides/slide${n}.xml`, slideXml);
    zip.file(`ppt/slides/_rels/slide${n}.xml.rels`, relsXml(slideRels));
  }

  const presentationXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}" saveSubsetFonts="1">
  ${sldMasterIdLstXml}
  ${notesMasterIdLstXml}
  <p:sldIdLst>${sldIdEntries.join('')}</p:sldIdLst>
  <p:sldSz cx="${pxEmu(width)}" cy="${pxEmu(height)}"/>
  <p:notesSz cx="6858000" cy="9144000"/>
  ${embeddedFontLstXml}
</p:presentation>`;

  const ctDefaults = [...ctDefaultsSet].map((ext) => `<Default Extension="${ext}" ContentType="${defaultMimes[ext] || 'application/octet-stream'}"/>`).join('');
  const ctParts = [...ctOverrides.entries()].map(([part, type]) => `<Override PartName="/${part}" ContentType="${type}"/>`).join('');
  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="${NS_CT}">${ctDefaults}${ctParts}</Types>`;

  zip.file('[Content_Types].xml', contentTypesXml);
  zip.file('_rels/.rels', relsXml([{ id: 'rId1', type: REL_OFFICE_DOC, target: 'ppt/presentation.xml' }]));
  zip.file('ppt/presentation.xml', presentationXml);
  zip.file('ppt/_rels/presentation.xml.rels', relsXml(presRels));

  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

// Grava de forma atômica. Antes da primeira gravação de um arquivo que já existia nesta execução,
// guarda uma cópia do original em `backupDir`.
const backedUp = new Set();
async function writePptx(abs, model, { backupDir, sourcePath } = {}) {
  if (!/\.pptx$/i.test(abs)) throw new Error('Só é possível salvar arquivos .pptx.');
  let origZip = null;
  const srcFile = sourcePath && fs.existsSync(sourcePath) ? sourcePath : fs.existsSync(abs) ? abs : null;
  if (srcFile) {
    try { origZip = await JSZip.loadAsync(await fsp.readFile(srcFile)); } catch {}
  }
  const buffer = await buildPptx(model, { origZip });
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

// Extração rápida de texto de todos os slides (e notas) para geração com IA (main/ai.js).
const unesc = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
function xmlTextLines(xml) {
  const lines = [];
  for (const [, p] of xml.matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g)) {
    const t = [...p.matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g)].map((m) => unesc(m[1])).join('').trim();
    if (t) lines.push(t);
  }
  return lines;
}

async function extractText(abs) {
  const zip = await JSZip.loadAsync(await fsp.readFile(abs));
  const pres = await zip.file('ppt/presentation.xml')?.async('string');
  const presRels = await zip.file('ppt/_rels/presentation.xml.rels')?.async('string');
  const targets = new Map();
  if (presRels) {
    for (const [tag] of presRels.matchAll(/<Relationship\b[^>]*>/g)) {
      const id = /Id="([^"]+)"/.exec(tag)?.[1];
      const target = /Target="([^"]+)"/.exec(tag)?.[1];
      if (id && target) targets.set(id, target.replace(/^\/+/, ''));
    }
  }
  const slideParts = [];
  if (pres) {
    for (const [tag] of pres.matchAll(/<p:sldId\b[^>]*>/g)) {
      const rid = /r:id="([^"]+)"/.exec(tag)?.[1];
      const target = rid && targets.get(rid);
      if (target) slideParts.push(target.startsWith('ppt/') ? target : `ppt/${target}`);
    }
  }
  if (!slideParts.length) {
    Object.keys(zip.files)
      .filter((f) => /^ppt\/slides\/slide\d+\.xml$/i.test(f))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
      .forEach((f) => slideParts.push(f));
  }

  const out = [];
  for (let i = 0; i < slideParts.length; i++) {
    const part = slideParts[i];
    const xml = await zip.file(part)?.async('string');
    if (!xml) continue;
    const lines = xmlTextLines(xml);
    const relFile = part.replace(/\/([^/]+)$/, '/_rels/$1.rels');
    const relXml = await zip.file(relFile)?.async('string');
    let notes = '';
    if (relXml) {
      const m = /Type="[^"]*\/notesSlide"[^>]*Target="([^"]+)"|Target="([^"]+)"[^>]*Type="[^"]*\/notesSlide"/.exec(relXml);
      const nt = m?.[1] || m?.[2];
      if (nt) {
        const notePart = path.posix.normalize(path.posix.join(path.posix.dirname(part), nt));
        const nXml = await zip.file(notePart)?.async('string');
        if (nXml) notes = xmlTextLines(nXml).join('\n');
      }
    }
    const block = [`--- Slide ${i + 1} ---`, ...lines];
    if (notes) block.push(`Notas: ${notes}`);
    out.push(block.join('\n'));
  }
  return out.join('\n\n');
}

module.exports = { buildPptx, writePptx, extractText, emptyModel };
