import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { AgyAuthStore, authRequiredError, isAuthRequiredRpcError } = require('../main/agy-auth.js');
const { AgentHost } = require('../main/agent.js');
const { parseResult } = require('../main/ai.js');

const ROOT = path.resolve(import.meta.dirname, '..');

function makeMockSafeStorage({ available = true } = {}) {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plain) => Buffer.from(`enc:${Buffer.from(plain, 'utf8').toString('base64')}`, 'utf8'),
    decryptString: (buf) => {
      const s = buf.toString('utf8');
      if (!s.startsWith('enc:')) throw new Error('bad cipher');
      return Buffer.from(s.slice(4), 'base64').toString('utf8');
    },
  };
}

function makeFakeAgyAuthScript(dir, { hangOAuth = false } = {}) {
  const script = path.join(dir, `fake-agy-auth-${hangOAuth ? 'hang' : 'ok'}.js`);
  const logFile = path.join(dir, `log-${hangOAuth ? 'hang' : 'ok'}.jsonl`);
  fs.writeFileSync(script, `#!/usr/bin/env node
const fs = require('node:fs');
const readline = require('node:readline');
const log = (obj) => fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(obj) + '\\n');
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
let authed = Boolean(process.env.GEMINI_API_KEY);
log({ envKeyPresent: Boolean(process.env.GEMINI_API_KEY) });

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  log(m);
  if (m.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: m.id,
      result: {
        protocolVersion: 1,
        authMethods: [
          { id: 'oauth-personal', name: 'Google' },
          { id: 'oauth-business', name: 'Enterprise' },
          { id: 'gemini-api-key', name: 'API Key' },
        ],
        agentCapabilities: { auth: { logout: true }, promptCapabilities: { image: false } },
      },
    });
  } else if (m.method === 'session/new') {
    if (!authed) {
      send({ jsonrpc: '2.0', id: m.id, error: { code: -32000, message: 'Authentication required' } });
    } else {
      send({ jsonrpc: '2.0', id: m.id, result: { sessionId: 'sess-auth-1', configOptions: [] } });
    }
  } else if (m.method === 'authenticate') {
    const methodId = m.params?.methodId;
    if (methodId === 'gemini-api-key') {
      const key = m.params?._meta?.apiKey || '';
      if (key === 'AIza-valid-key') {
        authed = true;
        send({ jsonrpc: '2.0', id: m.id, result: { ok: true } });
      } else {
        send({ jsonrpc: '2.0', id: m.id, error: { code: -32000, message: 'Invalid API key' } });
      }
    } else if (methodId === 'oauth-personal' || methodId === 'oauth-business') {
      if (${Boolean(hangOAuth)}) {
        // Simula espera indefinida pelo navegador até ser cancelado.
        return;
      }
      authed = true;
      send({ jsonrpc: '2.0', id: m.id, result: { ok: true } });
    }
  } else if (m.method === 'logout') {
    authed = false;
    send({ jsonrpc: '2.0', id: m.id, result: { ok: true } });
  }
});
`, { mode: 0o755 });
  return { script, logFile };
}

test('AgyAuthStore protege a chave com safeStorage, nunca grava em texto claro e não expõe a chave ao renderer', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-agy-store-'));
  try {
    const safe = makeMockSafeStorage({ available: true });
    const store = new AgyAuthStore({ userData: dir, safeStorage: safe });
    assert.deepEqual(store.getPublicStatus(), { authenticated: false, authMethod: null, hasApiKey: false });

    const res = store.setApiKey('AIza-super-secret-123');
    assert.equal(res.persisted, true);
    assert.equal(store.getApiKey(), 'AIza-super-secret-123');

    const rawOnDisk = fs.readFileSync(path.join(dir, 'agy-auth.json'), 'utf8');
    assert.doesNotMatch(rawOnDisk, /AIza-super-secret-123/);

    const pub = store.getPublicStatus();
    assert.deepEqual(pub, { authenticated: true, authMethod: 'api-key', hasApiKey: true });
    assert.equal('apiKey' in pub, false);
    assert.equal('encryptedKey' in pub, false);

    // Recarrega do disco e descriptografa com sucesso.
    const reloaded = new AgyAuthStore({ userData: dir, safeStorage: safe });
    assert.equal(reloaded.getApiKey(), 'AIza-super-secret-123');
    assert.deepEqual(reloaded.getPublicStatus(), { authenticated: true, authMethod: 'api-key', hasApiKey: true });

    // Trocar para OAuth limpa a chave API salva.
    reloaded.markAuthenticated('oauth');
    assert.equal(reloaded.getApiKey(), null);
    assert.deepEqual(reloaded.getPublicStatus(), { authenticated: true, authMethod: 'oauth', hasApiKey: false });

    reloaded.clear();
    assert.deepEqual(reloaded.getPublicStatus(), { authenticated: false, authMethod: null, hasApiKey: false });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('AgyAuthStore sem safeStorage mantém a chave apenas em memória e nunca grava texto claro no disco', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-agy-store-nosafe-'));
  try {
    const store = new AgyAuthStore({ userData: dir, safeStorage: makeMockSafeStorage({ available: false }) });
    const res = store.setApiKey('AIza-memory-only');
    assert.equal(res.persisted, false);
    assert.equal(store.getApiKey(), 'AIza-memory-only');
    const rawOnDisk = fs.readFileSync(path.join(dir, 'agy-auth.json'), 'utf8');
    assert.doesNotMatch(rawOnDisk, /AIza-memory-only/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('AgentHost detecta AUTH_REQUIRED (-32000), autentica via oauth-personal e gemini-api-key (_meta.apiKey) e faz logout', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-agy-host-'));
  const { script, logFile } = makeFakeAgyAuthScript(dir, { hangOAuth: false });
  const agyAuth = new AgyAuthStore({ userData: dir, safeStorage: makeMockSafeStorage() });
  const host = new AgentHost({
    appRoot: ROOT,
    isPackaged: false,
    dataFile: path.join(dir, 'data.json'),
    bin: script,
    provider: 'agy',
    agyAuth,
    send: () => {},
    askRenderer: async () => 'allow',
  });

  try {
    // 1. Sem login: session/new falha com code AUTH_REQUIRED.
    await assert.rejects(
      () => host.newChat({ chatId: 'c1', model: null }),
      (err) => err.code === 'AUTH_REQUIRED',
    );
    assert.equal(host.authStatus().authenticated, false);
    assert.equal(host.authStatus().installed, true);

    // 2. Chave inválida falha com mensagem amigável e não salva.
    await assert.rejects(
      () => host.authenticate({ methodId: 'gemini-api-key', apiKey: 'AIza-bad' }),
      /Chave inválida ou expirada/,
    );
    assert.equal(agyAuth.hasApiKey(), false);

    // 3. Chave válida envia _meta.apiKey, salva com safeStorage e libera session/new.
    const apiRes = await host.authenticate({ methodId: 'gemini-api-key', apiKey: 'AIza-valid-key' });
    assert.equal(apiRes.ok, true);
    assert.equal(apiRes.authenticated, true);
    assert.equal(apiRes.authMethod, 'api-key');
    assert.equal(apiRes.hasApiKey, true);

    const chatRes = await host.newChat({ chatId: 'c2', model: null });
    assert.equal(chatRes.sessionId, 'sess-auth-1');

    // 4. Logout limpa estado e chama RPC logout.
    const afterLogout = await host.logout();
    assert.equal(afterLogout.authenticated, false);
    assert.equal(afterLogout.hasApiKey, false);

    // 5. Login via oauth-personal autentica e atualiza authMethod para 'oauth'.
    const oauthRes = await host.authenticate({ methodId: 'oauth-personal' });
    assert.equal(oauthRes.ok, true);
    assert.equal(oauthRes.authenticated, true);
    assert.equal(oauthRes.authMethod, 'oauth');

    const logs = fs.readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const apiCall = logs.find((x) => x.method === 'authenticate' && x.params?.methodId === 'gemini-api-key' && x.params?._meta?.apiKey === 'AIza-valid-key');
    assert.ok(apiCall);
    assert.ok(logs.some((x) => x.method === 'logout'));
    assert.ok(logs.some((x) => x.method === 'authenticate' && x.params?.methodId === 'oauth-personal'));
  } finally {
    host.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('AgentHost.cancelAuth cancela OAuth pendente sem travar nem corromper o host', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-agy-cancel-'));
  const { script } = makeFakeAgyAuthScript(dir, { hangOAuth: true });
  const agyAuth = new AgyAuthStore({ userData: dir, safeStorage: makeMockSafeStorage() });
  const host = new AgentHost({
    appRoot: ROOT,
    isPackaged: false,
    dataFile: path.join(dir, 'data.json'),
    bin: script,
    provider: 'agy',
    agyAuth,
    send: () => {},
    askRenderer: async () => 'allow',
  });

  try {
    const pending = host.authenticate({ methodId: 'oauth-personal' });
    // Aguarda o processo iniciar e entrar em authPending.
    await new Promise((r) => setTimeout(r, 150));
    const cancelRes = host.cancelAuth();
    assert.equal(cancelRes.cancelled, true);
    const out = await pending;
    assert.equal(out.cancelled, true);
    assert.equal(host.authPending, null);

    // Após cancelar, autenticar via chave API continua funcionando normalmente (host não corrompido).
    const okRes = await host.authenticate({ methodId: 'gemini-api-key', apiKey: 'AIza-valid-key' });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.authenticated, true);
  } finally {
    host.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('parseResult lança AUTH_REQUIRED para erro de login do agy e helpers identificam -32000', () => {
  assert.equal(isAuthRequiredRpcError({ code: -32000, message: 'Authentication required' }), true);
  assert.equal(authRequiredError().code, 'AUTH_REQUIRED');
  assert.throws(
    () => parseResult('summary', 'Please sign in to continue', 'agy'),
    (err) => err.code === 'AUTH_REQUIRED',
  );
});
