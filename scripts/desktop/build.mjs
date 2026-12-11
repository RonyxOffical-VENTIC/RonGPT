// Builds the Windows installers:
//   build/release/client/RonGPT-Setup-<version>.exe                     (desktop app)
//   build/release/server/Server-Activation-RonGPT-Setup-<version>.exe   (server + control panel)
// The server package bundles Node.js, the RonGPT server, the web client and
// the desktop-app installer, which it distributes to workstations as updates.
//
// Usage: npm run desktop:build   (add --skip-web to reuse client/dist)
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '../..');
const BUILD = path.join(ROOT, 'build');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const version = pkg.version;
const electronVersion = require('electron/package.json').version;
const electronDist = path.join(ROOT, 'node_modules', 'electron', 'dist');
const { build, Platform, Arch } = require('electron-builder');

const step = (msg) => console.log(`\n▸ ${msg}`);
const run = (cmd, cwd = ROOT) => execSync(cmd, { cwd, stdio: 'inherit' });
const rm = (p) => fs.rmSync(p, { recursive: true, force: true });
const copy = (from, to) => fs.cpSync(from, to, { recursive: true });

if (process.platform !== 'win32') {
  console.error('Windows installers must be built on Windows.');
  process.exit(1);
}
if (!fs.existsSync(path.join(electronDist, 'electron.exe'))) {
  step('Downloading Electron runtime');
  run('node node_modules/electron/install.js');
}

// ---- 1. Web client ----
if (!process.argv.includes('--skip-web')) {
  step('Building web client');
  run('npm run build');
}

// ---- 2. Icons ----
step('Rendering icons');
run(`"${path.join(electronDist, 'electron.exe')}" desktop/tools/make-icons.cjs build/icons`);
copy(path.join(BUILD, 'icons', 'client.png'), path.join(ROOT, 'desktop', 'client', 'icon.png'));
copy(path.join(BUILD, 'icons', 'server.png'), path.join(ROOT, 'desktop', 'server', 'icon.png'));

// ---- 3. Desktop app versions & dependencies ----
step(`Preparing desktop apps (version ${version})`);
for (const app of ['client', 'server']) {
  const dir = path.join(ROOT, 'desktop', app);
  const p = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  p.version = version;
  fs.writeFileSync(path.join(dir, 'package.json'), `${JSON.stringify(p, null, 2)}\n`);
  run('npm install --omit=dev --no-audit --no-fund', dir);
}

const common = {
  electronVersion,
  electronDist,
  npmRebuild: false,
  copyright: 'Developed by Ronyx · Powered by Magic Services',
  asar: true,
  win: { target: [{ target: 'nsis', arch: ['x64'] }], signAndEditExecutable: true },
  nsis: {
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    installerLanguages: ['de_DE', 'en_US'],
    language: '1031',
    multiLanguageInstaller: true,
    deleteAppDataOnUninstall: false,
  },
};

// Default server address for the desktop app (package.json "rongpt").
fs.writeFileSync(path.join(ROOT, 'desktop', 'client', 'defaults.json'), `${JSON.stringify({ serverUrl: pkg.rongpt?.defaultServerUrl || '' }, null, 2)}
`);
console.log(`  Default server: ${pkg.rongpt?.defaultServerUrl || '(none)'}`);

// ---- 4. Desktop app installer ----
step('Building RonGPT desktop app installer');
const clientOut = path.join(BUILD, 'release', 'client');
rm(clientOut);
await build({
  projectDir: path.join(ROOT, 'desktop', 'client'),
  targets: Platform.WINDOWS.createTarget(['nsis'], Arch.x64),
  publish: 'never',
  config: {
    ...common,
    appId: 'com.magicservices.rongpt',
    productName: 'RonGPT',
    directories: { output: clientOut },
    files: ['main.cjs', 'preload.cjs', 'strings.cjs', 'local-tools.cjs', 'defaults.json', 'connect.html', 'connect.js', 'icon.png', 'package.json', 'node_modules/**/*'],
    win: { ...common.win, icon: path.join(BUILD, 'icons', 'client.png'), executableName: 'RonGPT' },
    nsis: { ...common.nsis, shortcutName: 'RonGPT', uninstallDisplayName: 'RonGPT', artifactName: 'RonGPT-Setup-${version}.${ext}', runAfterFinish: true },
    // The real feed URL is set at runtime to the connected RonGPT server.
    publish: [{ provider: 'generic', url: 'http://localhost:3000/updates/client' }],
  },
});

// ---- 5. Stage the server application ----
step('Staging RonGPT server');
const stage = path.join(BUILD, 'server-app');
rm(stage);
fs.mkdirSync(stage, { recursive: true });
for (const dir of ['server', 'shared']) copy(path.join(ROOT, dir), path.join(stage, dir));
copy(path.join(ROOT, 'client', 'dist'), path.join(stage, 'client', 'dist'));
fs.mkdirSync(path.join(stage, 'scripts'), { recursive: true });
copy(path.join(ROOT, 'scripts', 'reset-installer.js'), path.join(stage, 'scripts', 'reset-installer.js'));
fs.mkdirSync(path.join(stage, 'vendor'), { recursive: true });
copy(path.join(ROOT, 'node_modules/react18/umd/react.production.min.js'), path.join(stage, 'vendor', 'react.js'));
copy(path.join(ROOT, 'node_modules/react-dom18/umd/react-dom.production.min.js'), path.join(stage, 'vendor', 'react-dom.js'));
copy(path.join(ROOT, 'node_modules/@babel/standalone/babel.min.js'), path.join(stage, 'vendor', 'babel.js'));
fs.writeFileSync(path.join(stage, 'package.json'), `${JSON.stringify({
  name: 'rongpt-server', version, private: true, type: 'module', description: pkg.description, author: pkg.author,
  dependencies: pkg.dependencies,
}, null, 2)}\n`);
run('npm install --omit=dev --no-audit --no-fund', stage);

step('Bundling Node.js runtime');
const nodeDir = path.join(BUILD, 'node');
rm(nodeDir);
fs.mkdirSync(nodeDir, { recursive: true });
fs.copyFileSync(process.execPath, path.join(nodeDir, 'node.exe'));
console.log(`  Node.js ${process.version}`);

step('Bundling desktop app updates');
const updates = path.join(BUILD, 'client-updates');
rm(updates);
fs.mkdirSync(updates, { recursive: true });
for (const f of fs.readdirSync(clientOut)) {
  if (/\.(exe|blockmap)$/.test(f) || f === 'latest.yml') fs.copyFileSync(path.join(clientOut, f), path.join(updates, f));
}

// ---- 6. Server installer ----
step('Building Server Activation RonGPT installer');
const serverOut = path.join(BUILD, 'release', 'server');
rm(serverOut);
await build({
  projectDir: path.join(ROOT, 'desktop', 'server'),
  targets: Platform.WINDOWS.createTarget(['nsis'], Arch.x64),
  publish: 'never',
  config: {
    ...common,
    appId: 'com.magicservices.rongpt.server',
    productName: 'Server Activation RonGPT',
    directories: { output: serverOut },
    files: ['main.cjs', 'preload.cjs', 'strings.cjs', 'panel.html', 'panel.js', 'panel.css', 'icon.png', 'package.json', 'node_modules/**/*'],
    extraResources: [
      // electron-builder always drops a top-level node_modules folder, so copy it as its own resource.
      { from: stage, to: 'app-server' },
      { from: path.join(stage, 'node_modules'), to: 'app-server/node_modules', filter: ['**/*'] },
      { from: nodeDir, to: 'node' },
      { from: updates, to: 'client-updates' },
    ],
    win: { ...common.win, icon: path.join(BUILD, 'icons', 'server.png'), executableName: 'Server Activation RonGPT' },
    nsis: {
      ...common.nsis, shortcutName: 'Server Activation RonGPT', uninstallDisplayName: 'Server Activation RonGPT',
      artifactName: 'Server-Activation-RonGPT-Setup-${version}.${ext}', runAfterFinish: true,
    },
    // The real feed URL is configured in the app (Settings → Update address).
    publish: [{ provider: 'generic', url: 'http://localhost/rongpt-server-updates' }],
  },
});

// Fail the build if the packaged server can't resolve its dependencies.
const packagedServer = path.join(serverOut, 'win-unpacked', 'resources', 'app-server');
for (const dep of Object.keys(pkg.dependencies)) {
  if (!fs.existsSync(path.join(packagedServer, 'node_modules', dep, 'package.json'))) {
    console.error(`Packaged server is missing dependency "${dep}" (${packagedServer})`);
    process.exit(1);
  }
}

step('Done');
for (const dir of [clientOut, serverOut]) {
  for (const f of fs.readdirSync(dir).filter((x) => /\.(exe|yml)$/.test(x))) {
    const size = fs.statSync(path.join(dir, f)).size;
    console.log(`  ${path.relative(ROOT, path.join(dir, f))}  (${(size / 1048576).toFixed(1)} MB)`);
  }
}
