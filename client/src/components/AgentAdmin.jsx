// Admin → Agent & tools and Admin → RonGPT AI Development.
import { useCallback, useEffect, useState } from 'react';
import { api } from '../lib/api.js';
import { dateTime, formatBytes } from '../lib/format.js';
import {
  Alert, Badge, Button, EmptyState, IconButton, Input, Modal, Select, SkeletonList, Switch, Textarea, useDialog, useToast,
} from './ui.jsx';
import { t } from '../i18n/index.js';

function Row({ label, description, children }) {
  return (
    <div className="setting-row">
      <div className="setting-text"><div className="setting-label">{label}</div>{description && <div className="setting-desc">{description}</div>}</div>
      <div className="setting-control">{children}</div>
    </div>
  );
}

export function AgentConfig() {
  const [s, setS] = useState(null);
  const [tools, setTools] = useState([]);
  const [allow, setAllow] = useState('');
  const toast = useToast();
  const dialog = useDialog();
  useEffect(() => {
    api.get('/api/admin/settings').then((x) => {
      setS(x);
      setAllow((x.terminal_allowlist || []).join('\n'));
    }).catch((e) => toast.error(e));
    api.get('/api/agent/tools').then(setTools).catch(() => {});
  }, [toast]);
  const save = async (patch) => {
    try {
      const next = await api.patch('/api/admin/settings', patch);
      setS(next);
      setAllow((next.terminal_allowlist || []).join('\n'));
      toast.success(t('Configuration saved.'));
    } catch (e) {
      toast.error(e);
    }
  };
  if (!s) return <SkeletonList />;
  const Num = ({ k, label, min, max, desc }) => (
    <Row label={label} description={desc}>
      <Input type="number" min={min} max={max} defaultValue={s[k]} style={{ width: 110 }} onBlur={(e) => Number(e.target.value) !== s[k] && save({ [k]: Number(e.target.value) })} />
    </Row>
  );
  return (
    <div className="settings-rows">
      <Alert tone="info" title={t('How the agent is secured')}>
        {t('Tools only reach models with the "Tool calling" capability. Permissions, approvals and limits are enforced by the server. Web pages and tool output are treated as untrusted data.')}
      </Alert>
      <Num k="agent_max_steps" label={t('Maximum steps per reply')} min={1} max={50} desc={t('Model calls in one agent turn before it stops.')} />
      <Num k="agent_timeout_sec" label={t('Time limit per reply (seconds)')} min={10} max={3600} />
      <Row label={t('Web fetch')} description={t('Allow the agent to read public web pages. Private and local network addresses are always blocked.')}>
        <Switch checked={s.web_fetch_enabled} onChange={(v) => save({ web_fetch_enabled: v })} />
      </Row>
      <Row label={t('Terminal')} description={t('Allow running commands in code workspaces (Code page and the run_command tool). Commands run in the workspace folder without secrets in the environment, but this is not an operating-system sandbox. Requires the "Run commands" permission.')}>
        <Switch checked={s.terminal_enabled} onChange={async (v) => {
          if (v && !await dialog.confirm({
            title: t('Enable the terminal?'), confirmLabel: t('Enable'), danger: true,
            message: t('Users with the "Run commands" permission can execute programs on this server as the RonGPT process user. Agent commands still need approval unless allowlisted.'),
          })) return;
          save({ terminal_enabled: v });
        }} />
      </Row>
      <Num k="terminal_timeout_sec" label={t('Command time limit (seconds)')} min={5} max={600} />
      <Row label={t('Commands without approval')} description={t('One command prefix per line, e.g. "npm test". Agent commands that start with an entry run without asking; commands containing ; & | ` $ < > always need approval.')}>
        <div className="stack-sm">
          <Textarea rows={4} value={allow} onChange={(e) => setAllow(e.target.value)} style={{ width: 280 }} aria-label={t('Commands without approval')} />
          <Button size="sm" onClick={() => save({ terminal_allowlist: allow.split('\n').map((x) => x.trim()).filter(Boolean) })}>{t('Save list')}</Button>
        </div>
      </Row>
      <h3 className="subhead">{t('Registered tools')}</h3>
      <div className="file-table-wrap">
        <table className="file-table">
          <thead><tr><th>{t('Tool')}</th><th>{t('Risk')}</th><th className="hide-sm">{t('Permission')}</th></tr></thead>
          <tbody>
            {tools.map((x) => (
              <tr key={x.name}>
                <td><code>{x.name}</code><div className="muted small">{x.description}</div></td>
                <td>{x.risk === 'approval' ? <Badge tone="warn">{t('Approval')}</Badge> : <Badge tone="success">{t('Safe')}</Badge>}</td>
                <td className="hide-sm">{x.permission ? <code>{x.permission}</code> : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function DatasetDialog({ open, onClose, onSaved }) {
  const [files, setFiles] = useState([]);
  const [form, setForm] = useState({ name: '', description: '', file_id: '', format: '' });
  const [saving, setSaving] = useState(false);
  const toast = useToast();
  useEffect(() => {
    if (!open) return;
    setForm({ name: '', description: '', file_id: '', format: '' });
    api.get('/api/admin/ai-dev/files').then(setFiles).catch((e) => toast.error(e));
  }, [open, toast]);
  const save = async () => {
    setSaving(true);
    try {
      const d = await api.post('/api/admin/ai-dev/datasets', { ...form, format: form.format || undefined });
      toast[d.status === 'valid' ? 'success' : 'error'](d.status === 'valid'
        ? t('Dataset validated: {rows} rows.', { rows: d.row_count }) : t('Dataset saved, but validation failed.'));
      onSaved();
      onClose();
    } catch (e) {
      toast.error(e);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title={t('New dataset version')} size="sm"
      footer={<><Button variant="ghost" onClick={onClose}>{t('Cancel')}</Button><Button variant="primary" loading={saving} disabled={!form.name.trim() || !form.file_id} onClick={save}>{t('Validate & save')}</Button></>}>
      <Input label={t('Name')} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} hint={t('Using an existing name creates the next version.')} />
      <Select label={t('File')} value={form.file_id} onChange={(e) => setForm({ ...form, file_id: e.target.value })}
        options={[{ value: '', label: files.length ? t('Choose an uploaded file…') : t('No JSONL or CSV files uploaded') }, ...files.map((f) => ({ value: f.id, label: `${f.name} (${formatBytes(f.size)})` }))]}
        hint={t('Upload .jsonl or .csv files on the Files page first.')} />
      <Select label={t('Format')} value={form.format} onChange={(e) => setForm({ ...form, format: e.target.value })}
        options={[{ value: '', label: t('Detect from file extension') }, { value: 'jsonl', label: 'JSONL' }, { value: 'csv', label: 'CSV' }]} />
      <Textarea label={t('Description')} rows={2} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
    </Modal>
  );
}

function ModelDialog({ open, onClose, onSaved, datasets }) {
  const [models, setModels] = useState([]);
  const [form, setForm] = useState({ name: '', base_model_id: '', dataset_id: '', notes: '' });
  const [saving, setSaving] = useState(false);
  const toast = useToast();
  useEffect(() => {
    if (!open) return;
    setForm({ name: '', base_model_id: '', dataset_id: '', notes: '' });
    api.get('/api/models').then((m) => setModels(Array.isArray(m) ? m : m.models || [])).catch(() => setModels([]));
  }, [open]);
  const save = async () => {
    setSaving(true);
    try {
      await api.post('/api/admin/ai-dev/models', { ...form, dataset_id: form.dataset_id || null });
      onSaved();
      onClose();
    } catch (e) {
      toast.error(e);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title={t('Register model')} size="sm"
      footer={<><Button variant="ghost" onClick={onClose}>{t('Cancel')}</Button><Button variant="primary" loading={saving} disabled={!form.name.trim() || !form.base_model_id} onClick={save}>{t('Register')}</Button></>}>
      <Input label={t('Name')} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
      <Select label={t('Base model')} value={form.base_model_id} onChange={(e) => setForm({ ...form, base_model_id: e.target.value })}
        options={[{ value: '', label: models.length ? t('Choose a configured model…') : t('No models configured') }, ...models.map((m) => ({ value: m.id, label: `${m.name} · ${m.provider_name || ''}` }))]} />
      <Select label={t('Dataset')} value={form.dataset_id} onChange={(e) => setForm({ ...form, dataset_id: e.target.value })}
        options={[{ value: '', label: t('None') }, ...datasets.filter((d) => d.status === 'valid').map((d) => ({ value: d.id, label: `${d.name} v${d.version}` }))]} />
      <Textarea label={t('Notes')} rows={3} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
    </Modal>
  );
}

export function AiDevelopment() {
  const [status, setStatus] = useState(null);
  const [datasets, setDatasets] = useState(null);
  const [models, setModels] = useState(null);
  const [dlg, setDlg] = useState(null);
  const toast = useToast();
  const dialog = useDialog();
  const load = useCallback(() => {
    api.get('/api/admin/ai-dev/status').then(setStatus).catch((e) => toast.error(e));
    api.get('/api/admin/ai-dev/datasets').then(setDatasets).catch((e) => toast.error(e));
    api.get('/api/admin/ai-dev/models').then(setModels).catch((e) => toast.error(e));
  }, [toast]);
  useEffect(() => { load(); }, [load]);
  const del = async (url, title) => {
    if (!await dialog.confirm({ title, message: t('This cannot be undone.'), confirmLabel: t('Delete'), danger: true })) return;
    await api.del(url).catch((e) => toast.error(e));
    load();
  };
  return (
    <div className="aidev">
      {status && !status.training.available && (
        <Alert tone="warn" title={t('Training is not available')}>{status.training.reason} {t('Datasets and the model registry work without it; no training job will be started.')}</Alert>
      )}
      <div className="section-head"><div><h3>{t('Datasets')}</h3><p className="muted small">{t('JSONL (messages, prompt/completion or input/output) or CSV with a header row. Every upload is validated and versioned.')}</p></div>
        <Button icon="plus" onClick={() => setDlg('dataset')}>{t('New dataset version')}</Button></div>
      {!datasets && <SkeletonList rows={3} />}
      {datasets?.length === 0 && <EmptyState icon="database" title={t('No datasets yet')} />}
      {datasets?.length > 0 && (
        <div className="file-table-wrap">
          <table className="file-table">
            <thead><tr><th>{t('Name')}</th><th>{t('Status')}</th><th>{t('Rows')}</th><th className="hide-sm">{t('File')}</th><th className="hide-md">{t('Created')}</th><th /></tr></thead>
            <tbody>
              {datasets.map((d) => (
                <tr key={d.id}>
                  <td><strong>{d.name}</strong> <Badge>v{d.version}</Badge> <Badge>{d.format.toUpperCase()}</Badge>
                    {d.validation?.columns?.length > 0 && <div className="muted small">{d.validation.columns.map((c) => c.name).join(', ')}</div>}</td>
                  <td>{d.status === 'valid' ? <Badge tone="success">{t('Valid')}</Badge> : <Badge tone="error">{t('Invalid')}</Badge>}
                    {d.validation?.errors?.length > 0 && <ul className="muted small dataset-errors">{d.validation.errors.slice(0, 5).map((e, i) => <li key={i}>{e}</li>)}</ul>}</td>
                  <td>{d.row_count.toLocaleString()}</td>
                  <td className="hide-sm">{d.file_name} · {formatBytes(d.size)}</td>
                  <td className="hide-md muted">{dateTime(d.created_at)}</td>
                  <td><IconButton icon="trash" label={t('Delete')} onClick={() => del(`/api/admin/ai-dev/datasets/${d.id}`, t('Delete dataset?'))} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="section-head"><div><h3>{t('Model registry')}</h3><p className="muted small">{t('Entries refer to models of configured providers and optionally the dataset intended for them.')}</p></div>
        <Button icon="plus" onClick={() => setDlg('model')}>{t('Register model')}</Button></div>
      {models?.length === 0 && <EmptyState icon="cpu" title={t('No registry entries yet')} />}
      {models?.length > 0 && (
        <div className="file-table-wrap">
          <table className="file-table">
            <thead><tr><th>{t('Name')}</th><th>{t('Base model')}</th><th className="hide-sm">{t('Dataset')}</th><th>{t('Status')}</th><th /></tr></thead>
            <tbody>
              {models.map((m) => (
                <tr key={m.id}>
                  <td><strong>{m.name}</strong>{m.notes && <div className="muted small">{m.notes}</div>}</td>
                  <td>{m.base_model_name ? `${m.base_model_name} · ${m.provider_name}` : <span className="muted">{t('Model removed')}</span>}</td>
                  <td className="hide-sm">{m.dataset_name ? `${m.dataset_name} v${m.dataset_version}` : '—'}</td>
                  <td><Badge>{t('Registered')}</Badge></td>
                  <td><IconButton icon="trash" label={t('Delete')} onClick={() => del(`/api/admin/ai-dev/models/${m.id}`, t('Delete registry entry?'))} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <DatasetDialog open={dlg === 'dataset'} onClose={() => setDlg(null)} onSaved={load} />
      <ModelDialog open={dlg === 'model'} onClose={() => setDlg(null)} onSaved={load} datasets={datasets || []} />
    </div>
  );
}
