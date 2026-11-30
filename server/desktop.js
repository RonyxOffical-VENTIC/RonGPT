// Desktop integration: serves the RonGPT desktop app's installer and update
// feed to clients, and a small download page. The update files are bundled
// by "Server Activation RonGPT" and located via RONGPT_CLIENT_UPDATES_DIR.
import fs from 'node:fs';
import path from 'node:path';
import express, { Router } from 'express';
import { PRODUCT } from './config.js';
import { tr, currentLanguage } from './lib/i18n.js';

export function clientUpdatesDir() {
  const dir = process.env.RONGPT_CLIENT_UPDATES_DIR;
  return dir && fs.existsSync(dir) ? dir : null;
}

// Minimal reader for electron-builder's latest.yml (flat keys we need).
export function clientRelease() {
  const dir = clientUpdatesDir();
  if (!dir) return null;
  const file = path.join(dir, 'latest.yml');
  if (!fs.existsSync(file)) return null;
  const text = fs.readFileSync(file, 'utf8');
  const get = (key) => (text.match(new RegExp(`^${key}:\\s*['"]?(.+?)['"]?\\s*$`, 'm')) || [])[1] || null;
  const installer = get('path');
  if (!installer || !fs.existsSync(path.join(dir, path.basename(installer)))) return null;
  return {
    version: get('version'),
    file: path.basename(installer),
    releaseDate: get('releaseDate'),
    size: fs.statSync(path.join(dir, path.basename(installer))).size,
    url: `/updates/client/${encodeURIComponent(path.basename(installer))}`,
  };
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function downloadPage(release) {
  const body = release
    ? `<p>${escapeHtml(tr('Install the RonGPT desktop app on this computer. It connects to this server and updates itself automatically.'))}</p>
       <a class="btn" href="${release.url}">${escapeHtml(tr('Download RonGPT for Windows'))}</a>
       <p class="meta">${escapeHtml(tr('Version {version} · {size} MB', { version: release.version, size: (release.size / 1048576).toFixed(1) }))}</p>
       <p class="meta">${escapeHtml(tr('After installing, enter this server address:'))}<br><code id="addr"></code></p>`
    : `<p>${escapeHtml(tr('No desktop app is bundled with this server. Use RonGPT in the browser instead.'))}</p>
       <a class="btn" href="/">${escapeHtml(tr('Open RonGPT'))}</a>`;
  return `<!doctype html><html lang="${currentLanguage()}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>RonGPT – ${escapeHtml(tr('Download'))}</title>
<style>
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#faf9f5;color:#1f1e1d;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;padding:16px}
main{max-width:460px;text-align:center}
h1{font-family:Georgia,'Times New Roman',serif;font-size:44px;font-weight:600;letter-spacing:-.02em;margin:0 0 12px}
p{color:#4a4945;line-height:1.6}.meta{font-size:13px;color:#7a7872}
.btn{display:inline-block;margin:12px 0;padding:12px 22px;border-radius:8px;background:#1f1e1d;color:#faf9f5;text-decoration:none;font-weight:500}
code{background:#f3f1ea;padding:2px 6px;border-radius:4px}
footer{margin-top:32px;font-size:12px;color:#a5a29a}
@media (prefers-color-scheme:dark){body{background:#1f1e1c;color:#ecebe5}p{color:#cfcdc5}.btn{background:#ecebe5;color:#1f1e1c}code{background:#2a2926}}
</style></head><body><main><h1>RonGPT</h1>${body}
<footer>Developed by Ronyx · Powered by Magic Services · ${escapeHtml(PRODUCT.version)}</footer></main>
<script src="/download.js"></script></body></html>`;
}

export function desktopRouter() {
  const r = Router();

  r.get('/api/desktop/info', (req, res) => {
    res.json({ serverVersion: PRODUCT.version, managed: Boolean(process.env.RONGPT_DESKTOP_SERVER), client: clientRelease() });
  });

  r.get('/download', (req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.type('html').send(downloadPage(clientRelease()));
  });
  // Fills in the server address shown on the download page (no inline script under CSP).
  r.get('/download.js', (req, res) => {
    res.type('application/javascript').send("var a=document.getElementById('addr');if(a)a.textContent=location.origin;");
  });

  // Update feed for electron-updater (generic provider) and installer downloads.
  r.use('/updates/client', (req, res, next) => {
    const dir = clientUpdatesDir();
    if (!dir) return res.status(404).json({ error: tr('No desktop app updates are available on this server.') });
    if (/\.ya?ml$/.test(req.path)) res.setHeader('Cache-Control', 'no-cache');
    express.static(dir, { index: false, dotfiles: 'deny', fallthrough: false })(req, res, next);
  });

  return r;
}
