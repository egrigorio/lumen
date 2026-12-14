// Geração de PDFs pelo assistente (lumen_create_pdf) a partir de Markdown ou HTML.
// Renderiza Markdown (GFM + LaTeX via KaTeX) ou HTML customizado em documento imprimível
// com CSP estrita e grava atomicamente dentro do vault ativo.
const fsp = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const katex = require('katex');

const MAX_CONTENT_CHARS = 4 * 1024 * 1024;
const PDF_CSP = "default-src 'none'; style-src 'unsafe-inline' file: lumen:; font-src file: lumen: data:; img-src data: file: lumen:;";

const PDF_TOOLS = [
  {
    name: 'lumen_create_pdf',
    description: 'Generates a new PDF file from Markdown (supports GFM tables, lists, code blocks, and LaTeX math $...$ / $$...$$) or HTML, and saves it inside the study/work folder. Creates parent folders automatically. Returns the saved path and size.',
    inputSchema: {
      type: 'object',
      required: ['path'],
      properties: {
        path: {
          type: 'string',
          description: 'Relative path inside the folder (e.g., "Networks/Summary-Module-2.pdf"). ".pdf" is appended if omitted.',
        },
        markdown: {
          type: 'string',
          description: 'Document content in Markdown (supports headings, tables, lists, code blocks, and LaTeX math).',
        },
        html: {
          type: 'string',
          description: 'Custom HTML body or full HTML document (for rich layouts, cover pages, inline SVG).',
        },
        title: {
          type: 'string',
          description: 'Optional document title.',
        },
        pageSize: {
          type: 'string',
          enum: ['A4', 'Letter'],
          description: 'Page size (default: "A4").',
        },
        landscape: {
          type: 'boolean',
          description: 'Use landscape orientation (default: false).',
        },
        overwrite: {
          type: 'boolean',
          description: 'Overwrite if the target PDF already exists (default: false, picks a free name).',
        },
      },
    },
  },
];

let markedParsePromise = null;
async function getMarkedParse() {
  if (!markedParsePromise) {
    markedParsePromise = import('marked').then((m) => (md) => m.marked.parse(md, { gfm: true, breaks: false }));
  }
  return markedParsePromise;
}

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function defaultKatexCssHref() {
  try {
    return pathToFileURL(require.resolve('katex/dist/katex.min.css')).href;
  } catch {
    return '';
  }
}

function renderMathInMarkdown(md) {
  const codeSlots = [];
  let text = String(md || '');

  // Protege blocos de código fenced e inline para não alterar `$` literais.
  text = text.replace(/```[\s\S]*?```|~~~[\s\S]*?~~~/g, (m) => {
    const id = `\u0000CODE_${codeSlots.length}\u0000`;
    codeSlots.push(m);
    return id;
  });
  text = text.replace(/`[^`\n]+`/g, (m) => {
    const id = `\u0000CODE_${codeSlots.length}\u0000`;
    codeSlots.push(m);
    return id;
  });

  const mathSlots = [];
  const pushMath = (expr, displayMode) => {
    const html = katex.renderToString(expr.trim(), { displayMode, throwOnError: false });
    const id = `LUMENMATHSLOT${mathSlots.length}END`;
    mathSlots.push({ id, html, displayMode });
    return displayMode ? `\n\n${id}\n\n` : id;
  };

  text = text.replace(/\$\$([\s\S]+?)\$\$/g, (_m, expr) => pushMath(expr, true));
  text = text.replace(/(^|[^\\$])\$([^\s$](?:[^$\n]*?[^\s$])?)\$(?!\d)/g, (_m, pre, expr) => `${pre}${pushMath(expr, false)}`);

  text = text.replace(/\u0000CODE_(\d+)\u0000/g, (_m, idx) => codeSlots[Number(idx)] ?? '');

  return {
    text,
    hasMath: mathSlots.length > 0,
    restore(renderedHtml) {
      let out = renderedHtml;
      for (const slot of mathSlots) {
        if (slot.displayMode) {
          out = out.replace(`<p>${slot.id}</p>`, `<div class="math-block">${slot.html}</div>`);
        }
        out = out.replaceAll(slot.id, slot.html);
      }
      return out;
    },
  };
}

function baseCss(pageSize, landscape) {
  const size = pageSize === 'Letter' ? 'Letter' : 'A4';
  const orient = landscape ? ' landscape' : '';
  return `
@page { size: ${size}${orient}; margin: 2cm; }
* { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  background: #ffffff;
  color: #1d1d1f;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  font-size: 11pt;
  line-height: 1.55;
  -webkit-print-color-adjust: exact;
  print-color-adjust: exact;
}
.doc-body { max-width: 100%; }
h1, h2, h3, h4, h5, h6 {
  color: #111111;
  line-height: 1.25;
  margin-top: 1.3em;
  margin-bottom: 0.5em;
  break-after: avoid;
}
h1 { font-size: 1.85em; margin-top: 0; padding-bottom: 0.25em; border-bottom: 1px solid #e5e5ea; }
h2 { font-size: 1.4em; padding-bottom: 0.15em; border-bottom: 1px solid #f0f0f5; }
h3 { font-size: 1.15em; }
p { margin: 0 0 0.75em; }
ul, ol { margin: 0 0 0.85em; padding-left: 1.5em; }
li { margin-bottom: 0.25em; }
blockquote {
  margin: 0.9em 0;
  padding: 0.5em 1em;
  border-left: 3px solid #6e6e73;
  background: #f5f5f7;
  color: #3a3a3c;
  break-inside: avoid;
}
code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 0.9em;
  background: #f2f2f7;
  padding: 0.1em 0.35em;
  border-radius: 4px;
}
pre {
  background: #f5f5f7;
  border: 1px solid #e5e5ea;
  border-radius: 6px;
  padding: 0.75em 0.95em;
  overflow-x: auto;
  white-space: pre-wrap;
  word-break: break-word;
  break-inside: avoid;
}
pre code { background: none; padding: 0; font-size: 0.86em; }
table {
  width: 100%;
  border-collapse: collapse;
  margin: 0.9em 0;
  font-size: 0.94em;
  break-inside: avoid;
}
th, td {
  border: 1px solid #d1d1d6;
  padding: 0.45em 0.65em;
  text-align: left;
  vertical-align: top;
}
th { background: #f5f5f7; font-weight: 600; }
hr { border: 0; border-top: 1px solid #d1d1d6; margin: 1.2em 0; }
img, svg { max-width: 100%; height: auto; break-inside: avoid; }
.math-block { margin: 0.85em 0; text-align: center; break-inside: avoid; }
`;
}

async function buildPdfHtml({
  markdown = '',
  html = '',
  title = '',
  pageSize = 'A4',
  landscape = false,
  katexCssHref = defaultKatexCssHref(),
} = {}) {
  const mdText = typeof markdown === 'string' ? markdown.trim() : '';
  const htmlText = typeof html === 'string' ? html.trim() : '';
  if (!mdText && !htmlText) {
    throw new Error('Provide either `markdown` or `html` content to generate a PDF.');
  }
  if (mdText.length > MAX_CONTENT_CHARS || htmlText.length > MAX_CONTENT_CHARS) {
    throw new Error('PDF content exceeds maximum allowed size (4 MB).');
  }

  const cspMeta = `<meta http-equiv="Content-Security-Policy" content="${PDF_CSP}">`;
  const titleTag = `<title>${escapeHtml(title || 'Document')}</title>`;
  const styleTag = `<style>${baseCss(pageSize, landscape)}</style>`;

  if (mdText) {
    const math = renderMathInMarkdown(mdText);
    const parseMd = await getMarkedParse();
    let bodyHtml = math.restore(parseMd(math.text));
    if (title && !/^\s*<h1[\s>]/i.test(bodyHtml)) {
      bodyHtml = `<h1>${escapeHtml(title)}</h1>\n${bodyHtml}`;
    }
    const katexLink = math.hasMath && katexCssHref
      ? `<link rel="stylesheet" href="${escapeHtml(katexCssHref)}">`
      : '';
    return `<!doctype html><html><head><meta charset="utf-8">${cspMeta}${titleTag}${katexLink}${styleTag}</head><body><article class="doc-body">${bodyHtml}</article></body></html>`;
  }

  // HTML customizado: injeta CSP se for documento completo; caso contrário embrulha no template base.
  if (/<html[\s>]/i.test(htmlText)) {
    const pageRule = /@page\b/i.test(htmlText)
      ? ''
      : `<style>@page { size: ${pageSize === 'Letter' ? 'Letter' : 'A4'}${landscape ? ' landscape' : ''}; margin: 2cm; }</style>`;
    if (/<head[\s>]/i.test(htmlText)) {
      return htmlText.replace(/<head([^>]*)>/i, `<head$1><meta charset="utf-8">${cspMeta}${pageRule}`);
    }
    return htmlText.replace(/<html([^>]*)>/i, `<html$1><head><meta charset="utf-8">${cspMeta}${titleTag}${pageRule}</head>`);
  }

  return `<!doctype html><html><head><meta charset="utf-8">${cspMeta}${titleTag}${styleTag}</head><body><article class="doc-body">${htmlText}</article></body></html>`;
}

function normalizePdfPath(rawPath) {
  const clean = String(rawPath || '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
  if (!clean) {
    throw new Error('Please specify the PDF path (e.g., "Networks/Summary.pdf").');
  }
  const base = clean.split('/').pop() || '';
  if (!base || base === '.' || base === '..') {
    throw new Error('Invalid PDF path.');
  }
  const ext = path.extname(base).toLowerCase();
  if (!ext) return `${clean}.pdf`;
  if (ext !== '.pdf') {
    throw new Error('Only PDF files (.pdf) can be created with lumen_create_pdf.');
  }
  return clean;
}

async function createPdf({ vault, htmlToPdf, onVaultChanged = () => {}, args = {} }) {
  if (!vault?.root) {
    throw new Error('No active space or study folder in Lumen. Open a space before generating PDFs.');
  }
  if (typeof htmlToPdf !== 'function') {
    throw new Error('PDF renderer is unavailable.');
  }

  const cleanRel = normalizePdfPath(args.path);
  const initialAbs = vault.resolve(cleanRel);
  const normRel = vault.rel(initialAbs);
  if (vault.isIgnored?.(normRel)) {
    throw new Error('Path is hidden or ignored in Lumen.');
  }

  const finalRel = args.overwrite ? normRel : await vault.freeName(normRel, '');
  const destAbs = vault.resolve(finalRel);

  const fullHtml = await buildPdfHtml({
    markdown: args.markdown,
    html: args.html,
    title: args.title,
    pageSize: args.pageSize,
    landscape: Boolean(args.landscape),
  });

  const pdfData = await htmlToPdf(fullHtml);
  const buf = Buffer.isBuffer(pdfData) ? pdfData : Buffer.from(pdfData || '');
  if (!buf.length) {
    throw new Error('Failed to generate PDF: empty output.');
  }

  await fsp.mkdir(path.dirname(destAbs), { recursive: true });
  const tmpAbs = `${destAbs}.lumen-tmp`;
  await fsp.writeFile(tmpAbs, buf);
  await fsp.rename(tmpAbs, destAbs);
  onVaultChanged([finalRel]);

  return {
    ok: true,
    path: finalRel,
    bytes: buf.length,
  };
}

module.exports = {
  PDF_TOOLS,
  PDF_CSP,
  buildPdfHtml,
  normalizePdfPath,
  createPdf,
};
