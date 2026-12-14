// Jupyter notebook (.ipynb) -> HTML. Pure functions; sanitising of text/html outputs is the caller's job.

const EMPTY = '<div class="nb"><p class="nb-empty">Empty or invalid notebook.</p></div>';
const MAX_TEXT = 20000;
const TRUNC_SUFFIX = '\n… (output truncated)';
const ANSI_RE = /\x1b\[[0-?]*[ -/]*[@-~]/g;
const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ESC_MAP[c]);
}

// Notebook text fields may be a string or an array of line strings.
function joinText(v) {
  if (v == null) return '';
  if (Array.isArray(v)) return v.map((x) => (x == null ? '' : String(x))).join('');
  return String(v);
}

function clip(s) {
  return s.length > MAX_TEXT ? s.slice(0, MAX_TEXT) + TRUNC_SUFFIX : s;
}

export function renderNotebook(nb, opts = {}) {
  try {
    const o = opts || {};
    const esc = typeof o.escapeHtml === 'function' ? o.escapeHtml : escapeHtml;
    const md = typeof o.renderMarkdown === 'function' ? o.renderMarkdown : null;
    const hl = typeof o.highlight === 'function' ? o.highlight : null;
    const sanitize = typeof o.sanitizeHtml === 'function' ? o.sanitizeHtml : null;

    if (!nb || typeof nb !== 'object') return EMPTY;
    const cells = Array.isArray(nb.cells)
      ? nb.cells
      : Array.isArray(nb.worksheets?.[0]?.cells) ? nb.worksheets[0].cells : null;
    if (!cells || cells.length === 0) return EMPTY;

    const lang = String(
      nb.metadata?.kernelspec?.language || nb.metadata?.language_info?.name || 'python',
    );
    const ctx = { esc, md, hl, sanitize, lang };

    const parts = [];
    for (const cell of cells) {
      try {
        parts.push(renderCell(cell, ctx));
      } catch {
        // Skip a malformed cell rather than failing the whole notebook.
      }
    }
    return `<div class="nb">${parts.join('')}</div>`;
  } catch {
    return EMPTY;
  }
}

function renderMd(src, ctx) {
  return `<div class="nb-cell nb-markdown">${ctx.md ? ctx.md(src) : `<pre>${ctx.esc(src)}</pre>`}</div>`;
}

function renderCell(cell, ctx) {
  if (!cell || typeof cell !== 'object') return '';
  const { esc } = ctx;
  const src = joinText(cell.source ?? cell.input);

  switch (cell.cell_type) {
    case 'markdown':
      return renderMd(src, ctx);
    case 'heading': {
      // nbformat v3 heading cells.
      const level = Math.min(Math.max(Number(cell.level) || 1, 1), 6);
      return renderMd(`${'#'.repeat(level)} ${src}`, ctx);
    }
    case 'raw':
      return `<pre class="nb-raw">${esc(src)}</pre>`;
    case 'code': {
      const count = cell.execution_count ?? cell.prompt_number;
      // execution_count vem do arquivo: escapado, porque o HTML do notebook não passa mais por um sanitizador no fim.
      const prompt = `[${count == null ? ' ' : esc(String(count))}]`;
      const code = ctx.hl ? ctx.hl(src, ctx.lang) : esc(src);
      const outs = (Array.isArray(cell.outputs) ? cell.outputs : [])
        .map((out) => renderOutput(out, esc, ctx.sanitize))
        .join('');
      return `<div class="nb-cell nb-code"><div class="nb-in"><span class="nb-prompt">${prompt}</span><pre><code class="hljs">${code}</code></pre></div><div class="nb-out">${outs}</div></div>`;
    }
    default:
      return '';
  }
}

function renderOutput(out, esc, sanitize) {
  if (!out || typeof out !== 'object') return '';
  let type = out.output_type;
  if (type === 'pyout') type = 'execute_result';
  if (type === 'pyerr') type = 'error';

  if (type === 'stream') {
    const text = clip(joinText(out.text));
    const cls = out.name === 'stderr' ? 'nb-stream nb-stderr' : 'nb-stream';
    return `<pre class="${cls}">${esc(text)}</pre>`;
  }

  if (type === 'error') {
    let tb = Array.isArray(out.traceback)
      ? out.traceback.map((l) => (l == null ? '' : String(l))).join('\n')
      : joinText(out.traceback);
    if (!tb) tb = [out.ename, out.evalue].filter(Boolean).join(': ');
    tb = clip(tb.replace(ANSI_RE, ''));
    return `<pre class="nb-error">${esc(tb)}</pre>`;
  }

  if (type === 'execute_result' || type === 'display_data') {
    // Support nbformat v3 keys (text/html/png/jpeg at top level) when no data map exists.
    const data = out.data && typeof out.data === 'object' ? out.data : legacyData(out);

    if (data['image/png'] != null) {
      return `<img src="data:image/png;base64,${esc(joinText(data['image/png']).replace(/\s+/g, ''))}">`;
    }
    if (data['image/jpeg'] != null) {
      return `<img src="data:image/jpeg;base64,${esc(joinText(data['image/jpeg']).replace(/\s+/g, ''))}">`;
    }
    if (data['image/svg+xml'] != null) {
      const svg = encodeURIComponent(joinText(data['image/svg+xml']));
      return `<img src="data:image/svg+xml;charset=utf-8,${svg}">`;
    }
    if (data['text/html'] != null) {
      const rawHtml = joinText(data['text/html']);
      // Sem sanitizador, mostra o HTML como texto (nunca insere HTML de arquivo sem sanitizar).
      return `<div class="nb-html">${sanitize ? sanitize(rawHtml) : `<pre>${esc(clip(rawHtml))}</pre>`}</div>`;
    }
    if (data['text/plain'] != null) {
      return `<pre>${esc(clip(joinText(data['text/plain'])))}</pre>`;
    }
    return '';
  }

  return '';
}

function legacyData(out) {
  const d = {};
  if (out.png != null) d['image/png'] = out.png;
  if (out.jpeg != null) d['image/jpeg'] = out.jpeg;
  if (out.svg != null) d['image/svg+xml'] = out.svg;
  if (out.html != null) d['text/html'] = out.html;
  if (out.text != null) d['text/plain'] = out.text;
  return d;
}
