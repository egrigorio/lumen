// Helpers puros da Fase 2 do Chat: anexos de imagem, edição/truncamento de histórico,
// logo do provedor/modelo, seletor de esforço dinâmico e visualização rica em sandbox (SVG / HTML+JS).

export const MAX_CHAT_IMAGES = 4;
export const ACCEPTED_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/heic',
  'image/heif',
  'image/heic-sequence',
  'image/heif-sequence',
]);
export const HEIC_IMAGE_MIMES = new Set([
  'image/heic',
  'image/heif',
  'image/heic-sequence',
  'image/heif-sequence',
]);
const ACCEPTED_IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'heic', 'heif']);
const HEIC_IMAGE_EXTS = new Set(['heic', 'heif']);
export const CHAT_IMAGE_ACCEPT = 'image/png,image/jpeg,image/webp,image/gif,image/heic,image/heif,.heic,.heif';

export const VIZ_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:;";

function fileExt(name) {
  const s = String(name || '').trim().toLowerCase();
  const idx = s.lastIndexOf('.');
  return idx >= 0 ? s.slice(idx + 1) : '';
}

export function isAcceptedImageMime(mime) {
  return ACCEPTED_IMAGE_MIMES.has(String(mime || '').toLowerCase());
}

export function isHeicImage(fileOrMime) {
  if (!fileOrMime) return false;
  if (typeof fileOrMime === 'string') {
    const low = fileOrMime.toLowerCase();
    return HEIC_IMAGE_MIMES.has(low) || HEIC_IMAGE_EXTS.has(fileExt(low));
  }
  const mime = String(fileOrMime.type || fileOrMime.mimeType || '').toLowerCase();
  if (HEIC_IMAGE_MIMES.has(mime)) return true;
  return HEIC_IMAGE_EXTS.has(fileExt(fileOrMime.name));
}

export function isAcceptedImageFile(file) {
  if (!file) return false;
  const mime = String(file.type || '').toLowerCase();
  if (ACCEPTED_IMAGE_MIMES.has(mime)) return true;
  if (isHeicImage(file)) return true;
  if (!mime || mime === 'application/octet-stream') {
    return ACCEPTED_IMAGE_EXTS.has(fileExt(file.name));
  }
  return false;
}

export function parseDataUrl(dataUrl) {
  const m = /^data:([^;,]+);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || '').trim());
  if (!m) return null;
  return { mimeType: m[1].toLowerCase(), data: m[2] };
}

export function toAgentImagePayload(img) {
  if (!img) return null;
  if (typeof img.data === 'string' && img.data) {
    return { data: img.data, mimeType: img.mimeType || 'image/png' };
  }
  if (typeof img.dataUrl === 'string' && img.dataUrl) {
    const parsed = parseDataUrl(img.dataUrl);
    if (parsed) return parsed;
  }
  return null;
}

// Remove a mensagem no índice `index` e todas as posteriores, devolvendo uma cópia limpa do histórico.
export function truncateHistoryAt(messages, index) {
  const list = Array.isArray(messages) ? messages : [];
  const idx = Number(index);
  if (!Number.isInteger(idx) || idx < 0) return list.slice();
  return list.slice(0, idx);
}

// Identifica a marca do modelo para o ícone leve (14x14) ao lado do seletor.
export function detectModelBrand(modelValue = '', modelLabel = '', provider = '') {
  const hay = `${modelValue} ${modelLabel}`.toLowerCase();
  if (/claude|sonnet|haiku|opus|anthropic/.test(hay) || provider === 'claude') return 'claude';
  if (/gemini|gemma|google/.test(hay)) return 'gemini';
  if (/\b(gpt|o1|o3|o4|openai|chatgpt)\b|gpt-/.test(hay)) return 'openai';
  return 'opencode';
}

export function modelBrandSvg(brand) {
  const wrap = (inner) => `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;
  switch (brand) {
    case 'claude':
      // Estrela radiante estilizada (Anthropic / Claude)
      return wrap('<path d="M12 3v18"/><path d="M3 12h18"/><path d="m5.6 5.6 12.8 12.8"/><path d="m18.4 5.6-12.8 12.8"/>');
    case 'gemini':
      // Losango 4 pontas (Gemini)
      return wrap('<path d="M12 2.5 14.8 9.2 21.5 12l-6.7 2.8L12 21.5l-2.8-6.7L2.5 12l6.7-2.8Z" fill="currentColor" fill-opacity="0.14"/>');
    case 'openai':
      // Hexágono com nó central (OpenAI)
      return wrap('<polygon points="12 2.5 20 7.2 20 16.8 12 21.5 4 16.8 4 7.2"/><circle cx="12" cy="12" r="3"/>');
    default:
      // Terminal / faísca discreta (OpenCode / padrão)
      return wrap('<polyline points="5 8 9 12 5 16"/><line x1="12" y1="16" x2="19" y2="16"/>');
  }
}

const EFFORT_LABELS = {
  low: 'Low',
  minimal: 'Low',
  medium: 'Medium',
  med: 'Medium',
  normal: 'Medium',
  default: 'Medium',
  high: 'High',
  max: 'High',
  xhigh: 'High',
};

// Detecta se `configOptions` do provedor expõe controle de esforço/raciocínio.
export function findEffortConfig(configOptions = []) {
  if (!Array.isArray(configOptions)) return null;
  const opt = configOptions.find((o) => o && typeof o.id === 'string'
    && /(^|[_-])(effort|reasoning|thinking)/i.test(o.id)
    && Array.isArray(o.options) && o.options.length > 0);
  if (!opt) return null;
  const options = opt.options.map((item) => {
    const val = String(item.value ?? '');
    const key = val.toLowerCase();
    const shortLabel = EFFORT_LABELS[key] || String(item.name || val).replace(/\s*\(.*\)$/, '').slice(0, 14);
    return { value: val, label: shortLabel };
  });
  return {
    id: opt.id,
    currentValue: opt.currentValue ?? options[0].value,
    options,
  };
}

// Classifica blocos de código candidatos à renderização rica em sandbox.
export function classifyVizBlock(lang = '', code = '') {
  const l = String(lang || '').trim().toLowerCase();
  const src = String(code || '').trim();
  if (!src) return null;
  if (l === 'svg') {
    return /<svg[\s>]/i.test(src) ? 'svg' : null;
  }
  if (l === 'html-interactive') {
    return /<[a-z]/i.test(src) ? 'html' : null;
  }
  if (l === 'html') {
    // Exige estrutura visualizável (evita transformar um snippet solto de 1 linha em iframe).
    if (/<!doctype|<html|<body|<style|<script|<svg|<canvas/i.test(src)) return 'html';
    const tags = src.match(/<[a-z][a-z0-9-]*[\s>]/gi) || [];
    if (tags.length >= 3 && /<\/[a-z][a-z0-9-]*>/i.test(src)) return 'html';
    return null;
  }
  return null;
}

const VIZ_BASE_CSS = `
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 10px;
    width: 100%;
    min-height: 100%;
    background: transparent;
    color: CanvasText;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    font-size: 13px;
    line-height: 1.45;
  }
  body.viz-svg {
    display: flex;
    align-items: center;
    justify-content: center;
    min-height: 100vh;
  }
  body.viz-svg > svg {
    max-width: 100%;
    max-height: calc(100vh - 20px);
    height: auto;
  }
`;

// Monta o `srcdoc` do iframe com CSP restrita e CSS base respeitando `prefers-color-scheme`.
export function buildVizSrcdoc(kind, code) {
  const raw = String(code || '').trim();
  const cspMeta = `<meta http-equiv="Content-Security-Policy" content="${VIZ_CSP}">`;
  const baseStyle = `<style>${VIZ_BASE_CSS}</style>`;

  if (kind === 'svg') {
    return `<!doctype html><html><head><meta charset="utf-8">${cspMeta}${baseStyle}</head><body class="viz-svg">${raw}</body></html>`;
  }

  // Se o HTML já for um documento completo, injeta a CSP no <head> (garantindo que sempre esteja presente).
  if (/<html[\s>]/i.test(raw)) {
    if (/<head[\s>]/i.test(raw)) {
      return raw.replace(/<head([^>]*)>/i, `<head$1><meta charset="utf-8">${cspMeta}${baseStyle}`);
    }
    return raw.replace(/<html([^>]*)>/i, `<html$1><head><meta charset="utf-8">${cspMeta}${baseStyle}</head>`);
  }

  return `<!doctype html><html><head><meta charset="utf-8">${cspMeta}${baseStyle}</head><body>${raw}</body></html>`;
}
