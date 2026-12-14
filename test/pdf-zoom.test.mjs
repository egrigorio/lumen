import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('CSS do PDF isola .pdfViewer .page de .page global e border-box para não distorcer no zoom', () => {
  const css = fs.readFileSync(path.join(root, 'renderer/styles/app.css'), 'utf8');
  const ruleMatch = css.match(/\.pdfViewer\s+\.page\s*\{([^}]+)\}/);
  assert.ok(ruleMatch, 'esperado bloco .pdfViewer .page em renderer/styles/app.css');
  const body = ruleMatch[1];
  assert.match(body, /box-sizing\s*:\s*content-box/, 'deve restaurar box-sizing: content-box');
  assert.match(body, /max-width\s*:\s*none/, 'deve remover max-width herdado de .page');
  assert.match(body, /padding\s*:\s*0/, 'deve zerar padding herdado de .page');
});

test('pdf.js interrompe propagação dos atalhos de zoom para evitar zoom duplo', () => {
  const src = fs.readFileSync(path.join(root, 'renderer/js/pdf.js'), 'utf8');
  const keydownBlock = src.match(/layout\.addEventListener\('keydown'[\s\S]*?\}\);/);
  assert.ok(keydownBlock, 'esperado listener keydown em layout');
  const stopCount = (keydownBlock[0].match(/e\.stopPropagation\(\)/g) || []).length;
  assert.equal(stopCount, 3, 'os 3 atalhos (zoom in, zoom out, reset) devem chamar e.stopPropagation()');
});
