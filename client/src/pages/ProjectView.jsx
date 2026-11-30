import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../lib/api.js';
import { useApp } from '../lib/store.jsx';
import { relativeTime } from '../lib/format.js';
import { Icon } from '../components/icons.jsx';
import {
  Button, EmptyState, ErrorState, IconButton, Menu, Modal, Spinner, Tabs, Checkbox, useDialog, useToast,
} from '../components/ui.jsx';
import { ProjectFormDialog } from './Projects.jsx';
import Documents from './Documents.jsx';
import Tables from './Tables.jsx';
import Artifacts from './Artifacts.jsx';
import { FileManager } from './Files.jsx';
import Markdown from '../components/Markdown.jsx';
import { useConversationActions } from '../components/Sidebar.jsx';

function ProjectChats({ projectId }) {
  const [chats, setChats] = useState(null);
  const navigate = useNavigate();
  const actions = useConversationActions();
  const load = useCallback(() => api.get(`/api/conversations?project=${projectId}`).then(setChats).catch(() => setChats([])), [projectId]);
  useEffect(() => { load(); }, [load]);
  if (!chats) return <div className="center-pad"><Spinner /></div>;
  if (!chats.length) {
    return (
      <EmptyState icon="chat" title="No chats in this project" action={<Button variant="primary" icon="plus" onClick={() => navigate(`/?project=${projectId}`)}>Start a chat</Button>}>
        Chats started here use the project instructions and knowledge files.
      </EmptyState>
    );
  }
  return (
    <ul className="resource-list">
      {chats.map((c) => (
        <li key={c.id}>
          <Link to={`/chat/${c.id}`} className="resource-row">
            <span className="resource-icon"><Icon name="chat" size={16} /></span>
            <span className="resource-main"><span className="resource-title">{c.title}</span></span>
            <span className="resource-time">{relativeTime(c.updated_at)}</span>
          </Link>
          <Menu align="end" className="resource-menu" trigger={<IconButton icon="dots" label={`Options for ${c.title}`} />} items={[
            { label: 'Rename', icon: 'edit', onClick: () => actions.rename(c).then(load) },
            { label: 'Remove from project', icon: 'folder', onClick: () => api.patch(`/api/conversations/${c.id}`, { project_id: null }).then(load) },
            { label: 'Delete', icon: 'trash', danger: true, onClick: () => actions.remove(c).then(load) },
          ]} />
        </li>
      ))}
    </ul>
  );
}

export default function ProjectView() {
  const { id, tab = 'overview' } = useParams();
  const navigate = useNavigate();
  const toast = useToast();
  const dialog = useDialog();
  const { can, refreshConversations } = useApp();
  const [project, setProject] = useState(null);
  const [error, setError] = useState(null);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteContents, setDeleteContents] = useState(false);

  const load = useCallback(async () => {
    try {
      setProject(await api.get(`/api/projects/${id}`));
    } catch (e) {
      setError(e);
    }
  }, [id]);
  useEffect(() => { load(); }, [load]);

  if (error) return <div className="page"><ErrorState error={error} /></div>;
  if (!project) return <div className="page-loading"><Spinner /></div>;

  const tabs = [
    { value: 'overview', label: 'Overview' },
    can('chat.use') && { value: 'chats', label: 'Chats' },
    can('documents.use') && { value: 'documents', label: 'Documents' },
    can('tables.use') && { value: 'tables', label: 'Tables' },
    can('files.use') && { value: 'files', label: 'Files' },
    can('artifacts.use') && { value: 'artifacts', label: 'Artifacts' },
  ].filter(Boolean);

  return (
    <div className="page">
      <div className="page-inner">
        <header className="page-header">
          <div className="page-title">
            <IconButton icon="arrowLeft" label="All projects" onClick={() => navigate('/projects')} />
            <div>
              <h1>{project.name}{project.archived && <span className="badge badge-neutral" style={{ marginLeft: 10 }}>Archived</span>}</h1>
              {project.description && <p>{project.description}</p>}
            </div>
          </div>
          <div className="page-actions">
            {can('chat.use') && <Button variant="primary" icon="plus" onClick={() => navigate(`/?project=${id}`)}>New chat</Button>}
            <Menu align="end" trigger={<IconButton icon="dots" label="Project actions" />} items={[
              { label: 'Edit project', icon: 'edit', onClick: () => setEditing(true) },
              {
                label: project.archived ? 'Unarchive' : 'Archive', icon: 'archive', onClick: async () => {
                  await api.patch(`/api/projects/${id}`, { archived: !project.archived });
                  load();
                },
              },
              '-',
              { label: 'Delete project', icon: 'trash', danger: true, onClick: () => setDeleting(true) },
            ]} />
          </div>
        </header>
        <Tabs className="page-tabs" value={tab} onChange={(t) => navigate(`/projects/${id}${t === 'overview' ? '' : `/${t}`}`)} tabs={tabs} />

        {tab === 'overview' && (
          <div className="project-overview">
            <section className="card">
              <div className="card-head">
                <h3>Instructions</h3>
                <Button size="sm" variant="ghost" icon="edit" onClick={() => setEditing(true)}>Edit</Button>
              </div>
              {project.instructions ? <Markdown content={project.instructions} /> : (
                <p className="muted">No instructions yet. Instructions tell RonGPT how to respond in every chat in this project.</p>
              )}
            </section>
            <section className="card">
              <h3>About</h3>
              <dl className="kv">
                <dt>Created</dt><dd>{new Date(project.created_at).toLocaleDateString()}</dd>
                <dt>Updated</dt><dd>{relativeTime(project.updated_at)}</dd>
              </dl>
              <p className="muted small">Parsed text files in this project are included as knowledge in project chats (configurable in Settings → Projects).</p>
              <div className="quick-links">
                {tabs.slice(1).map((t) => <Button key={t.value} size="sm" variant="ghost" iconRight="chevronRight" onClick={() => navigate(`/projects/${id}/${t.value}`)}>{t.label}</Button>)}
              </div>
            </section>
          </div>
        )}
        {tab === 'chats' && <ProjectChats projectId={id} />}
        {tab === 'documents' && <Documents projectId={id} embedded />}
        {tab === 'tables' && <Tables projectId={id} embedded />}
        {tab === 'artifacts' && <Artifacts projectId={id} embedded />}
        {tab === 'files' && <FileManager projectId={id} embedded />}
        {tab !== 'overview' && tab !== 'chats' && tab !== 'files' && (
          <div className="embedded-create">
            <Button icon="plus" onClick={async () => {
              const map = { documents: ['/api/documents', { title: 'Untitled document' }, 'documents'], tables: ['/api/tables', { name: 'Untitled table' }, 'tables'], artifacts: ['/api/artifacts', { title: 'Untitled artifact', type: 'html' }, 'artifacts'] };
              const [url, body, path] = map[tab];
              try {
                const r = await api.post(url, { ...body, project_id: id });
                navigate(`/${path}/${r.id}`);
              } catch (e) {
                toast.error(e);
              }
            }}>New {tab.slice(0, -1)} in this project</Button>
          </div>
        )}
      </div>
      <ProjectFormDialog open={editing} initial={project} onClose={() => setEditing(false)} onSaved={(p) => { setEditing(false); setProject({ ...project, ...p }); }} />
      <Modal open={deleting} onClose={() => setDeleting(false)} title="Delete project?" size="sm"
        footer={(
          <>
            <Button variant="ghost" onClick={() => setDeleting(false)}>Cancel</Button>
            <Button variant="danger" onClick={async () => {
              const ok = !deleteContents || await dialog.confirm({ title: 'Delete all contents?', message: 'Chats, documents, tables and artifacts in this project will be permanently deleted. Files are kept.', confirmLabel: 'Delete everything', danger: true });
              if (!ok) return;
              try {
                await api.del(`/api/projects/${id}${deleteContents ? '?delete_contents=1' : ''}`);
                refreshConversations();
                toast.success('Project deleted.');
                navigate('/projects');
              } catch (e) {
                toast.error(e);
              }
            }}>Delete project</Button>
          </>
        )}>
        <p className="dialog-message">"{project.name}" will be deleted. By default its chats, documents, tables, files and artifacts are kept and moved out of the project.</p>
        <Checkbox checked={deleteContents} onChange={setDeleteContents} label="Also delete chats, documents, tables and artifacts" />
      </Modal>
    </div>
  );
}
