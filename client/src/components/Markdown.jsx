import { memo, useEffect, useMemo, useRef } from 'react';
import { renderMarkdown, artifactTypeForLang } from '../lib/markdown.js';

const ARTIFACT_LANGS = new Set(['html', 'htm', 'svg', 'jsx', 'tsx']);

// Renders sanitized Markdown and enhances code blocks with copy / open actions.
function MarkdownImpl({ content, onOpenCode, className = '' }) {
  const ref = useRef(null);
  const html = useMemo(() => renderMarkdown(content), [content]);

  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    root.querySelectorAll('.code-block').forEach((block) => {
      const actions = block.querySelector('.code-actions');
      if (!actions || actions.childElementCount) return;
      const code = block.querySelector('code')?.textContent || '';
      const lang = block.dataset.lang || '';
      const copy = document.createElement('button');
      copy.type = 'button';
      copy.className = 'code-btn';
      copy.textContent = 'Copy';
      copy.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(code);
          copy.textContent = 'Copied';
        } catch {
          copy.textContent = 'Copy failed';
        }
        setTimeout(() => { copy.textContent = 'Copy'; }, 1400);
      });
      actions.appendChild(copy);
      if (onOpenCode && (ARTIFACT_LANGS.has(lang) || artifactTypeForLang(lang, code) === 'react' || code.length > 400)) {
        const open = document.createElement('button');
        open.type = 'button';
        open.className = 'code-btn';
        open.textContent = ['html', 'htm', 'svg', 'jsx', 'tsx'].includes(lang) || artifactTypeForLang(lang, code) === 'react' ? 'Preview' : 'Open';
        open.addEventListener('click', () => onOpenCode({ lang, code }));
        actions.appendChild(open);
      }
    });
  }, [html, onOpenCode]);

  return <div ref={ref} className={`markdown ${className}`} dangerouslySetInnerHTML={{ __html: html }} />;
}

export default memo(MarkdownImpl);
