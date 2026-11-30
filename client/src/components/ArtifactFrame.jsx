// Renders an artifact. HTML, SVG and React run inside an isolated sandbox frame
// (opaque origin, no network, no access to the app). Markdown and code render
// locally with sanitization.
import { useEffect, useMemo, useRef, useState } from 'react';
import Markdown from './Markdown.jsx';
import { highlight } from '../lib/markdown.js';
import { Icon } from './icons.jsx';
import { t } from '../i18n/index.js';
export const SANDBOXED = new Set(['html', 'svg', 'react']);

export function SandboxFrame({ type, content, title, onError }) {
  const ref = useRef(null);
  const [error, setError] = useState(null);
  const key = useMemo(() => `${type}:${content.length}:${hash(content)}`, [type, content]);

  useEffect(() => {
    setError(null);
    const onMessage = (e) => {
      if (e.source !== ref.current?.contentWindow) return;
      const d = e.data || {};
      if (d.source !== 'rongpt-sandbox') return;
      if (d.kind === 'loaded') {
        ref.current.contentWindow.postMessage({ source: 'rongpt-host', type, content }, '*');
      } else if (d.kind === 'error') {
        setError(d.message);
        onError?.(d.message);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [key, type, content, onError]);

  return (
    <div className="sandbox-wrap">
      <iframe key={key} ref={ref} title={title || t('Artifact preview')} src="/sandbox/frame.html" sandbox="allow-scripts allow-modals"
        referrerPolicy="no-referrer" className="sandbox-frame" />
      {error && (
        <div className="sandbox-error" role="alert"><Icon name="alert" size={14} /><span>{error}</span></div>
      )}
    </div>
  );
}

function hash(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  return h;
}

export function CodeView({ content, language }) {
  const html = useMemo(() => highlight(content || '', language), [content, language]);
  return <pre className="code-view"><code className="hljs" dangerouslySetInnerHTML={{ __html: html }} /></pre>;
}

export default function ArtifactPreview({ type, content, language }) {
  if (!content?.trim()) {
    return <div className="preview-empty">{t('Nothing to preview yet. Add content in the code view.')}</div>;
  }
  if (SANDBOXED.has(type)) return <SandboxFrame type={type} content={content} />;
  if (type === 'markdown') return <div className="preview-doc"><Markdown content={content} /></div>;
  return <CodeView content={content} language={language} />;
}
