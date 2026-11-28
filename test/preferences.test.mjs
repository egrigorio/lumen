import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import {
  ACCENT_PRESETS,
  FONT_SIZE_PRESETS,
  READING_SIZE_PRESETS,
  DEFAULT_VIEWS,
  getAccentPreset,
  getFontSizePreset,
  getReadingSizePreset,
  isViewFlagEnabled,
  normalizeSettingsSearch,
} from '../renderer/js/lib/preferences.js';

const require = createRequire(import.meta.url);
const { Store } = require('../main/store.js');

test('presets de aparência e tipografia retornam fallback seguro', () => {
  assert.equal(getAccentPreset('purple').id, 'purple');
  assert.equal(getAccentPreset('inexistente').id, ACCENT_PRESETS[0].id);

  assert.equal(getFontSizePreset('large').px, 14.5);
  assert.equal(getFontSizePreset('inexistente').id, FONT_SIZE_PRESETS[1].id);

  assert.equal(getReadingSizePreset('xlarge').px, 18);
  assert.equal(getReadingSizePreset('inexistente').id, READING_SIZE_PRESETS[1].id);
});

test('isViewFlagEnabled respeita overrides e usa padrões para chaves ausentes', () => {
  assert.equal(isViewFlagEnabled(null, 'streak'), true);
  assert.equal(isViewFlagEnabled({ views: { streak: false } }, 'streak'), false);
  assert.equal(isViewFlagEnabled({ views: { streak: false } }, 'review'), DEFAULT_VIEWS.review);
  assert.equal(isViewFlagEnabled({ views: {} }, 'focusTimer'), true);
});

test('normalizeSettingsSearch remove acentos e normaliza caixa', () => {
  assert.equal(normalizeSettingsSearch('  Aparência · Sequência  '), 'aparencia · sequencia');
  assert.equal(normalizeSettingsSearch(''), '');
});

test('Store.load mescla settings.views com os padrões sem perder overrides salvos', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-store-prefs-'));
  try {
    fs.writeFileSync(
      path.join(dir, 'lumen-data.json'),
      JSON.stringify({
        version: 1,
        settings: {
          theme: 'dark',
          accentColor: 'green',
          fontSize: 'large',
          views: { streak: false },
        },
      }),
    );
    const store = new Store(dir);
    const loaded = store.load();
    assert.equal(loaded.settings.theme, 'dark');
    assert.equal(loaded.settings.accentColor, 'green');
    assert.equal(loaded.settings.fontSize, 'large');
    assert.equal(loaded.settings.views.streak, false);
    assert.equal(loaded.settings.views.review, true);
    assert.equal(loaded.settings.views.focusTimer, true);
    assert.equal(loaded.settings.onboardingDone, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Store.load preserva onboardingDone quando já concluído ou pulado', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-store-onb-'));
  try {
    fs.writeFileSync(
      path.join(dir, 'lumen-data.json'),
      JSON.stringify({ version: 1, settings: { onboardingDone: true } }),
    );
    const store = new Store(dir);
    assert.equal(store.load().settings.onboardingDone, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
