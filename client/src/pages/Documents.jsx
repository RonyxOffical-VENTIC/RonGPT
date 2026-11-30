import { useNavigate } from 'react-router-dom';
import ResourceList from '../components/ResourceList.jsx';
import { createAndOpen } from '../components/CommandPalette.jsx';
import { useToast } from '../components/ui.jsx';
import { api } from '../lib/api.js';
import { t } from '../i18n/index.js';
export default function Documents({ projectId, embedded }) {
  const navigate = useNavigate();
  const toast = useToast();
  return (
    <ResourceList kind="document" title={t('Documents')} icon="doc" endpoint="/api/documents" embedded={embedded} projectId={projectId}
      description={t('Write, organize and export long-form documents with a full rich-text editor.')}
      createLabel={t('New document')} pathFor={(d) => `/documents/${d.id}`}
      onCreate={() => createAndOpen('document', navigate, toast, projectId ? { project_id: projectId } : {})}
      renderMeta={(d) => <span>{d.word_count.toLocaleString()} words</span>}
      extraActions={(d, reload) => [{
        label: t('Duplicate'), icon: 'copy', onClick: async () => {
          try {
            await api.post(`/api/documents/${d.id}/duplicate`);
            toast.success(t('Document duplicated.'));
            reload();
          } catch (e) {
            toast.error(e);
          }
        },
      }]} />
  );
}
