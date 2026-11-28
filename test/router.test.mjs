import test from 'node:test';
import assert from 'node:assert/strict';

const storage = new Map();
globalThis.localStorage = {
  getItem: (k) => (storage.has(k) ? storage.get(k) : null),
  setItem: (k, v) => { storage.set(k, String(v)); },
  removeItem: (k) => { storage.delete(k); },
  clear: () => { storage.clear(); },
};
globalThis.window = { lumen: {} };

const {
  ui,
  openFile,
  openSide,
  pinTab,
  isPreviewTab,
  closeTab,
  renamePath,
  moveTab,
  loadSpaceUi,
} = await import('../renderer/js/router.js');
const { on } = await import('../renderer/js/state.js');

function resetSpace(id = `test-${Math.random().toString(36).slice(2)}`) {
  storage.clear();
  loadSpaceUi(id);
}

test('clique simples abre em aba temporária e substitui a temporária anterior no mesmo lugar', () => {
  resetSpace();
  openFile('a.md', { preview: false }); // aba fixa
  openFile('b.md', { preview: true }); // aba temporária
  assert.deepEqual(ui.tabs, ['a.md', 'b.md']);
  assert.equal(ui.previewTab, 'b.md');
  assert.equal(isPreviewTab('b.md'), true);
  assert.equal(isPreviewTab('a.md'), false);

  openFile('c.md', { preview: true }); // substitui b.md no mesmo índice
  assert.deepEqual(ui.tabs, ['a.md', 'c.md']);
  assert.equal(ui.previewTab, 'c.md');
  assert.equal(ui.route.path, 'c.md');
});

test('clicar num arquivo já aberto em aba fixa apenas foca a aba sem duplicar nem tornar temporária', () => {
  resetSpace();
  openFile('a.md', { preview: false });
  openFile('b.md', { preview: true });
  assert.deepEqual(ui.tabs, ['a.md', 'b.md']);
  assert.equal(ui.previewTab, 'b.md');

  openFile('a.md', { preview: true });
  assert.deepEqual(ui.tabs, ['a.md', 'b.md']);
  assert.equal(ui.route.path, 'a.md');
  assert.equal(ui.previewTab, 'b.md');
  assert.equal(isPreviewTab('a.md'), false);
});

test('duplo clique na barra lateral (preview: false) abre como fixa ou promove a temporária atual', () => {
  resetSpace();
  let tabsEvents = 0;
  const off = on('tabs', () => { tabsEvents += 1; });
  try {
    openFile('a.md', { preview: true });
    assert.equal(ui.previewTab, 'a.md');

    // Segundo clique do duplo clique na mesma rota promove para fixa e emite 'tabs'.
    openFile('a.md', { preview: false });
    assert.deepEqual(ui.tabs, ['a.md']);
    assert.equal(ui.previewTab, null);
    assert.equal(tabsEvents, 1);

    // Próximo clique simples cria uma nova aba temporária sem sobrescrever a.md.
    openFile('b.md', { preview: true });
    assert.deepEqual(ui.tabs, ['a.md', 'b.md']);
    assert.equal(ui.previewTab, 'b.md');
  } finally {
    off();
  }
});

test('pinTab promove a aba temporária (duplo clique na aba ou edição dirty) e protege contra substituição', () => {
  resetSpace();
  let tabsEvents = 0;
  const off = on('tabs', () => { tabsEvents += 1; });
  try {
    openFile('nota.md', { preview: true });
    assert.equal(pinTab('nota.md'), true);
    assert.equal(ui.previewTab, null);
    assert.equal(tabsEvents, 1);
    assert.equal(pinTab('nota.md'), false);

    openFile('outra.md', { preview: true });
    assert.deepEqual(ui.tabs, ['nota.md', 'outra.md']);
    assert.equal(ui.previewTab, 'outra.md');
  } finally {
    off();
  }
});

test('fechar, renomear e mover mantêm previewTab consistente', () => {
  resetSpace();
  openFile('a.md', { preview: false });
  openFile('b.md', { preview: true });

  renamePath('b.md', 'b-novo.md');
  assert.deepEqual(ui.tabs, ['a.md', 'b-novo.md']);
  assert.equal(ui.previewTab, 'b-novo.md');

  // Reordenar uma aba temporária promove para fixa.
  moveTab('b-novo.md', 0);
  assert.deepEqual(ui.tabs, ['b-novo.md', 'a.md']);
  assert.equal(ui.previewTab, null);

  openFile('c.md', { preview: true });
  assert.equal(ui.previewTab, 'c.md');
  closeTab('c.md');
  assert.equal(ui.previewTab, null);
  assert.deepEqual(ui.tabs, ['b-novo.md', 'a.md']);
});

test('painel dividido não perde aba temporária exibida no outro painel', () => {
  resetSpace();
  openFile('a.md', { preview: true });
  openSide('b.md', { preview: true });
  // a.md está visível no painel principal, então abrir b.md ao lado não pode apagar a.md da lista de abas.
  assert.deepEqual(ui.tabs, ['a.md', 'b.md']);
  assert.equal(ui.previewTab, 'b.md');

  // Promover b.md no painel lateral quando já está aberto lá.
  openSide('b.md', { preview: false });
  assert.equal(ui.previewTab, null);
});
