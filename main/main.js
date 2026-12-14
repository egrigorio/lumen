const { app, BrowserWindow, Menu, dialog, ipcMain, nativeTheme, powerMonitor, protocol, session, shell } = require('electron');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { Readable } = require('node:stream');
const { Store } = require('./store');
const { Vault } = require('./vault');
const { AI, listOpenCodeModels, installOpenCode } = require('./ai');
const zip = require('./zip');
const { compileTypst, upgradeTypst } = require('./typst');
const docxFiles = require('./docx');
const pptxFiles = require('./pptx');
const { AgentHost } = require('./agent');
const { AgyAuthStore } = require('./agy-auth');
const { WebAuthStore, isAuthRequiredResponse, normalizeOrigin } = require('./web-auth');
const { SiteHintsStore } = require('./site-hints');
const { WebScraper, WEB_PARTITION, uniqueDestPath } = require('./web-scraper');
const { WebTabManager } = require('./web-tabs');
const mcpInstaller = require('./mcp-installer');
const { seedExampleSpaces } = require('./examples');
const { indexSubjectIncremental } = require('./subject-index');
const { askLumenHelp } = require('./help-agent');
const { ChatStore } = require('./chats');
const { convertHeicToJpeg } = require('./heic');
const { Updater } = require('./updater');

const APP_ROOT = path.join(__dirname, '..');
// Pastas servidas em lumen://app/… (interface e bibliotecas do renderer).
const APP_ALLOWED = ['renderer', 'node_modules/marked', 'node_modules/dompurify', 'node_modules/highlight.js', 'node_modules/@highlightjs', 'node_modules/katex', 'node_modules/pdfjs-dist']
  .map((p) => path.join(APP_ROOT, p));

const MIME = {
  html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8', json: 'application/json', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg',
  jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp', heic: 'image/heic', heif: 'image/heif', pdf: 'application/pdf',
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mp3: 'audio/mpeg', wav: 'audio/wav',
  m4a: 'audio/mp4', ogg: 'audio/ogg', flac: 'audio/flac', woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf',
  wasm: 'application/wasm', map: 'application/json',
};

protocol.registerSchemesAsPrivileged([
  { scheme: 'lumen', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
]);

let win = null;
let updater = null;
let store = null;
let agyAuth = null;
let webAuth = null;
let siteHints = null;
let webTabs = null;
let webScraper = null;
const vault = new Vault();
const ai = new AI({ getApiKey: () => agyAuth?.getApiKey?.() || null });
let agent = null;
let chats = null;

// Arquivos fora do vault abertos explicitamente pelo usuário (Finder, CLI, diálogo).
const externalFiles = new Set();
const pendingOpenFiles = [];
let rendererReady = false;

const IS_MAC = process.platform === 'darwin';
const IS_WIN = process.platform === 'win32';

function isInsideDir(abs, dir) {
  const rel = path.relative(dir, abs);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function fromExtRel(rel) {
  if (/^[a-zA-Z]:[\\/]/.test(rel)) return path.resolve(rel);
  return path.resolve(`/${rel}`);
}

function toVaultRel(abs) {
  if (!vault.root) return null;
  const resolved = path.resolve(abs);
  if (!isInsideDir(resolved, vault.root)) return null;
  const rel = vault.rel(resolved);
  if (vault.isIgnored(rel)) return null;
  return rel;
}

function resolveFile(relOrAbs) {
  if (typeof relOrAbs === 'string' && path.isAbsolute(relOrAbs)) {
    const abs = path.resolve(relOrAbs);
    if (!externalFiles.has(abs)) throw new Error('Unauthorized file.');
    return abs;
  }
  return vault.resolve(relOrAbs);
}

function resolveOpenTarget(filePath) {
  if (!filePath || typeof filePath !== 'string') return null;
  const abs = path.resolve(filePath);
  try {
    if (!fs.statSync(abs).isFile()) return null;
  } catch { return null; }
  const rel = toVaultRel(abs);
  if (rel) return rel;
  externalFiles.add(abs);
  return abs;
}

function queueOrOpenFile(filePath) {
  if (!filePath || typeof filePath !== 'string') return;
  const abs = path.resolve(filePath);
  try {
    if (!fs.statSync(abs).isFile()) return;
  } catch { return; }
  if (rendererReady && win && !win.isDestroyed()) {
    const target = resolveOpenTarget(abs);
    if (!target) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    send('app:open-file', target);
  } else {
    pendingOpenFiles.push(abs);
  }
}

// Pedidos do main para o renderer que esperam resposta (ferramentas do assistente, permissões).
const rendererWaits = new Map();
let rendererSeq = 0;
function askRenderer(channel, payload, timeoutMs = 5 * 60 * 1000) {
  return new Promise((resolve, reject) => {
    if (!win || win.isDestroyed()) { reject(new Error('Lumen window is closed.')); return; }
    const id = ++rendererSeq;
    const timer = setTimeout(() => { rendererWaits.delete(id); reject(new Error('No response from Lumen.')); }, timeoutMs);
    rendererWaits.set(id, { resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); } });
    win.webContents.send(channel, { ...payload, requestId: id });
  });
}

// Gera um PDF a partir de HTML pronto (documento do editor ou nota), numa janela invisível.
async function htmlToPdf(html) {
  const tmp = path.join(app.getPath('temp'), `lumen-pdf-${Date.now()}.html`);
  await fsp.writeFile(tmp, html, 'utf8');
  const pdfWin = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, javascript: false } });
  try {
    await pdfWin.loadFile(tmp);
    await pdfWin.webContents.executeJavaScript('document.fonts.ready.then(() => true)', true).catch(() => {});
    return await pdfWin.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true, margins: { marginType: 'none' } });
  } finally {
    pdfWin.destroy();
    fsp.rm(tmp, { force: true }).catch(() => {});
  }
}

function applyVaultConfig() {
  const s = store.data.settings;
  vault.configure({ root: s.vaultPath, ignoreNames: s.ignoreNames, ignorePaths: s.ignorePaths });
}

async function serveFile(abs, request) {
  let stat;
  try { stat = await fsp.stat(abs); } catch { return new Response('Not found', { status: 404 }); }
  if (!stat.isFile()) return new Response('Not found', { status: 404 });
  const ext = path.extname(abs).slice(1).toLowerCase();
  const headers = {
    'content-type': MIME[ext] || 'application/octet-stream',
    'accept-ranges': 'bytes',
    'cache-control': 'no-cache',
  };
  const range = request.headers.get('range');
  const m = range && /^bytes=(\d*)-(\d*)$/.exec(range);
  if (m && (m[1] || m[2])) {
    let start = m[1] ? Number(m[1]) : Math.max(0, stat.size - Number(m[2]));
    let end = m[1] && m[2] ? Number(m[2]) : stat.size - 1;
    end = Math.min(end, stat.size - 1);
    if (start > end || start >= stat.size) {
      return new Response(null, { status: 416, headers: { 'content-range': `bytes */${stat.size}` } });
    }
    headers['content-range'] = `bytes ${start}-${end}/${stat.size}`;
    headers['content-length'] = String(end - start + 1);
    return new Response(Readable.toWeb(fs.createReadStream(abs, { start, end })), { status: 206, headers });
  }
  headers['content-length'] = String(stat.size);
  if (request.method === 'HEAD') return new Response(null, { status: 200, headers });
  return new Response(Readable.toWeb(fs.createReadStream(abs)), { status: 200, headers });
}

function registerProtocol() {
  protocol.handle('lumen', async (request) => {
    try {
      const url = new URL(request.url);
      const rel = decodeURIComponent(url.pathname).replace(/^\/+/, '');
      if (url.hostname === 'app') {
        const abs = path.resolve(APP_ROOT, rel);
        if (!APP_ALLOWED.some((dir) => isInsideDir(abs, dir))) return new Response('Forbidden', { status: 403 });
        return serveFile(abs, request);
      }
      if (url.hostname === 'vault') {
        if (vault.isIgnored(rel)) return new Response('Forbidden', { status: 403 });
        return serveFile(vault.resolve(rel), request);
      }
      if (url.hostname === 'ext') {
        const abs = fromExtRel(rel);
        if (!externalFiles.has(abs)) return new Response('Forbidden', { status: 403 });
        return serveFile(abs, request);
      }
      if (url.hostname === 'zip') {
        // lumen://zip/<caminho do .zip no vault>?entry=<nome da entrada> (ou ?ext=1 para arquivo externo)
        const isExt = url.searchParams.get('ext') === '1';
        let zipAbs;
        if (isExt) {
          zipAbs = fromExtRel(rel);
          if (!externalFiles.has(zipAbs)) return new Response('Forbidden', { status: 403 });
        } else {
          if (vault.isIgnored(rel)) return new Response('Forbidden', { status: 403 });
          zipAbs = vault.resolve(rel);
        }
        const entry = url.searchParams.get('entry') || '';
        const { stream, size } = await zip.openEntry(zipAbs, entry);
        const ext = path.extname(entry).slice(1).toLowerCase();
        return new Response(Readable.toWeb(stream), {
          status: 200,
          headers: { 'content-type': MIME[ext] || 'application/octet-stream', 'content-length': String(size), 'cache-control': 'no-cache' },
        });
      }
      return new Response('Not found', { status: 404 });
    } catch (err) {
      return new Response(String(err.message || err), { status: 400 });
    }
  });
}

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

// Zoom da interface (⌘+ / ⌘− / ⌘0): fator do webContents, guardado em userData/zoom.json.
const ZOOM_MIN = 0.6;
const ZOOM_MAX = 2;
const ZOOM_STEP = 0.1;
let zoomFactor = 1;
function loadZoom() {
  try {
    const z = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'zoom.json'), 'utf8')).factor;
    if (Number.isFinite(z)) zoomFactor = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z));
  } catch {}
}
function setZoom(next) {
  zoomFactor = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(next * 100) / 100));
  win?.webContents.setZoomFactor(zoomFactor);
  try { fs.writeFileSync(path.join(app.getPath('userData'), 'zoom.json'), JSON.stringify({ factor: zoomFactor })); } catch {}
}

function titleBarOverlayColors() {
  const dark = nativeTheme.shouldUseDarkColors;
  return {
    color: dark ? '#1e1e20' : '#ffffff',
    symbolColor: dark ? '#f3f3f5' : '#1d1d1f',
    height: 52,
  };
}

function createWindow() {
  const solidBg = nativeTheme.shouldUseDarkColors ? '#1e1e20' : '#ffffff';
  win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 900,
    minHeight: 560,
    show: false,
    ...(IS_MAC ? {
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: { x: 20, y: 20 },
      // No teste de fumaça a janela é opaca, para as capturas mostrarem a barra lateral.
      vibrancy: process.env.LUMEN_SMOKE ? undefined : 'sidebar',
      visualEffectState: 'followWindow',
      backgroundColor: process.env.LUMEN_SMOKE ? '#1e1e20' : '#00000000',
    } : IS_WIN ? {
      titleBarStyle: 'hidden',
      titleBarOverlay: titleBarOverlayColors(),
      backgroundColor: solidBg,
    } : {
      backgroundColor: solidBg,
    }),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: true,
    },
  });
  // O zoom é por origem e a página é recarregada; reaplica a cada carga.
  win.webContents.on('did-start-loading', () => { rendererReady = false; });
  win.webContents.on('did-finish-load', () => win?.webContents.setZoomFactor(zoomFactor));
  win.once('ready-to-show', () => win.show());
  win.loadURL(`lumen://app/renderer/index.html${process.env.LUMEN_SMOKE || !IS_MAC ? '?solid=1' : ''}`);

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:|^mailto:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('lumen://app/')) {
      event.preventDefault();
      if (/^https?:|^mailto:/.test(url)) shell.openExternal(url);
    }
  });
  win.on('enter-full-screen', () => send('window:fullscreen', true));
  win.on('leave-full-screen', () => send('window:fullscreen', false));
  win.on('closed', () => { win = null; rendererReady = false; });
}

function buildMenu() {
  const cmd = (id) => () => send('menu:command', id);
  const template = [
    ...(IS_MAC ? [{
      label: app.name,
      submenu: [
        { role: 'about', label: 'About Lumen' },
        { type: 'separator' },
        { label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: cmd('settings') },
        { label: 'Check for Updates…', click: cmd('check-updates') },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'New Note', accelerator: 'CmdOrCtrl+N', click: cmd('new-note') },
        { label: 'New Flashcard', accelerator: 'CmdOrCtrl+Shift+N', click: cmd('new-card') },
        { type: 'separator' },
        { label: 'Quick Open…', accelerator: 'CmdOrCtrl+P', click: cmd('quick-open') },
        { label: 'Search in Notes…', accelerator: 'CmdOrCtrl+Shift+P', click: cmd('search') },
        { type: 'separator' },
        { label: 'Open File…', accelerator: 'CmdOrCtrl+O', click: cmd('open-file') },
        { label: 'Add Content…', accelerator: 'CmdOrCtrl+Shift+O', click: cmd('import') },
        { label: 'Change Space Folder…', click: cmd('choose-vault') },
        { label: 'All Spaces…', accelerator: 'CmdOrCtrl+Shift+H', click: cmd('go-spaces') },
        { type: 'separator' },
        { label: 'Close Tab', accelerator: 'CmdOrCtrl+W', click: cmd('close-tab') },
        ...(!IS_MAC ? [
          { type: 'separator' },
          { label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: cmd('settings') },
          { label: 'Check for Updates…', click: cmd('check-updates') },
          { type: 'separator' },
          { role: 'quit', label: 'Quit' },
        ] : []),
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo', label: 'Undo' }, { role: 'redo', label: 'Redo' },
        { type: 'separator' },
        { role: 'cut', label: 'Cut' }, { role: 'copy', label: 'Copy' }, { role: 'paste', label: 'Paste' },
        { role: 'pasteAndMatchStyle', label: 'Paste and Match Style' }, { role: 'selectAll', label: 'Select All' },
        { type: 'separator' },
        { label: 'Find in Document…', accelerator: 'CmdOrCtrl+F', click: cmd('find') },
        { label: 'Find Next', accelerator: 'CmdOrCtrl+G', click: cmd('find-next') },
        { label: 'Find Previous', accelerator: 'CmdOrCtrl+Shift+G', click: cmd('find-prev') },
      ],
    },
    {
      label: 'View',
      submenu: [
        { label: 'Home', accelerator: 'CmdOrCtrl+1', click: cmd('go-home') },
        { label: 'Flashcards', accelerator: 'CmdOrCtrl+2', click: cmd('go-cards') },
        { label: 'Quizzes', accelerator: 'CmdOrCtrl+3', click: cmd('go-quiz') },
        { label: 'Progress', accelerator: 'CmdOrCtrl+4', click: cmd('go-stats') },
        { label: 'AI Agent', accelerator: 'CmdOrCtrl+5', click: cmd('go-agent') },
        { type: 'separator' },
        { label: 'Toggle Sidebar', accelerator: 'CmdOrCtrl+\\', click: cmd('toggle-sidebar') },
        { label: 'Toggle Inspector', accelerator: 'CmdOrCtrl+Alt+I', click: cmd('toggle-inspector') },
        { label: 'Open Assistant', accelerator: 'CmdOrCtrl+L', click: cmd('open-assistant') },
        { label: 'Toggle Edit/Read', accelerator: 'CmdOrCtrl+E', click: cmd('toggle-edit') },
        { label: 'Select Area for AI', accelerator: 'CmdOrCtrl+Alt+S', click: cmd('toggle-area-select') },
        { label: 'Toggle Split View', accelerator: 'CmdOrCtrl+Shift+\\', click: cmd('toggle-split') },
        { label: 'Toggle PDF Thumbnails', accelerator: 'CmdOrCtrl+Alt+T', click: cmd('toggle-thumbs') },
        { type: 'separator' },
        { label: "Review Today's Cards", accelerator: 'CmdOrCtrl+R', click: cmd('review-due') },
        { type: 'separator' },
        { label: 'Actual Size', accelerator: 'CmdOrCtrl+0', click: cmd('zoom-reset') },
        { label: 'Zoom In', accelerator: 'CmdOrCtrl+Plus', click: cmd('zoom-in') },
        { label: 'Zoom Out', accelerator: 'CmdOrCtrl+-', click: cmd('zoom-out') },
        { type: 'separator' },
        { role: 'togglefullscreen', label: 'Full Screen' },
        { role: 'toggleDevTools', label: 'Developer Tools', accelerator: 'CmdOrCtrl+Alt+J' },
      ],
    },
    ...(IS_MAC ? [{ role: 'windowMenu', label: 'Window' }] : []),
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function registerIpc() {
  const handle = (channel, fn) => ipcMain.handle(channel, async (_e, ...args) => {
    try { return { ok: true, value: await fn(...args) }; } catch (err) {
      return { ok: false, error: err.message || String(err), code: err.code || undefined };
    }
  });

  handle('data:load', () => store.data);
  handle('data:save', async (data) => {
    const before = JSON.stringify([store.data.settings.vaultPath, store.data.settings.ignoreNames, store.data.settings.ignorePaths]);
    const prevProvider = store.data.settings.aiProvider;
    store.replace(data);
    const after = JSON.stringify([data.settings.vaultPath, data.settings.ignoreNames, data.settings.ignorePaths]);
    if (before !== after) {
      applyVaultConfig();
      await store.flush();
    }
    if (prevProvider !== data.settings.aiProvider) agent?.setProvider(data.settings.aiProvider || 'auto');
    if (data.settings.theme !== nativeTheme.themeSource) nativeTheme.themeSource = data.settings.theme === 'auto' ? 'system' : data.settings.theme;
  });
  ipcMain.on('data:save-sync', (event, data) => {
    store.replace(data);
    store.flushSync();
    event.returnValue = true;
  });

  handle('update:status', () => ({ ...updater.status, current: updater.info?.commit || null, builtAt: updater.info?.builtAt || null }));
  handle('update:check', () => updater.check({ manual: true }));
  handle('update:apply', () => updater.apply());

  handle('vault:choose', async (opts = {}) => {
    const res = await dialog.showOpenDialog(win, {
      title: opts?.title || 'Choose study folder',
      message: opts?.message || 'Choose the folder containing your courses (each subfolder is a course).',
      properties: ['openDirectory', 'createDirectory'],
      defaultPath: path.join(app.getPath('documents')),
    });
    return res.canceled ? null : res.filePaths[0];
  });
  handle('space:reveal', (spacePath) => {
    if (typeof spacePath !== 'string' || !spacePath) throw new Error('Invalid space.');
    const resolved = path.resolve(spacePath);
    const ok = Array.isArray(store.data.spaces) && store.data.spaces.some((s) => s?.path && path.resolve(s.path) === resolved);
    if (!ok) throw new Error('Space not found.');
    shell.showItemInFolder(resolved);
  });
  handle('vault:list', (rel) => vault.list(rel));
  handle('vault:stat', async (rel) => {
    const s = await fsp.stat(resolveFile(rel));
    return { size: s.size, mtime: s.mtimeMs, dir: s.isDirectory() };
  });
  handle('vault:readText', (rel, limit) => vault.readTextAbs(resolveFile(rel), limit));
  handle('vault:writeNote', (rel, text) => vault.writeNote(rel, text));
  handle('vault:rename', (rel, newBase) => vault.renameFile(rel, newBase));
  handle('vault:createNote', (dir, name) => vault.createNote(dir, name));
  handle('vault:createFolder', (dir, name) => vault.createFolder(dir, name));
  handle('vault:index', () => vault.getIndex());
  handle('vault:indexSubject', async (arg) => {
    const isObj = arg && typeof arg === 'object';
    const cleanId = String(isObj ? arg.subjectId : arg || '').trim();
    const forceSynthesize = Boolean(isObj && arg.force);
    const useAi = !(isObj && arg.useAi === false);
    if (!cleanId) return { files: {}, fileTopics: {}, topics: [], hasExams: false, examFiles: [], reindexedCount: 0, aiSynthesized: false, updatedAt: Date.now() };
    const spaceId = store.data.activeSpaceId || 'study-default';
    const cacheKey = `${spaceId}::${cleanId}`;
    if (!store.data.subjectIndex || typeof store.data.subjectIndex !== 'object') store.data.subjectIndex = {};
    const prev = store.data.subjectIndex[cacheKey] || null;
    const subjectName = store.data.settings?.subjects?.[cleanId]?.name || cleanId;
    const provider = store.data.settings?.aiProvider || 'auto';
    const aiReady = useAi && Boolean(ai.status(provider).available);
    const model = provider === 'opencode' ? store.data.settings?.opencodeModel : 'fast';
    const next = await indexSubjectIncremental({
      vault,
      subjectId: cleanId,
      subjectName,
      cacheEntry: prev,
      forceSynthesize,
      synthesizeTopics: aiReady
        ? ({ subjectName: sn, files, headings }) => ai.synthesizeTopics({ subjectName: sn, files, headings, provider, model })
        : null,
    });
    store.data.subjectIndex[cacheKey] = {
      files: next.files,
      fileTopics: next.fileTopics,
      topics: next.topics,
      hasExams: next.hasExams,
      examFiles: next.examFiles,
      aiSynthesized: Boolean(next.aiSynthesized),
      updatedAt: next.updatedAt,
    };
    store.replace(store.data);
    return next;
  });
  handle('vault:search', (q) => vault.search(q));
  handle('vault:backlinks', (rel) => vault.backlinks(rel));
  handle('vault:import', async (dirRel, sources) => {
    let files = sources;
    if (!files || !files.length) {
      const res = await dialog.showOpenDialog(win, {
        title: 'Add content',
        buttonLabel: 'Add',
        properties: ['openFile', 'multiSelections'],
      });
      if (res.canceled) return [];
      files = res.filePaths;
    }
    return vault.importFiles(dirRel, files);
  });

  handle('shell:open', (rel) => shell.openPath(resolveFile(rel)));
  handle('shell:reveal', (rel) => shell.showItemInFolder(resolveFile(rel)));
  handle('shell:external', (url) => (/^https?:|^mailto:/.test(url) ? shell.openExternal(url) : null));

  // Grava o .docx editado; o original é copiado para userData/docx-backups antes da primeira gravação.
  handle('docx:write', (rel, model) => docxFiles.writeDocx(vault.resolve(rel), model, { backupDir: path.join(app.getPath('userData'), 'docx-backups') }));
  handle('docx:create', (dir, name) => vault.createDocx(dir, name, (abs) => docxFiles.writeDocx(abs, { blocks: [] })));
  // Grava o .pptx editado; o original é copiado para userData/pptx-backups antes da primeira gravação.
  handle('pptx:write', (rel, model, opts) => pptxFiles.writePptx(vault.resolve(rel), model, {
    backupDir: path.join(app.getPath('userData'), 'pptx-backups'),
    sourcePath: opts?.sourcePath ? resolveFile(opts.sourcePath) : undefined,
  }));
  handle('pptx:create', (dir, name) => vault.createPptx(dir, name, (abs) => pptxFiles.writePptx(abs, pptxFiles.emptyModel())));
  handle('pptx:copyName', (rel) => vault.freeName(rel, ' (edited)'));
  handle('typst:compile', (rel) => {
    const abs = resolveFile(rel);
    return compileTypst(abs, path.isAbsolute(rel) ? path.dirname(abs) : vault.root);
  });
  handle('typst:upgrade', () => upgradeTypst());
  handle('ipynb:write', (rel, text) => vault.writeIpynb(rel, text, { backupDir: path.join(app.getPath('userData'), 'ipynb-backups') }));
  handle('ipynb:copyName', (rel) => vault.freeName(rel, ' (edited)'));
  handle('docx:copyName', (rel) => vault.freeName(rel, ' (edited)'));

  handle('doc:exportPdf', async (rel, html) => {
    if (!/\.pdf$/i.test(rel)) throw new Error('Invalid PDF path.');
    const target = await vault.freeName(rel, '');
    const data = await htmlToPdf(html);
    await fsp.writeFile(vault.resolve(target), data);
    return target;
  });

  handle('agent:status', () => agent.status());
  handle('agent:authStatus', () => agent.authStatus());
  handle('agent:authenticate', (opts) => agent.authenticate(opts));
  handle('agent:cancelAuth', () => agent.cancelAuth());
  handle('agent:logout', () => agent.logout());
  handle('agent:new', (opts) => agent.newChat({ ...opts, absPath: opts.path ? resolveFile(opts.path) : null }));
  handle('ui:zoom', (dir) => setZoom(dir === 'in' ? zoomFactor + ZOOM_STEP : dir === 'out' ? zoomFactor - ZOOM_STEP : 1));
  handle('ui:captureRegion', async (rect) => {
    if (!win || win.isDestroyed()) throw new Error('Window unavailable.');
    const zoom = win.webContents.getZoomFactor() || 1;
    const bounds = win.getContentBounds();
    const rx = Number(rect?.x);
    const ry = Number(rect?.y);
    const rw = Number(rect?.width);
    const rh = Number(rect?.height);
    if (![rx, ry, rw, rh].every(Number.isFinite) || rw < 4 || rh < 4) {
      throw new Error('Invalid selection region.');
    }
    const x = Math.max(0, Math.floor(rx * zoom));
    const y = Math.max(0, Math.floor(ry * zoom));
    const maxW = Math.max(1, bounds.width - x);
    const maxH = Math.max(1, bounds.height - y);
    const width = Math.min(maxW, Math.max(1, Math.ceil(rw * zoom)));
    const height = Math.min(maxH, Math.max(1, Math.ceil(rh * zoom)));
    let img = await win.webContents.capturePage({ x, y, width, height });
    const sz = img.getSize();
    if (sz.width > 1600) img = img.resize({ width: 1600, quality: 'good' });
    const outSz = img.getSize();
    return {
      data: img.toPNG().toString('base64'),
      mimeType: 'image/png',
      width: outSz.width,
      height: outSz.height,
    };
  });
  handle('app:ready', () => {
    rendererReady = true;
    const files = [];
    while (pendingOpenFiles.length) {
      const target = resolveOpenTarget(pendingOpenFiles.shift());
      if (target && !files.includes(target)) files.push(target);
    }
    return files;
  });
  handle('app:openDialog', async () => {
    const res = await dialog.showOpenDialog(win, {
      title: 'Open file',
      properties: ['openFile', 'multiSelections'],
    });
    if (res.canceled) return [];
    return res.filePaths.map((p) => resolveOpenTarget(p)).filter(Boolean);
  });
  handle('agent:resume', (opts) => agent.resumeChat(opts));
  handle('agent:folder', (rel) => agent.folderContext(rel));
  // Conversas do Início (histórico), em userData/chats.
  handle('chats:list', () => chats.list());
  handle('chats:get', (id) => chats.get(id));
  handle('chats:save', (chat) => chats.save(chat));
  handle('chats:delete', (id) => chats.delete(id));
  handle('chats:convertHeic', async ({ data } = {}) => {
    if (typeof data !== 'string' || !data) throw new Error('Invalid HEIC image.');
    return convertHeicToJpeg(Buffer.from(data, 'base64'));
  });
  handle('agent:prompt', (opts) => agent.prompt(opts));
  handle('agent:cancel', (chatId) => agent.cancel(chatId));
  handle('agent:config', (opts) => agent.setConfig(opts));
  handle('agent:close', (chatId) => agent.close(chatId));
  ipcMain.on('agent:reply', (_e, { requestId, result, error }) => {
    const w = rendererWaits.get(requestId);
    if (!w) return;
    rendererWaits.delete(requestId);
    if (error) w.reject(new Error(error)); else w.resolve(result);
  });

  handle('zip:list', (rel) => zip.listEntries(resolveFile(rel)));
  handle('zip:readText', (rel, entry) => zip.readEntryText(resolveFile(rel), entry));

  // Dados para ligar um agente de IA ao servidor MCP do Lumen. O próprio binário do app
  // executa o servidor (ELECTRON_RUN_AS_NODE), então não é preciso ter Node instalado.
  handle('agent:info', () => {
    const serverPath = app.isPackaged ? path.join(process.resourcesPath, 'mcp', 'server.js') : path.join(APP_ROOT, 'mcp', 'server.js');
    return {
      command: process.execPath,
      args: [serverPath],
      env: { ELECTRON_RUN_AS_NODE: '1', LUMEN_DATA: store.file },
      serverExists: fs.existsSync(serverPath),
      vaultPath: store.data.settings.vaultPath,
    };
  });

  handle('agent:detectClients', () => mcpInstaller.detectAgentClients());

  handle('agent:installMcp', ({ clientId, customPath } = {}) => {
    const serverPath = app.isPackaged ? path.join(process.resourcesPath, 'mcp', 'server.js') : path.join(APP_ROOT, 'mcp', 'server.js');
    if (!fs.existsSync(serverPath)) throw new Error('MCP server not found in this installation.');
    const entry = {
      command: process.execPath,
      args: [serverPath],
      env: { ELECTRON_RUN_AS_NODE: '1', LUMEN_DATA: store.file },
    };
    return mcpInstaller.installMcpForClient(clientId, entry, { customPath });
  });

  handle('agent:chooseMcpFile', async () => {
    const res = await dialog.showOpenDialog(win, {
      title: 'Choose MCP configuration file',
      message: "Select your agent's JSON configuration file.",
      properties: ['openFile', 'createDirectory'],
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    return res.canceled ? null : res.filePaths[0];
  });

  handle('ai:status', () => ({ ...ai.status(store.data.settings.aiProvider || 'auto'), agy: agent.authStatus() }));
  handle('ai:models', () => listOpenCodeModels());
  handle('ai:installOpenCode', async () => {
    const res = await installOpenCode();
    const serverPath = app.isPackaged ? path.join(process.resourcesPath, 'mcp', 'server.js') : path.join(APP_ROOT, 'mcp', 'server.js');
    if (fs.existsSync(serverPath)) {
      await mcpInstaller.installMcpForClient('opencode', {
        command: process.execPath,
        args: [serverPath],
        env: { ELECTRON_RUN_AS_NODE: '1', LUMEN_DATA: store.file },
      }).catch(() => {});
    }
    return res;
  });
  handle('ai:generate', (opts) => {
    const provider = store.data.settings.aiProvider || 'auto';
    const effective = ai.status(provider).provider;
    const model = effective === 'opencode'
      ? (store.data.settings.opencodeModel || '')
      : (store.data.settings.aiModel || 'fast');
    if (opts.subjectId && !opts.path) {
      const subjectDir = vault.resolve(opts.subjectId);
      const subjectName = store.data.settings?.subjects?.[opts.subjectId]?.name || opts.subjectId;
      return ai.generate({ ...opts, subjectDir, subjectName, provider, model });
    }
    return ai.generate({ ...opts, absPath: resolveFile(opts.path), provider, model });
  });
  handle('ai:cancel', (id) => ai.cancel(id));

  // Usado pelo contador de tempo de estudo: só conta com a janela em foco e o usuário ativo.
  handle('system:activity', () => ({
    idle: powerMonitor.getSystemIdleTime(),
    focused: Boolean(win && win.isFocused()),
  }));

  handle('app:helpAsk', (payload) => askLumenHelp({ ...(payload || {}), ai, settings: store.data.settings }));

  handle('web:status', () => (webAuth ? webAuth.getPublicStatus() : []));
  handle('web:login', ({ url } = {}) => {
    if (!webScraper) throw new Error('Web scraper unavailable.');
    return webScraper.login({ url });
  });
  handle('web:disconnect', async (origin) => {
    const norm = normalizeOrigin(origin) || String(origin || '').trim();
    if (!norm) return { ok: false };
    try {
      const ses = session.fromPartition(WEB_PARTITION);
      await ses.clearStorageData({ origin: norm });
    } catch {}
    webAuth?.clearOrigin(norm);
    return { ok: true };
  });
  handle('web:dockState', () => (webTabs ? webTabs.getDockState() : { visible: false, mode: 'agent', tabId: null, url: '', title: '', action: '', canGoBack: false, hasTab: false }));
  handle('web:setDockBounds', (bounds) => (webTabs ? webTabs.setDockBounds(bounds) : null));
  handle('web:setDockVisible', ({ visible, mode } = {}) => (webTabs ? webTabs.setDockVisible(Boolean(visible), { mode }) : null));
  handle('web:dockBack', () => (webTabs ? webTabs.dockGoBack() : { ok: false }));
  handle('web:dockReload', () => (webTabs ? webTabs.dockReload() : { ok: false }));
  handle('web:resumeTakeover', () => (webTabs ? webTabs.resumeTakeover() : { ok: false }));
  handle('web:hints', () => (siteHints ? siteHints.list() : []));
  handle('web:clearHint', (domain) => ({ ok: Boolean(siteHints?.clear(domain)) }));
}

async function clickElementInWebContents(webContents, needle) {
  return webContents.executeJavaScript(`((qRaw) => {
    const q = String(qRaw || '').toLowerCase().trim();
    if (!q) return false;
    const roots = [];
    const seen = new Set();
    const walk = (r) => {
      if (!r || seen.has(r)) return;
      seen.add(r);
      roots.push(r);
      try {
        for (const el of r.querySelectorAll('*')) {
          if (el.shadowRoot) walk(el.shadowRoot);
          if (el.tagName === 'IFRAME') { try { if (el.contentDocument) walk(el.contentDocument); } catch {} }
        }
      } catch {}
    };
    walk(document);
    const candidates = [];
    for (const r of roots) {
      for (const el of r.querySelectorAll('a, button, [role="button"], [role="link"], li, [tabindex]')) {
        const txt = String(el.innerText || el.textContent || el.getAttribute('aria-label') || el.getAttribute('title') || '').replace(/\\s+/g, ' ').trim().toLowerCase();
        if (!txt) continue;
        if (txt === q) { el.click(); return true; }
        if (txt.includes(q)) candidates.push({ el, len: txt.length });
      }
    }
    if (candidates.length) {
      candidates.sort((a, b) => a.len - b.len);
      candidates[0].el.click();
      return true;
    }
    return false;
  })(${JSON.stringify(needle)})`);
}

async function loadWebPageInSession(url, { clickText = '', clickSteps = [], collectSteps = false, scrollToBottom = false, waitMs = 0 } = {}) {
  const loader = new BrowserWindow({
    show: false,
    width: 1280,
    height: 860,
    webPreferences: {
      partition: WEB_PARTITION,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });
  let status = 200;
  let lastUrl = url;
  const waitStopLoading = (timeoutMs = 10000) => new Promise((resolve) => {
    let done = false;
    const finish = () => { if (!done) { done = true; clearTimeout(timer); resolve(); } };
    const timer = setTimeout(finish, timeoutMs);
    loader.webContents.once('did-stop-loading', finish);
  });

  const extractScript = `(() => {
    const roots = [];
    const seenRoots = new Set();
    const collectRoots = (root) => {
      if (!root || seenRoots.has(root)) return;
      seenRoots.add(root);
      roots.push(root);
      let all = [];
      try { all = root.querySelectorAll('*'); } catch { return; }
      for (const el of all) {
        if (el.shadowRoot) collectRoots(el.shadowRoot);
        if (el.tagName === 'IFRAME') {
          try { if (el.contentDocument) collectRoots(el.contentDocument); } catch {}
        }
      }
    };
    collectRoots(document);

    let hasPasswordInput = false;
    const textChunks = [];
    const links = [];
    const seenLinks = new Set();
    const buttons = [];
    const seenBtns = new Set();

    const pushLink = (rawHref, label) => {
      if (!rawHref || links.length >= 150) return;
      let abs = '';
      try { abs = new URL(rawHref, location.href).href; } catch { return; }
      if (!/^https?:\\/\\//i.test(abs) || seenLinks.has(abs)) return;
      seenLinks.add(abs);
      const clean = abs.split('#')[0].split('?')[0].toLowerCase();
      const m = clean.match(/\\.([a-z0-9]{1,8})$/);
      const ext = m ? m[1] : '';
      const kind = ['pdf','pptx','ppt','docx','doc','xlsx','zip','md','txt','ipynb','csv'].includes(ext)
        ? ext
        : (/pdf/i.test(label || '') ? 'pdf' : 'page');
      links.push({ text: String(label || '').replace(/\\s+/g, ' ').trim().slice(0, 140) || abs, url: abs, kind });
    };

    const collectText = (node) => {
      if (!node) return;
      if (node.nodeType === 3) {
        const t = node.nodeValue?.replace(/\\s+/g, ' ').trim();
        if (t) textChunks.push(t);
        return;
      }
      if (node.nodeType !== 1 && node.nodeType !== 11) return;
      if (node.nodeType === 1) {
        const tag = node.tagName;
        if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || node.hidden) return;
        if (node.shadowRoot) collectText(node.shadowRoot);
        if (tag === 'IFRAME') {
          try { if (node.contentDocument?.body) collectText(node.contentDocument.body); } catch {}
        }
      }
      for (const child of node.childNodes) collectText(child);
    };
    if (document.body) collectText(document.body);

    for (const root of roots) {
      try {
        if (root.querySelector('input[type="password"]')) hasPasswordInput = true;
        for (const a of root.querySelectorAll('a[href], [data-href], [data-url]')) {
          const href = a.getAttribute('href') || a.getAttribute('data-href') || a.getAttribute('data-url');
          pushLink(href, a.innerText || a.textContent || a.getAttribute('title') || a.getAttribute('aria-label'));
        }
        for (const el of root.querySelectorAll('iframe[src], embed[src], object[data]')) {
          pushLink(el.getAttribute('src') || el.getAttribute('data'), el.getAttribute('title') || 'Embedded material');
        }
        for (const b of root.querySelectorAll('button, [role="button"], [role="link"], a:not([href])')) {
          if (buttons.length >= 60) break;
          const label = String(b.innerText || b.textContent || b.getAttribute('aria-label') || b.getAttribute('title') || '').replace(/\\s+/g, ' ').trim().slice(0, 120);
          if (!label || seenBtns.has(label)) continue;
          seenBtns.add(label);
          buttons.push({ text: label });
        }
      } catch {}
    }
    return {
      hasPasswordInput,
      text: textChunks.join(' ').slice(0, 25000),
      links,
      buttons,
    };
  })()`;

  try {
    loader.webContents.on('did-navigate', (_e, navUrl, httpResponseCode) => {
      if (navUrl) lastUrl = navUrl;
      if (httpResponseCode) status = httpResponseCode;
    });
    loader.webContents.on('did-redirect-navigation', (_e, navUrl) => {
      if (navUrl) lastUrl = navUrl;
    });
    loader.webContents.on('did-start-navigation', (_e, navUrl, _inPage, isMainFrame) => {
      if (isMainFrame && navUrl) lastUrl = navUrl;
    });

    try {
      await loader.loadURL(url);
    } catch (err) {
      if (!/ERR_ABORTED|-3\b/i.test(String(err?.message || ''))) throw err;
      await waitStopLoading(8000);
    }

    const extraWait = Math.min(Math.max(Number(waitMs) || 0, 0), 8000);
    if (extraWait) await new Promise((r) => setTimeout(r, extraWait));

    // Aguarda SPAs / Web Components (Shadow DOM) renderizarem conteúdo dinâmico.
    let data = { hasPasswordInput: false, text: '', links: [], buttons: [] };
    for (let attempt = 0; attempt < 15; attempt += 1) {
      const currentUrl = loader.webContents.getURL() || lastUrl;
      if (isAuthRequiredResponse({ status, url, finalUrl: currentUrl, title: loader.webContents.getTitle() })) {
        break;
      }
      try { data = await loader.webContents.executeJavaScript(extractScript); } catch {}
      if (data.hasPasswordInput || data.text.length > 150 || data.links.length > 0 || data.buttons.length > 2) {
        if (attempt >= 2) break;
      }
      await new Promise((r) => setTimeout(r, 400));
    }

    if (scrollToBottom) {
      await loader.webContents.executeJavaScript(`window.scrollTo(0, document.body?.scrollHeight || 0)`).catch(() => {});
      await new Promise((r) => setTimeout(r, 800));
      try { data = await loader.webContents.executeJavaScript(extractScript); } catch {}
    }

    const steps = [...(Array.isArray(clickSteps) ? clickSteps : []), ...(clickText ? [clickText] : [])]
      .map((s) => String(s || '').trim())
      .filter(Boolean);
    const sections = [];
    if (steps.length && collectSteps) {
      sections.push({
        step: 'Initial',
        title: loader.webContents.getTitle() || url,
        text: data.text,
        links: data.links,
      });
    }

    for (const stepText of steps) {
      const clicked = await clickElementInWebContents(loader.webContents, stepText).catch(() => false);
      if (!clicked) continue;
      await new Promise((r) => setTimeout(r, 1500));
      try { data = await loader.webContents.executeJavaScript(extractScript); } catch {}
      if (collectSteps) {
        sections.push({
          step: stepText,
          title: loader.webContents.getTitle() || stepText,
          text: data.text,
          links: data.links,
        });
      }
    }

    const finalUrl = loader.webContents.getURL() || lastUrl || url;
    const title = loader.webContents.getTitle() || finalUrl;
    return { status, url, finalUrl, title, ...data, ...(sections.length ? { sections } : {}) };
  } finally {
    if (!loader.isDestroyed()) loader.destroy();
  }
}

async function downloadViaBrowserInSession({ url = '', pageUrl = '', clickText = '', destDirAbs, filename = '', overwrite = false }) {
  const ses = session.fromPartition(WEB_PARTITION);
  const dlWin = new BrowserWindow({
    show: false,
    width: 1200,
    height: 800,
    webPreferences: {
      partition: WEB_PARTITION,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });

  let status = 200;
  let lastUrl = pageUrl || url;
  const waitStopLoading = (timeoutMs = 10000) => new Promise((resolve) => {
    let done = false;
    const finish = () => { if (!done) { done = true; clearTimeout(timer); resolve(); } };
    const timer = setTimeout(finish, timeoutMs);
    dlWin.webContents.once('did-stop-loading', finish);
  });

  let onWillDownload = null;
  try {
    dlWin.webContents.on('did-navigate', (_e, navUrl, httpResponseCode) => {
      if (navUrl) lastUrl = navUrl;
      if (httpResponseCode) status = httpResponseCode;
    });
    dlWin.webContents.on('did-redirect-navigation', (_e, navUrl) => {
      if (navUrl) lastUrl = navUrl;
    });

    const loadTarget = pageUrl || (url ? new URL(url).origin : '');
    if (loadTarget) {
      try {
        await dlWin.loadURL(loadTarget);
      } catch (err) {
        if (!/ERR_ABORTED|-3\b/i.test(String(err?.message || ''))) throw err;
        await waitStopLoading(8000);
      }
      await new Promise((r) => setTimeout(r, 1200));
      const nowUrl = dlWin.webContents.getURL() || lastUrl;
      const hasPass = await dlWin.webContents.executeJavaScript(`Boolean(document.querySelector('input[type="password"]'))`).catch(() => false);
      if (isAuthRequiredResponse({ status, url: loadTarget, finalUrl: nowUrl, title: dlWin.webContents.getTitle(), hasPasswordInput: hasPass })) {
        return { ok: false, needsAuth: true };
      }
    }

    const dlResult = await new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) { settled = true; reject(new Error('Timed out waiting for the portal download to start.')); }
      }, 45000);

      onWillDownload = (_event, item, webContents) => {
        if (webContents !== dlWin.webContents) return;
        const suggested = filename || item.getFilename() || 'material';
        const destAbs = uniqueDestPath(destDirAbs, suggested, overwrite);
        const tmpAbs = `${destAbs}.lumen-tmp`;
        const contentType = item.getMimeType?.() || 'application/octet-stream';
        item.setSavePath(tmpAbs);
        item.once('done', (_ev, state) => {
          clearTimeout(timer);
          if (settled) return;
          settled = true;
          if (state === 'completed') {
            try {
              fs.renameSync(tmpAbs, destAbs);
              const stat = fs.statSync(destAbs);
              resolve({ ok: true, destAbs, bytes: stat.size, contentType });
            } catch (err) {
              reject(err);
            }
          } else {
            try { fs.unlinkSync(tmpAbs); } catch {}
            reject(new Error(`Download interrupted (${state}).`));
          }
        });
      };

      ses.on('will-download', onWillDownload);

      if (clickText) {
        clickElementInWebContents(dlWin.webContents, clickText).then((clicked) => {
          if (!clicked && !settled) {
            clearTimeout(timer);
            settled = true;
            reject(new Error(`Could not find the "${clickText}" button on the page to download.`));
          }
        }).catch((err) => {
          if (!settled) { clearTimeout(timer); settled = true; reject(err); }
        });
      } else if (url) {
        dlWin.webContents.downloadURL(url);
      } else {
        clearTimeout(timer);
        settled = true;
        reject(new Error('No URL or button provided for download.'));
      }
    });

    return dlResult;
  } finally {
    if (onWillDownload) ses.removeListener('will-download', onWillDownload);
    if (!dlWin.isDestroyed()) dlWin.destroy();
  }
}

function openWebLoginWindow(targetUrl) {
  return new Promise((resolve) => {
    const authWin = new BrowserWindow({
      width: 980,
      height: 740,
      parent: win && !win.isDestroyed() ? win : undefined,
      title: 'Sign in to portal — Close this window after signing in',
      autoHideMenuBar: true,
      webPreferences: {
        partition: WEB_PARTITION,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
      },
    });
    const targetOrigin = normalizeOrigin(targetUrl);
    let lastUrl = targetUrl;
    let lastTitle = '';
    let visitedLogin = false;
    let settled = false;

    const finish = async (authenticated) => {
      if (settled) return;
      settled = true;
      resolve({ authenticated, finalUrl: lastUrl, title: lastTitle });
    };

    authWin.webContents.on('did-navigate', (_e, navUrl) => {
      lastUrl = navUrl || lastUrl;
      lastTitle = authWin.webContents.getTitle() || lastTitle;
      if (isAuthRequiredResponse({ url: targetUrl, finalUrl: lastUrl, title: lastTitle })) {
        visitedLogin = true;
      }
    });

    authWin.webContents.on('did-finish-load', async () => {
      lastUrl = authWin.webContents.getURL() || lastUrl;
      lastTitle = authWin.webContents.getTitle() || lastTitle;
      if (visitedLogin && targetOrigin && normalizeOrigin(lastUrl) === targetOrigin) {
        try {
          await new Promise((r) => setTimeout(r, 1200));
          if (authWin.isDestroyed()) return;
          const nowUrl = authWin.webContents.getURL() || lastUrl;
          const hasPass = await authWin.webContents.executeJavaScript(`Boolean(document.querySelector('input[type="password"]'))`);
          if (!hasPass && !isAuthRequiredResponse({ url: targetUrl, finalUrl: nowUrl, title: authWin.webContents.getTitle() })) {
            authWin.close();
          }
        } catch {}
      }
    });

    authWin.on('closed', async () => {
      let hasCookies = false;
      try {
        const cookies = await session.fromPartition(WEB_PARTITION).cookies.get({ url: targetUrl });
        hasCookies = Array.isArray(cookies) && cookies.length > 0;
      } catch {}
      const stillLogin = isAuthRequiredResponse({ url: targetUrl, finalUrl: lastUrl, title: lastTitle });
      finish(Boolean(hasCookies || (visitedLogin && !stillLogin)));
    });

    authWin.loadURL(targetUrl).catch(() => finish(false));
  });
}

app.setName('Lumen');
// Ganchos de desenvolvimento: dados isolados e roteiro de teste de fumaça (ver scripts/smoke.js).
if (process.env.LUMEN_USER_DATA) app.setPath('userData', path.resolve(process.env.LUMEN_USER_DATA));

// No macOS, open-file pode disparar antes de app.whenReady() quando o usuário abre um arquivo pelo Finder.
app.on('open-file', (event, filePath) => {
  event.preventDefault();
  queueOrOpenFile(filePath);
});

for (const arg of process.argv.slice(app.isPackaged ? 1 : 2)) {
  if (arg && !arg.startsWith('-')) pendingOpenFiles.push(path.resolve(arg));
}

const gotLock = (process.env.LUMEN_SMOKE || process.env.LUMEN_USER_DATA) ? true : app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
    for (const arg of argv.slice(app.isPackaged ? 1 : 2)) {
      if (arg && !arg.startsWith('-')) queueOrOpenFile(arg);
    }
  });

  app.whenReady().then(() => {
    store = new Store(app.getPath('userData'));
    store.load();
    agyAuth = new AgyAuthStore({ userData: app.getPath('userData') });
    webAuth = new WebAuthStore({ userData: app.getPath('userData') });
    siteHints = new SiteHintsStore({ userData: app.getPath('userData') });
    webTabs = new WebTabManager({
      vault,
      webAuth,
      siteHints,
      getMainWindow: () => win,
      getSession: () => session.fromPartition(WEB_PARTITION),
      uniqueDestPath,
      onVaultChanged: (paths) => send('vault:changed', paths),
      onDockState: (st) => send('web:dockState', st),
    });
    webScraper = new WebScraper({
      vault,
      webAuth,
      webTabs,
      siteHints,
      getSession: () => session.fromPartition(WEB_PARTITION),
      loadPageFn: loadWebPageInSession,
      openLoginWindowFn: openWebLoginWindow,
      downloadViaBrowserFn: downloadViaBrowserInSession,
      onVaultChanged: (paths) => send('vault:changed', paths),
    });
    if (seedExampleSpaces({ userDataDir: app.getPath('userData'), data: store.data })) store.flush();
    loadZoom();
    const theme = store.data.settings.theme;
    nativeTheme.themeSource = theme === 'auto' ? 'system' : theme;
    if (IS_WIN) {
      nativeTheme.on('updated', () => {
        if (win && !win.isDestroyed()) {
          win.setTitleBarOverlay?.(titleBarOverlayColors());
          win.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#1e1e20' : '#ffffff');
        }
      });
    }
    vault.onChange = (paths) => send('vault:changed', paths);
    applyVaultConfig();
    registerProtocol();
    updater = new Updater({ onStatus: (status) => send('update:status', status) });
    chats = new ChatStore(path.join(app.getPath('userData'), 'chats'));
    agent = new AgentHost({
      appRoot: APP_ROOT,
      isPackaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
      dataFile: store.file,
      send,
      askRenderer,
      vault,
      agyAuth,
      webScraper,
      htmlToPdf,
      onVaultChanged: (paths) => send('vault:changed', paths),
      getProvider: () => store.data.settings.aiProvider || 'auto',
    });
    registerIpc();
    buildMenu();
    createWindow();
    updater.start();
    if (process.env.LUMEN_SMOKE) require(path.resolve(process.env.LUMEN_SMOKE))({ win, app, store });
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  });
}

app.on('before-quit', () => { if (store) store.flushSync(); webTabs?.dispose(); agent?.dispose(); });
app.on('window-all-closed', () => app.quit());
