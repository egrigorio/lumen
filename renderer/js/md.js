// Markdown → HTML seguro: GFM, realce de código, LaTeX ($…$), [[wikilinks]] e ==destaques==.
import { Marked } from '/node_modules/marked/lib/marked.esm.js';
import DOMPurify from '/node_modules/dompurify/dist/purify.es.mjs';
import hljs from '/node_modules/@highlightjs/cdn-assets/es/highlight.min.js';
import katex from '/node_modules/katex/dist/katex.mjs';
import { esc, vaultUrl, dirName } from './dom.js';

export function highlight(code, lang) {
  try {
    if (lang && hljs.getLanguage(lang)) return hljs.highlight(code, { language: lang, ignoreIllegals: true }).value;
    if (code.length < 20000) return hljs.highlightAuto(code).value;
  } catch {}
  return esc(code);
}

function renderMath(tex, displayMode) {
  try { return katex.renderToString(tex, { displayMode, throwOnError: false, output: 'html' }); } catch { return esc(tex); }
}

function isLikelyCurrencyMath(tex) {
  const hasLead = /^\s/.test(tex);
  const hasTrail = /\s$/.test(tex);
  if (!hasLead && !hasTrail) return false;
  // Evita falso positivo em valores como "R$ 5 e R$ 10" (" 5 e R") ou "$5 and $foo".
  const hasMathOps = /[\\^_=+\-*/(){}[\]<>|]/.test(tex);
  if (hasLead !== hasTrail && !hasMathOps) return true;
  if (/^\s*\d/.test(tex) && !hasMathOps) return true;
  return false;
}

const extensions = [
  {
    name: 'wikilink',
    level: 'inline',
    start: (src) => src.indexOf('[['),
    tokenizer(src) {
      const m = /^\[\[([^\]|#\n]+)(?:#([^\]|\n]+))?(?:\|([^\]\n]+))?\]\]/.exec(src);
      if (m) return { type: 'wikilink', raw: m[0], target: m[1].trim(), label: (m[3] || m[1]).trim() };
      return undefined;
    },
    renderer: (t) => `<a class="wikilink" data-wikilink="${esc(t.target)}">${esc(t.label)}</a>`,
  },
  {
    name: 'mark',
    level: 'inline',
    start: (src) => src.indexOf('=='),
    tokenizer(src) {
      const m = /^==([^=\n]+)==/.exec(src);
      if (m) return { type: 'mark', raw: m[0], text: m[1] };
      return undefined;
    },
    renderer: (t) => `<mark>${esc(t.text)}</mark>`,
  },
  {
    name: 'mathBlock',
    level: 'block',
    start: (src) => src.indexOf('$$'),
    tokenizer(src) {
      const m = /^[ \t]*\$\$([\s\S]+?)\$\$[ \t]*(?:\n|$)/.exec(src);
      if (m) return { type: 'mathBlock', raw: m[0], tex: m[1].trim() };
      return undefined;
    },
    renderer: (t) => `<div class="math-block">${renderMath(t.tex, true)}</div>`,
  },
  {
    name: 'mathBracketBlock',
    level: 'block',
    start: (src) => src.indexOf('\\['),
    tokenizer(src) {
      const m = /^[ \t]*\\\[([\s\S]+?)\\\][ \t]*(?:\n|$)/.exec(src);
      if (m) return { type: 'mathBracketBlock', raw: m[0], tex: m[1].trim() };
      return undefined;
    },
    renderer: (t) => `<div class="math-block">${renderMath(t.tex, true)}</div>`,
  },
  {
    name: 'mathDisplayInline',
    level: 'inline',
    start: (src) => src.indexOf('$$'),
    tokenizer(src) {
      const m = /^\$\$([\s\S]+?)\$\$/.exec(src);
      if (m && m[1].trim()) return { type: 'mathDisplayInline', raw: m[0], tex: m[1].trim() };
      return undefined;
    },
    renderer: (t) => renderMath(t.tex, true),
  },
  {
    name: 'mathParenInline',
    level: 'inline',
    start: (src) => src.indexOf('\\('),
    tokenizer(src) {
      const m = /^\\\(([^\n]+?)\\\)/.exec(src);
      if (m && m[1].trim()) return { type: 'mathParenInline', raw: m[0], tex: m[1].trim() };
      return undefined;
    },
    renderer: (t) => renderMath(t.tex, false),
  },
  {
    name: 'mathInline',
    level: 'inline',
    start: (src) => src.indexOf('$'),
    tokenizer(src) {
      const m = /^\$(?!\$)((?:\\\$|[^$\n])+?)\$(?!\d)/.exec(src);
      if (m && !isLikelyCurrencyMath(m[1])) return { type: 'mathInline', raw: m[0], tex: m[1].trim() };
      return undefined;
    },
    renderer: (t) => renderMath(t.tex, false),
  },
];

const marked = new Marked({
  gfm: true,
  breaks: false,
  extensions,
  renderer: {
    code({ text, lang }) {
      const language = (lang || '').trim().split(/\s+/)[0].toLowerCase();
      const safeLang = language.replace(/[^a-z0-9_+-]/g, '');
      const langCls = safeLang ? ` language-${safeLang}` : '';
      const langAttr = safeLang ? ` data-lang="${safeLang}"` : '';
      return `<pre><code class="hljs${langCls}"${langAttr}>${highlight(text, language)}</code></pre>`;
    },
  },
});

const PURIFY = {
  ADD_ATTR: ['target', 'data-wikilink', 'data-src-start', 'data-src-end', 'data-lang'],
  FORBID_TAGS: ['style', 'form', 'input', 'button', 'iframe', 'object', 'embed'],
  FORBID_ATTR: ['style'],
};

export function sanitize(html, { allowStyle = false } = {}) {
  return DOMPurify.sanitize(html, allowStyle ? { ...PURIFY, FORBID_ATTR: [] } : PURIFY);
}

function resolveRelative(baseDir, href) {
  const parts = (baseDir ? baseDir.split('/') : []);
  for (const seg of href.split('/')) {
    if (seg === '..') parts.pop();
    else if (seg && seg !== '.') parts.push(seg);
  }
  return parts.join('/');
}

function stripFrontmatter(src) {
  return src.replace(/^---\n[\s\S]*?\n---\n?/, '');
}

function renderWithLineMap(text, fmOffset) {
  const tokens = marked.lexer(text);
  let line = fmOffset + 1;
  const parts = [];
  for (const token of tokens) {
    const start = line;
    const trimmed = token.raw.replace(/\n+$/, '');
    const span = trimmed ? trimmed.split('\n').length : 1;
    const end = start + span - 1;
    line += token.raw.split('\n').length - 1;
    if (token.type === 'space' || token.type === 'def') continue;
    const chunk = [token];
    chunk.links = tokens.links;
    const frag = document.createElement('template');
    frag.innerHTML = marked.parser(chunk);
    for (const el of frag.content.children) {
      el.setAttribute('data-src-start', String(start));
      el.setAttribute('data-src-end', String(end));
      if (token.type === 'list' && token.items?.length && (el.tagName === 'UL' || el.tagName === 'OL')) {
        let il = start;
        const lis = [...el.children].filter((c) => c.tagName === 'LI');
        token.items.forEach((it, idx) => {
          const itTrim = it.raw.replace(/\n+$/, '');
          const itEnd = il + (itTrim ? itTrim.split('\n').length : 1) - 1;
          if (lis[idx]) {
            lis[idx].setAttribute('data-src-start', String(il));
            lis[idx].setAttribute('data-src-end', String(itEnd));
          }
          il += it.raw.split('\n').length - 1;
        });
      }
    }
    parts.push(frag.innerHTML);
  }
  return parts.join('');
}

// Devolve HTML já sanitizado. `path` (da nota) resolve imagens e links relativos.
export function renderMarkdown(src, { path = null, inline = false, lineMap = false } = {}) {
  const norm = String(src || '').replace(/\r\n?/g, '\n');
  const fm = !inline ? /^---\n[\s\S]*?\n---\n?/.exec(norm) : null;
  const fmOffset = fm ? fm[0].split('\n').length - 1 : 0;
  const text = fm ? norm.slice(fm[0].length) : stripFrontmatter(norm);
  // Checkboxes de listas de tarefas são <input>; trocamos por marcadores inertes antes de sanitizar.
  let html = inline ? marked.parseInline(text) : lineMap ? renderWithLineMap(text, fmOffset) : marked.parse(text);
  html = html.replace(/<input[^>]*type="checkbox"[^>]*>/g, (m) => `<span class="task-box ${/checked/.test(m) ? 'done' : ''}"></span>`);
  // KaTeX usa atributos style para posicionar; o resto do documento não precisa deles.
  const tpl = document.createElement('template');
  tpl.innerHTML = DOMPurify.sanitize(html, { ...PURIFY, FORBID_ATTR: [] });
  for (const el of tpl.content.querySelectorAll('[style]')) {
    if (!el.closest('.katex')) el.removeAttribute('style');
  }
  const baseDir = path ? dirName(path) : '';
  for (const img of tpl.content.querySelectorAll('img')) {
    const src0 = img.getAttribute('src') || '';
    if (/^(https?:|data:)/.test(src0)) continue;
    if (path == null) { img.remove(); continue; }
    let decoded = src0;
    try { decoded = decodeURIComponent(src0); } catch {}
    img.setAttribute('src', vaultUrl(resolveRelative(baseDir, decoded)));
    img.setAttribute('loading', 'lazy');
  }
  for (const a of tpl.content.querySelectorAll('a[href]')) {
    const href = a.getAttribute('href');
    if (/^(https?:|mailto:)/.test(href)) { a.classList.add('external'); continue; }
    if (href.startsWith('#')) continue;
    let decoded = href.split('#')[0];
    try { decoded = decodeURIComponent(decoded); } catch {}
    a.removeAttribute('href');
    if (path != null && decoded) a.dataset.path = resolveRelative(baseDir, decoded);
  }
  let i = 0;
  for (const heading of tpl.content.querySelectorAll('h1,h2,h3,h4')) heading.id = `h-${i++}`;
  return tpl.innerHTML;
}

export function outlineOf(src) {
  const out = [];
  let inFence = false;
  for (const line of stripFrontmatter(src || '').split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) { inFence = !inFence; continue; }
    if (inFence) continue;
    const m = /^(#{1,4})\s+(.+?)\s*#*$/.exec(line);
    if (m) out.push({ level: m[1].length, text: m[2].replace(/[*_`]/g, ''), id: `h-${out.length}` });
  }
  return out;
}
