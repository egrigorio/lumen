import test from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';

const { parseResult, resolveModel } = createRequire(import.meta.url)('../main/ai.js');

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

test('agy: mapeia apenas modelos Google e faz fallback para não-Google', () => {
  assert.strictEqual(resolveModel('haiku'), 'gemini-3.8-flash-medium');
  assert.strictEqual(resolveModel('fast'), 'gemini-3.8-flash-medium');
  assert.strictEqual(resolveModel('sonnet'), 'gemini-4-neon-medium');
  assert.strictEqual(resolveModel('quality'), 'gemini-4-neon-medium');
  assert.strictEqual(resolveModel('gemini-4-carbon-high'), 'gemini-4-carbon-high');
  assert.strictEqual(resolveModel('claude-sonnet-4-6'), 'gemini-3.8-flash-medium');
  assert.strictEqual(resolveModel('gpt-oss-120b-medium'), 'gemini-3.8-flash-medium');
});

test('agy: pedido livre devolve título e Markdown', () => {
  const r = parseResult('ask', env({ structured_output: { title: 'TCP x UDP', markdown: '| a | b |' } }));
  assert.deepStrictEqual(r, { title: 'TCP x UDP', markdown: '| a | b |' });
  assert.throws(() => parseResult('ask', env({ structured_output: { title: 'x', markdown: '' }, response: '' })), /resposta/);
});

test('agy: classifica erros de auth, 429 e 503 no parseResult', () => {
  assert.throws(
    () => parseResult('cards', 'Please sign in to continue'),
    (err) => err.code === 'auth',
  );
  assert.throws(
    () => parseResult('cards', env({ status: 'ERROR', error: 'Error 429 RESOURCE_EXHAUSTED' })),
    (err) => err.code === 'rate_limit',
  );
  assert.throws(
    () => parseResult('cards', env({ status: 'ERROR', error: 'MODEL_CAPACITY_EXHAUSTED (503)' })),
    (err) => err.code === 'capacity',
  );
});
