// Settings → Memory & agent: long-term memory (list, add, edit, delete) and
// the user's agent tool preference.
import { useCallback, useEffect, useState } from 'react';
import { api } from '../lib/api.js';
import { useApp } from '../lib/store.jsx';
import { relativeTime } from '../lib/format.js';
import { Badge, Button, EmptyState, IconButton, Modal, SearchInput, Select, Spinner, Switch, Textarea, useDialog, useToast } from './ui.jsx';
import { t, tk } from '../i18n/index.js';

const CATEGORIES = [
  ['general', tk('General')], ['preference', tk('Preference')], ['personal', tk('Personal')],
  ['work', tk('Work')], ['project', tk('Project')], ['instruction', tk('Instruction')],
];

function MemoryDialog({ open, memory, onClose, onSaved }) {
  const [content, setContent] = useState('');
  const [category, setCategory] = useState('general');
  const [saving, setSaving] = useState(false);
  const toast = useToast();
  useEffect(() => {
    if (open) {
      setContent(memory?.content || '');
      setCategory(memory?.category || 'general');
    }
  }, [open, memory]);
  const save = async () => {
    setSaving(true);
    try {
      if (memory) await api.patch(`/api/memories/${memory.id}`, { content, category });
      else await api.post('/api/memories', { content, category });
      onSaved();
      onClose();
    } catch (e) {
      toast.error(e);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title={memory ? t('Edit memory') : t('Add memory')} size="sm"
      footer={<><Button variant="ghost" onClick={onClose}>{t('Cancel')}</Button><Button variant="primary" loading={saving} disabled={!content.trim()} onClick={save}>{t('Save')}</Button></>}>
      <Textarea label={t('Memory')} rows={4} value={content} maxLength={2000} onChange={(e) => setContent(e.target.value)} autoFocus
        hint={t('One short fact, e.g. “I prefer TypeScript.” Never store passwords or keys.')} />
      <Select label={t('Category')} value={category} onChange={(e) => setCategory(e.target.value)} options={CATEGORIES.map(([v, l]) => ({ value: v, label: t(l) }))} />
    </Modal>
  );
}

export default function MemorySettings() {
  const { settings, updateSettings } = useApp();
  const [list, setList] = useState(null);
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState(null);
  const toast = useToast();
  const dialog = useDialog();
  const load = useCallback(() => api.get(`/api/memories${q ? `?q=${encodeURIComponent(q)}` : ''}`).then(setList).catch((e) => toast.error(e)), [q, toast]);
  useEffect(() => { load(); }, [load]);
  const set = (patch) => updateSettings(patch).catch((e) => toast.error(e));
  const label = (c) => t(CATEGORIES.find(([v]) => v === c)?.[1] || c);

  return (
    <>
      <section className="settings-section">
        <div className="section-head"><div><h2>{t('Agent')}</h2><p>{t('With models that support tool calling, RonGPT can use tools such as files, Git, web pages and memory. Risky actions always ask for your approval.')}</p></div></div>
        <div className="settings-rows">
          <div className="setting-row">
            <div className="setting-text"><div className="setting-label">{t('Allow tools in chats')}</div><div className="setting-desc">{t('When off, models only answer with text.')}</div></div>
            <div className="setting-control"><Switch checked={settings.agent_tools_enabled !== false} onChange={(v) => set({ agent_tools_enabled: v })} /></div>
          </div>
        </div>
      </section>
      <section className="settings-section">
        <div className="section-head"><div><h2>{t('Memory')}</h2><p>{t('Saved facts are added to the context of new replies (keyword matches first). Only you can see them.')}</p></div></div>
        <div className="settings-rows">
          <div className="setting-row">
            <div className="setting-text"><div className="setting-label">{t('Use memory')}</div><div className="setting-desc">{t('Include memories in replies and let the agent save new ones with the "remember" tool.')}</div></div>
            <div className="setting-control"><Switch checked={Boolean(settings.memory_enabled)} onChange={(v) => set({ memory_enabled: v })} /></div>
          </div>
        </div>
        <div className="list-toolbar">
          <SearchInput value={q} onChange={setQ} placeholder={t('Search memories')} />
          <Button icon="plus" onClick={() => setEditing({})}>{t('Add memory')}</Button>
          {list?.length > 0 && (
            <Button variant="danger-ghost" onClick={async () => {
              if (!await dialog.confirm({ title: t('Delete all memories?'), message: t('Every saved memory will be permanently deleted.'), confirmLabel: t('Delete all'), danger: true })) return;
              await api.del('/api/memories').catch((e) => toast.error(e));
              load();
            }}>{t('Delete all')}</Button>
          )}
        </div>
        {!list && <Spinner />}
        {list?.length === 0 && <EmptyState icon="memory" title={q ? t('No memories match.') : t('No memories saved')} />}
        {list?.length > 0 && (
          <ul className="simple-list memory-list">
            {list.map((m) => (
              <li key={m.id}>
                <Badge>{label(m.category)}</Badge>
                <span className="memory-text">{m.content}</span>
                <span className="muted small nowrap">{relativeTime(m.updated_at)}</span>
                <IconButton icon="edit" label={t('Edit')} onClick={() => setEditing(m)} />
                <IconButton icon="trash" label={t('Delete')} onClick={async () => {
                  await api.del(`/api/memories/${m.id}`).catch((e) => toast.error(e));
                  load();
                }} />
              </li>
            ))}
          </ul>
        )}
      </section>
      <MemoryDialog open={Boolean(editing)} memory={editing?.id ? editing : null} onClose={() => setEditing(null)} onSaved={load} />
    </>
  );
}
