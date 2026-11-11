import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const zip = require('../main/zip.js');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-zip-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const contents = {
  'a.txt': 'olá mundo',
  'sub/b.md': '# Título\n\nTexto de teste.\n',
  'sub/deep/c.json': '{"ok":true,"n":1}',
  '.DS_Store': 'junk',
  '__MACOSX/._a.txt': 'junk',
};

const srcDir = path.join(tmp, 'src');
for (const [rel, text] of Object.entries(contents)) {
  const full = path.join(srcDir, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, text);
}

const fixture = path.join(tmp, 'fixture.zip');
execFileSync('zip', ['-r', '-X', fixture, 'a.txt', 'sub', '.DS_Store', '__MACOSX'], { cwd: srcDir });

const corrupt = path.join(tmp, 'corrupt.zip');
fs.writeFileSync(corrupt, crypto.randomBytes(4096));

test('listEntries returns names, dir flags and sizes, skipping junk, sorted', async () => {
  const { entries, truncated } = await zip.listEntries(fixture);
  assert.equal(truncated, false);
  assert.deepEqual(entries.map((e) => e.name), [
    'a.txt',
    'sub/',
    'sub/b.md',
    'sub/deep/',
    'sub/deep/c.json',
  ]);
  assert.deepEqual(entries.filter((e) => e.dir).map((e) => e.name), ['sub/', 'sub/deep/']);
  const a = entries.find((e) => e.name === 'a.txt');
  assert.equal(a.size, Buffer.byteLength(contents['a.txt']));
  assert.ok(a.compressedSize > 0);
  const b = entries.find((e) => e.name === 'sub/b.md');
  assert.equal(b.size, Buffer.byteLength(contents['sub/b.md']));
});

test('listEntries respects limit and sets truncated', async () => {
  const short = await zip.listEntries(fixture, { limit: 2 });
  assert.equal(short.entries.length, 2);
  assert.equal(short.truncated, true);

  const exact = await zip.listEntries(fixture, { limit: 5 });
  assert.equal(exact.entries.length, 5);
  assert.equal(exact.truncated, false);
});

test('openEntry streams the entry content', async () => {
  const { stream, size } = await zip.openEntry(fixture, 'sub/b.md');
  assert.equal(size, Buffer.byteLength(contents['sub/b.md']));
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  assert.equal(Buffer.concat(chunks).toString('utf8'), contents['sub/b.md']);
});

test('readEntryText returns full UTF-8 text', async () => {
  const result = await zip.readEntryText(fixture, 'a.txt');
  assert.equal(result.text, 'olá mundo');
  assert.equal(result.truncated, false);
  assert.equal(result.size, Buffer.byteLength('olá mundo'));
});

test('readEntryText truncates at maxBytes', async () => {
  const result = await zip.readEntryText(fixture, 'sub/deep/c.json', { maxBytes: 5 });
  assert.equal(result.truncated, true);
  assert.equal(result.text, '{"ok"');
  assert.equal(result.size, Buffer.byteLength(contents['sub/deep/c.json']));
});

test('readEntryText does not emit a broken UTF-8 character when truncated', async () => {
  // 'olá': 'o' (1 byte), 'l' (1 byte), 'á' (2 bytes). Cutting at 3 bytes splits 'á'.
  const result = await zip.readEntryText(fixture, 'a.txt', { maxBytes: 3 });
  assert.equal(result.truncated, true);
  assert.equal(result.text, 'ol');
});

test('openEntry rejects a missing entry', async () => {
  await assert.rejects(zip.openEntry(fixture, 'nao-existe.txt'), {
    message: 'Entrada não encontrada no zip.',
  });
});

test('openEntry rejects a directory entry', async () => {
  await assert.rejects(zip.openEntry(fixture, 'sub/'), {
    message: 'A entrada é uma pasta.',
  });
});

test('corrupt file rejects instead of hanging', async () => {
  await assert.rejects(zip.listEntries(corrupt), {
    message: 'Não foi possível ler o arquivo zip.',
  });
  await assert.rejects(zip.readEntryText(corrupt, 'a.txt'), {
    message: 'Não foi possível ler o arquivo zip.',
  });
});

test('names containing ".." are rejected by openEntry', async () => {
  await assert.rejects(zip.openEntry(fixture, '../etc/passwd'), {
    message: 'Entrada inválida.',
  });
  await assert.rejects(zip.openEntry(fixture, 'sub/../a.txt'), {
    message: 'Entrada inválida.',
  });
});
