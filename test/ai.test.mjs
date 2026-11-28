import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const {
  AI,
  parseResult,
  parseOpenCodeOutput,
  resolveModel,
  resolveProvider,
  listOpenCodeModels,
} = createRequire(import.meta.url)('../main/ai.js');

const env = (o) => JSON.stringify({ conversation_id: 'x', status: 'SUCCESS', ...o });

test('agy: usa structured_output quando útil', () => {
  const r = parseResult('cards', env({ response: '', structured_output: { cards: [{ front: ' F ', back: 'B', topic: 't' }] } }));
  assert.deepStrictEqual(r, { cards: [{ front: 'F', back: 'B', topic: 't' }] });
});

test('agy: cai para o JSON da resposta quando structured_output vem vazio', () => {
  const r = parseResult('summary', env({ response: 'ok\n```json\n{"title":"T","markdown":"## A"}\n```', structured_output: { title: '', markdown: '' } }));
  assert.deepStrictEqual(r, { title: 'T', markdown: '## A' });
});

test('agy: status diferente de SUCCESS vira erro', () => {
  assert.throws(() => parseResult('quiz', env({ status: 'ERROR', response: 'falhou' })), /falhou/);
});

test('agy: quiz descarta perguntas com índice inválido', () => {
  const qs = [{ q: 'a', options: ['1', '2'], answer: 1 }, { q: 'b', options: ['1', '2'], answer: 5 }];
  assert.strictEqual(parseResult('quiz', env({ structured_output: { title: 'Q', questions: qs } })).questions.length, 1);
});

test('agy: modelos antigos são mapeados', () => {
  assert.strictEqual(resolveModel('haiku'), resolveModel('fast'));
  assert.strictEqual(resolveModel('sonnet'), resolveModel('quality'));
  assert.strictEqual(resolveModel('gpt-oss-120b-medium'), 'gpt-oss-120b-medium');
});

test('agy: pedido livre devolve título e Markdown', () => {
  const r = parseResult('ask', env({ structured_output: { title: 'TCP x UDP', markdown: '| a | b |' } }));
  assert.deepStrictEqual(r, { title: 'TCP x UDP', markdown: '| a | b |' });
  assert.throws(() => parseResult('ask', env({ structured_output: { title: 'x', markdown: '' }, response: '' })), /resposta/);
});

test('resolveProvider: seleciona agy/claude/opencode conforme preferência e disponibilidade', () => {
  assert.strictEqual(resolveProvider('auto', { agyBin: '/bin/agy', claudeBin: '/bin/claude', opencodeBin: '/bin/opencode' }), 'agy');
  assert.strictEqual(resolveProvider('auto', { agyBin: null, claudeBin: '/bin/claude', opencodeBin: '/bin/opencode' }), 'claude');
  assert.strictEqual(resolveProvider('auto', { agyBin: null, claudeBin: null, opencodeBin: '/bin/opencode' }), 'opencode');
  assert.strictEqual(resolveProvider('claude', { agyBin: '/bin/agy', claudeBin: '/bin/claude', opencodeBin: '/bin/opencode' }), 'claude');
  assert.strictEqual(resolveProvider('claude', { agyBin: '/bin/agy', claudeBin: null, opencodeBin: '/bin/opencode' }), null);
  assert.strictEqual(resolveProvider('opencode', { agyBin: '/bin/agy', claudeBin: '/bin/claude', opencodeBin: '/bin/opencode' }), 'opencode');
  assert.strictEqual(resolveProvider('opencode', { agyBin: '/bin/agy', claudeBin: '/bin/claude', opencodeBin: null }), null);
  assert.strictEqual(resolveProvider('agy', { agyBin: null, claudeBin: '/bin/claude', opencodeBin: '/bin/opencode' }), null);
});

test('opencode: resolveModel preserva provider/model e ignora presets do agy', () => {
  assert.strictEqual(resolveModel('opencode/big-pickle', 'opencode'), 'opencode/big-pickle');
  assert.strictEqual(resolveModel('fast', 'opencode'), null);
  assert.strictEqual(resolveModel('quality', 'opencode'), null);
  assert.strictEqual(resolveModel('', 'opencode'), null);
});

test('opencode: parseOpenCodeOutput junta eventos text e propaga error', () => {
  const ndjson = [
    JSON.stringify({ type: 'step_start', part: { type: 'step-start' } }),
    JSON.stringify({ type: 'text', part: { type: 'text', text: '{"title":"Resumo",' } }),
    JSON.stringify({ type: 'text', part: { type: 'text', text: '"markdown":"## Conteúdo"}' } }),
    JSON.stringify({ type: 'step_finish', part: { type: 'step-finish', reason: 'stop' } }),
  ].join('\n');
  assert.strictEqual(parseOpenCodeOutput(ndjson), '{"title":"Resumo","markdown":"## Conteúdo"}');

  const errNdjson = JSON.stringify({ type: 'error', error: { message: 'rate limit atingido' } });
  assert.throws(() => parseOpenCodeOutput(errNdjson), /rate limit atingido/);
});

test('opencode: AI.generate executa opencode run, lista modelos e anexa arquivo binário com -f', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-opencode-test-'));
  const logFile = path.join(dir, 'calls.jsonl');
  const fakeBin = path.join(dir, 'opencode.js');
  fs.writeFileSync(fakeBin, `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(args) + '\\n');
if (args[0] === 'models') {
  console.log('opencode/big-pickle\\nopencode/deepseek-v4.1-flash-free\\n');
  process.exit(0);
}
if (args[0] === 'run') {
  const hasFile = args.includes('-f');
  const payload = hasFile
    ? { title: 'Resumo PDF', markdown: '## Pontos principais\\n- Item 1' }
    : { cards: [{ front: 'O que é TCP?', back: 'Protocolo orientado a conexão.', topic: 'Redes' }] };
  console.log(JSON.stringify({ type: 'step_start' }));
  console.log(JSON.stringify({ type: 'text', part: { type: 'text', text: JSON.stringify(payload) } }));
  console.log(JSON.stringify({ type: 'step_finish' }));
  process.exit(0);
}
process.exit(1);
`, { mode: 0o755 });

  try {
    const models = await listOpenCodeModels(fakeBin);
    assert.deepStrictEqual(models, ['opencode/big-pickle', 'opencode/deepseek-v4.1-flash-free']);

    const ai = new AI({ agyBin: null, opencodeBin: fakeBin });
    const status = ai.status('opencode');
    assert.strictEqual(status.available, true);
    assert.strictEqual(status.provider, 'opencode');
    assert.strictEqual(status.providers.opencode, true);

    const mdPath = path.join(dir, 'aula.md');
    fs.writeFileSync(mdPath, '# Redes\nTCP garante entrega ordenada.\n');
    const cardsRes = await ai.generate({
      id: 'job-1',
      kind: 'cards',
      absPath: mdPath,
      count: 5,
      model: 'opencode/big-pickle',
      provider: 'opencode',
    });
    assert.deepStrictEqual(cardsRes, {
      cards: [{ front: 'O que é TCP?', back: 'Protocolo orientado a conexão.', topic: 'Redes' }],
    });

    const pdfPath = path.join(dir, 'slides.pdf');
    fs.writeFileSync(pdfPath, '%PDF-1.4 fake');
    const summaryRes = await ai.generate({
      id: 'job-2',
      kind: 'summary',
      absPath: pdfPath,
      model: '',
      provider: 'opencode',
    });
    assert.deepStrictEqual(summaryRes, { title: 'Resumo PDF', markdown: '## Pontos principais\n- Item 1' });

    const calls = fs.readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const cardsCall = calls[1];
    assert.strictEqual(cardsCall[0], 'run');
    assert.ok(cardsCall.includes('--format') && cardsCall.includes('json'));
    assert.ok(cardsCall.includes('-m') && cardsCall.includes('opencode/big-pickle'));
    assert.ok(!cardsCall.includes('-f'));

    const pdfCall = calls[2];
    assert.strictEqual(pdfCall[0], 'run');
    assert.ok(!pdfCall.includes('-m'));
    assert.ok(pdfCall.includes('-f'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
