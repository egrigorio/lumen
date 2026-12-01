import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { WebTabManager } = require('../main/web-tabs.js');
const { WebAuthStore } = require('../main/web-auth.js');
const { WebScraper } = require('../main/web-scraper.js');
const { Vault } = require('../main/vault.js');
const { AgentHost } = require('../main/agent.js');

const ROOT = path.resolve(import.meta.dirname, '..');

function rpc(child) {
  let buf = '';
  const waiting = new Map();
  child.stdout.on('data', (d) => {
    buf += d;
    let n;
    while ((n = buf.indexOf('\n')) >= 0) {
      const m = JSON.parse(buf.slice(0, n));
      buf = buf.slice(n + 1);
      waiting.get(m.id)?.(m);
    }
  });
  let id = 0;
  return (method, params) => new Promise((resolve) => {
    const i = ++id;
    waiting.set(i, resolve);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: i, method, params })}\n`);
  });
}

function makeFakeDriver(dir) {
  let seq = 0;
  const destroyed = [];
  const clicks = [];
  const typed = [];
  const pressed = [];
  const scrolled = [];
  let authed = false;
  let step = 0;

  const driver = {
    destroyed,
    clicks,
    typed,
    pressed,
    scrolled,
    createWindow: () => ({ id: ++seq }),
    navigate: async (_tab, url) => ({ status: 200, finalUrl: url, title: 'NetAcad' }),
    goBack: async () => { step = Math.max(0, step - 1); },
    waitStable: async () => {},
    showForLogin: async (_tab, url) => {
      authed = true;
      return { authenticated: true, finalUrl: url, title: 'Dashboard' };
    },
    snapshot: async (tab) => {
      if (!authed) {
        return {
          url: 'https://auth.netacad.com/realms/netacad',
          title: 'Sign in',
          hasPasswordInput: true,
          text: 'Sign in',
          elements: [],
        };
      }
      return {
        url: tab.lastUrl,
        title: `Seção ${step + 1}`,
        hasPasswordInput: false,
        text: `Conteúdo da seção ${step + 1}`,
        elements: [
          { role: 'button', name: 'Next', tag: 'button', frameIndex: 1, vx: 300, vy: 200 },
          { role: 'link', name: 'Additional Materials', tag: 'a', href: 'https://www.netacad.com/files/lab.pkt', frameIndex: 1, vx: 420, vy: 260 },
          { role: 'textbox', name: 'Buscar', tag: 'input', frameIndex: 0, vx: 120, vy: 80 },
        ],
      };
    },
    dispatchClick: async (_tab, target) => {
      clicks.push(target.name);
      if (target.name === 'Next') step += 1;
    },
    dispatchType: async (_tab, payload) => { typed.push(payload); },
    dispatchPress: async (_tab, key) => { pressed.push(key); },
    dispatchScroll: async (_tab, dir) => { scrolled.push(dir); },
    captureDownloadDuring: async (_tab, fn, { destDirAbs }) => {
      await fn();
      if (clicks[clicks.length - 1] === 'Additional Materials') {
        const destAbs = path.join(destDirAbs, 'lab.pkt');
        fs.writeFileSync(destAbs, 'PKT');
        return { ok: true, destAbs, bytes: 3, contentType: 'application/octet-stream' };
      }
      return null;
    },
    destroyWindow: (tab) => { destroyed.push(tab.id); },
  };
  return driver;
}

test('WebTabManager: open abre na mesma aba após SSO, snapshot atribui refs e act executa clique/download/type', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-web-tabs-'));
  const vault = new Vault();
  const changed = [];
  const driver = makeFakeDriver(dir);
  try {
    vault.configure({ root: dir });
    const webAuth = new WebAuthStore({ userData: dir, safeStorage: null });
    const tabs = new WebTabManager({
      vault,
      webAuth,
      driver,
      onVaultChanged: (p) => changed.push(...p),
    });

    const snap1 = await tabs.open({ url: 'https://www.netacad.com/launch' });
    assert.equal(snap1.tabId, 'tab-1');
    assert.equal(snap1.elements.length, 3);
    assert.equal(snap1.elements[0].ref, 'e1');
    assert.equal(snap1.elements[0].frame, 1);
    assert.equal(webAuth.getPublicStatus()[0].origin, 'https://www.netacad.com');

    // Clique por ref em "Next"
    const actClick = await tabs.act({ tabId: 'tab-1', action: 'click', ref: 'e1' });
    assert.equal(actClick.snapshot.title, 'Seção 2');

    // Referência antiga inválida após nova revisão
    await assert.rejects(() => tabs.act({ tabId: 'tab-1', action: 'click', ref: 'e99' }), /Referência "e99" não encontrada/);

    // Clique que dispara download via will-download
    const actDl = await tabs.act({ tabId: 'tab-1', action: 'click', ref: 'e2', targetDir: 'Internet Networks' });
    assert.equal(actDl.downloaded.path, 'Internet Networks/lab.pkt');
    assert.ok(fs.existsSync(path.join(dir, 'Internet Networks', 'lab.pkt')));
    assert.deepEqual(changed, ['Internet Networks/lab.pkt']);

    // Type, press, scroll, back
    await tabs.act({ tabId: 'tab-1', action: 'type', ref: 'e3', value: 'VLAN' });
    await tabs.act({ tabId: 'tab-1', action: 'press', key: 'Enter' });
    await tabs.act({ tabId: 'tab-1', action: 'scroll', direction: 'down' });
    assert.equal(driver.typed[0].text, 'VLAN');
    assert.equal(driver.pressed[0], 'Enter');
    assert.equal(driver.scrolled[0], 'down');

    const closed = tabs.close('tab-1');
    assert.equal(closed.ok, true);
    assert.deepEqual(driver.destroyed, ['tab-1']);
  } finally {
    vault.watcher?.close();
    clearTimeout(vault.debounce);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('WebTabManager: runScript declarativo coleta múltiplas seções com repeat, respeita maxSteps e recusa ação inválida', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-web-script-'));
  const vault = new Vault();
  const driver = makeFakeDriver(dir);
  try {
    vault.configure({ root: dir });
    const tabs = new WebTabManager({ vault, driver });
    const open = await tabs.open({ url: 'https://www.netacad.com/launch' });

    const run = await tabs.runScript({
      tabId: open.tabId,
      repeat: {
        times: 2,
        steps: [
          { action: 'snapshot' },
          { action: 'click', text: 'Next' },
        ],
      },
      maxSteps: 10,
    });
    assert.equal(run.ok, true);
    assert.deepEqual(run.result.map((r) => r.text), ['Conteúdo da seção 1', 'Conteúdo da seção 2']);

    await assert.rejects(
      () => tabs.runScript({
        tabId: open.tabId,
        steps: [{ action: 'snapshot' }, { action: 'snapshot' }],
        maxSteps: 1,
      }),
      /Limite de 1 passos/,
    );

    await assert.rejects(
      () => tabs.runScript({
        tabId: open.tabId,
        steps: [{ action: 'eval_js' }],
      }),
      /não permitida/,
    );
    tabs.dispose();
  } finally {
    vault.watcher?.close();
    clearTimeout(vault.debounce);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('AgentHost expõe web_open/web_snapshot/web_act/web_run_script/web_close via MCP e bloqueia no modo restrito', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-web-tabs-mcp-'));
  const vault = new Vault();
  vault.configure({ root: dir });
  const webTabs = new WebTabManager({ vault, driver: makeFakeDriver(dir) });
  const scraper = new WebScraper({ vault, webTabs });

  const host = new AgentHost({
    appRoot: ROOT,
    isPackaged: false,
    dataFile: path.join(dir, 'data.json'),
    vault,
    webScraper: scraper,
    send: () => {},
    askRenderer: async () => 'ok',
  });
  await host.listen();
  host.chats.set('chat-v', { sessionId: 's1', scope: 'vault', restricted: false });
  host.chats.set('chat-r', { sessionId: 's2', scope: 'doc', restricted: true });

  const childV = spawn(process.execPath, [path.join(ROOT, 'mcp/live.js')], {
    env: { ...process.env, LUMEN_SOCK: host.sock, LUMEN_TOKEN: host.token, LUMEN_CHAT: 'chat-v' },
  });
  const childR = spawn(process.execPath, [path.join(ROOT, 'mcp/live.js')], {
    env: { ...process.env, LUMEN_SOCK: host.sock, LUMEN_TOKEN: host.token, LUMEN_CHAT: 'chat-r' },
  });
  const callV = rpc(childV);
  const callR = rpc(childR);

  try {
    const listV = await callV('tools/list', {});
    const names = listV.result.tools.map((t) => t.name);
    for (const expected of ['web_open', 'web_snapshot', 'web_act', 'web_run_script', 'web_close']) {
      assert.ok(names.includes(expected), `Esperava ferramenta ${expected}`);
    }

    const openRes = await callV('tools/call', { name: 'web_open', arguments: { url: 'https://www.netacad.com/launch' } });
    assert.equal(openRes.result.isError, undefined);
    const openJson = JSON.parse(openRes.result.content[0].text);
    assert.equal(openJson.tabId, 'tab-1');

    const closeRes = await callV('tools/call', { name: 'web_close', arguments: { tabId: 'tab-1' } });
    assert.equal(closeRes.result.isError, undefined);

    const blocked = await callR('tools/call', { name: 'web_open', arguments: { url: 'https://www.netacad.com/launch' } });
    assert.equal(blocked.result.isError, true);
    assert.match(blocked.result.content[0].text, /restrição de zona/);
  } finally {
    childV.kill();
    childR.kill();
    host.dispose();
    vault.watcher?.close();
    clearTimeout(vault.debounce);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
