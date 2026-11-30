// Admin dashboard. Every number shown here is read from the database,
// filesystem or process at request time.
import { useCallback, useEffect, useState } from 'react';
import { NavLink, useParams } from 'react-router-dom';
import { api } from '../lib/api.js';
import { useApp } from '../lib/store.jsx';
import { dateTime, duration, formatBytes, relativeTime } from '../lib/format.js';
import { Icon } from '../components/icons.jsx';
import {
  Alert, Badge, Button, Checkbox, CopyButton, ErrorState, IconButton, Input, Menu, Modal, SearchInput, Select, SkeletonList, Spinner, StatusDot,
  Switch, cx, useDialog, useToast,
} from '../components/ui.jsx';
import AiManagement from '../components/AiManagement.jsx';

const SECTIONS = [
  ['overview', 'Overview', 'activity', 'admin.access'], ['users', 'Users', 'users', 'admin.users'], ['roles', 'Roles', 'key', 'admin.access'],
  ['ai', 'AI providers', 'cpu', 'admin.providers'], ['settings', 'Configuration', 'settings', 'admin.settings'],
  ['security', 'Security', 'lock', 'admin.settings'], ['logs', 'Logs', 'history', 'admin.logs'],
];

function Stat({ label, value, sub }) {
  return <div className="stat"><span className="stat-label">{label}</span><strong className="stat-value">{value}</strong>{sub && <span className="stat-sub">{sub}</span>}</div>;
}

function Overview() {
  const [d, setD] = useState(null);
  const [error, setError] = useState(null);
  const load = useCallback(() => api.get('/api/admin/overview').then(setD).catch(setError), []);
  useEffect(() => { load(); }, [load]);
  if (error) return <ErrorState error={error} onRetry={load} />;
  if (!d) return <SkeletonList rows={6} />;
  const c = d.counts;
  return (
    <div className="admin-overview">
      {c.models_available === 0 && <Alert tone="warn" title="AI is not configured">Chat and AI actions are unavailable until a provider with at least one available model is added. <NavLink to="/admin/ai">Configure AI</NavLink></Alert>}
      <div className="stat-grid">
        <Stat label="Users" value={c.users} sub={`${c.active_users} active · ${c.active_sessions} sessions`} />
        <Stat label="Conversations" value={c.conversations.toLocaleString()} sub={`${c.messages.toLocaleString()} messages · ${c.messages_24h} in 24 h`} />
        <Stat label="Workspace" value={(c.documents + c.tables + c.artifacts).toLocaleString()} sub={`${c.documents} docs · ${c.tables} tables · ${c.artifacts} artifacts`} />
        <Stat label="Projects" value={c.projects} />
        <Stat label="Files" value={c.files} sub={formatBytes(d.storage.fileBytes)} />
        <Stat label="AI" value={`${c.models_available} model${c.models_available === 1 ? '' : 's'}`} sub={`${c.providers_enabled} of ${c.providers} providers enabled`} />
      </div>
      <div className="admin-cards">
        <section className="card">
          <div className="card-head"><h3><StatusDot status={d.database.ok ? 'ok' : 'error'} /> Database</h3><IconButton icon="refresh" label="Refresh" onClick={load} /></div>
          {d.database.ok ? (
            <dl className="kv">
              <dt>Engine</dt><dd>{d.database.version}</dd>
              <dt>Latency</dt><dd>{d.database.latencyMs} ms</dd>
              {d.database.info?.file && <><dt>File</dt><dd className="break">{d.database.info.file}</dd></>}
              {d.database.info?.host && <><dt>Host</dt><dd>{d.database.info.host}:{d.database.info.port} / {d.database.info.database}</dd></>}
              {d.database.sizeBytes != null && <><dt>Size</dt><dd>{formatBytes(d.database.sizeBytes)}</dd></>}
              <dt>Migrations</dt><dd>{d.database.migrations.applied} of {d.database.migrations.total} applied{d.database.migrations.pending.length ? ` · pending: ${d.database.migrations.pending.join(', ')}` : ''}</dd>
            </dl>
          ) : <Alert tone="error">{d.database.error}</Alert>}
        </section>
        <section className="card">
          <h3>Storage</h3>
          <dl className="kv">
            <dt>Location</dt><dd className="break">{d.storage.path}</dd>
            <dt>Uploaded files</dt><dd>{formatBytes(d.storage.fileBytes)} in database records</dd>
            <dt>On disk</dt><dd>{formatBytes(d.storage.onDisk.bytes)} · {d.storage.onDisk.files} files</dd>
            {d.storage.disk && <><dt>Volume free</dt><dd>{formatBytes(d.storage.disk.free)} of {formatBytes(d.storage.disk.total)}</dd></>}
          </dl>
          {d.storage.disk && <div className="progress"><span style={{ width: `${100 - (d.storage.disk.free / d.storage.disk.total) * 100}%` }} /></div>}
        </section>
        <section className="card">
          <h3>System</h3>
          <dl className="kv">
            <dt>Version</dt><dd>RonGPT {d.product.version}</dd>
            <dt>Runtime</dt><dd>Node.js {d.system.node} · {d.system.env}</dd>
            <dt>Platform</dt><dd>{d.system.platform} ({d.system.arch}) · {d.system.cpus} CPUs</dd>
            <dt>Host</dt><dd>{d.system.hostname} · PID {d.system.pid}</dd>
            <dt>Uptime</dt><dd>{duration(d.system.uptimeSec)}</dd>
            <dt>Process memory</dt><dd>{formatBytes(d.system.memory.rss)} RSS · {formatBytes(d.system.memory.heapUsed)} heap</dd>
            <dt>System memory</dt><dd>{formatBytes(d.system.systemMemory.free)} free of {formatBytes(d.system.systemMemory.total)}</dd>
          </dl>
        </section>
        <section className="card">
          <h3>Installation</h3>
          <dl className="kv">
            <dt>Status</dt><dd>{d.installation.locked ? <Badge tone="success">Installed · installer locked</Badge> : <Badge tone="warn">Lock file missing</Badge>}</dd>
            <dt>Installed</dt><dd>{d.installation.installedAt ? dateTime(Date.parse(d.installation.installedAt)) : '—'}</dd>
            <dt>Installed by</dt><dd>{d.installation.installedBy || '—'}</dd>
            <dt>Environment</dt><dd>{d.installation.environment || '—'}</dd>
            <dt>Data directory</dt><dd className="break">{d.installation.dataDir}</dd>
          </dl>
          <p className="muted small">To rerun the installer, stop the server and run <code>npm run installer:reset</code> on the host.</p>
        </section>
      </div>
      <div className="admin-credit">RonGPT · Developed by Ronyx · Powered by Magic Services</div>
    </div>
  );
}

function UserDialog({ open, onClose, roles, onSaved }) {
  const [form, setForm] = useState({ name: '', email: '', password: '', role_id: 'member' });
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => { if (open) { setForm({ name: '', email: '', password: '', role_id: 'member' }); setError(''); } }, [open]);
  return (
    <Modal open={open} onClose={onClose} title="Add user" size="sm"
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={saving} onClick={async () => {
        setSaving(true);
        setError('');
        try {
          await api.post('/api/admin/users', form);
          onSaved();
        } catch (e) {
          setError(e.message);
        } finally {
          setSaving(false);
        }
      }}>Create user</Button></>}>
      <div className="stack">
        <Input label="Name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        <Input label="Email" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
        <Input label="Initial password" type="password" autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })}
          hint="Share it securely; the user can change it in Settings → Security." />
        <Select label="Role" value={form.role_id} onChange={(e) => setForm({ ...form, role_id: e.target.value })} options={roles.map((r) => ({ value: r.id, label: r.name }))} />
        {error && <Alert tone="error">{error}</Alert>}
      </div>
    </Modal>
  );
}

function Users() {
  const [users, setUsers] = useState(null);
  const [roles, setRoles] = useState([]);
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState(false);
  const [resetLink, setResetLink] = useState(null);
  const { user: me } = useApp();
  const toast = useToast();
  const dialog = useDialog();
  const load = useCallback(() => {
    api.get('/api/admin/users').then(setUsers).catch((e) => toast.error(e));
    api.get('/api/admin/roles').then((r) => setRoles(r.roles)).catch(() => {});
  }, [toast]);
  useEffect(() => { load(); }, [load]);
  const update = async (u, patch, msg) => {
    try {
      await api.patch(`/api/admin/users/${u.id}`, patch);
      if (msg) toast.success(msg);
      load();
    } catch (e) {
      toast.error(e);
    }
  };
  if (!users) return <SkeletonList />;
  const filtered = users.filter((u) => !q || `${u.name} ${u.email}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <>
      <div className="list-toolbar">
        <SearchInput value={q} onChange={setQ} placeholder="Search users" />
        <div className="grow" />
        <Button variant="primary" icon="plus" onClick={() => setAdding(true)}>Add user</Button>
      </div>
      <div className="file-table-wrap">
        <table className="file-table">
          <thead><tr><th>User</th><th>Role</th><th className="hide-sm">Status</th><th className="hide-md">Chats</th><th className="hide-md">Storage</th><th className="hide-sm">Last sign-in</th><th aria-label="Actions" /></tr></thead>
          <tbody>
            {filtered.map((u) => (
              <tr key={u.id}>
                <td><div className="user-cell"><span className="avatar sm">{u.name.slice(0, 1).toUpperCase()}</span><div><div>{u.name}{u.id === me.id && <span className="muted"> (you)</span>}</div><div className="muted small">{u.email}</div></div></div></td>
                <td>
                  <select className="input select compact" value={u.role_id} aria-label={`Role for ${u.name}`} onChange={(e) => update(u, { role_id: e.target.value }, 'Role updated.')}>
                    {roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                  </select>
                </td>
                <td className="hide-sm"><Badge tone={u.status === 'active' ? 'success' : 'neutral'}>{u.status === 'active' ? 'Active' : 'Disabled'}</Badge></td>
                <td className="hide-md muted">{u.conversation_count}</td>
                <td className="hide-md muted">{formatBytes(u.storage_bytes)}</td>
                <td className="hide-sm muted">{u.last_login_at ? relativeTime(u.last_login_at) : 'Never'}</td>
                <td className="actions-cell">
                  <Menu align="end" trigger={<IconButton icon="dots" label={`Options for ${u.name}`} />} items={[
                    {
                      label: 'Edit name / email', icon: 'edit', onClick: async () => {
                        const name = await dialog.prompt({ title: 'Edit name', label: 'Name', defaultValue: u.name });
                        if (name == null) return;
                        const email = await dialog.prompt({ title: 'Edit email', label: 'Email', defaultValue: u.email });
                        if (email == null) return;
                        update(u, { name, email }, 'User updated.');
                      },
                    },
                    {
                      label: 'Create password reset link', icon: 'link', onClick: async () => {
                        try {
                          setResetLink({ user: u, ...(await api.post(`/api/admin/users/${u.id}/reset-link`)) });
                        } catch (e) {
                          toast.error(e);
                        }
                      },
                    },
                    { label: 'Sign out all sessions', icon: 'logout', onClick: () => api.post(`/api/admin/users/${u.id}/revoke-sessions`).then((r) => toast.success(`Revoked ${r.revoked} session(s).`)).catch((e) => toast.error(e)) },
                    u.id !== me.id && { label: u.status === 'active' ? 'Disable account' : 'Enable account', icon: 'lock', onClick: () => update(u, { status: u.status === 'active' ? 'disabled' : 'active' }, 'Status updated.') },
                    u.id !== me.id && '-',
                    u.id !== me.id && {
                      label: 'Delete user', icon: 'trash', danger: true, onClick: async () => {
                        if (!await dialog.confirm({ title: 'Delete user?', message: `${u.email} and all of their data will be permanently deleted.`, confirmLabel: 'Delete', danger: true })) return;
                        try {
                          await api.del(`/api/admin/users/${u.id}`);
                          toast.success('User deleted.');
                          load();
                        } catch (e) {
                          toast.error(e);
                        }
                      },
                    },
                  ].filter(Boolean)} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <UserDialog open={adding} roles={roles} onClose={() => setAdding(false)} onSaved={() => { setAdding(false); toast.success('User created.'); load(); }} />
      <Modal open={Boolean(resetLink)} onClose={() => setResetLink(null)} title="Password reset link" size="md"
        footer={<Button variant="primary" onClick={() => setResetLink(null)}>Done</Button>}>
        <p className="dialog-message">Send this one-time link to {resetLink?.user.email} through a secure channel. It expires in {resetLink?.expiresInHours} hours.</p>
        <div className="copy-field"><code>{resetLink?.url}</code><CopyButton text={resetLink?.url || ''} /></div>
      </Modal>
    </>
  );
}

function Roles() {
  const [data, setData] = useState(null);
  const toast = useToast();
  const { can } = useApp();
  const load = useCallback(() => api.get('/api/admin/roles').then(setData).catch((e) => toast.error(e)), [toast]);
  useEffect(() => { load(); }, [load]);
  if (!data) return <SkeletonList />;
  const LABELS = {
    'chat.use': 'Chat & AI actions', 'documents.use': 'Documents', 'tables.use': 'Tables', 'artifacts.use': 'Artifacts', 'projects.use': 'Projects', 'files.use': 'Files',
    'admin.access': 'Admin dashboard', 'admin.users': 'Manage users & roles', 'admin.providers': 'Manage AI providers', 'admin.settings': 'Application configuration', 'admin.logs': 'View logs',
  };
  const toggle = async (role, perm, on) => {
    const permissions = on ? [...role.permissions, perm] : role.permissions.filter((p) => p !== perm);
    try {
      await api.put(`/api/admin/roles/${role.id}`, { permissions });
      load();
    } catch (e) {
      toast.error(e);
    }
  };
  return (
    <div className="file-table-wrap">
      <table className="file-table roles-table">
        <thead><tr><th>Permission</th>{data.roles.map((r) => <th key={r.id}>{r.name}<div className="muted small">{r.user_count} users</div></th>)}</tr></thead>
        <tbody>
          {data.permissions.map((p) => (
            <tr key={p}>
              <td>{LABELS[p] || p}<div className="muted small"><code>{p}</code></div></td>
              {data.roles.map((r) => (
                <td key={r.id}><Checkbox checked={r.permissions.includes(p)} disabled={r.id === 'admin' || !can('admin.users')} onChange={(v) => toggle(r, p, v)} /></td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="muted small">The Administrator role always has every permission. Changes apply to signed-in users immediately.</p>
    </div>
  );
}

function AppConfig({ security }) {
  const [s, setS] = useState(null);
  const [roles, setRoles] = useState([]);
  const [tz, setTz] = useState([]);
  const toast = useToast();
  const { reload } = useApp();
  useEffect(() => {
    api.get('/api/admin/settings').then(setS).catch((e) => toast.error(e));
    api.get('/api/admin/roles').then((r) => setRoles(r.roles)).catch(() => {});
    setTz(typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : ['UTC']);
  }, [toast]);
  const save = async (patch) => {
    try {
      setS(await api.patch('/api/admin/settings', patch));
      toast.success('Configuration saved.');
      reload();
    } catch (e) {
      toast.error(e);
    }
  };
  if (!s) return <SkeletonList />;
  const Num = ({ k, label, min, max, desc }) => (
    <div className="setting-row"><div className="setting-text"><div className="setting-label">{label}</div>{desc && <div className="setting-desc">{desc}</div>}</div>
      <div className="setting-control"><Input type="number" min={min} max={max} defaultValue={s[k]} style={{ width: 110 }}
        onBlur={(e) => Number(e.target.value) !== s[k] && save({ [k]: Number(e.target.value) })} /></div></div>
  );
  if (security) {
    return (
      <div className="settings-rows">
        <div className="setting-row"><div className="setting-text"><div className="setting-label">Self-registration</div><div className="setting-desc">Anyone who can reach this server can create an account.</div></div>
          <Switch checked={s.registration_enabled} onChange={(v) => save({ registration_enabled: v })} /></div>
        <div className="setting-row"><div className="setting-text"><div className="setting-label">Role for new accounts</div></div>
          <Select value={s.default_role} onChange={(e) => save({ default_role: e.target.value })} options={roles.filter((r) => r.id !== 'admin').map((r) => ({ value: r.id, label: r.name }))} /></div>
        <Num k="password_min_length" label="Minimum password length" min={8} max={128} />
        <Num k="session_ttl_hours" label="Session lifetime (hours)" min={1} max={720} desc="Idle sessions expire after this time." />
        <Num k="remember_days" label="“Remember me” duration (days)" min={1} max={365} />
        <div className="setting-row"><div className="setting-text"><div className="setting-label">Store IP addresses</div><div className="setting-desc">Recorded with sessions and audit events.</div></div>
          <Switch checked={s.store_ip_addresses} onChange={(v) => save({ store_ip_addresses: v })} /></div>
        <div className="setting-row"><div className="setting-text"><div className="setting-label">Expired sessions</div><div className="setting-desc">Expired sessions are also removed hourly.</div></div>
          <Button size="sm" onClick={() => api.post('/api/admin/sessions/prune').then((r) => toast.success(`Removed ${r.removed} expired session(s).`))}>Remove now</Button></div>
        <Alert tone="info" title="Built-in protections">Passwords are hashed with scrypt, provider keys are encrypted with AES-256-GCM, sessions use HttpOnly cookies, state-changing requests require a CSRF token, sign-in is rate limited and artifacts run in an isolated sandbox.</Alert>
      </div>
    );
  }
  return (
    <div className="settings-rows">
      <div className="setting-row"><div className="setting-text"><div className="setting-label">Application name</div></div>
        <Input defaultValue={s.app_name} maxLength={60} style={{ width: 240 }} onBlur={(e) => e.target.value !== s.app_name && save({ app_name: e.target.value })} /></div>
      <div className="setting-row"><div className="setting-text"><div className="setting-label">Application URL</div><div className="setting-desc">Used for password reset links.</div></div>
        <Input defaultValue={s.app_url} style={{ width: 280 }} onBlur={(e) => e.target.value !== s.app_url && save({ app_url: e.target.value })} /></div>
      <div className="setting-row"><div className="setting-text"><div className="setting-label">Default theme</div></div>
        <Select value={s.default_theme} onChange={(e) => save({ default_theme: e.target.value })} options={['system', 'light', 'dark'].map((v) => ({ value: v, label: v[0].toUpperCase() + v.slice(1) }))} /></div>
      <div className="setting-row"><div className="setting-text"><div className="setting-label">Default language</div></div>
        <Select value={s.default_language} onChange={(e) => save({ default_language: e.target.value })}
          options={['en', 'de', 'fr', 'es', 'it', 'nl', 'pt', 'pl', 'tr', 'ja', 'zh'].map((v) => ({ value: v, label: v.toUpperCase() }))} /></div>
      <div className="setting-row"><div className="setting-text"><div className="setting-label">Timezone</div></div>
        <Select value={s.timezone} onChange={(e) => save({ timezone: e.target.value })} options={tz.map((t) => ({ value: t, label: t }))} /></div>
      <Num k="max_upload_mb" label="Maximum upload size (MB)" min={1} max={1024} />
      <div className="setting-row"><div className="setting-text"><div className="setting-label">Name chats from the first message</div></div>
        <Switch checked={s.auto_title_chats} onChange={(v) => save({ auto_title_chats: v })} /></div>
      <div className="setting-row"><div className="setting-text"><div className="setting-label">Activity logging</div><div className="setting-desc">Record workspace activity in the audit log. Security events are always recorded.</div></div>
        <Switch checked={s.activity_logging} onChange={(v) => save({ activity_logging: v })} /></div>
    </div>
  );
}

function Logs() {
  const [data, setData] = useState(null);
  const [tab, setTab] = useState('audit');
  const [level, setLevel] = useState('');
  const [q, setQ] = useState('');
  const toast = useToast();
  const dialog = useDialog();
  const load = useCallback(() => {
    const p = new URLSearchParams();
    if (level) p.set('level', level);
    if (q) p.set('q', q);
    api.get(`/api/admin/logs?${p}`).then(setData).catch((e) => toast.error(e));
  }, [level, q, toast]);
  useEffect(() => { load(); }, [load]);
  return (
    <>
      <div className="list-toolbar">
        <div className="tabs">
          {[['audit', 'Audit log'], ['system', 'System log']].map(([v, l]) => <button key={v} type="button" className={cx('tab', tab === v && 'is-active')} onClick={() => setTab(v)}>{l}</button>)}
        </div>
        {tab === 'audit' && <SearchInput value={q} onChange={setQ} placeholder="Filter by action" />}
        {tab === 'audit' && <Select value={level} onChange={(e) => setLevel(e.target.value)} options={[{ value: '', label: 'All levels' }, { value: 'info', label: 'Info' }, { value: 'warn', label: 'Warning' }]} />}
        <IconButton icon="refresh" label="Refresh" onClick={load} />
        {tab === 'audit' && <Button size="sm" variant="ghost" onClick={async () => {
          if (!await dialog.confirm({ title: 'Prune audit log?', message: 'Entries older than 90 days will be deleted.', confirmLabel: 'Prune' })) return;
          const r = await api.del('/api/admin/logs?older_than_days=90');
          toast.success(`Removed ${r.removed} entries.`);
          load();
        }}>Prune &gt; 90 days</Button>}
      </div>
      {!data && <SkeletonList />}
      {data && tab === 'audit' && (
        data.audit.length === 0 ? <p className="muted">No audit entries.</p> : (
          <div className="file-table-wrap">
            <table className="file-table log-table">
              <thead><tr><th>Time</th><th>Action</th><th className="hide-sm">User</th><th className="hide-md">Details</th><th className="hide-md">IP</th></tr></thead>
              <tbody>{data.audit.map((l) => (
                <tr key={l.id} className={l.level === 'warn' ? 'is-warn' : ''}>
                  <td className="nowrap muted">{dateTime(l.created_at)}</td>
                  <td><code>{l.action}</code></td>
                  <td className="hide-sm">{l.user_email || '—'}</td>
                  <td className="hide-md muted small break">{l.details}</td>
                  <td className="hide-md muted">{l.ip || '—'}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )
      )}
      {data && tab === 'system' && (
        data.system.length === 0 ? <p className="muted">No system log entries.</p>
          : <pre className="system-log">{data.system.map((l) => `${l.t || ''}  ${(l.level || '').toUpperCase().padEnd(5)}  ${l.message}${l.extra ? `  ${JSON.stringify(l.extra)}` : ''}`).join('\n')}</pre>
      )}
    </>
  );
}

export default function Admin() {
  const { section = 'overview' } = useParams();
  const { can } = useApp();
  const visible = SECTIONS.filter(([, , , perm]) => can(perm));
  const current = visible.find(([k]) => k === section) || visible[0];
  const views = {
    overview: <Overview />, users: <Users />, roles: <Roles />, ai: <AiManagement />, settings: <AppConfig />, security: <AppConfig security />, logs: <Logs />,
  };
  return (
    <div className="page">
      <div className="page-inner settings-layout">
        <nav className="settings-nav" aria-label="Admin sections">
          <h1>Admin</h1>
          {visible.map(([k, l, icon]) => (
            <NavLink key={k} to={`/admin/${k}`} className={() => cx('settings-link', current[0] === k && 'is-active')}><Icon name={icon} size={15} />{l}</NavLink>
          ))}
        </nav>
        <div className="settings-content">
          <div className="section-head"><div><h2>{current[1]}</h2></div></div>
          {views[current[0]] || <Spinner />}
        </div>
      </div>
    </div>
  );
}
