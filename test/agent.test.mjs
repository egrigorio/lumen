import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { AgentHost, DOC_TOOLS, DISABLED_NATIVE_TOOLS } = require('../main/agent.js');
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
  host.chats.set('chat-1', { sessionId: 's1', workDir: '/tmp', waitingOnUser: 0 });
  const child = spawn(process.execPath, [path.join(ROOT, 'mcp/live.js')], {
    env: { ...process.env, LUMEN_SOCK: host.sock, LUMEN_TOKEN: host.token, LUMEN_CHAT: 'chat-1' },
  });
  const call = rpc(child);
  try {
    const init = await call('initialize', { protocolVersion: '2025-06-18' });
    assert.equal(init.result.serverInfo.name, 'lumen-doc');
    const list = await call('tools/list', {});
    assert.equal(list.result.tools.map((t) => t.name).length, DOC_TOOLS.length);
    assert.ok(host.mcpStats.get('chat-1').docListedAt > 0);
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

function makeFakeAcpScript(dir, { imageCap = false, version = '1.5.19', listMcpDoc = true } = {}) {
  const script = path.join(dir, `fake-acp-${Math.random().toString(36).slice(2)}.js`);
  const logFile = path.join(dir, `log-${Math.random().toString(36).slice(2)}.jsonl`);
  fs.writeFileSync(script, `#!/usr/bin/env node
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const readline = require('node:readline');
if (process.argv[2] === '--version') {
  process.stdout.write(${JSON.stringify(version)} + '\\n');
  process.exit(0);
}
const log = (obj) => fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(obj) + '\\n');
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
log({
  argv: process.argv.slice(2),
  envAutoUpdate: process.env.AGY_CLI_DISABLE_AUTO_UPDATE || null,
});
let workDir = '';
let permId = 100;
let mcpChild = null;
const pendingPerm = new Map();
const openPrompts = new Map();
const modelsConfig = [{
  id: 'model',
  currentValue: 'claude-sonnet-5-5',
  options: [
    { value: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash' },
    { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
    { value: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' },
  ],
}];

function pingDocMcp(mcpServers) {
  const srv = (mcpServers || []).find((s) => s.name === 'lumen_doc');
  if (!srv) return Promise.resolve();
  return new Promise((resolve) => {
    const env = { ...process.env };
    for (const kv of srv.env || []) env[kv.name] = kv.value;
    mcpChild = spawn(srv.command, srv.args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
    mcpChild.stdout.once('data', () => resolve());
    mcpChild.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }) + '\\n');
    setTimeout(resolve, 400);
  });
}
process.on('SIGTERM', () => { try { mcpChild?.kill(); } catch {} process.exit(0); });
process.on('exit', () => { try { mcpChild?.kill(); } catch {} });

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  const m = JSON.parse(line);
  if (m.id != null && !m.method) {
    pendingPerm.get(m.id)?.(m.result);
    pendingPerm.delete(m.id);
    return;
  }
  log(m);
  if (m.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: m.id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: 'Antigravity ACP Server', version: ${JSON.stringify(version)} },
        agentCapabilities: {
          promptCapabilities: { image: ${Boolean(imageCap)} },
          sessionCapabilities: { resume: {}, load: {}, list: {} },
        },
      },
    });
  } else if (m.method === 'session/new') {
    workDir = m.params.cwd;
    const go = () => send({
      jsonrpc: '2.0',
      id: m.id,
      result: {
        sessionId: 'sess-1',
        configOptions: modelsConfig,
        _meta: { antigravity: { tier: { name: 'Google AI Pro' } } },
      },
    });
    if (${Boolean(listMcpDoc)}) pingDocMcp(m.params.mcpServers).then(go);
    else go();
  } else if (m.method === 'session/resume' || m.method === 'session/load') {
    const sid = m.params.sessionId;
    if (sid === 'missing-sess') {
      send({
        jsonrpc: '2.0',
        id: m.id,
        error: m.method === 'session/load'
          ? { code: -32002, message: 'Session not found: missing-sess' }
          : { code: -32603, message: 'Failed to read session missing-sess; retry' },
      });
      return;
    }
    if (sid === 'auth-fail-sess') {
      send({ jsonrpc: '2.0', id: m.id, error: { code: -32000, message: 'You are not logged into Antigravity.' } });
      return;
    }
    const go = () => send({ jsonrpc: '2.0', id: m.id, result: { configOptions: modelsConfig } });
    if (${Boolean(listMcpDoc)}) pingDocMcp(m.params.mcpServers).then(go);
    else go();
  } else if (m.method === 'session/set_config_option') {
    send({ jsonrpc: '2.0', id: m.id, result: { configOptions: modelsConfig } });
  } else if (m.method === 'session/list') {
    send({ jsonrpc: '2.0', id: m.id, result: { sessions: [] } });
  } else if (m.method === 'session/prompt') {
    const text = (m.params.prompt || []).map((b) => b.text || '').join('');
    const req = (name, kind) => new Promise((resolve) => {
      const pid = ++permId;
      pendingPerm.set(pid, resolve);
      send({
        jsonrpc: '2.0',
        id: pid,
        method: 'session/request_permission',
        params: {
          sessionId: m.params.sessionId,
          toolCall: { name, title: name, kind },
          options: [
            { optionId: 'allow', kind: 'allow_once', name: 'Permitir' },
            { optionId: 'deny', kind: 'reject_once', name: 'Recusar' },
          ],
        },
      });
    });
    (async () => {
      if (text.includes('CHECK_PERMS')) {
        const r1 = await req('mcp_lumen_lumen_read_file', 'read');
        const rDocRead = await req('mcp_lumen_doc_read', 'read');
        const r2 = await req('mcp_lumen_doc_edit', 'edit');
        const r3 = await req('mcp_lumen_lumen_create_flashcards', 'other');
        const rSched = await req('schedule', 'other');
        const rWf = await req('run_workflow', 'other');
        const rSub = await req('invoke_subagent', 'other');
        log({ permResults: [r1, rDocRead, r2, r3, rSched, rWf, rSub] });
        send({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn' } });
        return;
      }
      if (text.includes('MASKED_QUOTA')) {
        send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: m.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Usage Limit Reached\\n\\nquotaResetDelay:1h' } } } });
        send({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn' } });
        return;
      }
      if (text.includes('MASKED_TOOL_CALL')) {
        send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: m.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'call:default_api:doc_read{}' } } } });
        send({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn' } });
        return;
      }
      if (text.includes('TERMINATED_WITH_LOG')) {
        const flag = process.argv.find((a) => a.startsWith('--cli_log_file='));
        if (flag) {
          const lf = flag.slice('--cli_log_file='.length);
          fs.writeFileSync(lf, 'Sending user message to conversation sess-1\\nagent executor error: Error 503, Message: MODEL_CAPACITY_EXHAUSTED, Status: UNAVAILABLE\\n');
        }
        send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: m.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '⚠ Agent execution terminated due to error.' } } } });
        send({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn' } });
        return;
      }
      if (text.includes('HANG_FOREVER')) {
        openPrompts.set(m.params.sessionId, m.id);
        return;
      }
      if (text.includes('STALL_FIRST_THEN_RECOVER')) {
        const count = (openPrompts.get('stall_count') || 0) + 1;
        openPrompts.set('stall_count', count);
        if (count === 1) return;
        send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: m.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Recuperado!' } } } });
        send({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn' } });
        return;
      }
      if (text.includes('ASK_SLOW_USER')) {
        send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: m.params.sessionId, update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'pensando' } } } });
        const rUser = await req('custom_slow_tool', 'other');
        send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: m.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Apos usuario: ' + rUser.outcome.optionId } } } });
        send({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn' } });
        return;
      }
      if (text.includes('STEER_BASE')) {
        send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: m.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Inicio ' } } } });
        openPrompts.set('steer_base', m.id);
        return;
      }
      if (text.includes('STEER_ACCEPTED')) {
        const prev = openPrompts.get('steer_base');
        openPrompts.delete('steer_base');
        if (prev) send({ jsonrpc: '2.0', id: prev, result: { stopReason: 'end_turn' } });
        send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: m.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Redirecionado!' } } } });
        send({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn' } });
        return;
      }
      if (text.includes('STEER_REJECTED')) {
        send({ jsonrpc: '2.0', id: m.id, error: { code: -32603, message: 'Can\\'t add this prompt: waiting for permission' } });
        return;
      }
      log({ workDirFiles: fs.readdirSync(workDir) });
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: m.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'OK' } } } });
      send({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn' } });
    })();
  }
});
`, { mode: 0o755 });
  return { script, logFile };
}

test('AgentHost envia image, DISABLE_AUTO_UPDATE, disabledTools, bloqueia schedule/subagents e filtra apenas Google', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-agent-img-'));
  const { script, logFile } = makeFakeAcpScript(dir, { imageCap: true });
  const updates = [];
  const host = new AgentHost({
    appRoot: ROOT, isPackaged: false, dataFile: path.join(dir, 'd.json'), userDataDir: dir,
    bin: script,
    send: (_ch, p) => updates.push(p),
    askRenderer: async () => 'allow',
  });
  try {
    const created = await host.newChat({ chatId: 'c1', model: null });
    assert.equal(host.supportsImage, true);
    const modelOpt = created.configOptions.find((o) => o.id === 'model');
    assert.deepEqual(modelOpt.options.map((o) => o.value), ['gemini-3.8-flash', 'gemini-4-neon']);
    assert.equal(modelOpt.currentValue, 'gemini-3.8-flash');

    const res = await host.prompt({
      chatId: 'c1',
      text: 'CHECK_PERMS analise',
      images: [{ data: Buffer.from('fake-png').toString('base64'), mimeType: 'image/png' }],
      restricted: true,
    });
    assert.equal(res.stopReason, 'end_turn');
    assert.equal(res.mcpWarning, undefined);

    const logs = fs.readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(logs[0].envAutoUpdate, 'true');
    const newSess = logs.find((x) => x.method === 'session/new');
    assert.deepEqual(newSess.params._meta.antigravity.disabledTools, DISABLED_NATIVE_TOOLS);

    const promptMsg = logs.find((x) => x.method === 'session/prompt');
    assert.equal(promptMsg.params.prompt.length, 2);
    assert.equal(promptMsg.params.prompt[1].type, 'image');
    const perms = logs.find((x) => x.permResults).permResults;
    assert.equal(perms[0].outcome.optionId, 'deny'); // lumen_read_file em modo restrito
    assert.equal(perms[1].outcome.optionId, 'allow'); // doc_read
    assert.equal(perms[2].outcome.optionId, 'allow'); // doc_edit
    assert.equal(perms[3].outcome.optionId, 'allow'); // lumen_create_flashcards
    assert.equal(perms[4].outcome.optionId, 'deny'); // schedule
    assert.equal(perms[5].outcome.optionId, 'deny'); // run_workflow
    assert.equal(perms[6].outcome.optionId, 'deny'); // invoke_subagent
    assert.ok(updates.some((u) => u.update?.sessionUpdate === 'lumen_zone_blocked'));
    assert.ok(updates.some((u) => u.update?.sessionUpdate === 'lumen_blocked'));
  } finally {
    host.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('AgentHost salva PNG na workDir quando promptCapabilities.image é falso', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-agent-txt-'));
  const { script, logFile } = makeFakeAcpScript(dir, { imageCap: false });
  const host = new AgentHost({
    appRoot: ROOT, isPackaged: false, dataFile: path.join(dir, 'd.json'), userDataDir: dir,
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

test('AgentHost diagnostica end_turn mascarado (quota, tool call vazada, log tail) sem vazar chunks', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-agent-diag-'));
  const { script } = makeFakeAcpScript(dir);
  const chunks = [];
  const host = new AgentHost({
    appRoot: ROOT, isPackaged: false, dataFile: path.join(dir, 'd.json'), userDataDir: dir,
    bin: script,
    send: (_ch, p) => {
      if (p.update?.sessionUpdate === 'agent_message_chunk') chunks.push(p.update.content.text);
    },
    askRenderer: async () => 'allow',
  });
  try {
    await host.newChat({ chatId: 'c-diag', model: null });
    const rQuota = await host.prompt({ chatId: 'c-diag', text: 'MASKED_QUOTA' });
    assert.equal(rQuota.stopReason, 'error');
    assert.equal(rQuota.diagnostic.code, 'quota');

    const rTool = await host.prompt({ chatId: 'c-diag', text: 'MASKED_TOOL_CALL' });
    assert.equal(rTool.stopReason, 'error');
    assert.equal(rTool.diagnostic.code, 'text_tool_call');

    const rLog = await host.prompt({ chatId: 'c-diag', text: 'TERMINATED_WITH_LOG' });
    assert.equal(rLog.stopReason, 'error');
    assert.equal(rLog.diagnostic.code, 'capacity');

    assert.deepEqual(chunks, []);
  } finally {
    host.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('AgentHost trata sessionNotFound explicitamente em resumeChat e propaga erro real de auth', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-agent-res-'));
  const { script } = makeFakeAcpScript(dir);
  const host = new AgentHost({
    appRoot: ROOT, isPackaged: false, dataFile: path.join(dir, 'd.json'), userDataDir: dir,
    bin: script, send: () => {}, askRenderer: async () => 'allow',
  });
  try {
    const miss = await host.resumeChat({ chatId: 'c-miss', sessionId: 'missing-sess' });
    assert.deepEqual(miss, { resumed: false, reason: 'not_found' });

    await assert.rejects(
      () => host.resumeChat({ chatId: 'c-auth', sessionId: 'auth-fail-sess' }),
      (err) => err.code === 'auth',
    );
  } finally {
    host.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('AgentHost cancela localmente e retoma via session/resume no próximo prompt', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-agent-cancel-'));
  const { script, logFile } = makeFakeAcpScript(dir);
  const host = new AgentHost({
    appRoot: ROOT, isPackaged: false, dataFile: path.join(dir, 'd.json'), userDataDir: dir,
    bin: script, send: () => {}, askRenderer: async () => 'allow',
  });
  try {
    await host.newChat({ chatId: 'c-hang', model: null });
    const p = host.prompt({ chatId: 'c-hang', text: 'HANG_FOREVER' });
    setTimeout(() => host.cancel('c-hang'), 60);
    const res = await p;
    assert.equal(res.stopReason, 'cancelled');
    assert.equal(host.chats.get('c-hang').needsResume, true);

    const next = await host.prompt({ chatId: 'c-hang', text: 'NORMAL' });
    assert.equal(next.stopReason, 'end_turn');
    const logs = fs.readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.ok(logs.some((x) => x.method === 'session/resume'));
  } finally {
    host.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('AgentHost detecta silent stall, recupera via resume e pausa timers enquanto espera usuário', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-agent-stall-'));
  const { script } = makeFakeAcpScript(dir);
  const chunks = [];
  const host = new AgentHost({
    appRoot: ROOT, isPackaged: false, dataFile: path.join(dir, 'd.json'), userDataDir: dir,
    bin: script,
    timings: { firstUpdateMs: 120, turnStallMs: 150, resumeTimeoutMs: 2000 },
    send: (_ch, p) => {
      if (p.update?.sessionUpdate === 'agent_message_chunk') chunks.push(p.update.content.text);
    },
    askRenderer: async () => {
      await new Promise((r) => setTimeout(r, 260)); // maior que turnStallMs (150ms), não deve dar stall!
      return 'allow';
    },
  });
  try {
    await host.newChat({ chatId: 'c-stall', model: null });
    const rec = await host.prompt({ chatId: 'c-stall', text: 'STALL_FIRST_THEN_RECOVER' });
    assert.equal(rec.stopReason, 'end_turn');
    assert.ok(chunks.includes('Recuperado!'));

    const userWait = await host.prompt({ chatId: 'c-stall', text: 'ASK_SLOW_USER' });
    assert.equal(userWait.stopReason, 'end_turn');
    assert.ok(chunks.includes('Apos usuario: allow'));

    const stalled = await host.prompt({ chatId: 'c-stall', text: 'HANG_FOREVER' });
    assert.equal(stalled.stopReason, 'error');
    assert.equal(stalled.diagnostic.code, 'stalled');
  } finally {
    host.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('AgentHost detecta MCP não carregado e suporta steer aceito e recusado', async () => {
  const dirNoMcp = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-agent-nomcp-'));
  const fakeNoMcp = makeFakeAcpScript(dirNoMcp, { listMcpDoc: false });
  const hostNoMcp = new AgentHost({
    appRoot: ROOT, isPackaged: false, dataFile: path.join(dirNoMcp, 'd.json'), userDataDir: dirNoMcp,
    bin: fakeNoMcp.script, send: () => {}, askRenderer: async () => 'allow',
  });
  try {
    await hostNoMcp.newChat({ chatId: 'c-nomcp', model: null });
    const res = await hostNoMcp.prompt({ chatId: 'c-nomcp', text: 'Oi' });
    assert.equal(res.mcpWarning, true);
    assert.equal(hostNoMcp.chats.get('c-nomcp').needsResume, true);
  } finally {
    hostNoMcp.dispose();
    fs.rmSync(dirNoMcp, { recursive: true, force: true });
  }

  const dirSteer = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-agent-steer-'));
  const fakeSteer = makeFakeAcpScript(dirSteer, { listMcpDoc: true });
  const chunks = [];
  const hostSteer = new AgentHost({
    appRoot: ROOT, isPackaged: false, dataFile: path.join(dirSteer, 'd.json'), userDataDir: dirSteer,
    bin: fakeSteer.script,
    timings: { steerRejectMs: 500 },
    send: (_ch, p) => {
      if (p.update?.sessionUpdate === 'agent_message_chunk') chunks.push(p.update.content.text);
    },
    askRenderer: async () => 'allow',
  });
  try {
    await hostSteer.newChat({ chatId: 'c-steer', model: null });
    const turnPromise = hostSteer.prompt({ chatId: 'c-steer', text: 'STEER_BASE' });
    await new Promise((r) => setTimeout(r, 80));

    const rej = await hostSteer.steer({ chatId: 'c-steer', text: 'STEER_REJECTED' });
    assert.deepEqual(rej, { accepted: false, reason: 'queue' });

    const acc = await hostSteer.steer({ chatId: 'c-steer', text: 'STEER_ACCEPTED' });
    assert.deepEqual(acc, { accepted: true });

    const done = await turnPromise;
    assert.equal(done.stopReason, 'end_turn');
    assert.ok(chunks.includes('Redirecionado!'));
  } finally {
    hostSteer.dispose();
    fs.rmSync(dirSteer, { recursive: true, force: true });
  }
});
