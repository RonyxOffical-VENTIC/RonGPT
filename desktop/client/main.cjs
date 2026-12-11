// RonGPT desktop app. Shows the RonGPT web app from the configured server in
// a native window and keeps itself up to date from that server.
const { app, BrowserWindow, Menu, shell, dialog, ipcMain, session } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { strings, format } = require('./strings.cjs');
const { runLocalTool } = require('./local-tools.cjs');
const crypto = require('node:crypto');

let autoUpdater = null;
try {
  ({ autoUpdater } = require('electron-updater'));
} catch {
  autoUpdater = null; // not available in development without dependencies
}

const L = () => strings(app.getLocale());
const CONFIG = () => path.join(app.getPath('userData'), 'client-config.json');
let mainWindow = null;
let config = { serverUrl: '', bounds: null };
// Build-time default server (defaults.json, written by the desktop build from package.json "rongpt").
let defaults = {};
try {
  defaults = JSON.parse(fs.readFileSync(path.join(__dirname, 'defaults.json'), 'utf8'));
} catch {
  defaults = {};
}

function loadConfig() {
  try {
    config = { ...config, ...JSON.parse(fs.readFileSync(CONFIG(), 'utf8')) };
  } catch {
    /* first start */
  }
}

function saveConfig() {
  fs.mkdirSync(path.dirname(CONFIG()), { recursive: true });
  fs.writeFileSync(CONFIG(), JSON.stringify(config, null, 2));
}

function normalizeUrl(input) {
  let s = String(input || '').trim();
  if (!s) return null;
  if (!/^https?:\/\//i.test(s)) s = `http://${s}`;
  try {
    const u = new URL(s);
    return `${u.protocol}//${u.host}`;
  } catch {
    return null;
  }
}

async function probe(url) {
  const res = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(6000) });
  const body = await res.json().catch(() => null);
  if (!res.ok || !body?.ok) throw new Error(L().notRonGPT);
  return body;
}

function showConnect(message, prefill) {
  const q = new URLSearchParams({ lang: app.getLocale(), msg: message || '', url: prefill ?? config.serverUrl ?? '' });
  mainWindow.loadFile(path.join(__dirname, 'connect.html'), { search: q.toString() });
}

async function openServer() {
  if (!config.serverUrl) {
    // First start: use the preconfigured server if it is reachable, otherwise prefill it.
    const preset = normalizeUrl(defaults.serverUrl);
    if (!preset) return showConnect();
    try {
      await probe(preset);
      config.serverUrl = preset;
      saveConfig();
    } catch {
      return showConnect(format(L().offlineText, { url: preset }), preset);
    }
  }
  try {
    await probe(config.serverUrl);
  } catch (err) {
    return showConnect(format(L().offlineText, { url: config.serverUrl }) + (err.message ? ` (${err.message})` : ''));
  }
  mainWindow.loadURL(config.serverUrl);
  setupUpdates();
}

// Only the configured server is shown inside the app; other links open in the browser.
function isServerUrl(url) {
  try {
    return config.serverUrl && new URL(url).origin === new URL(config.serverUrl).origin;
  } catch {
    return false;
  }
}

function buildMenu() {
  const s = L();
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      label: s.file,
      submenu: [
        { label: s.changeServer, click: () => showConnect('', config.serverUrl) },
        { type: 'separator' },
        { label: s.quit, role: 'quit' },
      ],
    },
    {
      label: s.view,
      submenu: [
        { label: s.reload, accelerator: 'F5', click: () => mainWindow?.webContents.reload() },
        { type: 'separator' },
        { label: s.zoomIn, role: 'zoomIn' },
        { label: s.zoomOut, role: 'zoomOut' },
        { label: s.resetZoom, role: 'resetZoom' },
        { type: 'separator' },
        { label: s.fullscreen, role: 'togglefullscreen' },
        ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' }]),
      ],
    },
    {
      label: s.help,
      submenu: [
        { label: s.checkUpdates, click: () => checkForUpdates(true) },
        {
          label: s.about,
          click: () => dialog.showMessageBox(mainWindow, { type: 'info', title: s.about, message: 'RonGPT', detail: format(s.aboutText, { version: app.getVersion() }) }),
        },
      ],
    },
  ]));
}

function createWindow() {
  const b = config.bounds || { width: 1320, height: 860 };
  mainWindow = new BrowserWindow({
    ...b,
    minWidth: 420,
    minHeight: 520,
    title: 'RonGPT',
    backgroundColor: '#faf9f5',
    icon: path.join(__dirname, 'icon.png'),
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
      additionalArguments: [`--rongpt-version=${app.getVersion()}`],
    },
  });
  mainWindow.once('ready-to-show', () => mainWindow.show());
  // Test hook: RONGPT_SNAPSHOT=<file.png> captures the window for automated UI checks.
  if (process.env.RONGPT_SNAPSHOT) {
    setTimeout(async () => fs.writeFileSync(process.env.RONGPT_SNAPSHOT, (await mainWindow.webContents.capturePage()).toPNG()), Number(process.env.RONGPT_SNAPSHOT_DELAY) || 7000);
  }
  mainWindow.on('close', () => {
    if (!mainWindow.isMaximized() && !mainWindow.isMinimized()) {
      config.bounds = mainWindow.getBounds();
      saveConfig();
    }
  });

  const wc = mainWindow.webContents;
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url) && !isServerUrl(url)) shell.openExternal(url);
    else if (isServerUrl(url)) return { action: 'allow' };
    return { action: 'deny' };
  });
  wc.on('will-navigate', (event, url) => {
    if (url.startsWith('file:') || isServerUrl(url)) return;
    event.preventDefault();
    if (/^https?:/i.test(url)) shell.openExternal(url);
  });
  wc.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
    if (isMainFrame && code !== -3 && isServerUrl(url)) showConnect(format(L().offlineText, { url: config.serverUrl }));
  });
}

// ---- Updates from the RonGPT server ----
let updatesReady = false;
function setupUpdates() {
  if (!autoUpdater || !app.isPackaged || updatesReady) return;
  updatesReady = true;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('update-downloaded', async (info) => {
    const s = L();
    const r = await dialog.showMessageBox(mainWindow, {
      type: 'info', title: s.updateReadyTitle, message: format(s.updateReady, { version: info.version }),
      buttons: [s.restartNow, s.later], defaultId: 0, cancelId: 1,
    });
    if (r.response === 0) autoUpdater.quitAndInstall();
  });
  checkForUpdates(false);
  setInterval(() => checkForUpdates(false), 6 * 3600_000).unref?.();
}

async function checkForUpdates(interactive) {
  const s = L();
  if (!autoUpdater || !app.isPackaged || !config.serverUrl) {
    if (interactive) dialog.showMessageBox(mainWindow, { type: 'info', message: format(s.noUpdates, { version: app.getVersion() }) });
    return;
  }
  autoUpdater.setFeedURL({ provider: 'generic', url: `${config.serverUrl}/updates/client` });
  try {
    const result = await autoUpdater.checkForUpdates();
    const latest = result?.updateInfo?.version;
    if (interactive && (!latest || latest === app.getVersion())) {
      dialog.showMessageBox(mainWindow, { type: 'info', message: format(s.noUpdates, { version: app.getVersion() }) });
    }
  } catch (err) {
    if (interactive) dialog.showMessageBox(mainWindow, { type: 'warning', message: format(s.updateError, { error: err.message }) });
  }
}

// ---- IPC from the connect page and the web app ----
// Connection changes are only accepted from the local connect page, never from server content.
const fromLocalPage = (e) => String(e.senderFrame?.url || '').startsWith('file:');
ipcMain.handle('connect', async (e, input) => {
  if (!fromLocalPage(e)) return { ok: false };
  const url = normalizeUrl(input);
  if (!url) return { ok: false, error: L().invalidUrl };
  try {
    await probe(url);
  } catch (err) {
    return { ok: false, error: err.name === 'TimeoutError' || /fetch failed/i.test(err.message) ? format(L().unreachable, { error: err.cause?.code || err.message }) : err.message };
  }
  config.serverUrl = url;
  saveConfig();
  mainWindow.loadURL(url);
  setupUpdates();
  return { ok: true };
});
ipcMain.handle('change-server', () => showConnect('', config.serverUrl));
ipcMain.handle('retry', (e) => (fromLocalPage(e) ? openServer() : null));
ipcMain.handle('strings', () => L());

// ---- Local folders: chosen on this computer, used by the agent through the web app ----
// Only pages from the connected RonGPT server may use them. The server sends
// tool calls; the folder path never leaves this computer.
const FOLDERS = () => path.join(app.getPath('userData'), 'local-folders.json');
const loadFolders = () => {
  try {
    const list = JSON.parse(fs.readFileSync(FOLDERS(), 'utf8'));
    return Array.isArray(list) ? list.filter((f) => f && f.id && f.path) : [];
  } catch {
    return [];
  }
};
const saveFolders = (list) => fs.writeFileSync(FOLDERS(), JSON.stringify(list, null, 2));
const publicFolder = (f) => ({ id: f.id, name: f.name, category: f.category || '', exists: fs.existsSync(f.path) });
function fromServerPage(e) {
  try {
    return new URL(e.senderFrame?.url || '').origin === new URL(config.serverUrl).origin;
  } catch {
    return false;
  }
}

ipcMain.handle('local:list', (e) => (fromServerPage(e) ? loadFolders().map(publicFolder) : []));
ipcMain.handle('local:pick', async (e, category) => {
  if (!fromServerPage(e)) return null;
  const r = await dialog.showOpenDialog(mainWindow, { properties: ['openDirectory', 'createDirectory'], title: L().pickFolder });
  if (r.canceled || !r.filePaths[0]) return null;
  const dir = r.filePaths[0];
  const list = loadFolders();
  let f = list.find((x) => path.resolve(x.path) === path.resolve(dir));
  if (!f) {
    f = { id: crypto.randomUUID(), name: path.basename(dir) || dir, path: dir, category: '' };
    list.push(f);
  }
  if (typeof category === 'string') f.category = category.slice(0, 60);
  saveFolders(list);
  return publicFolder(f);
});
ipcMain.handle('local:set-category', (e, id, category) => {
  if (!fromServerPage(e)) return null;
  const list = loadFolders();
  const f = list.find((x) => x.id === id);
  if (!f) return null;
  f.category = String(category || '').slice(0, 60);
  saveFolders(list);
  return publicFolder(f);
});
ipcMain.handle('local:forget', (e, id) => {
  if (fromServerPage(e)) saveFolders(loadFolders().filter((x) => x.id !== id));
});
ipcMain.handle('local:reveal', (e, id) => {
  const f = fromServerPage(e) && loadFolders().find((x) => x.id === id);
  if (f && fs.existsSync(f.path)) shell.openPath(f.path);
});
ipcMain.handle('local:run', async (e, id, tool, args, timeoutSec) => {
  if (!fromServerPage(e)) return { ok: false, output: 'Not allowed.' };
  const f = loadFolders().find((x) => x.id === id);
  if (!f) return { ok: false, output: L().folderMissing };
  return runLocalTool(f.path, String(tool), args && typeof args === 'object' ? args : {}, { timeoutMs: Math.min(600, Math.max(5, Number(timeoutSec) || 60)) * 1000 });
});

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
  app.whenReady().then(() => {
    app.setAppUserModelId('com.magicservices.rongpt');
    // The web app only needs clipboard access; deny camera, microphone, location, etc.
    session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(['clipboard-read', 'clipboard-sanitized-write', 'fullscreen'].includes(permission)));
    loadConfig();
    buildMenu();
    createWindow();
    openServer();
  });
  app.on('window-all-closed', () => app.quit());
}
