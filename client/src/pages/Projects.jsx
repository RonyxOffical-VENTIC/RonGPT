import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../lib/api.js';
import { relativeTime } from '../lib/format.js';
import { Icon } from '../components/icons.jsx';
import {
  Button, EmptyState, ErrorState, Input, Modal, PageHeader, SearchInput, Skeleton, Tabs, Textarea, useToast,
} from '../components/ui.jsx';
import { t } from '../i18n/index.js';
export function ProjectFormDialog({ open, onClose, initial, onSaved }) {
  const [form, setForm] = useState({ name: '', description: '', instructions: '' });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const toast = useToast();
  useEffect(() => {
    if (open) {
      setForm({ name: initial?.name || '', description: initial?.description || '', instructions: initial?.instructions || '' });
      setError('');
    }
  }, [open, initial]);
  const submit = async (e) => {
    e?.preventDefault();
    setSaving(true);
    setError('');
    try {
      const p = initial?.id ? await api.patch(`/api/projects/${initial.id}`, form) : await api.post('/api/projects', form);
      toast.success(initial?.id ? t('Project updated.') : t('Project created.'));
      onSaved(p);
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title={initial?.id ? t('Edit project') : t('Create a project')} size="md"
      description={!initial?.id && t('Projects group chats, documents, tables, files and artifacts with shared instructions.')}
      footer={<><Button variant="ghost" onClick={onClose}>{t('Cancel')}</Button><Button variant="primary" onClick={submit} loading={saving} disabled={!form.name.trim()}>{initial?.id ? t('Save') : t('Create project')}</Button></>}>
      <form onSubmit={submit} className="stack">
        <Input label={t('Name')} value={form.name} maxLength={120} onChange={(e) => setForm({ ...form, name: e.target.value })} data-autofocus error={error} />
        <Textarea label={t('Description')} rows={2} maxLength={2000} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })}
          placeholder={t('What is this project about?')} />
        <Textarea label={t('Instructions')} rows={5} value={form.instructions} onChange={(e) => setForm({ ...form, instructions: e.target.value })}
          placeholder={t('How should RonGPT respond in this project? Tone, audience, constraints…')}
          hint={t('Added to every chat in this project when an AI provider is configured.')} />
      </form>
    </Modal>
  );
}

export default function Projects() {
  const [projects, setProjects] = useState(null);
  const [error, setError] = useState(null);
  const [q, setQ] = useState('');
  const [tab, setTab] = useState('active');
  const [creating, setCreating] = useState(false);
  const navigate = useNavigate();

  const load = useCallback(async () => {
    setError(null);
    setProjects(null);
    try {
      setProjects(await api.get(`/api/projects${tab === 'archived' ? '?archived=1' : ''}`));
    } catch (e) {
      setError(e);
    }
  }, [tab]);
  useEffect(() => { load(); }, [load]);

  const filtered = useMemo(() => {
    const term = q.trim().toLowerCase();
    return (projects || []).filter((p) => !term || p.name.toLowerCase().includes(term) || (p.description || '').toLowerCase().includes(term));
  }, [projects, q]);

  return (
    <div className="page">
      <div className="page-inner">
        <PageHeader title={t('Projects')} description={t('Dedicated workspaces with their own instructions, chats and knowledge.')}
          actions={<Button variant="primary" icon="plus" onClick={() => setCreating(true)}>{t('New project')}</Button>} />
        <div className="list-toolbar">
          <SearchInput value={q} onChange={setQ} placeholder={t('Search projects')} />
          <Tabs value={tab} onChange={setTab} tabs={[{ value: 'active', label: t('Active') }, { value: 'archived', label: t('Archived') }]} />
        </div>
        {error && <ErrorState error={error} onRetry={load} />}
        {!projects && !error && (
          <div className="project-grid">{[0, 1, 2].map((i) => <div key={i} className="project-card"><Skeleton width="50%" height={18} /><Skeleton width="80%" /><Skeleton width="40%" /></div>)}</div>
        )}
        {projects && filtered.length === 0 && (
          <EmptyState icon="folder" title={q ? t('No projects match "{q}"', { q }) : tab === 'archived' ? t('No archived projects') : t('No projects yet')}
            action={!q && tab === 'active' && <Button variant="primary" icon="plus" onClick={() => setCreating(true)}>{t('Create a project')}</Button>}>
            {!q && tab === 'active' && t('Use projects to keep related chats, documents, tables and files together with shared instructions.')}
          </EmptyState>
        )}
        {filtered.length > 0 && (
          <div className="project-grid">
            {filtered.map((p) => (
              <Link key={p.id} to={`/projects/${p.id}`} className="project-card">
                <h3>{p.name}</h3>
                <p>{p.description || <span className="muted">{t('No description')}</span>}</p>
                <div className="project-stats">
                  <span><Icon name="chat" size={12} />{p.chat_count}</span>
                  <span><Icon name="doc" size={12} />{p.document_count}</span>
                  <span><Icon name="table" size={12} />{p.table_count}</span>
                  <span><Icon name="file" size={12} />{p.file_count}</span>
                  <span><Icon name="code" size={12} />{p.artifact_count}</span>
                  <span className="grow" />
                  <span className="muted">{relativeTime(p.updated_at)}</span>
                </div>
              </Link>
            ))}
          </div>
        )}
      </div>
      <ProjectFormDialog open={creating} onClose={() => setCreating(false)} onSaved={(p) => { setCreating(false); navigate(`/projects/${p.id}`); }} />
    </div>
  );
}
