import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, downloadBlob, safeFilename } from '../lib/api.js';
import { useApp } from '../lib/store.jsx';
import { parseDelimited, detectDelimiter, tableToCsv, toDelimited } from '../lib/csv.js';
import { relativeTime } from '../lib/format.js';
import { Icon } from '../components/icons.jsx';
import {
  Button, ErrorState, IconButton, Menu, Modal, Select, Spinner, cx, useDialog, useToast, SearchInput,
} from '../components/ui.jsx';
import { MoveToProjectDialog } from '../components/ResourceList.jsx';
import AiResultDialog from '../components/AiResultDialog.jsx';
import { t } from '../i18n/index.js';
const ROW_H = 34;
const OVERSCAN = 12;
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

function compare(a, b, type) {
  if (type === 'number') {
    const x = parseFloat(a);
    const y = parseFloat(b);
    if (Number.isNaN(x) && Number.isNaN(y)) return 0;
    if (Number.isNaN(x)) return 1;
    if (Number.isNaN(y)) return -1;
    return x - y;
  }
  if (type === 'date') return (Date.parse(a) || 0) - (Date.parse(b) || 0);
  return String(a ?? '').localeCompare(String(b ?? ''), undefined, { numeric: true, sensitivity: 'base' });
}

export default function TableEditor() {
  const { id } = useParams();
  const navigate = useNavigate();
  const toast = useToast();
  const dialog = useDialog();
  const { aiConfigured } = useApp();
  const [meta, setMeta] = useState(null);
  const [columns, setColumns] = useState([]);
  const [rows, setRows] = useState([]);
  const [error, setError] = useState(null);
  const [status, setStatus] = useState('saved');
  const [savedAt, setSavedAt] = useState(null);
  const [search, setSearch] = useState('');
  const [filters, setFilters] = useState({});
  const [showFilters, setShowFilters] = useState(false);
  const [sel, setSel] = useState({ ar: 0, ac: 0, fr: 0, fc: 0 });
  const [editing, setEditing] = useState(null);
  const [editValue, setEditValue] = useState('');
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportH, setViewportH] = useState(600);
  const [moving, setMoving] = useState(false);
  const [importState, setImportState] = useState(null);
  const [aiRequest, setAiRequest] = useState(null);
  const history = useRef({ past: [], future: [] });
  const saveTimer = useRef(null);
  const gridRef = useRef(null);
  const fileRef = useRef(null);
  const dragging = useRef(false);
  const dataRef = useRef({ columns, rows });
  dataRef.current = { columns, rows };

  useEffect(() => {
    api.get(`/api/tables/${id}`).then((t) => {
      setMeta({ name: t.name, description: t.description, project_id: t.project_id, project_name: t.project_name });
      setColumns(t.columns);
      setRows(t.rows);
      setSavedAt(t.updated_at);
    }).catch(setError);
  }, [id]);

  const persist = useCallback(async (patch = {}) => {
    setStatus('saving');
    try {
      const r = await api.put(`/api/tables/${id}`, { columns: dataRef.current.columns, rows: dataRef.current.rows, ...patch });
      setSavedAt(r.updated_at);
      setStatus('saved');
    } catch (e) {
      setStatus('error');
      toast.error(t('Could not save: {v0}', { v0: e.message }));
    }
  }, [id, toast]);

  const scheduleSave = () => {
    setStatus('unsaved');
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => persist(), 900);
  };
  useEffect(() => () => {
    clearTimeout(saveTimer.current);
  }, []);

  // All data mutations go through commit() so they can be undone.
  const commit = (nextColumns, nextRows) => {
    history.current.past.push({ columns: dataRef.current.columns, rows: dataRef.current.rows });
    if (history.current.past.length > 60) history.current.past.shift();
    history.current.future = [];
    if (nextColumns) setColumns(nextColumns);
    if (nextRows) setRows(nextRows);
    dataRef.current = { columns: nextColumns || dataRef.current.columns, rows: nextRows || dataRef.current.rows };
    scheduleSave();
  };
  const undo = () => {
    const prev = history.current.past.pop();
    if (!prev) return;
    history.current.future.push({ columns, rows });
    setColumns(prev.columns);
    setRows(prev.rows);
    dataRef.current = prev;
    scheduleSave();
  };
  const redo = () => {
    const next = history.current.future.pop();
    if (!next) return;
    history.current.past.push({ columns, rows });
    setColumns(next.columns);
    setRows(next.rows);
    dataRef.current = next;
    scheduleSave();
  };

  // View: search + per-column filters (non-destructive).
  const view = useMemo(() => {
    const q = search.trim().toLowerCase();
    const active = Object.entries(filters).filter(([, v]) => v.trim());
    const out = [];
    rows.forEach((r, i) => {
      if (q && !columns.some((c) => String(r[c.id] ?? '').toLowerCase().includes(q))) return;
      for (const [cid, v] of active) if (!String(r[cid] ?? '').toLowerCase().includes(v.toLowerCase())) return;
      out.push(i);
    });
    return out;
  }, [rows, columns, search, filters]);

  const range = {
    r1: Math.min(sel.ar, sel.fr), r2: Math.max(sel.ar, sel.fr), c1: Math.min(sel.ac, sel.fc), c2: Math.max(sel.ac, sel.fc),
  };
  const inRange = (r, c) => r >= range.r1 && r <= range.r2 && c >= range.c1 && c <= range.c2;

  const setCell = (viewRow, colIdx, value) => {
    const ri = view[viewRow];
    const col = columns[colIdx];
    if (ri == null || !col || rows[ri][col.id] === value) return;
    const next = rows.slice();
    next[ri] = { ...next[ri], [col.id]: value };
    commit(null, next);
  };

  const startEdit = (r, c, initial) => {
    if (!columns[c] || view[r] == null) return;
    setEditing({ r, c });
    setEditValue(initial ?? String(rows[view[r]][columns[c].id] ?? ''));
  };
  const finishEdit = (move) => {
    if (!editing) return;
    setCell(editing.r, editing.c, editValue);
    const { r, c } = editing;
    setEditing(null);
    if (move === 'down') select(Math.min(view.length - 1, r + 1), c);
    if (move === 'right') select(r, Math.min(columns.length - 1, c + 1));
    gridRef.current?.focus();
  };

  const select = (r, c, extend) => {
    setSel((s) => (extend ? { ...s, fr: r, fc: c } : { ar: r, ac: c, fr: r, fc: c }));
    const el = gridRef.current;
    if (el) {
      const top = r * ROW_H;
      if (top < el.scrollTop) el.scrollTop = top;
      else if (top + ROW_H * 2 > el.scrollTop + el.clientHeight) el.scrollTop = top + ROW_H * 2 - el.clientHeight;
    }
  };

  const copySelection = async (cut) => {
    const matrix = [];
    for (let r = range.r1; r <= range.r2; r++) {
      const row = rows[view[r]];
      if (!row) continue;
      matrix.push(columns.slice(range.c1, range.c2 + 1).map((c) => row[c.id] ?? ''));
    }
    try {
      await navigator.clipboard.writeText(toDelimited(matrix, '\t'));
      if (cut) clearSelection();
      toast.info(cut ? t('Cut {n} cell(s).', { n: matrix.length * (range.c2 - range.c1 + 1) }) : t('Copied {n} cell(s).', { n: matrix.length * (range.c2 - range.c1 + 1) }));
    } catch {
      toast.error(t('Clipboard access was denied by the browser.'));
    }
  };

  const clearSelection = () => {
    const next = rows.slice();
    for (let r = range.r1; r <= range.r2; r++) {
      const ri = view[r];
      if (ri == null) continue;
      const row = { ...next[ri] };
      for (let c = range.c1; c <= range.c2; c++) row[columns[c].id] = '';
      next[ri] = row;
    }
    commit(null, next);
  };

  const pasteText = (text) => {
    const matrix = parseDelimited(text.replace(/\r?\n$/, ''), text.includes('\t') ? '\t' : detectDelimiter(text));
    if (!matrix.length) return;
    let nextCols = columns.slice();
    const needCols = range.c1 + Math.max(...matrix.map((r) => r.length)) - nextCols.length;
    for (let i = 0; i < needCols; i++) nextCols.push({ id: uid(), name: t('Column {n}', { n: nextCols.length + 1 }), type: 'text', width: 180 });
    const next = rows.slice();
    matrix.forEach((vals, dr) => {
      const vr = range.r1 + dr;
      let ri = view[vr];
      if (ri == null) {
        next.push({ _id: uid() });
        ri = next.length - 1;
      }
      const row = { ...next[ri] };
      vals.forEach((v, dc) => { row[nextCols[range.c1 + dc].id] = v; });
      next[ri] = row;
    });
    commit(nextCols, next);
    toast.info(t('Pasted {v0} row(s).', { v0: matrix.length }));
  };

  const onGridKey = (e) => {
    if (editing) return;
    const mod = e.ctrlKey || e.metaKey;
    const { fr, fc } = sel;
    const maxR = view.length - 1;
    const maxC = columns.length - 1;
    if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
    if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); return; }
    if (mod && e.key.toLowerCase() === 'c') { e.preventDefault(); copySelection(false); return; }
    if (mod && e.key.toLowerCase() === 'x') { e.preventDefault(); copySelection(true); return; }
    if (mod && e.key.toLowerCase() === 'a') { e.preventDefault(); setSel({ ar: 0, ac: 0, fr: maxR, fc: maxC }); return; }
    const moves = { ArrowDown: [1, 0], ArrowUp: [-1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
    if (moves[e.key]) {
      e.preventDefault();
      const [dr, dc] = moves[e.key];
      const r = Math.max(0, Math.min(maxR, (e.shiftKey ? fr : sel.ar) + dr));
      const c = Math.max(0, Math.min(maxC, (e.shiftKey ? fc : sel.ac) + dc));
      if (e.shiftKey) select(Math.max(0, Math.min(maxR, fr + dr)), Math.max(0, Math.min(maxC, fc + dc)), true);
      else select(r, c);
      return;
    }
    if (e.key === 'Tab') { e.preventDefault(); select(sel.ar, Math.max(0, Math.min(maxC, sel.ac + (e.shiftKey ? -1 : 1)))); return; }
    if (e.key === 'Enter' || e.key === 'F2') { e.preventDefault(); startEdit(sel.ar, sel.ac); return; }
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); clearSelection(); return; }
    if (e.key.length === 1 && !mod && !e.altKey) { e.preventDefault(); startEdit(sel.ar, sel.ac, e.key); }
  };

  useEffect(() => {
    const onPaste = (e) => {
      if (editing || document.activeElement !== gridRef.current) return;
      const text = e.clipboardData?.getData('text/plain');
      if (text) {
        e.preventDefault();
        pasteText(text);
      }
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  });

  useEffect(() => {
    const el = gridRef.current;
    if (!el) return undefined;
    const ro = new ResizeObserver(() => setViewportH(el.clientHeight));
    ro.observe(el);
    const up = () => { dragging.current = false; };
    window.addEventListener('mouseup', up);
    return () => {
      ro.disconnect();
      window.removeEventListener('mouseup', up);
    };
  }, [meta]);

  // ----- column / row operations -----
  const addColumn = (at = columns.length) => {
    const next = columns.slice();
    next.splice(at, 0, { id: uid(), name: t('Column {n}', { n: columns.length + 1 }), type: 'text', width: 180 });
    commit(next, null);
  };
  const renameColumn = async (c) => {
    const name = await dialog.prompt({ title: t('Rename column'), label: t('Column name'), defaultValue: c.name, maxLength: 120 });
    if (name == null) return;
    commit(columns.map((x) => (x.id === c.id ? { ...x, name: name.trim() || x.name } : x)), null);
  };
  const setColumnType = (c, type) => commit(columns.map((x) => (x.id === c.id ? { ...x, type } : x)), null);
  const deleteColumn = (c) => {
    if (columns.length <= 1) return toast.info(t('A table needs at least one column.'));
    commit(columns.filter((x) => x.id !== c.id), rows.map((r) => {
      const { [c.id]: _drop, ...rest } = r;
      return rest;
    }));
    setSel({ ar: 0, ac: 0, fr: 0, fc: 0 });
  };
  const sortBy = (c, dir) => {
    const next = rows.slice().sort((a, b) => compare(a[c.id], b[c.id], c.type) * (dir === 'desc' ? -1 : 1));
    commit(null, next);
  };
  const addRow = (atView) => {
    const next = rows.slice();
    const at = atView == null ? next.length : (view[atView] ?? next.length);
    next.splice(at, 0, { _id: uid() });
    commit(null, next);
  };
  const deleteRows = (only) => {
    const toDelete = new Set();
    const [from, to] = only != null ? [only, only] : [range.r1, range.r2];
    for (let r = from; r <= to; r++) if (view[r] != null) toDelete.add(view[r]);
    commit(null, rows.filter((_, i) => !toDelete.has(i)));
    setSel({ ar: Math.max(0, from - 1), ac: sel.ac, fr: Math.max(0, from - 1), fc: sel.ac });
    toast.show({ message: t('Deleted {size} row(s).', { size: toDelete.size }), action: { label: t('Undo'), onClick: undo } });
  };
  const resizeColumn = (c, startX, startW) => {
    const move = (e) => setColumns((cols) => cols.map((x) => (x.id === c.id ? { ...x, width: Math.max(60, Math.min(800, startW + e.clientX - startX)) } : x)));
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      scheduleSave();
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  // ----- import / export -----
  const onImportFile = async (file) => {
    const text = await file.text();
    const matrix = parseDelimited(text, file.name.endsWith('.tsv') ? '\t' : detectDelimiter(text)).filter((r) => r.some((v) => v !== ''));
    if (!matrix.length) return toast.error(t('The file contains no rows.'));
    setImportState({ file: file.name, matrix, header: true, mode: rows.some((r) => columns.some((c) => r[c.id])) ? 'append' : 'replace' });
  };
  const applyImport = () => {
    const { matrix, header, mode } = importState;
    const width = Math.max(...matrix.map((r) => r.length));
    const names = header ? matrix[0] : Array.from({ length: width }, (_, i) => t('Column {n}', { n: i + 1 }));
    const body = header ? matrix.slice(1) : matrix;
    let cols;
    if (mode === 'replace') cols = Array.from({ length: width }, (_, i) => ({ id: uid(), name: (names[i] || t('Column {n}', { n: i + 1 })).slice(0, 120), type: 'text', width: 180 }));
    else {
      cols = columns.slice();
      for (let i = cols.length; i < width; i++) cols.push({ id: uid(), name: names[i] || t('Column {n}', { n: i + 1 }), type: 'text', width: 180 });
    }
    const newRows = body.map((vals) => {
      const r = { _id: uid() };
      vals.forEach((v, i) => { r[cols[i].id] = v; });
      return r;
    });
    if (newRows.length > 50000) return toast.error(t('Tables support up to 50,000 rows.'));
    commit(cols, mode === 'replace' ? newRows : [...rows.filter((r) => columns.some((c) => r[c.id])), ...newRows]);
    setImportState(null);
    toast.success(t('Imported {v0} rows from {file}.', { v0: newRows.length.toLocaleString(), file: importState.file }));
  };
  const exportAs = (fmt) => {
    const name = safeFilename(meta.name, 'table');
    const visible = view.map((i) => rows[i]);
    if (fmt === 'csv') downloadBlob(`﻿${tableToCsv(columns, visible)}`, `${name}.csv`, 'text/csv');
    if (fmt === 'tsv') downloadBlob(tableToCsv(columns, visible, '\t'), `${name}.tsv`, 'text/tab-separated-values');
    if (fmt === 'json') downloadBlob(JSON.stringify(visible.map((r) => Object.fromEntries(columns.map((c) => [c.name, r[c.id] ?? '']))), null, 2), `${name}.json`, 'application/json');
    if (fmt === 'md') {
      const esc = (v) => String(v ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
      const md = [`| ${columns.map((c) => esc(c.name)).join(' | ')} |`, `| ${columns.map(() => '---').join(' | ')} |`,
        ...visible.map((r) => `| ${columns.map((c) => esc(r[c.id])).join(' | ')} |`)].join('\n');
      downloadBlob(md, `${name}.md`, 'text/markdown');
    }
  };

  const runAi = async (task, label) => {
    let instruction;
    if (task === 'transform') {
      instruction = await dialog.prompt({ title: t('Transform data'), label: t('Describe the transformation'), multiline: true, placeholder: t('e.g. Add a column with the total of Price × Quantity') });
      if (!instruction) return;
    }
    const csv = tableToCsv(columns, view.map((i) => rows[i]));
    if (csv.length > 280_000) return toast.error(t('This table is too large to send to the model in one request. Filter it first.'));
    setAiRequest({ title: label, task, payload: { scope: 'table', task, text: csv, instruction } });
  };
  const applyTransform = (mode) => (text) => {
    const m = text.match(/```(?:csv)?\s*\n([\s\S]*?)```/);
    const csv = m ? m[1] : text;
    const matrix = parseDelimited(csv.trim(), detectDelimiter(csv)).filter((r) => r.some((v) => v !== ''));
    if (matrix.length < 1) return toast.error(t('The model did not return CSV data.'));
    if (mode === 'new') {
      const cols = matrix[0].map((n, i) => ({ id: uid(), name: n || t('Column {n}', { n: i + 1 }), type: 'text', width: 180 }));
      const newRows = matrix.slice(1).map((vals) => Object.fromEntries([['_id', uid()], ...vals.map((v, i) => [cols[i]?.id, v]).filter(([k]) => k)]));
      api.post('/api/tables', { name: `${meta.name} (transformed)`, columns: cols, rows: newRows, project_id: meta.project_id || undefined })
        .then((r) => navigate(`/tables/${r.id}`)).catch((e) => toast.error(e));
    } else {
      setImportState(null);
      const cols = matrix[0].map((n, i) => ({ id: uid(), name: n || t('Column {n}', { n: i + 1 }), type: 'text', width: 180 }));
      commit(cols, matrix.slice(1).map((vals) => Object.fromEntries([['_id', uid()], ...vals.map((v, i) => [cols[i]?.id, v]).filter(([k]) => k)])));
      toast.success(t('Table replaced with the transformed data. Undo is available.'));
    }
  };

  if (error) return <div className="page"><ErrorState error={error} /></div>;
  if (!meta) return <div className="page-loading"><Spinner /></div>;

  const start = Math.max(0, Math.floor(scrollTop / ROW_H) - OVERSCAN);
  const end = Math.min(view.length, Math.ceil((scrollTop + viewportH) / ROW_H) + OVERSCAN);
  const totalWidth = 56 + columns.reduce((s, c) => s + c.width, 0) + 44;
  const statusLabel = { saved: savedAt ? t('Saved {when}', { when: relativeTime(savedAt) }) : t('Saved'), saving: t('Saving…'), unsaved: t('Unsaved changes'), error: t('Save failed') }[status];
  const selCount = (range.r2 - range.r1 + 1) * (range.c2 - range.c1 + 1);

  return (
    <div className="table-editor">
      <header className="doc-header">
        <div className="doc-header-left">
          <IconButton icon="arrowLeft" label={t('Back to tables')} onClick={() => navigate(meta.project_id ? `/projects/${meta.project_id}/tables` : '/tables')} />
          <input className="table-title" value={meta.name} aria-label={t('Table name')} maxLength={200}
            onChange={(e) => setMeta({ ...meta, name: e.target.value })} onBlur={() => persist({ name: meta.name })} />
          {meta.project_name && <Link to={`/projects/${meta.project_id}`} className="crumb hide-sm"><Icon name="folder" size={13} />{meta.project_name}</Link>}
          <span className={cx('save-status', `is-${status}`)}>{statusLabel}</span>
        </div>
        <div className="doc-header-right">
          <Menu align="end" trigger={<Button size="sm" icon="sparkle" variant={aiConfigured ? 'secondary' : 'ghost'}>{t('AI')}</Button>}
            items={aiConfigured ? [
              { label: t('Analyze data'), onClick: () => runAi('analyze', 'Analyze data') },
              { label: t('Summarize'), onClick: () => runAi('summarize', 'Summary') },
              { label: t('Create insights'), onClick: () => runAi('insights', 'Insights') },
              { label: t('Explain trends'), onClick: () => runAi('trends', 'Trends') },
              { label: t('Transform data…'), onClick: () => runAi('transform', 'Transform data') },
            ] : [{ label: t('Requires an AI provider'), icon: 'info', disabled: true },
              ...[t('Analyze data'), t('Summarize'), t('Create insights'), t('Explain trends'), t('Transform data')].map((l) => ({ label: l, disabled: true }))]} />
          <Menu align="end" trigger={<Button size="sm" icon="download">{t('Export')}</Button>} items={[
            { label: t('CSV'), onClick: () => exportAs('csv') }, { label: t('TSV'), onClick: () => exportAs('tsv') },
            { label: t('JSON'), onClick: () => exportAs('json') }, { label: t('Markdown table'), onClick: () => exportAs('md') },
          ]} />
          <Menu align="end" trigger={<IconButton icon="dots" label={t('Table actions')} />} items={[
            { label: t('Import CSV / TSV…'), icon: 'upload', onClick: () => fileRef.current?.click() },
            { label: t('Move to project'), icon: 'folder', onClick: () => setMoving(true) },
            '-',
            {
              label: t('Delete table'), icon: 'trash', danger: true, onClick: async () => {
                if (!await dialog.confirm({ title: t('Delete table?'), message: t('"{name}" will be permanently deleted.', { name: meta.name }), confirmLabel: t('Delete'), danger: true })) return;
                clearTimeout(saveTimer.current);
                await api.del(`/api/tables/${id}`);
                navigate('/tables');
              },
            },
          ]} />
          <input ref={fileRef} type="file" hidden accept=".csv,.tsv,.txt" onChange={(e) => {
            if (e.target.files[0]) onImportFile(e.target.files[0]);
            e.target.value = '';
          }} />
        </div>
      </header>

      <div className="table-toolbar">
        <IconButton icon="undo" label={t('Undo (Ctrl+Z)')} onClick={undo} disabled={!history.current.past.length} />
        <IconButton icon="redo" label={t('Redo (Ctrl+Y)')} onClick={redo} disabled={!history.current.future.length} />
        <span className="tb-sep" />
        <Button size="sm" icon="plus" variant="ghost" onClick={() => addRow()}>{t('Row')}</Button>
        <Button size="sm" icon="plus" variant="ghost" onClick={() => addColumn()}>{t('Column')}</Button>
        <Button size="sm" icon="trash" variant="ghost" onClick={() => deleteRows()} disabled={!view.length}>{t('Delete rows')}</Button>
        <span className="tb-sep" />
        <Button size="sm" icon="filter" variant={showFilters ? 'secondary' : 'ghost'} onClick={() => setShowFilters((s) => !s)}>{t('Filter')}</Button>
        <div className="table-search"><SearchInput value={search} onChange={setSearch} placeholder={t('Search table')} /></div>
        <span className="table-count">
          {view.length !== rows.length ? `${view.length.toLocaleString()} of ` : ''}{rows.length.toLocaleString()} rows
          {selCount > 1 && t(' · {selCount} cells selected', { selCount })}
        </span>
      </div>

      <div className="grid-scroll" ref={gridRef} tabIndex={0} onKeyDown={onGridKey} onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        role="grid" aria-rowcount={view.length} aria-colcount={columns.length} aria-label={meta.name}>
        <div className="grid" style={{ width: totalWidth }}>
          <div className="grid-head" role="row">
            <div className="gh-corner" />
            {columns.map((c, ci) => (
              <div key={c.id} className={cx('gh-cell', ci >= range.c1 && ci <= range.c2 && 'is-sel')} style={{ width: c.width }} role="columnheader">
                <button type="button" className="gh-name" onDoubleClick={() => renameColumn(c)}
                  onClick={() => setSel({ ar: 0, ac: ci, fr: Math.max(0, view.length - 1), fc: ci })} title={`${c.name} (${c.type})`}>
                  <span className="gh-type">{{ text: 'Aa', number: '#', date: 'D', boolean: '✓' }[c.type]}</span>{c.name}
                </button>
                <Menu align="end" trigger={<button type="button" className="gh-menu" aria-label={t('Column {name} options', { name: c.name })}><Icon name="chevronDown" size={13} /></button>} items={[
                  { label: t('Rename'), icon: 'edit', onClick: () => renameColumn(c) },
                  { label: t('Sort A → Z'), icon: 'sort', onClick: () => sortBy(c, 'asc') },
                  { label: t('Sort Z → A'), icon: 'sort', onClick: () => sortBy(c, 'desc') },
                  '-',
                  ...['text', 'number', 'date', 'boolean'].map((ty) => ({ label: `${c.type === ty ? '✓ ' : ''}${t('Type: {type}', { type: t(ty) })}`, onClick: () => setColumnType(c, ty) })),
                  '-',
                  { label: t('Insert column left'), onClick: () => addColumn(ci) },
                  { label: t('Insert column right'), onClick: () => addColumn(ci + 1) },
                  { label: t('Delete column'), icon: 'trash', danger: true, onClick: () => deleteColumn(c) },
                ]} />
                <span className="gh-resize" onMouseDown={(e) => { e.preventDefault(); resizeColumn(c, e.clientX, c.width); }} />
              </div>
            ))}
            <button type="button" className="gh-add" aria-label={t('Add column')} onClick={() => addColumn()}><Icon name="plus" size={14} /></button>
          </div>
          {showFilters && (
            <div className="grid-filter" role="row">
              <div className="gh-corner"><Icon name="filter" size={12} /></div>
              {columns.map((c) => (
                <div key={c.id} className="gf-cell" style={{ width: c.width }}>
                  <input value={filters[c.id] || ''} placeholder={t('Contains…')} aria-label={t('Filter {name}', { name: c.name })}
                    onChange={(e) => setFilters({ ...filters, [c.id]: e.target.value })} />
                </div>
              ))}
            </div>
          )}
          <div className="grid-body" style={{ height: view.length * ROW_H }}>
            {view.slice(start, end).map((ri, k) => {
              const r = start + k;
              const row = rows[ri];
              return (
                <div key={row._id || ri} className="grid-row" style={{ transform: `translateY(${r * ROW_H}px)` }} role="row">
                  <Menu trigger={<button type="button" className={cx('gr-num', r >= range.r1 && r <= range.r2 && 'is-sel')} aria-label={t('Row {v0} options', { v0: r + 1 })}>{ri + 1}</button>} items={[
                    { label: t('Insert row above'), onClick: () => addRow(r) },
                    { label: t('Insert row below'), onClick: () => addRow(r + 1) },
                    { label: t('Delete row'), icon: 'trash', danger: true, onClick: () => deleteRows(r) },
                  ]} />
                  {columns.map((c, ci) => {
                    const isEditing = editing && editing.r === r && editing.c === ci;
                    const active = sel.ar === r && sel.ac === ci;
                    const val = row[c.id] ?? '';
                    return (
                      <div key={c.id} role="gridcell" aria-selected={inRange(r, ci)}
                        className={cx('gc', inRange(r, ci) && 'is-sel', active && 'is-active', c.type === 'number' && 'is-num',
                          search && String(val).toLowerCase().includes(search.toLowerCase()) && 'is-match')}
                        style={{ width: c.width }}
                        onMouseDown={(e) => {
                          if (isEditing) return;
                          dragging.current = true;
                          select(r, ci, e.shiftKey);
                          gridRef.current?.focus();
                        }}
                        onMouseEnter={() => { if (dragging.current) setSel((s) => ({ ...s, fr: r, fc: ci })); }}
                        onDoubleClick={() => startEdit(r, ci)}>
                        {isEditing ? (
                          <input className="gc-input" autoFocus value={editValue} onChange={(e) => setEditValue(e.target.value)}
                            onBlur={() => finishEdit()} onKeyDown={(e) => {
                              if (e.key === 'Enter') { e.preventDefault(); finishEdit('down'); }
                              if (e.key === 'Tab') { e.preventDefault(); finishEdit('right'); }
                              if (e.key === 'Escape') { e.preventDefault(); setEditing(null); gridRef.current?.focus(); }
                            }} />
                        ) : c.type === 'boolean' ? (
                          <span className="gc-bool">{['true', '1', 'yes', 'x', '✓'].includes(String(val).toLowerCase()) ? '✓' : ''}</span>
                        ) : <span className="gc-text">{val}</span>}
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
          <button type="button" className="grid-add-row" onClick={() => addRow()}><Icon name="plus" size={14} /> {t('New row')}</button>
        </div>
        {view.length === 0 && rows.length > 0 && <div className="grid-empty">{t('No rows match the current search or filters.')}</div>}
      </div>
      <div className="table-hint">{t('Double-click or type to edit · Shift+click to select a range · Ctrl+C / Ctrl+V to copy and paste · Ctrl+Z to undo')}</div>

      <MoveToProjectDialog open={moving} currentProjectId={meta.project_id} onClose={() => setMoving(false)} onMove={async (pid) => {
        setMoving(false);
        await persist({ project_id: pid });
        const t = await api.get(`/api/tables/${id}`);
        setMeta((m) => ({ ...m, project_id: t.project_id, project_name: t.project_name }));
      }} />

      <Modal open={Boolean(importState)} onClose={() => setImportState(null)} title={t('Import {v0}', { v0: importState?.file || '' })} size="md"
        footer={<><Button variant="ghost" onClick={() => setImportState(null)}>{t('Cancel')}</Button><Button variant="primary" onClick={applyImport}>{t('Import')}</Button></>}>
        {importState && (
          <div className="stack">
            <p className="muted">{t('{lines} lines detected, up to {cols} columns.', { lines: importState.matrix.length.toLocaleString(), cols: Math.max(...importState.matrix.map((r) => r.length)) })}</p>
            <Select label={t('Mode')} value={importState.mode} onChange={(e) => setImportState({ ...importState, mode: e.target.value })}
              options={[{ value: 'replace', label: t('Replace all data') }, { value: 'append', label: t('Append rows') }]} />
            <label className="checkbox-line"><input type="checkbox" checked={importState.header}
              onChange={(e) => setImportState({ ...importState, header: e.target.checked })} /> {t('First row contains column names')}</label>
            <div className="import-preview">
              <table><tbody>{importState.matrix.slice(0, 5).map((r, i) => <tr key={i} className={i === 0 && importState.header ? 'is-head' : ''}>{r.slice(0, 8).map((v, j) => <td key={j}>{v}</td>)}</tr>)}</tbody></table>
            </div>
          </div>
        )}
      </Modal>

      <AiResultDialog request={aiRequest} onClose={() => setAiRequest(null)} actions={aiRequest?.task === 'transform' ? [
        { label: t('Create new table'), onClick: applyTransform('new') },
        { label: t('Replace this table'), primary: true, onClick: applyTransform('replace') },
      ] : [{
        label: t('Save as document'), primary: true, onClick: async (text) => {
          const { Marked } = await import('marked');
          const html = new Marked({ gfm: true }).parse(text);
          const d = await api.post('/api/documents', { title: `${meta.name} — ${aiRequest.title}`, content: html, plain_text: text, project_id: meta.project_id || undefined });
          navigate(`/documents/${d.id}`);
        },
      }]} />
    </div>
  );
}

