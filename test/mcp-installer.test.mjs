import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { detectAgentClients, installMcpForClient } = require('../main/mcp-installer.js');

function makeSandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-mcp-inst-'));
  const homeDir = path.join(root, 'home');
  const appDataDir = path.join(homeDir, 'Library', 'Application Support');
  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(appDataDir, { recursive: true });
  return { root, homeDir, appDataDir, platform: 'darwin' };
}

test('detectAgentClients identifica pastas existentes e servidores já instalados', () => {
  const env = makeSandbox();
  try {
    fs.mkdirSync(path.join(env.homeDir, '.cursor'), { recursive: true });
    fs.writeFileSync(
      path.join(env.homeDir, '.cursor', 'mcp.json'),
      JSON.stringify({ mcpServers: { lumen: { command: '/app/lumen', args: ['mcp/server.js'] } } }),
    );
    fs.mkdirSync(path.join(env.appDataDir, 'Claude'), { recursive: true });

    const list = detectAgentClients(env);
    const cursor = list.find((c) => c.id === 'cursor');
    const claudeDesktop = list.find((c) => c.id === 'claude-desktop');
    const windsurf = list.find((c) => c.id === 'windsurf');

    assert.equal(cursor.detected, true);
    assert.equal(cursor.installed, true);
    assert.equal(claudeDesktop.detected, true);
    assert.equal(claudeDesktop.installed, false);
    assert.equal(windsurf.detected, false);
    assert.equal(windsurf.installed, false);
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
});

test('installMcpForClient mescla sem apagar outros servidores, cria backup e usa chave servers no VS Code', async () => {
  const env = makeSandbox();
  try {
    const cursorDir = path.join(env.homeDir, '.cursor');
    const cursorCfg = path.join(cursorDir, 'mcp.json');
    fs.mkdirSync(cursorDir, { recursive: true });
    fs.writeFileSync(cursorCfg, JSON.stringify({ mcpServers: { github: { command: 'gh' } } }, null, 2));

    const mcpEntry = {
      command: '/Applications/Lumen.app/Contents/MacOS/Lumen',
      args: ['/Applications/Lumen.app/Contents/Resources/mcp/server.js'],
      env: { ELECTRON_RUN_AS_NODE: '1', LUMEN_DATA: '/tmp/lumen-data.json' },
    };

    const resCursor = await installMcpForClient('cursor', mcpEntry, env);
    assert.equal(resCursor.ok, true);
    assert.equal(fs.existsSync(`${cursorCfg}.bak`), true);

    const savedCursor = JSON.parse(fs.readFileSync(cursorCfg, 'utf8'));
    assert.deepEqual(savedCursor.mcpServers.github, { command: 'gh' });
    assert.deepEqual(savedCursor.mcpServers.lumen, mcpEntry);

    const resVscode = await installMcpForClient('vscode', mcpEntry, env);
    assert.equal(resVscode.ok, true);
    const savedVscode = JSON.parse(fs.readFileSync(resVscode.configPath, 'utf8'));
    assert.equal(savedVscode.servers.lumen.type, 'stdio');
    assert.equal(savedVscode.servers.lumen.command, mcpEntry.command);

    const resOpencode = await installMcpForClient('opencode', mcpEntry, env);
    assert.equal(resOpencode.ok, true);
    const savedOpencode = JSON.parse(fs.readFileSync(resOpencode.configPath, 'utf8'));
    assert.equal(savedOpencode.mcp.lumen.type, 'local');
    assert.deepEqual(savedOpencode.mcp.lumen.command, [mcpEntry.command, ...mcpEntry.args]);
    assert.deepEqual(savedOpencode.mcp.lumen.environment, mcpEntry.env);
    assert.equal(savedOpencode.mcp.lumen.enabled, true);
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
});

test('installMcpForClient recusa sobrescrever arquivo JSON inválido', async () => {
  const env = makeSandbox();
  try {
    const cursorDir = path.join(env.homeDir, '.cursor');
    fs.mkdirSync(cursorDir, { recursive: true });
    fs.writeFileSync(path.join(cursorDir, 'mcp.json'), '{ invalido');

    await assert.rejects(
      () => installMcpForClient('cursor', { command: 'node', args: [] }, env),
      /não é um JSON válido/,
    );
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
});
