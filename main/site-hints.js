// Memória de site (Site Hints) por domínio em `userData/site-hints.json`.
// Guarda apenas dicas curtas de navegação/estrutura (máx. 800 caracteres) para poupar tokens em visitas futuras.
// Nunca aceita nem grava senhas, tokens, cookies ou credenciais.
const fs = require('node:fs');
const path = require('node:path');

const MAX_HINT_CHARS = 800;

const SECRET_PATTERNS = [
  /\b(password|passwd|senha|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|bearer|authorization|cookie|set-cookie|client[_-]?secret)\s*[:=]\s*\S+/i,
  /\bsk-[A-Za-z0-9_-]{16,}\b/,
  /\bAIza[0-9A-Za-z_-]{20,}\b/,
  /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
];

function normalizeDomain(input) {
  const raw = String(input || '').trim();
  if (!raw) return '';
  try {
    const u = /^https?:\/\//i.test(raw) ? new URL(raw) : new URL(`https://${raw}`);
    return u.hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

function containsSecret(text) {
  const s = String(text || '');
  return SECRET_PATTERNS.some((re) => re.test(s));
}

function sanitizeHint(hint) {
  const clean = String(hint || '').replace(/\s+/g, ' ').trim();
  if (!clean) throw new Error('Please provide a non-empty navigation hint.');
  if (containsSecret(clean)) {
    throw new Error('Hint rejected: saving passwords, tokens, or credentials in Site Hints is not allowed.');
  }
  return clean.slice(0, MAX_HINT_CHARS);
}

class SiteHintsStore {
  constructor({ userData } = {}) {
    this.file = userData ? path.join(userData, 'site-hints.json') : null;
    this.map = new Map();
    this.#load();
  }

  #load() {
    if (!this.file || !fs.existsSync(this.file)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      const entries = Array.isArray(raw?.hints) ? raw.hints : [];
      for (const item of entries) {
        const domain = normalizeDomain(item?.domain);
        const hint = String(item?.hint || '').trim().slice(0, MAX_HINT_CHARS);
        if (!domain || !hint || containsSecret(hint)) continue;
        this.map.set(domain, {
          domain,
          hint,
          updatedAt: Number(item.updatedAt) || Date.now(),
        });
      }
    } catch {}
  }

  #flush() {
    if (!this.file) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const payload = JSON.stringify({ version: 1, hints: this.list() }, null, 2);
      const tmp = `${this.file}.lumen-tmp`;
      fs.writeFileSync(tmp, payload, 'utf8');
      fs.renameSync(tmp, this.file);
    } catch {}
  }

  list() {
    return [...this.map.values()].sort((a, b) => b.updatedAt - a.updatedAt);
  }

  get(urlOrDomain) {
    const domain = normalizeDomain(urlOrDomain);
    if (!domain) return null;
    return this.map.get(domain) || null;
  }

  save(urlOrDomain, hint) {
    const domain = normalizeDomain(urlOrDomain);
    if (!domain) throw new Error('Invalid domain or URL for saving Site Hint.');
    const cleanHint = sanitizeHint(hint);
    const rec = { domain, hint: cleanHint, updatedAt: Date.now() };
    this.map.set(domain, rec);
    this.#flush();
    return rec;
  }

  clear(urlOrDomain) {
    const domain = normalizeDomain(urlOrDomain);
    if (!domain) return false;
    const deleted = this.map.delete(domain);
    if (deleted) this.#flush();
    return deleted;
  }
}

module.exports = {
  SiteHintsStore,
  normalizeDomain,
  containsSecret,
  sanitizeHint,
  MAX_HINT_CHARS,
};
