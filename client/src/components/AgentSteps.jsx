// How the agent's tool calls look in the chat: command groups, file changes
// with a diff, and a summary of the changed files.
import { Icon } from './icons.jsx';
import { Spinner, cx } from './ui.jsx';
import { changedFiles, fileChange } from '../lib/agent.js';
import { t } from '../i18n/index.js';

const MAX_DIFF_LINES = 300;
const baseName = (p) => String(p).split('/').pop();

function DiffView({ change }) {
  const rows = [
    ...change.removed.map((text) => ({ sign: '-', text })),
    ...change.added.map((text) => ({ sign: '+', text })),
  ];
  const shown = rows.slice(0, MAX_DIFF_LINES);
  let nRem = 0;
  let nAdd = 0;
  return (
    <div className="diff" role="region" aria-label={change.path}>
      {shown.map((r, i) => {
        const n = r.sign === '-' ? ++nRem : ++nAdd;
        return (
          <div key={i} className={cx('diff-row', r.sign === '-' ? 'is-del' : 'is-add')}>
            <span className="diff-no">{n}</span>
            <span className="diff-sign">{r.sign}</span>
            <code>{r.text || ' '}</code>
          </div>
        );
      })}
      {rows.length > shown.length && <div className="diff-more">{t('… {count} more lines', { count: rows.length - shown.length })}</div>}
    </div>
  );
}

const KIND = { created: 'Created', updated: 'Updated', edited: 'Edited', writing: 'Writing' };

export function FileChangeCard({ call }) {
  const change = fileChange(call);
  const running = call.status === 'running';
  const failed = call.status === 'error' || call.status === 'denied' || call.status === 'cancelled';
  const label = { Created: t('Created'), Updated: t('Updated'), Edited: t('Edited'), Writing: t('Writing') }[KIND[change.kind]];
  return (
    <details className={cx('file-card', failed && 'is-failed')} open={running || undefined}>
      <summary>
        <Icon name="file" size={14} />
        <span className="file-card-kind">{label}</span>
        <strong title={change.path}>{baseName(change.path)}</strong>
        {running && <Spinner size={12} />}
        <span className="file-card-spacer" />
        {failed ? <span className="diff-failed">{t('Failed')}</span> : (
          <span className="file-card-stats">
            <span className="stat-add">+{change.added.length}</span>
            {change.removed.length > 0 && <span className="stat-del">−{change.removed.length}</span>}
          </span>
        )}
        <Icon name="chevronDown" size={13} />
      </summary>
      {failed && call.output && <pre className="file-card-error">{call.output}</pre>}
      {!failed && <DiffView change={change} />}
    </details>
  );
}

// Consecutive non-file calls are grouped like "Ran 3 commands".
export function CallList({ calls, renderCall }) {
  const out = [];
  let run = [];
  const flush = () => {
    if (!run.length) return;
    const group = run;
    run = [];
    const busy = group.some((c) => c.status === 'running' || c.status === 'awaiting_approval');
    out.push(
      <details key={`g${group[0].id}`} className="call-group" open={busy || undefined}>
        <summary>
          {busy ? <Spinner size={12} /> : <Icon name="check" size={13} />}
          <span>{busy ? t('Running {count} actions', { count: group.length }) : t('Ran {count} actions', { count: group.length })}</span>
          <Icon name="chevronDown" size={13} />
        </summary>
        <div className="call-group-body">{group.map(renderCall)}</div>
      </details>,
    );
  };
  for (const c of calls) {
    if (fileChange(c)) {
      flush();
      out.push(<FileChangeCard key={c.id} call={c} />);
    } else run.push(c);
  }
  flush();
  return <>{out}</>;
}

export function FilesSummary({ steps }) {
  const files = changedFiles(steps);
  if (!files.length) return null;
  const add = files.reduce((n, f) => n + f.added, 0);
  const del = files.reduce((n, f) => n + f.removed, 0);
  return (
    <div className="files-summary">
      <div className="files-summary-head">
        <strong>{files.length === 1 ? t('1 file changed') : t('{count} files changed', { count: files.length })}</strong>
        <span className="file-card-stats"><span className="stat-add">+{add}</span>{del > 0 && <span className="stat-del">−{del}</span>}</span>
      </div>
      <ul>
        {files.map((f) => (
          <li key={f.path}>
            <Icon name="file" size={13} />
            <span title={f.path}>{f.path}</span>
            <span className="file-card-stats"><span className="stat-add">+{f.added}</span>{f.removed > 0 && <span className="stat-del">−{f.removed}</span>}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
