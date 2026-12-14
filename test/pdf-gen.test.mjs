import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { PDF_TOOLS, PDF_CSP, buildPdfHtml, normalizePdfPath, createPdf } = require('../main/pdf-gen.js');
const { AgentHost, DOC_TOOLS } = require('../main/agent.js');
const { Vault } = require('../main/vault.js');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function rpc(child) {
  let id = 0;
  let buf = '';
  const pending = new Map();
  const rejectAll = (err) => {
    for (const p of pending.values()) p.reject(err);
    pending.clear();
  };
  child.on('error', rejectAll);
  child.on('exit', (code, signal) => {
    rejectAll(new Error(`MCP bridge exited unexpectedly (code=${code}, signal=${signal})`));
  });
  child.stdout.on('data', (chunk) => {
    buf += chunk;
    let n;
    while ((n = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, n).trim();
      buf = buf.slice(n + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      const p = pending.get(msg.id);
      if (p) { pending.delete(msg.id); p.resolve(msg); }
    }
  });
  return (method, params) => new Promise((resolve, reject) => {
    const reqId = ++id;
    pending.set(reqId, { resolve, reject });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: reqId, method, params })}\n`);
  });
}

test('pdf-gen: normalizePdfPath adiciona .pdf quando ausente e rejeita extensões inválidas', () => {
  assert.equal(normalizePdfPath('Redes/Resumo'), 'Redes/Resumo.pdf');
  assert.equal(normalizePdfPath('Redes\\Resumo.pdf'), 'Redes/Resumo.pdf');
  assert.equal(normalizePdfPath('/Resumo.PDF'), 'Resumo.PDF');
  assert.throws(() => normalizePdfPath(''), /specify the PDF path/);
  assert.throws(() => normalizePdfPath('nota.md'), /Only PDF files/);
  assert.throws(() => normalizePdfPath('script.js'), /Only PDF files/);
});

test('pdf-gen: buildPdfHtml renderiza Markdown com GFM, KaTeX, protege código e aplica CSP estrita', async () => {
  const md = [
    'Resumo de **Física** com fórmula inline $E = mc^2$ e preço `$100` em código.',
    '',
    '$$',
    '\\int_0^1 x^2\\,dx = \\frac{1}{3}',
    '$$',
    '',
    '| Grandeza | Unidade |',
    '| --- | --- |',
    '| Energia | Joule |',
    '',
    '```bash',
    'echo "$HOME"',
    '```',
  ].join('\n');

  const html = await buildPdfHtml({
    markdown: md,
    title: 'Folha de Revisão',
    pageSize: 'Letter',
    landscape: true,
    katexCssHref: 'file:///katex.min.css',
  });

  assert.ok(html.includes(`content="${PDF_CSP}"`));
  assert.ok(html.includes('@page { size: Letter landscape; margin: 2cm; }'));
  assert.ok(html.includes('<h1>Folha de Revisão</h1>'));
  assert.ok(html.includes('href="file:///katex.min.css"'));
  assert.ok(html.includes('class="katex"'));
  assert.ok(html.includes('<table>'));
  assert.ok(html.includes('echo &quot;$HOME&quot;') || html.includes('echo "$HOME"'));
  assert.ok(html.includes('<code>$100</code>'));

  const customFull = await buildPdfHtml({
    html: '<!doctype html><html><head><title>Capa</title></head><body><h1>Relatório</h1></body></html>',
  });
  assert.ok(customFull.includes(`content="${PDF_CSP}"`));
  assert.ok(customFull.includes('<h1>Relatório</h1>'));

  await assert.rejects(() => buildPdfHtml({ markdown: '   ' }), /Provide either `markdown` or `html`/);
});

test('pdf-gen: createPdf cria subpastas, evita sobrescrita por padrão, permite overwrite e bloqueia saída do vault', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-pdf-gen-'));
  const vault = new Vault();
  vault.configure({ root: dir });
  const changed = [];
  const fakePdf = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n');
  const renderedHtmls = [];
  const htmlToPdf = async (html) => {
    renderedHtmls.push(html);
    return fakePdf;
  };

  try {
    await assert.rejects(
      () => createPdf({ vault, htmlToPdf, args: { path: '../fora.pdf', markdown: '# X' } }),
      /Path is outside the study folder/,
    );

    const first = await createPdf({
      vault,
      htmlToPdf,
      onVaultChanged: (paths) => changed.push(...paths),
      args: { path: 'Redes/Resumo-Mod1', markdown: '# Módulo 1\n\nConteúdo.' },
    });
    assert.equal(first.ok, true);
    assert.equal(first.path, 'Redes/Resumo-Mod1.pdf');
    assert.equal(first.bytes, fakePdf.length);
    assert.ok(fs.existsSync(path.join(dir, 'Redes', 'Resumo-Mod1.pdf')));
    assert.equal(renderedHtmls.length, 1);

    const second = await createPdf({
      vault,
      htmlToPdf,
      onVaultChanged: (paths) => changed.push(...paths),
      args: { path: 'Redes/Resumo-Mod1.pdf', markdown: '# Módulo 1 v2' },
    });
    assert.equal(second.path, 'Redes/Resumo-Mod1 2.pdf');

    const overwritten = await createPdf({
      vault,
      htmlToPdf,
      onVaultChanged: (paths) => changed.push(...paths),
      args: { path: 'Redes/Resumo-Mod1.pdf', markdown: '# Módulo 1 atualizado', overwrite: true },
    });
    assert.equal(overwritten.path, 'Redes/Resumo-Mod1.pdf');
    assert.deepEqual(changed, ['Redes/Resumo-Mod1.pdf', 'Redes/Resumo-Mod1 2.pdf', 'Redes/Resumo-Mod1.pdf']);
  } finally {
    vault.watcher?.close();
    clearTimeout(vault.debounce);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('AgentHost expõe lumen_create_pdf na Home e com arquivo aberto, gera PDF via MCP e bloqueia em modo restrito', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-pdf-mcp-'));
  const vault = new Vault();
  vault.configure({ root: dir });
  const fakePdf = Buffer.from('%PDF-1.4\nfake-pdf-body\n');
  const changed = [];

  const host = new AgentHost({
    appRoot: ROOT,
    isPackaged: false,
    dataFile: path.join(dir, 'data.json'),
    vault,
    htmlToPdf: async () => fakePdf,
    onVaultChanged: (paths) => changed.push(...paths),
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
    assert.deepEqual(listVault.result.tools.map((t) => t.name), PDF_TOOLS.map((t) => t.name));

    const res = await callVault('tools/call', {
      name: 'lumen_create_pdf',
      arguments: {
        path: 'Calculo/Lista-1.pdf',
        markdown: '# Lista 1\n\nCalcule $\\lim_{x\\to 0} \\frac{\\sin x}{x}$.',
      },
    });
    assert.equal(res.result.isError, undefined);
    const parsed = JSON.parse(res.result.content[0].text);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.path, 'Calculo/Lista-1.pdf');
    assert.ok(fs.existsSync(path.join(dir, 'Calculo', 'Lista-1.pdf')));
    assert.deepEqual(changed, ['Calculo/Lista-1.pdf']);

    const listDoc = await callDoc('tools/list', {});
    assert.deepEqual(
      listDoc.result.tools.map((t) => t.name),
      [...DOC_TOOLS.map((t) => t.name), ...PDF_TOOLS.map((t) => t.name)],
    );

    const blocked = await callDoc('tools/call', {
      name: 'lumen_create_pdf',
      arguments: { path: 'bloqueado.pdf', markdown: '# Não deve gravar' },
    });
    assert.equal(blocked.result.isError, true);
    assert.match(blocked.result.content[0].text, /zone restriction/);
    assert.equal(fs.existsSync(path.join(dir, 'bloqueado.pdf')), false);
  } finally {
    childVault.kill();
    childDoc.kill();
    host.dispose();
    vault.watcher?.close();
    clearTimeout(vault.debounce);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
