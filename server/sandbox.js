// Artifact sandbox. Artifacts render inside an <iframe sandbox="allow-scripts">
// without allow-same-origin, so they run in an opaque origin: no access to the
// app's cookies, storage, DOM or authenticated API. This page has its own CSP
// that forbids network connections from artifact code.
import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { ROOT_DIR } from './config.js';

// Packaged builds ship these files in vendor/; development uses node_modules.
const vendorFile = (name, devPath) => {
  const packaged = path.join(ROOT_DIR, 'vendor', name);
  return fs.existsSync(packaged) ? packaged : path.join(ROOT_DIR, 'node_modules', devPath);
};
const VENDOR = {
  'react.js': vendorFile('react.js', 'react18/umd/react.production.min.js'),
  'react-dom.js': vendorFile('react-dom.js', 'react-dom18/umd/react-dom.production.min.js'),
  'babel.js': vendorFile('babel.js', '@babel/standalone/babel.min.js'),
};

const FRAME_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>html,body{margin:0;font-family:system-ui,sans-serif}</style></head>
<body><script src="/sandbox/frame.js"></script></body></html>`;

// Runs inside the sandboxed frame. Receives {type, content} from the parent.
const FRAME_JS = `(function(){
  var origin = location.origin;
  function report(kind, message){ try { parent.postMessage({ source: 'rongpt-sandbox', kind: kind, message: String(message) }, '*'); } catch (e) {} }
  window.addEventListener('error', function(e){ report('error', e.message); });
  function reactDoc(code){
    var src = code
      .replace(/^\\s*import\\s+[^;]*?from\\s+['"]react(-dom)?(\\/client)?['"];?\\s*$/gm, '')
      .replace(/^\\s*import\\s+['"][^'"]+['"];?\\s*$/gm, '');
    var name = null;
    var m = src.match(/export\\s+default\\s+function\\s+([A-Za-z0-9_$]+)/);
    if (m) { name = m[1]; src = src.replace(/export\\s+default\\s+function/, 'function'); }
    else {
      m = src.match(/export\\s+default\\s+([A-Za-z0-9_$]+)\\s*;?/);
      if (m) { name = m[1]; src = src.replace(m[0], ''); }
      else if (/export\\s+default\\s+/.test(src)) { src = src.replace(/export\\s+default\\s+/, 'const __Default = '); name = '__Default'; }
    }
    src = src.replace(/^\\s*export\\s+(?=(const|function|class|let|var)\\b)/gm, '');
    if (!name) { var f = src.match(/function\\s+(App|[A-Z][A-Za-z0-9_]*)\\s*\\(/); name = f ? f[1] : null; }
    if (!name) throw new Error('No component found. Export a default React component.');
    var compiled = Babel.transform(src + '\\n;window.__Artifact = ' + name + ';', {
      filename: 'artifact.tsx',
      presets: [['react', { runtime: 'classic' }], 'typescript']
    }).code;
    return compiled;
  }
  window.addEventListener('message', function(ev){
    var data = ev.data || {};
    if (data.source !== 'rongpt-host') return;
    try {
      if (data.type === 'html') {
        document.open(); document.write(data.content); document.close();
      } else if (data.type === 'svg') {
        document.open();
        document.write('<!doctype html><html><head><style>html,body{margin:0;height:100%;display:flex;align-items:center;justify-content:center;background:#fff}svg{max-width:100%;max-height:100vh}</style></head><body>' + data.content + '</body></html>');
        document.close();
      } else if (data.type === 'react') {
        var head = '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
          + '<style>html,body{margin:0;font-family:system-ui,-apple-system,Segoe UI,sans-serif}*{box-sizing:border-box}</style>'
          + '<script src="' + origin + '/sandbox/vendor/react.js"><\\/script>'
          + '<script src="' + origin + '/sandbox/vendor/react-dom.js"><\\/script>'
          + '<script src="' + origin + '/sandbox/vendor/babel.js"><\\/script></head><body><div id="root"></div>'
          + '<script>window.addEventListener("error",function(e){var r=document.getElementById("root");r.innerHTML="";var p=document.createElement("pre");p.style.cssText="color:#b42318;padding:16px;white-space:pre-wrap;font:13px ui-monospace,monospace";p.textContent=e.message;r.appendChild(p);parent.postMessage({source:"rongpt-sandbox",kind:"error",message:e.message},"*");});<\\/script>'
          + '<script>var __code=' + JSON.stringify(data.content).replace(/<\\//g, '<\\\\/') + ';'
          + 'var {useState,useEffect,useRef,useMemo,useCallback,useReducer,useContext,createContext,Fragment,useLayoutEffect,useId}=React;'
          + 'try{var __js=(' + reactDoc.toString() + ')(__code);(0,eval)(__js);ReactDOM.createRoot(document.getElementById("root")).render(React.createElement(window.__Artifact));parent.postMessage({source:"rongpt-sandbox",kind:"ready"},"*");}catch(e){window.dispatchEvent(new ErrorEvent("error",{message:e.message}));}'
          + '<\\/script></body></html>';
        document.open(); document.write(head); document.close();
        return;
      }
      report('ready', '');
    } catch (e) { report('error', e.message); }
  });
  report('loaded', '');
})();`;

export function sandboxRouter() {
  const r = Router();
  r.use((req, res, next) => {
    const host = `${req.protocol}://${req.headers.host}`;
    res.setHeader('Content-Security-Policy', [
      "default-src 'none'",
      `script-src 'self' ${host} 'unsafe-inline' 'unsafe-eval'`,
      "style-src 'unsafe-inline' data:",
      'img-src data: blob: https:',
      'font-src data: https:',
      'media-src data: blob:',
      "connect-src 'none'",
      "form-action 'none'",
      "frame-ancestors 'self'",
    ].join('; '));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    next();
  });
  r.get('/frame.html', (req, res) => res.type('html').send(FRAME_HTML));
  r.get('/frame.js', (req, res) => res.type('application/javascript').send(FRAME_JS));
  r.get('/vendor/:name', (req, res, next) => {
    const file = VENDOR[req.params.name];
    if (!file) return next();
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.type('application/javascript').sendFile(file);
  });
  return r;
}
