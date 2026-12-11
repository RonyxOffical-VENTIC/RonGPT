// Exposes a minimal, read-mostly bridge. The web app can show the desktop
// version and ask to change the server; nothing else from Node is exposed.
const { contextBridge, ipcRenderer } = require('electron');

const version = process.argv.find((a) => a.startsWith('--rongpt-version='))?.split('=')[1] || '';

contextBridge.exposeInMainWorld('rongptDesktop', {
  isDesktop: true,
  version,
  changeServer: () => ipcRenderer.invoke('change-server'),
  // Folders on this computer the agent may work in (handled in the main process).
  local: {
    list: () => ipcRenderer.invoke('local:list'),
    pick: (category) => ipcRenderer.invoke('local:pick', category),
    setCategory: (id, category) => ipcRenderer.invoke('local:set-category', id, category),
    forget: (id) => ipcRenderer.invoke('local:forget', id),
    reveal: (id) => ipcRenderer.invoke('local:reveal', id),
    run: (id, tool, args, timeoutSec) => ipcRenderer.invoke('local:run', id, tool, args, timeoutSec),
  },
});

// Only available on the local connect page.
if (location.protocol === 'file:') contextBridge.exposeInMainWorld('rongptConnect', {
  connect: (url) => ipcRenderer.invoke('connect', url),
  retry: () => ipcRenderer.invoke('retry'),
  strings: () => ipcRenderer.invoke('strings'),
});
