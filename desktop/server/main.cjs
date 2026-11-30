// Server Activation RonGPT: runs and supervises the RonGPT server, shows its
// status and setup key, distributes desktop-app updates to workstations and
// keeps itself up to date from a configurable update address.
const { app, BrowserWindow, Tray, Menu, ipcMain, dialog, shell, clipboard, nativeImage } = require('electron');
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { strings, format } = require('./strings.cjs');

let autoUpdater = null;
try {
  ({ autoUpdater } = require('electron-updater'));
} catch {
  autoUpdater = null;
}

const L = () => strings(app.getLocale());
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const PATHS = app.isPackaged
  ? {
    node: path.join(process.resourcesPath, 'node', 'node.exe'),
    appRoot: path.join(process.resourcesPath, 'app-server'),
    clientUpdates: path.join(process.resourcesPath, 'client-updates'),
  }
  : {
    node: process.env.RONGPT_NODE || 'node',
    appRoot: REPO_ROOT,
    clientUpdates: path.join(REPO_ROOT, 'build', 'release', 'client'),
  };
const CONFIG_FILE = () => path.join(app.getPath('userData'), 'server-config.json');

let config = {
  port: 3100,
  dataDir: '',
  autoStartServer: true,
  launchAtLogin: false,
  minimizeToTray: true,
  updateUrl: '',
  autoCheckUpdates: true,
};
let win = null;
let tray = null;
let child = null;
let quitting = false;
const logs = [];
const state = { status: 'stopped', pid: null, startedAt: null, error: null, installed: null, setupKey: null };
const update = { phase: 'idle', version: null, percent: 0, error: null };

// ---------- config ----------
function loadConfig() {
  try {
    config = { ...config, ...JSON.parse(fs.readFileSync(CONFIG_FILE(), 'utf8')) };
  } catch {
    /* first start */
  }
  if (!config.dataDir) config.dataDir = path.join(app.getPath('userData'), 'data');
}
function saveConfig() {
  fs.mkdirSync(path.dirname(CONFIG_FILE()), { recursive: true });
  fs.writeFileSync(CONFIG_FILE(), JSON.stringify(config, null, 2));
}

// ---------- logs & state ----------
function log(line, level = 'info') {
  const entry = { t: Date.now(), level, line: String(line).replace(/\s+$/, '') };
  if (!entry.line) return;
  logs.push(entry);
  if (logs.length > 1000) logs.splice(0, logs.length - 1000);
  win?.webContents.send('log', entry);
}
function emit() {
  win?.webContents.send('state', publicState());
  updateTray();
}
function addresses() {
  const out = [{ kind: 'local', url: `http://localhost:${config.port}` }];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family === 'IPv4' && !a.internal) out.push({ kind: 'network', url: `http://${a.address}:${config.port}` });
    }
  }
  return out;
}
function clientRelease() {
  try {
    const text = fs.readFileSync(path.join(PATHS.clientUpdates, 'latest.yml'), 'utf8');
    return { version: (text.match(/^version:\s*(.+)$/m) || [])[1]?.trim() || null };
  } catch {
    return null;
  }
}
function publicState() {
  return {
    ...state, port: config.port, addresses: addresses(), config, version: app.getVersion(),
    update: { ...update, enabled: app.isPackaged && Boolean(autoUpdater) },
    client: clientRelease(), strings: L(), packaged: app.isPackaged,
  };
}

// ---------- server process ----------
async function probe() {
  try {
    const res = await fetch(`http://127.0.0.1:${config.port}/api/bootstrap`, { signal: AbortSignal.timeout(2500) });
    const body = await res.json();
    return body;
  } catch {
    return null;
  }
}

function readSetupKey() {
  try {
    return fs.readFileSync(path.join(config.dataDir, 'setup-token.txt'), 'utf8').trim();
  } catch {
    return null;
  }
}

async function refreshInstallState() {
  const boot = await probe();
  if (boot) {
    state.installed = Boolean(boot.installed);
    state.setupKey = boot.installed ? null : readSetupKey();
  }
  return boot;
}

function startServer() {
  if (child) return;
  fs.mkdirSync(config.dataDir, { recursive: true });
  state.status = 'starting';
  state.error = null;
  state.installed = null;
  emit();
  const entry = path.join(PATHS.appRoot, 'server', 'index.js');
  log(`> node server/index.js (port ${config.port}, data ${config.dataDir})`);
  child = spawn(PATHS.node, ['--disable-warning=ExperimentalWarning', entry], {
    cwd: PATHS.appRoot,
    env: {
      ...process.env,
      PORT: String(config.port),
      HOST: '0.0.0.0',
      NODE_ENV: 'production',
      RONGPT_DATA_DIR: config.dataDir,
      RONGPT_CLIENT_UPDATES_DIR: PATHS.clientUpdates,
      RONGPT_DESKTOP_SERVER: '1',
    },
    windowsHide: true,
  });
  state.pid = child.pid;
  let sawPortError = false;
  const onData = (level) => (buf) => {
    for (const line of String(buf).split(/\r?\n/)) {
      if (/EADDRINUSE/.test(line)) sawPortError = true;
      log(line, level);
    }
  };
  child.stdout.on('data', onData('info'));
  child.stderr.on('data', onData('error'));
  child.on('error', (err) => {
    log(err.message, 'error');
    state.status = 'error';
    state.error = err.message;
    child = null;
    emit();
  });
  child.on('exit', (code) => {
    child = null;
    state.pid = null;
    state.startedAt = null;
    if (state.status === 'stopping' || quitting) state.status = 'stopped';
    else {
      state.status = 'error';
      state.error = sawPortError ? format(L().portInUse, { port: config.port }) : format(L().exited, { code });
    }
    emit();
  });
  waitUntilUp();
}

async function waitUntilUp() {
  for (let i = 0; i < 60 && child; i++) {
    const boot = await refreshInstallState();
    if (boot) {
      state.status = 'running';
      state.startedAt = Date.now();
      emit();
      return;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
}

function stopServer() {
  return new Promise((resolve) => {
    if (!child) return resolve();
    state.status = 'stopping';
    emit();
    const proc = child;
    const timer = setTimeout(() => proc.kill('SIGKILL'), 5000);
    proc.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    proc.kill();
  });
}

async function restartServer() {
  await stopServer();
  startServer();
}

// Poll install state while running (the setup key disappears after installation).
setInterval(async () => {
  if (state.status === 'running') {
    const before = `${state.installed}${state.setupKey}`;
    await refreshInstallState();
    if (`${state.installed}${state.setupKey}` !== before) emit();
  }
}, 4000).unref?.();

// ---------- updates of this app ----------
function setupAutoUpdater() {
  if (!autoUpdater || !app.isPackaged) return;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.on('checking-for-update', () => Object.assign(update, { phase: 'checking', error: null }) && emit());
  autoUpdater.on('update-not-available', (info) => Object.assign(update, { phase: 'none', version: info?.version }) && emit());
  autoUpdater.on('update-available', (info) => Object.assign(update, { phase: 'available', version: info.version }) && emit());
  autoUpdater.on('download-progress', (p) => Object.assign(update, { phase: 'downloading', percent: Math.round(p.percent) }) && emit());
  autoUpdater.on('update-downloaded', (info) => Object.assign(update, { phase: 'ready', version: info.version }) && emit());
  autoUpdater.on('error', (err) => Object.assign(update, { phase: 'error', error: err.message }) && emit());
  if (config.autoCheckUpdates) {
    setTimeout(() => checkUpdates(), 15_000);
    setInterval(() => config.autoCheckUpdates && checkUpdates(), 4 * 3600_000).unref?.();
  }
}

async function checkUpdates() {
  if (!autoUpdater || !app.isPackaged) {
    Object.assign(update, { phase: 'dev' });
    return emit();
  }
  if (!config.updateUrl) {
    Object.assign(update, { phase: 'nourl' });
    return emit();
  }
  autoUpdater.setFeedURL({ provider: 'generic', url: config.updateUrl.replace(/\/+$/, '') });
  try {
    await autoUpdater.checkForUpdates();
  } catch (err) {
    Object.assign(update, { phase: 'error', error: err.message });
    emit();
  }
}

// ---------- window & tray ----------
function iconImage() {
  const p = path.join(__dirname, 'icon.png');
  return fs.existsSync(p) ? nativeImage.createFromPath(p) : nativeImage.createEmpty();
}

function createWindow() {
  win = new BrowserWindow({
    width: 980,
    height: 760,
    minWidth: 720,
    minHeight: 560,
    title: L().appName,
    backgroundColor: '#faf9f5',
    icon: iconImage(),
    show: false,
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.removeMenu();
  win.loadFile(path.join(__dirname, 'panel.html'));
  win.once('ready-to-show', () => {
    if (!process.argv.includes('--hidden')) win.show();
    // Test hook: RONGPT_SNAPSHOT=<file.png> captures the panel for automated UI checks.
    if (process.env.RONGPT_SNAPSHOT) {
      setTimeout(async () => fs.writeFileSync(process.env.RONGPT_SNAPSHOT, (await win.webContents.capturePage()).toPNG()), Number(process.env.RONGPT_SNAPSHOT_DELAY) || 7000);
    }
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.on('close', (e) => {
    if (!quitting && config.minimizeToTray) {
      e.preventDefault();
      win.hide();
    }
  });
}

function updateTray() {
  if (!tray) return;
  const s = L();
  const label = { running: s.statusRunning, starting: s.statusStarting, stopped: s.statusStopped, stopping: s.statusStopped, error: s.statusError }[state.status];
  tray.setToolTip(`${s.appName} – ${label}`);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: `${s.appName} · ${label}`, enabled: false },
    { type: 'separator' },
    { label: s.trayOpen, click: () => { win.show(); win.focus(); } },
    { label: s.openWeb, enabled: state.status === 'running', click: () => shell.openExternal(`http://localhost:${config.port}`) },
    { label: child ? s.stop : s.start, click: () => (child ? stopServer() : startServer()) },
    { type: 'separator' },
    { label: s.trayQuit, click: () => quitApp() },
  ]));
}

async function quitApp() {
  const s = L();
  if (child) {
    const r = await dialog.showMessageBox(win?.isVisible() ? win : null, {
      type: 'warning', message: s.quitConfirm, buttons: [s.quit, s.cancel], defaultId: 1, cancelId: 1,
    });
    if (r.response !== 0) return;
  }
  quitting = true;
  await stopServer();
  app.quit();
}

// ---------- IPC ----------
ipcMain.handle('state', () => publicState());
ipcMain.handle('logs', () => logs);
ipcMain.handle('start', () => startServer());
ipcMain.handle('stop', () => stopServer());
ipcMain.handle('restart', () => restartServer());
ipcMain.handle('copy', (_e, text) => clipboard.writeText(String(text)));
ipcMain.handle('open-web', (_e, sub = '') => shell.openExternal(`http://localhost:${config.port}${String(sub).startsWith('/') ? sub : ''}`));
ipcMain.handle('open-data-dir', () => shell.openPath(config.dataDir));
ipcMain.handle('clear-logs', () => {
  logs.length = 0;
});
ipcMain.handle('choose-data-dir', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], defaultPath: config.dataDir });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('save-settings', async (_e, patch) => {
  const port = Number(patch.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { ok: false, error: L().invalidPort };
  const needsRestart = port !== config.port || (patch.dataDir && patch.dataDir !== config.dataDir);
  config = {
    ...config,
    port,
    dataDir: patch.dataDir || config.dataDir,
    autoStartServer: Boolean(patch.autoStartServer),
    launchAtLogin: Boolean(patch.launchAtLogin),
    minimizeToTray: Boolean(patch.minimizeToTray),
    updateUrl: String(patch.updateUrl || '').trim(),
    autoCheckUpdates: Boolean(patch.autoCheckUpdates),
  };
  saveConfig();
  if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: config.launchAtLogin, args: ['--hidden'] });
  if (needsRestart && child) await restartServer();
  emit();
  return { ok: true, restarted: Boolean(needsRestart && child) };
});
ipcMain.handle('check-updates', () => checkUpdates());
ipcMain.handle('install-update', async () => {
  if (update.phase !== 'ready') return;
  quitting = true;
  await stopServer();
  autoUpdater.quitAndInstall(false, true);
});
ipcMain.handle('reset-installer', async () => {
  const s = L();
  const r = await dialog.showMessageBox(win, { type: 'warning', message: s.resetConfirm, buttons: [s.resetInstaller.replace('…', ''), s.cancel], defaultId: 1, cancelId: 1 });
  if (r.response !== 0) return { ok: false };
  const wasRunning = Boolean(child);
  await stopServer();
  for (const f of ['install.lock', 'config.json']) fs.rmSync(path.join(config.dataDir, f), { force: true });
  log(s.resetDone);
  if (wasRunning) startServer();
  return { ok: true };
});

// ---------- lifecycle ----------
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    win?.show();
    win?.focus();
  });
  app.whenReady().then(() => {
    app.setAppUserModelId('com.magicservices.rongpt.server');
    loadConfig();
    createWindow();
    tray = new Tray(iconImage().resize({ width: 16, height: 16 }));
    tray.on('double-click', () => { win.show(); win.focus(); });
    updateTray();
    setupAutoUpdater();
    if (config.autoStartServer) startServer();
  });
  app.on('before-quit', () => {
    quitting = true;
    if (child) child.kill();
  });
  app.on('window-all-closed', (e) => e?.preventDefault?.());
}
