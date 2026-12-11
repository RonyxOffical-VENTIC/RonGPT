// Per-user code workspaces on disk and the file tools that operate on them.
// Every path is resolved inside the workspace root, including symlinks
// (realpath), so neither the model nor the REST API can escape it.
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../../config.js';
import { HttpError } from '../../lib/http.js';
import { tr } from '../../lib/i18n.js';
import { registerTool } from './registry.js';

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const SKIP_DIRS = new Set(['.git', 'node_modules']);
export const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_READ_CHARS = 200_000;

const pathError = (msg) => new HttpError(400, msg);

export function workspacesDir() {
  return path.join(DATA_DIR, 'workspaces');
}

export function workspaceRoot(userId, workspaceId, { create = false } = {}) {
  if (!ID_RE.test(String(userId)) || !ID_RE.test(String(workspaceId))) throw pathError(tr('Invalid workspace.'));
  const root = path.join(workspacesDir(), userId, workspaceId);
  if (create) fs.mkdirSync(root, { recursive: true });
  return root;
}

function isInside(root, p) {
  const rel = path.relative(root, p);
  if (rel === '') return true;
  return rel.split(path.sep)[0] !== '..' && !path.isAbsolute(rel);
}

// Resolves a workspace-relative path to an absolute path inside the root.
export function resolveInWorkspace(root, rel = '.') {
  if (typeof rel !== 'string' || rel.includes('\0') || rel.length > 1024) throw pathError(tr('Invalid path.'));
  const cleaned = rel.replace(/\\/g, '/').trim() || '.';
  if (cleaned.startsWith('/') || /^[a-zA-Z]:/.test(cleaned) || path.isAbsolute(cleaned)) {
    throw pathError(tr('Paths must be relative to the workspace.'));
  }
  if (!fs.existsSync(root)) fs.mkdirSync(root, { recursive: true });
  const rootReal = fs.realpathSync(root);
  const target = path.resolve(rootReal, cleaned);
  if (!isInside(rootReal, target)) throw pathError(tr('The path is outside the workspace.'));
  // Follow symlinks on the deepest existing ancestor.
  let probe = target;
  while (!fs.existsSync(probe) && probe !== rootReal) probe = path.dirname(probe);
  if (!isInside(rootReal, fs.realpathSync(probe))) throw pathError(tr('The path is outside the workspace.'));
  return target;
}

export function relPath(root, abs) {
  return path.relative(fs.realpathSync(root), abs).split(path.sep).join('/') || '.';
}

// True for a path segment that can name a .git directory. Windows ignores
// case and trailing dots/spaces (".GIT", ".git.", ".git "), accepts NTFS
// stream suffixes (".git::$INDEX_ALLOCATION") and 8.3 short names ("GIT~1").
export function isGitSegment(seg) {
  const s = String(seg).split(':')[0].replace(/[. ]+$/, '').toLowerCase();
  return s === '.git' || /^git~\d+$/.test(s);
}

// Writing into .git could plant hooks or config (core.fsmonitor, filters)
// that git would later execute. Checked on the requested path and on the
// canonical on-disk path of its deepest existing ancestor, so aliases that
// the file system resolves to .git are refused as well.
function assertWritable(root, abs) {
  const rel = relPath(root, abs);
  if (rel === '.') throw pathError(tr('The workspace root itself cannot be changed.'));
  const denied = () => pathError(tr('Files inside .git cannot be changed with file tools.'));
  if (rel.split('/').some(isGitSegment)) throw denied();
  const rootReal = fs.realpathSync.native(root);
  let probe = abs;
  while (!fs.existsSync(probe) && path.dirname(probe) !== probe) probe = path.dirname(probe);
  const real = path.relative(rootReal, fs.realpathSync.native(probe));
  if (real.split(path.sep).some(isGitSegment)) throw denied();
}

export function listFiles(root, rel = '.', { recursive = true, max = 2000 } = {}) {
  const start = resolveInWorkspace(root, rel);
  if (!fs.existsSync(start)) throw new HttpError(404, tr('Path not found: {path}', { path: rel }));
  if (!fs.statSync(start).isDirectory()) throw pathError(tr('Not a directory: {path}', { path: rel }));
  const out = [];
  let truncated = false;
  const walk = (dir) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.isDirectory() === b.isDirectory() ? a.name.localeCompare(b.name) : a.isDirectory() ? -1 : 1));
    for (const e of entries) {
      if (out.length >= max) {
        truncated = true;
        return;
      }
      const abs = path.join(dir, e.name);
      if (e.isSymbolicLink()) continue;
      const isDir = e.isDirectory();
      out.push({ path: relPath(root, abs), type: isDir ? 'dir' : 'file', size: isDir ? 0 : fs.statSync(abs).size });
      if (isDir && recursive && !SKIP_DIRS.has(e.name)) walk(abs);
    }
  };
  walk(start);
  return { entries: out, truncated };
}

function isBinary(buf) {
  const n = Math.min(buf.length, 8000);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

export function readFile(root, rel) {
  const abs = resolveInWorkspace(root, rel);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) throw new HttpError(404, tr('File not found: {path}', { path: rel }));
  const size = fs.statSync(abs).size;
  if (size > MAX_FILE_BYTES) return { path: relPath(root, abs), size, binary: false, tooLarge: true, content: '' };
  const buf = fs.readFileSync(abs);
  if (isBinary(buf)) return { path: relPath(root, abs), size, binary: true, content: '' };
  return { path: relPath(root, abs), size, binary: false, content: buf.toString('utf8') };
}

export function writeFile(root, rel, content) {
  if (typeof content !== 'string') throw pathError(tr('File content must be text.'));
  if (Buffer.byteLength(content) > MAX_FILE_BYTES) throw pathError(tr('Files larger than 2 MB cannot be written.'));
  const abs = resolveInWorkspace(root, rel);
  assertWritable(root, abs);
  if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) throw pathError(tr('A directory exists at {path}.', { path: rel }));
  const existed = fs.existsSync(abs);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
  return { path: relPath(root, abs), bytes: Buffer.byteLength(content), created: !existed };
}

export function makeDir(root, rel) {
  const abs = resolveInWorkspace(root, rel);
  assertWritable(root, abs);
  fs.mkdirSync(abs, { recursive: true });
  return { path: relPath(root, abs) };
}

export function editFile(root, rel, search, replace, { all = false } = {}) {
  if (!search) throw pathError(tr('The search text must not be empty.'));
  const file = readFile(root, rel);
  if (file.binary || file.tooLarge) throw pathError(tr('Only text files up to 2 MB can be edited.'));
  const count = file.content.split(search).length - 1;
  if (count === 0) throw pathError(tr('The search text was not found in {path}.', { path: rel }));
  if (count > 1 && !all) throw pathError(tr('The search text occurs {count} times in {path}. Make it more specific or set replace_all.', { count, path: rel }));
  const next = all ? file.content.split(search).join(replace) : file.content.replace(search, () => replace);
  writeFile(root, rel, next);
  return { path: file.path, replacements: all ? count : 1 };
}

export function deletePath(root, rel) {
  const abs = resolveInWorkspace(root, rel);
  assertWritable(root, abs);
  if (!fs.existsSync(abs)) throw new HttpError(404, tr('Path not found: {path}', { path: rel }));
  const isDir = fs.statSync(abs).isDirectory();
  fs.rmSync(abs, { recursive: true, force: true });
  return { path: relPath(root, abs), deleted: isDir ? 'directory' : 'file' };
}

export function searchFiles(root, query, { max = 100 } = {}) {
  if (!query) throw pathError(tr('The search text must not be empty.'));
  const needle = query.toLowerCase();
  const matches = [];
  const { entries } = listFiles(root, '.', { max: 5000 });
  for (const e of entries) {
    if (e.type !== 'file' || e.size > 1024 * 1024 || e.path.split('/').some((s) => SKIP_DIRS.has(s))) continue;
    const buf = fs.readFileSync(path.join(fs.realpathSync(root), e.path));
    if (isBinary(buf)) continue;
    const lines = buf.toString('utf8').split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].toLowerCase().includes(needle)) {
        matches.push({ path: e.path, line: i + 1, text: lines[i].trim().slice(0, 240) });
        if (matches.length >= max) return { matches, truncated: true };
      }
    }
  }
  return { matches, truncated: false };
}

// ---- Tools ----
// A server workspace or a folder on the user's computer (run by the desktop app).
const needsWorkspace = (ctx) => Boolean(ctx.workspace || ctx.local);
const P = (description) => ({ type: 'string', description });

registerTool({
  name: 'list_files',
  label: 'List files',
  description: 'List files and directories in the current code workspace. Paths are relative to the workspace root.',
  input_schema: { type: 'object', properties: { path: P('Directory to list, default "."'), recursive: { type: 'boolean', description: 'Include subdirectories (default true)' } } },
  permission: 'code.use',
  available: needsWorkspace,
  handler: ({ path: rel = '.', recursive = true }, ctx) => {
    const { entries, truncated } = listFiles(ctx.workspace.root, rel, { recursive, max: 500 });
    const lines = entries.map((e) => (e.type === 'dir' ? `${e.path}/` : `${e.path} (${e.size} B)`));
    return (lines.join('\n') || tr('(empty)')) + (truncated ? `\n${tr('[list truncated]')}` : '');
  },
});

registerTool({
  name: 'read_file',
  label: 'Read file',
  description: 'Read a text file from the current code workspace.',
  input_schema: { type: 'object', properties: { path: P('File path relative to the workspace root') }, required: ['path'] },
  permission: 'code.use',
  available: needsWorkspace,
  handler: ({ path: rel }, ctx) => {
    const f = readFile(ctx.workspace.root, rel);
    if (f.binary) return tr('{path} is a binary file ({size} bytes).', { path: f.path, size: f.size });
    if (f.tooLarge) return tr('{path} is too large to read ({size} bytes).', { path: f.path, size: f.size });
    return f.content.length > MAX_READ_CHARS ? `${f.content.slice(0, MAX_READ_CHARS)}\n…` : f.content;
  },
});

registerTool({
  name: 'write_file',
  label: 'Write file',
  description: 'Create or overwrite a text file in the current code workspace. Parent directories are created.',
  input_schema: { type: 'object', properties: { path: P('File path relative to the workspace root'), content: P('Complete new file content') }, required: ['path', 'content'] },
  permission: 'code.use',
  available: needsWorkspace,
  handler: ({ path: rel, content }, ctx) => {
    const r = writeFile(ctx.workspace.root, rel, content);
    return tr('{action} {path} ({bytes} bytes).', { action: r.created ? tr('Created') : tr('Updated'), path: r.path, bytes: r.bytes });
  },
});

registerTool({
  name: 'edit_file',
  label: 'Edit file',
  description: 'Replace an exact text snippet in a workspace file. The search text must match exactly once unless replace_all is true.',
  input_schema: {
    type: 'object',
    properties: { path: P('File path'), search: P('Exact text to find'), replace: P('Replacement text'), replace_all: { type: 'boolean', description: 'Replace every occurrence' } },
    required: ['path', 'search', 'replace'],
  },
  permission: 'code.use',
  available: needsWorkspace,
  handler: ({ path: rel, search, replace, replace_all: all }, ctx) => {
    const r = editFile(ctx.workspace.root, rel, search, replace, { all });
    return tr('Edited {path}: {count} replacement(s).', { path: r.path, count: r.replacements });
  },
});

registerTool({
  name: 'delete_file',
  label: 'Delete file',
  description: 'Delete a file or directory in the current code workspace. Requires the user\'s approval.',
  input_schema: { type: 'object', properties: { path: P('File or directory path relative to the workspace root') }, required: ['path'] },
  permission: 'code.use',
  risk: 'approval',
  available: needsWorkspace,
  handler: ({ path: rel }, ctx) => {
    const r = deletePath(ctx.workspace.root, rel);
    return tr('Deleted {kind} {path}.', { kind: r.deleted === 'directory' ? tr('directory') : tr('file'), path: r.path });
  },
});

registerTool({
  name: 'search_files',
  label: 'Search files',
  description: 'Case-insensitive text search across the text files of the current code workspace.',
  input_schema: { type: 'object', properties: { query: P('Text to search for') }, required: ['query'] },
  permission: 'code.use',
  available: needsWorkspace,
  handler: ({ query }, ctx) => {
    const { matches, truncated } = searchFiles(ctx.workspace.root, query);
    if (!matches.length) return tr('No matches for "{query}".', { query });
    return matches.map((m) => `${m.path}:${m.line}: ${m.text}`).join('\n') + (truncated ? `\n${tr('[results truncated]')}` : '');
  },
});
