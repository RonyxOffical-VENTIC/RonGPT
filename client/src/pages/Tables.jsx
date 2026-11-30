import { useNavigate } from 'react-router-dom';
import ResourceList from '../components/ResourceList.jsx';
import { createAndOpen } from '../components/CommandPalette.jsx';
import { useToast } from '../components/ui.jsx';
import { t } from '../i18n/index.js';
export default function Tables({ projectId, embedded }) {
  const navigate = useNavigate();
  const toast = useToast();
  return (
    <ResourceList kind="table" title={t('Tables')} icon="table" endpoint="/api/tables" renameField="name" embedded={embedded} projectId={projectId}
      description={t('Structured data you can edit, sort, filter, import and export as CSV.')}
      createLabel={t('New table')} pathFor={(tb) => `/tables/${tb.id}`}
      onCreate={() => createAndOpen('table', navigate, toast, projectId ? { project_id: projectId } : {})}
      renderMeta={(tb) => <span>{t('{rows} rows · {cols} columns', { rows: tb.row_count.toLocaleString(), cols: tb.column_count })}</span>} />
  );
}
