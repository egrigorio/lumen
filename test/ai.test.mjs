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
