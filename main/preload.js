const { contextBridge, ipcRenderer, webUtils } = require('electron');

const invoke = async (channel, ...args) => {
  const res = await ipcRenderer.invoke(channel, ...args);
  if (!res.ok) throw new Error(res.error);
  return res.value;
};

contextBridge.exposeInMainWorld('lumen', {
  data: {
    load: () => invoke('data:load'),
    save: (data) => invoke('data:save', data),
    saveSync: (data) => ipcRenderer.sendSync('data:save-sync', data),
  },
  vault: {
    choose: () => invoke('vault:choose'),
    list: (rel) => invoke('vault:list', rel),
    stat: (rel) => invoke('vault:stat', rel),
    readText: (rel) => invoke('vault:readText', rel),
    writeNote: (rel, text) => invoke('vault:writeNote', rel, text),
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
  docx: {
    read: (rel) => invoke('docx:read', rel),
    write: (rel, model) => invoke('docx:write', rel, model),
    create: (dir, name) => invoke('docx:create', dir, name),
    copyName: (rel) => invoke('docx:copyName', rel),
  },
  zip: {
    list: (rel) => invoke('zip:list', rel),
    readText: (rel, entry) => invoke('zip:readText', rel, entry),
  },
  agent: { info: () => invoke('agent:info') },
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
  onMenu: (fn) => ipcRenderer.on('menu:command', (_e, id) => fn(id)),
  onFullscreen: (fn) => ipcRenderer.on('window:fullscreen', (_e, on) => fn(on)),
});
