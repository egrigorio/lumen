import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { AgyAuth, getAgyVersion, clearVersionCache } = require('../main/agy-auth.js');

function makeFakeAuthCli(dir, opts = {}) {
  const script = path.join(dir, 'fake-agy');
  const logFile = path.join(dir, 'auth-log.jsonl');
  fs.writeFileSync(script, `#!/usr/bin/env node
const fs = require('node:fs');
const readline = require('node:readline');
if (process.argv[2] === '--version') {
  process.stdout.write(${JSON.stringify(opts.version || '1.5.19')} + '\\n');
  process.exit(0);
}
const log = (o) => fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(o) + '\\n');
const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
log({ envAutoUpdate: process.env.AGY_CLI_DISABLE_AUTO_UPDATE || null });
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  const m = JSON.parse(line);
  log({ method: m.method, params: m.params });
  if (m.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: m.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { auth: ${opts.canLogout === false ? '{}' : '{ logout: {} }'} },
        authMethods: ${JSON.stringify(opts.authMethods ?? [{ id: 'oauth-personal', name: 'Google' }])},
      },
    });
  } else if (m.method === 'authenticate') {
    if (${Boolean(opts.hangAuth)}) return;
    if (${Boolean(opts.authError)}) {
      send({ jsonrpc: '2.0', id: m.id, error: { code: -32000, message: ${JSON.stringify(opts.authError || '')} } });
    } else {
      send({ jsonrpc: '2.0', id: m.id, result: {} });
    }
  } else if (m.method === 'logout') {
    send({ jsonrpc: '2.0', id: m.id, result: {} });
  }
});
`, { mode: 0o755 });
  return { script, logFile };
}

test('getAgyVersion lê versão e usa cache', async () => {
  clearVersionCache();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-auth-ver-'));
  const { script } = makeFakeAuthCli(dir, { version: '1.5.19' });
  try {
    const v1 = await getAgyVersion(script);
    const v2 = await getAgyVersion(script);
    assert.equal(v1, '1.5.19');
    assert.equal(v2, '1.5.19');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('AgyAuth.signIn executa initialize -> authenticate(oauth-personal) e signOut envia logout', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-auth-ok-'));
  const { script, logFile } = makeFakeAuthCli(dir);
  const auth = new AgyAuth();
  try {
    const res = await auth.signIn({ bin: script, timeoutMs: 5000 });
    assert.deepEqual(res, { authenticated: true });
    const outRes = await auth.signOut({ bin: script, timeoutMs: 5000 });
    assert.deepEqual(outRes, { signedOut: true });
    const logs = fs.readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(logs[0].envAutoUpdate, 'true');
    assert.ok(logs.some((l) => l.method === 'authenticate' && l.params?.methodId === 'oauth-personal'));
    assert.ok(logs.some((l) => l.method === 'logout'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('AgyAuth.signIn falha quando oauth-personal não está disponível e suporta cancelSignIn', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-auth-fail-'));
  const missing = makeFakeAuthCli(dir, { authMethods: [{ id: 'gemini-api-key', name: 'Key' }] });
  const auth = new AgyAuth();
  try {
    await assert.rejects(() => auth.signIn({ bin: missing.script, timeoutMs: 5000 }), /oauth-personal/);

    const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-auth-cancel-'));
    try {
      const hang = makeFakeAuthCli(dir2, { hangAuth: true });
      const p = auth.signIn({ bin: hang.script, timeoutMs: 10_000 });
      setTimeout(() => auth.cancelSignIn(), 80);
      await assert.rejects(() => p, (err) => err.code === 'cancelled');
    } finally {
      fs.rmSync(dir2, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
