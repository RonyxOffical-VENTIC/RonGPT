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
import MemorySettings from '../components/MemorySettings.jsx';
import { t, tk, LANGUAGES } from '../i18n/index.js';
const SECTIONS = [
  ['general', tk('General'), 'settings'], ['ai', tk('AI'), 'cpu'], ['personalization', tk('Personalization'), 'user'], ['memory', tk('Memory & agent'), 'memory'], ['chats', tk('Chats'), 'chat'],
  ['projects', tk('Projects'), 'folder'], ['documents', tk('Documents'), 'doc'], ['files', tk('Files'), 'file'], ['privacy', tk('Privacy'), 'eye'],
  ['security', tk('Security'), 'lock'], ['account', tk('Account'), 'user'], ['about', tk('About RonGPT'), 'info'],
];
const LANGS = [['', ''], ['en', 'English'], ['de', 'Deutsch'], ['fr', 'Français'], ['es', 'Español'], ['it', 'Italiano'],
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
    <div className="theme-picker" role="radiogroup" aria-label={t('Theme')}>
      {[['', t('Default'), 'settings'], ['system', t('System'), 'monitor'], ['light', t('Light'), 'sun'], ['dark', t('Dark'), 'moon']].map(([v, l, icon]) => (
        <button key={l} type="button" role="radio" aria-checked={value === v} className={cx('theme-opt', value === v && 'is-active')}
          onClick={() => set({ theme: v || null })} title={v === '' ? t('Application default ({defaultTheme})', { defaultTheme: appInfo?.defaultTheme }) : l}>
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
      <Section title={t('Appearance')}>
        <Row label={t('Theme')} description={t('Default follows the administrator\'s setting.')}><ThemePicker /></Row>
        <Row label={t('Text size')}><Select value={s.font_size} onChange={(e) => set({ font_size: e.target.value })}
          options={[{ value: 'small', label: t('Small') }, { value: 'medium', label: t('Medium') }, { value: 'large', label: t('Large') }]} /></Row>
        <Row label={t('Chat font')}><Select value={s.chat_font} onChange={(e) => set({ chat_font: e.target.value })}
          options={[{ value: 'sans', label: t('Sans serif') }, { value: 'serif', label: t('Serif') }, { value: 'system', label: t('System') }]} /></Row>
        <Row label={t('Density')} description={t('Spacing in lists and navigation.')}><Select value={s.density} onChange={(e) => set({ density: e.target.value })}
          options={[{ value: 'comfortable', label: t('Comfortable') }, { value: 'compact', label: t('Compact') }]} /></Row>
        <Row label={t('Reduce motion')} description={t('Minimize animations and transitions.')}><Switch checked={s.reduce_motion} onChange={(v) => set({ reduce_motion: v })} /></Row>
      </Section>
      <Section title={t('Layout')}>
        <Row label={t('Collapse sidebar')} description={t('Shortcut: Ctrl + .')}><Switch checked={s.sidebar_collapsed} onChange={(v) => set({ sidebar_collapsed: v })} /></Row>
        <Row label={t('Show message timestamps')}><Switch checked={s.show_timestamps} onChange={(v) => set({ show_timestamps: v })} /></Row>
      </Section>
      <Section title={t('Language')}>
        <Row label={t('Interface language')} description={t('Language of menus, messages and dates. Set the language of AI replies under Personalization.')}>
          <Select value={s.language || ''} onChange={(e) => set({ language: e.target.value || null })}
            options={[{ value: '', label: t('Workspace default') }, ...LANGUAGES.map((l) => ({ value: l.code, label: l.label }))]} />
        </Row>
      </Section>
      <Section title={t('Notifications')}>
        <Row label={t('Toast notifications')} description={t('Brief confirmations after actions. Errors are always shown.')}>
          <Switch checked={s.notifications_toasts} onChange={(v) => set({ notifications_toasts: v })} />
        </Row>
      </Section>
      <Section title={t('Keyboard shortcuts')}>
        <div className="shortcut-list">
          {[['Ctrl K', t('Command palette and quick search')], ['Ctrl Shift O', t('New chat')], ['Ctrl /', t('Search page')], ['Ctrl .', t('Toggle sidebar')],
            ['Enter', t('Send message (configurable in Chats)')], ['Shift Enter', t('New line in message')], ['Ctrl S', t('Save document or artifact')],
            ['Ctrl B / I / U', t('Bold, italic, underline in documents')], ['Ctrl Z / Ctrl Y', t('Undo / redo in documents and tables')],
            ['Ctrl C / Ctrl V', t('Copy and paste cells in tables')], ['Esc', t('Close dialogs and menus')]].map(([k, d]) => (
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
      toast.success(t('Saved.'));
    } catch (e) {
      toast.error(e);
    }
  };
  return (
    <>
      <Section title={t('Preferences')}>
        <Row label={t('Default model')} description={t('Used for new chats and AI actions.')}>
          <Select value={s.default_model_id || ''} onChange={(e) => set({ default_model_id: e.target.value || null })}
            options={[{ value: '', label: models.length ? t('Workspace default') : t('No models configured') }, ...models.map((m) => ({ value: m.id, label: `${m.name} · ${m.provider_name}` }))]} />
        </Row>
      </Section>
      {app && (
        <Section title={t('System prompt')} description={t('Applied to every conversation in this workspace, before project and personal instructions.')}>
          <SystemPrompt value={app.global_system_prompt} onSave={(v) => saveApp({ global_system_prompt: v })} />
          <Row label={t('Context length')} description={t('Maximum number of previous messages sent with each request.')}>
            <Input type="number" min={2} max={500} defaultValue={app.max_context_messages} style={{ width: 100 }}
              onBlur={(e) => Number(e.target.value) !== app.max_context_messages && saveApp({ max_context_messages: Number(e.target.value) })} />
          </Row>
        </Section>
      )}
      {can('admin.providers') ? <AiManagement /> : (
        <Section title={t('Providers and models')}>
          <p className="muted">{t('AI providers and models are managed by your administrator.')} {models.length ? t('{v0} model(s) are available to you.', { v0: models.length }) : t('No models are available yet.')}</p>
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
      <Textarea rows={5} value={v} onChange={(e) => setV(e.target.value)} placeholder={t('e.g. You are the assistant for Example Corp. Be precise and cite sources when possible.')} />
      <div className="row-gap end"><Button size="sm" variant="primary" disabled={v === (value || '')} onClick={() => onSave(v)}>{t('Save system prompt')}</Button></div>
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
      <Section title={t('Custom instructions')} description={t('Included with every chat you start, when an AI provider is configured.')}>
        <Textarea label={t('What should RonGPT know about you?')} rows={4} maxLength={8000} value={form.about_me}
          onChange={(e) => setForm({ ...form, about_me: e.target.value })} placeholder={t('Your role, expertise, context you want remembered…')} />
        <Textarea label={t('How should RonGPT respond?')} rows={4} maxLength={8000} value={form.custom_instructions}
          onChange={(e) => setForm({ ...form, custom_instructions: e.target.value })} placeholder={t('Format, tone, things to avoid…')} />
        <div className="row-gap end">
          <Button variant="primary" disabled={!dirty} onClick={() => updateSettings(form).then(() => toast.success(t('Instructions saved.'))).catch((e) => toast.error(e))}>{t('Save')}</Button>
        </div>
      </Section>
      <Section title={t('Response preferences')}>
        <Row label={t('Response style')}><Select value={s.response_style} onChange={(e) => set({ response_style: e.target.value })}
          options={[['balanced', t('Balanced')], ['concise', t('Concise')], ['detailed', t('Detailed')], ['formal', t('Formal')], ['casual', t('Casual')]].map(([value, label]) => ({ value, label }))} /></Row>
        <Row label={t('Response language')} description={t('Ask models to answer in this language.')}>
          <Select value={s.response_language || ''} onChange={(e) => set({ response_language: e.target.value })}
            options={[{ value: '', label: t('Match my messages') }, ...LANGS.slice(1).map(([value, label]) => ({ value, label }))]} />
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
    if (!await dialog.confirm({ title, message, confirmLabel: t('Continue'), danger: action !== 'archive_all' })) return;
    try {
      const r = await api.post('/api/conversations/bulk', { action });
      toast.success(t('{count} chat(s) updated.', { count: r.count }));
      refreshConversations();
      load();
    } catch (e) {
      toast.error(e);
    }
  };
  return (
    <>
      <Section title={t('Conversation settings')}>
        <Row label={t('Send with Enter')} description={t('When off, use Ctrl+Enter to send and Enter for new lines.')}><Switch checked={s.send_with_enter} onChange={(v) => set({ send_with_enter: v })} /></Row>
        <Row label={t('Open previews automatically')} description={t('Show the artifact panel when a reply contains HTML, SVG or React code.')}>
          <Switch checked={s.chat_auto_open_artifacts} onChange={(v) => set({ chat_auto_open_artifacts: v })} />
        </Row>
      </Section>
      <Section title={t('History')}>
        <Row label={t('Archive all chats')} description={t('Moves every chat out of the sidebar. Archived chats stay searchable.')}>
          <Button onClick={() => bulk('archive_all', t('Archive all chats?'), t('All chats will be archived.'))}>{t('Archive all')}</Button>
        </Row>
        <Row label={t('Delete archived chats')}><Button variant="danger-ghost" onClick={() => bulk('delete_archived', t('Delete archived chats?'), t('All archived chats will be permanently deleted.'))}>{t('Delete archived')}</Button></Row>
      </Section>
      <Section title={t('Archived chats')}>
        {!archived && <Spinner />}
        {archived?.length === 0 && <p className="muted">{t('No archived chats.')}</p>}
        {archived?.length > 0 && (
          <ul className="simple-list">
            {archived.map((c) => (
              <li key={c.id}>
                <button type="button" className="link-btn" onClick={() => navigate(`/chat/${c.id}`)}>{c.title}</button>
                <span className="muted small">{relativeTime(c.updated_at)}</span>
                <Button size="sm" variant="ghost" onClick={async () => {
                  upsertConversation(await api.patch(`/api/conversations/${c.id}`, { archived: false }));
                  load();
                }}>{t('Unarchive')}</Button>
                <IconButton icon="trash" label={t('Delete')} onClick={async () => {
                  if (!await dialog.confirm({ title: t('Delete chat?'), message: t('"{title}" will be permanently deleted.', { title: c.title }), confirmLabel: t('Delete'), danger: true })) return;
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
    <Section title={t('Project preferences')}>
      <Row label={t('Include project files in context')} description={t('Readable text files in a project are sent as knowledge with project chats (up to ~120,000 characters).')}>
        <Switch checked={s.project_include_files_in_context} onChange={(v) => set({ project_include_files_in_context: v })} />
      </Row>
    </Section>
  );
}

function DocumentsPrefs() {
  const [s, set] = usePref();
  return (
    <>
      <Section title={t('Editor')}>
        <Row label={t('Auto-save')}><Switch checked={s.editor_autosave} onChange={(v) => set({ editor_autosave: v })} /></Row>
        <Row label={t('Auto-save delay')}><Select value={String(s.editor_autosave_delay)} onChange={(e) => set({ editor_autosave_delay: Number(e.target.value) })}
          options={[['600', t('0.6 seconds')], ['1200', t('1.2 seconds')], ['3000', t('3 seconds')], ['10000', t('10 seconds')]].map(([value, label]) => ({ value, label }))} /></Row>
        <Row label={t('Spell check')}><Switch checked={s.editor_spellcheck} onChange={(v) => set({ editor_spellcheck: v })} /></Row>
      </Section>
      <Section title={t('Formatting')}>
        <Row label={t('Document font')}><Select value={s.editor_font} onChange={(e) => set({ editor_font: e.target.value })}
          options={[{ value: 'serif', label: t('Serif') }, { value: 'sans', label: t('Sans serif') }, { value: 'mono', label: t('Monospace') }]} /></Row>
        <Row label={t('Page width')}><Select value={s.editor_width} onChange={(e) => set({ editor_width: e.target.value })}
          options={[{ value: 'narrow', label: t('Narrow') }, { value: 'normal', label: t('Normal') }, { value: 'wide', label: t('Wide') }]} /></Row>
      </Section>
      <Section title={t('Export')}>
        <Row label={t('Default export format')}><Select value={s.export_format} onChange={(e) => set({ export_format: e.target.value })}
          options={[{ value: 'markdown', label: t('Markdown') }, { value: 'html', label: t('HTML') }, { value: 'txt', label: t('Plain text') }]} /></Row>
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
      <Section title={t('Uploads')}>
        <Row label={t('Extract text automatically')} description={t('Read text from supported files on upload so AI can use them.')}>
          <Switch checked={s.upload_auto_parse} onChange={(v) => set({ upload_auto_parse: v })} />
        </Row>
        <Row label={t('Maximum file size')} description={t('Set by your administrator.')}><span className="muted">{appInfo?.maxUploadMb} {t('MB')}</span></Row>
        <div className="support-table">
          <div><strong>{t('Readable by AI')}</strong><span>{t('TXT, Markdown, CSV, TSV, JSON, HTML, CSS, XML, YAML and source code')}</span></div>
          <div><strong>{t('Sent to vision models')}</strong><span>{t('PNG, JPEG, GIF, WebP, BMP, AVIF')}</span></div>
          <div><strong>{t('Stored, not readable yet')}</strong><span>{t('PDF, DOCX, XLSX, PPTX and other formats (no parser installed)')}</span></div>
          <div><strong>{t('Blocked')}</strong><span>{t('Executables and scripts such as EXE, MSI, BAT, DLL')}</span></div>
        </div>
      </Section>
      <Section title={t('Storage overview')}>
        {usage ? <Row label={t('Your files')}>{formatBytes(usage.bytes)} · {usage.count} files</Row> : <Spinner />}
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
    if (!await dialog.confirm({ title: t('Delete {label}?', { label }), message: t('All your {label} will be permanently deleted. This cannot be undone.', { label }), confirmLabel: t('Delete'), danger: true })) return;
    try {
      await api.post('/api/account/data/clear', { scope });
      toast.success(t('Your {label} were deleted.', { label }));
      refreshConversations();
    } catch (e) {
      toast.error(e);
    }
  };
  return (
    <>
      <Section title={t('Data export')} description={t('Download a JSON archive of your account, settings, chats, documents, tables, artifacts and file list.')}>
        <Row label={t('Export your data')}><Button icon="download" onClick={async () => {
          try {
            const r = await api.raw('GET', '/api/account/export');
            downloadBlob(await r.blob(), `rongpt-export-${new Date().toISOString().slice(0, 10)}.json`, 'application/json');
          } catch (e) {
            toast.error(e);
          }
        }}>{t('Export')}</Button></Row>
      </Section>
      <Section title={t('History')}>
        <Row label={t('Recent searches')} description={t('Stored only in this browser.')}><Switch checked={s.search_recent_enabled} onChange={(v) => {
          set({ search_recent_enabled: v });
          if (!v) try { localStorage.removeItem('rongpt.recentSearches'); } catch { /* ignore */ }
        }} /></Row>
        <Row label={t('Delete all chats')}><Button variant="danger-ghost" onClick={() => clear('chats', t('chats'))}>{t('Delete chats')}</Button></Row>
      </Section>
      <Section title={t('Account data management')}>
        {[['documents', 'documents'], ['tables', 'tables'], ['artifacts', 'artifacts'], ['files', 'files'], ['projects', 'projects']].map(([scope, label]) => (
          <Row key={scope} label={t('Delete all {label}', { label })}><Button variant="danger-ghost" onClick={() => clear(scope, label)}>{t('Delete')}</Button></Row>
        ))}
        <Row label={t('Delete all workspace content')} description={t('Removes everything above but keeps your account.')}><Button variant="danger" onClick={() => clear('everything', t('workspace content'))}>{t('Delete everything')}</Button></Row>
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
    if (pw.password !== pw.confirm) return setError(t('New passwords do not match.'));
    setSaving(true);
    try {
      await api.post('/api/account/password', pw);
      setPw({ current: '', password: '', confirm: '', signOutOthers: true });
      toast.success(t('Password changed.'));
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
    return os ? t('{browser} on {os}', { browser, os }) : browser;
  };
  return (
    <>
      <Section title={t('Change password')}>
        <form className="stack max-480" onSubmit={change}>
          <Input label={t('Current password')} type="password" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} />
          <Input label={t('New password')} type="password" autoComplete="new-password" value={pw.password} onChange={(e) => setPw({ ...pw, password: e.target.value })}
            hint={t('At least {v0} characters with upper- and lowercase letters and a number.', { v0: appInfo?.passwordMinLength || 10 })} />
          <Input label={t('Confirm new password')} type="password" autoComplete="new-password" value={pw.confirm} onChange={(e) => setPw({ ...pw, confirm: e.target.value })} />
          <Switch label={t('Sign out other sessions')} checked={pw.signOutOthers} onChange={(v) => setPw({ ...pw, signOutOthers: v })} />
          {error && <Alert tone="error">{error}</Alert>}
          <div><Button variant="primary" type="submit" loading={saving} disabled={!pw.current || !pw.password}>{t('Update password')}</Button></div>
        </form>
      </Section>
      <Section title={t('Active sessions')} description={t('Devices currently signed in to your account.')}>
        {!sessions && <Spinner />}
        {sessions?.map((s) => (
          <div key={s.id} className="session-row">
            <Icon name="monitor" size={18} />
            <div className="grow">
              <div>{ua(s)} {s.current && <Badge tone="success">{t('This device')}</Badge>} {s.remember ? <Badge>{t('Remembered')}</Badge> : null}</div>
              <div className="muted small">{s.ip || t('IP not recorded')} {t('· last active')} {relativeTime(s.last_seen_at)} {t('· expires')} {dateTime(s.expires_at)}</div>
            </div>
            {!s.current && <Button size="sm" variant="ghost" onClick={() => api.del(`/api/account/sessions/${s.id}`).then(load)}>{t('Sign out')}</Button>}
          </div>
        ))}
        {sessions?.length > 1 && (
          <div><Button variant="danger-ghost" onClick={() => api.post('/api/account/sessions/revoke-others').then((r) => { toast.success(t('Signed out {revoked} session(s).', { revoked: r.revoked })); load(); })}>{t('Sign out all other sessions')}</Button></div>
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
      <Section title={t('Profile')}>
        <div className="stack max-480">
          <Input label={t('Name')} value={form.name} maxLength={100} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          <Input label={t('Email')} type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
          <div><Button variant="primary" loading={saving} disabled={form.name === user.name && form.email === user.email} onClick={async () => {
            setSaving(true);
            try {
              await api.patch('/api/account/profile', form);
              await reload();
              toast.success(t('Profile updated.'));
            } catch (e) {
              toast.error(e);
            } finally {
              setSaving(false);
            }
          }}>{t('Save profile')}</Button></div>
        </div>
      </Section>
      <Section title={t('Account')}>
        <Row label={t('Role')}><Badge tone={user.role === 'admin' ? 'accent' : 'neutral'}>{user.role === 'admin' ? t('Administrator') : user.role === 'member' ? t('Member') : user.role}</Badge></Row>
        <Row label={t('Member since')}>{dateTime(user.created_at)}</Row>
        <Row label={t('Sign out')}><Button icon="logout" onClick={async () => { await api.post('/api/auth/logout'); window.location.href = '/login'; }}>{t('Sign out')}</Button></Row>
        <Row label={t('Delete account')} description={t('Permanently deletes your account and all of your data.')}><Button variant="danger" onClick={() => setDeleting(true)}>{t('Delete account')}</Button></Row>
      </Section>
      <Modal open={deleting} onClose={() => setDeleting(false)} title={t('Delete your account?')} size="sm"
        footer={<><Button variant="ghost" onClick={() => setDeleting(false)}>{t('Cancel')}</Button><Button variant="danger" disabled={!password} onClick={async () => {
          setError('');
          try {
            await api.del('/api/account', { password });
            window.location.href = '/login';
          } catch (e) {
            setError(e.message);
          }
        }}>{t('Delete permanently')}</Button></>}>
        <p className="dialog-message">{t('All chats, documents, tables, artifacts, projects and files will be deleted. This cannot be undone.')}</p>
        <Input label={t('Confirm with your password')} type="password" value={password} onChange={(e) => setPassword(e.target.value)} error={error} autoComplete="current-password" />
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
        <dt>{t('Version')}</dt><dd>{product?.version}</dd>
        <dt>{t('Workspace')}</dt><dd>{appInfo?.name}</dd>
        {appInfo?.url && <><dt>{t('Address')}</dt><dd>{appInfo.url}</dd></>}
        <dt>{t('Timezone')}</dt><dd>{appInfo?.timezone}</dd>
        {window.rongptDesktop && <><dt>{t('Desktop app version')}</dt><dd>{window.rongptDesktop.version}</dd></>}
        {info && (
          <>
            <dt>{t('Installed')}</dt><dd>{info.installation.installedAt ? dateTime(Date.parse(info.installation.installedAt)) : '—'}</dd>
            <dt>{t('Database')}</dt><dd>{info.database.version || info.database.dialect}</dd>
            <dt>{t('Runtime')}</dt><dd>{t('Node.js')} {info.system.node} · {info.system.platform}</dd>
          </>
        )}
      </dl>
      {window.rongptDesktop && <Button icon="server" onClick={() => window.rongptDesktop.changeServer()}>{t('Change server…')}</Button>}
    </div>
  );
}

export default function Settings() {
  const { section = 'general' } = useParams();
  const navigate = useNavigate();
  const { can } = useApp();
  const content = {
    general: <General />, ai: <AiSettings />, personalization: <Personalization />, memory: <MemorySettings />, chats: <Chats />, projects: <ProjectsPrefs />,
    documents: <DocumentsPrefs />, files: <FilesPrefs />, privacy: <Privacy />, security: <Security />, account: <Account />, about: <About />,
  }[section];
  return (
    <div className="page">
      <div className="page-inner settings-layout">
        <nav className="settings-nav" aria-label={t('Settings sections')}>
          <h1>{t('Settings')}</h1>
          <select className="input settings-select" value={section} onChange={(e) => navigate(`/settings/${e.target.value}`)} aria-label={t('Settings section')}>
            {SECTIONS.map(([k, l]) => <option key={k} value={k}>{t(l)}</option>)}
          </select>
          {SECTIONS.map(([k, l, icon]) => (
            <NavLink key={k} to={`/settings/${k}`} className={({ isActive }) => cx('settings-link', (isActive || (k === 'general' && section === 'general')) && 'is-active')}>
              <Icon name={icon} size={15} />{t(l)}
            </NavLink>
          ))}
          {can('admin.access') && <NavLink to="/admin" className="settings-link"><Icon name="shield" size={15} />{t('Admin dashboard')}</NavLink>}
        </nav>
        <div className="settings-content">{content || <EmptyState title={t('Unknown section')} />}</div>
      </div>
    </div>
  );
}
