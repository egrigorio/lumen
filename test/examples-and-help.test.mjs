import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { seedExampleSpaces } = require('../main/examples.js');
const { answerOfflineHelp } = require('../main/help-agent.js');

test('seedExampleSpaces cria pastas de exemplo na primeira vez e não recria depois', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-examples-'));
  try {
    const data = { spaces: [], settings: { examplesSeeded: false } };
    const seeded = seedExampleSpaces({ userDataDir: dir, data });
    assert.equal(seeded, true);
    assert.equal(data.settings.examplesSeeded, true);
    assert.equal(data.spaces.length, 2);
    assert.equal(data.spaces[0].mode, 'study');
    assert.equal(data.spaces[0].isExample, true);
    assert.equal(data.spaces[1].mode, 'work');
    assert.equal(data.spaces[1].isExample, true);
    assert.equal(fs.existsSync(path.join(data.spaces[0].path, 'Algoritmos', 'Guia de Complexidade.md')), true);
    assert.equal(fs.existsSync(path.join(data.spaces[0].path, 'Algoritmos', 'lumen', 'revisao-algoritmos.flashcards.json')), true);
    assert.equal(fs.existsSync(path.join(data.spaces[1].path, 'Produto', 'Roadmap Q4.md')), true);

    // Usuário apaga as pastas de exemplo: não devem ser recriadas.
    data.spaces = [];
    const seededAgain = seedExampleSpaces({ userDataDir: dir, data });
    assert.equal(seededAgain, false);
    assert.equal(data.spaces.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('answerOfflineHelp responde dúvidas sobre o Lumen e recusa pedidos fora do escopo', () => {
  const ansTabs = answerOfflineHelp('Como faço para fixar uma aba temporária?');
  assert.match(ansTabs, /duplo clique/i);

  const ansExample = answerOfflineHelp('Posso apagar a pasta de exemplo?');
  assert.match(ansExample, /Remover do Lumen/i);

  const offTopic = answerOfflineHelp('Escreva um script Python para ordenar números.');
  assert.match(offTopic, /exclusivo para tirar dúvidas/i);
});
