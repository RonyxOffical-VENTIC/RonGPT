// Agent activity: pending approvals and the history of agent runs, as
// recorded by the server.
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api.js';
import { dateTime, duration } from '../lib/format.js';
import { Badge, EmptyState, ErrorState, IconButton, PageHeader, SkeletonList, Tabs } from '../components/ui.jsx';
import { t, tk } from '../i18n/index.js';

const STATUS = {
  running: ['accent', tk('Running')], completed: ['success', tk('Completed')], failed: ['error', tk('Failed')],
  stopped: ['neutral', tk('Stopped')], awaiting_approval: ['warn', tk('Needs approval')], continued: ['neutral', tk('Continued after approval')],
};

function runTime(r) {
  if (!r.finished_at) return '—';
  const sec = Math.round((r.finished_at - r.started_at) / 1000);
  return sec < 60 ? `${Math.max(sec, 0)} s` : duration(sec);
}

export default function Runs() {
  const [tab, setTab] = useState('runs');
  const [runs, setRuns] = useState(null);
  const [approvals, setApprovals] = useState(null);
  const [error, setError] = useState(null);
  const load = useCallback(() => {
    setError(null);
    api.get('/api/agent/runs').then(setRuns).catch(setError);
    api.get('/api/agent/approvals').then(setApprovals).catch(setError);
  }, []);
  useEffect(() => { load(); }, [load]);

  return (
    <div className="page"><div className="page-inner">
      <PageHeader title={t('Agent runs')} description={t('Every reply in which RonGPT could use tools is recorded here.')}
        actions={<IconButton icon="refresh" label={t('Refresh')} onClick={load} />} />
      <Tabs value={tab} onChange={setTab} tabs={[
        { value: 'runs', label: t('History') },
        { value: 'approvals', label: approvals?.length ? t('Pending approvals ({count})', { count: approvals.length }) : t('Pending approvals') },
      ]} />
      {error && <ErrorState error={error} onRetry={load} />}
      {tab === 'runs' && !runs && !error && <SkeletonList />}
      {tab === 'runs' && runs?.length === 0 && (
        <EmptyState icon="activity" title={t('No agent runs yet')}>{t('Runs appear when you chat with a model that has the "Tool calling" capability.')}</EmptyState>
      )}
      {tab === 'runs' && runs?.length > 0 && (
        <div className="file-table-wrap">
          <table className="file-table">
            <thead><tr><th>{t('Started')}</th><th>{t('Status')}</th><th>{t('Chat')}</th><th className="hide-sm">{t('Steps')}</th><th className="hide-sm">{t('Tools')}</th><th className="hide-md">{t('Duration')}</th></tr></thead>
            <tbody>
              {runs.map((r) => {
                const [tone, label] = STATUS[r.status] || ['neutral', r.status];
                return (
                  <tr key={r.id}>
                    <td className="nowrap muted">{dateTime(r.started_at)}</td>
                    <td><Badge tone={tone}>{t(label)}</Badge>{r.error && <div className="muted small break">{r.error}</div>}</td>
                    <td>{r.conversation_id ? <Link to={`/chat/${r.conversation_id}`}>{r.conversation_title || t('Chat')}</Link> : '—'}
                      {r.workspace_name && <div className="muted small">{t('Workspace')}: {r.workspace_name}</div>}</td>
                    <td className="hide-sm">{r.steps}</td>
                    <td className="hide-sm">{r.tool_calls}{r.tools_used.length > 0 && <div className="muted small">{r.tools_used.join(', ')}</div>}</td>
                    <td className="hide-md muted">{runTime(r)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {tab === 'approvals' && approvals?.length === 0 && <EmptyState icon="shield" title={t('Nothing waiting for approval')} />}
      {tab === 'approvals' && approvals?.length > 0 && (
        <ul className="simple-list">
          {approvals.map((a) => (
            <li key={a.id}>
              <Badge tone="warn">{t(a.label)}</Badge>
              <Link className="link-btn" to={`/chat/${a.conversation_id}`}>{a.conversation_title}</Link>
              <code className="muted small">{String(a.args.command || a.args.path || a.args.message || '').slice(0, 60)}</code>
              <span className="muted small">{dateTime(a.created_at)}</span>
            </li>
          ))}
        </ul>
      )}
    </div></div>
  );
}
