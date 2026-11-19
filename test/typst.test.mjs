import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const { classifyError } = createRequire(import.meta.url)('../main/typst.js');

test('versão antiga do Typst exigida por pacote', () => {
  assert.deepEqual(classifyError('presentation.typ:1:8: error: package requires Typst 0.15.0 or newer (current version is 0.14.2)'),
    { kind: 'outdated', need: '0.15.0', current: '0.14.2' });
});
test('falha de rede ao baixar pacote', () => {
  assert.equal(classifyError('error: failed to download package (network failed: dns error)').kind, 'network');
});
test('arquivo ausente', () => {
  assert.equal(classifyError('a.typ:3:1: error: file not found (searched at img/x.png)').kind, 'file');
});
test('erro de sintaxe cai no padrão', () => {
  assert.equal(classifyError('bad.typ:2:9: error: unclosed delimiter').kind, 'syntax');
});
