// Human-readable descriptions of agent tool calls, shared by the live status
// line and the tool list in the chat.
import { t } from '../i18n/index.js';

const clip = (s, n = 60) => {
  const x = String(s ?? '').split('\n')[0];
  return x.length > n ? `${x.slice(0, n - 1)}…` : x;
};

// What the agent is doing right now, as a short sentence.
export function describeCall(call) {
  const a = call?.args || {};
  switch (call?.name) {
    case 'list_files': return t('Looking through the files');
    case 'read_file': return t('Reading {path}', { path: clip(a.path) });
    case 'write_file': return t('Writing {path}', { path: clip(a.path) });
    case 'edit_file': return t('Editing {path}', { path: clip(a.path) });
    case 'delete_file': return t('Deleting {path}', { path: clip(a.path) });
    case 'search_files': return t('Searching the files for "{query}"', { query: clip(a.query, 40) });
    case 'run_command': return t('Running {command}', { command: clip(a.command, 50) });
    case 'git_status': return t('Checking the Git status');
    case 'git_diff': return t('Comparing Git changes');
    case 'git_log': return t('Reading the Git history');
    case 'git_commit': return t('Committing changes');
    case 'web_fetch': return t('Opening {url}', { url: clip(a.url, 60) });
    case 'remember': return t('Saving to memory');
    case 'search_memory': return t('Searching memory');
    case 'list_tables': return t('Looking through your tables');
    case 'create_table': return t('Creating table "{name}"', { name: clip(a.name, 40) });
    case 'read_table': return t('Reading a table');
    case 'add_table_rows': return t('Adding table rows');
    case 'update_table_cells': return t('Updating table cells');
    case 'edit_table_structure': return t('Changing the table structure');
    case 'delete_table_rows': return t('Deleting table rows');
    case 'list_documents': return t('Looking through your documents');
    case 'create_document': return t('Writing document "{title}"', { title: clip(a.title, 40) });
    case 'read_document': return t('Reading a document');
    case 'update_document': return t('Updating a document');
    case 'list_artifacts': return t('Looking through your artifacts');
    case 'create_artifact': return t('Building "{title}"', { title: clip(a.title, 40) });
    case 'read_artifact': return t('Reading an artifact');
    case 'update_artifact': return t('Updating an artifact');
    case 'update_plan': return t('Updating the plan');
    default: return t(call?.label || call?.name || 'Working');
  }
}

export function toolIcon(name = '') {
  if (name === 'run_command') return 'terminal';
  if (name === 'web_fetch') return 'link';
  if (name.startsWith('git_')) return 'git';
  if (name.includes('table')) return 'table';
  if (name.includes('document')) return 'doc';
  if (name.includes('artifact')) return 'sparkle';
  if (['read_file', 'write_file', 'edit_file', 'delete_file', 'list_files', 'search_files'].includes(name)) return 'file';
  return 'tool';
}

// Link to something a tool created or changed ("Open: /tables/<id>").
export function resultLink(call) {
  const m = String(call?.output || '').match(/^Open: (\/(?:tables|documents|artifacts)\/[\w-]+)$/m);
  return m ? m[1] : null;
}

// The newest plan the agent published in this message.
export function latestPlan(steps) {
  let plan = null;
  for (const s of steps || []) {
    for (const c of s.calls || []) {
      if (c.name === 'update_plan' && Array.isArray(c.args?.steps)) plan = c.args.steps;
    }
  }
  return plan && plan.map((p) => ({ title: String(p?.title ?? p ?? '').slice(0, 120), status: ['done', 'in_progress'].includes(p?.status) ? p.status : 'pending' }));
}


export function fmtTokens(n) {
  const x = Math.max(0, Math.round(Number(n) || 0));
  return x < 1000 ? String(x) : `${(x / 1000).toFixed(x < 10_000 ? 1 : 0)}k`;
}

// Input and output tokens from a provider usage object (OpenAI or Anthropic shape).
export function usageTokens(u) {
  if (!u) return null;
  const input = u.prompt_tokens ?? u.input_tokens ?? 0;
  const output = u.completion_tokens ?? u.output_tokens ?? 0;
  return input || output ? { input, output } : null;
}

const countLines = (s) => {
  const lines = String(s ?? '').split('\n');
  if (lines.length > 1 && lines.at(-1) === '') lines.pop();
  return lines;
};

// What a write_file / edit_file call changes, derived from its arguments.
export function fileChange(call) {
  const a = call?.args || {};
  if (!['write_file', 'edit_file'].includes(call?.name) || typeof a.path !== 'string') return null;
  if (call.name === 'write_file') {
    const added = countLines(a.content);
    const kind = call.output == null ? 'writing' : /^(Created|Erstellt)/.test(call.output) ? 'created' : 'updated';
    return { path: a.path, kind, added, removed: [] };
  }
  return { path: a.path, kind: 'edited', added: countLines(a.replace), removed: countLines(a.search) };
}

// Files changed in a message (successful calls only), totals per path.
export function changedFiles(steps) {
  const map = new Map();
  for (const s of steps || []) {
    for (const c of s.calls || []) {
      const f = c.status === 'done' ? fileChange(c) : null;
      if (!f) continue;
      const cur = map.get(f.path) || { path: f.path, added: 0, removed: 0 };
      cur.added += f.added.length;
      cur.removed += f.removed.length;
      map.set(f.path, cur);
    }
  }
  return [...map.values()];
}
