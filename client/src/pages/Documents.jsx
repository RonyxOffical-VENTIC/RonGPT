import { useNavigate } from 'react-router-dom';
import ResourceList from '../components/ResourceList.jsx';
import { createAndOpen } from '../components/CommandPalette.jsx';
import { useToast } from '../components/ui.jsx';
import { api } from '../lib/api.js';

export default function Documents({ projectId, embedded }) {
  const navigate = useNavigate();
  const toast = useToast();
  return (
    <ResourceList kind="document" title="Documents" icon="doc" endpoint="/api/documents" embedded={embedded} projectId={projectId}
      description="Write, organize and export long-form documents with a full rich-text editor."
      createLabel="New document" pathFor={(d) => `/documents/${d.id}`}
      onCreate={() => createAndOpen('document', navigate, toast, projectId ? { project_id: projectId } : {})}
      renderMeta={(d) => <span>{d.word_count.toLocaleString()} words</span>}
      extraActions={(d, reload) => [{
        label: 'Duplicate', icon: 'copy', onClick: async () => {
          try {
            await api.post(`/api/documents/${d.id}/duplicate`);
            toast.success('Document duplicated.');
            reload();
          } catch (e) {
            toast.error(e);
          }
        },
      }]} />
  );
}
