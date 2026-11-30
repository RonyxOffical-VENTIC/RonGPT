import { useCallback, useEffect, useState } from 'react';
import { NavLink, useNavigate, useParams } from 'react-router-dom';
import { api, downloadBlob } from '../lib/api.js';
import { useApp } from '../lib/store.jsx';
import { dateTime, formatBytes, relativeTime } from '../lib/format.js';
import { Icon } from '../components/icons.jsx';
import {
  Alert, Badge, Button, EmptyState, IconButton, Input, Modal, Select, Spinner, Switch, Textarea, cx, useDialog, useToast,
} from '../components/ui.jsx';
import AiManagement from '../components/AiManagement.jsx';

const SECTIONS = [
  ['general', 'General', 'settings'], ['ai', 'AI', 'cpu'], ['personalization', 'Personalization', 'user'], ['chats', 'Chats', 'chat'],
  ['projects', 'Projects', 'folder'], ['documents', 'Documents', 'doc'], ['files', 'Files', 'file'], ['privacy', 'Privacy', 'eye'],
  ['security', 'Security', 'lock'], ['account', 'Account', 'user'], ['about', 'About RonGPT', 'info'],
];
const LANGS = [['', 'Same as application default'], ['en', 'English'], ['de', 'Deutsch'], ['fr', 'Français'], ['es', 'Español'], ['it', 'Italiano'],
  ['nl', 'Nederlands'], ['pt', 'Português'], ['pl', 'Polski'], ['tr', 'Türkçe'], ['ja', '日本語'], ['zh', '中文']];

function Section({ title, description, children }) {
  return (
    <section className="settings-section">
      <div className="section-head"><div><h2>{title}</h2>{description && <p>{description}</p>}</div></div>
      <div className="settings-rows">{children}</div>
    </section>
  );
}

function Row({ label, description, children }) {
  return (
    <div className="setting-row">
      <div className="setting-text"><div className="setting-label">{label}</div>{description && <div className="setting-desc">{description}</div>}</div>
      <div className="setting-control">{children}</div>
    </div>
  );
}

function usePref() {
  const { settings, updateSettings } = useApp();
  const toast = useToast();
  const set = (patch) => updateSettings(patch).catch((e) => toast.error(e));
  return [settings, set];
}

function ThemePicker() {
  const [s, set] = usePref();
  const { appInfo } = useApp();
  const value = s.theme || '';
  return (
    <div className="theme-picker" role="radiogroup" aria-label="Theme">
      {[['', 'Default', 'settings'], ['system', 'System', 'monitor'], ['light', 'Light', 'sun'], ['dark', 'Dark', 'moon']].map(([v, l, icon]) => (
        <button key={l} type="button" role="radio" aria-checked={value === v} className={cx('theme-opt', value === v && 'is-active')}
          onClick={() => set({ theme: v || null })} title={v === '' ? `Application default (${appInfo?.defaultTheme})` : l}>
          <span className={`theme-swatch sw-${v || appInfo?.defaultTheme || 'system'}`} /><Icon name={icon} size={14} />{l}
        </button>
      ))}
    </div>
  );
}

function General() {
  const [s, set] = usePref();
  return (
    <>
      <Section title="Appearance">
        <Row label="Theme" description="Default follows the administrator's setting."><ThemePicker /></Row>
        <Row label="Text size"><Select value={s.font_size} onChange={(e) => set({ font_size: e.target.value })}
          options={[{ value: 'small', label: 'Small' }, { value: 'medium', label: 'Medium' }, { value: 'large', label: 'Large' }]} /></Row>
        <Row label="Chat font"><Select value={s.chat_font} onChange={(e) => set({ chat_font: e.target.value })}
          options={[{ value: 'sans', label: 'Sans serif' }, { value: 'serif', label: 'Serif' }, { value: 'system', label: 'System' }]} /></Row>
        <Row label="Density" description="Spacing in lists and navigation."><Select value={s.density} onChange={(e) => set({ density: e.target.value })}
          options={[{ value: 'comfortable', label: 'Comfortable' }, { value: 'compact', label: 'Compact' }]} /></Row>
        <Row label="Reduce motion" description="Minimize animations and transitions."><Switch checked={s.reduce_motion} onChange={(v) => set({ reduce_motion: v })} /></Row>
      </Section>
      <Section title="Layout">
        <Row label="Collapse sidebar" description="Shortcut: Ctrl + ."><Switch checked={s.sidebar_collapsed} onChange={(v) => set({ sidebar_collapsed: v })} /></Row>
        <Row label="Show message timestamps"><Switch checked={s.show_timestamps} onChange={(v) => set({ show_timestamps: v })} /></Row>
      </Section>
      <Section title="Language">
        <Row label="Preferred language" description="Used for date and number formatting. Set the language of AI replies under Personalization.">
          <Select value={s.language || ''} onChange={(e) => set({ language: e.target.value || null })} options={LANGS.map(([value, label]) => ({ value, label }))} />
        </Row>
        <p className="muted small">The RonGPT interface is currently available in English.</p>
      </Section>
      <Section title="Notifications">
        <Row label="Toast notifications" description="Brief confirmations after actions. Errors are always shown.">
          <Switch checked={s.notifications_toasts} onChange={(v) => set({ notifications_toasts: v })} />
        </Row>
      </Section>
      <Section title="Keyboard shortcuts">
        <div className="shortcut-list">
          {[['Ctrl K', 'Command palette and quick search'], ['Ctrl Shift O', 'New chat'], ['Ctrl /', 'Search page'], ['Ctrl .', 'Toggle sidebar'],
            ['Enter', 'Send message (configurable in Chats)'], ['Shift Enter', 'New line in message'], ['Ctrl S', 'Save document or artifact'],
            ['Ctrl B / I / U', 'Bold, italic, underline in documents'], ['Ctrl Z / Ctrl Y', 'Undo / redo in documents and tables'],
            ['Ctrl C / Ctrl V', 'Copy and paste cells in tables'], ['Esc', 'Close dialogs and menus']].map(([k, d]) => (
            <div key={k} className="shortcut"><kbd>{k}</kbd><span>{d}</span></div>
          ))}
        </div>
      </Section>
    </>
  );
}

function AiSettings() {
  const { can, models } = useApp();
  const [s, set] = usePref();
  const [app, setApp] = useState(null);
  const toast = useToast();
  useEffect(() => {
    if (can('admin.settings')) api.get('/api/admin/settings').then(setApp).catch(() => {});
  }, [can]);
  const saveApp = async (patch) => {
    try {
      setApp(await api.patch('/api/admin/settings', patch));
      toast.success('Saved.');
    } catch (e) {
      toast.error(e);
    }
  };
  return (
    <>
      <Section title="Preferences">
        <Row label="Default model" description="Used for new chats and AI actions.">
          <Select value={s.default_model_id || ''} onChange={(e) => set({ default_model_id: e.target.value || null })}
            options={[{ value: '', label: models.length ? 'Workspace default' : 'No models configured' }, ...models.map((m) => ({ value: m.id, label: `${m.name} · ${m.provider_name}` }))]} />
        </Row>
      </Section>
      {app && (
        <Section title="System prompt" description="Applied to every conversation in this workspace, before project and personal instructions.">
          <SystemPrompt value={app.global_system_prompt} onSave={(v) => saveApp({ global_system_prompt: v })} />
          <Row label="Context length" description="Maximum number of previous messages sent with each request.">
            <Input type="number" min={2} max={500} defaultValue={app.max_context_messages} style={{ width: 100 }}
              onBlur={(e) => Number(e.target.value) !== app.max_context_messages && saveApp({ max_context_messages: Number(e.target.value) })} />
          </Row>
        </Section>
      )}
      {can('admin.providers') ? <AiManagement /> : (
        <Section title="Providers and models">
          <p className="muted">AI providers and models are managed by your administrator. {models.length ? `${models.length} model(s) are available to you.` : 'No models are available yet.'}</p>
        </Section>
      )}
    </>
  );
}

function SystemPrompt({ value, onSave }) {
  const [v, setV] = useState(value || '');
  useEffect(() => setV(value || ''), [value]);
  return (
    <div className="stack">
      <Textarea rows={5} value={v} onChange={(e) => setV(e.target.value)} placeholder="e.g. You are the assistant for Example Corp. Be precise and cite sources when possible." />
      <div className="row-gap end"><Button size="sm" variant="primary" disabled={v === (value || '')} onClick={() => onSave(v)}>Save system prompt</Button></div>
    </div>
  );
}

function Personalization() {
  const { settings, updateSettings } = useApp();
  const toast = useToast();
  const [form, setForm] = useState({ about_me: settings.about_me || '', custom_instructions: settings.custom_instructions || '' });
  const dirty = form.about_me !== (settings.about_me || '') || form.custom_instructions !== (settings.custom_instructions || '');
  const [s, set] = usePref();
  return (
    <>
      <Section title="Custom instructions" description="Included with every chat you start, when an AI provider is configured.">
        <Textarea label="What should RonGPT know about you?" rows={4} maxLength={8000} value={form.about_me}
          onChange={(e) => setForm({ ...form, about_me: e.target.value })} placeholder="Your role, expertise, context you want remembered…" />
        <Textarea label="How should RonGPT respond?" rows={4} maxLength={8000} value={form.custom_instructions}
          onChange={(e) => setForm({ ...form, custom_instructions: e.target.value })} placeholder="Format, tone, things to avoid…" />
        <div className="row-gap end">
          <Button variant="primary" disabled={!dirty} onClick={() => updateSettings(form).then(() => toast.success('Instructions saved.')).catch((e) => toast.error(e))}>Save</Button>
        </div>
      </Section>
      <Section title="Response preferences">
        <Row label="Response style"><Select value={s.response_style} onChange={(e) => set({ response_style: e.target.value })}
          options={[['balanced', 'Balanced'], ['concise', 'Concise'], ['detailed', 'Detailed'], ['formal', 'Formal'], ['casual', 'Casual']].map(([value, label]) => ({ value, label }))} /></Row>
        <Row label="Response language" description="Ask models to answer in this language.">
          <Select value={s.response_language || ''} onChange={(e) => set({ response_language: e.target.value })}
            options={[{ value: '', label: 'Match my messages' }, ...LANGS.slice(1).map(([value, label]) => ({ value, label }))]} />
        </Row>
      </Section>
    </>
  );
}

function Chats() {
  const [s, set] = usePref();
  const [archived, setArchived] = useState(null);
  const { upsertConversation, refreshConversations } = useApp();
  const dialog = useDialog();
  const toast = useToast();
  const navigate = useNavigate();
  const load = useCallback(() => api.get('/api/conversations?archived=1').then(setArchived).catch(() => setArchived([])), []);
  useEffect(() => { load(); }, [load]);
  const bulk = async (action, title, message) => {
    if (!await dialog.confirm({ title, message, confirmLabel: 'Continue', danger: action !== 'archive_all' })) return;
    try {
      const r = await api.post('/api/conversations/bulk', { action });
      toast.success(`${r.count} chat(s) updated.`);
      refreshConversations();
      load();
    } catch (e) {
      toast.error(e);
    }
  };
  return (
    <>
      <Section title="Conversation settings">
        <Row label="Send with Enter" description="When off, use Ctrl+Enter to send and Enter for new lines."><Switch checked={s.send_with_enter} onChange={(v) => set({ send_with_enter: v })} /></Row>
        <Row label="Open previews automatically" description="Show the artifact panel when a reply contains HTML, SVG or React code.">
          <Switch checked={s.chat_auto_open_artifacts} onChange={(v) => set({ chat_auto_open_artifacts: v })} />
        </Row>
      </Section>
      <Section title="History">
        <Row label="Archive all chats" description="Moves every chat out of the sidebar. Archived chats stay searchable.">
          <Button onClick={() => bulk('archive_all', 'Archive all chats?', 'All chats will be archived.')}>Archive all</Button>
        </Row>
        <Row label="Delete archived chats"><Button variant="danger-ghost" onClick={() => bulk('delete_archived', 'Delete archived chats?', 'All archived chats will be permanently deleted.')}>Delete archived</Button></Row>
      </Section>
      <Section title="Archived chats">
        {!archived && <Spinner />}
        {archived?.length === 0 && <p className="muted">No archived chats.</p>}
        {archived?.length > 0 && (
          <ul className="simple-list">
            {archived.map((c) => (
              <li key={c.id}>
                <button type="button" className="link-btn" onClick={() => navigate(`/chat/${c.id}`)}>{c.title}</button>
                <span className="muted small">{relativeTime(c.updated_at)}</span>
                <Button size="sm" variant="ghost" onClick={async () => {
                  upsertConversation(await api.patch(`/api/conversations/${c.id}`, { archived: false }));
                  load();
                }}>Unarchive</Button>
                <IconButton icon="trash" label="Delete" onClick={async () => {
                  if (!await dialog.confirm({ title: 'Delete chat?', message: `"${c.title}" will be permanently deleted.`, confirmLabel: 'Delete', danger: true })) return;
                  await api.del(`/api/conversations/${c.id}`);
                  load();
                }} />
              </li>
            ))}
          </ul>
        )}
      </Section>
    </>
  );
}

function ProjectsPrefs() {
  const [s, set] = usePref();
  return (
    <Section title="Project preferences">
      <Row label="Include project files in context" description="Readable text files in a project are sent as knowledge with project chats (up to ~120,000 characters).">
        <Switch checked={s.project_include_files_in_context} onChange={(v) => set({ project_include_files_in_context: v })} />
      </Row>
    </Section>
  );
}

function DocumentsPrefs() {
  const [s, set] = usePref();
  return (
    <>
      <Section title="Editor">
        <Row label="Auto-save"><Switch checked={s.editor_autosave} onChange={(v) => set({ editor_autosave: v })} /></Row>
        <Row label="Auto-save delay"><Select value={String(s.editor_autosave_delay)} onChange={(e) => set({ editor_autosave_delay: Number(e.target.value) })}
          options={[['600', '0.6 seconds'], ['1200', '1.2 seconds'], ['3000', '3 seconds'], ['10000', '10 seconds']].map(([value, label]) => ({ value, label }))} /></Row>
        <Row label="Spell check"><Switch checked={s.editor_spellcheck} onChange={(v) => set({ editor_spellcheck: v })} /></Row>
      </Section>
      <Section title="Formatting">
        <Row label="Document font"><Select value={s.editor_font} onChange={(e) => set({ editor_font: e.target.value })}
          options={[{ value: 'serif', label: 'Serif' }, { value: 'sans', label: 'Sans serif' }, { value: 'mono', label: 'Monospace' }]} /></Row>
        <Row label="Page width"><Select value={s.editor_width} onChange={(e) => set({ editor_width: e.target.value })}
          options={[{ value: 'narrow', label: 'Narrow' }, { value: 'normal', label: 'Normal' }, { value: 'wide', label: 'Wide' }]} /></Row>
      </Section>
      <Section title="Export">
        <Row label="Default export format"><Select value={s.export_format} onChange={(e) => set({ export_format: e.target.value })}
          options={[{ value: 'markdown', label: 'Markdown' }, { value: 'html', label: 'HTML' }, { value: 'txt', label: 'Plain text' }]} /></Row>
      </Section>
    </>
  );
}

function FilesPrefs() {
  const [s, set] = usePref();
  const { appInfo } = useApp();
  const [usage, setUsage] = useState(null);
  useEffect(() => { api.get('/api/files?limit=1').then((d) => setUsage(d.usage)).catch(() => {}); }, []);
  return (
    <>
      <Section title="Uploads">
        <Row label="Extract text automatically" description="Read text from supported files on upload so AI can use them.">
          <Switch checked={s.upload_auto_parse} onChange={(v) => set({ upload_auto_parse: v })} />
        </Row>
        <Row label="Maximum file size" description="Set by your administrator."><span className="muted">{appInfo?.maxUploadMb} MB</span></Row>
        <div className="support-table">
          <div><strong>Readable by AI</strong><span>TXT, Markdown, CSV, TSV, JSON, HTML, CSS, XML, YAML and source code</span></div>
          <div><strong>Sent to vision models</strong><span>PNG, JPEG, GIF, WebP, BMP, AVIF</span></div>
          <div><strong>Stored, not readable yet</strong><span>PDF, DOCX, XLSX, PPTX and other formats (no parser installed)</span></div>
          <div><strong>Blocked</strong><span>Executables and scripts such as EXE, MSI, BAT, DLL</span></div>
        </div>
      </Section>
      <Section title="Storage overview">
        {usage ? <Row label="Your files">{formatBytes(usage.bytes)} · {usage.count} files</Row> : <Spinner />}
      </Section>
    </>
  );
}

function Privacy() {
  const [s, set] = usePref();
  const dialog = useDialog();
  const toast = useToast();
  const { refreshConversations } = useApp();
  const clear = async (scope, label) => {
    if (!await dialog.confirm({ title: `Delete ${label}?`, message: `All your ${label} will be permanently deleted. This cannot be undone.`, confirmLabel: 'Delete', danger: true })) return;
    try {
      await api.post('/api/account/data/clear', { scope });
      toast.success(`Your ${label} were deleted.`);
      refreshConversations();
    } catch (e) {
      toast.error(e);
    }
  };
  return (
    <>
      <Section title="Data export" description="Download a JSON archive of your account, settings, chats, documents, tables, artifacts and file list.">
        <Row label="Export your data"><Button icon="download" onClick={async () => {
          try {
            const r = await api.raw('GET', '/api/account/export');
            downloadBlob(await r.blob(), `rongpt-export-${new Date().toISOString().slice(0, 10)}.json`, 'application/json');
          } catch (e) {
            toast.error(e);
          }
        }}>Export</Button></Row>
      </Section>
      <Section title="History">
        <Row label="Recent searches" description="Stored only in this browser."><Switch checked={s.search_recent_enabled} onChange={(v) => {
          set({ search_recent_enabled: v });
          if (!v) try { localStorage.removeItem('rongpt.recentSearches'); } catch { /* ignore */ }
        }} /></Row>
        <Row label="Delete all chats"><Button variant="danger-ghost" onClick={() => clear('chats', 'chats')}>Delete chats</Button></Row>
      </Section>
      <Section title="Account data management">
        {[['documents', 'documents'], ['tables', 'tables'], ['artifacts', 'artifacts'], ['files', 'files'], ['projects', 'projects']].map(([scope, label]) => (
          <Row key={scope} label={`Delete all ${label}`}><Button variant="danger-ghost" onClick={() => clear(scope, label)}>Delete</Button></Row>
        ))}
        <Row label="Delete all workspace content" description="Removes everything above but keeps your account."><Button variant="danger" onClick={() => clear('everything', 'workspace content')}>Delete everything</Button></Row>
      </Section>
    </>
  );
}

function Security() {
  const [sessions, setSessions] = useState(null);
  const [pw, setPw] = useState({ current: '', password: '', confirm: '', signOutOthers: true });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const toast = useToast();
  const { appInfo } = useApp();
  const load = useCallback(() => api.get('/api/account/sessions').then(setSessions).catch(() => setSessions([])), []);
  useEffect(() => { load(); }, [load]);
  const change = async (e) => {
    e.preventDefault();
    setError('');
    if (pw.password !== pw.confirm) return setError('New passwords do not match.');
    setSaving(true);
    try {
      await api.post('/api/account/password', pw);
      setPw({ current: '', password: '', confirm: '', signOutOthers: true });
      toast.success('Password changed.');
      load();
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };
  const ua = (s) => {
    const m = s.user_agent || '';
    const browser = /Edg\//.test(m) ? 'Edge' : /Chrome\//.test(m) ? 'Chrome' : /Firefox\//.test(m) ? 'Firefox' : /Safari\//.test(m) ? 'Safari' : 'Browser';
    const os = /Windows/.test(m) ? 'Windows' : /Mac OS/.test(m) ? 'macOS' : /Android/.test(m) ? 'Android' : /iPhone|iPad/.test(m) ? 'iOS' : /Linux/.test(m) ? 'Linux' : '';
    return `${browser}${os ? ` on ${os}` : ''}`;
  };
  return (
    <>
      <Section title="Change password">
        <form className="stack max-480" onSubmit={change}>
          <Input label="Current password" type="password" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} />
          <Input label="New password" type="password" autoComplete="new-password" value={pw.password} onChange={(e) => setPw({ ...pw, password: e.target.value })}
            hint={`At least ${appInfo?.passwordMinLength || 10} characters with upper- and lowercase letters and a number.`} />
          <Input label="Confirm new password" type="password" autoComplete="new-password" value={pw.confirm} onChange={(e) => setPw({ ...pw, confirm: e.target.value })} />
          <Switch label="Sign out other sessions" checked={pw.signOutOthers} onChange={(v) => setPw({ ...pw, signOutOthers: v })} />
          {error && <Alert tone="error">{error}</Alert>}
          <div><Button variant="primary" type="submit" loading={saving} disabled={!pw.current || !pw.password}>Update password</Button></div>
        </form>
      </Section>
      <Section title="Active sessions" description="Devices currently signed in to your account.">
        {!sessions && <Spinner />}
        {sessions?.map((s) => (
          <div key={s.id} className="session-row">
            <Icon name="monitor" size={18} />
            <div className="grow">
              <div>{ua(s)} {s.current && <Badge tone="success">This device</Badge>} {s.remember ? <Badge>Remembered</Badge> : null}</div>
              <div className="muted small">{s.ip || 'IP not recorded'} · last active {relativeTime(s.last_seen_at)} · expires {dateTime(s.expires_at)}</div>
            </div>
            {!s.current && <Button size="sm" variant="ghost" onClick={() => api.del(`/api/account/sessions/${s.id}`).then(load)}>Sign out</Button>}
          </div>
        ))}
        {sessions?.length > 1 && (
          <div><Button variant="danger-ghost" onClick={() => api.post('/api/account/sessions/revoke-others').then((r) => { toast.success(`Signed out ${r.revoked} session(s).`); load(); })}>Sign out all other sessions</Button></div>
        )}
      </Section>
    </>
  );
}

function Account() {
  const { user, reload } = useApp();
  const [form, setForm] = useState({ name: user.name, email: user.email });
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const toast = useToast();
  return (
    <>
      <Section title="Profile">
        <div className="stack max-480">
          <Input label="Name" value={form.name} maxLength={100} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          <Input label="Email" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
          <div><Button variant="primary" loading={saving} disabled={form.name === user.name && form.email === user.email} onClick={async () => {
            setSaving(true);
            try {
              await api.patch('/api/account/profile', form);
              await reload();
              toast.success('Profile updated.');
            } catch (e) {
              toast.error(e);
            } finally {
              setSaving(false);
            }
          }}>Save profile</Button></div>
        </div>
      </Section>
      <Section title="Account">
        <Row label="Role"><Badge tone={user.role === 'admin' ? 'accent' : 'neutral'}>{user.role === 'admin' ? 'Administrator' : user.role === 'member' ? 'Member' : user.role}</Badge></Row>
        <Row label="Member since">{dateTime(user.created_at)}</Row>
        <Row label="Sign out"><Button icon="logout" onClick={async () => { await api.post('/api/auth/logout'); window.location.href = '/login'; }}>Sign out</Button></Row>
        <Row label="Delete account" description="Permanently deletes your account and all of your data."><Button variant="danger" onClick={() => setDeleting(true)}>Delete account</Button></Row>
      </Section>
      <Modal open={deleting} onClose={() => setDeleting(false)} title="Delete your account?" size="sm"
        footer={<><Button variant="ghost" onClick={() => setDeleting(false)}>Cancel</Button><Button variant="danger" disabled={!password} onClick={async () => {
          setError('');
          try {
            await api.del('/api/account', { password });
            window.location.href = '/login';
          } catch (e) {
            setError(e.message);
          }
        }}>Delete permanently</Button></>}>
        <p className="dialog-message">All chats, documents, tables, artifacts, projects and files will be deleted. This cannot be undone.</p>
        <Input label="Confirm with your password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} error={error} autoComplete="current-password" />
      </Modal>
    </>
  );
}

function About() {
  const { product, appInfo, can } = useApp();
  const [info, setInfo] = useState(null);
  useEffect(() => {
    if (can('admin.access')) api.get('/api/admin/overview').then(setInfo).catch(() => {});
  }, [can]);
  return (
    <div className="about">
      <div className="brand-word brand-xl">RonGPT</div>
      <div className="about-credit">
        <div>Developed by Ronyx</div>
        <div>Powered by Magic Services</div>
      </div>
      <dl className="kv about-kv">
        <dt>Version</dt><dd>{product?.version}</dd>
        <dt>Workspace</dt><dd>{appInfo?.name}</dd>
        {appInfo?.url && <><dt>Address</dt><dd>{appInfo.url}</dd></>}
        <dt>Timezone</dt><dd>{appInfo?.timezone}</dd>
        {info && (
          <>
            <dt>Installed</dt><dd>{info.installation.installedAt ? dateTime(Date.parse(info.installation.installedAt)) : '—'}</dd>
            <dt>Database</dt><dd>{info.database.version || info.database.dialect}</dd>
            <dt>Runtime</dt><dd>Node.js {info.system.node} · {info.system.platform}</dd>
          </>
        )}
      </dl>
    </div>
  );
}

export default function Settings() {
  const { section = 'general' } = useParams();
  const navigate = useNavigate();
  const { can } = useApp();
  const content = {
    general: <General />, ai: <AiSettings />, personalization: <Personalization />, chats: <Chats />, projects: <ProjectsPrefs />,
    documents: <DocumentsPrefs />, files: <FilesPrefs />, privacy: <Privacy />, security: <Security />, account: <Account />, about: <About />,
  }[section];
  return (
    <div className="page">
      <div className="page-inner settings-layout">
        <nav className="settings-nav" aria-label="Settings sections">
          <h1>Settings</h1>
          <select className="input settings-select" value={section} onChange={(e) => navigate(`/settings/${e.target.value}`)} aria-label="Settings section">
            {SECTIONS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
          {SECTIONS.map(([k, l, icon]) => (
            <NavLink key={k} to={`/settings/${k}`} className={({ isActive }) => cx('settings-link', (isActive || (k === 'general' && section === 'general')) && 'is-active')}>
              <Icon name={icon} size={15} />{l}
            </NavLink>
          ))}
          {can('admin.access') && <NavLink to="/admin" className="settings-link"><Icon name="shield" size={15} />Admin dashboard</NavLink>}
        </nav>
        <div className="settings-content">{content || <EmptyState title="Unknown section" />}</div>
      </div>
    </div>
  );
}
