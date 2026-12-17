// The renderer's only door to the main process.
const { contextBridge, ipcRenderer, webUtils } = require('electron');
const on = (ch, fn) => { const h = (_e, ...a) => fn(...a); ipcRenderer.on(ch, h); return () => ipcRenderer.removeListener(ch, h); };
contextBridge.exposeInMainWorld('sme', {
  pickSong: () => ipcRenderer.invoke('song:pick'),
  readSong: file => ipcRenderer.invoke('song:read', file),
  cacheGet: hash => ipcRenderer.invoke('cache:get', hash),
  cachePut: (hash, data) => ipcRenderer.invoke('cache:put', hash, data),
  analyse: (samples, opts) => ipcRenderer.invoke('analyse', samples, opts),
  saveText: (name, text) => ipcRenderer.invoke('save:text', name, text),
  saveWav: (name, bytes) => ipcRenderer.invoke('save:wav', name, bytes),
  info: () => ipcRenderer.invoke('app:info'),
  idState: () => ipcRenderer.invoke('id:state'),
  identify: fp => ipcRenderer.invoke('id:identify', fp),
  idLink: () => ipcRenderer.invoke('id:link'),
  idLinkStatus: () => ipcRenderer.invoke('id:linkStatus'),
  idSetUser: key => ipcRenderer.invoke('id:setUser', key),
  findLinks: q => ipcRenderer.invoke('links:find', q),
  findLyrics: q => ipcRenderer.invoke('lyrics:find', q),
  openLink: url => ipcRenderer.invoke('links:open', url),
  fxModule: file => ipcRenderer.invoke('fx:module', file),
  bootStep: (id, detail) => ipcRenderer.send('boot:step', id, detail),
  bootDone: () => ipcRenderer.send('boot:done'),
  onMenu: fn => on('menu', fn),
  onOpenFile: fn => on('open-file', fn),
  onProgress: fn => on('analyse:progress', fn),
  fileFromDrop: f => { try { return webUtils.getPathForFile(f); } catch (_) { return null; } },
});
