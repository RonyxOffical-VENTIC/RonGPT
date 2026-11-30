import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../lib/api.js';
import { useApp, recentSearches, pushRecentSearch, clearRecentSearches } from '../lib/store.jsx';
import { relativeTime } from '../lib/format.js';
import { Icon } from '../components/icons.jsx';
import { EmptyState, ErrorState, PageHeader, SearchInput, SkeletonList, cx, useDebounced } from '../components/ui.jsx';
import { TYPE_META } from '../components/CommandPalette.jsx';
import { t, tk } from '../i18n/index.js';
const FILTERS = [
  ['all', tk('All')], ['chats', tk('Chats')], ['documents', tk('Documents')], ['projects', tk('Projects')], ['files', tk('Files')], ['tables', tk('Tables')], ['artifacts', tk('Artifacts')],
];

function highlight(text, q) {
  if (!q || !text) return text;
  const i = text.toLowerCase().indexOf(q.toLowerCase());
  if (i < 0) return text;
  return <>{text.slice(0, i)}<mark>{text.slice(i, i + q.length)}</mark>{text.slice(i + q.length)}</>;
}

export default function SearchPage() {
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(params.get('q') || '');
  const [filter, setFilter] = useState(params.get('type') || 'all');
  const [results, setResults] = useState(null);
  const [error, setError] = useState(null);
  const [recent, setRecent] = useState(recentSearches());
  const { settings } = useApp();
  const debounced = useDebounced(q.trim(), 220);
  const inputRef = useRef(null);

  useEffect(() => {
    setParams((p) => {
      const n = new URLSearchParams(p);
      if (debounced) n.set('q', debounced); else n.delete('q');
      if (filter !== 'all') n.set('type', filter); else n.delete('type');
      return n;
    }, { replace: true });
    if (!debounced) {
      setResults(null);
      return undefined;
    }
    const ctrl = new AbortController();
    setError(null);
    setResults(null);
    const types = filter === 'all' ? '' : `&types=${filter}`;
    api.get(`/api/search?q=${encodeURIComponent(debounced)}&limit=25${types}`, { signal: ctrl.signal })
      .then((r) => {
        setResults(r.results);
        if (settings.search_recent_enabled !== false) {
          pushRecentSearch(debounced);
          setRecent(recentSearches());
        }
      })
      .catch((e) => e.name !== 'AbortError' && setError(e));
    return () => ctrl.abort();
  }, [debounced, filter]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="page">
      <div className="page-inner narrow">
        <PageHeader title={t('Search')} description={t('Search across chats, documents, projects, files, tables and artifacts.')} />
        <div className="search-big"><SearchInput value={q} onChange={setQ} placeholder={t('Search everything')} autoFocus inputRef={inputRef} /></div>
        <div className="filter-chips" role="group" aria-label={t('Result type')}>
          {FILTERS.map(([v, l]) => (
            <button key={v} type="button" className={cx('chip-btn', filter === v && 'is-active')} aria-pressed={filter === v} onClick={() => setFilter(v)}>{t(l)}</button>
          ))}
        </div>
        {!debounced && recent.length > 0 && settings.search_recent_enabled !== false && (
          <div className="recent-searches">
            <div className="row-between"><h3>{t('Recent searches')}</h3><button type="button" className="subtle-link" onClick={() => { clearRecentSearches(); setRecent([]); }}>{t('Clear')}</button></div>
            {recent.map((r) => <button key={r} type="button" className="recent-search" onClick={() => setQ(r)}><Icon name="history" size={14} />{r}</button>)}
          </div>
        )}
        {!debounced && !recent.length && <p className="muted center-text">{t('Tip: press Ctrl+K anywhere for quick search and commands.')}</p>}
        {error && <ErrorState error={error} />}
        {debounced && !results && !error && <SkeletonList rows={5} />}
        {results && results.length === 0 && <EmptyState icon="search" title={t('No results for "{debounced}"', { debounced })}>{t('Try a different term or filter.')}</EmptyState>}
        {results && results.length > 0 && (
          <ul className="search-results">
            {results.map((r) => (
              <li key={`${r.type}:${r.id}`}>
                <Link to={TYPE_META[r.type].path(r.id)} className="search-result">
                  <span className="resource-icon"><Icon name={TYPE_META[r.type].icon} size={16} /></span>
                  <span className="resource-main">
                    <span className="resource-title">{highlight(r.title, debounced)}</span>
                    {r.snippet && <span className="search-snippet">{highlight(r.snippet, debounced)}</span>}
                  </span>
                  <span className="resource-time">{t(TYPE_META[r.type].label)}{r.archived ? t(' · archived') : ''}<br />{relativeTime(r.updated_at)}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
