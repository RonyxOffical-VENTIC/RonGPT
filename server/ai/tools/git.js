// Git integration for workspaces through the git CLI (no shell). Git is
// confined to the workspace (GIT_CEILING_DIRECTORIES) and repository hooks
// are disabled, so a workspace can never act on an enclosing repository.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { HttpError } from '../../lib/http.js';
import { tr } from '../../lib/i18n.js';
import { registerTool } from './registry.js';
import { safeEnv } from './terminal.js';
import { workspacesDir } from './workspace.js';

let available = null;

function exec(args, { cwd, timeout = 20_000 } = {}) {
  return new Promise((resolve) => {
    execFile('git', args, {
      cwd, timeout, maxBuffer: 8 * 1024 * 1024, windowsHide: true,
      env: safeEnv({
        GIT_TERMINAL_PROMPT: '0', GIT_CEILING_DIRECTORIES: cwd ? path.dirname(cwd) : '', GIT_CONFIG_NOSYSTEM: '1', LC_ALL: 'C',
        // ":" is git's built-in no-op editor; no pager, askpass or ssh program runs.
        GIT_EDITOR: ':', GIT_SEQUENCE_EDITOR: ':', GIT_PAGER: 'cat', GIT_ASKPASS: '', SSH_ASKPASS: '',
      }),
    }, (err, stdout, stderr) => resolve({ ok: !err, code: err?.code ?? 0, stdout: String(stdout), stderr: String(stderr), missing: err?.code === 'ENOENT' }));
  });
}

export async function gitAvailable() {
  if (available === null) {
    const r = await exec(['--version']);
    available = r.ok ? r.stdout.trim() : false;
  }
  return available;
}

function hooksDir() {
  const dir = path.join(workspacesDir(), '.no-hooks');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// Config keys that make git run other programs are overridden on every call,
// so a repository config cannot turn a read-only command into code execution.
const SAFE_CONFIG = [
  'core.fsmonitor=false', 'core.untrackedCache=false', 'core.editor=:', 'core.pager=cat', 'core.askPass=',
  'core.sshCommand=', 'credential.helper=', 'protocol.allow=never', 'commit.gpgSign=false', 'tag.gpgSign=false',
  'core.quotepath=off',
];

async function git(root, args, opts) {
  if (!(await gitAvailable())) throw new HttpError(409, tr('Git is not installed on the server.'));
  const config = [`core.hooksPath=${hooksDir()}`, ...SAFE_CONFIG].flatMap((kv) => ['-c', kv]);
  return exec(['--no-pager', ...config, ...args], { cwd: root, ...opts });
}

export async function isRepo(root) {
  return fs.existsSync(path.join(root, '.git'));
}

async function requireRepo(root) {
  if (!(await isRepo(root))) throw new HttpError(409, tr('This workspace is not a Git repository yet. Initialize Git first.'));
}

function failed(r) {
  return new HttpError(400, (r.stderr || r.stdout || tr('Git command failed.')).trim().slice(0, 2000));
}

export async function gitInit(root) {
  if (await isRepo(root)) return { initialized: false };
  let r = await git(root, ['init', '-b', 'main']);
  if (!r.ok) r = await git(root, ['init']);
  if (!r.ok) throw failed(r);
  return { initialized: true };
}

export async function gitStatus(root) {
  if (!(await isRepo(root))) return { repo: false, branch: null, files: [] };
  const r = await git(root, ['status', '--porcelain=v1', '-b', '-uall']);
  if (!r.ok) throw failed(r);
  const lines = r.stdout.split('\n').filter(Boolean);
  const head = lines[0]?.startsWith('## ') ? lines.shift().slice(3) : '';
  const branch = head.replace(/^No commits yet on /, '').split('...')[0] || null;
  return { repo: true, branch, files: lines.map((l) => ({ status: l.slice(0, 2), path: l.slice(3) })) };
}

export async function gitDiff(root, { file } = {}) {
  await requireRepo(root);
  const args = ['diff', '--no-color', '--no-ext-diff', '--no-textconv'];
  if (file) args.push('--', file);
  const r = await git(root, args);
  if (!r.ok) throw failed(r);
  const staged = await git(root, ['diff', '--cached', '--no-color', '--no-ext-diff', '--no-textconv', ...(file ? ['--', file] : [])]);
  return { diff: r.stdout, staged: staged.ok ? staged.stdout : '' };
}

export async function gitLog(root, { limit = 30 } = {}) {
  await requireRepo(root);
  const r = await git(root, ['log', `-n${Math.min(200, limit)}`, '--pretty=format:%H%x1f%an%x1f%at%x1f%s']);
  if (!r.ok) {
    if (/does not have any commits|bad default revision/i.test(r.stderr)) return { commits: [] };
    throw failed(r);
  }
  return {
    commits: r.stdout.split('\n').filter(Boolean).map((l) => {
      const [hash, author, at, subject] = l.split('\x1f');
      return { hash, author, date: Number(at) * 1000, subject };
    }),
  };
}

export async function gitCommit(root, { message, user }) {
  await requireRepo(root);
  if (!message?.trim()) throw new HttpError(400, tr('A commit message is required.'));
  const add = await git(root, ['add', '-A']);
  if (!add.ok) throw failed(add);
  const r = await git(root, [
    '-c', `user.name=${user.name || 'RonGPT user'}`, '-c', `user.email=${user.email || 'user@rongpt.local'}`,
    'commit', '-m', message.trim().slice(0, 5000),
  ]);
  if (!r.ok) {
    if (/nothing to commit/i.test(r.stdout + r.stderr)) throw new HttpError(400, tr('There are no changes to commit.'));
    throw failed(r);
  }
  const head = await git(root, ['rev-parse', 'HEAD']);
  return { hash: head.stdout.trim(), summary: r.stdout.trim().split('\n')[0] };
}

// ---- Tools ----
const repoTool = (ctx) => Boolean(ctx.workspace);

registerTool({
  name: 'git_status',
  label: 'Git status',
  description: 'Show the Git branch and changed files of the current code workspace.',
  input_schema: { type: 'object', properties: {} },
  permission: 'code.use',
  available: repoTool,
  handler: async (args, ctx) => {
    const s = await gitStatus(ctx.workspace.root);
    if (!s.repo) return tr('The workspace is not a Git repository.');
    return `${tr('Branch')}: ${s.branch || '?'}\n${s.files.map((f) => `${f.status} ${f.path}`).join('\n') || tr('Working tree clean.')}`;
  },
});

registerTool({
  name: 'git_diff',
  label: 'Git diff',
  description: 'Show uncommitted changes in the current code workspace, optionally for one file.',
  input_schema: { type: 'object', properties: { path: { type: 'string', description: 'Optional file path' } } },
  permission: 'code.use',
  available: repoTool,
  handler: async ({ path: file }, ctx) => {
    const d = await gitDiff(ctx.workspace.root, { file });
    return [d.staged && `# staged\n${d.staged}`, d.diff].filter(Boolean).join('\n') || tr('No changes.');
  },
});

registerTool({
  name: 'git_log',
  label: 'Git log',
  description: 'List recent commits of the current code workspace.',
  input_schema: { type: 'object', properties: { limit: { type: 'integer', description: 'Number of commits (max 200)' } } },
  permission: 'code.use',
  available: repoTool,
  handler: async ({ limit = 20 }, ctx) => {
    const { commits } = await gitLog(ctx.workspace.root, { limit });
    return commits.map((c) => `${c.hash.slice(0, 10)} ${new Date(c.date).toISOString().slice(0, 16)} ${c.author}: ${c.subject}`).join('\n') || tr('No commits yet.');
  },
});

registerTool({
  name: 'git_commit',
  label: 'Git commit',
  description: 'Stage all changes in the current code workspace and create a commit. Requires the user\'s approval.',
  input_schema: { type: 'object', properties: { message: { type: 'string', description: 'Commit message', maxLength: 5000 } }, required: ['message'] },
  permission: 'code.use',
  risk: 'approval',
  available: repoTool,
  handler: async ({ message }, ctx) => {
    const r = await gitCommit(ctx.workspace.root, { message, user: ctx.user });
    return tr('Committed {hash}: {summary}', { hash: r.hash.slice(0, 10), summary: r.summary });
  },
});
