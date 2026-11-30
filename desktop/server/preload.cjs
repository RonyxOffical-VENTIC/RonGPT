// Bridge for the local control panel (panel.html). Not used with remote content.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('server', {
  state: () => ipcRenderer.invoke('state'),
  logs: () => ipcRenderer.invoke('logs'),
  start: () => ipcRenderer.invoke('start'),
  stop: () => ipcRenderer.invoke('stop'),
  restart: () => ipcRenderer.invoke('restart'),
  copy: (text) => ipcRenderer.invoke('copy', text),
  openWeb: (sub) => ipcRenderer.invoke('open-web', sub),
  openDataDir: () => ipcRenderer.invoke('open-data-dir'),
  chooseDataDir: () => ipcRenderer.invoke('choose-data-dir'),
  saveSettings: (patch) => ipcRenderer.invoke('save-settings', patch),
  checkUpdates: () => ipcRenderer.invoke('check-updates'),
  installUpdate: () => ipcRenderer.invoke('install-update'),
  resetInstaller: () => ipcRenderer.invoke('reset-installer'),
  clearLogs: () => ipcRenderer.invoke('clear-logs'),
  onState: (fn) => ipcRenderer.on('state', (_e, s) => fn(s)),
  onLog: (fn) => ipcRenderer.on('log', (_e, l) => fn(l)),
});
