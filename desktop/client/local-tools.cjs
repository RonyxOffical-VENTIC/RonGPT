// File and command tools that run on THIS computer, inside a folder the user
// picked. The RonGPT server only sends tool calls; every path is resolved
// inside the folder (including symlinks) before anything is touched.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_READ_CHARS = 200_000;
const MAX_OUTPUT = 200_000;
const SKIP_DIRS = new Set(['.git', 'node_modules']);
const SECRET_ENV = /(SECRET|TOKEN|PASSWORD|PASSWD|PASS$|_KEY$|^KEY$|API_?KEY|CREDENTIAL|PRIVATE|AUTH|COOKIE|SESSION|^RONGPT_|DATABASE_URL|^AWS_|^AZURE_|^GCP_|^GOOGLE_|^OPENAI|^ANTHROPIC|^NPM_CONFIG__AUTH)/i;

class ToolError extends Error {}
const fail = (msg) => {
  throw new ToolError(msg);
};

function isInside(root, p) {
  const rel = path.relative(root, p);
  return rel === '' || (rel.split(path.sep)[0] !== '..' && !path.isAbsolute(rel));
}

// Segment that Windows or git would treat as the .git directory (case,
// trailing dots/spaces, NTFS streams, 8.3 short names).
function isGitSegment(seg) {
  const s = String(seg).split(':')[0].replace(/[. ]+$/, '').toLowerCase();
  return s === '.git' || /^git~\d+$/.test(s);
}

function resolveIn(root, rel = '.') {
  if (typeof rel !== 'string' || rel.includes('\0') || rel.length > 1024) fail('Invalid path.');
  const cleaned = rel.replace(/\\/g, '/').trim() || '.';
  if (cleaned.startsWith('/') || /^[a-zA-Z]:/.test(cleaned) || path.isAbsolute(cleaned)) fail('Paths must be relative to the folder.');
  if (!fs.existsSync(root)) fail('The folder no longer exists on this computer.');
  const rootReal = fs.realpathSync(root);
  const target = path.resolve(rootReal, cleaned);
  if (!isInside(rootReal, target)) fail('The path is outside the folder.');
  let probe = target;
  while (!fs.existsSync(probe) && probe !== rootReal) probe = path.dirname(probe);
  if (!isInside(rootReal, fs.realpathSync(probe))) fail('The path is outside the folder.');
  return { abs: target, rootReal };
}

const relOf = (rootReal, abs) => path.relative(rootReal, abs).split(path.sep).join('/') || '.';

// Writing into .git could plant hooks or config that git later runs.
function assertWritable(rootReal, abs) {
  const rel = relOf(rootReal, abs);
  if (rel === '.') fail('The folder itself cannot be changed.');
  if (rel.split('/').some(isGitSegment)) fail('Files inside .git cannot be changed with file tools.');
  let probe = abs;
  while (!fs.existsSync(probe) && path.dirname(probe) !== probe) probe = path.dirname(probe);
  const real = path.relative(fs.realpathSync.native(rootReal), fs.realpathSync.native(probe));
  if (real.split(path.sep).some(isGitSegment)) fail('Files inside .git cannot be changed with file tools.');
}

function isBinary(buf) {
  const n = Math.min(buf.length, 8000);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

function list(root, { path: rel = '.', recursive = true } = {}) {
  const { abs, rootReal } = resolveIn(root, rel);
  if (!fs.existsSync(abs)) fail(`Path not found: ${rel}`);
  if (!fs.statSync(abs).isDirectory()) fail(`Not a directory: ${rel}`);
  const out = [];
  let truncated = false;
  const walk = (dir) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.isDirectory() === b.isDirectory() ? a.name.localeCompare(b.name) : a.isDirectory() ? -1 : 1));
    for (const e of entries) {
      if (out.length >= 500) {
        truncated = true;
        return;
      }
      if (e.isSymbolicLink()) continue;
      const p = path.join(dir, e.name);
      const isDir = e.isDirectory();
      out.push(isDir ? `${relOf(rootReal, p)}/` : `${relOf(rootReal, p)} (${fs.statSync(p).size} B)`);
      if (isDir && recursive && !SKIP_DIRS.has(e.name)) walk(p);
    }
  };
  walk(abs);
  return (out.join('\n') || '(empty)') + (truncated ? '\n[list truncated]' : '');
}

function readText(root, rel) {
  const { abs, rootReal } = resolveIn(root, rel);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) fail(`File not found: ${rel}`);
  const size = fs.statSync(abs).size;
  const p = relOf(rootReal, abs);
  if (size > MAX_FILE_BYTES) return { p, size, tooLarge: true };
  const buf = fs.readFileSync(abs);
  if (isBinary(buf)) return { p, size, binary: true };
  return { p, size, content: buf.toString('utf8') };
}

function read(root, { path: rel }) {
  const f = readText(root, rel);
  if (f.binary) return `${f.p} is a binary file (${f.size} bytes).`;
  if (f.tooLarge) return `${f.p} is too large to read (${f.size} bytes).`;
  return f.content.length > MAX_READ_CHARS ? `${f.content.slice(0, MAX_READ_CHARS)}\n…` : f.content;
}

function writeText(root, rel, content) {
  if (typeof content !== 'string') fail('File content must be text.');
  if (Buffer.byteLength(content) > MAX_FILE_BYTES) fail('Files larger than 2 MB cannot be written.');
  const { abs, rootReal } = resolveIn(root, rel);
  assertWritable(rootReal, abs);
  if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) fail(`A directory exists at ${rel}.`);
  const existed = fs.existsSync(abs);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
  return `${existed ? 'Updated' : 'Created'} ${relOf(rootReal, abs)} (${Buffer.byteLength(content)} bytes).`;
}

function edit(root, { path: rel, search, replace, replace_all: all }) {
  if (!search) fail('The search text must not be empty.');
  const f = readText(root, rel);
  if (f.binary || f.tooLarge) fail('Only text files up to 2 MB can be edited.');
  const count = f.content.split(search).length - 1;
  if (count === 0) fail(`The search text was not found in ${rel}.`);
  if (count > 1 && !all) fail(`The search text occurs ${count} times in ${rel}. Make it more specific or set replace_all.`);
  const next = all ? f.content.split(search).join(replace) : f.content.replace(search, () => replace);
  writeText(root, rel, next);
  return `Edited ${f.p}: ${all ? count : 1} replacement(s).`;
}

function remove(root, { path: rel }) {
  const { abs, rootReal } = resolveIn(root, rel);
  assertWritable(rootReal, abs);
  if (!fs.existsSync(abs)) fail(`Path not found: ${rel}`);
  const isDir = fs.statSync(abs).isDirectory();
  fs.rmSync(abs, { recursive: true, force: true });
  return `Deleted ${isDir ? 'directory' : 'file'} ${relOf(rootReal, abs)}.`;
}

function search(root, { query }) {
  if (!query) fail('The search text must not be empty.');
  const needle = String(query).toLowerCase();
  const { rootReal } = resolveIn(root, '.');
  const matches = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (matches.length >= 100) return;
      if (e.isSymbolicLink()) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) walk(p);
      } else if (fs.statSync(p).size <= 1024 * 1024) {
        const buf = fs.readFileSync(p);
        if (isBinary(buf)) continue;
        const lines = buf.toString('utf8').split(/\r?\n/);
        for (let i = 0; i < lines.length && matches.length < 100; i++) {
          if (lines[i].toLowerCase().includes(needle)) matches.push(`${relOf(rootReal, p)}:${i + 1}: ${lines[i].trim().slice(0, 240)}`);
        }
      }
    }
  };
  walk(rootReal);
  return matches.length ? matches.join('\n') + (matches.length >= 100 ? '\n[results truncated]' : '') : `No matches for "${query}".`;
}

function killTree(child) {
  if (!child.pid) return;
  try {
    if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    else process.kill(-child.pid, 'SIGKILL');
  } catch {
    try { child.kill('SIGKILL'); } catch { /* already gone */ }
  }
}

function run(root, { command }, { timeoutMs = 60_000 } = {}) {
  const { rootReal } = resolveIn(root, '.');
  return new Promise((resolve) => {
    const started = Date.now();
    const env = {};
    for (const [k, v] of Object.entries(process.env)) if (!SECRET_ENV.test(k)) env[k] = v;
    let output = '';
    let truncated = false;
    let timedOut = false;
    const child = spawn(String(command), {
      cwd: rootReal, env: { ...env, CI: '1', FORCE_COLOR: '0' }, shell: true, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'],
    });
    const onData = (chunk) => {
      if (output.length < MAX_OUTPUT) output += chunk.toString('utf8');
      else truncated = true;
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, timeoutMs);
    const finish = (code, error) => {
      clearTimeout(timer);
      const status = timedOut ? 'Timed out and was stopped.' : error ? `Failed to start: ${error}` : `Exit code ${code}.`;
      resolve(`$ ${command}\n${output.slice(0, MAX_OUTPUT)}${truncated ? '\n[output truncated]' : ''}\n${status} (${Date.now() - started} ms)`);
    };
    child.on('error', (err) => finish(null, err.message));
    child.on('close', (code) => finish(code, null));
  });
}

const TOOLS = { list_files: list, read_file: read, write_file: (r, a) => writeText(r, a.path, a.content), edit_file: edit, delete_file: remove, search_files: search, run_command: run };

// Returns { ok, output }. Never throws.
async function runLocalTool(root, name, args, opts) {
  const fn = TOOLS[name];
  if (!fn) return { ok: false, output: `The tool "${name}" is not available for local folders.` };
  try {
    return { ok: true, output: String(await fn(root, args || {}, opts)) };
  } catch (err) {
    return { ok: false, output: err.message || String(err) };
  }
}

module.exports = { runLocalTool, isGitSegment };
