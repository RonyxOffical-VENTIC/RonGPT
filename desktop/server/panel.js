// Control panel for Server Activation RonGPT.
const $ = (id) => document.getElementById(id);
const fmt = (s, vars = {}) => String(s).replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined ? String(vars[k]) : m));
let S = {};
let current = null;
let formDirty = false;

function applyStrings(strings) {
  S = strings;
  document.querySelectorAll('[data-s]').forEach((el) => {
    el.textContent = S[el.dataset.s] ?? el.textContent;
  });
  document.documentElement.lang = S.start === 'Start server' ? 'en' : 'de';
}

function renderStatus(st) {
  const map = { running: ['ok', S.statusRunning], starting: ['busy', S.statusStarting], stopping: ['busy', S.statusStopped], stopped: ['off', S.statusStopped], error: ['err', S.statusError] };
  const [cls, label] = map[st.status] || map.stopped;
  $('status').className = `status is-${cls}`;
  $('statusText').textContent = label;

  const running = st.status === 'running';
  const busy = st.status === 'starting' || st.status === 'stopping';
  $('toggle').textContent = running || busy ? S.stop : S.start;
  $('toggle').disabled = st.status === 'stopping';
  $('restart').disabled = !running;
  $('openWeb').disabled = !running;
  $('openDownload').disabled = !running;

  $('heroTitle').textContent = running
    ? (st.installed ? S.installed : S.setupTitle)
    : label;
  $('heroText').textContent = running
    ? (st.installed ? S.installedText : S.setupHero) + (st.startedAt ? ` · ${fmt(S.uptime, { time: new Date(st.startedAt).toLocaleTimeString() })}` : '')
    : '';
  $('error').hidden = !st.error;
  $('error').textContent = st.error || '';

  $('setupCard').hidden = !(running && st.installed === false && st.setupKey);
  $('setupKey').textContent = st.setupKey || '';

  const list = $('addresses');
  list.replaceChildren(...st.addresses.map((a) => {
    const li = document.createElement('li');
    const kind = document.createElement('span');
    kind.className = 'kind';
    kind.textContent = a.kind === 'local' ? S.local : S.network;
    const code = document.createElement('code');
    code.textContent = a.url;
    const btn = document.createElement('button');
    btn.textContent = S.copy;
    btn.addEventListener('click', async () => {
      await window.server.copy(a.url);
      btn.textContent = S.copied;
      setTimeout(() => { btn.textContent = S.copy; }, 1400);
    });
    li.append(kind, code, btn);
    return li;
  }));

  $('clientText').textContent = st.client?.version ? fmt(S.desktopAppText, { version: st.client.version }) : S.desktopAppMissing;
  $('version').textContent = st.version;

  if (!formDirty) {
    $('port').value = st.config.port;
    $('dataDir').value = st.config.dataDir;
    $('autoStartServer').checked = st.config.autoStartServer;
    $('launchAtLogin').checked = st.config.launchAtLogin;
    $('minimizeToTray').checked = st.config.minimizeToTray;
    $('updateUrl').value = st.config.updateUrl;
    $('autoCheckUpdates').checked = st.config.autoCheckUpdates;
  }

  const u = st.update;
  const text = {
    idle: fmt(S.updateIdle, { version: st.version }),
    nourl: S.updateNoUrl,
    dev: S.updateDev,
    checking: S.updateChecking,
    none: fmt(S.updateNone, { version: st.version }),
    available: fmt(S.updateAvailable, { version: u.version }),
    downloading: fmt(S.updateProgress, { percent: u.percent }),
    ready: fmt(S.updateReady, { version: u.version }),
    error: fmt(S.updateError, { error: u.error }),
  }[u.phase];
  $('updateText').textContent = !u.enabled && u.phase === 'idle' ? S.updateDev : text;
  $('installUpdate').hidden = u.phase !== 'ready';
  $('checkUpdates').disabled = u.phase === 'checking' || u.phase === 'downloading';
}

function appendLog(entry) {
  const el = $('logs');
  const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 30;
  const line = document.createElement('div');
  line.className = entry.level === 'error' ? 'err' : '';
  line.textContent = `${new Date(entry.t).toLocaleTimeString()}  ${entry.line}`;
  el.appendChild(line);
  while (el.childElementCount > 1000) el.firstChild.remove();
  if (atBottom) el.scrollTop = el.scrollHeight;
}

async function init() {
  const st = await window.server.state();
  applyStrings(st.strings);
  current = st;
  renderStatus(st);
  (await window.server.logs()).forEach(appendLog);
  window.server.onState((s) => {
    current = s;
    renderStatus(s);
  });
  window.server.onLog(appendLog);

  $('toggle').addEventListener('click', () => (['running', 'starting'].includes(current.status) ? window.server.stop() : window.server.start()));
  $('restart').addEventListener('click', () => window.server.restart());
  $('openWeb').addEventListener('click', () => window.server.openWeb('/'));
  $('openDownload').addEventListener('click', () => window.server.openWeb('/download'));
  $('copyKey').addEventListener('click', async () => {
    await window.server.copy(current.setupKey);
    $('copyKey').textContent = S.copied;
    setTimeout(() => { $('copyKey').textContent = S.copy; }, 1400);
  });
  $('chooseDir').addEventListener('click', async () => {
    const dir = await window.server.chooseDataDir();
    if (dir) {
      $('dataDir').value = dir;
      formDirty = true;
    }
  });
  $('openDir').addEventListener('click', () => window.server.openDataDir());
  $('settings').addEventListener('input', () => { formDirty = true; });
  $('settings').addEventListener('submit', async (e) => {
    e.preventDefault();
    const r = await window.server.saveSettings({
      port: $('port').value, dataDir: $('dataDir').value, autoStartServer: $('autoStartServer').checked,
      launchAtLogin: $('launchAtLogin').checked, minimizeToTray: $('minimizeToTray').checked,
      updateUrl: $('updateUrl').value, autoCheckUpdates: $('autoCheckUpdates').checked,
    });
    $('saveNote').textContent = r.ok ? (r.restarted ? S.saved : S.savedNoRestart) : r.error;
    $('saveNote').className = r.ok ? 'note' : 'note err';
    if (r.ok) formDirty = false;
    setTimeout(() => { $('saveNote').textContent = ''; }, 4000);
  });
  $('checkUpdates').addEventListener('click', () => window.server.checkUpdates());
  $('installUpdate').addEventListener('click', () => window.server.installUpdate());
  $('clearLogs').addEventListener('click', async () => {
    await window.server.clearLogs();
    $('logs').replaceChildren();
  });
  $('resetInstaller').addEventListener('click', () => window.server.resetInstaller());
}

init();
