// Renders the application icons (text wordmark only, no logo) with Electron.
// Usage: electron desktop/tools/make-icons.cjs <outputDir>
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const out = path.resolve(process.argv[process.argv.length - 1]);

const page = (label) => `<!doctype html><html><head><style>
html,body{margin:0;width:256px;height:256px;background:transparent;overflow:hidden}
.tile{position:absolute;inset:8px;border-radius:52px;background:#1f1e1d;display:flex;flex-direction:column;align-items:center;justify-content:center}
.word{font-family:Georgia,'Times New Roman',serif;font-weight:700;font-size:50px;letter-spacing:-1px;color:#faf9f5}
.label{margin-top:6px;font-family:'Segoe UI',Arial,sans-serif;font-weight:600;font-size:22px;letter-spacing:7px;color:#d0805c}
</style></head><body><div class="tile"><div class="word">RonGPT</div>${label ? `<div class="label">${label}</div>` : ''}</div></body></html>`;

async function render(win, label, file) {
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(page(label))}`);
  await new Promise((r) => setTimeout(r, 300));
  const image = await win.webContents.capturePage({ x: 0, y: 0, width: 256, height: 256 });
  fs.writeFileSync(file, image.resize({ width: 256, height: 256 }).toPNG());
}

app.whenReady().then(async () => {
  fs.mkdirSync(out, { recursive: true });
  const win = new BrowserWindow({
    width: 256, height: 256, show: false, frame: false, transparent: true, backgroundColor: '#00000000', useContentSize: true,
    webPreferences: { offscreen: true },
  });
  await render(win, '', path.join(out, 'client.png'));
  await render(win, 'SERVER', path.join(out, 'server.png'));
  app.quit();
});
