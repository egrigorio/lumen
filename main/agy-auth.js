// Gerenciamento seguro de autenticação do Antigravity CLI (`agy`):
// - Armazena a chave API criptografada via Electron `safeStorage` em `<userData>/agy-auth.json`
//   (nunca grava a chave em texto claro no disco nem a expõe ao renderer).
// - Mantém o estado de autenticação (`authMethod`: 'oauth' | 'api-key' | null) para exibição imediata
//   nas Configurações sem travar a inicialização do app.
const fs = require('node:fs');
const path = require('node:path');

function getSafeStorage() {
  try { return require('electron').safeStorage; } catch { return null; }
}

function authRequiredError(message = 'Conecte o Antigravity para continuar.') {
  const err = new Error(message);
  err.code = 'AUTH_REQUIRED';
  return err;
}

function isAuthRequiredRpcError(rpcError) {
  if (!rpcError) return false;
  if (Number(rpcError.code) === -32000) return true;
  return /auth|sign.?in|log.?in|credential|unauthenticated/i.test(String(rpcError.message || ''));
}

class AgyAuthStore {
  constructor({ userData, safeStorage = getSafeStorage() } = {}) {
    this.file = userData ? path.join(userData, 'agy-auth.json') : null;
    this.safeStorage = safeStorage;
    this.memoryKey = null;
    this.data = { authenticated: false, authMethod: null, encryptedKey: null };
    this.load();
  }

  #canEncrypt() {
    try { return Boolean(this.safeStorage && typeof this.safeStorage.isEncryptionAvailable === 'function' && this.safeStorage.isEncryptionAvailable()); } catch { return false; }
  }

  load() {
    if (!this.file) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (raw && typeof raw === 'object') {
        this.data = {
          authenticated: Boolean(raw.authenticated),
          authMethod: raw.authMethod === 'oauth' || raw.authMethod === 'api-key' ? raw.authMethod : null,
          encryptedKey: typeof raw.encryptedKey === 'string' && raw.encryptedKey ? raw.encryptedKey : null,
        };
      }
    } catch {}
  }

  #save() {
    if (!this.file) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      // Nunca grava a chave em texto claro: apenas o buffer criptografado pelo safeStorage (base64).
      fs.writeFileSync(tmp, JSON.stringify({
        authenticated: this.data.authenticated,
        authMethod: this.data.authMethod,
        encryptedKey: this.data.encryptedKey,
      }, null, 2), 'utf8');
      fs.renameSync(tmp, this.file);
    } catch {}
  }

  setApiKey(apiKey) {
    const clean = String(apiKey || '').trim();
    if (!clean) throw new Error('Insira uma chave de API válida.');
    this.memoryKey = clean;
    let encrypted = null;
    if (this.#canEncrypt()) {
      try {
        encrypted = this.safeStorage.encryptString(clean).toString('base64');
      } catch {
        encrypted = null;
      }
    }
    this.data = {
      authenticated: true,
      authMethod: 'api-key',
      encryptedKey: encrypted,
    };
    this.#save();
    return { persisted: Boolean(encrypted) };
  }

  getApiKey() {
    if (this.memoryKey) return this.memoryKey;
    if (this.data.encryptedKey && this.#canEncrypt()) {
      try {
        const plain = this.safeStorage.decryptString(Buffer.from(this.data.encryptedKey, 'base64'));
        if (plain) {
          this.memoryKey = plain;
          return plain;
        }
      } catch {}
    }
    return null;
  }

  hasApiKey() {
    return Boolean(this.getApiKey());
  }

  markAuthenticated(method = 'oauth') {
    const nextMethod = method === 'api-key' ? 'api-key' : 'oauth';
    if (nextMethod === 'oauth') {
      // Ao autenticar via Google OAuth, remove chave API anterior para não sobrescrever a conta via GEMINI_API_KEY.
      this.memoryKey = null;
      this.data = { authenticated: true, authMethod: 'oauth', encryptedKey: null };
    } else {
      this.data = { ...this.data, authenticated: true, authMethod: 'api-key' };
    }
    this.#save();
  }

  markUnauthenticated() {
    this.memoryKey = null;
    this.data = { authenticated: false, authMethod: null, encryptedKey: null };
    this.#save();
  }

  clear() {
    this.markUnauthenticated();
  }

  // Estado seguro para o renderer (nunca inclui a chave em texto aberto).
  getPublicStatus() {
    const hasKey = this.hasApiKey();
    const authenticated = Boolean(this.data.authenticated || hasKey);
    const authMethod = authenticated ? (this.data.authMethod || (hasKey ? 'api-key' : 'oauth')) : null;
    return {
      authenticated,
      authMethod,
      hasApiKey: hasKey,
    };
  }
}

module.exports = { AgyAuthStore, authRequiredError, isAuthRequiredRpcError };
