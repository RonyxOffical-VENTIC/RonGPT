import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api, uploadFiles } from '../lib/api.js';
import { useApp } from '../lib/store.jsx';
import { formatBytes, relativeTime, dateTime } from '../lib/format.js';
import { Icon } from '../components/icons.jsx';
import {
  Alert, Badge, Button, EmptyState, ErrorState, IconButton, Menu, Modal, PageHeader, SearchInput, Select, SkeletonList, Spinner, cx,
  useDebounced, useDialog, useToast,
} from '../components/ui.jsx';
import { MoveToProjectDialog, useProjects } from '../components/ResourceList.jsx';
import { t, tk } from '../i18n/index.js';
const CATEGORY_LABELS = {
  document: tk('Documents'), text: tk('Text'), spreadsheet: tk('Spreadsheets'), image: tk('Images'), code: tk('Code'), presentation: tk('Presentations'),
  archive: tk('Archives'), audio: tk('Audio'), video: tk('Video'), other: tk('Other'),
};
const CATEGORY_ICON = { image: 'image', code: 'code', spreadsheet: 'table', document: 'doc', text: 'doc' };
const PARSE_LABEL = {
  parsed: [tk('Readable'), 'success'], unsupported: [tk('Not readable'), 'warn'], failed: [tk('Parse failed'), 'error'],
  pending: [tk('Not parsed'), 'neutral'], not_applicable: [tk('Image'), 'neutral'],
};

function FilePreview({ file, onClose }) {
  const [detail, setDetail] = useState(null);
  useEffect(() => {
    if (file) api.get(`/api/files/${file.id}`).then(setDetail).catch(() => setDetail({ error: true }));
    else setDetail(null);
  }, [file]);
  if (!file) return null;
  const inlineImage = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'avif'].includes(file.ext);
  return (
    <Modal open onClose={onClose} title={file.name} size="xl"
      description={t('{formatBytes} · {category} · uploaded {dateTime}', { formatBytes: formatBytes(file.size), category: t(CATEGORY_LABELS[file.category] || file.category), dateTime: dateTime(file.created_at) })}
      footer={<a className="btn btn-primary btn-md" href={`/api/files/${file.id}/content`} download><Icon name="download" size={16} /><span>{t('Download')}</span></a>}>
      <div className="file-preview">
        {inlineImage && <img src={`/api/files/${file.id}/content?inline=1`} alt={file.name} />}
        {file.ext === 'pdf' && <iframe title={file.name} src={`/api/files/${file.id}/content?inline=1`} className="pdf-frame" />}
        {!inlineImage && file.ext !== 'pdf' && !detail && <div className="center-pad"><Spinner /></div>}
        {!inlineImage && file.ext !== 'pdf' && detail?.text_preview != null && <pre className="text-preview">{detail.text_preview}</pre>}
        {!inlineImage && file.ext !== 'pdf' && detail && detail.text_preview == null && (
          <EmptyState icon="file" title={t('No preview available')}>{detail.parse_message || t('This file type cannot be previewed in the browser. Download it to open it.')}</EmptyState>
        )}
        {file.ext === 'pdf' && file.parse_status !== 'parsed' && (
          <Alert tone="info">{t('PDF text extraction is not installed on this server, so RonGPT cannot read this file\'s contents for AI analysis. Preview and download work normally.')}</Alert>
        )}
      </div>
    </Modal>
  );
}

export function FileManager({ projectId, embedded }) {
  const { appInfo, can } = useApp();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [q, setQ] = useState('');
  const [category, setCategory] = useState('');
  const [sort, setSort] = useState('newest');
  const [projectFilter, setProjectFilter] = useState('');
  const [layout, setLayout] = useState(() => {
    try { return localStorage.getItem('rongpt.filesLayout') || 'list'; } catch { return 'list'; }
  });
  const [uploads, setUploads] = useState(null);
  const [preview, setPreview] = useState(null);
  const [moving, setMoving] = useState(null);
  const [dragging, setDragging] = useState(false);
  const debounced = useDebounced(q, 200);
  const fileRef = useRef(null);
  const toast = useToast();
  const dialog = useDialog();
  const navigate = useNavigate();
  const projects = useProjects();
  const [params, setParams] = useSearchParams();

  const load = useCallback(async () => {
    setError(null);
    try {
      const p = new URLSearchParams();
      if (debounced) p.set('q', debounced);
      if (category) p.set('category', category);
      if (sort !== 'newest') p.set('sort', sort);
      const pf = projectId || projectFilter;
      if (pf) p.set('project', pf);
      setData(await api.get(`/api/files?${p}`));
    } catch (e) {
      setError(e);
    }
  }, [debounced, category, sort, projectId, projectFilter]);
  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    const open = params.get('open');
    if (open && data) {
      const f = data.files.find((x) => x.id === open);
      if (f) setPreview(f);
      else api.get(`/api/files/${open}`).then(setPreview).catch(() => {});
      params.delete('open');
      setParams(params, { replace: true });
    }
  }, [params, data, setParams]);

  const upload = async (list) => {
    const files = [...list];
    if (!files.length) return;
    const tooBig = files.filter((f) => f.size > (appInfo?.maxUploadMb || 25) * 1024 * 1024);
    if (tooBig.length) return toast.error(t('{name} exceeds the {v1} MB upload limit.', { name: tooBig[0].name, v1: appInfo?.maxUploadMb || 25 }));
    setUploads({ count: files.length, progress: 0 });
    try {
      const created = await uploadFiles(files, { projectId, onProgress: (p) => setUploads({ count: files.length, progress: p }) });
      const unreadable = created.filter((f) => !['parsed', 'not_applicable'].includes(f.parse_status)).length;
      toast.success(unreadable ? t('Uploaded {n} file(s). {u} cannot be read for AI analysis.', { n: created.length, u: unreadable }) : t('Uploaded {n} file(s).', { n: created.length }));
      load();
    } catch (e) {
      toast.error(e);
    } finally {
      setUploads(null);
    }
  };

  const rename = async (f) => {
    const name = await dialog.prompt({ title: t('Rename file'), label: t('File name'), defaultValue: f.name });
    if (name == null) return;
    try {
      await api.patch(`/api/files/${f.id}`, { name });
      load();
    } catch (e) {
      toast.error(e);
    }
  };
  const remove = async (f) => {
    if (!await dialog.confirm({ title: t('Delete file?'), message: t('"{name}" will be permanently deleted from storage. Chats that referenced it keep only its name.', { name: f.name }), confirmLabel: t('Delete'), danger: true })) return;
    try {
      await api.del(`/api/files/${f.id}`);
      toast.success(t('File deleted.'));
      load();
    } catch (e) {
      toast.error(e);
    }
  };
  const reparse = async (f) => {
    try {
      const r = await api.post(`/api/files/${f.id}/parse`);
      if (r.parse_status === 'parsed') toast.success(t('File text extracted.'));
      else toast.info(r.parse_message || t('This file cannot be read.'));
      load();
    } catch (e) {
      toast.error(e);
    }
  };

  const usage = data?.usage;
  const cats = useMemo(() => (usage?.byCategory || []).sort((a, b) => b.bytes - a.bytes), [usage]);

  const menuFor = (f) => [
    { label: t('Preview'), icon: 'eye', onClick: () => setPreview(f) },
    { label: t('Download'), icon: 'download', onClick: () => { window.location.href = `/api/files/${f.id}/content`; } },
    can('chat.use') && { label: t('Attach to new chat'), icon: 'chat', onClick: () => navigate(projectId ? `/?project=${projectId}` : '/', { state: { attach: f } }) },
    { label: t('Rename'), icon: 'edit', onClick: () => rename(f) },
    { label: t('Move to project'), icon: 'folder', onClick: () => setMoving(f) },
    { label: t('Extract text again'), icon: 'refresh', onClick: () => reparse(f) },
    '-',
    { label: t('Delete'), icon: 'trash', danger: true, onClick: () => remove(f) },
  ].filter(Boolean);

  const body = (
    <div className={cx('file-drop', dragging && 'is-dragging')}
      onDragOver={(e) => { if ([...e.dataTransfer.types].includes('Files')) { e.preventDefault(); setDragging(true); } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setDragging(false); }}
      onDrop={(e) => { e.preventDefault(); setDragging(false); upload(e.dataTransfer.files); }}>
      {dragging && <div className="drop-overlay"><Icon name="upload" size={22} />{t('Drop files to upload')}</div>}
      {usage && !embedded && (
        <div className="storage-card">
          <div className="storage-top">
            <div><span className="muted small">{t('Storage used')}</span><strong>{formatBytes(usage.bytes)}</strong><span className="muted small"> · {usage.count} files</span></div>
          </div>
          {usage.bytes > 0 && (
            <div className="storage-bar" role="img" aria-label={t('Storage by category')}>
              {cats.map((c, i) => <span key={c.category} className={`seg seg-${i % 6}`} style={{ width: `${(c.bytes / usage.bytes) * 100}%` }} title={`${t(CATEGORY_LABELS[c.category] || c.category)}: ${formatBytes(c.bytes)}`} />)}
            </div>
          )}
          <div className="storage-legend">
            {cats.map((c, i) => <span key={c.category}><i className={`seg seg-${i % 6}`} />{t(CATEGORY_LABELS[c.category] || c.category)} · {formatBytes(c.bytes)}</span>)}
          </div>
        </div>
      )}
      <div className="list-toolbar">
        <SearchInput value={q} onChange={setQ} placeholder={t('Search files and contents')} />
        <Select value={category} onChange={(e) => setCategory(e.target.value)} aria-label={t('Category')}
          options={[{ value: '', label: t('All types') }, ...Object.entries(CATEGORY_LABELS).map(([value, label]) => ({ value, label: t(label) }))]} />
        {!projectId && projects.length > 0 && (
          <Select value={projectFilter} onChange={(e) => setProjectFilter(e.target.value)} aria-label={t('Project')}
            options={[{ value: '', label: t('All projects') }, { value: 'none', label: t('Not in a project') }, ...projects.map((p) => ({ value: p.id, label: p.name }))]} />
        )}
        <Select value={sort} onChange={(e) => setSort(e.target.value)} aria-label={t('Sort')}
          options={[{ value: 'newest', label: t('Newest') }, { value: 'oldest', label: t('Oldest') }, { value: 'name', label: t('Name') }, { value: 'size', label: t('Largest') }]} />
        <div className="device-toggle">
          <IconButton icon="list" label={t('List view')} active={layout === 'list'} onClick={() => { setLayout('list'); try { localStorage.setItem('rongpt.filesLayout', 'list'); } catch { /* ignore */ } }} />
          <IconButton icon="table" label={t('Grid view')} active={layout === 'grid'} onClick={() => { setLayout('grid'); try { localStorage.setItem('rongpt.filesLayout', 'grid'); } catch { /* ignore */ } }} />
        </div>
        {embedded && <Button icon="upload" onClick={() => fileRef.current?.click()}>{t('Upload')}</Button>}
      </div>
      {uploads && (
        <div className="upload-progress"><Spinner size={14} /> {t('Uploading {n} file(s)… {pct}%', { n: uploads.count, pct: Math.round(uploads.progress * 100) })}
          <div className="progress"><span style={{ width: `${uploads.progress * 100}%` }} /></div></div>
      )}
      {error && <ErrorState error={error} onRetry={load} />}
      {!error && !data && <SkeletonList rows={6} />}
      {data && data.files.length === 0 && (
        <EmptyState icon="upload" title={q || category ? t('No files match') : t('No files yet')}
          action={!q && !category && <Button variant="primary" icon="upload" onClick={() => fileRef.current?.click()}>{t('Upload files')}</Button>}>
          {!q && !category && t('Drag and drop files here, or upload them. Text, Markdown, CSV and code files are readable by AI; images are sent to vision-capable models.')}
        </EmptyState>
      )}
      {data && data.files.length > 0 && layout === 'list' && (
        <div className="file-table-wrap">
          <table className="file-table">
            <thead><tr><th>{t('Name')}</th><th className="hide-sm">{t('Type')}</th><th className="hide-sm">{t('Size')}</th><th className="hide-md">{t('AI access')}</th><th className="hide-sm">{t('Added')}</th><th aria-label={t('Actions')} /></tr></thead>
            <tbody>
              {data.files.map((f) => (
                <tr key={f.id}>
                  <td>
                    <button type="button" className="file-name" onClick={() => setPreview(f)}>
                      <Icon name={CATEGORY_ICON[f.category] || 'file'} size={15} /><span>{f.name}</span>
                    </button>
                    {f.project_name && !projectId && <span className="meta-project"><Icon name="folder" size={11} />{f.project_name}</span>}
                  </td>
                  <td className="hide-sm muted">{f.ext ? f.ext.toUpperCase() : '—'}</td>
                  <td className="hide-sm muted">{formatBytes(f.size)}</td>
                  <td className="hide-md"><Badge tone={PARSE_LABEL[f.parse_status]?.[1]}>{t(PARSE_LABEL[f.parse_status]?.[0] || f.parse_status)}</Badge></td>
                  <td className="hide-sm muted">{relativeTime(f.created_at)}</td>
                  <td className="actions-cell"><Menu align="end" trigger={<IconButton icon="dots" label={t('Options for {name}', { name: f.name })} />} items={menuFor(f)} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && data.files.length > 0 && layout === 'grid' && (
        <div className="file-grid">
          {data.files.map((f) => (
            <div key={f.id} className="file-card">
              <button type="button" className="file-thumb" onClick={() => setPreview(f)} aria-label={t('Preview {name}', { name: f.name })}>
                {['png', 'jpg', 'jpeg', 'gif', 'webp'].includes(f.ext)
                  ? <img src={`/api/files/${f.id}/content?inline=1`} alt="" loading="lazy" />
                  : <span className="file-ext">{f.ext ? f.ext.toUpperCase() : t('FILE')}</span>}
              </button>
              <div className="file-card-meta">
                <span className="file-card-name" title={f.name}>{f.name}</span>
                <Menu align="end" trigger={<IconButton icon="dots" label={t('Options for {name}', { name: f.name })} />} items={menuFor(f)} />
              </div>
              <span className="muted small">{formatBytes(f.size)} · {relativeTime(f.created_at)}</span>
            </div>
          ))}
        </div>
      )}
      <input ref={fileRef} type="file" multiple hidden onChange={(e) => { upload(e.target.files); e.target.value = ''; }} />
      <FilePreview file={preview} onClose={() => setPreview(null)} />
      <MoveToProjectDialog open={Boolean(moving)} currentProjectId={moving?.project_id} onClose={() => setMoving(null)} onMove={async (pid) => {
        const f = moving;
        setMoving(null);
        try {
          await api.patch(`/api/files/${f.id}`, { project_id: pid });
          load();
        } catch (e) {
          toast.error(e);
        }
      }} />
    </div>
  );

  if (embedded) return body;
  return (
    <div className="page">
      <div className="page-inner">
        <PageHeader title={t('Files')} description={t('Upload up to {v0} MB per file. Executable files are blocked.', { v0: appInfo?.maxUploadMb || 25 })}
          actions={<Button variant="primary" icon="upload" onClick={() => fileRef.current?.click()}>{t('Upload')}</Button>} />
        {body}
      </div>
    </div>
  );
}

export default function Files() {
  return <FileManager />;
}
