import { useNavigate } from 'react-router-dom';
import ResourceList from '../components/ResourceList.jsx';
import { createAndOpen } from '../components/CommandPalette.jsx';
import { useToast } from '../components/ui.jsx';

export default function Tables({ projectId, embedded }) {
  const navigate = useNavigate();
  const toast = useToast();
  return (
    <ResourceList kind="table" title="Tables" icon="table" endpoint="/api/tables" renameField="name" embedded={embedded} projectId={projectId}
      description="Structured data you can edit, sort, filter, import and export as CSV."
      createLabel="New table" pathFor={(t) => `/tables/${t.id}`}
      onCreate={() => createAndOpen('table', navigate, toast, projectId ? { project_id: projectId } : {})}
      renderMeta={(t) => <span>{t.row_count.toLocaleString()} rows · {t.column_count} columns</span>} />
  );
}
