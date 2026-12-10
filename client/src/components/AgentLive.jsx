// Live view of what the agent is doing (status line and plan) and the folder
// (code workspace) picker with categories.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../lib/api.js';
import { useApp } from '../lib/store.jsx';
import { Icon } from './icons.jsx';
import { Button, Input, Menu, Modal, Spinner, cx, useToast } from './ui.jsx';
import { describeCall, toolIcon } from '../lib/agent.js';
import { t } from '../i18n/index.js';

function useElapsed(since) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  return Math.max(0, Math.round((now - since) / 1000));
}

// One line under the streaming reply: what is happening and for how long.
export function LiveStatus({ activity }) {
  const seconds = useElapsed(activity.since);
  let icon = 'sparkle';
  let text;
  if (activity.phase === 'tool') {
    icon = toolIcon(activity.call?.name);
    text = describeCall(activity.call);
  } else if (activity.phase === 'writing') text = t('Writing the answer');
  else text = activity.round > 1 ? t('Thinking about the next step') : t('Thinking');
  return (
    <div className="live-status" role="status" aria-live="polite">
      <Spinner size={13} />
      <Icon name={icon} size={14} />
      <span className="live-status-text">{text}…</span>
      {activity.round > 0 && activity.max > 0 && activity.phase !== 'writing' && (
        <span className="live-status-meta">{t('Step {round} of {max}', { round: activity.round, max: activity.max })}</span>
      )}
      <span className="live-status-meta">{seconds} s</span>
    </div>
  );
}

// The agent's own checklist (update_plan), shown as it changes.
export function PlanCard({ plan }) {
  const done = plan.filter((p) => p.status === 'done').length;
  return (
    <div className="plan-card" aria-label={t('Plan')}>
      <div className="plan-head">
        <Icon name="list" size={14} />
        <strong>{t('Plan')}</strong>
        <span className="muted small">{t('{done} of {total} done', { done, total: plan.length })}</span>
      </div>
      <div className="plan-bar"><span style={{ width: `${plan.length ? (done / plan.length) * 100 : 0}%` }} /></div>
      <ul>
        {plan.map((p, i) => (
          <li key={i} className={`is-${p.status}`}>
            <span className="plan-mark">{p.status === 'done' ? <Icon name="check" size={12} /> : p.status === 'in_progress' ? <Spinner size={11} /> : null}</span>
            <span>{p.title}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ---------- Folders (code workspaces) with categories ----------
export function categoryLabel(c) {
  return c || t('Uncategorized');
}

export function FolderFormModal({ open, onClose, folder, categories, onSaved }) {
  const toast = useToast();
  const [name, setName] = useState('');
  const [category, setCategory] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) {
      setName(folder?.name || '');
      setCategory(folder?.category || '');
    }
  }, [open, folder]);
  const suggestions = useMemo(() => [...new Set([...categories, t('Work'), t('Private'), t('School'), t('Websites'), t('Games'), t('Tools')])], [categories]);
  const save = async () => {
    setBusy(true);
    try {
      const body = { name: name.trim(), category: category.trim() };
      const saved = folder ? await api.patch(`/api/workspaces/${folder.id}`, body) : await api.post('/api/workspaces', body);
      onSaved(saved);
      onClose();
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title={folder ? t('Edit folder') : t('New folder')} size="sm"
      footer={(
        <>
          <Button variant="ghost" onClick={onClose}>{t('Cancel')}</Button>
          <Button variant="primary" loading={busy} disabled={!name.trim()} onClick={save}>{folder ? t('Save') : t('Create')}</Button>
        </>
      )}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); if (name.trim()) save(); }}>
        <Input label={t('Name')} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} data-autofocus />
        <Input label={t('Category')} hint={t('Group folders by category, e.g. Work or Websites. Leave empty for none.')} list="folder-categories"
          value={category} onChange={(e) => setCategory(e.target.value)} maxLength={60} />
        <datalist id="folder-categories">{suggestions.map((c) => <option key={c} value={c} />)}</datalist>
      </form>
    </Modal>
  );
}

// Groups folders by category, uncategorized last.
export function groupFolders(list) {
  const groups = new Map();
  for (const w of list) {
    const key = w.category || '';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(w);
  }
  return [...groups.entries()].sort(([a], [b]) => (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b)));
}

export function useFolders(enabled = true) {
  const [folders, setFolders] = useState(null);
  const reload = useCallback(() => (enabled ? api.get('/api/workspaces').then(setFolders).catch(() => setFolders([])) : Promise.resolve()), [enabled]);
  useEffect(() => { reload(); }, [reload]);
  return { folders, reload, setFolders };
}

// Chip + menu to choose the folder a chat works in.
export function FolderPicker({ value, onChange, className }) {
  const { can } = useApp();
  const allowed = can('code.use');
  const { folders, reload } = useFolders(allowed);
  const [creating, setCreating] = useState(false);
  if (!allowed) return null;
  const current = folders?.find((f) => f.id === value) || null;
  const items = [{ label: t('No folder'), icon: 'close', onClick: () => onChange(null) }];
  for (const [cat, list] of groupFolders(folders || [])) {
    items.push('-', { label: categoryLabel(cat), disabled: true });
    for (const f of list) items.push({ label: f.name, icon: f.id === value ? 'check' : 'folder', onClick: () => onChange(f.id) });
  }
  items.push('-', { label: t('New folder…'), icon: 'plus', onClick: () => setCreating(true) });
  return (
    <>
      <Menu trigger={(
        <button type="button" className={cx('folder-chip', current && 'is-set', className)} aria-label={t('Choose a folder for this chat')}>
          <Icon name="folder" size={14} />
          <span>{current ? current.name : t('Choose folder')}</span>
          {current?.category && <small>{current.category}</small>}
          <Icon name="chevronDown" size={12} />
        </button>
      )} items={items} />
      <FolderFormModal open={creating} onClose={() => setCreating(false)} categories={(folders || []).map((f) => f.category).filter(Boolean)}
        onSaved={(w) => { reload(); onChange(w.id); }} />
    </>
  );
}
