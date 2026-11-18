import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { readDocx, writeDocx, nearestHighlight } = require('../main/docx.js');

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

test('ida e volta: estilos, listas, tabela, imagem e link', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-docx-'));
  const file = path.join(dir, 'a.docx');
  const model = { blocks: [
    { type: 'paragraph', style: 'h1', runs: [{ text: 'Capítulo 1' }] },
    { type: 'paragraph', align: 'center', runs: [
      { text: 'negrito', bold: true }, { text: ' e ' }, { text: 'itálico', italic: true },
      { text: ' cor', color: '#cc0000' }, { text: ' grande', size: 18, font: 'Georgia' },
      { text: ' realce', background: '#ffff00' }, { text: ' sub', underline: true, strike: true },
    ] },
    { type: 'paragraph', indent: 48, runs: [{ text: 'recuado' }, { type: 'break' }, { text: 'linha 2' }] },
    { type: 'paragraph', list: { kind: 'bullet', level: 0, id: 1 }, runs: [{ text: 'item A' }] },
    { type: 'paragraph', list: { kind: 'bullet', level: 1, id: 1 }, runs: [{ text: 'item A.1' }] },
    { type: 'paragraph', list: { kind: 'number', level: 0, id: 2 }, runs: [{ text: 'passo 1' }] },
    { type: 'paragraph', list: { kind: 'number', level: 0, id: 2 }, runs: [{ text: 'passo 2' }] },
    { type: 'table', rows: [
      { cells: [{ blocks: [{ type: 'paragraph', runs: [{ text: 'c1' }] }] }, { blocks: [{ type: 'paragraph', runs: [{ text: 'c2' }] }] }] },
    ] },
    { type: 'paragraph', runs: [{ text: 'site', link: 'https://example.com' }, { type: 'image', data: PNG, mime: 'image/png', width: 10, height: 10 }] },
  ] };
  await writeDocx(file, model, { backupDir: path.join(dir, 'bk') });
  const { html } = await readDocx(file);
  assert.match(html, /<h1>Capítulo 1<\/h1>/);
  assert.match(html, /<p style="text-align:center">/);
  assert.match(html, /<b>negrito<\/b>/);
  assert.match(html, /<i>itálico<\/i>/);
  assert.match(html, /color:#cc0000/);
  assert.match(html, /font-size:18pt/);
  assert.match(html, /Georgia/);
  assert.match(html, /background-color:#ffff00/);
  assert.match(html, /<s><u>|<u>.*<s>|<s>.*<u>/);
  assert.match(html, /margin-left:48px/);
  assert.match(html, /recuado<br>linha 2/);
  assert.match(html, /<ul><li>item A<ul><li>item A\.1<\/li><\/ul><\/li><\/ul>/);
  assert.match(html, /<ol><li>passo 1<\/li><li>passo 2<\/li><\/ol>/);
  assert.match(html, /<table><tbody><tr><td><p>c1<\/p><\/td><td><p>c2<\/p><\/td><\/tr><\/tbody><\/table>/);
  assert.match(html, /<a href="https:\/\/example.com">/);
  assert.match(html, /<img src="data:image\/png;base64,/);
  // Segunda gravação: a cópia de segurança só é feita uma vez (o arquivo não existia antes).
  await writeDocx(file, model, { backupDir: path.join(dir, 'bk') });
  assert.equal(fs.existsSync(path.join(dir, 'bk')), false);
});

test('cópia de segurança do original antes da primeira gravação', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-docx-'));
  const file = path.join(dir, 'orig.docx');
  await writeDocx(path.join(dir, 'seed.docx'), { blocks: [{ type: 'paragraph', runs: [{ text: 'original' }] }] });
  fs.copyFileSync(path.join(dir, 'seed.docx'), file);
  await writeDocx(file, { blocks: [{ type: 'paragraph', runs: [{ text: 'novo' }] }] }, { backupDir: path.join(dir, 'bk') });
  const backups = fs.readdirSync(path.join(dir, 'bk'));
  assert.equal(backups.length, 1);
  assert.match((await readDocx(path.join(dir, 'bk', backups[0]))).html, /original/);
  assert.match((await readDocx(file)).html, /novo/);
});

test('recusa extensões que não são .docx', async () => {
  await assert.rejects(writeDocx(path.join(os.tmpdir(), 'x.md'), { blocks: [] }), /docx/);
});

test('realce: cor mais próxima da paleta do Word', () => {
  assert.equal(nearestHighlight('#fff200'), 'yellow');
  assert.equal(nearestHighlight('#00fe00'), 'green');
  assert.equal(nearestHighlight('nada'), null);
});
