// Lists string literals in the client that look like visible English text but
// are not passed through t()/tk(). Used while translating; not part of tests.
import fs from 'node:fs';
import path from 'node:path';
import { parse } from '@babel/parser';
import traverseMod from '@babel/traverse';

const traverse = traverseMod.default || traverseMod;
const SRC = path.resolve(import.meta.dirname, '../../client/src');
const SKIP = /i18n|icons\.jsx|markdown\.js|csv\.js|main\.jsx/;
const IGNORE_KEYS = new Set(['className', 'icon', 'variant', 'tone', 'size', 'type', 'align', 'role', 'name', 'value', 'key', 'id', 'href', 'to', 'src', 'accept', 'autoComplete', 'inputMode', 'kind', 'status']);

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p) : /\.(jsx?)$/.test(e.name) ? [p] : [];
  });
}

for (const file of walk(SRC)) {
  if (SKIP.test(file)) continue;
  const src = fs.readFileSync(file, 'utf8');
  const ast = parse(src, { sourceType: 'module', plugins: ['jsx'] });
  const hits = [];
  const visit = (p, text) => {
    if (!/[A-Za-z]{2,}/.test(text) || !/\s|^[A-Z]/.test(text)) return;
    if (/^(RonGPT|Developed by Ronyx|Powered by Magic Services)$/.test(text.trim())) return;
    let cur = p;
    while (cur) {
      const n = cur.node;
      if (n.type === 'CallExpression' && ['t', 'tk', 'require'].includes(n.callee.name)) return;
      if (n.type === 'CallExpression' && /api\.|fetch|querySelector|setItem|getItem|addEventListener|createElement|matchMedia|setAttribute|navigate|startsWith|includes|test|match|replace|split|join|padEnd/.test(src.slice(n.callee.start, n.callee.end))) return;
      if (n.type === 'ImportDeclaration' || n.type === 'ExportNamedDeclaration' && n.source) return;
      if (n.type === 'JSXAttribute' && IGNORE_KEYS.has(n.name.name)) return;
      if (n.type === 'ObjectProperty' && IGNORE_KEYS.has(n.key?.name)) return;
      if (n.type === 'BinaryExpression' || n.type === 'SwitchCase') return;
      cur = cur.parentPath;
    }
    hits.push(`${p.node.loc.start.line}: ${text.replace(/\s+/g, ' ').slice(0, 90)}`);
  };
  traverse(ast, {
    StringLiteral(p) { visit(p, p.node.value); },
    TemplateLiteral(p) { visit(p, p.node.quasis.map((q) => q.value.cooked).join('{}')); },
    JSXText(p) { visit(p, p.node.value.trim()); },
  });
  if (hits.length) console.log(`\n## ${path.relative(SRC, file)}\n${hits.join('\n')}`);
}
