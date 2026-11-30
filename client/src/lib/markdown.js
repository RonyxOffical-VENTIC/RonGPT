// Markdown → sanitized HTML with syntax highlighting and KaTeX math.
import { Marked } from 'marked';
import markedKatex from 'marked-katex-extension';
import DOMPurify from 'dompurify';
import hljs from 'highlight.js/lib/common';

const marked = new Marked({ gfm: true, breaks: false });
marked.use(markedKatex({ throwOnError: false, nonStandard: true, output: 'html' }));

function escapeHtml(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function highlight(code, lang) {
  try {
    if (lang && hljs.getLanguage(lang)) return hljs.highlight(code, { language: lang, ignoreIllegals: true }).value;
    return hljs.highlightAuto(code).value;
  } catch {
    return escapeHtml(code);
  }
}

let blockId = 0;
marked.use({
  renderer: {
    code({ text, lang }) {
      const language = (lang || '').split(/\s+/)[0].toLowerCase();
      const id = `cb${++blockId}`;
      const label = language || 'text';
      return `<div class="code-block" data-code-id="${id}" data-lang="${escapeHtml(label)}">`
        + `<div class="code-head"><span>${escapeHtml(label)}</span><span class="code-actions"></span></div>`
        + `<pre><code class="hljs">${highlight(text, language)}</code></pre></div>`;
    },
    link({ href, title, tokens }) {
      const text = this.parser.parseInline(tokens);
      return `<a href="${escapeHtml(href || '')}" target="_blank" rel="noopener noreferrer"${title ? ` title="${escapeHtml(title)}"` : ''}>${text}</a>`;
    },
    table(token) {
      const html = marked.Renderer.prototype.table.call(this, token);
      return `<div class="table-wrap">${html}</div>`;
    },
  },
});

DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A') {
    node.setAttribute('target', '_blank');
    node.setAttribute('rel', 'noopener noreferrer');
  }
});

export function renderMarkdown(src) {
  const html = marked.parse(String(src || ''));
  return DOMPurify.sanitize(html, {
    ADD_ATTR: ['data-code-id', 'data-lang', 'target', 'aria-hidden'],
    FORBID_TAGS: ['style', 'iframe', 'form', 'input', 'script'],
  });
}

// Extracts fenced code blocks — used to offer "Open as artifact".
export function extractCodeBlocks(src) {
  const out = [];
  const re = /```([\w+-]*)[^\n]*\n([\s\S]*?)```/g;
  let m;
  while ((m = re.exec(String(src || '')))) out.push({ lang: (m[1] || '').toLowerCase(), code: m[2] });
  return out;
}

export function artifactTypeForLang(lang, code = '') {
  if (['html', 'htm'].includes(lang)) return 'html';
  if (lang === 'svg' || (lang === 'xml' && code.trim().startsWith('<svg'))) return 'svg';
  if (['jsx', 'tsx'].includes(lang) || (['js', 'javascript', 'ts', 'typescript'].includes(lang) && /export\s+default/.test(code) && /return\s*\(\s*</.test(code))) return 'react';
  if (['md', 'markdown'].includes(lang)) return 'markdown';
  return 'code';
}
