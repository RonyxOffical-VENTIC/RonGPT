// Verifies client translations:
//  1. every t() call refers to the imported translator (no shadowing),
//  2. every key used with t()/tk() has a German translation,
//  3. German translations keep the same {placeholders}.
// Exits non-zero on problems; used by `npm test`.
import fs from 'node:fs';
import path from 'node:path';
import { parse } from '@babel/parser';
import traverseMod from '@babel/traverse';

const traverse = traverseMod.default || traverseMod;
const ROOT = path.resolve(import.meta.dirname, '../..');
const problems = [];

function walk(dir, exts) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return walk(p, exts);
    return exts.test(e.name) ? [p] : [];
  });
}

function collect(dirs, fnName, exts) {
  const keys = new Map();
  for (const dir of dirs) {
    for (const file of walk(path.join(ROOT, dir), exts)) {
      if (/i18n[\\/](de|index)\.js$|i18n-de\.js$|lib[\\/]i18n\.js$/.test(file)) continue;
      const src = fs.readFileSync(file, 'utf8');
      const ast = parse(src, { sourceType: 'module', plugins: ['jsx'] });
      traverse(ast, {
        CallExpression(p) {
          const callee = p.node.callee;
          if (callee.type !== 'Identifier' || !fnName.includes(callee.name)) return;
          const binding = p.scope.getBinding(callee.name);
          if (!binding || binding.kind !== 'module') {
            problems.push(`${path.relative(ROOT, file)}:${p.node.loc.start.line} "${callee.name}" is shadowed by a local variable`);
            return;
          }
          const arg = p.node.arguments[0];
          if (arg?.type === 'StringLiteral') keys.set(arg.value, `${path.relative(ROOT, file)}:${p.node.loc.start.line}`);
        },
      });
    }
  }
  return keys;
}

const placeholders = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');

async function check(label, keys, dictFile) {
  const { DE } = await import(`file://${path.join(ROOT, dictFile).replace(/\\/g, '/')}?${Date.now()}`);
  const missing = [...keys.keys()].filter((k) => !(k in DE));
  for (const k of missing) problems.push(`${label}: missing German for "${k}" (${keys.get(k)})`);
  for (const [k, val] of Object.entries(DE)) {
    if (placeholders(k) !== placeholders(val)) problems.push(`${label}: placeholder mismatch in "${k}"`);
  }
  return { total: keys.size, missing: missing.length };
}

const client = await check('client', collect(['client/src'], ['t', 'tk'], /\.(jsx?|mjs)$/), 'client/src/i18n/de.js');
const server = await check('server', collect(['server'], ['tr'], /\.js$/), 'server/lib/i18n-de.js');

if (process.argv.includes('--missing')) {
  // Prints missing keys as JSON for translation work.
  const all = problems.filter((p) => p.includes('missing German')).map((p) => p.match(/"(.*)" \(/)[1]);
  console.log(JSON.stringify([...new Set(all)], null, 1));
  process.exit(0);
}
console.log(`client: ${client.total} keys, ${client.missing} missing · server: ${server.total} keys, ${server.missing} missing`);
if (problems.length) {
  console.log(problems.slice(0, 200).join('\n'));
  process.exit(1);
}
