import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, downloadBlob, safeFilename } from '../lib/api.js';
import { dateTime, relativeTime } from '../lib/format.js';
import ArtifactPreview from '../components/ArtifactFrame.jsx';
import { Icon } from '../components/icons.jsx';
import {
  Badge, Button, ErrorState, IconButton, Menu, Select, Spinner, Tabs, cx, useDialog, useToast,
} from '../components/ui.jsx';
import { MoveToProjectDialog } from '../components/ResourceList.jsx';
import { TYPE_LABELS } from './Artifacts.jsx';
import { t, tk } from '../i18n/index.js';
const TEMPLATES = {
  html: {
    label: tk('HTML page'),
    content: `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Untitled</title>
  <style>
    body { font-family: system-ui, sans-serif; margin: 0; padding: 48px; color: #1f1e1d; background: #faf9f5; }
    h1 { font-weight: 600; letter-spacing: -0.02em; }
  </style>
</head>
<body>
  <h1>Hello</h1>
  <p>Edit the code to build your page.</p>
</body>
</html>`,
  },
  react: {
    label: tk('React component'),
    content: `export default function App() {
  const [count, setCount] = useState(0);
  return (
    <div style={{ padding: 32, fontFamily: 'system-ui' }}>
      <h1>Counter</h1>
      <p>You clicked {count} times.</p>
      <button onClick={() => setCount(count + 1)}>Increment</button>
    </div>
  );
}`,
  },
  dashboard: {
    label: tk('Dashboard (React, SVG chart)'),
    type: 'react',
    content: `const data = [
  { label: 'Mon', value: 12 }, { label: 'Tue', value: 19 }, { label: 'Wed', value: 7 },
  { label: 'Thu', value: 15 }, { label: 'Fri', value: 22 },
];

function BarChart({ data, height = 180 }) {
  const max = Math.max(...data.map((d) => d.value));
  const w = 48;
  return (
    <svg viewBox={\`0 0 \${data.length * (w + 16)} \${height + 24}\`} width="100%">
      {data.map((d, i) => {
        const h = (d.value / max) * height;
        return (
          <g key={d.label} transform={\`translate(\${i * (w + 16)}, 0)\`}>
            <rect y={height - h} width={w} height={h} rx="4" fill="#b5603c" />
            <text x={w / 2} y={height + 16} textAnchor="middle" fontSize="12" fill="#6b6a65">{d.label}</text>
          </g>
        );
      })}
    </svg>
  );
}

export default function Dashboard() {
  const total = data.reduce((s, d) => s + d.value, 0);
  return (
    <div style={{ padding: 32, fontFamily: 'system-ui', background: '#faf9f5', minHeight: '100vh' }}>
      <h1 style={{ fontWeight: 600 }}>Weekly overview</h1>
      <p style={{ color: '#6b6a65' }}>Sample data — replace with your own.</p>
      <div style={{ background: '#fff', border: '1px solid #e8e6dc', borderRadius: 10, padding: 24, maxWidth: 520 }}>
        <div style={{ fontSize: 13, color: '#6b6a65' }}>Total</div>
        <div style={{ fontSize: 32, fontWeight: 600, marginBottom: 16 }}>{total}</div>
        <BarChart data={data} />
      </div>
    </div>
  );
}`,
  },
  svg: {
    label: tk('SVG graphic'),
    content: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200" width="200" height="200">
  <circle cx="100" cy="100" r="80" fill="none" stroke="#b5603c" stroke-width="6"/>
  <path d="M60 100h80M100 60v80" stroke="#1f1e1d" stroke-width="6" stroke-linecap="round"/>
</svg>`,
  },
  markdown: { label: tk('Markdown'), content: '# Title\n\nWrite **Markdown** here. Math works too: $E = mc^2$.\n' },
  code: { label: tk('Code snippet'), content: '// Code artifact\nfunction greet(name) {\n  return `Hello, ${name}!`;\n}\n' },
};

const EXT = { html: 'html', react: 'jsx', svg: 'svg', markdown: 'md' };
const LANGS = ['javascript', 'typescript', 'python', 'java', 'go', 'rust', 'c', 'cpp', 'csharp', 'php', 'ruby', 'sql', 'bash', 'json', 'yaml', 'css', 'xml', 'plaintext'];

export default function ArtifactEditor() {
  const { id } = useParams();
  const navigate = useNavigate();
  const toast = useToast();
  const dialog = useDialog();
  const [art, setArt] = useState(null);
  const [error, setError] = useState(null);
  const [content, setContent] = useState('');
  const [title, setTitle] = useState('');
  const [type, setType] = useState('html');
  const [language, setLanguage] = useState('');
  const [preview, setPreview] = useState('');
  const [view, setView] = useState('split');
  const [device, setDevice] = useState('full');
  const [saving, setSaving] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [viewingVersion, setViewingVersion] = useState(null);
  const [moving, setMoving] = useState(false);
  const taRef = useRef(null);
  const dirty = art && (content !== art.content || title !== art.title || type !== art.type || (language || null) !== (art.language || null));

  const load = useCallback(async () => {
    try {
      const a = await api.get(`/api/artifacts/${id}`);
      setArt(a);
      setTitle(a.title);
      setType(a.type);
      setLanguage(a.language || '');
      setContent(a.content || '');
      setPreview(a.content || '');
    } catch (e) {
      setError(e);
    }
  }, [id]);
  useEffect(() => { load(); }, [load]);

  // Debounced live preview.
  useEffect(() => {
    const t = setTimeout(() => setPreview(content), 500);
    return () => clearTimeout(t);
  }, [content]);

  const save = useCallback(async (note) => {
    if (!art) return;
    setSaving(true);
    try {
      const r = await api.patch(`/api/artifacts/${id}`, { title, type, language: type === 'code' ? language || null : null, content, note: note || undefined });
      await load();
      toast.success(r.version !== art.current_version ? t('Saved as version {version}.', { version: r.version }) : t('Saved.'));
    } catch (e) {
      toast.error(e);
    } finally {
      setSaving(false);
    }
  }, [art, id, title, type, language, content, load, toast]);

  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        save();
      }
    };
    const onUnload = (e) => { if (dirty) e.preventDefault(); };
    window.addEventListener('keydown', onKey);
    window.addEventListener('beforeunload', onUnload);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('beforeunload', onUnload);
    };
  }, [save, dirty]);

  const onTab = (e) => {
    if (e.key !== 'Tab') return;
    e.preventDefault();
    const ta = e.currentTarget;
    const { selectionStart: s, selectionEnd: en } = ta;
    const next = `${content.slice(0, s)}  ${content.slice(en)}`;
    setContent(next);
    requestAnimationFrame(() => { ta.selectionStart = ta.selectionEnd = s + 2; });
  };

  const applyTemplate = async (key) => {
    const tpl = TEMPLATES[key];
    if (content.trim() && !await dialog.confirm({ title: t('Replace content?'), message: t('Replace the current code with the "{label}" template?', { label: t(tpl.label) }), confirmLabel: t('Replace') })) return;
    setType(tpl.type || key);
    setContent(tpl.content);
  };

  const viewVersion = async (v) => {
    try {
      setViewingVersion(await api.get(`/api/artifacts/${id}/versions/${v.version}`));
    } catch (e) {
      toast.error(e);
    }
  };

  if (error) return <div className="page"><ErrorState error={error} /></div>;
  if (!art) return <div className="page-loading"><Spinner /></div>;

  const shownContent = viewingVersion ? viewingVersion.content : preview;

  return (
    <div className="artifact-editor">
      <header className="doc-header">
        <div className="doc-header-left">
          <IconButton icon="arrowLeft" label={t('Back to artifacts')} onClick={() => navigate(art.project_id ? `/projects/${art.project_id}/artifacts` : '/artifacts')} />
          <input className="table-title" value={title} onChange={(e) => setTitle(e.target.value)} aria-label={t('Artifact title')} maxLength={200} />
          <Badge>v{art.current_version}</Badge>
          {art.project_name && <Link to={`/projects/${art.project_id}`} className="crumb hide-sm"><Icon name="folder" size={13} />{art.project_name}</Link>}
          {art.conversation_id && <Link to={`/chat/${art.conversation_id}`} className="crumb hide-sm"><Icon name="chat" size={13} />{t('Source chat')}</Link>}
          <span className={cx('save-status', dirty ? 'is-unsaved' : 'is-saved')}>{dirty ? t('Unsaved changes') : t('Saved {relativeTime}', { relativeTime: relativeTime(art.updated_at) })}</span>
        </div>
        <div className="doc-header-right">
          <IconButton icon="history" label={t('Version history')} active={historyOpen} onClick={() => setHistoryOpen((h) => !h)} />
          <Menu align="end" trigger={<IconButton icon="dots" label={t('Artifact actions')} />} items={[
            { label: t('Download'), icon: 'download', onClick: () => downloadBlob(content, `${safeFilename(title, 'artifact')}.${EXT[type] || 'txt'}`) },
            { label: t('Copy code'), icon: 'copy', onClick: () => navigator.clipboard.writeText(content).then(() => toast.success(t('Copied.'))) },
            {
              label: t('Save with note…'), icon: 'check', onClick: async () => {
                const note = await dialog.prompt({ title: t('Save version'), label: t('Version note'), placeholder: t('What changed?'), required: false });
                if (note != null) save(note);
              },
            },
            { label: t('Move to project'), icon: 'folder', onClick: () => setMoving(true) },
            '-',
            {
              label: t('Delete'), icon: 'trash', danger: true, onClick: async () => {
                if (!await dialog.confirm({ title: t('Delete artifact?'), message: t('"{title}" and all versions will be permanently deleted.', { title }), confirmLabel: t('Delete'), danger: true })) return;
                await api.del(`/api/artifacts/${id}`);
                navigate('/artifacts');
              },
            },
          ]} />
          <Button size="sm" variant="primary" onClick={() => save()} loading={saving} disabled={!dirty}>{t('Save')}</Button>
        </div>
      </header>

      <div className="artifact-toolbar">
        <Select value={type} onChange={(e) => setType(e.target.value)} aria-label={t('Artifact type')}
          options={Object.entries(TYPE_LABELS).map(([value, label]) => ({ value, label: t(label) }))} />
        {type === 'code' && (
          <Select value={language} onChange={(e) => setLanguage(e.target.value)} aria-label={t('Language')}
            options={[{ value: '', label: t('Auto-detect') }, ...LANGS.map((l) => ({ value: l, label: l }))]} />
        )}
        <Menu trigger={<Button size="sm" variant="ghost" icon="plus">{t('Template')}</Button>}
          items={Object.entries(TEMPLATES).map(([k, tpl]) => ({ label: t(tpl.label), onClick: () => applyTemplate(k) }))} />
        <div className="grow" />
        <Tabs value={view} onChange={setView} tabs={[{ value: 'code', label: t('Code') }, { value: 'split', label: t('Split') }, { value: 'preview', label: t('Preview') }]} />
        {view !== 'code' && (
          <div className="device-toggle hide-sm" role="group" aria-label={t('Preview width')}>
            {[['full', 'monitor', t('Full width')], ['tablet', 'sidebar', t('Tablet')], ['mobile', 'menu', t('Mobile')]].map(([v, icon, label]) => (
              <IconButton key={v} icon={icon} label={label} active={device === v} onClick={() => setDevice(v)} />
            ))}
          </div>
        )}
      </div>

      <div className={cx('artifact-body', `view-${view}`)}>
        {view !== 'preview' && (
          <div className="artifact-code">
            <textarea ref={taRef} value={content} onChange={(e) => setContent(e.target.value)} onKeyDown={onTab} spellCheck={false}
              aria-label={t('Artifact code')} placeholder={t('Write or paste code here, or start from a template.')} />
          </div>
        )}
        {view !== 'code' && (
          <div className="artifact-preview">
            {viewingVersion && (
              <div className="version-banner">
                {t('Viewing version {version} · {date}', { version: viewingVersion.version, date: dateTime(viewingVersion.created_at) })}
                <div className="row-gap">
                  <Button size="sm" onClick={() => { setContent(viewingVersion.content); setTitle(viewingVersion.title || title); setViewingVersion(null); toast.info(t('Version loaded into the editor. Save to restore it.')); }}>{t('Restore')}</Button>
                  <Button size="sm" variant="ghost" onClick={() => setViewingVersion(null)}>{t('Close')}</Button>
                </div>
              </div>
            )}
            <div className={cx('device-frame', `device-${device}`)}>
              <ArtifactPreview type={type} content={shownContent} language={language} />
            </div>
          </div>
        )}
        {historyOpen && (
          <aside className="version-panel" aria-label={t('Version history')}>
            <h4>{t('Version history')}</h4>
            {art.versions.map((v) => (
              <button key={v.id} type="button" className={cx('version-item', viewingVersion?.version === v.version && 'is-active')} onClick={() => viewVersion(v)}>
                <span className="version-num">v{v.version}{v.version === art.current_version && <Badge tone="success">{t('Current')}</Badge>}</span>
                <span className="version-note">{v.note || t('No note')}</span>
                <span className="version-time">{dateTime(v.created_at)}</span>
              </button>
            ))}
          </aside>
        )}
      </div>
      <div className="sandbox-note"><Icon name="lock" size={12} /> {t('Previews run in an isolated sandbox without network access or access to your account.')}</div>
      <MoveToProjectDialog open={moving} currentProjectId={art.project_id} onClose={() => setMoving(false)} onMove={async (pid) => {
        setMoving(false);
        await api.patch(`/api/artifacts/${id}`, { project_id: pid }).catch((e) => toast.error(e));
        load();
      }} />
    </div>
  );
}
