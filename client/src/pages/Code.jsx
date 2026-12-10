// Code workspaces: file tree, editor, terminal, Git and an agent chat bound
// to the workspace. Everything here reads and writes the real workspace on
// the server; nothing is simulated.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, streamNdjson } from '../lib/api.js';
import { useApp } from '../lib/store.jsx';
import { formatBytes, relativeTime } from '../lib/format.js';
import { Icon } from '../components/icons.jsx';
import {
  Alert, Badge, Button, EmptyState, ErrorState, IconButton, PageHeader, SkeletonList, Spinner, Tabs, Textarea, cx, useDialog, useToast,
} from '../components/ui.jsx';
import { Conversation, AiNotice } from './Chat.jsx';
import { FolderFormModal, categoryLabel, groupFolders } from '../components/AgentLive.jsx';
import { t } from '../i18n/index.js';

function WorkspaceList() {
  const [list, setList] = useState(null);
  const [error, setError] = useState(null);
  const [form, setForm] = useState(null);
  const [filter, setFilter] = useState('');
  const navigate = useNavigate();
  const dialog = useDialog();
  const toast = useToast();
  const load = useCallback(() => api.get('/api/workspaces').then(setList).catch(setError), []);
  useEffect(() => { load(); }, [load]);
  const remove = async (w) => {
    if (!await dialog.confirm({
      title: t('Delete workspace?'), message: t('"{name}" and all of its files will be permanently deleted.', { name: w.name }), confirmLabel: t('Delete'), danger: true,
    })) return;
    try {
      await api.del(`/api/workspaces/${w.id}`);
      load();
    } catch (e) {
      toast.error(e);
    }
  };
  const categories = (list || []).map((w) => w.category).filter(Boolean);
  const shown = (list || []).filter((w) => !filter || w.category === (filter === '__none' ? '' : filter));
  return (
    <div className="page"><div className="page-inner">
      <PageHeader title={t('Code')} description={t('Workspaces with files, Git, a terminal and an agent that can work on the code.')}
        actions={<Button variant="primary" icon="plus" onClick={() => setForm({})}>{t('New workspace')}</Button>} />
      {error && <ErrorState error={error} onRetry={load} />}
      {!list && !error && <SkeletonList />}
      {list?.length === 0 && (
        <EmptyState icon="code" title={t('No workspaces yet')} action={<Button variant="primary" icon="plus" onClick={() => setForm({})}>{t('New workspace')}</Button>}>
          {t('A workspace is a folder on the server that you and the agent can edit.')}
        </EmptyState>
      )}
      {list?.length > 0 && (
        <>
          {new Set(categories).size > 0 && (
            <div className="category-filter" role="group" aria-label={t('Category')}>
              <button type="button" className={cx('chip-btn', !filter && 'is-active')} onClick={() => setFilter('')}>{t('All')}</button>
              {[...new Set(categories)].sort().map((c) => (
                <button key={c} type="button" className={cx('chip-btn', filter === c && 'is-active')} onClick={() => setFilter(c)}>{c}</button>
              ))}
              {list.some((w) => !w.category) && <button type="button" className={cx('chip-btn', filter === '__none' && 'is-active')} onClick={() => setFilter('__none')}>{categoryLabel('')}</button>}
            </div>
          )}
          {groupFolders(shown).map(([cat, items]) => (
            <section key={cat || '__none'} className="folder-group">
              {(new Set(categories).size > 0 || cat) && <h2 className="folder-group-title"><Icon name="folder" size={14} />{categoryLabel(cat)}<span className="muted small">{items.length}</span></h2>}
              <ul className="simple-list">
                {items.map((w) => (
                  <li key={w.id}>
                    <Icon name="code" size={15} />
                    <Link className="link-btn" to={`/code/${w.id}`}>{w.name}</Link>
                    {w.category && <Badge>{w.category}</Badge>}
                    <span className="muted small">{relativeTime(w.updated_at)}</span>
                    <IconButton icon="edit" label={t('Edit folder')} onClick={() => setForm(w)} />
                    <IconButton icon="trash" label={t('Delete')} onClick={() => remove(w)} />
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </>
      )}
      <FolderFormModal open={Boolean(form)} onClose={() => setForm(null)} folder={form?.id ? form : null} categories={categories}
        onSaved={(w) => { if (form?.id) load(); else navigate(`/code/${w.id}`); }} />
    </div></div>
  );
}

function FileTree({ entries, current, onOpen, onDelete }) {
  const [collapsed, setCollapsed] = useState(() => new Set(['node_modules', '.git']));
  const visible = entries.filter((e) => {
    const parts = e.path.split('/');
    for (let i = 1; i < parts.length; i++) if (collapsed.has(parts.slice(0, i).join('/'))) return false;
    return true;
  });
  const toggle = (p) => setCollapsed((s) => {
    const n = new Set(s);
    if (n.has(p)) n.delete(p);
    else n.add(p);
    return n;
  });
  if (!entries.length) return <p className="muted small tree-empty">{t('The workspace is empty. Create a file or ask the agent.')}</p>;
  return (
    <ul className="file-tree">
      {visible.map((e) => {
        const depth = e.path.split('/').length - 1;
        const name = e.path.split('/').pop();
        return (
          <li key={e.path} className={cx(current === e.path && 'is-active')} style={{ paddingLeft: 8 + depth * 14 }}>
            <button type="button" className="tree-item" title={e.path} onClick={() => (e.type === 'dir' ? toggle(e.path) : onOpen(e.path))}>
              <Icon name={e.type === 'dir' ? (collapsed.has(e.path) ? 'chevronRight' : 'chevronDown') : 'file'} size={13} />
              <span>{name}</span>
            </button>
            <button type="button" className="icon-btn sm tree-del" aria-label={t('Delete {name}', { name })} onClick={() => onDelete(e)}><Icon name="trash" size={13} /></button>
          </li>
        );
      })}
    </ul>
  );
}

function Terminal({ workspaceId, info, onDone }) {
  const [command, setCommand] = useState('');
  const [log, setLog] = useState('');
  const [running, setRunning] = useState(false);
  const ctrl = useRef(null);
  const outRef = useRef(null);
  const toast = useToast();
  useEffect(() => {
    if (outRef.current) outRef.current.scrollTop = outRef.current.scrollHeight;
  }, [log]);
  if (!info.enabled) return <Alert tone="info" title={t('Terminal disabled')}>{t('An administrator can enable command execution under Admin → Agent & tools.')}</Alert>;
  if (!info.permitted) return <Alert tone="info" title={t('Terminal not permitted')}>{t('Your role is not allowed to run commands.')}</Alert>;
  const run = async (e) => {
    e?.preventDefault();
    if (!command.trim() || running) return;
    const c = new AbortController();
    ctrl.current = c;
    setRunning(true);
    setLog((l) => `${l}${l ? '\n' : ''}$ ${command}\n`);
    try {
      for await (const evt of streamNdjson(`/api/workspaces/${workspaceId}/run`, { command }, { signal: c.signal })) {
        if (evt.type === 'output') setLog((l) => l + evt.text);
        else if (evt.type === 'exit') {
          const status = evt.timed_out ? t('Timed out and was stopped.') : evt.error ? evt.error : t('Exit code {code}', { code: evt.code });
          setLog((l) => `${l}\n[${status} · ${evt.ms} ms]\n`);
        }
      }
      setCommand('');
    } catch (err) {
      if (err.name !== 'AbortError') toast.error(err);
      else setLog((l) => `${l}\n[${t('Cancelled.')}]\n`);
    } finally {
      setRunning(false);
      ctrl.current = null;
      onDone?.();
    }
  };
  return (
    <div className="terminal">
      <pre ref={outRef} className="terminal-out" aria-live="polite">{log || t('Commands run in the workspace folder with a {seconds} s time limit. Secrets are removed from the environment.', { seconds: info.timeout_sec })}</pre>
      <form className="terminal-in" onSubmit={run}>
        <span className="terminal-prompt">$</span>
        <input value={command} onChange={(e) => setCommand(e.target.value)} placeholder={t('Command, e.g. npm test')} aria-label={t('Command')} disabled={running} />
        {running ? <Button size="sm" icon="stop" onClick={() => ctrl.current?.abort()}>{t('Stop')}</Button> : <Button size="sm" type="submit" icon="play">{t('Run')}</Button>}
        <IconButton icon="trash" label={t('Clear output')} onClick={() => setLog('')} />
      </form>
    </div>
  );
}

function GitPanel({ workspaceId, git, refreshKey }) {
  const [status, setStatus] = useState(null);
  const [logList, setLogList] = useState([]);
  const [diff, setDiff] = useState(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const load = useCallback(async () => {
    try {
      const s = await api.get(`/api/workspaces/${workspaceId}/git/status`);
      setStatus(s);
      if (s.repo) setLogList((await api.get(`/api/workspaces/${workspaceId}/git/log`)).commits);
    } catch (e) {
      toast.error(e);
    }
  }, [workspaceId, toast]);
  useEffect(() => { load(); }, [load, refreshKey]);
  if (!git.available) return <Alert tone="warn" title={t('Git is not available')}>{t('Install Git on the server to use version control in workspaces.')}</Alert>;
  if (!status) return <Spinner />;
  if (!status.repo) {
    return (
      <EmptyState icon="git" title={t('Not a Git repository')} action={<Button onClick={async () => {
        try {
          await api.post(`/api/workspaces/${workspaceId}/git/init`);
          load();
        } catch (e) {
          toast.error(e);
        }
      }}>{t('Initialize Git')}</Button>}>{t('Initialize a repository to track changes and commit.')}</EmptyState>
    );
  }
  const commit = async () => {
    setBusy(true);
    try {
      const r = await api.post(`/api/workspaces/${workspaceId}/git/commit`, { message });
      toast.success(t('Committed {hash}.', { hash: r.hash.slice(0, 10) }));
      setMessage('');
      setDiff(null);
      load();
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="git-panel">
      <div className="row-gap"><Icon name="git" size={14} /><strong>{status.branch || '—'}</strong><IconButton icon="refresh" label={t('Refresh')} onClick={load} /></div>
      {status.files.length === 0 ? <p className="muted small">{t('Working tree clean.')}</p> : (
        <ul className="git-files">
          {status.files.map((f) => <li key={f.path}><code>{f.status}</code> {f.path}</li>)}
        </ul>
      )}
      {status.files.length > 0 && (
        <>
          <Button size="sm" variant="ghost" onClick={async () => setDiff(await api.get(`/api/workspaces/${workspaceId}/git/diff`).catch((e) => ({ diff: e.message })))}>{t('Show diff')}</Button>
          {diff && <pre className="git-diff">{[diff.staged, diff.diff].filter(Boolean).join('\n') || t('No changes in tracked files (new files appear after the first commit).')}</pre>}
          <Textarea rows={2} value={message} onChange={(e) => setMessage(e.target.value)} placeholder={t('Commit message')} aria-label={t('Commit message')} />
          <Button size="sm" variant="primary" disabled={!message.trim()} loading={busy} onClick={commit}>{t('Commit all changes')}</Button>
        </>
      )}
      <h4 className="history-label">{t('History')}</h4>
      {logList.length === 0 ? <p className="muted small">{t('No commits yet.')}</p> : (
        <ul className="git-log">
          {logList.map((c) => <li key={c.hash}><code>{c.hash.slice(0, 7)}</code> <span>{c.subject}</span> <span className="muted small">{c.author} · {relativeTime(c.date)}</span></li>)}
        </ul>
      )}
    </div>
  );
}

function AgentPanel({ ws, onTurnEnd }) {
  const { aiConfigured } = useApp();
  const [convId, setConvId] = useState(ws.conversation_id);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  if (!aiConfigured) return <AiNotice compact />;
  if (!convId) {
    return (
      <EmptyState icon="sparkle" title={t('Agent')} action={<Button variant="primary" loading={busy} onClick={async () => {
        setBusy(true);
        try {
          setConvId((await api.post('/api/conversations', { workspace_id: ws.id, title: t('Code: {name}', { name: ws.name }) })).id);
        } catch (e) {
          toast.error(e);
        } finally {
          setBusy(false);
        }
      }}>{t('Start agent chat')}</Button>}>
        {t('The agent can read, write and search files here, use Git and — if enabled — run commands. Deleting, committing and commands need your approval. Tools are only offered to models marked with "Tool calling".')}
      </EmptyState>
    );
  }
  return <Conversation key={convId} id={convId} embedded onTurnEnd={onTurnEnd} />;
}

function WorkspaceView({ id }) {
  const [ws, setWs] = useState(null);
  const [error, setError] = useState(null);
  const [tree, setTree] = useState(null);
  const [file, setFile] = useState(null);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [side, setSide] = useState('agent');
  const [refreshKey, setRefreshKey] = useState(0);
  const toast = useToast();
  const dialog = useDialog();
  const dirty = file && !file.binary && !file.tooLarge && draft !== file.content;

  const loadTree = useCallback(() => api.get(`/api/workspaces/${id}/tree`).then(setTree).catch((e) => toast.error(e)), [id, toast]);
  useEffect(() => {
    api.get(`/api/workspaces/${id}`).then(setWs).catch(setError);
    loadTree();
  }, [id, loadTree]);

  const open = async (p) => {
    if (dirty && !await dialog.confirm({ title: t('Discard changes?'), message: t('Unsaved changes in {path} will be lost.', { path: file.path }), confirmLabel: t('Discard'), danger: true })) return;
    try {
      const f = await api.get(`/api/workspaces/${id}/file?path=${encodeURIComponent(p)}`);
      setFile(f);
      setDraft(f.content);
    } catch (e) {
      toast.error(e);
    }
  };
  const save = async () => {
    if (!file) return;
    setSaving(true);
    try {
      await api.put(`/api/workspaces/${id}/file`, { path: file.path, content: draft });
      setFile({ ...file, content: draft });
      loadTree();
      setRefreshKey((k) => k + 1);
    } catch (e) {
      toast.error(e);
    } finally {
      setSaving(false);
    }
  };
  const newFile = async () => {
    const p = await dialog.prompt({ title: t('New file'), label: t('Path, e.g. src/index.js'), defaultValue: '' });
    if (!p?.trim()) return;
    try {
      await api.put(`/api/workspaces/${id}/file`, { path: p.trim(), content: '' });
      await loadTree();
      open(p.trim());
    } catch (e) {
      toast.error(e);
    }
  };
  const remove = async (e) => {
    if (!await dialog.confirm({ title: t('Delete {name}?', { name: e.path }), message: t('This cannot be undone.'), confirmLabel: t('Delete'), danger: true })) return;
    try {
      await api.del(`/api/workspaces/${id}/file?path=${encodeURIComponent(e.path)}`);
      if (file && (file.path === e.path || file.path.startsWith(`${e.path}/`))) setFile(null);
      loadTree();
      setRefreshKey((k) => k + 1);
    } catch (err) {
      toast.error(err);
    }
  };
  const afterAgent = useCallback(() => {
    loadTree();
    setRefreshKey((k) => k + 1);
    // Reload the open file if the agent may have changed it and there are no local edits.
    setFile((f) => {
      if (f) {
        api.get(`/api/workspaces/${id}/file?path=${encodeURIComponent(f.path)}`).then((nf) => {
          setDraft((d) => (d === f.content ? nf.content : d));
          setFile(nf);
        }).catch(() => setFile(null));
      }
      return f;
    });
  }, [id, loadTree]);

  const lineCount = useMemo(() => draft.split('\n').length, [draft]);
  if (error) return <div className="page"><ErrorState error={error} /></div>;
  if (!ws) return <div className="page-loading"><Spinner /></div>;

  return (
    <div className="code-page">
      <header className="code-head">
        <Link to="/code" className="crumb"><Icon name="code" size={13} />{t('Code')}</Link>
        <span className="crumb-sep">/</span>
        <strong>{ws.name}</strong>
        {ws.category && <Badge>{ws.category}</Badge>}
        {ws.git.available ? <Badge>{ws.git.version}</Badge> : <Badge tone="warn">{t('Git not installed')}</Badge>}
      </header>
      <div className="code-grid">
        <aside className="code-tree">
          <div className="code-pane-head">
            <span>{t('Files')}</span>
            <div className="row-gap">
              <IconButton icon="plus" label={t('New file')} onClick={newFile} />
              <IconButton icon="refresh" label={t('Refresh')} onClick={loadTree} />
            </div>
          </div>
          {!tree ? <SkeletonList rows={6} /> : <FileTree entries={tree.entries} current={file?.path} onOpen={open} onDelete={remove} />}
          {tree?.truncated && <p className="muted small">{t('Only the first entries are shown.')}</p>}
        </aside>
        <section className="code-main">
          <div className="code-pane-head">
            <span className="code-file-name">{file ? file.path : t('No file open')}{dirty && ' •'}</span>
            {file && <span className="muted small">{formatBytes(file.size)}</span>}
            {file && !file.binary && !file.tooLarge && <Button size="sm" variant={dirty ? 'primary' : 'secondary'} disabled={!dirty} loading={saving} onClick={save}>{t('Save')}</Button>}
          </div>
          <div className="code-editor">
            {!file && <EmptyState icon="file" title={t('Select a file')}>{t('Open a file from the tree, create one, or ask the agent.')}</EmptyState>}
            {file?.binary && <Alert tone="info">{t('Binary file — it cannot be edited here.')}</Alert>}
            {file?.tooLarge && <Alert tone="info">{t('This file is larger than 2 MB and cannot be edited here.')}</Alert>}
            {file && !file.binary && !file.tooLarge && (
              <div className="editor-wrap">
                <pre className="editor-gutter" aria-hidden="true">{Array.from({ length: lineCount }, (_, i) => i + 1).join('\n')}</pre>
                <textarea className="editor-text" value={draft} spellCheck={false} aria-label={t('File content')}
                  onChange={(e) => setDraft(e.target.value)}
                  onScroll={(e) => { e.currentTarget.previousSibling.scrollTop = e.currentTarget.scrollTop; }}
                  onKeyDown={(e) => {
                    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
                      e.preventDefault();
                      if (dirty) save();
                    } else if (e.key === 'Tab') {
                      e.preventDefault();
                      const el = e.currentTarget;
                      const { selectionStart: a, selectionEnd: b } = el;
                      const next = `${draft.slice(0, a)}  ${draft.slice(b)}`;
                      setDraft(next);
                      requestAnimationFrame(() => { el.selectionStart = el.selectionEnd = a + 2; });
                    }
                  }} />
              </div>
            )}
          </div>
          <div className="code-terminal">
            <div className="code-pane-head"><span><Icon name="terminal" size={13} /> {t('Terminal')}</span></div>
            <Terminal workspaceId={id} info={ws.terminal} onDone={() => { loadTree(); setRefreshKey((k) => k + 1); }} />
          </div>
        </section>
        <aside className="code-side">
          <Tabs value={side} onChange={setSide} tabs={[{ value: 'agent', label: t('Agent') }, { value: 'git', label: t('Git') }]} />
          <div className="code-side-body">
            {side === 'agent' ? <AgentPanel ws={ws} onTurnEnd={afterAgent} /> : <GitPanel workspaceId={id} git={ws.git} refreshKey={refreshKey} />}
          </div>
        </aside>
      </div>
    </div>
  );
}

export default function Code() {
  const { id } = useParams();
  return id ? <WorkspaceView key={id} id={id} /> : <WorkspaceList />;
}

