import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { findBin, buildCliPath } = require('../main/ai.js');
const { brewFor } = require('../main/typst.js');
const { Vault } = require('../main/vault.js');

test('findBin resolve executáveis .exe/.cmd/.bat com delimitador ; no Windows', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-win-bin-'));
  try {
    const subA = path.join(dir, 'a');
    const subB = path.join(dir, 'b');
    fs.mkdirSync(subA);
    fs.mkdirSync(subB);
    const cmdFile = path.join(subB, 'opencode.cmd');
    const exeFile = path.join(subA, 'typst.exe');
    fs.writeFileSync(cmdFile, '@echo off\r\n');
    fs.writeFileSync(exeFile, 'MZ');

    const envPath = `${subA};${subB}`;
    assert.equal(findBin('opencode', [], { platform: 'win32', envPath }), cmdFile);
    assert.equal(findBin('typst', [], { platform: 'win32', envPath }), exeFile);
    assert.equal(findBin('inexistente', [], { platform: 'win32', envPath }), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('buildCliPath usa delimitador de PATH adequado à plataforma', () => {
  const winPath = buildCliPath('C:\\Tools\\opencode.exe', { platform: 'win32', envPath: 'C:\\Windows\\System32' });
  assert.ok(winPath.includes(';'));
  assert.ok(!winPath.includes('/opt/homebrew/bin'));

  const macPath = buildCliPath('/usr/local/bin/agy', { platform: 'darwin', envPath: '/usr/bin' });
  assert.ok(macPath.includes(':'));
  assert.ok(macPath.includes('/opt/homebrew/bin'));
});

test('Vault.resolve aceita separadores \\ ou / e bloqueia saída do vault', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-win-vault-'));
  try {
    const v = new Vault();
    v.configure({ root });
    v.watcher?.close();
    const expected = path.join(root, 'Cadeira', 'nota.md');
    assert.equal(v.resolve('Cadeira/nota.md'), expected);
    assert.equal(v.resolve('Cadeira\\nota.md'), expected);
    assert.equal(v.rel(expected), 'Cadeira/nota.md');
    assert.throws(() => v.resolve('../fora.md'), /outside the study folder/);
    assert.throws(() => v.resolve('..\\fora.md'), /outside the study folder/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('brewFor retorna null para caminhos fora do Homebrew', () => {
  assert.equal(brewFor('C:\\Users\\test\\.cargo\\bin\\typst.exe'), null);
  assert.equal(brewFor(null), null);
});
