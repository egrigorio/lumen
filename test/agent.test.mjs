import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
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
    appRoot: ROOT, isPackaged: false, dataFile: path.join(os.tmpdir(), 'nada.json'), send: () => {},
    askRenderer: async (channel, payload) => { calls.push({ channel, ...payload }); if (payload.name === 'doc_read') return '[1] (parágrafo) Olá'; throw new Error('falhou'); },
  });
  await host.listen();
  host.chats.set('chat-1', { sessionId: 's1', workDir: null });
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

function makeFakeAcpScript(dir, { imageCap }) {
  const script = path.join(dir, `fake-acp-${imageCap ? 'img' : 'txt'}.js`);
  const logFile = path.join(dir, `log-${imageCap ? 'img' : 'txt'}.jsonl`);
  fs.writeFileSync(script, `#!/usr/bin/env node
const fs = require('node:fs');
const readline = require('node:readline');
const log = (obj) => fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(obj) + '\\n');
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
let workDir = '';
let permId = 100;
const pendingPerm = new Map();
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  if (m.id != null && !m.method) {
    pendingPerm.get(m.id)?.(m.result);
    pendingPerm.delete(m.id);
    return;
  }
  log(m);
  if (m.method === 'initialize') {
    send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: ${Boolean(imageCap)} } } } });
  } else if (m.method === 'session/new') {
    workDir = m.params.cwd;
    send({ jsonrpc: '2.0', id: m.id, result: { sessionId: 'sess-1', configOptions: [] } });
  } else if (m.method === 'session/prompt') {
    const pid = ++permId;
    const req = (name, kind) => new Promise((resolve) => {
      pendingPerm.set(pid, resolve);
      send({
        jsonrpc: '2.0',
        id: pid,
        method: 'session/request_permission',
        params: {
          sessionId: 'sess-1',
          toolCall: { name, title: name, kind },
          options: [
            { optionId: 'allow', kind: 'allow_once', name: 'Permitir' },
            { optionId: 'deny', kind: 'reject_once', name: 'Recusar' },
          ],
        },
      });
    });
    (async () => {
      if (m.params.prompt[0].text.includes('CHECK_PERMS')) {
        const r1 = await req('mcp_lumen_lumen_read_file', 'read');
        const rDocRead = await req('mcp_lumen_doc_read', 'read');
        const r2 = await req('mcp_lumen_doc_edit', 'edit');
        const r3 = await req('mcp_lumen_lumen_create_flashcards', 'other');
        log({ permResults: [r1, rDocRead, r2, r3] });
      }
      log({ workDirFiles: fs.readdirSync(workDir) });
      send({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn' } });
    })();
  }
});
`, { mode: 0o755 });
  return { script, logFile };
}

test('AgentHost envia bloco image no ACP quando suportado e bloqueia leituras externas em modo restrito', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-agent-img-'));
  const { script, logFile } = makeFakeAcpScript(dir, { imageCap: true });
  const updates = [];
  const host = new AgentHost({
    appRoot: ROOT, isPackaged: false, dataFile: path.join(dir, 'd.json'),
    bin: script,
    send: (_ch, p) => updates.push(p),
    askRenderer: async () => 'allow',
  });
  try {
    await host.newChat({ chatId: 'c1', model: null });
    assert.equal(host.supportsImage, true);
    await host.prompt({
      chatId: 'c1',
      text: 'CHECK_PERMS analise',
      images: [{ data: Buffer.from('fake-png').toString('base64'), mimeType: 'image/png' }],
      restricted: true,
    });
    const logs = fs.readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const promptMsg = logs.find((x) => x.method === 'session/prompt');
    assert.equal(promptMsg.params.prompt.length, 2);
    assert.equal(promptMsg.params.prompt[1].type, 'image');
    assert.equal(promptMsg.params.prompt[1].mimeType, 'image/png');
    const perms = logs.find((x) => x.permResults).permResults;
    assert.equal(perms[0].outcome.optionId, 'deny');
    assert.equal(perms[1].outcome.optionId, 'allow');
    assert.equal(perms[2].outcome.optionId, 'allow');
    assert.equal(perms[3].outcome.optionId, 'allow');
    assert.ok(updates.some((u) => u.update?.sessionUpdate === 'lumen_zone_blocked'));
  } finally {
    host.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('AgentHost salva PNG na workDir quando promptCapabilities.image é falso', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-agent-txt-'));
  const { script, logFile } = makeFakeAcpScript(dir, { imageCap: false });
  const host = new AgentHost({
    appRoot: ROOT, isPackaged: false, dataFile: path.join(dir, 'd.json'),
    bin: script,
    send: () => {},
    askRenderer: async () => null,
  });
  try {
    await host.newChat({ chatId: 'c2', model: null });
    assert.equal(host.supportsImage, false);
    await host.prompt({
      chatId: 'c2',
      text: 'Veja a imagem',
      images: [{ data: Buffer.from('png-bytes').toString('base64'), mimeType: 'image/png' }],
      restricted: false,
    });
    const logs = fs.readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const promptMsg = logs.find((x) => x.method === 'session/prompt');
    assert.equal(promptMsg.params.prompt.length, 1);
    assert.match(promptMsg.params.prompt[0].text, /selecao-area\.png/);
    const files = logs.find((x) => x.workDirFiles).workDirFiles;
    assert.ok(files.includes('selecao-area.png'));
  } finally {
    host.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('AgentHost com opencode ACP omite _meta.antigravity, injeta prompt de sistema na 1ª mensagem e bloqueia bash', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-agent-oc-'));
  const script = path.join(dir, 'fake-opencode.js');
  const logFile = path.join(dir, 'log-oc.jsonl');
  fs.writeFileSync(script, `#!/usr/bin/env node
const fs = require('node:fs');
const readline = require('node:readline');
const log = (obj) => fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(obj) + '\\n');
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
let permId = 200;
const pendingPerm = new Map();
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  if (m.id != null && !m.method) {
    pendingPerm.get(m.id)?.(m.result);
    pendingPerm.delete(m.id);
    return;
  }
  log(m);
  if (m.method === 'initialize') {
    send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { image: true } } } });
  } else if (m.method === 'session/new') {
    send({
      jsonrpc: '2.0',
      id: m.id,
      result: {
        sessionId: 'ses_oc_1',
        configOptions: [{
          id: 'model',
          name: 'Model',
          currentValue: 'opencode/big-pickle',
          options: [
            { value: 'opencode/big-pickle', name: 'OpenCode/Big Pickle' },
            { value: 'opencode/deepseek-v4.1-flash-free', name: 'OpenCode/DeepSeek V4.1 Flash Free' },
          ],
        }],
      },
    });
  } else if (m.method === 'session/prompt') {
    (async () => {
      if (m.params.prompt[0].text.includes('TRY_BASH')) {
        const pid = ++permId;
        const res = await new Promise((resolve) => {
          pendingPerm.set(pid, resolve);
          send({
            jsonrpc: '2.0',
            id: pid,
            method: 'session/request_permission',
            params: {
              sessionId: 'ses_oc_1',
              toolCall: { name: 'bash', title: 'bash', kind: 'execute' },
              options: [
                { optionId: 'allow', kind: 'allow_once', name: 'Permitir' },
                { optionId: 'deny', kind: 'reject_once', name: 'Recusar' },
              ],
            },
          });
        });
        log({ bashPerm: res });
      }
      send({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn' } });
    })();
  }
});
`, { mode: 0o755 });

  const host = new AgentHost({
    appRoot: ROOT,
    isPackaged: false,
    dataFile: path.join(dir, 'd.json'),
    bin: script,
    provider: 'opencode',
    send: () => {},
    askRenderer: async () => 'allow',
  });
  let workDir = null;
  try {
    // Modelo incompatível do agy ('gemini-3.8-flash') não deve disparar session/set_config_option no OpenCode.
    const res = await host.newChat({ chatId: 'oc-1', model: 'gemini-3.8-flash' });
    assert.equal(res.provider, 'opencode');
    assert.equal(res.configOptions[0].currentValue, 'opencode/big-pickle');
    workDir = host.chats.get('oc-1').workDir;
    assert.ok(fs.existsSync(workDir));

    await host.prompt({ chatId: 'oc-1', text: 'TRY_BASH primeira pergunta' });
    await host.prompt({ chatId: 'oc-1', text: 'segunda pergunta' });

    const logs = fs.readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const newMsg = logs.find((x) => x.method === 'session/new');
    assert.equal(newMsg.params._meta, undefined);
    assert.equal(logs.some((x) => x.method === 'session/set_config_option'), false);

    const prompts = logs.filter((x) => x.method === 'session/prompt');
    assert.equal(prompts.length, 2);
    assert.match(prompts[0].params.prompt[0].text, /<instrucoes_do_sistema>/);
    assert.doesNotMatch(prompts[1].params.prompt[0].text, /<instrucoes_do_sistema>/);

    const bashPerm = logs.find((x) => x.bashPerm)?.bashPerm;
    assert.equal(bashPerm.outcome.optionId, 'deny');
  } finally {
    host.dispose();
    if (workDir) assert.equal(fs.existsSync(workDir), false);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
