import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  AI,
  parseResult,
  parseClaudeOutput,
  resolveModel,
  installOpenCode,
} = require('../main/ai.js');
const { AgentHost } = require('../main/agent.js');

const ROOT = path.resolve(import.meta.dirname, '..');

test('claude: resolveModel mapeia presets fast/quality/opus', () => {
  assert.equal(resolveModel('fast', 'claude'), 'haiku');
  assert.equal(resolveModel('haiku', 'claude'), 'haiku');
  assert.equal(resolveModel('quality', 'claude'), 'sonnet');
  assert.equal(resolveModel('sonnet', 'claude'), 'sonnet');
  assert.equal(resolveModel('opus', 'claude'), 'opus');
  assert.equal(resolveModel('claude-sonnet-4-5', 'claude'), 'claude-sonnet-4-5');
});

test('claude: parseClaudeOutput lê structured_output, fallback JSON e erro de autenticação', () => {
  const structured = JSON.stringify({
    type: 'result',
    is_error: false,
    structured_output: { cards: [{ front: ' O que é DNS? ', back: 'Sistema de nomes.', topic: 'Redes' }] },
    result: '',
  });
  const env1 = parseClaudeOutput(structured);
  assert.deepEqual(parseResult('cards', JSON.stringify(env1), 'claude'), {
    cards: [{ front: 'O que é DNS?', back: 'Sistema de nomes.', topic: 'Redes' }],
  });

  const textFallback = JSON.stringify({
    type: 'result',
    is_error: false,
    result: '```json\n{"title":"Resumo","markdown":"## Ponto 1"}\n```',
  });
  const env2 = parseClaudeOutput(textFallback);
  assert.deepEqual(parseResult('summary', JSON.stringify(env2), 'claude'), {
    title: 'Resumo',
    markdown: '## Ponto 1',
  });

  const authErr = JSON.stringify({
    type: 'result',
    is_error: true,
    result: 'Invalid API key · Please run /login',
  });
  assert.throws(() => parseClaudeOutput(authErr), /rode "claude" para entrar na sua conta/);
});

test('claude: AI.generate executa claude -p com --output-format json e --json-schema', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-claude-ai-'));
  const logFile = path.join(dir, 'args.jsonl');
  const fakeBin = path.join(dir, 'claude.js');
  fs.writeFileSync(fakeBin, `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(args) + '\\n');
console.log(JSON.stringify({
  type: 'result',
  is_error: false,
  structured_output: { cards: [{ front: 'Pergunta 1', back: 'Resposta 1', topic: 'Tema' }] },
}));
process.exit(0);
`, { mode: 0o755 });

  const vaultDir = path.join(dir, 'vault');
  fs.mkdirSync(vaultDir);
  const notePath = path.join(vaultDir, 'nota.md');
  fs.writeFileSync(notePath, '# Tema\n\nConteúdo de estudo.');

  try {
    const ai = new AI({
      agyBin: null,
      claudeBin: fakeBin,
      opencodeBin: null,
    });
    const st = ai.status('claude');
    assert.equal(st.available, true);
    assert.equal(st.provider, 'claude');
    assert.equal(st.providers.claude, true);

    const res = await ai.generate({ id: 'job-1', kind: 'cards', absPath: notePath, count: 5, provider: 'claude', model: 'fast' });
    assert.deepEqual(res, { cards: [{ front: 'Pergunta 1', back: 'Resposta 1', topic: 'Tema' }] });

    const logged = JSON.parse(fs.readFileSync(logFile, 'utf8').trim());
    assert.ok(logged.includes('-p'));
    assert.ok(logged.includes('--output-format'));
    assert.ok(logged.includes('json'));
    assert.ok(logged.includes('--json-schema'));
    assert.ok(logged.includes('--model'));
    assert.ok(logged.includes('haiku'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('claude: AgentHost faz streaming NDJSON, grava mcp-config, usa --resume e respeita modo restrito', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-claude-agent-'));
  const logFile = path.join(dir, 'calls.jsonl');
  const fakeBin = path.join(dir, 'claude.js');
  fs.writeFileSync(fakeBin, `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const mcpIdx = args.indexOf('--mcp-config');
const mcpCfg = mcpIdx >= 0 ? JSON.parse(fs.readFileSync(args[mcpIdx + 1], 'utf8')) : null;
fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ args, mcpCfg }) + '\\n');
console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'claude-sess-42' }));
console.log(JSON.stringify({
  type: 'assistant',
  session_id: 'claude-sess-42',
  message: { content: [{ type: 'text', text: 'Olá do Claude!' }] },
}));
console.log(JSON.stringify({
  type: 'result',
  is_error: false,
  session_id: 'claude-sess-42',
  result: 'Olá do Claude!',
}));
process.exit(0);
`, { mode: 0o755 });

  const updates = [];
  const host = new AgentHost({
    appRoot: ROOT,
    isPackaged: false,
    dataFile: path.join(dir, 'data.json'),
    bin: fakeBin,
    provider: 'claude',
    send: (_ch, ev) => updates.push(ev),
    askRenderer: async () => 'ok',
  });

  try {
    const chat = await host.newChat({ chatId: 'c1', scope: 'doc' });
    assert.equal(chat.provider, 'claude');
    assert.equal(chat.configOptions[0].id, 'model');

    await host.prompt({ chatId: 'c1', text: 'Primeira pergunta', restricted: true });
    await host.setConfig({ chatId: 'c1', configId: 'model', value: 'haiku' });
    await host.prompt({ chatId: 'c1', text: 'Segunda pergunta', restricted: false });

    const chunks = updates.filter((u) => u.update?.sessionUpdate === 'agent_message_chunk');
    assert.equal(chunks.length, 2);
    assert.equal(chunks[0].update.content.text, 'Olá do Claude!');

    const calls = fs.readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(calls.length, 2);
    assert.ok(calls[0].mcpCfg?.mcpServers?.lumen);
    assert.ok(calls[0].mcpCfg?.mcpServers?.lumen_doc);
    const disIdx = calls[0].args.indexOf('--disallowedTools');
    assert.ok(disIdx >= 0);
    assert.match(calls[0].args[disIdx + 1], /Read/);
    assert.ok(!calls[0].args.includes('--resume'));

    const resumeIdx = calls[1].args.indexOf('--resume');
    assert.ok(resumeIdx >= 0);
    assert.equal(calls[1].args[resumeIdx + 1], 'claude-sess-42');
    const modelIdx = calls[1].args.indexOf('--model');
    assert.ok(modelIdx >= 0);
    assert.equal(calls[1].args[modelIdx + 1], 'haiku');
  } finally {
    host.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('installOpenCode: pula se já instalado, tenta fallback e falha com mensagem clara', async () => {
  const already = await installOpenCode({
    findOpenCodeFn: () => '/usr/local/bin/opencode',
  });
  assert.deepEqual(already, { ok: true, alreadyInstalled: true, bin: '/usr/local/bin/opencode' });

  let found = null;
  const attempts = [];
  const fakeSpawn = (cmd, args) => {
    attempts.push([cmd, ...args]);
    const ee = new EventEmitter();
    ee.stdout = new EventEmitter();
    ee.stderr = new EventEmitter();
    process.nextTick(() => {
      if (attempts.length === 1) {
        ee.stderr.emit('data', 'curl failed');
        ee.emit('close', 1);
      } else {
        found = '/opt/homebrew/bin/opencode';
        ee.emit('close', 0);
      }
    });
    return ee;
  };
  const installed = await installOpenCode({
    platform: 'darwin',
    findOpenCodeFn: () => found,
    findBinFn: (name) => (name === 'brew' ? '/opt/homebrew/bin/brew' : null),
    spawnFn: fakeSpawn,
  });
  assert.equal(installed.ok, true);
  assert.equal(installed.bin, '/opt/homebrew/bin/opencode');
  assert.equal(attempts.length, 2);

  const failingSpawn = () => {
    const ee = new EventEmitter();
    ee.stdout = new EventEmitter();
    ee.stderr = new EventEmitter();
    process.nextTick(() => {
      ee.stderr.emit('data', 'network error');
      ee.emit('close', 1);
    });
    return ee;
  };
  await assert.rejects(
    () => installOpenCode({ platform: 'linux', findOpenCodeFn: () => null, spawnFn: failingSpawn }),
    /Não foi possível instalar o OpenCode automaticamente/,
  );
});
