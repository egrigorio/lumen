import test from 'node:test';
import assert from 'node:assert/strict';
import { diffLines, diffWords, sideBySideDiff } from '../renderer/js/lib/diff.js';

test('diffLines identifica linhas iguais, removidas e adicionadas', () => {
  const ops = diffLines('a\nb\nc', 'a\nx\ny\nc');
  assert.deepEqual(ops, [
    { type: 'eq', value: 'a' },
    { type: 'del', value: 'b' },
    { type: 'add', value: 'x' },
    { type: 'add', value: 'y' },
    { type: 'eq', value: 'c' },
  ]);
});

test('diffWords destaca apenas palavras alteradas', () => {
  const res = diffWords('O gato preto dormiu.', 'O gato branco dormiu!');
  assert.deepEqual(res.left, [
    { type: 'eq', text: 'O gato ' },
    { type: 'del', text: 'preto' },
    { type: 'eq', text: ' dormiu' },
    { type: 'del', text: '.' },
  ]);
  assert.deepEqual(res.right, [
    { type: 'eq', text: 'O gato ' },
    { type: 'add', text: 'branco' },
    { type: 'eq', text: ' dormiu' },
    { type: 'add', text: '!' },
  ]);
});

test('sideBySideDiff pareia alterações, conta estatísticas e colapsa contexto distante', () => {
  const before = ['1', '2', '3', '4', '5', '6', '7', '8'].join('\n');
  const after = ['1', '2', '3', '4 alterado', '5', '6', '7', '8', '9'].join('\n');
  const res = sideBySideDiff(before, after, { context: 1 });

  assert.equal(res.hasChanges, true);
  assert.deepEqual(res.stats, { added: 2, removed: 1 });

  const types = res.hunks.map((r) => r.type);
  assert.deepEqual(types, ['gap', 'eq', 'change', 'eq', 'gap', 'eq', 'add']);
  assert.equal(res.hunks[0].count, 2); // linhas 1 e 2 ocultas
  assert.equal(res.hunks[2].leftNum, 4);
  assert.equal(res.hunks[2].rightNum, 4);
  assert.ok(res.hunks[2].inline.right.some((s) => s.type === 'add' && s.text.includes('alterado')));
});

test('sideBySideDiff sem mudanças retorna hasChanges=false', () => {
  const res = sideBySideDiff('mesmo texto', 'mesmo texto');
  assert.equal(res.hasChanges, false);
  assert.deepEqual(res.stats, { added: 0, removed: 0 });
});
