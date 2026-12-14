import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const { Vault } = createRequire(import.meta.url)('../main/vault.js');

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-rename-'));
  fs.mkdirSync(path.join(root, 'Cadeira'));
  for (const f of ['a.md', 'b.md', 'doc.pdf', 'Set.flashcards.json']) fs.writeFileSync(path.join(root, 'Cadeira', f), 'x');
  fs.writeFileSync(path.join(root, 'Cadeira', 'b.md'), 'conteudo-b');
  const v = new Vault();
  v.configure({ root });
  v.watcher?.close();
  return { root, v };
}

test('renomeia mantendo pasta e extensão', async () => {
  const { root, v } = setup();
  assert.equal(await v.renameFile('Cadeira/a.md', 'Novo nome'), 'Cadeira/Novo nome.md');
  assert.ok(fs.existsSync(path.join(root, 'Cadeira', 'Novo nome.md')));
  assert.ok(!fs.existsSync(path.join(root, 'Cadeira', 'a.md')));
  assert.equal(await v.renameFile('Cadeira/Set.flashcards.json', 'Outro'), 'Cadeira/Outro.flashcards.json');
});

test('nunca sobrescreve (nem trocando maiúsculas de outro arquivo)', async () => {
  const { root, v } = setup();
  await assert.rejects(v.renameFile('Cadeira/a.md', 'b'), /already exists/);
  await assert.rejects(v.renameFile('Cadeira/a.md', 'B'), /already exists/);
  assert.equal(fs.readFileSync(path.join(root, 'Cadeira', 'b.md'), 'utf8'), 'conteudo-b');
});

test('recusa nomes inválidos, caminhos fora do vault, ocultos e pastas', async () => {
  const { v } = setup();
  for (const bad of ['', '  ', 'a/b', '..', '../x', 'a:b', '.oculto', 'fim.', 'x\\y']) {
    await assert.rejects(v.renameFile('Cadeira/a.md', bad), undefined, `deveria recusar ${JSON.stringify(bad)}`);
  }
  await assert.rejects(v.renameFile('../fora.md', 'x'), /outside the study folder/);
  await assert.rejects(v.renameFile('Cadeira', 'x'), /Only files/);
  fs.writeFileSync(path.join(v.root, 'Cadeira', '.escondido'), '');
  await assert.rejects(v.renameFile('Cadeira/.escondido', 'x'), /cannot be renamed/);
});

test('trocar só maiúsculas é permitido e nome igual não faz nada', async () => {
  const { v } = setup();
  assert.equal(await v.renameFile('Cadeira/a.md', 'A'), 'Cadeira/A.md');
  assert.equal(await v.renameFile('Cadeira/b.md', 'b'), 'Cadeira/b.md');
});
