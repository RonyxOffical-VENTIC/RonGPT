// Shared list view for documents, tables and artifacts.
import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../lib/api.js';
import { relativeTime } from '../lib/format.js';
import { Icon } from './icons.jsx';
import {
  Button, EmptyState, ErrorState, IconButton, Menu, Modal, PageHeader, SearchInput, Select, SkeletonList, useDebounced, useDialog, useToast,
} from './ui.jsx';
import { t } from '../i18n/index.js';
export function useProjects() {
  const [projects, setProjects] = useState([]);
  useEffect(() => {
    api.get('/api/projects').then(setProjects).catch(() => setProjects([]));
  }, []);
  return projects;
}

export function MoveToProjectDialog({ open, onClose, currentProjectId, onMove }) {
  const projects = useProjects();
  const [value, setValue] = useState(currentProjectId || '');
  useEffect(() => setValue(currentProjectId || ''), [currentProjectId, open]);
  return (
    <Modal open={open} onClose={onClose} title={t('Move to project')} size="sm"
      footer={<><Button variant="ghost" onClick={onClose}>{t('Cancel')}</Button><Button variant="primary" onClick={() => onMove(value || null)}>{t('Move')}</Button></>}>
      <Select label={t('Project')} value={value} onChange={(e) => setValue(e.target.value)}
        options={[{ value: '', label: t('No project') }, ...projects.map((p) => ({ value: p.id, label: p.name }))]} />
      {projects.length === 0 && <p className="muted small">{t('You have no projects yet. Create one under Projects.')}</p>}
    </Modal>
  );
}

export default function ResourceList({
  kind, title, description, endpoint, icon, pathFor, createLabel, onCreate, renameField = 'title', renderMeta, projectId, embedded, extraActions,
}) {
  const kindLabel = { document: t('document'), table: t('table'), artifact: t('artifact') }[kind] || kind;
  const kindsLabel = { document: t('documents'), table: t('tables'), artifact: t('artifacts') }[kind] || kind;
  const [items, setItems] = useState(null);
  const [error, setError] = useState(null);
  const [q, setQ] = useState('');
  const [projectFilter, setProjectFilter] = useState(projectId || '');
  const [moving, setMoving] = useState(null);
  const debounced = useDebounced(q, 200);
  const projects = useProjects();
  const navigate = useNavigate();
  const dialog = useDialog();
  const toast = useToast();

  const load = useCallback(async () => {
    setError(null);
    try {
      const params = new URLSearchParams();
      if (debounced) params.set('q', debounced);
      if (projectFilter) params.set('project', projectFilter);
      setItems(await api.get(`${endpoint}?${params}`));
    } catch (e) {
      setError(e);
    }
  }, [endpoint, debounced, projectFilter]);

  useEffect(() => {
    load();
  }, [load]);

  const rename = async (item) => {
    const name = await dialog.prompt({ title: t('Rename {kind}', { kind: kindLabel }), label: t('Name'), defaultValue: item[renameField] });
    if (name == null) return;
    try {
      if (kind === 'table') await api.put(`${endpoint}/${item.id}`, { name: name.trim() });
      else await api.patch(`${endpoint}/${item.id}`, { [renameField]: name.trim() });
      load();
    } catch (e) {
      toast.error(e);
    }
  };
  const remove = async (item) => {
    const ok = await dialog.confirm({
      title: t('Delete {kind}?', { kind: kindLabel }), message: t('"{v0}" will be permanently deleted.', { v0: item[renameField] }), confirmLabel: t('Delete'), danger: true,
    });
    if (!ok) return;
    try {
      await api.del(`${endpoint}/${item.id}`);
      setItems((list) => list.filter((x) => x.id !== item.id));
      toast.success(t('Deleted.'));
    } catch (e) {
      toast.error(e);
    }
  };
  const move = async (projectIdValue) => {
    const item = moving;
    setMoving(null);
    try {
      if (kind === 'table') await api.put(`${endpoint}/${item.id}`, { project_id: projectIdValue });
      else await api.patch(`${endpoint}/${item.id}`, { project_id: projectIdValue });
      toast.success(projectIdValue ? t('Moved to project.') : t('Removed from project.'));
      load();
    } catch (e) {
      toast.error(e);
    }
  };

  const body = (
    <>
      <div className="list-toolbar">
        <SearchInput value={q} onChange={setQ} placeholder={t('Search {kinds}', { kinds: kindsLabel })} />
        {!projectId && projects.length > 0 && (
          <Select value={projectFilter} onChange={(e) => setProjectFilter(e.target.value)} aria-label={t('Filter by project')}
            options={[{ value: '', label: t('All projects') }, { value: 'none', label: t('Not in a project') }, ...projects.map((p) => ({ value: p.id, label: p.name }))]} />
        )}
      </div>
      {error && <ErrorState error={error} onRetry={load} />}
      {!error && !items && <SkeletonList rows={6} />}
      {items && items.length === 0 && (
        <EmptyState icon={icon} title={q ? t('No {kinds} match "{q}"', { kinds: kindsLabel, q }) : t('No {kinds} yet', { kinds: kindsLabel })}
          action={!q && <Button variant="primary" icon="plus" onClick={onCreate}>{createLabel}</Button>}>
          {!q && description}
        </EmptyState>
      )}
      {items && items.length > 0 && (
        <ul className="resource-list">
          {items.map((item) => (
            <li key={item.id}>
              <Link to={pathFor(item)} className="resource-row">
                <span className="resource-icon"><Icon name={icon} size={16} /></span>
                <span className="resource-main">
                  <span className="resource-title">{item[renameField]}</span>
                  <span className="resource-meta">
                    {renderMeta?.(item)}
                    {item.project_name && <span className="meta-project"><Icon name="folder" size={12} />{item.project_name}</span>}
                  </span>
                </span>
                <span className="resource-time">{relativeTime(item.updated_at)}</span>
              </Link>
              <Menu align="end" className="resource-menu" trigger={<IconButton icon="dots" label={t('Options for {v0}', { v0: item[renameField] })} />} items={[
                { label: t('Open'), icon: 'external', onClick: () => navigate(pathFor(item)) },
                { label: t('Rename'), icon: 'edit', onClick: () => rename(item) },
                { label: t('Move to project'), icon: 'folder', onClick: () => setMoving(item) },
                ...(extraActions ? extraActions(item, load) : []),
                '-',
                { label: t('Delete'), icon: 'trash', danger: true, onClick: () => remove(item) },
              ]} />
            </li>
          ))}
        </ul>
      )}
      <MoveToProjectDialog open={Boolean(moving)} currentProjectId={moving?.project_id} onClose={() => setMoving(null)} onMove={move} />
    </>
  );

  if (embedded) return body;
  return (
    <div className="page">
      <div className="page-inner">
        <PageHeader title={title} description={description} actions={<Button variant="primary" icon="plus" onClick={onCreate}>{createLabel}</Button>} />
        {body}
      </div>
    </div>
  );
}
