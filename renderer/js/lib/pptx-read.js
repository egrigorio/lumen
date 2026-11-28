// Leitor puro de .pptx → modelo estruturado de slides para o visualizador/editor.
// Módulo puro: recebe o acesso ao zip e um parser de XML, então roda no renderer (DOMParser + lumen://zip)
// e nos testes (Node + @xmldom/xmldom + jszip).
//
//   pptxToModel({ readText(name) → Promise<string|null>, readDataUrl(name) → Promise<string|null>, parseXml(str) → Document })
//   → { slideSize: { width, height }, theme, fonts, slides: Slide[], warnings: string[] }

import { ommlToLatex, serializeXml, ensureMathNs } from './omml.js';

// ---------- XML (compatível com DOMParser e @xmldom/xmldom) ----------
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
const num = (v) => (v == null || v === '' ? null : Number.parseFloat(v));
function descendants(el, name, out = []) {
  for (let n = el?.firstChild; n; n = n.nextSibling) {
    if (n.nodeType !== 1) continue;
    if (n.localName === name) out.push(n);
    descendants(n, name, out);
  }
  return out;
}

function collectRels(node, rels) {
  const used = {};
  if (!node || !rels?.size) return used;
  const scan = (el) => {
    if (el.attributes) {
      for (let i = 0; i < el.attributes.length; i++) {
        const a = el.attributes[i];
        if (a.name.startsWith('r:') || ['embed', 'link', 'dm', 'lo', 'qs', 'cs', 'id'].includes(a.localName)) {
          if (rels.has(a.value)) used[a.value] = rels.get(a.value);
        }
      }
    }
    for (let n = el.firstChild; n; n = n.nextSibling) if (n.nodeType === 1) scan(n);
  };
  scan(node);
  return used;
}

// ---------- Unidades e cores ----------
// 1 polegada = 914400 EMU = 96 px → 1 px = 9525 EMU
const emuPx = (e) => (e == null ? 0 : Math.round((Number(e) / 9525) * 100) / 100);
const angleDeg = (a) => (a == null ? 0 : Math.round((Number(a) / 60000) * 100) / 100);
const round2 = (n) => Math.round(n * 100) / 100;

const SCHEME_ALIAS = {
  tx1: 'dk1', tx2: 'dk2', bg1: 'lt1', bg2: 'lt2',
  dark1: 'dk1', dark2: 'dk2', light1: 'lt1', light2: 'lt2',
  hyperlink: 'hlink', followedHyperlink: 'folHlink',
};

function clamp255(n) { return Math.max(0, Math.min(255, Math.round(n))); }

function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let h = 0, s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
    else if (max === g) h = ((b - r) / d + 2) / 6;
    else h = ((r - g) / d + 4) / 6;
  }
  return [h, s, l];
}

function hslToRgb(h, s, l) {
  if (s === 0) { const v = clamp255(l * 255); return [v, v, v]; }
  const hue2rgb = (p, q, t) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [clamp255(hue2rgb(p, q, h + 1 / 3) * 255), clamp255(hue2rgb(p, q, h) * 255), clamp255(hue2rgb(p, q, h - 1 / 3) * 255)];
}

function applyColorMods(hex, colorEl) {
  if (!hex || !colorEl) return hex;
  let rgb = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
  const tint = num(at(kid(colorEl, 'tint'), 'val'));
  const shade = num(at(kid(colorEl, 'shade'), 'val'));
  const lumMod = num(at(kid(colorEl, 'lumMod'), 'val'));
  const lumOff = num(at(kid(colorEl, 'lumOff'), 'val'));
  const alpha = num(at(kid(colorEl, 'alpha'), 'val'));

  if (tint != null) {
    const f = tint / 100000;
    rgb = rgb.map((c) => clamp255(c * f + 255 * (1 - f)));
  }
  if (shade != null) {
    const f = shade / 100000;
    rgb = rgb.map((c) => clamp255(c * f));
  }
  if (lumMod != null || lumOff != null) {
    let [h, s, l] = rgbToHsl(rgb[0], rgb[1], rgb[2]);
    if (lumMod != null) l = l * (lumMod / 100000);
    if (lumOff != null) l = l + (lumOff / 100000);
    rgb = hslToRgb(h, s, Math.max(0, Math.min(1, l)));
  }
  const outHex = `#${rgb.map((c) => clamp255(c).toString(16).padStart(2, '0')).join('')}`;
  if (alpha != null && alpha < 100000) {
    const a = Math.max(0, Math.min(1, Math.round((alpha / 100000) * 100) / 100));
    return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${a})`;
  }
  return outHex;
}

function resolveColor(parent, theme, clrMap = {}) {
  if (!parent) return null;
  const srgb = kid(parent, 'srgbClr');
  if (srgb) {
    const v = at(srgb, 'val');
    if (v && /^[0-9a-f]{6}$/i.test(v)) return applyColorMods(`#${v.toLowerCase()}`, srgb);
  }
  const scheme = kid(parent, 'schemeClr');
  if (scheme) {
    const raw = at(scheme, 'val');
    const mapped = clrMap[raw] || SCHEME_ALIAS[raw] || raw;
    const base = theme.colors[mapped] || theme.colors[SCHEME_ALIAS[mapped]] || (mapped === 'phClr' ? theme.colors.accent1 : null);
    if (base) return applyColorMods(base, scheme);
  }
  const sys = kid(parent, 'sysClr');
  if (sys) {
    const v = at(sys, 'lastClr');
    if (v && /^[0-9a-f]{6}$/i.test(v)) return applyColorMods(`#${v.toLowerCase()}`, sys);
  }
  const prst = kid(parent, 'prstClr');
  if (prst) {
    const v = at(prst, 'val');
    if (v) return v;
  }
  return null;
}

function readFill(el, theme, clrMap) {
  if (!el) return null;
  if (kid(el, 'noFill')) return { type: 'none' };
  const solid = kid(el, 'solidFill');
  if (solid) {
    const color = resolveColor(solid, theme, clrMap);
    return color ? { type: 'solid', color } : null;
  }
  const grad = kid(el, 'gradFill');
  if (grad) {
    const gsLst = kid(grad, 'gsLst');
    const stops = kids(gsLst, 'gs').map((gs) => ({
      pos: Math.round((num(at(gs, 'pos')) || 0) / 1000),
      color: resolveColor(gs, theme, clrMap) || '#ffffff',
    })).sort((a, b) => a.pos - b.pos);
    const lin = kid(grad, 'lin');
    const ang = lin ? Math.round((num(at(lin, 'ang')) || 0) / 60000) : 180;
    // OOXML angle 0 = esquerda→direita (90deg em CSS); CSS = (ang + 90) % 360
    const cssDeg = (ang + 90) % 360;
    if (stops.length) return { type: 'gradient', angle: cssDeg, stops };
  }
  return null;
}

function readLine(spPr, theme, clrMap) {
  const ln = kid(spPr, 'ln');
  if (!ln || kid(ln, 'noFill')) return null;
  const fill = readFill(ln, theme, clrMap);
  if (!fill || fill.type === 'none') return null;
  const w = num(at(ln, 'w'));
  const prstDash = at(kid(ln, 'prstDash'), 'val');
  const style = prstDash && /dot/i.test(prstDash) ? 'dotted' : prstDash && /dash/i.test(prstDash) ? 'dashed' : 'solid';
  return {
    width: w ? Math.max(1, Math.round((w / 12700) * 100) / 100) : 1, // pt → px aproximado
    color: fill.type === 'solid' ? fill.color : fill.stops?.[0]?.color || '#000000',
    style,
  };
}

function readShadow(spPr, theme, clrMap) {
  const eff = kid(spPr, 'effectLst');
  const shdw = eff && kid(eff, 'outerShdw');
  if (!shdw) return null;
  const blur = round2((num(at(shdw, 'blurRad')) || 0) / 9525);
  const dist = (num(at(shdw, 'dist')) || 0) / 9525;
  const rad = ((num(at(shdw, 'dir')) || 0) / 60000) * (Math.PI / 180);
  const dx = round2(Math.cos(rad) * dist);
  const dy = round2(Math.sin(rad) * dist);
  const color = resolveColor(shdw, theme, clrMap) || 'rgba(0, 0, 0, 0.35)';
  return { dx, dy, blur, color };
}

function readCustGeom(spPr, box) {
  const cg = kid(spPr, 'custGeom');
  if (!cg) return null;
  const pathLst = kid(cg, 'pathLst');
  if (!pathLst) return null;
  const paths = [];
  let maxW = 0;
  let maxH = 0;
  for (const p of kids(pathLst, 'path')) {
    let pw = num(at(p, 'w'));
    let ph = num(at(p, 'h'));
    const cmds = [];
    let cx = 0;
    let cy = 0;
    const trackPt = (x, y) => {
      if (!pw && x > maxW) maxW = x;
      if (!ph && y > maxH) maxH = y;
    };
    for (const cmd of kids(p)) {
      const tag = cmd.localName;
      if (tag === 'moveTo') {
        const pt = kid(cmd, 'pt');
        if (!pt) continue;
        cx = num(at(pt, 'x')) || 0;
        cy = num(at(pt, 'y')) || 0;
        trackPt(cx, cy);
        cmds.push(`M ${cx} ${cy}`);
      } else if (tag === 'lnTo') {
        const pt = kid(cmd, 'pt');
        if (!pt) continue;
        cx = num(at(pt, 'x')) || 0;
        cy = num(at(pt, 'y')) || 0;
        trackPt(cx, cy);
        cmds.push(`L ${cx} ${cy}`);
      } else if (tag === 'cubicBezTo') {
        const pts = kids(cmd, 'pt');
        if (pts.length >= 3) {
          const coords = pts.slice(0, 3).map((pt) => {
            const x = num(at(pt, 'x')) || 0;
            const y = num(at(pt, 'y')) || 0;
            trackPt(x, y);
            return [x, y];
          });
          cx = coords[2][0];
          cy = coords[2][1];
          cmds.push(`C ${coords.map(([x, y]) => `${x} ${y}`).join(' ')}`);
        }
      } else if (tag === 'quadBezTo') {
        const pts = kids(cmd, 'pt');
        if (pts.length >= 2) {
          const coords = pts.slice(0, 2).map((pt) => {
            const x = num(at(pt, 'x')) || 0;
            const y = num(at(pt, 'y')) || 0;
            trackPt(x, y);
            return [x, y];
          });
          cx = coords[1][0];
          cy = coords[1][1];
          cmds.push(`Q ${coords.map(([x, y]) => `${x} ${y}`).join(' ')}`);
        }
      } else if (tag === 'arcTo') {
        const wR = num(at(cmd, 'wR')) || 0;
        const hR = num(at(cmd, 'hR')) || 0;
        const stAng = num(at(cmd, 'stAng')) || 0;
        const swAng = num(at(cmd, 'swAng')) || 0;
        if (wR > 0 && hR > 0) {
          const st = (stAng / 60000) * (Math.PI / 180);
          const sw = (swAng / 60000) * (Math.PI / 180);
          const ox = cx - wR * Math.cos(st);
          const oy = cy - hR * Math.sin(st);
          const ex = round2(ox + wR * Math.cos(st + sw));
          const ey = round2(oy + hR * Math.sin(st + sw));
          const largeArc = Math.abs(swAng) > 10800000 ? 1 : 0;
          const sweep = swAng >= 0 ? 1 : 0;
          cx = ex;
          cy = ey;
          trackPt(cx, cy);
          cmds.push(`A ${wR} ${hR} 0 ${largeArc} ${sweep} ${ex} ${ey}`);
        }
      } else if (tag === 'close') {
        cmds.push('Z');
      }
    }
    if (cmds.length) {
      paths.push({
        w: pw || maxW || Math.max(1, Math.round((box?.w || 100) * 9525)),
        h: ph || maxH || Math.max(1, Math.round((box?.h || 100) * 9525)),
        d: cmds.join(' '),
      });
    }
  }
  if (!paths.length) return null;
  return {
    w: paths[0].w,
    h: paths[0].h,
    paths: paths.map((p) => p.d),
    origXml: serializeXml(cg),
  };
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
    map.set(at(r, 'Id'), {
      type: at(r, 'Type') || '',
      target: external ? at(r, 'Target') : resolveTarget(part, at(r, 'Target') || ''),
      external,
    });
  }
  return map;
}

async function readTheme(io, themePart) {
  const theme = {
    colors: {
      dk1: '#000000', lt1: '#ffffff', dk2: '#1f497d', lt2: '#eeece1',
      accent1: '#4f81bd', accent2: '#c0504d', accent3: '#9bbb59', accent4: '#8064a2', accent5: '#4bacc6', accent6: '#f79646',
      hlink: '#0000ff', folHlink: '#800080',
    },
    major: 'Calibri',
    minor: 'Calibri',
  };
  if (!themePart) return theme;
  const text = await io.readText(themePart);
  if (!text) return theme;
  const root = io.parseXml(text).documentElement;
  const scheme = descendants(root, 'clrScheme')[0];
  for (const c of kids(scheme)) {
    const srgb = kid(c, 'srgbClr');
    const sys = kid(c, 'sysClr');
    const v = srgb ? at(srgb, 'val') : sys ? at(sys, 'lastClr') : null;
    if (v && /^[0-9a-f]{6}$/i.test(v)) theme.colors[c.localName] = `#${v.toLowerCase()}`;
  }
  const major = at(kid(descendants(root, 'majorFont')[0], 'latin'), 'typeface');
  const minor = at(kid(descendants(root, 'minorFont')[0], 'latin'), 'typeface');
  if (major) theme.major = major;
  if (minor) theme.minor = minor;
  return theme;
}

function readClrMap(root) {
  const el = descendants(root, 'clrMap')[0];
  if (!el) return {};
  const map = {};
  for (const k of ['bg1', 'tx1', 'bg2', 'tx2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink']) {
    const v = at(el, k);
    if (v) map[k] = v;
  }
  return map;
}

function resolveFont(face, theme) {
  if (!face) return null;
  if (face === '+mj-lt' || face === '+mj-ea' || face === '+mj-cs') return theme.major;
  if (face === '+mn-lt' || face === '+mn-ea' || face === '+mn-cs') return theme.minor;
  return face;
}

// ---------- Texto (a:p / a:r / m:oMath) ----------
const BULLET_NUM_MAP = {
  arabicPeriod: 'decimal', arabicParenR: 'decimal',
  alphaLcPeriod: 'lower-alpha', alphaUcPeriod: 'upper-alpha',
  romanLcPeriod: 'lower-roman', romanUcPeriod: 'upper-roman',
};

function readRunProps(rPr, theme, clrMap, rels) {
  const f = {};
  if (!rPr) return f;
  const b = at(rPr, 'b');
  if (b != null) f.bold = b === '1' || b === 'true';
  const it = at(rPr, 'i');
  if (it != null) f.italic = it === '1' || it === 'true';
  const u = at(rPr, 'u');
  if (u != null) f.underline = u !== 'none' && u !== '0' && u !== 'false';
  const strike = at(rPr, 'strike');
  if (strike != null) f.strike = strike !== 'noStrike' && strike !== '0' && strike !== 'false';
  const sz = num(at(rPr, 'sz'));
  if (sz) f.size = Math.round((sz / 100) * 10) / 10;
  const baseline = num(at(rPr, 'baseline'));
  if (baseline > 0) f.sup = true;
  else if (baseline < 0) f.sub = true;
  const cap = at(rPr, 'cap');
  if (cap === 'all') f.caps = true;
  const fill = readFill(rPr, theme, clrMap);
  if (fill?.type === 'solid') f.color = fill.color;
  const hl = kid(rPr, 'highlight');
  if (hl) {
    const c = resolveColor(hl, theme, clrMap);
    if (c) f.background = c;
  }
  const latin = kid(rPr, 'latin') || kid(rPr, 'ea') || kid(rPr, 'cs');
  const face = resolveFont(at(latin, 'typeface'), theme);
  if (face) f.font = face;
  const hlink = kid(rPr, 'hlinkClick');
  if (hlink && rels) {
    const rid = at(hlink, 'r:id') || at(hlink, 'id');
    const rel = rid && rels.get(rid);
    if (rel?.external && rel.target) f.link = rel.target;
  }
  return f;
}

function readLevelDefaults(lstStyle, theme, clrMap) {
  const levels = {};
  if (!lstStyle) return levels;
  for (let lvl = 0; lvl < 9; lvl++) {
    const pPr = kid(lstStyle, `lvl${lvl + 1}pPr`);
    if (!pPr) continue;
    const defRPr = kid(pPr, 'defRPr');
    levels[lvl] = {
      align: { l: 'left', ctr: 'center', r: 'right', just: 'justify' }[at(pPr, 'algn')] || null,
      run: readRunProps(defRPr, theme, clrMap, null),
    };
  }
  return levels;
}

function readParagraphs(txBody, theme, clrMap, rels, defaults = {}) {
  const paragraphs = [];
  if (!txBody) return paragraphs;
  const lstDefaults = readLevelDefaults(kid(txBody, 'lstStyle'), theme, clrMap);

  for (const p of kids(txBody, 'p')) {
    const pPr = kid(p, 'pPr');
    const lvl = Number(at(pPr, 'lvl') || 0);
    const baseLvl = { ...(defaults[lvl]?.run || {}), ...(lstDefaults[lvl]?.run || {}) };
    const algnRaw = at(pPr, 'algn');
    const align = { l: 'left', ctr: 'center', r: 'right', just: 'justify', dist: 'justify' }[algnRaw]
      || lstDefaults[lvl]?.align || defaults[lvl]?.align || null;

    let bullet = null;
    if (pPr) {
      if (kid(pPr, 'buNone')) bullet = null;
      else if (kid(pPr, 'buAutoNum')) {
        const type = at(kid(pPr, 'buAutoNum'), 'type');
        bullet = { kind: 'number', format: BULLET_NUM_MAP[type] || 'decimal', level: lvl };
      } else if (kid(pPr, 'buChar')) {
        bullet = { kind: 'bullet', char: at(kid(pPr, 'buChar'), 'char') || '•', level: lvl };
      }
    }

    const runs = [];
    const walkPChildren = (container) => {
      for (const child of kids(container)) {
        const cn = child.localName;
        if (cn === 'r' || cn === 'fld') {
          const t = kid(child, 't');
          const text = t ? t.textContent : '';
          if (!text) continue;
          const rProps = readRunProps(kid(child, 'rPr'), theme, clrMap, rels);
          runs.push({ ...baseLvl, ...rProps, text });
        } else if (cn === 'br') {
          runs.push({ type: 'break' });
        } else if (cn === 'AlternateContent') {
          const branch = kid(child, 'Choice') || kid(child, 'Fallback');
          if (branch) walkPChildren(branch);
        } else if (cn === 'm' || cn === 'oMath' || cn === 'oMathPara') {
          const m = cn === 'm' ? (kid(child, 'oMathPara') || kid(child, 'oMath')) : child;
          if (m) {
            runs.push({
              type: 'math',
              latex: ommlToLatex(m),
              omml: ensureMathNs(serializeXml(m)),
              display: m.localName === 'oMathPara',
            });
          }
        }
      }
    };
    walkPChildren(p);

    const para = { align, level: lvl, bullet, runs };
    if (!align) delete para.align;
    if (!lvl) delete para.level;
    if (!bullet) delete para.bullet;
    paragraphs.push(para);
  }
  return paragraphs;
}

// ---------- Geometria e elementos ----------
function readXfrm(xfrm) {
  if (!xfrm) return null;
  const off = kid(xfrm, 'off');
  const ext = kid(xfrm, 'ext');
  if (!off || !ext) return null;
  return {
    x: emuPx(at(off, 'x')),
    y: emuPx(at(off, 'y')),
    w: emuPx(at(ext, 'cx')),
    h: emuPx(at(ext, 'cy')),
    rot: angleDeg(at(xfrm, 'rot')),
  };
}

function readBodyPr(txBody) {
  const bp = kid(txBody, 'bodyPr');
  if (!bp) return {};
  const out = {};
  const anchor = { t: 'top', ctr: 'middle', b: 'bottom' }[at(bp, 'anchor')];
  if (anchor) out.valign = anchor;
  const lIns = at(bp, 'lIns');
  const rIns = at(bp, 'rIns');
  const tIns = at(bp, 'tIns');
  const bIns = at(bp, 'bIns');
  if (lIns != null) out.padLeft = emuPx(lIns);
  if (rIns != null) out.padRight = emuPx(rIns);
  if (tIns != null) out.padTop = emuPx(tIns);
  if (bIns != null) out.padBottom = emuPx(bIns);
  return out;
}

function phKey(nvPr) {
  const ph = kid(nvPr, 'ph');
  if (!ph) return null;
  const rawType = at(ph, 'type');
  const type = rawType || 'body';
  const idx = at(ph, 'idx') || '';
  return { type, hasType: Boolean(rawType), idx, key: `${type}:${idx}` };
}

function findPh(map, ph) {
  if (!ph || !map?.size) return null;
  if (ph.hasType) {
    return map.get(ph.key)
      || (ph.idx ? map.get(`idx:${ph.idx}`) : null)
      || map.get(`${ph.type}:`)
      || (ph.type === 'ctrTitle' ? map.get('title:') : null)
      || (ph.type === 'title' ? map.get('ctrTitle:') : null)
      || null;
  }
  // Sem `type` explícito no slide: casa por `idx` primeiro (no OOXML, o tipo vem do layout).
  return (ph.idx ? map.get(`idx:${ph.idx}`) : null)
    || map.get(ph.key)
    || map.get(`${ph.type}:`)
    || null;
}

function readPlaceholders(root, theme, clrMap) {
  const map = new Map();
  const spTree = descendants(root, 'spTree')[0];
  if (!spTree) return map;

  const walk = (container, groupMap = null) => {
    for (const node of kids(container)) {
      const tag = node.localName;
      if (tag === 'grpSp') {
        const grpSpPr = kid(node, 'grpSpPr');
        const xfrm = kid(grpSpPr, 'xfrm');
        const outer = readXfrm(xfrm);
        const chOff = kid(xfrm, 'chOff');
        const chExt = kid(xfrm, 'chExt');
        if (outer && chOff && chExt) {
          const mappedOuter = transformBox(outer, groupMap);
          walk(node, {
            x: mappedOuter.x, y: mappedOuter.y, w: mappedOuter.w, h: mappedOuter.h, rot: mappedOuter.rot,
            chX: emuPx(at(chOff, 'x')), chY: emuPx(at(chOff, 'y')),
            chW: emuPx(at(chExt, 'cx')), chH: emuPx(at(chExt, 'cy')),
          });
        }
        continue;
      }
      if (tag === 'AlternateContent') {
        const branch = kid(node, 'Choice') || kid(node, 'Fallback');
        if (branch) walk(branch, groupMap);
        continue;
      }
      if (tag !== 'sp') continue;
      const nvPr = kid(kid(node, 'nvSpPr'), 'nvPr');
      const ph = phKey(nvPr);
      if (!ph) continue;
      const rawXfrm = readXfrm(kid(kid(node, 'spPr'), 'xfrm'));
      const xfrm = rawXfrm ? transformBox(rawXfrm, groupMap) : null;
      const txBody = kid(node, 'txBody');
      const defaults = readLevelDefaults(kid(txBody, 'lstStyle'), theme, clrMap);
      const info = { type: ph.type, xfrm, defaults, body: readBodyPr(txBody), fill: readFill(kid(node, 'spPr'), theme, clrMap) };
      map.set(ph.key, info);
      if (ph.idx && !map.has(`idx:${ph.idx}`)) map.set(`idx:${ph.idx}`, info);
      if (!map.has(`${ph.type}:`)) map.set(`${ph.type}:`, info);
    }
  };

  walk(spTree);
  return map;
}

function readTxStyles(masterRoot, theme, clrMap) {
  const txStyles = descendants(masterRoot, 'txStyles')[0];
  if (!txStyles) return {};
  return {
    title: readLevelDefaults(kid(txStyles, 'titleStyle'), theme, clrMap),
    body: readLevelDefaults(kid(txStyles, 'bodyStyle'), theme, clrMap),
    other: readLevelDefaults(kid(txStyles, 'otherStyle'), theme, clrMap),
  };
}

async function readBackground(root, rels, io, theme, clrMap) {
  const cSld = descendants(root, 'cSld')[0];
  const bg = kid(cSld, 'bg');
  if (!bg) return null;
  const bgPr = kid(bg, 'bgPr');
  if (bgPr) {
    const blipFill = kid(bgPr, 'blipFill');
    if (blipFill) {
      const blip = kid(blipFill, 'blip');
      const rid = at(blip, 'r:embed') || at(blip, 'embed');
      const rel = rid && rels.get(rid);
      if (rel && !rel.external) {
        const dataUrl = await io.readDataUrl(rel.target);
        if (dataUrl) return { type: 'image', src: dataUrl };
      }
    }
    const fill = readFill(bgPr, theme, clrMap);
    if (fill && fill.type !== 'none') return fill;
  }
  const bgRef = kid(bg, 'bgRef');
  if (bgRef) {
    const color = resolveColor(bgRef, theme, clrMap);
    if (color) return { type: 'solid', color };
  }
  return null;
}

function mergeDefaults(a, b) {
  const out = {};
  for (let i = 0; i < 9; i++) {
    if (!a?.[i] && !b?.[i]) continue;
    out[i] = {
      align: b?.[i]?.align || a?.[i]?.align || null,
      run: { ...(a?.[i]?.run || {}), ...(b?.[i]?.run || {}) },
    };
  }
  return out;
}

function transformBox(box, groupMap) {
  if (!groupMap || !box) return box;
  const sx = groupMap.chW ? groupMap.w / groupMap.chW : 1;
  const sy = groupMap.chH ? groupMap.h / groupMap.chH : 1;
  return {
    x: round2(groupMap.x + (box.x - groupMap.chX) * sx),
    y: round2(groupMap.y + (box.y - groupMap.chY) * sy),
    w: round2(box.w * sx),
    h: round2(box.h * sy),
    rot: (box.rot || 0) + (groupMap.rot || 0),
  };
}

function readTable(graphicFrame, xfrm, theme, clrMap, rels) {
  const tbl = descendants(graphicFrame, 'tbl')[0];
  if (!tbl) return null;
  const grid = kid(tbl, 'tblGrid');
  const columns = kids(grid, 'gridCol').map((c) => emuPx(at(c, 'w')) || 80);
  const rows = [];
  for (const tr of kids(tbl, 'tr')) {
    const height = emuPx(at(tr, 'h')) || 32;
    const cells = [];
    for (const tc of kids(tr, 'tc')) {
      const vMerge = at(tc, 'vMerge') === '1' || at(tc, 'vMerge') === 'true';
      const hMerge = at(tc, 'hMerge') === '1' || at(tc, 'hMerge') === 'true';
      if (vMerge || hMerge) continue;
      const colspan = Number(at(tc, 'gridSpan') || 1);
      const rowspan = Number(at(tc, 'rowSpan') || 1);
      const tcPr = kid(tc, 'tcPr');
      const fill = readFill(tcPr, theme, clrMap);
      const valign = { t: 'top', ctr: 'middle', b: 'bottom' }[at(tcPr, 'anchor')] || 'middle';
      const paragraphs = readParagraphs(kid(tc, 'txBody'), theme, clrMap, rels);
      cells.push({
        colspan: colspan > 1 ? colspan : undefined,
        rowspan: rowspan > 1 ? rowspan : undefined,
        shade: fill?.type === 'solid' ? fill.color : undefined,
        valign,
        paragraphs: paragraphs.length ? paragraphs : [{ runs: [] }],
      });
    }
    if (cells.length) rows.push({ height, cells });
  }
  if (!rows.length) return null;
  return {
    type: 'table',
    x: xfrm.x, y: xfrm.y, w: xfrm.w, h: xfrm.h,
    columns,
    rows,
  };
}

async function readChart(io, chartPart, theme, clrMap) {
  const xml = await io.readText(chartPart);
  if (!xml) return null;
  const root = io.parseXml(xml).documentElement;
  const cChart = kid(root, 'chart');
  if (!cChart) return null;

  const titleEl = kid(cChart, 'title');
  const title = titleEl ? descendants(titleEl, 't').map((t) => t.textContent).join('').trim() : '';
  const plotArea = kid(cChart, 'plotArea');
  if (!plotArea) return null;

  let kind = null;
  let chartEl = null;
  for (const child of kids(plotArea)) {
    const ln = child.localName;
    if (ln === 'barChart' || ln === 'bar3DChart') {
      const dir = at(kid(child, 'barDir'), 'val');
      kind = dir === 'bar' ? 'bar' : 'column';
      chartEl = child;
      break;
    }
    if (ln === 'lineChart' || ln === 'line3DChart' || ln === 'areaChart' || ln === 'area3DChart') {
      kind = 'line';
      chartEl = child;
      break;
    }
    if (ln === 'pieChart' || ln === 'pie3DChart' || ln === 'doughnutChart') {
      kind = 'pie';
      chartEl = child;
      break;
    }
  }
  if (!chartEl) return null;

  const ACCENTS = [
    theme.colors.accent1 || '#4f81bd',
    theme.colors.accent2 || '#c0504d',
    theme.colors.accent3 || '#9bbb59',
    theme.colors.accent4 || '#8064a2',
    theme.colors.accent5 || '#4bacc6',
    theme.colors.accent6 || '#f79646',
  ];

  const readCachePts = (el, numeric = false) => {
    const pts = descendants(el, 'pt');
    const arr = [];
    for (const pt of pts) {
      const idx = Number(at(pt, 'idx') ?? arr.length);
      const v = kid(pt, 'v')?.textContent ?? '';
      arr[idx] = numeric ? (Number.parseFloat(v) || 0) : v;
    }
    return arr;
  };

  let categories = [];
  const series = [];
  const serEls = kids(chartEl, 'ser');
  serEls.forEach((ser, i) => {
    const tx = kid(ser, 'tx');
    const name = tx ? (kid(tx, 'v')?.textContent || descendants(tx, 'v')[0]?.textContent || `Série ${i + 1}`) : `Série ${i + 1}`;
    const catEl = kid(ser, 'cat');
    if (catEl && !categories.length) categories = readCachePts(catEl, false);
    const valEl = kid(ser, 'val');
    const values = valEl ? readCachePts(valEl, true) : [];
    const fill = readFill(kid(ser, 'spPr'), theme, clrMap);
    const color = fill?.type === 'solid' ? fill.color : ACCENTS[i % ACCENTS.length];
    if (values.length) series.push({ name: String(name).trim(), color, values });
  });

  if (!series.length) return null;
  const len = Math.max(categories.length, ...series.map((s) => s.values.length));
  if (!categories.length) categories = Array.from({ length: len }, (_, i) => String(i + 1));
  return { title, kind, categories, series };
}

async function readSmartArt(graphicFrame, box, ctx) {
  const relIds = descendants(graphicFrame, 'relIds')[0];
  if (!relIds) return null;
  const dmRid = at(relIds, 'r:dm') || at(relIds, 'dm');
  const dmRel = dmRid && ctx.rels.get(dmRid);
  let drawingPart = null;

  if (dmRel && !dmRel.external) {
    const dataXml = await ctx.io.readText(dmRel.target);
    if (dataXml) {
      const dataRoot = ctx.io.parseXml(dataXml).documentElement;
      const ext = descendants(dataRoot, 'dataModelExt')[0];
      const extRid = ext && at(ext, 'relId');
      const extRel = extRid && ctx.rels.get(extRid);
      if (extRel && !extRel.external) drawingPart = extRel.target;
    }
    if (!drawingPart) {
      const candidate = dmRel.target.replace(/\/data(\d*\.xml)$/i, '/drawing$1');
      if (candidate !== dmRel.target && (await ctx.io.readText(candidate))) drawingPart = candidate;
    }
  }
  if (!drawingPart) {
    const drwRel = [...ctx.rels.values()].find((r) => r.type.endsWith('/diagramDrawing'));
    if (drwRel && !drwRel.external) drawingPart = drwRel.target;
  }
  if (!drawingPart) return null;

  const xml = await ctx.io.readText(drawingPart);
  if (!xml) return null;
  const root = ctx.io.parseXml(xml).documentElement;
  const spTree = descendants(root, 'spTree')[0];
  if (!spTree) return null;

  const drwRels = await readRels(ctx.io, drawingPart);
  const shapes = await readTree(spTree, {
    ...ctx,
    rels: drwRels,
    layoutPhs: new Map(),
    masterPhs: new Map(),
    skipPlaceholders: false,
  });
  if (!shapes.length) return null;

  // Normaliza coordenadas dos sub-elementos para dentro da caixa (0, 0, box.w, box.h)
  const minX = Math.min(...shapes.map((s) => s.x));
  const minY = Math.min(...shapes.map((s) => s.y));
  const maxX = Math.max(...shapes.map((s) => s.x + s.w));
  const maxY = Math.max(...shapes.map((s) => s.y + s.h));
  const looksGlobal = minX >= box.x - 12 && minY >= box.y - 12 && maxX <= box.x + box.w + 12 && (box.x > 12 || box.y > 12);
  if (looksGlobal) {
    for (const s of shapes) {
      s.x = round2(s.x - box.x);
      s.y = round2(s.y - box.y);
    }
  }

  const origRels = collectRels(graphicFrame, ctx.rels);
  for (const [k, v] of ctx.rels.entries()) {
    if (v.target === drawingPart) origRels[k] = v;
  }

  return {
    type: 'smartart',
    x: box.x, y: box.y, w: box.w, h: box.h,
    shapes,
    drawingPart,
    origXml: serializeXml(graphicFrame),
    origRels,
  };
}

async function readTree(container, ctx, groupMap = null) {
  const elements = [];
  const { rels, io, theme, clrMap, layoutPhs, masterPhs, masterTxStyles, warnings, skipPlaceholders } = ctx;

  for (const node of kids(container)) {
    const tag = node.localName;

    if (tag === 'grpSp') {
      const grpSpPr = kid(node, 'grpSpPr');
      const xfrm = kid(grpSpPr, 'xfrm');
      const outer = readXfrm(xfrm);
      const chOff = kid(xfrm, 'chOff');
      const chExt = kid(xfrm, 'chExt');
      if (outer && chOff && chExt) {
        const mappedOuter = transformBox(outer, groupMap);
        const childMap = {
          x: mappedOuter.x, y: mappedOuter.y, w: mappedOuter.w, h: mappedOuter.h, rot: mappedOuter.rot,
          chX: emuPx(at(chOff, 'x')), chY: emuPx(at(chOff, 'y')),
          chW: emuPx(at(chExt, 'cx')), chH: emuPx(at(chExt, 'cy')),
        };
        elements.push(...(await readTree(node, ctx, childMap)));
      }
      continue;
    }

    if (tag === 'AlternateContent') {
      const branch = kid(node, 'Choice') || kid(node, 'Fallback');
      if (branch) elements.push(...(await readTree(branch, ctx, groupMap)));
      continue;
    }

    if (tag === 'sp') {
      const nvSpPr = kid(node, 'nvSpPr');
      const cNvPr = kid(nvSpPr, 'cNvPr');
      const nvPr = kid(nvSpPr, 'nvPr');
      const ph = phKey(nvPr);
      if (skipPlaceholders && ph) continue;

      const layoutPh = findPh(layoutPhs, ph);
      const masterPh = findPh(masterPhs, ph);

      const spPr = kid(node, 'spPr');
      let box = readXfrm(kid(spPr, 'xfrm')) || layoutPh?.xfrm || masterPh?.xfrm;
      if (!box || (box.w <= 0 && box.h <= 0)) continue;
      box = transformBox(box, groupMap);

      const customGeom = readCustGeom(spPr, box);
      const geom = customGeom ? 'custom' : (at(kid(spPr, 'prstGeom'), 'prst') || 'rect');
      const fill = readFill(spPr, theme, clrMap) || layoutPh?.fill || masterPh?.fill || null;
      const border = readLine(spPr, theme, clrMap);
      const shadow = readShadow(spPr, theme, clrMap);
      const txBody = kid(node, 'txBody');

      // Estilos padrão de texto para o placeholder (master txStyles → master ph → layout ph)
      let defaults = masterTxStyles.other || {};
      if (ph) {
        const phType = ph.hasType ? ph.type : (layoutPh?.type || masterPh?.type || ph.type);
        const isTitle = phType === 'title' || phType === 'ctrTitle';
        defaults = isTitle ? (masterTxStyles.title || {}) : (masterTxStyles.body || {});
        defaults = mergeDefaults(defaults, masterPh?.defaults);
        defaults = mergeDefaults(defaults, layoutPh?.defaults);
      }

      const bodyPr = { ...(masterPh?.body || {}), ...(layoutPh?.body || {}), ...readBodyPr(txBody) };
      const paragraphs = readParagraphs(txBody, theme, clrMap, rels, defaults);
      const hasText = paragraphs.some((p) => p.runs.length > 0);
      const hasFill = fill && fill.type !== 'none';
      const hasBorder = Boolean(border);

      // Ignora placeholders ou formas decorativas totalmente vazias
      if (!hasText && !hasFill && !hasBorder && (ph || skipPlaceholders)) continue;

      const elem = {
        type: 'shape',
        shape: geom,
        name: at(cNvPr, 'name') || undefined,
        placeholder: ph?.type || undefined,
        x: box.x, y: box.y, w: box.w, h: box.h,
        rot: box.rot || undefined,
        fill: hasFill ? fill : undefined,
        border: border || undefined,
        shadow: shadow || undefined,
        customGeom: customGeom ? { w: customGeom.w, h: customGeom.h, paths: customGeom.paths } : undefined,
        origGeomXml: customGeom?.origXml || undefined,
        valign: bodyPr.valign || 'top',
        paragraphs: paragraphs.length ? paragraphs : [{ runs: [] }],
      };
      elements.push(elem);
      continue;
    }

    if (tag === 'pic') {
      const nvPicPr = kid(node, 'nvPicPr');
      const cNvPr = kid(nvPicPr, 'cNvPr');
      const nvPr = kid(nvPicPr, 'nvPr');
      const ph = phKey(nvPr);
      if (skipPlaceholders && ph) continue;

      const blipFill = kid(node, 'blipFill');
      const blip = kid(blipFill, 'blip');
      const rid = at(blip, 'r:embed') || at(blip, 'embed');
      const spPr = kid(node, 'spPr');
      const layoutPh = findPh(layoutPhs, ph);
      const masterPh = findPh(masterPhs, ph);
      let box = readXfrm(kid(spPr, 'xfrm')) || layoutPh?.xfrm || masterPh?.xfrm;
      if (!box || box.w <= 0 || box.h <= 0) continue;
      box = transformBox(box, groupMap);
      const shadow = readShadow(spPr, theme, clrMap);

      const videoEl = nvPr && (kid(nvPr, 'videoFile') || descendants(nvPr, 'videoFile')[0]);
      const audioEl = nvPr && (kid(nvPr, 'audioFile') || descendants(nvPr, 'audioFile')[0]);
      const p14Media = nvPr && descendants(nvPr, 'media')[0];
      if (videoEl || audioEl || p14Media) {
        const mediaRid = (p14Media && (at(p14Media, 'r:embed') || at(p14Media, 'r:link')))
          || at(videoEl, 'r:link') || at(audioEl, 'r:link') || at(videoEl, 'r:embed') || at(audioEl, 'r:embed');
        const mediaRel = mediaRid && rels.get(mediaRid);
        if (mediaRel && !mediaRel.external) {
          const posterRel = rid && rels.get(rid);
          const poster = (posterRel && !posterRel.external) ? await io.readDataUrl(posterRel.target) : null;
          elements.push({
            type: 'media',
            mediaKind: videoEl ? 'video' : 'audio',
            x: box.x, y: box.y, w: box.w, h: box.h,
            rot: box.rot || undefined,
            mediaPart: mediaRel.target,
            poster: poster || undefined,
            alt: at(cNvPr, 'descr') || at(cNvPr, 'name') || '',
            origXml: serializeXml(node),
            origRels: collectRels(node, rels),
          });
        } else {
          warnings.add('vídeo ou áudio embutido');
        }
        continue;
      }

      const rel = rid && rels.get(rid);
      if (rel && !rel.external) {
        const src = await io.readDataUrl(rel.target);
        if (src) {
          elements.push({
            type: 'image',
            x: box.x, y: box.y, w: box.w, h: box.h,
            rot: box.rot || undefined,
            shadow: shadow || undefined,
            src,
            alt: at(cNvPr, 'descr') || at(cNvPr, 'name') || '',
          });
        }
      }
      continue;
    }

    if (tag === 'graphicFrame') {
      let box = readXfrm(kid(node, 'xfrm'));
      if (!box) continue;
      box = transformBox(box, groupMap);
      if (descendants(node, 'tbl').length) {
        const tbl = readTable(node, box, theme, clrMap, rels);
        if (tbl) elements.push(tbl);
      } else if (descendants(node, 'chart').length) {
        const chRef = descendants(node, 'chart')[0];
        const rid = at(chRef, 'r:id') || at(chRef, 'id');
        const rel = rid && rels.get(rid);
        const chart = rel && !rel.external ? await readChart(io, rel.target, theme, clrMap) : null;
        if (chart) {
          elements.push({
            type: 'chart',
            x: box.x, y: box.y, w: box.w, h: box.h,
            chart,
            origXml: serializeXml(node),
            origRels: collectRels(node, rels),
          });
        } else {
          warnings.add('gráficos');
        }
      } else if (descendants(node, 'relIds').length) {
        const smart = await readSmartArt(node, box, ctx);
        if (smart) elements.push(smart);
        else warnings.add('SmartArt');
      }
      continue;
    }

    if (tag === 'cxnSp') {
      const spPr = kid(node, 'spPr');
      let box = readXfrm(kid(spPr, 'xfrm'));
      const border = readLine(spPr, theme, clrMap);
      if (!box || !border) continue;
      box = transformBox(box, groupMap);
      elements.push({
        type: 'shape',
        shape: 'line',
        x: box.x, y: box.y, w: Math.max(2, box.w), h: Math.max(2, box.h),
        rot: box.rot || undefined,
        border,
        paragraphs: [],
      });
    }
  }
  return elements;
}

async function readNotes(io, slideRels) {
  const notesRel = [...slideRels.values()].find((r) => r.type.endsWith('/notesSlide'));
  if (!notesRel) return '';
  const text = await io.readText(notesRel.target);
  if (!text) return '';
  const root = io.parseXml(text).documentElement;
  const parts = [];
  for (const sp of descendants(root, 'sp')) {
    const ph = kid(kid(kid(sp, 'nvSpPr'), 'nvPr'), 'ph');
    if (ph && at(ph, 'type') === 'sldNum') continue;
    const txBody = kid(sp, 'txBody');
    if (!txBody) continue;
    for (const p of kids(txBody, 'p')) {
      const line = descendants(p, 't').map((t) => t.textContent).join('');
      if (line) parts.push(line);
    }
  }
  return parts.join('\n').trim();
}

function parseTransition(transEl) {
  if (!transEl) return null;
  let kind = 'fade';
  let dir = 'l';
  for (const c of kids(transEl)) {
    if (c.localName === 'sndAc' || c.localName === 'extLst') continue;
    if (c.localName === 'push') kind = 'push';
    else if (['wipe', 'cover', 'uncover', 'pull'].includes(c.localName)) kind = 'slide';
    else if (c.localName === 'fade') kind = 'fade';
    else kind = 'fade';
    const d = at(c, 'dir');
    if (d) dir = d;
    break;
  }
  const spd = at(transEl, 'spd');
  const durAttr = num(at(transEl, 'p14:dur')) ?? num(at(transEl, 'dur'));
  const duration = durAttr || (spd === 'slow' ? 700 : spd === 'fast' ? 250 : 400);
  return { kind, dir, duration };
}

// ---------- Entrada ----------
export async function pptxToModel(io) {
  const presText = await io.readText('ppt/presentation.xml');
  if (!presText) throw new Error('Arquivo .pptx inválido (ppt/presentation.xml ausente).');
  const presRoot = io.parseXml(presText).documentElement;
  const presRels = await readRels(io, 'ppt/presentation.xml');

  const sldSz = kid(presRoot, 'sldSz');
  const slideSize = {
    width: sldSz ? emuPx(at(sldSz, 'cx')) || 960 : 960,
    height: sldSz ? emuPx(at(sldSz, 'cy')) || 540 : 540,
  };

  // Tema padrão da apresentação
  const themeRel = [...presRels.values()].find((r) => r.type.endsWith('/theme'));
  const theme = await readTheme(io, themeRel?.target);

  // Fontes embutidas (ppt/fonts/*)
  const fonts = [];
  const embLst = kid(presRoot, 'embeddedFontLst');
  if (embLst) {
    for (const ef of kids(embLst, 'embeddedFont')) {
      const family = at(kid(ef, 'font'), 'typeface');
      if (!family) continue;
      for (const [tag, weight, style] of [['regular', 400, 'normal'], ['bold', 700, 'normal'], ['italic', 400, 'italic'], ['boldItalic', 700, 'italic']]) {
        const slot = kid(ef, tag);
        const rid = slot && (at(slot, 'r:id') || at(slot, 'id'));
        const rel = rid && presRels.get(rid);
        if (rel && !rel.external) {
          const guid = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i.exec(rel.target);
          const key = at(slot, 'fontKey') || (guid ? `{${guid[1]}}` : null);
          fonts.push({ family, weight, style, part: rel.target, key });
        }
      }
    }
  }

  const warnings = new Set();
  const masterCache = new Map();
  const layoutCache = new Map();

  async function loadMaster(part) {
    if (masterCache.has(part)) return masterCache.get(part);
    const text = await io.readText(part);
    if (!text) return null;
    const root = io.parseXml(text).documentElement;
    const rels = await readRels(io, part);
    const mThemeRel = [...rels.values()].find((r) => r.type.endsWith('/theme'));
    const mTheme = mThemeRel ? await readTheme(io, mThemeRel.target) : theme;
    const clrMap = readClrMap(root);
    const phs = readPlaceholders(root, mTheme, clrMap);
    const txStyles = readTxStyles(root, mTheme, clrMap);
    const spTree = descendants(root, 'spTree')[0];
    const decorations = spTree ? await readTree(spTree, {
      rels, io, theme: mTheme, clrMap,
      layoutPhs: new Map(), masterPhs: phs, masterTxStyles: txStyles,
      warnings, skipPlaceholders: true,
    }) : [];
    const info = {
      theme: mTheme,
      clrMap,
      bg: await readBackground(root, rels, io, mTheme, clrMap),
      phs,
      txStyles,
      decorations,
    };
    masterCache.set(part, info);
    return info;
  }

  async function loadLayout(part) {
    if (layoutCache.has(part)) return layoutCache.get(part);
    const text = await io.readText(part);
    if (!text) return null;
    const root = io.parseXml(text).documentElement;
    const rels = await readRels(io, part);
    const masterRel = [...rels.values()].find((r) => r.type.endsWith('/slideMaster'));
    const master = masterRel ? await loadMaster(masterRel.target) : null;
    const mTheme = master?.theme || theme;
    const clrMap = master?.clrMap || {};
    const phs = readPlaceholders(root, mTheme, clrMap);
    const spTree = descendants(root, 'spTree')[0];
    const decorations = spTree ? await readTree(spTree, {
      rels, io, theme: mTheme, clrMap,
      layoutPhs: phs, masterPhs: master?.phs || new Map(), masterTxStyles: master?.txStyles || {},
      warnings, skipPlaceholders: true,
    }) : [];
    const info = {
      master,
      theme: mTheme,
      clrMap,
      bg: (await readBackground(root, rels, io, mTheme, clrMap)) || master?.bg || null,
      phs,
      decorations,
      showMasterSp: at(root, 'showMasterSp') !== '0',
    };
    layoutCache.set(part, info);
    return info;
  }

  const slides = [];
  const sldIdLst = kid(presRoot, 'sldIdLst');
  const sldIds = kids(sldIdLst, 'sldId');

  for (const sldId of sldIds) {
    const rid = at(sldId, 'r:id') || at(sldId, 'id');
    const rel = rid && presRels.get(rid);
    if (!rel) continue;
    const slideText = await io.readText(rel.target);
    if (!slideText) continue;
    const slideRoot = io.parseXml(slideText).documentElement;
    const slideRels = await readRels(io, rel.target);

    const transEl = kid(slideRoot, 'transition');
    const timingEl = kid(slideRoot, 'timing');
    const transitionXml = transEl ? serializeXml(transEl) : undefined;
    const timingXml = timingEl ? serializeXml(timingEl) : undefined;
    const transition = parseTransition(transEl) || undefined;

    const layoutRel = [...slideRels.values()].find((r) => r.type.endsWith('/slideLayout'));
    const layout = layoutRel ? await loadLayout(layoutRel.target) : null;
    const sTheme = layout?.theme || theme;
    const clrMap = layout?.clrMap || {};

    const showMaster = at(slideRoot, 'showMasterSp') !== '0' && (layout ? layout.showMasterSp : true);
    const decorations = [
      ...(showMaster && layout?.master?.decorations ? layout.master.decorations : []),
      ...(layout?.decorations || []),
    ];

    const bg = (await readBackground(slideRoot, slideRels, io, sTheme, clrMap)) || layout?.bg || { type: 'solid', color: '#ffffff' };
    const spTree = descendants(slideRoot, 'spTree')[0];
    const elements = spTree
      ? await readTree(spTree, {
        rels: slideRels,
        io,
        theme: sTheme,
        clrMap,
        layoutPhs: layout?.phs || new Map(),
        masterPhs: layout?.master?.phs || new Map(),
        masterTxStyles: layout?.master?.txStyles || {},
        warnings,
      })
      : [];
    const notes = await readNotes(io, slideRels);
    slides.push({
      background: bg,
      decorations: decorations.length ? decorations : undefined,
      elements,
      notes,
      origSlidePart: rel.target,
      origLayoutPart: layoutRel?.target || undefined,
      transition,
      transitionXml,
      timingXml,
    });
  }

  return { slideSize, theme, fonts, slides, warnings: [...warnings] };
}

// Pilha de fontes com fallback adequado (mesmo padrão do docx-read.js).
const SERIF = /times|georgia|cambria|garamond|book|serif|palatino|baskerville|minion|constantia|didot|merriweather|lora/i;
const MONO = /courier|consolas|mono|menlo|code|lucida console/i;
export function fontStack(name) {
  if (!name) return null;
  const generic = MONO.test(name) ? '"Courier New", monospace' : SERIF.test(name) && !/sans/i.test(name) ? '"Times New Roman", serif' : 'Arial, Helvetica, sans-serif';
  return `"${name.replace(/"/g, '')}", ${generic}`;
}
