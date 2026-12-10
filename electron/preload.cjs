// Exposes a narrow file API for the open vault to the page. No Node access leaks through.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('cairnNative', {
  platform: process.platform,
  pickVault: () => ipcRenderer.invoke('vault:pick'),
  recentVaults: () => ipcRenderer.invoke('vault:recent'),
  openVault: (p) => ipcRenderer.invoke('vault:open', p),
  list: () => ipcRenderer.invoke('fs:list'),
  read: (p) => ipcRenderer.invoke('fs:read', p),
  readBinary: (p) => ipcRenderer.invoke('fs:readBinary', p),
  write: (p, d) => ipcRenderer.invoke('fs:write', p, d),
  mkdir: (p) => ipcRenderer.invoke('fs:mkdir', p),
  rename: (a, b) => ipcRenderer.invoke('fs:rename', a, b),
  remove: (p) => ipcRenderer.invoke('fs:remove', p),
  exists: (p) => ipcRenderer.invoke('fs:exists', p),
  listFolder: (p) => ipcRenderer.invoke('fs:listFolder', p),
  openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),
  networkStatus: () => ipcRenderer.invoke('net:status'),
  exportPdf: (opts) => ipcRenderer.invoke('pdf:export', opts),
  saveAs: (opts, data) => ipcRenderer.invoke('file:saveAs', opts, data),
  setBackground: (color) => ipcRenderer.send('win:background', color),
  graphics: () => ipcRenderer.invoke('gpu:get'),
  setGraphics: (on) => ipcRenderer.invoke('gpu:set', !!on),
  relaunch: () => ipcRenderer.send('app:relaunch'),
  onGraphicsCrash: (cb) => {
    ipcRenderer.on('gpu:crashed', (_e, n) => cb(n));
  },
  onChange: (cb) => {
    ipcRenderer.on('fs:changed', () => cb());
  },
  onBeforeClose: (cb) => {
    ipcRenderer.on('app:before-close', async () => {
      try {
        await cb();
      } finally {
        ipcRenderer.send('app:ready-to-close');
      }
    });
  },
});
