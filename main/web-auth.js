// Gerenciamento seguro de sessões e credenciais opcionais para portais web autenticados (ex.: NetAcad):
// - Armazena metadados de portais conectados e credenciais opcionais criptografadas via Electron `safeStorage`
//   em `<userData>/web-auth.json` (nunca grava senhas em texto claro nem expõe segredos ao renderer ou ao chat).
const fs = require('node:fs');
const path = require('node:path');

function getSafeStorage() {
  try { return require('electron').safeStorage; } catch { return null; }
}

const AUTH_URL_RE = /(\/login|\/signin|\/sign-in|\/auth|\/oauth|\/saml|\/sso|\/realms\/|keycloak|prompt=none|oauth2\/authorize|\/\/(auth|login|sso|id)\.|id\.cisco\.com|login\.microsoftonline\.com|accounts\.google\.com)/i;
const AUTH_TEXT_RE = /(sign in to your account|entrar na sua conta|faça login|fazer login|log in to continue|authentication required|session expired|sessão expirada|acesso negado)/i;

function normalizeOrigin(rawUrl) {
  try {
    const u = new URL(String(rawUrl || ''));
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.origin;
  } catch {
    return null;
  }
}

function isAuthRequiredResponse({ status = 200, url = '', finalUrl = '', title = '', bodyText = '', hasPasswordInput = false } = {}) {
  if (status === 401 || status === 403) return true;
  if (hasPasswordInput) return true;
  const target = String(finalUrl || url || '');
  if (AUTH_URL_RE.test(target) && !AUTH_URL_RE.test(String(url || ''))) return true;
  if (AUTH_URL_RE.test(target) && /login|sign in|entrar/i.test(String(title || ''))) return true;
  if (AUTH_TEXT_RE.test(String(title || '')) && String(bodyText || '').length < 4000) return true;
  return false;
}

class WebAuthStore {
  constructor({ userData, safeStorage = getSafeStorage() } = {}) {
    this.file = userData ? path.join(userData, 'web-auth.json') : null;
    this.safeStorage = safeStorage;
    this.memoryCreds = new Map(); // origin -> { username, password }
    this.origins = new Map(); // origin -> { origin, label, lastLoginAt, encryptedCreds }
    this.load();
  }

  #canEncrypt() {
    try {
      return Boolean(this.safeStorage && typeof this.safeStorage.isEncryptionAvailable === 'function' && this.safeStorage.isEncryptionAvailable());
    } catch {
      return false;
    }
  }

  load() {
    if (!this.file) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      const list = Array.isArray(raw?.origins) ? raw.origins : [];
      this.origins.clear();
      for (const item of list) {
        const origin = normalizeOrigin(item?.origin);
        if (!origin) continue;
        this.origins.set(origin, {
          origin,
          label: typeof item.label === 'string' && item.label ? item.label : new URL(origin).hostname,
          lastLoginAt: Number(item.lastLoginAt) || Date.now(),
          encryptedCreds: typeof item.encryptedCreds === 'string' && item.encryptedCreds ? item.encryptedCreds : null,
        });
      }
    } catch {}
  }

  #save() {
    if (!this.file) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      const payload = {
        origins: [...this.origins.values()].map((entry) => ({
          origin: entry.origin,
          label: entry.label,
          lastLoginAt: entry.lastLoginAt,
          encryptedCreds: entry.encryptedCreds || null,
        })),
      };
      fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
      fs.renameSync(tmp, this.file);
    } catch {}
  }

  markAuthenticated(rawUrl, label = '') {
    const origin = normalizeOrigin(rawUrl);
    if (!origin) return null;
    const prev = this.origins.get(origin);
    const entry = {
      origin,
      label: String(label || prev?.label || new URL(origin).hostname),
      lastLoginAt: Date.now(),
      encryptedCreds: prev?.encryptedCreds || null,
    };
    this.origins.set(origin, entry);
    this.#save();
    return this.getPublicOrigin(origin);
  }

  setCredentials(rawUrl, { username = '', password = '' } = {}) {
    const origin = normalizeOrigin(rawUrl);
    if (!origin) throw new Error('Invalid portal URL.');
    const cleanUser = String(username || '').trim();
    const cleanPass = String(password || '');
    if (!cleanUser || !cleanPass) throw new Error('Please enter a valid username and password.');

    this.memoryCreds.set(origin, { username: cleanUser, password: cleanPass });
    let encryptedCreds = null;
    if (this.#canEncrypt()) {
      try {
        encryptedCreds = this.safeStorage.encryptString(JSON.stringify({ username: cleanUser, password: cleanPass })).toString('base64');
      } catch {
        encryptedCreds = null;
      }
    }
    const prev = this.origins.get(origin);
    this.origins.set(origin, {
      origin,
      label: prev?.label || new URL(origin).hostname,
      lastLoginAt: Date.now(),
      encryptedCreds,
    });
    this.#save();
    return { persisted: Boolean(encryptedCreds) };
  }

  getCredentials(rawUrl) {
    const origin = normalizeOrigin(rawUrl);
    if (!origin) return null;
    if (this.memoryCreds.has(origin)) return this.memoryCreds.get(origin);
    const entry = this.origins.get(origin);
    if (entry?.encryptedCreds && this.#canEncrypt()) {
      try {
        const plain = this.safeStorage.decryptString(Buffer.from(entry.encryptedCreds, 'base64'));
        const parsed = JSON.parse(plain);
        if (parsed && typeof parsed.username === 'string' && typeof parsed.password === 'string') {
          this.memoryCreds.set(origin, parsed);
          return parsed;
        }
      } catch {}
    }
    return null;
  }

  clearOrigin(rawUrl) {
    const origin = normalizeOrigin(rawUrl) || String(rawUrl || '').trim();
    this.memoryCreds.delete(origin);
    const existed = this.origins.delete(origin);
    if (existed) this.#save();
    return existed;
  }

  clearAll() {
    this.memoryCreds.clear();
    this.origins.clear();
    this.#save();
  }

  getPublicOrigin(origin) {
    const entry = this.origins.get(origin);
    if (!entry) return null;
    return {
      origin: entry.origin,
      label: entry.label,
      lastLoginAt: entry.lastLoginAt,
      hasCredentials: Boolean(entry.encryptedCreds || this.memoryCreds.has(origin)),
    };
  }

  getPublicStatus() {
    return [...this.origins.keys()]
      .map((origin) => this.getPublicOrigin(origin))
      .filter(Boolean)
      .sort((a, b) => b.lastLoginAt - a.lastLoginAt);
  }
}

module.exports = {
  WebAuthStore,
  normalizeOrigin,
  isAuthRequiredResponse,
};
