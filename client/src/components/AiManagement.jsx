// AI provider & model administration. Connection and model tests issue real
// requests to the configured endpoints and report their actual outcome.
import { useCallback, useEffect, useState } from 'react';
import { api } from '../lib/api.js';
import { useApp } from '../lib/store.jsx';
import { dateTime } from '../lib/format.js';
import { Icon } from './icons.jsx';
import {
  Alert, Badge, Button, Checkbox, EmptyState, ErrorState, IconButton, Input, Menu, Modal, Select, SkeletonList, StatusDot, Switch, Textarea,
  useDialog, useToast,
} from './ui.jsx';
import { t } from '../i18n/index.js';
function MagicServiceForm({ open, onClose, onSaved }) {
  const toast = useToast();
  const [key, setKey] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { if (open) { setKey(''); setError(''); } }, [open]);
  const submit = async () => {
    setSaving(true);
    setError('');
    try {
      await api.post('/api/admin/providers/magic-service', { api_key: key.trim() });
      toast.success(t('Magic Service connected with all models.'));
      onSaved();
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title={t('Connect Magic Service')} size="md"
      description={t('Adds all Magic Service models with selectable reasoning effort. The key is encrypted at rest.')}
      footer={<><Button variant="ghost" onClick={onClose}>{t('Cancel')}</Button><Button variant="primary" onClick={submit} loading={saving} disabled={!key.trim()}>{t('Connect')}</Button></>}>
      <div className="stack">
        <Input label={t('API key')} type="password" autoComplete="new-password" value={key} onChange={(e) => setKey(e.target.value)} placeholder="mi_…" />
        {error && <Alert tone="error">{error}</Alert>}
      </div>
    </Modal>
  );
}

function ProviderForm({ open, onClose, meta, initial, onSaved }) {
  const toast = useToast();
  const [form, setForm] = useState({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const type = meta?.types.find((t) => t.type === form.type);

  useEffect(() => {
    if (!open) return;
    setError('');
    setForm(initial ? {
      name: initial.name, type: initial.type, base_url: initial.base_url || '', api_key: '', clear_api_key: false,
      headers: '', config: { ...initial.config }, enabled: initial.enabled,
    } : { name: '', type: meta?.types[0]?.type || '', base_url: '', api_key: '', headers: '', config: {}, enabled: true });
  }, [open, initial, meta]);

  const submit = async () => {
    setSaving(true);
    setError('');
    try {
      const body = {
        name: form.name, base_url: form.base_url || undefined, enabled: form.enabled,
        config: form.config, api_key: form.api_key || undefined, clear_api_key: form.clear_api_key || undefined,
      };
      if (form.headers.trim()) body.headers = form.headers;
      if (initial) await api.patch(`/api/admin/providers/${initial.id}`, body);
      else await api.post('/api/admin/providers', { ...body, type: form.type, headers: form.headers || undefined });
      toast.success(initial ? t('Provider updated.') : t('Provider added. Test the connection next.'));
      onSaved();
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title={initial ? t('Edit {name}', { name: initial.name }) : t('Add AI provider')} size="md"
      description={t('Credentials are encrypted at rest and never sent to the browser.')}
      footer={<><Button variant="ghost" onClick={onClose}>{t('Cancel')}</Button><Button variant="primary" onClick={submit} loading={saving} disabled={!form.name?.trim() || !form.type}>{t('Save provider')}</Button></>}>
      <div className="stack">
        <Input label={t('Display name')} value={form.name || ''} maxLength={100} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder={t('e.g. Primary provider')} />
        <Select label={t('API protocol')} value={form.type || ''} disabled={Boolean(initial)} onChange={(e) => setForm({ ...form, type: e.target.value, config: {} })}
          options={(meta?.types || []).map((pt) => ({ value: pt.type, label: t(pt.label) }))} hint={type?.description && t(type.description)} />
        {type?.fields.map((f) => (f.key === 'api_key' ? (
          <div key={f.key}>
            <Input label={`${t(f.label)}${f.required ? '' : ` ${t('(optional)')}`}`} type="password" autoComplete="new-password" value={form.api_key || ''}
              onChange={(e) => setForm({ ...form, api_key: e.target.value })}
              placeholder={initial?.has_api_key ? t('Stored ({api_key_mask}). Leave blank to keep.', { api_key_mask: initial.api_key_mask }) : ''} />
            {initial?.has_api_key && <Checkbox label={t('Remove the stored key')} checked={form.clear_api_key} onChange={(v) => setForm({ ...form, clear_api_key: v })} />}
          </div>
        ) : (
          <Input key={f.key} label={t(f.label)} value={form[f.key] || ''} placeholder={f.placeholder} onChange={(e) => setForm({ ...form, [f.key]: e.target.value })} />
        )))}
        <details className="advanced">
          <summary>{t('Advanced')}</summary>
          <div className="stack">
            {type?.configFields?.map((f) => (
              <Input key={f.key} label={t(f.label)} type={f.type === 'number' ? 'number' : 'text'} placeholder={String(f.default ?? '')}
                value={form.config?.[f.key] ?? ''} onChange={(e) => setForm({ ...form, config: { ...form.config, [f.key]: e.target.value } })} />
            ))}
            <Textarea label={t('Custom headers (JSON)')} rows={3} value={form.headers || ''} onChange={(e) => setForm({ ...form, headers: e.target.value })}
              placeholder={t('{"X-Organization": "..."}')}
              hint={initial?.header_keys?.length ? t('Stored headers: {v0}. Entering JSON replaces them; enter {} to clear.', { v0: initial.header_keys.join(', ') }) : t('Sent with every request. Stored encrypted.')} />
          </div>
        </details>
        <Switch label={t('Enabled')} description={t('Disabled providers and their models are hidden from users.')} checked={form.enabled} onChange={(v) => setForm({ ...form, enabled: v })} />
        {error && <Alert tone="error">{error}</Alert>}
      </div>
    </Modal>
  );
}

function ModelForm({ open, onClose, providers, capabilities, initial, preset, onSaved }) {
  const toast = useToast();
  const [form, setForm] = useState({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!open) return;
    setError('');
    const base = initial || {};
    setForm({
      provider_id: base.provider_id || preset?.provider_id || providers[0]?.id || '',
      name: base.name || preset?.name || '', model_identifier: base.model_identifier || preset?.model_identifier || '',
      endpoint: base.endpoint || '', context_window: base.context_window ?? '', max_output_tokens: base.max_output_tokens ?? '',
      temperature: base.config?.temperature ?? '', capabilities: base.capabilities || ['chat', 'streaming'], available: base.available ?? true,
    });
  }, [open, initial, preset, providers]);

  const submit = async () => {
    setSaving(true);
    setError('');
    const body = {
      ...form,
      endpoint: form.endpoint || undefined,
      context_window: form.context_window === '' ? undefined : Number(form.context_window),
      max_output_tokens: form.max_output_tokens === '' ? undefined : Number(form.max_output_tokens),
      temperature: form.temperature === '' ? '' : Number(form.temperature),
    };
    try {
      if (initial) await api.patch(`/api/admin/providers/models/${initial.id}`, body);
      else await api.post('/api/admin/providers/models', body);
      toast.success(initial ? t('Model updated.') : t('Model added.'));
      onSaved();
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  };

  const toggleCap = (key, on) => setForm({ ...form, capabilities: on ? [...form.capabilities, key] : form.capabilities.filter((c) => c !== key) });

  return (
    <Modal open={open} onClose={onClose} title={initial ? t('Edit {name}', { name: initial.name }) : t('Add model')} size="md"
      footer={<><Button variant="ghost" onClick={onClose}>{t('Cancel')}</Button><Button variant="primary" onClick={submit} loading={saving} disabled={!form.name?.trim() || !form.model_identifier?.trim() || !form.provider_id}>{t('Save model')}</Button></>}>
      <div className="stack">
        <Select label={t('Provider')} value={form.provider_id || ''} onChange={(e) => setForm({ ...form, provider_id: e.target.value })}
          options={providers.map((p) => ({ value: p.id, label: p.name }))} />
        <div className="form-grid">
          <Input label={t('Display name')} value={form.name || ''} maxLength={120} onChange={(e) => setForm({ ...form, name: e.target.value })} hint={t('Shown to users in the model picker.')} />
          <Input label={t('Model identifier')} value={form.model_identifier || ''} maxLength={200} onChange={(e) => setForm({ ...form, model_identifier: e.target.value })}
            hint={t('Exact ID the provider\'s API expects.')} spellCheck={false} />
          <Input label={t('Context window (tokens)')} type="number" min={1} value={form.context_window} onChange={(e) => setForm({ ...form, context_window: e.target.value })} />
          <Input label={t('Max output tokens')} type="number" min={1} value={form.max_output_tokens} onChange={(e) => setForm({ ...form, max_output_tokens: e.target.value })} />
          <Input label={t('Temperature')} type="number" min={0} max={2} step={0.1} value={form.temperature} placeholder={t('Provider default')}
            onChange={(e) => setForm({ ...form, temperature: e.target.value })} />
          <Input label={t('Endpoint override')} value={form.endpoint || ''} placeholder={t('Uses provider endpoint')} onChange={(e) => setForm({ ...form, endpoint: e.target.value })}
            hint={t('Full URL for this model\'s chat requests, if different.')} />
        </div>
        <fieldset className="cap-grid">
          <legend>{t('Capabilities')}</legend>
          {capabilities.map((c) => <Checkbox key={c.key} label={t(c.label)} checked={form.capabilities?.includes(c.key)} onChange={(v) => toggleCap(c.key, v)} />)}
        </fieldset>
        <p className="muted small">{t('Capabilities are configuration metadata. RonGPT uses "Vision" to decide whether to send images; it does not verify what the model supports.')}</p>
        <Switch label={t('Available to users')} checked={form.available} onChange={(v) => setForm({ ...form, available: v })} />
        {error && <Alert tone="error">{error}</Alert>}
      </div>
    </Modal>
  );
}

export default function AiManagement() {
  const [meta, setMeta] = useState(null);
  const [providers, setProviders] = useState(null);
  const [models, setModels] = useState(null);
  const [error, setError] = useState(null);
  const [providerForm, setProviderForm] = useState(null);
  const [magicOpen, setMagicOpen] = useState(false);
  const [modelForm, setModelForm] = useState(null);
  const [testing, setTesting] = useState({});
  const [discovered, setDiscovered] = useState({});
  const toast = useToast();
  const dialog = useDialog();
  const { refreshModels } = useApp();

  const load = useCallback(async () => {
    try {
      const [m, p, ml] = await Promise.all([api.get('/api/admin/providers/meta'), api.get('/api/admin/providers'), api.get('/api/admin/providers/models/all')]);
      setMeta(m);
      setProviders(p);
      setModels(ml);
      refreshModels().catch(() => {});
    } catch (e) {
      setError(e);
    }
  }, [refreshModels]);
  useEffect(() => { load(); }, [load]);

  const testProvider = async (p) => {
    setTesting((t) => ({ ...t, [p.id]: true }));
    try {
      const r = await api.post(`/api/admin/providers/${p.id}/test`);
      if (r.ok) {
        toast.success(r.message);
        setDiscovered((d) => ({ ...d, [p.id]: r.discovered }));
      } else toast.error(t('Connection failed: {v0}', { v0: r.message }));
      load();
    } catch (e) {
      toast.error(e);
    } finally {
      setTesting((t) => ({ ...t, [p.id]: false }));
    }
  };

  const testModel = async (m) => {
    setTesting((t) => ({ ...t, [m.id]: true }));
    try {
      const r = await api.post(`/api/admin/providers/models/${m.id}/test`);
      if (r.ok) toast.success(r.message);
      else toast.error(t('Model test failed: {v0}', { v0: r.message }));
      load();
    } catch (e) {
      toast.error(e);
    } finally {
      setTesting((t) => ({ ...t, [m.id]: false }));
    }
  };

  const act = (fn, msg) => async () => {
    try {
      await fn();
      if (msg) toast.success(msg);
      load();
    } catch (e) {
      toast.error(e);
    }
  };

  const move = async (index, dir) => {
    const ids = models.map((m) => m.id);
    const j = index + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[index], ids[j]] = [ids[j], ids[index]];
    setModels((ml) => ids.map((id) => ml.find((x) => x.id === id)));
    await api.post('/api/admin/providers/models/reorder', { ids }).catch((e) => toast.error(e));
    refreshModels().catch(() => {});
  };

  if (error) return <ErrorState error={error} onRetry={load} />;
  if (!providers) return <SkeletonList rows={4} />;

  return (
    <div className="ai-admin">
      <section className="settings-section">
        <div className="section-head">
          <div><h2>{t('Providers')}</h2><p>{t('Connect any compatible API endpoint. No providers or models are preconfigured.')}</p></div>
          <div className="row" style={{ gap: 8 }}>
            <Button icon="cpu" onClick={() => setMagicOpen(true)}>{t('Connect Magic Service')}</Button>
            <Button variant="primary" icon="plus" onClick={() => setProviderForm({})}>{t('Add provider')}</Button>
          </div>
        </div>
        {providers.length === 0 && (
          <EmptyState icon="cpu" title={t('No providers configured')} action={<Button variant="primary" icon="plus" onClick={() => setProviderForm({})}>{t('Add provider')}</Button>}>
            {t('Add an OpenAI-compatible or Anthropic-compatible endpoint with its API key. Chat and AI actions become available once a model is added.')}
          </EmptyState>
        )}
        <div className="provider-list">
          {providers.map((p) => (
            <div key={p.id} className="provider-card">
              <div className="provider-main">
                <div className="provider-title">
                  <StatusDot status={p.enabled ? p.status : 'untested'} />
                  <strong>{p.name}</strong>
                  {p.is_default && <Badge tone="accent">{t('Default')}</Badge>}
                  {!p.enabled && <Badge>{t('Disabled')}</Badge>}
                </div>
                <div className="provider-meta">
                  {t(meta.types.find((x) => x.type === p.type)?.label || p.type)}
                  {p.base_url && <> · <code>{p.base_url}</code></>}
                  {' · '}{p.has_api_key ? t('Key {api_key_mask}', { api_key_mask: p.api_key_mask }) : t('No API key')}
                  {' · '}{p.model_count} model{p.model_count === 1 ? '' : 's'}
                </div>
                <div className="provider-status">
                  {p.status === 'untested' ? t('Connection not tested yet.') : `${p.status === 'connected' ? t('Connected') : t('Error')} · ${p.status_message || ''}`}
                  {p.last_tested_at && <span className="muted"> · {dateTime(p.last_tested_at)}</span>}
                </div>
                {discovered[p.id]?.length > 0 && (
                  <details className="discovered">
                    <summary>{t('{count} model identifiers reported by this endpoint', { count: discovered[p.id].length })}</summary>
                    <div className="discovered-list">
                      {discovered[p.id].slice(0, 200).map((id) => (
                        <button key={id} type="button" className="chip-btn" onClick={() => setModelForm({ preset: { provider_id: p.id, model_identifier: id, name: id } })}>
                          <Icon name="plus" size={12} /> {id}
                        </button>
                      ))}
                    </div>
                  </details>
                )}
              </div>
              <div className="provider-actions">
                <Switch label={<span className="sr-only">{t('Enabled')}</span>} checked={p.enabled}
                  onChange={(v) => act(() => api.patch(`/api/admin/providers/${p.id}`, { enabled: v }))()} />
                <Button size="sm" onClick={() => testProvider(p)} loading={testing[p.id]}>{t('Test')}</Button>
                <Menu align="end" trigger={<IconButton icon="dots" label={t('Options for {name}', { name: p.name })} />} items={[
                  { label: t('Edit'), icon: 'edit', onClick: () => setProviderForm({ initial: p }) },
                  { label: t('Add model'), icon: 'plus', onClick: () => setModelForm({ preset: { provider_id: p.id } }) },
                  !p.is_default && { label: t('Set as default'), icon: 'check', onClick: act(() => api.post(`/api/admin/providers/${p.id}/default`), 'Default provider updated.') },
                  '-',
                  {
                    label: t('Delete'), icon: 'trash', danger: true, onClick: async () => {
                      if (!await dialog.confirm({ title: t('Delete provider?'), message: t('"{name}", its stored credentials and its {model_count} model(s) will be removed.', { name: p.name, model_count: p.model_count }), confirmLabel: t('Delete'), danger: true })) return;
                      act(() => api.del(`/api/admin/providers/${p.id}`), 'Provider deleted.')();
                    },
                  },
                ].filter(Boolean)} />
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className="settings-section">
        <div className="section-head">
          <div><h2>{t('Models')}</h2><p>{t('Models appear in the model picker in this order. The default model is used for new chats.')}</p></div>
          <Button icon="plus" onClick={() => setModelForm({})} disabled={!providers.length}>{t('Add model')}</Button>
        </div>
        {providers.length > 0 && models.length === 0 && (
          <EmptyState icon="cpu" title={t('No models yet')} action={<Button variant="primary" icon="plus" onClick={() => setModelForm({})}>{t('Add model')}</Button>}>
            {t('Add the models you want to offer, using the identifiers your provider expects. Testing a provider lists the identifiers it reports.')}
          </EmptyState>
        )}
        {models.length > 0 && (
          <div className="model-table-wrap">
            <table className="model-table">
              <thead><tr><th aria-label={t('Order')} /><th>{t('Model')}</th><th className="hide-md">{t('Provider')}</th><th className="hide-md">{t('Context')}</th><th className="hide-sm">{t('Capabilities')}</th><th>{t('Status')}</th><th aria-label={t('Actions')} /></tr></thead>
              <tbody>
                {models.map((m, i) => (
                  <tr key={m.id} className={!m.available || !m.provider_enabled ? 'is-muted' : ''}>
                    <td className="order-cell">
                      <button type="button" aria-label={t('Move up')} disabled={i === 0} onClick={() => move(i, -1)}><Icon name="chevronDown" size={12} style={{ transform: 'rotate(180deg)' }} /></button>
                      <button type="button" aria-label={t('Move down')} disabled={i === models.length - 1} onClick={() => move(i, 1)}><Icon name="chevronDown" size={12} /></button>
                    </td>
                    <td>
                      <div className="model-name">{m.name}{m.is_default && <Badge tone="accent">{t('Default')}</Badge>}{!m.available && <Badge>{t('Hidden')}</Badge>}</div>
                      <code className="model-id">{m.model_identifier}</code>
                    </td>
                    <td className="hide-md">{m.provider_name}{!m.provider_enabled && <span className="muted"> {t('(disabled)')}</span>}</td>
                    <td className="hide-md muted">{m.context_window ? m.context_window.toLocaleString() : '—'}</td>
                    <td className="hide-sm"><div className="cap-badges">{m.capabilities.map((c) => <Badge key={c}>{t(meta.capabilities.find((x) => x.key === c)?.label || c)}</Badge>)}</div></td>
                    <td><span className="model-status" title={m.status_message || ''}><StatusDot status={m.status} />{m.status === 'ok' ? t('Working') : m.status === 'error' ? t('Error') : t('Untested')}</span></td>
                    <td className="actions-cell">
                      <Button size="sm" variant="ghost" onClick={() => testModel(m)} loading={testing[m.id]}>{t('Test')}</Button>
                      <Menu align="end" trigger={<IconButton icon="dots" label={t('Options for {name}', { name: m.name })} />} items={[
                        { label: t('Edit'), icon: 'edit', onClick: () => setModelForm({ initial: m }) },
                        !m.is_default && { label: t('Set as default'), icon: 'check', onClick: act(() => api.post(`/api/admin/providers/models/${m.id}/default`), 'Default model updated.') },
                        { label: m.available ? t('Hide from users') : t('Make available'), icon: 'eye', onClick: act(() => api.patch(`/api/admin/providers/models/${m.id}`, { available: !m.available })) },
                        '-',
                        {
                          label: t('Delete'), icon: 'trash', danger: true, onClick: async () => {
                            if (!await dialog.confirm({ title: t('Delete model?'), message: t('"{name}" will be removed. Existing chats keep their messages.', { name: m.name }), confirmLabel: t('Delete'), danger: true })) return;
                            act(() => api.del(`/api/admin/providers/models/${m.id}`), 'Model deleted.')();
                          },
                        },
                      ].filter(Boolean)} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {models.some((m) => m.status === 'error' && m.status_message) && (
          <Alert tone="warn" title={t('Some models failed their last test')}>{t('Hover a status to see the provider\'s error message, or edit the model to correct its identifier or endpoint.')}</Alert>
        )}
      </section>

      <MagicServiceForm open={magicOpen} onClose={() => setMagicOpen(false)} onSaved={() => { setMagicOpen(false); load(); }} />
      <ProviderForm open={Boolean(providerForm)} meta={meta} initial={providerForm?.initial} onClose={() => setProviderForm(null)}
        onSaved={() => { setProviderForm(null); load(); }} />
      <ModelForm open={Boolean(modelForm)} providers={providers} capabilities={meta.capabilities} initial={modelForm?.initial} preset={modelForm?.preset}
        onClose={() => setModelForm(null)} onSaved={() => { setModelForm(null); load(); }} />
    </div>
  );
}
