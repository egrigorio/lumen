import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { SiteHintsStore, normalizeDomain, containsSecret, MAX_HINT_CHARS } = require('../main/site-hints.js');
const { WebTabManager } = require('../main/web-tabs.js');
const { WebScraper } = require('../main/web-scraper.js');
const { Vault } = require('../main/vault.js');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('SiteHintsStore: persiste por domínio normalizado, limita a 800 chars, bloqueia segredos e limpa', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-site-hints-'));
  try {
    assert.equal(normalizeDomain('https://www.NetAcad.com/courses/123'), 'netacad.com');
    assert.equal(containsSecret('Clique em Modules > iframe principal'), false);
    assert.equal(containsSecret('password=segredo123'), true);
    assert.equal(containsSecret('Bearer eyJhbGciOiJIUzI1NiJ9.aaaaaaaaaaa.bbbbbbbbbbb'), true);
    assert.equal(containsSecret('api_key: sk-1234567890abcdef123456'), true);

    const store = new SiteHintsStore({ userData: dir });
    assert.throws(() => store.save('netacad.com', 'Use senha: minhaSenha123'), /Dica recusada/);

    const longHint = 'A'.repeat(1200);
    const saved = store.save('https://www.netacad.com/course/1', longHint);
    assert.equal(saved.domain, 'netacad.com');
    assert.equal(saved.hint.length, MAX_HINT_CHARS);

    // Recarrega do disco
    const reloaded = new SiteHintsStore({ userData: dir });
    assert.equal(reloaded.get('https://netacad.com/module/2')?.hint.length, MAX_HINT_CHARS);
    assert.equal(reloaded.list().length, 1);

    assert.equal(reloaded.clear('netacad.com'), true);
    assert.equal(reloaded.get('netacad.com'), null);
    assert.equal(reloaded.list().length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('WebTabManager: fluxo de dock (bounds/visibilidade), takeover com resumeTakeover e injeção de Site Hint', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-web-dock-'));
  const siteHints = new SiteHintsStore({ userData: dir });
  siteHints.save('portal.uni.edu', 'Os PDFs ficam na aba Materiais dentro do iframe #viewer.');

  const dockEvents = [];
  const boundsCalls = [];
  let loggedIn = false;

  const fakeDriver = {
    createWindow: () => ({ id: 'view-1', destroyed: false }),
    setDockBounds: (tab, bounds, visible) => {
      boundsCalls.push({ tabId: tab.id, bounds, visible });
    },
    canGoBack: () => true,
    reload: () => {},
    goBack: async () => {},
    navigate: async (_tab, url) => ({ status: 200, finalUrl: url, title: loggedIn ? 'Curso' : 'Login' }),
    waitStable: async () => {},
    snapshot: async () => (loggedIn
      ? { url: 'https://portal.uni.edu/curso', title: 'Curso Redes', text: 'Bem-vindo ao curso', hasPasswordInput: false, elements: [] }
      : { url: 'https://portal.uni.edu/login', title: 'Sign in', text: 'Enter password', hasPasswordInput: true, elements: [] }),
    showForLogin: (_tab, targetUrl, { registerResume }) => new Promise((resolve) => {
      registerResume(() => {
        loggedIn = true;
        resolve({ authenticated: true, finalUrl: targetUrl, title: 'Curso Redes' });
      });
    }),
    destroyWindow: (tab) => { tab.win.destroyed = true; },
  };

  const tabs = new WebTabManager({
    vault: new Vault(),
    siteHints,
    driver: fakeDriver,
    onDockState: (st) => dockEvents.push(st),
  });

  try {
    const openPromise = tabs.open({ url: 'https://portal.uni.edu/curso' });

    // Aguarda entrar em modo takeover
    await new Promise((r) => setTimeout(r, 30));
    const duringTakeover = tabs.getDockState();
    assert.equal(duringTakeover.visible, true);
    assert.equal(duringTakeover.mode, 'takeover');

    // Usuário clica "Pronto, pode continuar"
    const res = tabs.resumeTakeover();
    assert.equal(res.resumed, true);

    const snap = await openPromise;
    assert.equal(snap.url, 'https://portal.uni.edu/curso');
    assert.equal(snap.siteHint, 'Os PDFs ficam na aba Materiais dentro do iframe #viewer.');

    // Sincroniza bounds e oculta sem destruir a aba
    tabs.setDockBounds({ x: 800, y: 42, width: 440, height: 700 });
    tabs.setDockVisible(false);
    assert.equal(tabs.getDockState().visible, false);
    assert.equal(tabs.getDockState().hasTab, true);
    assert.ok(boundsCalls.some((c) => c.visible === true && c.bounds.width === 440));
    assert.equal(boundsCalls[boundsCalls.length - 1].visible, false);

    // WebScraper também salva e injeta Site Hints em browse
    const scraper = new WebScraper({
      vault: new Vault(),
      siteHints,
      loadPageFn: async (u) => ({ status: 200, finalUrl: u, title: 'Curso', text: 'Conteúdo', links: [] }),
    });
    const savedHint = scraper.saveSiteHint({ url: 'https://portal.uni.edu/curso', hint: 'Clique em Downloads no topo.' });
    assert.equal(savedHint.ok, true);
    const browsed = await scraper.browse({ url: 'https://portal.uni.edu/curso' });
    assert.equal(browsed.siteHint, 'Clique em Downloads no topo.');
  } finally {
    tabs.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('MCP server: lumen_list_dir, lumen_mkdir e lumen_move_file funcionam e bloqueiam path traversal e sobrescrita', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-mcp-org-'));
  const vaultDir = path.join(dir, 'vault');
  const dataFile = path.join(dir, 'lumen-data.json');
  fs.mkdirSync(path.join(vaultDir, 'Redes'), { recursive: true });
  fs.writeFileSync(path.join(vaultDir, 'Redes', 'aula1.md'), '# Aula 1\n');
  fs.writeFileSync(path.join(vaultDir, 'Redes', 'existente.md'), '# Existente\n');
  fs.writeFileSync(dataFile, JSON.stringify({ settings: { vaultPath: vaultDir } }));

  const child = spawn(process.execPath, [path.join(ROOT, 'mcp', 'server.js')], {
    env: { ...process.env, LUMEN_DATA: dataFile, LUMEN_VAULT: vaultDir },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let seq = 0;
  let buf = '';
  const pending = new Map();
  child.stdout.on('data', (d) => {
    buf += d;
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      const p = pending.get(msg.id);
      if (p) { pending.delete(msg.id); p.resolve(msg); }
    }
  });

  const rpc = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });

  const callTool = async (name, args) => {
    const res = await rpc('tools/call', { name, arguments: args });
    return res.result;
  };

  try {
    await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });

    // Criar subpasta válida
    const mkOk = await callTool('lumen_mkdir', { path: 'Redes/Slides' });
    assert.equal(mkOk.isError, undefined);
    assert.ok(fs.existsSync(path.join(vaultDir, 'Redes', 'Slides')));

    // Bloquear path traversal e pasta oculta
    const mkTrav = await callTool('lumen_mkdir', { path: '../fora' });
    assert.equal(mkTrav.isError, true);
    const mkHidden = await callTool('lumen_mkdir', { path: '.secreto' });
    assert.equal(mkHidden.isError, true);

    // Listar pasta
    const listed = await callTool('lumen_list_dir', { dir: 'Redes' });
    const parsedList = JSON.parse(listed.content[0].text);
    assert.ok(parsedList.entries.some((e) => e.name === 'Slides' && e.type === 'dir'));
    assert.ok(parsedList.entries.some((e) => e.name === 'aula1.md' && e.type === 'file'));

    const listTrav = await callTool('lumen_list_dir', { dir: '../../etc' });
    assert.equal(listTrav.isError, true);

    // Mover arquivo sem sobrescrever
    const mvConflict = await callTool('lumen_move_file', { from: 'Redes/aula1.md', to: 'Redes/existente.md' });
    assert.equal(mvConflict.isError, true);
    assert.match(mvConflict.content[0].text, /already exists/i);

    const mvTrav = await callTool('lumen_move_file', { from: 'Redes/aula1.md', to: '../escape.md' });
    assert.equal(mvTrav.isError, true);

    const mvOk = await callTool('lumen_move_file', { from: 'Redes/aula1.md', to: 'Redes/Slides/aula1.md' });
    assert.equal(mvOk.isError, undefined);
    assert.ok(fs.existsSync(path.join(vaultDir, 'Redes', 'Slides', 'aula1.md')));
    assert.ok(!fs.existsSync(path.join(vaultDir, 'Redes', 'aula1.md')));
  } finally {
    child.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
