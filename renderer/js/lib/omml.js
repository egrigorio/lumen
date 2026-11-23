// Conversor puro de OMML (Office Math Markup Language: m:oMath / m:oMathPara) para LaTeX,
// além de serializador XML compatível com DOMParser (navegador) e @xmldom/xmldom (Node).

const kids = (el, name) => {
  const out = [];
  for (let n = el?.firstChild; n; n = n.nextSibling) {
    if (n.nodeType === 1 && (!name || n.localName === name)) out.push(n);
  }
  return out;
};

const kid = (el, name) => {
  for (let n = el?.firstChild; n; n = n.nextSibling) {
    if (n.nodeType === 1 && n.localName === name) return n;
  }
  return null;
};

const at = (el, name) => (el && el.hasAttribute(name) ? el.getAttribute(name) : null);

function valAttr(el) {
  if (!el) return null;
  const direct = at(el, 'm:val') ?? at(el, 'val');
  if (direct != null) return direct;
  if (el.attributes) {
    for (let i = 0; i < el.attributes.length; i++) {
      const a = el.attributes[i];
      if (a.localName === 'val' || a.name === 'val' || a.name.endsWith(':val')) return a.value;
    }
  }
  return null;
}

const isTrue = (el) => {
  if (!el) return false;
  const v = valAttr(el);
  return v == null || !['0', 'false', 'off', 'none'].includes(v);
};

const escXml = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const escText = (s) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

// Serializador XML puro: funciona no DOMParser e no @xmldom/xmldom.
export function serializeXml(node) {
  if (!node) return '';
  if (node.nodeType === 3 || node.nodeType === 4) return escText(node.data ?? node.nodeValue ?? '');
  if (node.nodeType !== 1) return '';
  const tag = node.tagName || node.nodeName;
  let attrs = '';
  if (node.attributes) {
    for (let i = 0; i < node.attributes.length; i++) {
      const a = node.attributes[i];
      attrs += ` ${a.name}="${escXml(a.value)}"`;
    }
  }
  let inner = '';
  for (let n = node.firstChild; n; n = n.nextSibling) inner += serializeXml(n);
  return inner ? `<${tag}${attrs}>${inner}</${tag}>` : `<${tag}${attrs}/>`;
}

const MATH_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
const WORD_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

// Garante o namespace xmlns:m no elemento raiz (<m:oMath> ou <m:oMathPara>) para reinserção válida.
export function ensureMathNs(xml) {
  const s = String(xml || '').trim();
  if (!s) return s;
  const openMatch = /^<([^\s>/]+)([^>]*?)(\/?)>/s.exec(s);
  if (!openMatch) return s;
  const [full, tag, rawAttrs, slash] = openMatch;
  let extra = '';
  if (!/\bxmlns:m\s*=/.test(rawAttrs)) extra += ` xmlns:m="${MATH_NS}"`;
  if (/\bw:/.test(s) && !/\bxmlns:w\s*=/.test(rawAttrs)) extra += ` xmlns:w="${WORD_NS}"`;
  if (!extra) return s;
  return `<${tag}${rawAttrs}${extra}${slash}>${s.slice(full.length)}`;
}

const SYMBOLS = {
  '×': '\\times ',
  '÷': '\\div ',
  '±': '\\pm ',
  '∓': '\\mp ',
  '≤': '\\le ',
  '≥': '\\ge ',
  '≠': '\\ne ',
  '∞': '\\infty ',
  '→': '\\to ',
  '←': '\\leftarrow ',
  '↔': '\\leftrightarrow ',
  '⇒': '\\Rightarrow ',
  '⇐': '\\Leftarrow ',
  '⇔': '\\Leftrightarrow ',
  '∂': '\\partial ',
  '∇': '\\nabla ',
  '∈': '\\in ',
  '∉': '\\notin ',
  '⊂': '\\subset ',
  '⊃': '\\supset ',
  '⊆': '\\subseteq ',
  '⊇': '\\supseteq ',
  '∪': '\\cup ',
  '∩': '\\cap ',
  '∀': '\\forall ',
  '∃': '\\exists ',
  '≈': '\\approx ',
  '≡': '\\equiv ',
  '·': '\\cdot ',
  '∙': '\\cdot ',
  '⋅': '\\cdot ',
  '…': '\\dots ',
  '⋯': '\\cdots ',
  '⋮': '\\vdots ',
  '⋱': '\\ddots ',
  '°': '^\\circ ',
  '¬': '\\neg ',
  '∧': '\\land ',
  '∨': '\\lor ',
  '∅': '\\emptyset ',
  '⊥': '\\perp ',
  '∥': '\\parallel ',
  '∠': '\\angle ',
  '∝': '\\propto ',
  '∼': '\\sim ',
  '≃': '\\simeq ',
  '≅': '\\cong ',
  '′': "'",
  '″': "''",
};

const NARY_OPS = {
  '∫': '\\int',
  '∬': '\\iint',
  '∭': '\\iiint',
  '∮': '\\oint',
  '∯': '\\oiint',
  '∑': '\\sum',
  '∏': '\\prod',
  '∐': '\\coprod',
  '⋃': '\\bigcup',
  '⋂': '\\bigcap',
  '⋁': '\\bigvee',
  '⋀': '\\bigwedge',
  '⨁': '\\bigoplus',
  '⨂': '\\bigotimes',
};

const ACCENTS = {
  '\u0302': '\\hat',
  '^': '\\hat',
  '\u0303': '\\tilde',
  '~': '\\tilde',
  '\u0304': '\\bar',
  '¯': '\\bar',
  '\u00af': '\\bar',
  '\u0307': '\\dot',
  '.': '\\dot',
  '\u0308': '\\ddot',
  '¨': '\\ddot',
  '\u20d7': '\\vec',
  '→': '\\vec',
  '\u20d6': '\\overleftarrow',
  '←': '\\overleftarrow',
  '\u20e1': '\\overleftrightarrow',
  '\u0301': '\\acute',
  '\u0300': '\\grave',
  '\u0306': '\\breve',
  '\u030c': '\\check',
};

const KNOWN_FUNCS = new Set([
  'sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'arcsin', 'arccos', 'arctan',
  'sinh', 'cosh', 'tanh', 'log', 'ln', 'lg', 'exp', 'lim', 'limsup', 'liminf',
  'max', 'min', 'sup', 'inf', 'det', 'dim', 'ker', 'deg', 'gcd', 'arg', 'Pr',
]);

function mapMathText(raw) {
  let out = '';
  for (const ch of raw) {
    if (SYMBOLS[ch]) out += SYMBOLS[ch];
    else if (ch === '{') out += '\\{';
    else if (ch === '}') out += '\\}';
    else if (ch === '%') out += '\\%';
    else if (ch === '#') out += '\\#';
    else if (ch === '&') out += '\\&';
    else out += ch;
  }
  return out;
}

function delimChar(ch) {
  if (!ch) return '.';
  if (ch === '{') return '\\{';
  if (ch === '}') return '\\}';
  if (ch === '|') return '|';
  if (ch === '‖') return '\\|';
  if (ch === '⟨' || ch === '〈') return '\\langle';
  if (ch === '⟩' || ch === '〉') return '\\rangle';
  if (ch === '⌈') return '\\lceil';
  if (ch === '⌉') return '\\rceil';
  if (ch === '⌊') return '\\lfloor';
  if (ch === '⌋') return '\\rfloor';
  return ch;
}

function convertChildren(el) {
  let out = '';
  for (let n = el?.firstChild; n; n = n.nextSibling) {
    if (n.nodeType !== 1) continue;
    const part = ommlToLatex(n);
    if (!part) continue;
    if (out && /[a-zA-Z]$/.test(out) && /^[a-zA-Z]/.test(part) && out.endsWith('\\')) {
      out += part;
    } else if (out && /\\[a-zA-Z]+$/.test(out) && /^[a-zA-Z0-9]/.test(part)) {
      out += ` ${part}`;
    } else {
      out += part;
    }
  }
  return out;
}

function convertRun(r) {
  const rPr = kid(r, 'rPr');
  const nor = isTrue(kid(rPr, 'nor'));
  const sty = valAttr(kid(rPr, 'sty'));
  const scr = valAttr(kid(rPr, 'scr'));

  let raw = '';
  for (const c of kids(r)) {
    if (c.localName === 't') raw += c.textContent || '';
    else if (c.localName === 'brk') raw += ' \\\\ ';
  }
  if (!raw) return '';

  if (nor) {
    const escaped = raw.replace(/([\\{}$%#&_])/g, '\\$1');
    return `\\text{${escaped}}`;
  }

  let mapped = mapMathText(raw);
  if (scr === 'double-struck') mapped = `\\mathbb{${mapped}}`;
  else if (scr === 'script') mapped = `\\mathcal{${mapped}}`;
  else if (scr === 'fraktur') mapped = `\\mathfrak{${mapped}}`;
  else if (scr === 'sans-serif') mapped = `\\mathsf{${mapped}}`;
  else if (scr === 'monospace') mapped = `\\mathtt{${mapped}}`;

  if (sty === 'p') mapped = `\\mathrm{${mapped}}`;
  else if (sty === 'b') mapped = `\\mathbf{${mapped}}`;
  else if (sty === 'bi') mapped = `\\boldsymbol{${mapped}}`;

  return mapped;
}

export function ommlToLatex(node) {
  if (!node || node.nodeType !== 1) return '';
  const tag = node.localName;

  switch (tag) {
    case 'oMathPara': {
      const parts = kids(node, 'oMath').map((m) => ommlToLatex(m).trim()).filter(Boolean);
      if (parts.length) return parts.join(' \\\\ ');
      return convertChildren(node).trim();
    }
    case 'oMath':
    case 'e':
    case 'num':
    case 'den':
    case 'sub':
    case 'sup':
    case 'deg':
    case 'lim':
    case 'fName':
    case 'box':
      return convertChildren(node);
    case 'r':
      return convertRun(node);
    case 'f': {
      const fPr = kid(node, 'fPr');
      const type = valAttr(kid(fPr, 'type')) || 'bar';
      const num = ommlToLatex(kid(node, 'num')).trim();
      const den = ommlToLatex(kid(node, 'den')).trim();
      if (type === 'lin') return `${num} / ${den}`;
      if (type === 'noBar') return `{${num} \\atop ${den}}`;
      return `\\frac{${num}}{${den}}`;
    }
    case 'rad': {
      const radPr = kid(node, 'radPr');
      const hide = isTrue(kid(radPr, 'degHide'));
      const deg = hide ? '' : ommlToLatex(kid(node, 'deg')).trim();
      const e = ommlToLatex(kid(node, 'e')).trim();
      return deg ? `\\sqrt[${deg}]{${e}}` : `\\sqrt{${e}}`;
    }
    case 'sSub': {
      const e = ommlToLatex(kid(node, 'e')).trim();
      const sub = ommlToLatex(kid(node, 'sub')).trim();
      return `{${e}}_{${sub}}`;
    }
    case 'sSup': {
      const e = ommlToLatex(kid(node, 'e')).trim();
      const sup = ommlToLatex(kid(node, 'sup')).trim();
      return `{${e}}^{${sup}}`;
    }
    case 'sSubSup': {
      const e = ommlToLatex(kid(node, 'e')).trim();
      const sub = ommlToLatex(kid(node, 'sub')).trim();
      const sup = ommlToLatex(kid(node, 'sup')).trim();
      return `{${e}}_{${sub}}^{${sup}}`;
    }
    case 'sPre': {
      const e = ommlToLatex(kid(node, 'e')).trim();
      const sub = ommlToLatex(kid(node, 'sub')).trim();
      const sup = ommlToLatex(kid(node, 'sup')).trim();
      return `{}_{${sub}}^{${sup}}{${e}}`;
    }
    case 'nary': {
      const pr = kid(node, 'naryPr');
      const chr = valAttr(kid(pr, 'chr')) || '∫';
      const op = NARY_OPS[chr] || chr;
      const subHide = isTrue(kid(pr, 'subHide'));
      const supHide = isTrue(kid(pr, 'supHide'));
      const sub = subHide ? '' : ommlToLatex(kid(node, 'sub')).trim();
      const sup = supHide ? '' : ommlToLatex(kid(node, 'sup')).trim();
      const e = ommlToLatex(kid(node, 'e')).trim();
      let res = op;
      if (sub) res += `_{${sub}}`;
      if (sup) res += `^{${sup}}`;
      if (e) res += ` ${e}`;
      return res;
    }
    case 'd': {
      const pr = kid(node, 'dPr');
      const begEl = kid(pr, 'begChr');
      const endEl = kid(pr, 'endChr');
      const sepEl = kid(pr, 'sepChr');
      const beg = begEl ? (valAttr(begEl) ?? '') : '(';
      const end = endEl ? (valAttr(endEl) ?? '') : ')';
      const sep = sepEl ? (valAttr(sepEl) ?? '') : '|';
      const parts = kids(node, 'e').map((el) => ommlToLatex(el).trim());
      const sepStr = sep === '|' ? ' \\middle| ' : sep ? `${sep} ` : ' ';
      const inner = parts.join(sepStr);
      if (!beg && !end) return inner;
      return `\\left${delimChar(beg)} ${inner} \\right${delimChar(end)}`;
    }
    case 'm': {
      const rows = kids(node, 'mr').map((mr) =>
        kids(mr, 'e').map((e) => ommlToLatex(e).trim()).join(' & '),
      );
      return `\\begin{matrix}${rows.join(' \\\\ ')}\\end{matrix}`;
    }
    case 'acc': {
      const pr = kid(node, 'accPr');
      const chr = valAttr(kid(pr, 'chr')) || '\u0302';
      const cmd = ACCENTS[chr] || '\\hat';
      const e = ommlToLatex(kid(node, 'e')).trim();
      return `${cmd}{${e}}`;
    }
    case 'bar': {
      const pr = kid(node, 'barPr');
      const pos = valAttr(kid(pr, 'pos')) || 'top';
      const e = ommlToLatex(kid(node, 'e')).trim();
      return pos === 'bot' ? `\\underline{${e}}` : `\\overline{${e}}`;
    }
    case 'func': {
      let fn = ommlToLatex(kid(node, 'fName')).trim();
      const rm = /^\\mathrm\{(.+)\}$/.exec(fn);
      if (rm) fn = rm[1].trim();
      const e = ommlToLatex(kid(node, 'e')).trim();
      const head = KNOWN_FUNCS.has(fn) ? `\\${fn}` : `\\operatorname{${fn}}`;
      return e ? `${head} ${e}` : head;
    }
    case 'limLow': {
      const e = ommlToLatex(kid(node, 'e')).trim();
      const lim = ommlToLatex(kid(node, 'lim')).trim();
      return `\\underset{${lim}}{${e}}`;
    }
    case 'limUpp': {
      const e = ommlToLatex(kid(node, 'e')).trim();
      const lim = ommlToLatex(kid(node, 'lim')).trim();
      return `\\overset{${lim}}{${e}}`;
    }
    case 'eqArr': {
      const rows = kids(node, 'e').map((e) => ommlToLatex(e).trim()).filter(Boolean);
      return `\\begin{aligned}${rows.join(' \\\\ ')}\\end{aligned}`;
    }
    case 'groupChr': {
      const pr = kid(node, 'groupChrPr');
      const pos = valAttr(kid(pr, 'pos')) || 'bot';
      const e = ommlToLatex(kid(node, 'e')).trim();
      return pos === 'top' ? `\\overbrace{${e}}` : `\\underbrace{${e}}`;
    }
    case 'borderBox': {
      const e = ommlToLatex(kid(node, 'e')).trim();
      return `\\boxed{${e}}`;
    }
    case 'phant': {
      const e = ommlToLatex(kid(node, 'e')).trim();
      return `\\phantom{${e}}`;
    }
    default:
      if (tag.endsWith('Pr')) return '';
      return convertChildren(node);
  }
}
