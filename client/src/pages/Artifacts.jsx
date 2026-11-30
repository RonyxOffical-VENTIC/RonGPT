import { useNavigate } from 'react-router-dom';
import ResourceList from '../components/ResourceList.jsx';
import { createAndOpen } from '../components/CommandPalette.jsx';
import { Badge, useToast } from '../components/ui.jsx';
import { t, tk } from '../i18n/index.js';
export const TYPE_LABELS = { html: 'HTML', react: 'React', svg: 'SVG', markdown: 'Markdown', code: tk('Code') };

export default function Artifacts({ projectId, embedded }) {
  const navigate = useNavigate();
  const toast = useToast();
  return (
    <ResourceList kind="artifact" title={t('Artifacts')} icon="code" endpoint="/api/artifacts" embedded={embedded} projectId={projectId}
      description={t('Interactive HTML pages, React components, SVG graphics, dashboards and code — previewed in a secure sandbox.')}
      createLabel={t('New artifact')} pathFor={(a) => `/artifacts/${a.id}`}
      onCreate={() => createAndOpen('artifact', navigate, toast, projectId ? { project_id: projectId } : {})}
      renderMeta={(a) => <><Badge>{t(TYPE_LABELS[a.type] || a.type)}</Badge><span>v{a.current_version}</span></>} />
  );
}
