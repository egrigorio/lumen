// Detecção automática de agentes de IA instalados e instalação segura do servidor MCP do Lumen.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

function defaultPaths(opts = {}) {
  const homeDir = opts.homeDir || os.homedir();
  const platform = opts.platform || process.platform;
  const appDataDir = opts.appDataDir || (
    platform === 'win32'
      ? (process.env.APPDATA || path.join(homeDir, 'AppData', 'Roaming'))
      : path.join(homeDir, 'Library', 'Application Support')
  );
  return { homeDir, platform, appDataDir };
}

function getClientSpecs(opts = {}) {
  const { homeDir, platform, appDataDir } = defaultPaths(opts);
  const claudeDesktopConfig = platform === 'linux'
    ? path.join(homeDir, '.config', 'Claude', 'claude_desktop_config.json')
    : path.join(appDataDir, 'Claude', 'claude_desktop_config.json');
  const vscodeConfig = platform === 'linux'
    ? path.join(homeDir, '.config', 'Code', 'User', 'mcp.json')
    : path.join(appDataDir, 'Code', 'User', 'mcp.json');

  return [
    {
      id: 'claude-code',
      name: 'Claude Code',
      hint: 'CLI no terminal',
      serversKey: 'mcpServers',
      configPath: path.join(homeDir, '.claude.json'),
      probePaths: [path.join(homeDir, '.claude.json'), path.join(homeDir, '.claude')],
    },
    {
      id: 'claude-desktop',
      name: 'Claude Desktop',
      hint: 'App desktop da Anthropic',
      serversKey: 'mcpServers',
      configPath: claudeDesktopConfig,
      probePaths: [path.dirname(claudeDesktopConfig)],
    },
    {
      id: 'cursor',
      name: 'Cursor',
      hint: 'Editor com IA',
      serversKey: 'mcpServers',
      configPath: path.join(homeDir, '.cursor', 'mcp.json'),
      probePaths: [path.join(homeDir, '.cursor')],
    },
    {
      id: 'windsurf',
      name: 'Windsurf',
      hint: 'Editor Codeium',
      serversKey: 'mcpServers',
      configPath: path.join(homeDir, '.codeium', 'windsurf', 'mcp_config.json'),
      probePaths: [path.join(homeDir, '.codeium', 'windsurf')],
    },
    {
      id: 'antigravity',
      name: 'Antigravity',
      hint: 'Agente Google Antigravity',
      serversKey: 'mcpServers',
      configPath: path.join(homeDir, '.gemini', 'antigravity', 'mcp_config.json'),
      probePaths: [path.join(homeDir, '.gemini', 'antigravity')],
    },
    {
      id: 'vscode',
      name: 'VS Code',
      hint: 'GitHub Copilot MCP',
      serversKey: 'servers',
      configPath: vscodeConfig,
      probePaths: [path.dirname(vscodeConfig)],
      extraEntry: { type: 'stdio' },
    },
    {
      id: 'opencode',
      name: 'OpenCode',
      hint: 'CLI no terminal',
      serversKey: 'mcp',
      configPath: path.join(homeDir, '.config', 'opencode', 'opencode.json'),
      probePaths: [
        path.join(homeDir, '.config', 'opencode'),
        path.join(homeDir, '.opencode'),
      ],
      formatEntry: (mcpEntry) => ({
        type: 'local',
        command: [mcpEntry.command, ...(mcpEntry.args || [])],
        enabled: true,
        environment: mcpEntry.env || {},
      }),
    },
  ];
}

function safeReadJson(filePath) {
  if (!fs.existsSync(filePath)) return { exists: false, data: {}, valid: true };
  try {
    const raw = fs.readFileSync(filePath, 'utf8').trim();
    const parsed = raw ? JSON.parse(raw) : {};
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { exists: true, data: null, valid: false };
    }
    return { exists: true, data: parsed, valid: true };
  } catch {
    return { exists: true, data: null, valid: false };
  }
}

function detectAgentClients(opts = {}) {
  return getClientSpecs(opts).map((spec) => {
    const detected = spec.probePaths.some((p) => fs.existsSync(p));
    const read = safeReadJson(spec.configPath);
    const servers = read.valid && read.data ? read.data[spec.serversKey] : null;
    const installed = Boolean(servers && typeof servers === 'object' && servers.lumen);
    return {
      id: spec.id,
      name: spec.name,
      hint: spec.hint,
      configPath: spec.configPath,
      serversKey: spec.serversKey,
      detected,
      configExists: read.exists,
      installed,
    };
  });
}

async function installMcpForClient(clientId, mcpEntry, opts = {}) {
  const spec = getClientSpecs(opts).find((c) => c.id === clientId);
  if (!spec && !opts.customPath) {
    throw new Error(`Agente desconhecido: ${clientId}`);
  }
  const targetPath = opts.customPath ? path.resolve(opts.customPath) : spec.configPath;
  const serversKey = spec ? spec.serversKey : 'mcpServers';
  const entry = spec?.formatEntry
    ? spec.formatEntry(mcpEntry)
    : (spec?.extraEntry ? { ...spec.extraEntry, ...mcpEntry } : { ...mcpEntry });

  const read = safeReadJson(targetPath);
  if (read.exists && !read.valid) {
    throw new Error(`O arquivo ${targetPath} não é um JSON válido; corrija-o antes de instalar automaticamente.`);
  }

  const next = read.data ? { ...read.data } : {};
  const existingServers = (next[serversKey] && typeof next[serversKey] === 'object' && !Array.isArray(next[serversKey]))
    ? { ...next[serversKey] }
    : {};
  existingServers.lumen = entry;
  next[serversKey] = existingServers;

  await fsp.mkdir(path.dirname(targetPath), { recursive: true });

  let backupPath = null;
  if (read.exists) {
    backupPath = `${targetPath}.bak`;
    await fsp.copyFile(targetPath, backupPath);
  }

  const tmp = `${targetPath}.tmp-${process.pid}`;
  await fsp.writeFile(tmp, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  await fsp.rename(tmp, targetPath);

  return { ok: true, clientId, configPath: targetPath, backupPath };
}

module.exports = { getClientSpecs, detectAgentClients, installMcpForClient };
