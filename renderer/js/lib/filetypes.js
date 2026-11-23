// File-type helpers: classify a file name into a kind, icon name and highlight language.

const MARKDOWN = ['md', 'markdown', 'mdx'];
const PDF = ['pdf'];
const IMAGE = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'heic', 'avif'];
const VIDEO = ['mp4', 'mov', 'webm', 'm4v', 'mkv'];
const AUDIO = ['mp3', 'wav', 'm4a', 'ogg', 'flac'];
const NOTEBOOK = ['ipynb'];
const TYPST = ['typ'];
const OFFICE = ['doc', 'docx', 'ppt', 'pptx', 'xls', 'xlsx', 'odt', 'odp', 'key', 'pages', 'numbers'];
const OFFICE_SLIDES = ['ppt', 'pptx', 'odp', 'key'];
const ARCHIVE = ['zip', '7z', 'rar', 'tar', 'gz', 'tgz'];
const TEXT = ['txt', 'log', 'csv', 'tsv', 'rst'];

// highlight.js language id per code extension.
const CODE_LANG = {
  c: 'c', h: 'c', l: 'c', y: 'c', lex: 'c', yacc: 'c',
  cpp: 'cpp', hpp: 'cpp', cc: 'cpp',
  py: 'python',
  js: 'javascript', mjs: 'javascript', jsx: 'javascript',
  ts: 'typescript', tsx: 'typescript',
  java: 'java', kt: 'kotlin', rs: 'rust', go: 'go', rb: 'ruby', php: 'php',
  sh: 'bash', zsh: 'bash', bash: 'bash',
  sql: 'sql', html: 'xml', xml: 'xml', css: 'css', scss: 'scss', json: 'json',
  yml: 'yaml', yaml: 'yaml', toml: 'ini', ini: 'ini', cfg: 'ini',
  cmake: 'cmake', tex: 'latex', r: 'r', m: 'matlab', swift: 'swift', lua: 'lua',
  pl: 'perl', asm: 'x86asm', s: 'x86asm', vhd: 'vhdl', v: 'verilog',
};

// Extension-less files recognised by name (case-insensitive).
const NAMED_TEXT = { README: '', LICENSE: '', MAKEFILE: 'makefile', DOCKERFILE: 'dockerfile' };

export function extOf(name) {
  const base = String(name ?? '').split('/').pop();
  const i = base.lastIndexOf('.');
  if (i <= 0) return '';
  return base.slice(i + 1).toLowerCase();
}

export function kindOf(name) {
  const base = String(name ?? '').split('/').pop();
  const ext = extOf(base);

  if (!ext) {
    const upper = base.toUpperCase();
    if (Object.prototype.hasOwnProperty.call(NAMED_TEXT, upper)) {
      return { kind: 'text', icon: 'file-text', lang: NAMED_TEXT[upper] };
    }
    return { kind: 'other', icon: 'file', lang: '' };
  }

  if (MARKDOWN.includes(ext)) return { kind: 'markdown', icon: 'file-text', lang: '' };
  if (PDF.includes(ext)) return { kind: 'pdf', icon: 'file-pdf', lang: '' };
  if (IMAGE.includes(ext)) return { kind: 'image', icon: 'file-image', lang: '' };
  if (VIDEO.includes(ext)) return { kind: 'video', icon: 'file-video', lang: '' };
  if (AUDIO.includes(ext)) return { kind: 'audio', icon: 'file-audio', lang: '' };
  if (TYPST.includes(ext)) return { kind: 'typst', icon: 'file-text', lang: '' };
  if (NOTEBOOK.includes(ext)) return { kind: 'notebook', icon: 'notebook', lang: '' };
  if (ext === 'docx') return { kind: 'docx', icon: 'file-doc', lang: '' };
  if (ext === 'pptx') return { kind: 'pptx', icon: 'file-slides', lang: '' };
  if (OFFICE.includes(ext)) {
    return { kind: 'office', icon: OFFICE_SLIDES.includes(ext) ? 'file-slides' : 'file-doc', lang: '' };
  }
  if (ARCHIVE.includes(ext)) return { kind: 'archive', icon: 'file-archive', lang: '' };
  if (Object.prototype.hasOwnProperty.call(CODE_LANG, ext)) {
    return { kind: 'code', icon: 'file-code', lang: CODE_LANG[ext] };
  }
  if (TEXT.includes(ext)) return { kind: 'text', icon: 'file-text', lang: '' };
  return { kind: 'other', icon: 'file', lang: '' };
}

// pt-BR style: decimal comma, one decimal place, none for plain bytes.
export function formatBytes(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v < 0) return '0 B';
  if (v < 1024) return `${Math.round(v)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let x = v / 1024;
  let i = 0;
  while (x >= 1024 && i < units.length - 1) {
    x /= 1024;
    i++;
  }
  // Rounding may reach 1024 of the current unit (e.g. 1023.97 KB); promote it.
  if (Number(x.toFixed(1)) >= 1024 && i < units.length - 1) {
    x /= 1024;
    i++;
  }
  return `${x.toFixed(1).replace('.', ',')} ${units[i]}`;
}
