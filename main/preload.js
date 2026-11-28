const { contextBridge, ipcRenderer, webUtils } = require('electron');

const invoke = async (channel, ...args) => {
  const res = await ipcRenderer.invoke(channel, ...args);
  if (!res.ok) {
    const err = new Error(res.error);
    if (res.code) err.code = res.code;
    if (res.actionUrl) err.actionUrl = res.actionUrl;
    throw err;
  }
  return res.value;
};

contextBridge.exposeInMainWorld('lumen', {
  data: {
    load: () => invoke('data:load'),
    save: (data) => invoke('data:save', data),
    saveSync: (data) => ipcRenderer.sendSync('data:save-sync', data),
  },
  vault: {
    choose: (opts) => invoke('vault:choose', opts),
    list: (rel) => invoke('vault:list', rel),
    stat: (rel) => invoke('vault:stat', rel),
    readText: (rel, limit) => invoke('vault:readText', rel, limit),
    writeNote: (rel, text) => invoke('vault:writeNote', rel, text),
    rename: (rel, newBase) => invoke('vault:rename', rel, newBase),
    createNote: (dir, name) => invoke('vault:createNote', dir, name),
    createFolder: (dir, name) => invoke('vault:createFolder', dir, name),
    index: () => invoke('vault:index'),
    search: (q) => invoke('vault:search', q),
    backlinks: (rel) => invoke('vault:backlinks', rel),
    importFiles: (dir, sources) => invoke('vault:import', dir, sources),
    onChanged: (fn) => ipcRenderer.on('vault:changed', (_e, paths) => fn(paths)),
  },
  shell: {
    open: (rel) => invoke('shell:open', rel),
    reveal: (rel) => invoke('shell:reveal', rel),
    external: (url) => invoke('shell:external', url),
  },
  spaces: {
    reveal: (spacePath) => invoke('space:reveal', spacePath),
  },
  typst: {
    compile: (rel) => invoke('typst:compile', rel),
    upgrade: () => invoke('typst:upgrade'),
  },
  ipynb: {
    write: (rel, text) => invoke('ipynb:write', rel, text),
    copyName: (rel) => invoke('ipynb:copyName', rel),
  },
  docx: {
    write: (rel, model) => invoke('docx:write', rel, model),
    create: (dir, name) => invoke('docx:create', dir, name),
    copyName: (rel) => invoke('docx:copyName', rel),
  },
  pptx: {
    write: (rel, model, opts) => invoke('pptx:write', rel, model, opts),
    create: (dir, name) => invoke('pptx:create', dir, name),
    copyName: (rel) => invoke('pptx:copyName', rel),
  },
  doc: {
    exportPdf: (rel, html) => invoke('doc:exportPdf', rel, html),
  },
  chats: {
    list: () => invoke('chats:list'),
    get: (id) => invoke('chats:get', id),
    save: (chat) => invoke('chats:save', chat),
    delete: (id) => invoke('chats:delete', id),
  },
  agent: {
    status: () => invoke('agent:status'),
    newChat: (opts) => invoke('agent:new', opts),
    resume: (opts) => invoke('agent:resume', opts),
    folder: (rel) => invoke('agent:folder', rel),
    prompt: (opts) => invoke('agent:prompt', opts),
    steer: (opts) => invoke('agent:steer', opts),
    cancel: (chatId) => invoke('agent:cancel', chatId),
    setConfig: (opts) => invoke('agent:config', opts),
    close: (chatId) => invoke('agent:close', chatId),
    signIn: () => invoke('agent:signIn'),
    cancelSignIn: () => invoke('agent:cancelSignIn'),
    signOut: () => invoke('agent:signOut'),
    info: () => invoke('agent:info'),
    onUpdate: (fn) => ipcRenderer.on('agent:update', (_e, msg) => fn(msg)),
    onAuthChanged: (fn) => ipcRenderer.on('agent:auth-changed', (_e, st) => fn(st)),
    // Pedidos do main que esperam resposta: o retorno de `fn` (ou a exceção) volta como resposta.
    onRequest: (channel, fn) => ['agent:tool', 'agent:permission'].includes(channel) && ipcRenderer.on(channel, async (_e, msg) => {
      try { ipcRenderer.send('agent:reply', { requestId: msg.requestId, result: await fn(msg) }); } catch (err) { ipcRenderer.send('agent:reply', { requestId: msg.requestId, error: err.message || String(err) }); }
    }),
  },
  zip: {
    list: (rel) => invoke('zip:list', rel),
    readText: (rel, entry) => invoke('zip:readText', rel, entry),
  },
  ai: {
    status: () => invoke('ai:status'),
    generate: (opts) => invoke('ai:generate', opts),
    cancel: (id) => invoke('ai:cancel', id),
  },
  system: {
    activity: () => invoke('system:activity'),
    pathForFile: (file) => webUtils.getPathForFile(file),
  },
  update: {
    status: () => invoke('update:status'),
    check: () => invoke('update:check'),
    apply: () => invoke('update:apply'),
    onStatus: (fn) => ipcRenderer.on('update:status', (_e, status) => fn(status)),
  },
  zoomUI: (dir) => invoke('ui:zoom', dir),
  captureRegion: (rect) => invoke('ui:captureRegion', rect),
  app: {
    ready: () => invoke('app:ready'),
    openDialog: () => invoke('app:openDialog'),
    onOpenFile: (fn) => ipcRenderer.on('app:open-file', (_e, filePath) => fn(filePath)),
  },
  onMenu: (fn) => ipcRenderer.on('menu:command', (_e, id) => fn(id)),
  onFullscreen: (fn) => ipcRenderer.on('window:fullscreen', (_e, on) => fn(on)),
});
