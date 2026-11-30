import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { api } from '../lib/api.js';
import { useApp, recentSearches, pushRecentSearch } from '../lib/store.jsx';
import { relativeTime } from '../lib/format.js';
import { Icon } from './icons.jsx';
import { cx, Spinner, useDebounced, useToast } from './ui.jsx';
import { t, tk } from '../i18n/index.js';
export const TYPE_META = {
  chat: { icon: 'chat', label: tk('Chat'), path: (id) => `/chat/${id}` },
  document: { icon: 'doc', label: tk('Document'), path: (id) => `/documents/${id}` },
  project: { icon: 'folder', label: tk('Project'), path: (id) => `/projects/${id}` },
  file: { icon: 'file', label: tk('File'), path: (id) => `/files?open=${id}` },
  table: { icon: 'table', label: tk('Table'), path: (id) => `/tables/${id}` },
  artifact: { icon: 'code', label: tk('Artifact'), path: (id) => `/artifacts/${id}` },
};

export async function createAndOpen(kind, navigate, toast, extra = {}) {
  try {
    if (kind === 'document') {
      const d = await api.post('/api/documents', { title: t('Untitled document'), ...extra });
      navigate(`/documents/${d.id}`);
    } else if (kind === 'table') {
      const t = await api.post('/api/tables', { name: 'Untitled table', ...extra });
      navigate(`/tables/${t.id}`);
    } else if (kind === 'artifact') {
      const a = await api.post('/api/artifacts', { title: t('Untitled artifact'), type: 'html', content: '', ...extra });
      navigate(`/artifacts/${a.id}`);
    }
  } catch (e) {
    toast.error(e);
  }
}

export default function CommandPalette({ open, onClose }) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(false);
  const [index, setIndex] = useState(0);
  const navigate = useNavigate();
  const toast = useToast();
  const { can, settings, updateSettings } = useApp();
  const debounced = useDebounced(q, 180);
  const inputRef = useRef(null);
  const listRef = useRef(null);

  useEffect(() => {
    if (open) {
      setQ('');
      setResults([]);
      setIndex(0);
      setTimeout(() => inputRef.current?.focus(), 10);
    }
  }, [open]);

  useEffect(() => {
    if (!open || !debounced.trim()) {
      setResults([]);
      return undefined;
    }
    const ctrl = new AbortController();
    setLoading(true);
    api.get(`/api/search?q=${encodeURIComponent(debounced)}&limit=6`, { signal: ctrl.signal })
      .then((r) => setResults(r.results))
      .catch(() => {})
      .finally(() => setLoading(false));
    return () => ctrl.abort();
  }, [debounced, open]);

  const commands = useMemo(() => {
    const theme = settings.theme || 'system';
    const list = [
      can('chat.use') && { id: 'new-chat', icon: 'plus', label: t('New chat'), hint: t('Ctrl Shift O'), run: () => navigate('/') },
      can('documents.use') && { id: 'new-doc', icon: 'doc', label: t('New document'), run: () => createAndOpen('document', navigate, toast) },
      can('tables.use') && { id: 'new-table', icon: 'table', label: t('New table'), run: () => createAndOpen('table', navigate, toast) },
      can('artifacts.use') && { id: 'new-artifact', icon: 'code', label: t('New artifact'), run: () => createAndOpen('artifact', navigate, toast) },
      can('projects.use') && { id: 'projects', icon: 'folder', label: t('Go to projects'), run: () => navigate('/projects') },
      can('files.use') && { id: 'files', icon: 'file', label: t('Go to files'), run: () => navigate('/files') },
      { id: 'search', icon: 'search', label: t('Advanced search'), hint: t('Ctrl /'), run: () => navigate(`/search${q ? `?q=${encodeURIComponent(q)}` : ''}`) },
      { id: 'settings', icon: 'settings', label: t('Open settings'), run: () => navigate('/settings') },
      {
        id: 'theme', icon: theme === 'dark' ? 'sun' : 'moon', label: theme === 'dark' ? t('Switch to light theme') : t('Switch to dark theme'),
        run: () => updateSettings({ theme: theme === 'dark' ? 'light' : 'dark' }),
      },
      can('admin.access') && { id: 'admin', icon: 'shield', label: t('Admin dashboard'), run: () => navigate('/admin') },
      can('admin.providers') && { id: 'ai', icon: 'cpu', label: t('Manage AI providers and models'), run: () => navigate('/settings/ai') },
    ].filter(Boolean);
    const term = q.trim().toLowerCase();
    return term ? list.filter((c) => c.label.toLowerCase().includes(term)) : list;
  }, [can, navigate, q, settings.theme, toast, updateSettings]);

  const recents = !q.trim() && settings.search_recent_enabled !== false ? recentSearches() : [];
  const items = [
    ...results.map((r) => ({
      id: `${r.type}:${r.id}`, icon: TYPE_META[r.type].icon, label: r.title, sub: r.snippet, meta: `${t(TYPE_META[r.type].label)} · ${relativeTime(r.updated_at)}`,
      run: () => {
        if (settings.search_recent_enabled !== false) pushRecentSearch(q.trim());
        navigate(TYPE_META[r.type].path(r.id));
      },
    })),
    ...recents.map((s) => ({ id: `recent:${s}`, icon: 'history', label: s, meta: t('Recent search'), keep: true, run: () => setQ(s) })),
    ...commands,
  ];

  useEffect(() => setIndex(0), [debounced, results.length]);
  useEffect(() => {
    listRef.current?.querySelector('.is-selected')?.scrollIntoView({ block: 'nearest' });
  }, [index]);

  if (!open) return null;

  const onKeyDown = (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setIndex((i) => Math.min(items.length - 1, i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setIndex((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const item = items[index];
      if (item) {
        item.run();
        if (!item.keep) onClose();
      }
    } else if (e.key === 'Escape') onClose();
  };

  return createPortal(
    <div className="modal-backdrop palette-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="palette" role="dialog" aria-modal="true" aria-label={t('Command palette')}>
        <div className="palette-input">
          <Icon name="search" size={17} />
          <input ref={inputRef} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onKeyDown}
            placeholder={t('Search chats, documents, files… or type a command')} aria-label={t('Search')} />
          {loading && <Spinner size={14} />}
          <kbd>Esc</kbd>
        </div>
        <div className="palette-list" ref={listRef} role="listbox">
          {items.length === 0 && <div className="palette-empty">{debounced && !loading ? t('No results for "{debounced}".', { debounced }) : t('Type to search.')}</div>}
          {results.length > 0 && <div className="palette-group">{t('Results')}</div>}
          {items.map((item, i) => {
            const firstCommand = i === results.length + recents.length && commands.length > 0;
            const firstRecent = i === results.length && recents.length > 0;
            return (
              <div key={item.id}>
                {firstRecent && <div className="palette-group">{t('Recent searches')}</div>}
                {firstCommand && <div className="palette-group">{t('Commands')}</div>}
                <button type="button" role="option" aria-selected={i === index} className={cx('palette-item', i === index && 'is-selected')}
                  onMouseEnter={() => setIndex(i)} onClick={() => {
                    item.run();
                    if (!item.keep) onClose();
                  }}>
                  <Icon name={item.icon} size={16} />
                  <span className="palette-text">
                    <span className="palette-label">{item.label}</span>
                    {item.sub && <span className="palette-sub">{item.sub}</span>}
                  </span>
                  {item.meta && <span className="palette-meta">{item.meta}</span>}
                  {item.hint && <kbd>{item.hint}</kbd>}
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </div>,
    document.body,
  );
}
