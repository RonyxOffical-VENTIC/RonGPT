// Command execution inside a workspace. Off unless an administrator enables
// the terminal; agent calls need approval unless the exact command prefix is
// allowlisted. The working directory is the workspace and secrets are removed
// from the environment, but this is not an operating-system sandbox.
import { spawn } from 'node:child_process';
import { tr } from '../../lib/i18n.js';
import { registerTool } from './registry.js';

const SECRET_ENV = /(SECRET|TOKEN|PASSWORD|PASSWD|PASS$|_KEY$|^KEY$|API_?KEY|CREDENTIAL|PRIVATE|AUTH|COOKIE|SESSION|^RONGPT_|DATABASE_URL|^PG|^MYSQL|^AWS_|^AZURE_|^GCP_|^GOOGLE_|^OPENAI|^ANTHROPIC|^NPM_CONFIG__AUTH)/i;
const MAX_OUTPUT = 200_000;

export function safeEnv(extra = {}) {
  const env = {};
  for (const [k, val] of Object.entries(process.env)) if (!SECRET_ENV.test(k)) env[k] = val;
  return { ...env, CI: '1', FORCE_COLOR: '0', ...extra };
}

// A command is allowlisted when it equals an entry or starts with "entry "
// and contains no shell operators that could chain other commands.
export function isAllowlisted(command, allowlist = []) {
  const cmd = String(command || '').trim();
  if (!cmd || /[;&|`$<>\n\r]|\$\(/.test(cmd)) return false;
  return allowlist.some((entry) => {
    const e = String(entry || '').trim();
    return e && (cmd === e || cmd.startsWith(`${e} `));
  });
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

export function runCommand({ cwd, command, timeoutMs = 60_000, signal, onOutput }) {
  return new Promise((resolve) => {
    const started = Date.now();
    let output = '';
    let truncated = false;
    let timedOut = false;
    let cancelled = false;
    const child = spawn(command, {
      cwd, env: safeEnv(), shell: true, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'],
    });
    const onData = (stream) => (chunk) => {
      const text = chunk.toString('utf8');
      if (output.length < MAX_OUTPUT) output += text;
      else truncated = true;
      onOutput?.(stream, text);
    };
    child.stdout.on('data', onData('stdout'));
    child.stderr.on('data', onData('stderr'));
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, timeoutMs);
    const onAbort = () => {
      cancelled = true;
      killTree(child);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    const finish = (code, sig, error) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve({ code, signal: sig, timedOut, cancelled, output: output.slice(0, MAX_OUTPUT), truncated, error, ms: Date.now() - started });
    };
    child.on('error', (err) => finish(null, null, err.message));
    child.on('close', (code, sig) => finish(code, sig, null));
  });
}

export function formatRun(command, r) {
  const status = r.timedOut
    ? tr('Timed out and was stopped.')
    : r.cancelled ? tr('Cancelled.') : r.error ? tr('Failed to start: {error}', { error: r.error }) : tr('Exit code {code}.', { code: r.code });
  return `$ ${command}\n${r.output}${r.truncated ? `\n${tr('[output truncated]')}` : ''}\n${status} (${r.ms} ms)`;
}

registerTool({
  name: 'run_command',
  label: 'Run command',
  description: 'Run a shell command in the current code workspace (working directory = workspace root) and return its output. Requires the user\'s approval unless the command is allowlisted by an administrator.',
  input_schema: { type: 'object', properties: { command: { type: 'string', description: 'Command line to run', maxLength: 2000 } }, required: ['command'] },
  permission: 'agent.terminal',
  risk: 'approval',
  timeout_ms: 610_000,
  available: (ctx) => Boolean((ctx.workspace || ctx.local) && ctx.app.terminal_enabled),
  needsApproval: ({ command }, ctx) => !isAllowlisted(command, ctx.app.terminal_allowlist),
  handler: async ({ command }, ctx) => {
    const timeoutMs = Math.min(600, Math.max(5, Number(ctx.app.terminal_timeout_sec) || 60)) * 1000;
    const r = await runCommand({ cwd: ctx.workspace.root, command, timeoutMs, signal: ctx.signal });
    return formatRun(command, r);
  },
});
