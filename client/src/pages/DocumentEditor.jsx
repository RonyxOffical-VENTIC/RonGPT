import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useEditor, EditorContent, useEditorState } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { TableKit } from '@tiptap/extension-table';
import { CharacterCount, Placeholder } from '@tiptap/extensions';
import TurndownService from 'turndown';
import { Marked } from 'marked';
import DOMPurify from 'dompurify';
import { api, downloadBlob, safeFilename } from '../lib/api.js';
import { useApp } from '../lib/store.jsx';
import { relativeTime } from '../lib/format.js';
import { Icon } from '../components/icons.jsx';
import { Button, ErrorState, IconButton, Menu, Spinner, cx, useDialog, useToast } from '../components/ui.jsx';
import { MoveToProjectDialog } from '../components/ResourceList.jsx';
import AiResultDialog from '../components/AiResultDialog.jsx';

const turndown = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-' });
turndown.addRule('table', {
  filter: 'table',
  replacement: (_content, node) => {
    const rows = [...node.querySelectorAll('tr')].map((tr) => [...tr.children].map((c) => c.textContent.replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim()));
    if (!rows.length) return '';
    const width = Math.max(...rows.map((r) => r.length));
    const pad = (r) => [...r, ...Array(width - r.length).fill('')];
    const lines = [`| ${pad(rows[0]).join(' | ')} |`, `| ${Array(width).fill('---').join(' | ')} |`, ...rows.slice(1).map((r) => `| ${pad(r).join(' | ')} |`)];
    return `\n\n${lines.join('\n')}\n\n`;
  },
});
turndown.addRule('underline', { filter: ['u'], replacement: (c) => `<u>${c}</u>` });
const marked = new Marked({ gfm: true });

const AI_ACTIONS = [
  ['improve', 'Improve writing'], ['rewrite', 'Rewrite'], ['summarize', 'Summarize'], ['expand', 'Expand'],
  ['shorten', 'Shorten'], ['explain', 'Explain'], ['translate', 'Translate…'], ['continue', 'Continue writing'],
];

function Toolbar({ editor, onLink }) {
  const s = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e.isActive('bold'), italic: e.isActive('italic'), underline: e.isActive('underline'), strike: e.isActive('strike'),
      bullet: e.isActive('bulletList'), ordered: e.isActive('orderedList'), quote: e.isActive('blockquote'), code: e.isActive('codeBlock'),
      link: e.isActive('link'), table: e.isActive('table'),
      heading: [1, 2, 3].find((l) => e.isActive('heading', { level: l })) || 0,
      canUndo: e.can().undo(), canRedo: e.can().redo(),
    }),
  });
  const chain = () => editor.chain().focus();
  const B = ({ icon, label, active, onClick, disabled }) => (
    <button type="button" className={cx('tb-btn', active && 'is-active')} aria-label={label} title={label} aria-pressed={active} onClick={onClick} disabled={disabled}>
      <Icon name={icon} size={16} />
    </button>
  );
  return (
    <div className="editor-toolbar" role="toolbar" aria-label="Formatting">
      <B icon="undo" label="Undo (Ctrl+Z)" onClick={() => chain().undo().run()} disabled={!s.canUndo} />
      <B icon="redo" label="Redo (Ctrl+Shift+Z)" onClick={() => chain().redo().run()} disabled={!s.canRedo} />
      <span className="tb-sep" />
      <select className="tb-select" aria-label="Text style" value={s.heading}
        onChange={(e) => {
          const l = Number(e.target.value);
          if (l) chain().toggleHeading({ level: l }).run();
          else chain().setParagraph().run();
        }}>
        <option value={0}>Paragraph</option><option value={1}>Heading 1</option><option value={2}>Heading 2</option><option value={3}>Heading 3</option>
      </select>
      <span className="tb-sep" />
      <B icon="bold" label="Bold (Ctrl+B)" active={s.bold} onClick={() => chain().toggleBold().run()} />
      <B icon="italic" label="Italic (Ctrl+I)" active={s.italic} onClick={() => chain().toggleItalic().run()} />
      <B icon="underline" label="Underline (Ctrl+U)" active={s.underline} onClick={() => chain().toggleUnderline().run()} />
      <B icon="strike" label="Strikethrough" active={s.strike} onClick={() => chain().toggleStrike().run()} />
      <span className="tb-sep" />
      <B icon="list" label="Bulleted list" active={s.bullet} onClick={() => chain().toggleBulletList().run()} />
      <B icon="listOrdered" label="Numbered list" active={s.ordered} onClick={() => chain().toggleOrderedList().run()} />
      <B icon="quote" label="Quote" active={s.quote} onClick={() => chain().toggleBlockquote().run()} />
      <B icon="code" label="Code block" active={s.code} onClick={() => chain().toggleCodeBlock().run()} />
      <B icon="link" label="Link (Ctrl+K)" active={s.link} onClick={onLink} />
      <span className="tb-sep" />
      <Menu trigger={<button type="button" className={cx('tb-btn', s.table && 'is-active')} aria-label="Table" title="Table"><Icon name="table" size={16} /></button>}
        items={s.table ? [
          { label: 'Add row above', onClick: () => chain().addRowBefore().run() },
          { label: 'Add row below', onClick: () => chain().addRowAfter().run() },
          { label: 'Add column left', onClick: () => chain().addColumnBefore().run() },
          { label: 'Add column right', onClick: () => chain().addColumnAfter().run() },
          { label: 'Toggle header row', onClick: () => chain().toggleHeaderRow().run() },
          '-',
          { label: 'Delete row', onClick: () => chain().deleteRow().run() },
          { label: 'Delete column', onClick: () => chain().deleteColumn().run() },
          { label: 'Delete table', danger: true, onClick: () => chain().deleteTable().run() },
        ] : [
          { label: 'Insert 3 × 3 table', icon: 'table', onClick: () => chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() },
          { label: 'Insert 5 × 4 table', icon: 'table', onClick: () => chain().insertTable({ rows: 5, cols: 4, withHeaderRow: true }).run() },
        ]} />
      <B icon="minus" label="Divider" onClick={() => chain().setHorizontalRule().run()} />
      <B icon="close" label="Clear formatting" onClick={() => chain().unsetAllMarks().clearNodes().run()} />
    </div>
  );
}

export default function DocumentEditor() {
  const { id } = useParams();
  const navigate = useNavigate();
  const toast = useToast();
  const dialog = useDialog();
  const { settings, aiConfigured } = useApp();
  const [doc, setDoc] = useState(null);
  const [error, setError] = useState(null);
  const [title, setTitle] = useState('');
  const [status, setStatus] = useState('saved');
  const [savedAt, setSavedAt] = useState(null);
  const [outlineOpen, setOutlineOpen] = useState(() => window.innerWidth > 1100);
  const [focus, setFocus] = useState(false);
  const [moving, setMoving] = useState(false);
  const [aiRequest, setAiRequest] = useState(null);
  const [, setTick] = useState(0);
  const dirty = useRef(false);
  const saveTimer = useRef(null);
  const importRef = useRef(null);
  const titleRef = useRef('');

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ link: { openOnClick: false, autolink: true, HTMLAttributes: { rel: 'noopener noreferrer', target: '_blank' } } }),
      TableKit.configure({ table: { resizable: true } }),
      CharacterCount,
      Placeholder.configure({ placeholder: 'Start writing…' }),
    ],
    editorProps: { attributes: { class: 'prose', spellcheck: settings.editor_spellcheck !== false ? 'true' : 'false' } },
    onUpdate: () => {
      dirty.current = true;
      setStatus('unsaved');
      scheduleSave();
    },
  }, []);

  const save = useCallback(async () => {
    if (!editor || !doc) return;
    clearTimeout(saveTimer.current);
    if (!dirty.current) return;
    dirty.current = false;
    setStatus('saving');
    try {
      const r = await api.patch(`/api/documents/${id}`, {
        title: titleRef.current, content: editor.getHTML(), plain_text: editor.getText(),
      });
      setSavedAt(r.updated_at);
      setStatus(dirty.current ? 'unsaved' : 'saved');
    } catch (e) {
      dirty.current = true;
      setStatus('error');
      toast.error(`Could not save: ${e.message}`);
    }
  }, [editor, doc, id, toast]);

  const saveRef = useRef(save);
  saveRef.current = save;
  function scheduleSave() {
    if (settings.editor_autosave === false) return;
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => saveRef.current(), Number(settings.editor_autosave_delay) || 1200);
  }

  useEffect(() => {
    let cancel = false;
    api.get(`/api/documents/${id}`).then((d) => {
      if (cancel) return;
      setDoc(d);
      setTitle(d.title);
      titleRef.current = d.title;
      setSavedAt(d.updated_at);
    }).catch(setError);
    return () => { cancel = true; };
  }, [id]);

  useEffect(() => {
    if (editor && doc && !editor.isDestroyed) {
      editor.commands.setContent(doc.content || '', { emitUpdate: false });
      dirty.current = false;
      setStatus('saved');
    }
  }, [editor, doc?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        dirty.current = true;
        saveRef.current();
      }
    };
    const beforeUnload = (e) => {
      if (dirty.current) e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('beforeunload', beforeUnload);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('beforeunload', beforeUnload);
      if (dirty.current) saveRef.current();
    };
  }, []);

  useEffect(() => {
    document.body.classList.toggle('focus-mode', focus);
    return () => document.body.classList.remove('focus-mode');
  }, [focus]);

  useEffect(() => {
    const t = setInterval(() => setTick((x) => x + 1), 30000);
    return () => clearInterval(t);
  }, []);

  const outline = useEditorState({
    editor,
    selector: ({ editor: e }) => {
      if (!e) return [];
      const items = [];
      e.state.doc.descendants((node, pos) => {
        if (node.type.name === 'heading') items.push({ level: node.attrs.level, text: node.textContent, pos });
      });
      return items;
    },
  }) || [];

  const counts = useEditorState({
    editor,
    selector: ({ editor: e }) => {
      // Storage is populated once the extension initializes; fall back to the raw text before that.
      const cc = e?.storage?.characterCount;
      if (cc?.words) return { words: cc.words(), chars: cc.characters() };
      const text = e?.state?.doc?.textContent || '';
      return { words: (text.match(/\S+/g) || []).length, chars: text.length };
    },
  }) || { words: 0, chars: 0 };

  const setLink = async () => {
    const prev = editor.getAttributes('link').href || '';
    const url = await dialog.prompt({ title: prev ? 'Edit link' : 'Insert link', label: 'URL', defaultValue: prev, placeholder: 'https://', required: false });
    if (url == null) return;
    if (!url.trim()) return editor.chain().focus().extendMarkRange('link').unsetLink().run();
    const safe = /^(https?:|mailto:)/i.test(url.trim()) ? url.trim() : `https://${url.trim()}`;
    editor.chain().focus().extendMarkRange('link').setLink({ href: safe }).run();
  };

  useEffect(() => {
    if (!editor) return undefined;
    const handler = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && editor.isFocused) {
        e.preventDefault();
        e.stopPropagation();
        setLink();
      }
    };
    window.addEventListener('keydown', handler, true);
    return () => window.removeEventListener('keydown', handler, true);
  }, [editor]); // eslint-disable-line react-hooks/exhaustive-deps

  const exportAs = (format) => {
    const name = safeFilename(title, 'document');
    if (format === 'md') downloadBlob(`# ${title}\n\n${turndown.turndown(editor.getHTML())}`, `${name}.md`, 'text/markdown');
    if (format === 'txt') downloadBlob(`${title}\n\n${editor.getText()}`, `${name}.txt`);
    if (format === 'html') {
      const html = `<!doctype html><html><head><meta charset="utf-8"><title>${title.replace(/</g, '&lt;')}</title>
<style>body{font-family:Georgia,serif;max-width:720px;margin:48px auto;padding:0 16px;line-height:1.65;color:#222}table{border-collapse:collapse}td,th{border:1px solid #ccc;padding:6px 10px}pre{background:#f5f5f2;padding:12px;overflow:auto}blockquote{border-left:3px solid #ccc;margin:0;padding-left:16px;color:#555}</style></head>
<body><h1>${title.replace(/</g, '&lt;')}</h1>${editor.getHTML()}</body></html>`;
      downloadBlob(html, `${name}.html`, 'text/html');
    }
    if (format === 'print') window.print();
  };

  const importFile = async (file) => {
    const text = await file.text();
    let html;
    if (/\.(md|markdown)$/i.test(file.name)) html = marked.parse(text);
    else if (/\.html?$/i.test(file.name)) html = text;
    else html = text.split(/\n{2,}/).map((p) => `<p>${p.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\n/g, '<br>')}</p>`).join('');
    const clean = DOMPurify.sanitize(html, { FORBID_TAGS: ['style', 'script', 'iframe', 'form'] });
    const replace = editor.isEmpty || await dialog.confirm({
      title: 'Import document', message: `Replace the current content with "${file.name}"? Choose Cancel to append it instead.`, confirmLabel: 'Replace',
    });
    if (replace) editor.commands.setContent(clean, { emitUpdate: true });
    else editor.chain().focus('end').insertContent(clean).run();
    toast.success(`Imported ${file.name}.`);
  };

  const runAi = async (task, label) => {
    const { from, to, empty } = editor.state.selection;
    const text = empty ? editor.getText() : editor.state.doc.textBetween(from, to, '\n\n');
    if (!text.trim()) return toast.info('Write or select some text first.');
    let language;
    if (task === 'translate') {
      language = await dialog.prompt({ title: 'Translate', label: 'Target language', placeholder: 'e.g. German', defaultValue: '' });
      if (!language) return;
    }
    setAiRequest({
      title: `${label.replace('…', '')}${empty ? ' · whole document' : ' · selection'}`,
      payload: { scope: 'document', task, text, language },
      range: empty ? null : { from, to },
    });
  };

  const applyAi = (mode) => (text) => {
    const html = DOMPurify.sanitize(marked.parse(text));
    const range = aiRequest?.range;
    if (mode === 'replace' && range) editor.chain().focus().insertContentAt(range, html).run();
    else if (mode === 'replace') editor.commands.setContent(html, { emitUpdate: true });
    else editor.chain().focus(range ? range.to : 'end').insertContent(html).run();
  };

  const remove = async () => {
    if (!await dialog.confirm({ title: 'Delete document?', message: `"${title}" will be permanently deleted.`, confirmLabel: 'Delete', danger: true })) return;
    dirty.current = false;
    await api.del(`/api/documents/${id}`);
    toast.success('Document deleted.');
    navigate('/documents');
  };

  const statusLabel = useMemo(() => ({
    saved: savedAt ? `Saved ${relativeTime(savedAt)}` : 'Saved', saving: 'Saving…', unsaved: settings.editor_autosave === false ? 'Unsaved changes · Ctrl+S' : 'Unsaved changes', error: 'Save failed',
  }[status]), [status, savedAt, settings.editor_autosave]);

  if (error) return <div className="page"><ErrorState error={error} /></div>;
  if (!doc || !editor) return <div className="page-loading"><Spinner /></div>;

  return (
    <div className={cx('doc-editor', `width-${settings.editor_width || 'normal'}`, `font-${settings.editor_font || 'serif'}`, focus && 'is-focus')}>
      <header className="doc-header">
        <div className="doc-header-left">
          <IconButton icon="arrowLeft" label="Back to documents" onClick={() => navigate(doc.project_id ? `/projects/${doc.project_id}/documents` : '/documents')} />
          {doc.project_name && <Link to={`/projects/${doc.project_id}`} className="crumb"><Icon name="folder" size={13} />{doc.project_name}</Link>}
          <span className={cx('save-status', `is-${status}`)}>{statusLabel}</span>
        </div>
        <div className="doc-header-right">
          <Menu align="end" trigger={<Button size="sm" icon="sparkle" variant={aiConfigured ? 'secondary' : 'ghost'}>AI</Button>}
            items={aiConfigured
              ? AI_ACTIONS.map(([task, label]) => ({ label, onClick: () => runAi(task, label) }))
              : [{ label: 'Requires an AI provider', icon: 'info', disabled: true }, ...AI_ACTIONS.map(([, label]) => ({ label, disabled: true }))]} />
          <IconButton icon="list" label="Toggle outline" active={outlineOpen} onClick={() => setOutlineOpen((o) => !o)} />
          <IconButton icon="maximize" label={focus ? 'Exit focus mode' : 'Focus mode'} active={focus} onClick={() => setFocus((f) => !f)} />
          <Menu align="end" trigger={<IconButton icon="dots" label="Document actions" />} items={[
            { label: 'Save now', icon: 'check', hint: 'Ctrl S', onClick: () => { dirty.current = true; save(); } },
            {
              label: `Export (${{ markdown: 'Markdown', html: 'HTML', txt: 'text' }[settings.export_format] || 'Markdown'})`, icon: 'download',
              onClick: () => exportAs({ markdown: 'md', html: 'html', txt: 'txt' }[settings.export_format] || 'md'),
            },
            '-',
            { label: 'Export Markdown', icon: 'download', onClick: () => exportAs('md') },
            { label: 'Export HTML', icon: 'download', onClick: () => exportAs('html') },
            { label: 'Export plain text', icon: 'download', onClick: () => exportAs('txt') },
            { label: 'Print / Save as PDF', icon: 'download', onClick: () => exportAs('print') },
            { label: 'Import file…', icon: 'upload', onClick: () => importRef.current?.click() },
            '-',
            { label: 'Copy as Markdown', icon: 'copy', onClick: () => navigator.clipboard.writeText(turndown.turndown(editor.getHTML())).then(() => toast.success('Copied.')) },
            { label: 'Move to project', icon: 'folder', onClick: () => setMoving(true) },
            { label: 'Delete', icon: 'trash', danger: true, onClick: remove },
          ]} />
          <input ref={importRef} type="file" hidden accept=".md,.markdown,.txt,.html,.htm" onChange={(e) => {
            if (e.target.files[0]) importFile(e.target.files[0]);
            e.target.value = '';
          }} />
        </div>
      </header>
      <Toolbar editor={editor} onLink={setLink} />
      <div className="doc-body">
        <div className="doc-scroll">
          <div className="doc-page">
            <input className="doc-title" value={title} placeholder="Untitled document" aria-label="Document title" maxLength={200}
              onChange={(e) => {
                setTitle(e.target.value);
                titleRef.current = e.target.value;
                dirty.current = true;
                setStatus('unsaved');
                scheduleSave();
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  editor.commands.focus('start');
                }
              }} />
            <EditorContent editor={editor} />
          </div>
        </div>
        {outlineOpen && (
          <aside className="doc-outline" aria-label="Outline">
            <h4>Outline</h4>
            {outline.length === 0 && <p className="muted small">Headings appear here.</p>}
            {outline.map((h, i) => (
              <button key={i} type="button" className={`outline-item lvl-${h.level}`} onClick={() => {
                editor.chain().focus().setTextSelection(h.pos + 1).run();
                const dom = editor.view.nodeDOM(h.pos);
                dom?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
              }}>{h.text || 'Untitled heading'}</button>
            ))}
            <div className="doc-stats">
              <div><span>Words</span><strong>{counts.words.toLocaleString()}</strong></div>
              <div><span>Characters</span><strong>{counts.chars.toLocaleString()}</strong></div>
              <div><span>Reading time</span><strong>{Math.max(1, Math.round(counts.words / 230))} min</strong></div>
            </div>
          </aside>
        )}
      </div>
      <footer className="doc-footer">
        <span>{counts.words.toLocaleString()} words</span><span>{counts.chars.toLocaleString()} characters</span>
      </footer>
      <MoveToProjectDialog open={moving} currentProjectId={doc.project_id} onClose={() => setMoving(false)} onMove={async (pid) => {
        setMoving(false);
        try {
          await api.patch(`/api/documents/${id}`, { project_id: pid });
          const d = await api.get(`/api/documents/${id}`);
          setDoc((cur) => ({ ...cur, project_id: d.project_id, project_name: d.project_name }));
          toast.success(pid ? 'Moved to project.' : 'Removed from project.');
        } catch (e) {
          toast.error(e);
        }
      }} />
      <AiResultDialog request={aiRequest} onClose={() => setAiRequest(null)} actions={[
        { label: 'Insert below', onClick: applyAi('insert') },
        { label: aiRequest?.range ? 'Replace selection' : 'Replace document', primary: true, onClick: applyAi('replace') },
      ]} />
    </div>
  );
}
