import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

import {
  MODES, MODE_LIST, getMode, modeHasFeature, normalizeSpacesData, shortenHomePath,
} from '../renderer/js/lib/modes.js';

const require = createRequire(import.meta.url);
const { Store } = require('../main/store.js');

test('MODES mantém Estudo ativo e Trabalho desativado em MODE_LIST', () => {
  assert.deepEqual(MODE_LIST.map((m) => m.id), ['study']);
  assert.equal(getMode('study').label, 'Estudo');
  assert.equal(getMode('study').enabled, true);
  assert.equal(getMode('work').label, 'Trabalho');
  assert.equal(getMode('work').enabled, false);
  assert.equal(getMode('desconhecido').id, 'study');

  assert.equal(modeHasFeature('study', 'review'), true);
  assert.equal(modeHasFeature('study', 'gamification'), true);
  assert.equal(modeHasFeature('study', 'studyStatus'), true);
  assert.equal(modeHasFeature('study', 'studyTimer'), true);

  assert.equal(modeHasFeature('work', 'review'), false);
  assert.equal(modeHasFeature('work', 'gamification'), false);
  assert.equal(modeHasFeature('work', 'studyStatus'), false);
  assert.equal(modeHasFeature('work', 'studyTimer'), false);
  assert.equal(modeHasFeature('work', 'studyFiles'), false);
  assert.equal(modeHasFeature('work', 'aiGenerateStudy'), false);
  assert.equal(MODES.work.folderLabel, 'Projetos');
});

test('normalizeSpacesData migra settings.vaultPath legado para espaço Estudo padrão', () => {
  const out = normalizeSpacesData({
    settings: { vaultPath: '/Users/enzo/Documentos/Faculdade' },
    cards: [{ id: 'c1' }],
  });
  assert.equal(out.spaces.length, 1);
  assert.equal(out.spaces[0].id, 'study-default');
  assert.equal(out.spaces[0].mode, 'study');
  assert.equal(out.spaces[0].name, 'Faculdade');
  assert.equal(out.spaces[0].path, '/Users/enzo/Documentos/Faculdade');
  assert.equal(out.activeSpaceId, 'study-default');
  assert.equal(out.settings.vaultPath, '/Users/enzo/Documentos/Faculdade');
  assert.deepEqual(out.cards, [{ id: 'c1' }]);
});

test('normalizeSpacesData retorna lista vazia sem vaultPath e limpa activeSpaceId órfão', () => {
  const empty = normalizeSpacesData({ settings: { vaultPath: null } });
  assert.deepEqual(empty.spaces, []);
  assert.equal(empty.activeSpaceId, null);

  const orphan = normalizeSpacesData({
    spaces: [{ id: 'w1', mode: 'work', name: 'Empresa', path: '/tmp/empresa' }],
    activeSpaceId: 'inexistente',
    settings: { vaultPath: '/tmp/outro' },
  });
  assert.equal(orphan.spaces.length, 1);
  assert.equal(orphan.activeSpaceId, null);
});

test('shortenHomePath abrevia /Users/<nome> para ~', () => {
  assert.equal(shortenHomePath('/Users/enzo/Documents/Projetos'), '~/Documents/Projetos');
  assert.equal(shortenHomePath('/Users/enzo'), '~');
  assert.equal(shortenHomePath('/tmp/work'), '/tmp/work');
  assert.equal(shortenHomePath(''), '');
});

test('Store.load migra lumen-data.json legado preservando dados existentes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-store-'));
  try {
    const legacy = {
      version: 1,
      settings: { vaultPath: '/tmp/MeuEstudo', dailyGoalXp: 100 },
      cards: [{ id: 'card-1', front: 'Q', back: 'A' }],
      days: { '2026-11-24': { xp: 30, seconds: 120 } },
      fileMeta: { 'Algoritmos/aula.md': { status: 'studying', confidence: 4 } },
    };
    fs.writeFileSync(path.join(dir, 'lumen-data.json'), JSON.stringify(legacy), 'utf8');

    const store = new Store(dir);
    const loaded = store.load();
    assert.equal(loaded.spaces.length, 1);
    assert.equal(loaded.spaces[0].id, 'study-default');
    assert.equal(loaded.spaces[0].mode, 'study');
    assert.equal(loaded.spaces[0].name, 'MeuEstudo');
    assert.equal(loaded.activeSpaceId, 'study-default');
    assert.equal(loaded.settings.dailyGoalXp, 100);
    assert.equal(loaded.cards.length, 1);
    assert.deepEqual(loaded.fileMeta['Algoritmos/aula.md'], { status: 'studying', confidence: 4 });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
