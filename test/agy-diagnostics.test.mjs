import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  isGoogleModel,
  filterGoogleConfigOptions,
  isMinVersion,
  extractSdkFailedSession,
  createStderrRing,
  isSessionNotFound,
  readLastPromptLog,
  extractAccountLink,
  extractResetDelay,
  classifyFailure,
  createTurnTracker,
} = require('../main/agy-diagnostics.js');

test('isGoogleModel e filterGoogleConfigOptions mantêm apenas modelos Google', () => {
  assert.equal(isGoogleModel('gemini-3.8-flash'), true);
  assert.equal(isGoogleModel('gemini-4-neon-medium'), true);
  assert.equal(isGoogleModel('google/gemini-3.8-flash'), true);
  assert.equal(isGoogleModel('claude-sonnet-5-5'), false);
  assert.equal(isGoogleModel('gpt-oss-120b-medium'), false);

  const opts = [
    {
      id: 'model',
      currentValue: 'claude-sonnet-5-5',
      options: [
        { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
        { value: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash' },
        { value: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' },
        { value: 'gpt-oss-120b-medium', name: 'GPT-OSS 120B' },
      ],
    },
    { id: 'thought_level', currentValue: 'high', options: [{ value: 'low', name: 'Low' }] },
  ];

  const filtered = filterGoogleConfigOptions(opts);
  assert.deepEqual(
    filtered[0].options.map((o) => o.value),
    ['gemini-4-neon', 'gemini-3.8-flash'],
  );
  assert.equal(filtered[0].currentValue, 'gemini-3.8-flash');
  // Não muta entrada original.
  assert.equal(opts[0].options.length, 4);
  assert.equal(filtered[1].currentValue, 'high');
});

test('isMinVersion compara versões semânticas', () => {
  assert.equal(isMinVersion('1.5.19', '1.5.0'), true);
  assert.equal(isMinVersion('1.5.0', '1.5.0'), true);
  assert.equal(isMinVersion('1.4.99', '1.5.0'), false);
  assert.equal(isMinVersion(null, '1.5.0'), false);
});

test('createStderrRing limita linhas, trunca e detecta falha SDK e crash', () => {
  const seen = [];
  const ring = createStderrRing({ maxLines: 3, maxLineChars: 100, onLine: (l) => seen.push(l) });
  ring.push('linha 1\nlinha 2\n');
  ring.push('Antigravity SDK error processing prompt for session sess-abc\n');
  ring.push('F1128 13:00:00.000 10 main.go:1] fatal crash');
  ring.flush();

  assert.equal(ring.lines().length, 3);
  assert.match(ring.lastCrash(), /^F1128/);
  assert.equal(extractSdkFailedSession(seen[2]), 'sess-abc');
});

test('isSessionNotFound reconhece códigos reais e nunca mascara auth ou rede', () => {
  const sid = '6e9d3f35-0a68-4398-982d-ab17e3482ce2';
  assert.equal(isSessionNotFound({ code: -32002, message: `Session not found: ${sid}` }, sid), true);
  assert.equal(isSessionNotFound({ code: -32602, message: `Session not found: ${sid}` }, sid), true);
  assert.equal(isSessionNotFound({ code: -32603, message: `Failed to read session ${sid}; retry, or load it` }, sid), true);
  assert.equal(isSessionNotFound({ code: -32603, message: 'Internal error', data: { details: `Session not found: ${sid}` } }, sid), true);

  assert.equal(isSessionNotFound({ code: -32000, message: 'You are not logged into Antigravity.' }, sid), false);
  assert.equal(isSessionNotFound({ code: -32603, message: 'Authentication required' }, sid), false);
  assert.equal(isSessionNotFound({ code: -32603, message: 'ECONNREFUSED 127.0.0.1' }, sid), false);
});

test('readLastPromptLog e extractAccountLink extraem erro e URL de verificação do log', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-log-'));
  const logFile = path.join(dir, 'agy.log');
  try {
    fs.writeFileSync(
      logFile,
      [
        'Sending user message to conversation sess-old',
        'agent executor error: older error',
        'Sending user message to conversation sess-cur',
        'I1128 13:00:00 VALIDATION_REQUIRED url="https:\\/\\/accounts.google.com\\/signin\\/continue?s=1\\u0026auth=ok"',
        'E1128 13:00:01 agent executor error: Error 403, Message: Verify your account, Status: PERMISSION_DENIED',
      ].join('\n'),
    );
    const tail = readLastPromptLog(logFile, 'sess-cur');
    assert.ok(tail.includes('sess-cur'));
    assert.ok(!tail.includes('sess-old'));
    assert.equal(extractAccountLink('Verification Required', tail), 'https://accounts.google.com/signin/continue?s=1&auth=ok');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('classifyFailure classifica 429, 503, quota, auth e MCP load failure em pt-BR', () => {
  assert.equal(extractResetDelay('quotaResetDelay:2h15m0s'), '2h 15min');

  const q = classifyFailure({ text: 'Usage Limit Reached\n\nquotaResetDelay:1h30m' });
  assert.equal(q.code, 'quota');
  assert.match(q.message, /limite de uso/i);
  assert.match(q.message, /1h 30min/);

  const c503 = classifyFailure({ text: 'Error 503, MODEL_CAPACITY_EXHAUSTED: No capacity available for model' });
  assert.equal(c503.code, 'capacity');
  assert.equal(c503.recoverable, true);

  const c429 = classifyFailure({ text: 'HTTP 429 RESOURCE_EXHAUSTED retryDelay:45s' });
  assert.equal(c429.code, 'rate_limit');
  assert.match(c429.message, /45s/);

  const auth = classifyFailure({ rpcError: { code: -32000, message: 'You are not logged into Antigravity.' } });
  assert.equal(auth.code, 'auth');
  assert.doesNotMatch(auth.message, /Terminal/i);

  const mcp = classifyFailure({ text: "⚠ The MCP server 'lumen_doc' failed to initialize: socket closed. Fix the MCP server" });
  assert.equal(mcp.code, 'mcp_load');
  assert.match(mcp.message, /lumen_doc/);
});

test('createTurnTracker retém erros mascarados e tool calls vazadas, e libera markdown legítimo', () => {
  // 1) Usage Limit Reached mascarado como end_turn
  const t1 = createTurnTracker();
  assert.deepEqual(t1.ingestChunk('Usage Limit Reached\n\nWait 2h'), { emitText: '', statusNotice: null });
  const d1 = t1.finalize({ stopReason: 'end_turn' });
  assert.equal(d1.code, 'quota');
  assert.equal(d1.discardPartial, true);

  // 2) Retry notice seguido de recuperação normal
  const t2 = createTurnTracker();
  const r2a = t2.ingestChunk('\n⚠ API error (attempt 1): 503');
  assert.equal(r2a.emitText, '');
  assert.match(r2a.statusNotice, /tentativa 1/);
  const r2b = t2.ingestChunk('Resposta normal.');
  assert.equal(r2b.emitText, 'Resposta normal.');
  assert.equal(r2b.statusNotice, '');
  assert.equal(t2.finalize({ stopReason: 'end_turn' }), null);

  // 3) Tool call vazada em texto
  const t3 = createTurnTracker();
  assert.equal(t3.ingestChunk('call:default_api:').emitText, '');
  assert.equal(t3.ingestChunk('doc_read{}').emitText, '');
  const d3 = t3.finalize({ stopReason: 'end_turn' });
  assert.equal(d3.code, 'text_tool_call');
  assert.equal(d3.discardPartial, true);

  // 4) Bloco de código markdown normal que começa com ``` não é retido para sempre
  const t4 = createTurnTracker();
  assert.equal(t4.ingestChunk('```').emitText, '');
  assert.equal(t4.ingestChunk('js\nconst x = 1;\n```').emitText, '```js\nconst x = 1;\n```');
  assert.equal(t4.finalize({ stopReason: 'end_turn' }), null);

  // 5) Terminated genérico enriquecido pelo logTail
  const t5 = createTurnTracker();
  assert.equal(t5.ingestChunk('⚠ Agent execution terminated due to error.').emitText, '');
  const d5 = t5.finalize({
    stopReason: 'end_turn',
    logTail: 'agent executor error: Error 429, Message: quota exceeded, Status: RESOURCE_EXHAUSTED',
  });
  assert.equal(d5.code, 'rate_limit');
});
