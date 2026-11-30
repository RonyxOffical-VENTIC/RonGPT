// Shared list view for documents, tables and artifacts.
import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../lib/api.js';
import { relativeTime } from '../lib/format.js';
import { Icon } from './icons.jsx';
import {
  Button, EmptyState, ErrorState, IconButton, Menu, Modal, PageHeader, SearchInput, Select, SkeletonList, useDebounced, useDialog, useToast,
} from './ui.jsx';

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
    <Modal open={open} onClose={onClose} title="Move to project" size="sm"
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" onClick={() => onMove(value || null)}>Move</Button></>}>
      <Select label="Project" value={value} onChange={(e) => setValue(e.target.value)}
        options={[{ value: '', label: 'No project' }, ...projects.map((p) => ({ value: p.id, label: p.name }))]} />
      {projects.length === 0 && <p className="muted small">You have no projects yet. Create one under Projects.</p>}
    </Modal>
  );
}

export default function ResourceList({
  kind, title, description, endpoint, icon, pathFor, createLabel, onCreate, renameField = 'title', renderMeta, projectId, embedded, extraActions,
}) {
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
    const name = await dialog.prompt({ title: `Rename ${kind}`, label: 'Name', defaultValue: item[renameField] });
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
      title: `Delete ${kind}?`, message: `"${item[renameField]}" will be permanently deleted.`, confirmLabel: 'Delete', danger: true,
    });
    if (!ok) return;
    try {
      await api.del(`${endpoint}/${item.id}`);
      setItems((list) => list.filter((x) => x.id !== item.id));
      toast.success(`${kind[0].toUpperCase()}${kind.slice(1)} deleted.`);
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
      toast.success(projectIdValue ? 'Moved to project.' : 'Removed from project.');
      load();
    } catch (e) {
      toast.error(e);
    }
  };

  const body = (
    <>
      <div className="list-toolbar">
        <SearchInput value={q} onChange={setQ} placeholder={`Search ${kind}s`} />
        {!projectId && projects.length > 0 && (
          <Select value={projectFilter} onChange={(e) => setProjectFilter(e.target.value)} aria-label="Filter by project"
            options={[{ value: '', label: 'All projects' }, { value: 'none', label: 'Not in a project' }, ...projects.map((p) => ({ value: p.id, label: p.name }))]} />
        )}
      </div>
      {error && <ErrorState error={error} onRetry={load} />}
      {!error && !items && <SkeletonList rows={6} />}
      {items && items.length === 0 && (
        <EmptyState icon={icon} title={q ? `No ${kind}s match "${q}"` : `No ${kind}s yet`}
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
              <Menu align="end" className="resource-menu" trigger={<IconButton icon="dots" label={`Options for ${item[renameField]}`} />} items={[
                { label: 'Open', icon: 'external', onClick: () => navigate(pathFor(item)) },
                { label: 'Rename', icon: 'edit', onClick: () => rename(item) },
                { label: 'Move to project', icon: 'folder', onClick: () => setMoving(item) },
                ...(extraActions ? extraActions(item, load) : []),
                '-',
                { label: 'Delete', icon: 'trash', danger: true, onClick: () => remove(item) },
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
