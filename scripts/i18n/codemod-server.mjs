// One-off codemod: wraps user-facing server strings in tr(). Kept for reference
// and for re-running on new code (it skips strings that are already wrapped).
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../../server');

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p) : p.endsWith('.js') ? [p] : [];
  });
}

// `text ${a.b} more` → tr('text {b} more', { b: a.b })
export function convertTemplate(body) {
  const vars = [];
  let i = 0;
  const key = body.replace(/\$\{([^}]+)\}/g, (_, expr) => {
    const base = (expr.match(/([A-Za-z_]\w*)\s*(?:\(.*\))?\s*$/) || [])[1];
    let name = base && !['join', 'toLocaleString', 'message'].includes(base) ? base : `v${i}`;
    if (vars.some((v) => v.name === name)) name = `${name}${i}`;
    i++;
    vars.push({ name, expr: expr.trim() });
    return `{${name}}`;
  });
  const esc = key.replace(/\\`/g, '`').replace(/'/g, "\\'");
  return vars.length ? `tr('${esc}', { ${vars.map((v) => (v.name === v.expr ? v.name : `${v.name}: ${v.expr}`)).join(', ')} })` : `tr('${esc}')`;
}

const CALLS = '(?:badRequest|notFound|forbidden|unauthorized|conflict)';
let changed = 0;
for (const file of walk(ROOT)) {
  if (file.includes(`${path.sep}lib${path.sep}i18n`)) continue;
  let src = fs.readFileSync(file, 'utf8');
  const before = src;
  src = src.replace(new RegExp(`(${CALLS}\\()'((?:[^'\\\\]|\\\\.)*)'`, 'g'), "$1tr('$2')");
  src = src.replace(new RegExp(`(${CALLS}\\()\`([^\`]*)\``, 'g'), (_, call, body) => `${call}${convertTemplate(body)}`);
  src = src.replace(/(new HttpError\(\d+, )'((?:[^'\\]|\\.)*)'/g, "$1tr('$2')");
  src = src.replace(/(new HttpError\(\d+, )`([^`]*)`/g, (_, call, body) => `${call}${convertTemplate(body)}`);
  if (src !== before) {
    if (!/import \{ tr[ ,]/.test(src)) {
      const rel = path.relative(path.dirname(file), path.join(ROOT, 'lib', 'i18n.js')).split(path.sep).join('/');
      const imp = `import { tr } from '${rel.startsWith('.') ? rel : `./${rel}`}';\n`;
      const lastImport = [...src.matchAll(/^import .*?;\s*$/gms)].pop();
      src = lastImport ? src.slice(0, lastImport.index + lastImport[0].length) + imp + src.slice(lastImport.index + lastImport[0].length) : imp + src;
    }
    fs.writeFileSync(file, src);
    changed++;
    console.log('updated', path.relative(ROOT, file));
  }
}
console.log(`${changed} files changed`);
