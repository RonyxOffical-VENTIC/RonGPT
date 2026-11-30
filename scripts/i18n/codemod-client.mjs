// One-off codemod: wraps user-visible strings in the React client with t().
// Strings outside functions (module constants) are only reported, because
// they must be translated at render time; those are handled by hand with tk().
import fs from 'node:fs';
import path from 'node:path';
import { parse } from '@babel/parser';
import traverseMod from '@babel/traverse';

const traverse = traverseMod.default || traverseMod;
const SRC = path.resolve(import.meta.dirname, '../../client/src');
const SKIP_FILES = ['lib/markdown.js', 'lib/csv.js', 'components/icons.jsx', 'main.jsx'];
const ATTRS = new Set(['label', 'title', 'placeholder', 'description', 'hint', 'aria-label', 'confirmLabel', 'cancelLabel', 'message', 'createLabel', 'alt', 'nextLabel', 'text']);
const PROPS = new Set(['label', 'title', 'message', 'confirmLabel', 'cancelLabel', 'description', 'placeholder', 'hint', 'sub', 'meta']);
const BRAND = new Set(['RonGPT', 'Developed by Ronyx', 'Powered by Magic Services', 'Magic Services', 'Ronyx']);
const human = (s) => /[A-Za-z]{2}/.test(s) && !BRAND.has(s.trim()) && !/^[a-z0-9_.\-/:]+$/.test(s.trim());

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === 'i18n' ? [] : walk(p);
    return /\.(jsx?|mjs)$/.test(e.name) ? [p] : [];
  });
}

const q = (s) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n')}'`;

function templateCall(node, src) {
  let i = 0;
  let key = '';
  const vars = [];
  node.quasis.forEach((quasi, idx) => {
    key += quasi.value.cooked;
    const expr = node.expressions[idx];
    if (!expr) return;
    const code = src.slice(expr.start, expr.end);
    let name = (code.match(/([A-Za-z_]\w*)\s*(?:\(.*\))?\s*$/) || [])[1] || `v${i}`;
    if (['toLocaleString', 'join', 'slice', 'length', 'message', 'trim'].includes(name)) name = `v${i}`;
    if (vars.some((v) => v.name === name)) name = `${name}${i}`;
    i++;
    vars.push({ name, code });
    key += `{${name}}`;
  });
  return `t(${q(key)}, { ${vars.map((v) => (v.name === v.code ? v.name : `${v.name}: ${v.code}`)).join(', ')} })`;
}

const report = [];
for (const file of walk(SRC)) {
  const rel = path.relative(SRC, file).split(path.sep).join('/');
  if (SKIP_FILES.includes(rel)) continue;
  const src = fs.readFileSync(file, 'utf8');
  const ast = parse(src, { sourceType: 'module', plugins: ['jsx'] });
  const edits = [];
  const inFn = (p) => Boolean(p.getFunctionParent());
  const wrapLiteral = (p, jsx) => {
    const n = p.node;
    if (!human(n.value)) return;
    const fn = inFn(p) ? 't' : 'tk';
    const call = `${fn}(${q(n.value)})`;
    edits.push({ start: n.start, end: n.end, text: jsx ? `{${call}}` : call });
  };
  const wrapTemplate = (p) => {
    const n = p.node;
    const text = n.quasis.map((x) => x.value.cooked).join('');
    if (!human(text)) return;
    if (!inFn(p)) return report.push(`${rel}:${n.loc.start.line} module-level template`);
    edits.push({ start: n.start, end: n.end, text: templateCall(n, src) });
  };
  // Is this literal a "value" position we translate? (inside a translated attr/prop, possibly via ?: or ||)
  const inTarget = (p) => {
    let cur = p;
    while (cur.parentPath && ['ConditionalExpression', 'LogicalExpression'].includes(cur.parentPath.node.type)) {
      if (cur.parentPath.node.type === 'ConditionalExpression' && cur.key === 'test') return null;
      cur = cur.parentPath;
    }
    const parent = cur.parentPath;
    if (!parent) return null;
    if (parent.node.type === 'JSXAttribute' && ATTRS.has(parent.node.name.name)) return 'attr';
    if (parent.node.type === 'JSXExpressionContainer' && parent.parentPath.node.type === 'JSXAttribute' && ATTRS.has(parent.parentPath.node.name.name)) return 'expr';
    if (parent.node.type === 'JSXExpressionContainer' && parent.parentPath.node.type !== 'JSXAttribute') return 'expr';
    if (parent.node.type === 'ObjectProperty' && cur.key === 'value' && PROPS.has(parent.node.key.name || parent.node.key.value)) return 'expr';
    if (parent.node.type === 'CallExpression' && cur.key === 0) {
      const c = src.slice(parent.node.callee.start, parent.node.callee.end);
      if (/^toast\.(success|error|info)$|^set(Error|KeyError|EnvError)$|^new Error$/.test(c)) return 'expr';
    }
    // Option tuples such as [['balanced', 'Balanced'], ...]: translate the label positions.
    if (parent.node.type === 'ArrayExpression' && cur.key >= 1 && parent.parentPath?.node.type === 'ArrayExpression') return 'expr';
    return null;
  };

  traverse(ast, {
    JSXText(p) {
      const raw = p.node.value;
      const trimmed = raw.trim();
      if (!human(trimmed)) return;
      const parentEl = p.parentPath.node.openingElement?.name?.name;
      if (['kbd', 'code'].includes(parentEl)) return;
      if (!inFn(p)) return;
      const lead = raw.length - raw.trimStart().length;
      const startOff = p.node.start + lead;
      const key = trimmed.replace(/\s+/g, ' ');
      edits.push({ start: startOff, end: startOff + trimmed.length, text: `{t(${q(key)})}` });
    },
    StringLiteral(p) {
      const where = inTarget(p);
      if (!where) return;
      wrapLiteral(p, where === 'attr');
    },
    TemplateLiteral(p) {
      if (p.parentPath.node.type === 'TaggedTemplateExpression') return;
      const where = inTarget(p);
      if (!where || !p.node.expressions.length && !human(p.node.quasis[0].value.cooked)) return;
      if (where === 'attr') return;
      wrapTemplate(p);
    },
  });

  if (!edits.length) continue;
  edits.sort((a, b) => b.start - a.start);
  let out = src;
  let last = Infinity;
  for (const e of edits) {
    if (e.end > last) continue; // nested edit already covered
    out = out.slice(0, e.start) + e.text + out.slice(e.end);
    last = e.start;
  }
  if (!/import \{[^}]*\bt\b[^}]*\} from '[^']*i18n/.test(out)) {
    const relImp = path.relative(path.dirname(file), path.join(SRC, 'i18n', 'index.js')).split(path.sep).join('/');
    const imp = `import { t } from '${relImp.startsWith('.') ? relImp : `./${relImp}`}';\n`;
    const matches = [...out.matchAll(/^import [\s\S]*?;\s*$/gm)];
    const lastImp = matches.pop();
    out = lastImp ? out.slice(0, lastImp.index + lastImp[0].length) + '\n' + imp.trimEnd() + out.slice(lastImp.index + lastImp[0].length) : imp + out;
  }
  fs.writeFileSync(file, out);
  console.log(`${rel}: ${edits.length} strings`);
}
console.log('\nModule-level strings to handle manually:\n' + report.join('\n'));
