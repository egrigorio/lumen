import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { WebAuthStore, isAuthRequiredResponse } = require('../main/web-auth.js');
const { WebScraper, WEB_TOOLS } = require('../main/web-scraper.js');
const { Vault } = require('../main/vault.js');
const { AgentHost, DOC_TOOLS } = require('../main/agent.js');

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

test('WebAuthStore criptografa credenciais com safeStorage, nunca grava em texto claro e não expõe segredos', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-web-auth-'));
  const fakeSafe = {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from(`enc:${s}`, 'utf8'),
    decryptString: (b) => b.toString('utf8').replace(/^enc:/, ''),
  };
  try {
    const store = new WebAuthStore({ userData: dir, safeStorage: fakeSafe });
    const res = store.setCredentials('https://www.netacad.com/courses', { username: 'aluno@uni.pt', password: 'super-secret-password' });
    assert.equal(res.persisted, true);

    const raw = fs.readFileSync(path.join(dir, 'web-auth.json'), 'utf8');
    assert.ok(!raw.includes('super-secret-password'));
    assert.ok(!raw.includes('aluno@uni.pt'));

    const pub = store.getPublicStatus();
    assert.equal(pub.length, 1);
    assert.equal(pub[0].origin, 'https://www.netacad.com');
    assert.equal(pub[0].hasCredentials, true);
    assert.equal(JSON.stringify(pub).includes('super-secret-password'), false);

    const reloaded = new WebAuthStore({ userData: dir, safeStorage: fakeSafe });
    assert.deepEqual(reloaded.getCredentials('https://www.netacad.com/anything'), {
      username: 'aluno@uni.pt',
      password: 'super-secret-password',
    });

    reloaded.clearOrigin('https://www.netacad.com');
    assert.equal(reloaded.getPublicStatus().length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('WebAuthStore sem safeStorage mantém credenciais só em memória e nunca grava senha no disco', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-web-auth-mem-'));
  try {
    const store = new WebAuthStore({ userData: dir, safeStorage: { isEncryptionAvailable: () => false } });
    const res = store.setCredentials('https://portal.edu', { username: 'u', password: 'secret-in-memory' });
    assert.equal(res.persisted, false);
    const raw = fs.readFileSync(path.join(dir, 'web-auth.json'), 'utf8');
    assert.ok(!raw.includes('secret-in-memory'));
    assert.deepEqual(store.getCredentials('https://portal.edu'), { username: 'u', password: 'secret-in-memory' });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('isAuthRequiredResponse detecta 401/403, redirect de SSO, Keycloak e formulário de senha', () => {
  assert.equal(isAuthRequiredResponse({ status: 401 }), true);
  assert.equal(isAuthRequiredResponse({ status: 403 }), true);
  assert.equal(isAuthRequiredResponse({ url: 'https://www.netacad.com/course', finalUrl: 'https://id.cisco.com/oauth2/authorize' }), true);
  assert.equal(isAuthRequiredResponse({ url: 'https://www.netacad.com/dashboard', finalUrl: 'https://auth.netacad.com/realms/netacad/protocol/openid-connect/auth?prompt=none' }), true);
  assert.equal(isAuthRequiredResponse({ status: 200, hasPasswordInput: true }), true);
  assert.equal(isAuthRequiredResponse({ status: 200, url: 'https://www.netacad.com/course', finalUrl: 'https://www.netacad.com/course', title: 'CCNA 1', bodyText: 'Conteúdo do módulo' }), false);
});

test('WebScraper: browse trata ERR_ABORTED de redirect SSO, abre login e repassa clickText', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-scraper-aborted-'));
  const vault = new Vault();
  let loggedIn = false;
  let passedClickText = '';
  try {
    vault.configure({ root: dir });
    const scraper = new WebScraper({
      vault,
      loadPageFn: async (url, opts) => {
        passedClickText = opts?.clickText || '';
        if (!loggedIn) {
          const err = new Error('ERR_ABORTED (-3) loading auth.netacad.com');
          err.url = 'https://auth.netacad.com/realms/netacad';
          throw err;
        }
        return {
          status: 200,
          url,
          finalUrl: url,
          title: 'Dashboard',
          text: 'Curso Internet Networks',
          links: [],
          buttons: [{ text: 'Internet Networks' }],
          hasPasswordInput: false,
        };
      },
      openLoginWindowFn: async (url) => {
        loggedIn = true;
        return { authenticated: true, finalUrl: url, title: 'Dashboard' };
      },
    });
    const res = await scraper.browse({ url: 'https://www.netacad.com/dashboard', clickText: 'Internet Networks' });
    assert.equal(passedClickText, 'Internet Networks');
    assert.equal(res.buttons[0].text, 'Internet Networks');
  } finally {
    vault.watcher?.close();
    clearTimeout(vault.debounce);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('WebScraper: browse abre janela de login quando necessário, re-tenta e extrai links', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-scraper-browse-'));
  const vault = new Vault();
  let loggedIn = false;
  let loginCalls = 0;
  try {
    vault.configure({ root: dir });
    const webAuth = new WebAuthStore({ userData: dir, safeStorage: null });

    const scraper = new WebScraper({
      vault,
      webAuth,
      loadPageFn: async (url) => {
        if (!loggedIn) {
          return {
            status: 200,
            url,
            finalUrl: 'https://id.cisco.com/login',
            title: 'Sign in',
            text: 'Sign in to your account',
            links: [],
            hasPasswordInput: true,
          };
        }
        return {
          status: 200,
          url,
          finalUrl: url,
          title: 'CCNA Module 1',
          text: 'Materiais do Módulo 1 disponíveis abaixo.',
          links: [
            { text: 'Slides Módulo 1', url: 'https://www.netacad.com/files/mod1.pdf', kind: 'pdf' },
          ],
          hasPasswordInput: false,
        };
      },
      openLoginWindowFn: async (url) => {
        loginCalls += 1;
        loggedIn = true;
        return { authenticated: true, finalUrl: url, title: 'CCNA Module 1' };
      },
    });

    await assert.rejects(() => scraper.browse({ url: 'file:///etc/passwd' }), /Protocolo não permitido/);

    const page = await scraper.browse({ url: 'https://www.netacad.com/course/ccna1' });
    assert.equal(loginCalls, 1);
    assert.equal(page.title, 'CCNA Module 1');
    assert.equal(page.links.length, 1);
    assert.equal(page.links[0].kind, 'pdf');
    assert.equal(webAuth.getPublicStatus()[0].origin, 'https://www.netacad.com');
  } finally {
    vault.watcher?.close();
    clearTimeout(vault.debounce);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('WebScraper: download autenticado salva na pasta da cadeira, evita sobrescrita e bloqueia saída do vault', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-scraper-dl-'));
  const vault = new Vault();
  let loggedIn = false;
  const changed = [];
  try {
    vault.configure({ root: dir });
    const webAuth = new WebAuthStore({ userData: dir, safeStorage: null });

    const scraper = new WebScraper({
      vault,
      webAuth,
      onVaultChanged: (paths) => changed.push(...paths),
      openLoginWindowFn: async (url) => {
        loggedIn = true;
        return { authenticated: true, finalUrl: url, title: 'NetAcad' };
      },
      fetchFn: async (url) => {
        if (!loggedIn) {
          return {
            ok: false,
            status: 401,
            url,
            headers: new Headers({ 'content-type': 'text/html' }),
            text: async () => 'Unauthorized',
          };
        }
        return {
          ok: true,
          status: 200,
          url,
          headers: new Headers({
            'content-type': 'application/pdf',
            'content-disposition': 'attachment; filename="aula-01.pdf"',
          }),
          arrayBuffer: async () => Buffer.from('%PDF-1.4\nconteudo\n'),
        };
      },
    });

    await assert.rejects(
      () => scraper.download({ url: 'https://www.netacad.com/files/aula-01.pdf', targetDir: '../fora' }),
      /Caminho fora da pasta de estudo/,
    );

    const first = await scraper.download({ url: 'https://www.netacad.com/files/aula-01.pdf', targetDir: 'Redes/NetAcad' });
    assert.equal(first.ok, true);
    assert.equal(first.path, 'Redes/NetAcad/aula-01.pdf');
    assert.ok(fs.existsSync(path.join(dir, 'Redes', 'NetAcad', 'aula-01.pdf')));

    const second = await scraper.download({ url: 'https://www.netacad.com/files/aula-01.pdf', targetDir: 'Redes/NetAcad' });
    assert.equal(second.path, 'Redes/NetAcad/aula-01-2.pdf');
    assert.deepEqual(changed, ['Redes/NetAcad/aula-01.pdf', 'Redes/NetAcad/aula-01-2.pdf']);
  } finally {
    vault.watcher?.close();
    clearTimeout(vault.debounce);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('AgentHost expõe WEB_TOOLS na Home (scope vault), roteia chamadas via MCP e bloqueia em modo restrito', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-web-mcp-'));
  const vault = new Vault();
  vault.configure({ root: dir });
  const scraper = new WebScraper({
    vault,
    loadPageFn: async (url) => ({
      status: 200,
      url,
      finalUrl: url,
      title: 'Portal',
      text: 'Ok',
      links: [],
      hasPasswordInput: false,
    }),
  });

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
  host.chats.set('chat-vault', { sessionId: 's1', scope: 'vault', restricted: false });
  host.chats.set('chat-doc', { sessionId: 's2', scope: 'doc', restricted: true });

  const childVault = spawn(process.execPath, [path.join(ROOT, 'mcp/live.js')], {
    env: { ...process.env, LUMEN_SOCK: host.sock, LUMEN_TOKEN: host.token, LUMEN_CHAT: 'chat-vault' },
  });
  const childDoc = spawn(process.execPath, [path.join(ROOT, 'mcp/live.js')], {
    env: { ...process.env, LUMEN_SOCK: host.sock, LUMEN_TOKEN: host.token, LUMEN_CHAT: 'chat-doc' },
  });
  const callVault = rpc(childVault);
  const callDoc = rpc(childDoc);

  try {
    const listVault = await callVault('tools/list', {});
    assert.deepEqual(listVault.result.tools.map((t) => t.name), WEB_TOOLS.map((t) => t.name));

    const browseRes = await callVault('tools/call', { name: 'web_browse', arguments: { url: 'https://portal.edu' } });
    assert.equal(browseRes.result.isError, undefined);
    assert.match(browseRes.result.content[0].text, /"title": "Portal"/);

    const listDoc = await callDoc('tools/list', {});
    assert.deepEqual(
      listDoc.result.tools.map((t) => t.name),
      [...DOC_TOOLS.map((t) => t.name), ...WEB_TOOLS.map((t) => t.name)],
    );

    const blocked = await callDoc('tools/call', { name: 'web_browse', arguments: { url: 'https://portal.edu' } });
    assert.equal(blocked.result.isError, true);
    assert.match(blocked.result.content[0].text, /restrição de zona/);

    const blockedNote = await callDoc('tools/call', { name: 'lumen_write_note', arguments: { path: 'Redes/Resumo.md', content: '# Teste' } });
    assert.equal(blockedNote.result.isError, true);
    assert.match(blockedNote.result.content[0].text, /restrição de zona/);

    const writeRes = await callVault('tools/call', { name: 'lumen_write_note', arguments: { path: 'Internet Networks/Modulo-1.md', content: '# Módulo 1\nConteúdo' } });
    assert.equal(writeRes.result.isError, undefined);
    assert.equal(fs.readFileSync(path.join(dir, 'Internet Networks', 'Modulo-1.md'), 'utf8'), '# Módulo 1\nConteúdo');
  } finally {
    childVault.kill();
    childDoc.kill();
    host.dispose();
    vault.watcher?.close();
    clearTimeout(vault.debounce);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('WebScraper: lumen_write_note valida extensão .md, suporta append e bloqueia saída do vault', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-write-note-'));
  const vault = new Vault();
  const changed = [];
  try {
    vault.configure({ root: dir });
    const scraper = new WebScraper({ vault, onVaultChanged: (p) => changed.push(...p) });

    await assert.rejects(() => scraper.writeNote({ path: 'Internet Networks/script.js', content: 'alert(1)' }), /Apenas arquivos Markdown/);
    await assert.rejects(() => scraper.writeNote({ path: '../fora.md', content: 'x' }), /Caminho fora da pasta de estudo/);

    const r1 = await scraper.writeNote({ path: 'Internet Networks/Notas.md', content: '# Parte 1' });
    assert.equal(r1.ok, true);
    assert.equal(r1.path, 'Internet Networks/Notas.md');

    await scraper.writeNote({ path: 'Internet Networks/Notas.md', content: '## Parte 2', append: true });
    assert.equal(fs.readFileSync(path.join(dir, 'Internet Networks', 'Notas.md'), 'utf8'), '# Parte 1\n\n## Parte 2');
    assert.deepEqual(changed, ['Internet Networks/Notas.md', 'Internet Networks/Notas.md']);
  } finally {
    vault.watcher?.close();
    clearTimeout(vault.debounce);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('WebScraper: download via clique JS (pageUrl + clickText) e clickSteps/collectSteps no browse', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-js-dl-'));
  const vault = new Vault();
  let dlAuthed = false;
  try {
    vault.configure({ root: dir });
    const scraper = new WebScraper({
      vault,
      loadPageFn: async (url, opts) => ({
        status: 200,
        url,
        finalUrl: url,
        title: 'Módulo 1',
        text: 'Texto final',
        links: [],
        buttons: [],
        sections: opts.collectSteps ? [{ step: '1.1', title: '1.1', text: 'Seção 1.1', links: [] }] : [],
        hasPasswordInput: false,
      }),
      openLoginWindowFn: async (url) => {
        dlAuthed = true;
        return { authenticated: true, finalUrl: url, title: 'Portal' };
      },
      downloadViaBrowserFn: async ({ destDirAbs, clickText }) => {
        if (!dlAuthed) return { ok: false, needsAuth: true };
        assert.equal(clickText, 'Additional Materials');
        const destAbs = path.join(destDirAbs, 'packet-tracer.pkt');
        fs.writeFileSync(destAbs, 'PKT-DATA');
        return { ok: true, destAbs, bytes: 8, contentType: 'application/octet-stream' };
      },
    });

    const browseRes = await scraper.browse({
      url: 'https://www.netacad.com/launch',
      clickSteps: ['1.1'],
      collectSteps: true,
      scrollToBottom: true,
    });
    assert.equal(browseRes.sections.length, 1);
    assert.equal(browseRes.sections[0].text, 'Seção 1.1');

    const dlRes = await scraper.download({
      pageUrl: 'https://www.netacad.com/launch',
      clickText: 'Additional Materials',
      targetDir: 'Internet Networks',
    });
    assert.equal(dlRes.ok, true);
    assert.equal(dlRes.path, 'Internet Networks/packet-tracer.pkt');
    assert.ok(fs.existsSync(path.join(dir, 'Internet Networks', 'packet-tracer.pkt')));
  } finally {
    vault.watcher?.close();
    clearTimeout(vault.debounce);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
