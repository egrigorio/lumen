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
    assert.equal(data.spaces.length, 1);
    assert.equal(data.spaces[0].mode, 'study');
    assert.equal(data.spaces[0].isExample, true);
    assert.equal(fs.existsSync(path.join(data.spaces[0].path, 'Algorithms', 'Complexity Guide.md')), true);
    assert.equal(fs.existsSync(path.join(data.spaces[0].path, 'Algorithms', 'lumen', 'algorithms-review.flashcards.json')), true);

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
  const ansTabs = answerOfflineHelp('How do I pin a temporary tab?');
  assert.match(ansTabs, /double-click/i);

  const ansExample = answerOfflineHelp('Can I delete the example folder?');
  assert.match(ansExample, /Remove from Lumen/i);

  const offTopic = answerOfflineHelp('Write a Python script to sort numbers.');
  assert.match(offTopic, /exclusively for questions about/i);
});
