import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { AgentHost, DOC_TOOLS } = require('../main/agent.js');
const ROOT = path.resolve(import.meta.dirname, '..');

function rpc(child) {
  let buf = '';
  const waiting = new Map();
  child.stdout.on('data', (d) => {
    buf += d;
    let n;
    while ((n = buf.indexOf('\n')) >= 0) {
      const m = JSON.parse(buf.slice(0, n));
      buf = buf.slice(n + 1);
      waiting.get(m.id)?.(m);
    }
  });
  let id = 0;
  return (method, params) => new Promise((resolve) => {
    const i = ++id;
    waiting.set(i, resolve);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: i, method, params })}\n`);
  });
}

test('ponte MCP ao vivo: lista as ferramentas e repassa chamadas ao renderer da conversa certa', async () => {
  const calls = [];
  const host = new AgentHost({
    appRoot: ROOT, isPackaged: false, dataFile: '/tmp/nada.json', send: () => {},
    askRenderer: async (channel, payload) => { calls.push({ channel, ...payload }); if (payload.name === 'doc_read') return '[1] (parágrafo) Olá'; throw new Error('falhou'); },
  });
  await host.listen();
  host.chats.set('chat-1', { sessionId: 's1', workDir: '/tmp' });
  const child = spawn(process.execPath, [path.join(ROOT, 'mcp/live.js')], {
    env: { ...process.env, LUMEN_SOCK: host.sock, LUMEN_TOKEN: host.token, LUMEN_CHAT: 'chat-1' },
  });
  const call = rpc(child);
  try {
    const init = await call('initialize', { protocolVersion: '2025-06-18' });
    assert.equal(init.result.serverInfo.name, 'lumen-doc');
    const list = await call('tools/list', {});
    assert.deepEqual(list.result.tools.map((t) => t.name), DOC_TOOLS.map((t) => t.name));
    const read = await call('tools/call', { name: 'doc_read', arguments: { from: 1 } });
    assert.equal(read.result.content[0].text, '[1] (parágrafo) Olá');
    assert.deepEqual(calls[0], { channel: 'agent:tool', chatId: 'chat-1', name: 'doc_read', args: { from: 1 } });
    const bad = await call('tools/call', { name: 'doc_edit', arguments: {} });
    assert.equal(bad.result.isError, true);
    assert.match(bad.result.content[0].text, /falhou/);
  } finally {
    child.kill();
    host.dispose();
  }
});

test('ponte MCP recusa token errado', async () => {
  const host = new AgentHost({ appRoot: ROOT, isPackaged: false, dataFile: '', send: () => {}, askRenderer: async () => 'x' });
  await host.listen();
  const child = spawn(process.execPath, [path.join(ROOT, 'mcp/live.js')], { env: { ...process.env, LUMEN_SOCK: host.sock, LUMEN_TOKEN: 'errado', LUMEN_CHAT: 'c' } });
  const call = rpc(child);
  try {
    const r = await call('tools/list', {});
    assert.deepEqual(r.result.tools, []);
  } finally {
    child.kill();
    host.dispose();
  }
});
