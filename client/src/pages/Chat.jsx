import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, ApiError, streamNdjson, downloadBlob, safeFilename } from '../lib/api.js';
import { useApp } from '../lib/store.jsx';
import { artifactTypeForLang, extractCodeBlocks } from '../lib/markdown.js';
import { dateTime } from '../lib/format.js';
import Composer, { AttachmentChip } from '../components/Composer.jsx';
import Markdown from '../components/Markdown.jsx';
import ArtifactPreview, { CodeView } from '../components/ArtifactFrame.jsx';
import { Icon } from '../components/icons.jsx';
import { Badge, Button, ErrorState, IconButton, Input, Menu, Skeleton, Spinner, Tabs, Textarea, cx, useDialog, useToast } from '../components/ui.jsx';
import { useConversationActions, chatTitle } from '../components/Sidebar.jsx';
import { t, tk } from '../i18n/index.js';
import { getEffort } from '../lib/effort.js';
import { describeCall, fmtTokens, latestPlan, resultLink, toolIcon, usageTokens } from '../lib/agent.js';
import { CallList, FilesSummary } from '../components/AgentSteps.jsx';
import { FolderPicker, LiveStatus, PlanCard } from '../components/AgentLive.jsx';

// Applies streamed agent events to the message being generated.
function withSteps(m) {
  return m.steps?.length ? m.steps.map((s) => ({ ...s, calls: [...s.calls] })) : [];
}
function appendText(m, text) {
  const steps = withSteps(m);
  if (!steps.length || steps[steps.length - 1].calls.length) steps.push({ text: '', calls: [] });
  steps[steps.length - 1].text += text;
  return { ...m, content: (m.content || '') + text, steps };
}
function addCall(m, call) {
  const steps = withSteps(m);
  if (!steps.length) steps.push({ text: '', calls: [] });
  steps[steps.length - 1].calls.push(call);
  return { ...m, steps };
}
function updateCall(m, call) {
  return { ...m, steps: withSteps(m).map((s) => ({ ...s, calls: s.calls.map((c) => (c.id === call.id ? { ...c, ...call } : c)) })) };
}
function greeting(name) {
  const h = new Date().getHours();
  const part = h < 5 ? t('Good evening') : h < 12 ? t('Good morning') : h < 18 ? t('Good afternoon') : t('Good evening');
  return `${part}, ${String(name || '').split(' ')[0]}`;
}

export function AiNotice({ compact }) {
  const { can } = useApp();
  const toast = useToast();
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const admin = can('admin.providers');
  const connect = async () => {
    setBusy(true);
    try {
      await api.post('/api/admin/providers/magic-service', { api_key: key.trim() });
      toast.success(t('Magic Service connected with all models.'));
      window.location.reload();
    } catch (e) {
      toast.error(e);
      setBusy(false);
    }
  };
  return (
    <div className={cx('ai-notice', compact && 'is-compact')}>
      <div className="ai-notice-icon"><Icon name="cpu" size={18} /></div>
      <div>
        <strong>{t('No AI provider is configured yet')}</strong>
        <p>
          {admin
            ? t('Enter your Magic Service API key. All models are set up automatically.')
            : t('An administrator needs to connect an AI provider before chats can be answered. Documents, tables, files and projects are available now.')}
        </p>
        {admin && (
          <form className="row" style={{ gap: 8, alignItems: 'flex-end' }} onSubmit={(e) => { e.preventDefault(); if (key.trim()) connect(); }}>
            <Input type="password" autoComplete="new-password" placeholder="mi_…" aria-label={t('API key')} value={key} onChange={(e) => setKey(e.target.value)} />
            <Button variant="primary" type="submit" loading={busy} disabled={!key.trim()}>{t('Connect')}</Button>
          </form>
        )}
        {admin && <Link to="/settings/ai" className="btn btn-sm"><span>{t('Configure AI')}</span></Link>}
      </div>
    </div>
  );
}

// ---------- Artifact side panel ----------
function ArtifactPanel({ panel, onClose, conversationId, projectId }) {
  const [tab, setTab] = useState('preview');
  const [saving, setSaving] = useState(false);
  const [savedId, setSavedId] = useState(null);
  const toast = useToast();
  const navigate = useNavigate();
  useEffect(() => {
    setTab(['html', 'svg', 'react', 'markdown'].includes(panel.type) ? 'preview' : 'code');
    setSavedId(null);
  }, [panel]);

  const save = async () => {
    setSaving(true);
    try {
      const firstLine = panel.code.split('\n').find((l) => l.trim()) || '';
      const titleMatch = panel.code.match(/<title>([^<]{1,80})<\/title>/i);
      const r = await api.post('/api/artifacts', {
        title: titleMatch?.[1] || `${panel.type.toUpperCase()} · ${firstLine.slice(0, 40)}`,
        type: panel.type, language: panel.lang || null, content: panel.code,
        conversation_id: conversationId, message_id: panel.messageId, project_id: projectId || undefined,
      });
      setSavedId(r.id);
      toast.success(t('Saved to artifacts.'));
    } catch (e) {
      toast.error(e);
    } finally {
      setSaving(false);
    }
  };

  const ext = { html: 'html', svg: 'svg', react: 'jsx', markdown: 'md' }[panel.type] || panel.lang || 'txt';
  return (
    <aside className="artifact-panel" aria-label={t('Artifact preview')}>
      <div className="artifact-panel-head">
        <Tabs value={tab} onChange={setTab} tabs={[{ value: 'preview', label: t('Preview') }, { value: 'code', label: t('Code') }]} />
        <div className="row-gap">
          <IconButton icon="download" label={t('Download')} onClick={() => downloadBlob(panel.code, `artifact.${ext}`)} />
          {savedId
            ? <Button size="sm" icon="external" onClick={() => navigate(`/artifacts/${savedId}`)}>{t('Open')}</Button>
            : <Button size="sm" variant="primary" onClick={save} loading={saving}>{t('Save')}</Button>}
          <IconButton icon="close" label={t('Close panel')} onClick={onClose} />
        </div>
      </div>
      <div className="artifact-panel-body">
        {tab === 'preview' ? <ArtifactPreview type={panel.type} content={panel.code} language={panel.lang} /> : <CodeView content={panel.code} language={panel.lang} />}
      </div>
    </aside>
  );
}

// ---------- Messages ----------
function UserMessage({ m, onEdit, streaming }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(m.content);
  const { settings } = useApp();
  return (
    <div className="msg msg-user">
      {m.attachments?.length > 0 && (
        <div className="msg-attachments">{m.attachments.map((a) => <AttachmentChip key={a.id} a={a} />)}</div>
      )}
      {editing ? (
        <div className="msg-edit">
          <Textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={Math.min(12, draft.split('\n').length + 1)} autoFocus />
          <div className="row-gap end">
            <Button variant="ghost" size="sm" onClick={() => { setEditing(false); setDraft(m.content); }}>{t('Cancel')}</Button>
            <Button variant="primary" size="sm" disabled={!draft.trim()} onClick={() => { setEditing(false); onEdit(m, draft); }}>{t('Save & submit')}</Button>
          </div>
        </div>
      ) : (
        m.content && <div className="msg-bubble">{m.content}</div>
      )}
      {!editing && (
        <div className="msg-actions user">
          {settings.show_timestamps && <span className="msg-time">{dateTime(m.created_at)}</span>}
          <CopyIcon text={m.content} />
          {!streaming && <IconButton icon="edit" label={t('Edit message')} onClick={() => setEditing(true)} />}
        </div>
      )}
    </div>
  );
}

function CopyIcon({ text }) {
  const [done, setDone] = useState(false);
  return (
    <IconButton icon={done ? 'check' : 'copy'} label={t('Copy')} onClick={async () => {
      try {
        await navigator.clipboard.writeText(text || '');
        setDone(true);
        setTimeout(() => setDone(false), 1400);
      } catch { /* clipboard denied */ }
    }} />
  );
}

// ---------- Agent tool steps ----------
const CALL_STATUS = {
  running: ['accent', tk('Running')], done: ['success', tk('Done')], error: ['error', tk('Failed')],
  awaiting_approval: ['warn', tk('Needs approval')], denied: ['neutral', tk('Denied')], cancelled: ['neutral', tk('Cancelled')],
};

function ToolCall({ call, onDecide, disabled }) {
  const [busy, setBusy] = useState(null);
  const [tone, label] = CALL_STATUS[call.status] || ['neutral', call.status];
  const link = call.status === 'done' ? resultLink(call) : null;
  const decide = async (decision) => {
    setBusy(decision);
    try {
      await onDecide(call, decision);
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className={cx('tool-call', `is-${call.status}`)}>
      <details open={call.status === 'awaiting_approval'}>
        <summary>
          <Icon name={toolIcon(call.name)} size={14} />
          <strong className="tool-call-title">{describeCall(call)}</strong>
          {link && <Link className="tool-call-open" to={link} onClick={(e) => e.stopPropagation()}>{t('Open')} <Icon name="external" size={12} /></Link>}
          <span className="tool-call-spacer" />
          <Badge tone={tone}>{t(label)}</Badge>
          {call.status === 'running' && <Spinner size={12} />}
        </summary>
        <div className="tool-call-body">
          <div className="tool-call-label">{t('Arguments')}</div>
          <pre>{JSON.stringify(call.args, null, 2)}</pre>
          {call.output != null && (
            <>
              <div className="tool-call-label">{t('Result')}{call.ms != null && <span className="muted"> · {call.ms} ms</span>}</div>
              <pre>{call.output}</pre>
            </>
          )}
        </div>
      </details>
      {call.status === 'awaiting_approval' && (
        <div className="approval-card" role="group" aria-label={t('Approval request')}>
          <Icon name="shield" size={16} />
          <div className="approval-text">
            <strong>{t('RonGPT wants to run "{tool}".', { tool: t(call.label || call.name) })}</strong>
            <span>{t('Check the arguments above. Nothing happens until you approve.')}</span>
          </div>
          <Button size="sm" variant="ghost" disabled={disabled || Boolean(busy)} loading={busy === 'deny'} onClick={() => decide('deny')}>{t('Deny')}</Button>
          <Button size="sm" variant="primary" disabled={disabled || Boolean(busy)} loading={busy === 'approve'} onClick={() => decide('approve')}>{t('Approve')}</Button>
        </div>
      )}
    </div>
  );
}

function AssistantMessage({ m, isLast, streaming, onRegenerate, onFeedback, onOpenCode, onDecide, modelName, activity }) {
  const { settings } = useApp();
  const blocks = useMemo(() => (m.status === 'streaming' ? [] : extractCodeBlocks(m.content)
    .map((b) => ({ ...b, type: artifactTypeForLang(b.lang, b.code) }))
    .filter((b) => ['html', 'svg', 'react'].includes(b.type))), [m.content, m.status]);
  const openCode = useCallback((b) => onOpenCode({ ...b, messageId: m.id }), [onOpenCode, m.id]);
  const hasSteps = m.steps?.some((s) => s.calls?.length);
  const plan = useMemo(() => latestPlan(m.steps), [m.steps]);
  const tokens = usageTokens(m.usage);
  const live = m.status === 'streaming' && isLast && streaming && activity;
  return (
    <div className="msg msg-assistant">
      {plan && <PlanCard plan={plan} />}
      {hasSteps ? m.steps.map((s, i) => (
        <div key={i} className="agent-step">
          {s.text && <Markdown content={s.text} onOpenCode={openCode} />}
          <CallList calls={s.calls.filter((c) => c.name !== 'update_plan' || c.status === 'error')}
            renderCall={(c) => <ToolCall key={c.id} call={c} disabled={streaming} onDecide={(call, d) => onDecide(m, call, d)} />} />
        </div>
      )) : m.content ? <Markdown content={m.content} onOpenCode={openCode} /> : null}
      {live && <LiveStatus activity={activity} />}
      {hasSteps && m.status !== 'streaming' && <FilesSummary steps={m.steps} />}
      {m.status === 'stopped' && <div className="msg-note">{t('Generation stopped.')}</div>}
      {m.status === 'awaiting_approval' && <div className="msg-note">{t('Waiting for your approval. The agent continues after you answer every request.')}</div>}
      {m.error && m.status !== 'error' && <div className="msg-note">{m.error}</div>}
      {m.status === 'error' && (
        <div className="msg-error" role="alert">
          <Icon name="alert" size={15} />
          <div><strong>{t('The AI provider returned an error.')}</strong><div>{m.error}</div></div>
          {isLast && !streaming && <Button size="sm" icon="refresh" onClick={() => onRegenerate(m)}>{t('Retry')}</Button>}
        </div>
      )}
      {blocks.length > 0 && (
        <div className="artifact-cards">
          {blocks.map((b, i) => (
            <button key={i} type="button" className="artifact-card" onClick={() => openCode(b)}>
              <span className="artifact-card-icon"><Icon name="code" size={16} /></span>
              <span><strong>{b.type === 'react' ? t('React component') : b.type === 'svg' ? t('SVG graphic') : t('HTML page')}</strong><small>{t('Click to preview')}</small></span>
            </button>
          ))}
        </div>
      )}
      {m.status !== 'streaming' && (
        <div className="msg-actions">
          <CopyIcon text={m.content} />
          {!streaming && <IconButton icon="refresh" label={t('Regenerate')} onClick={() => onRegenerate(m)} />}
          <IconButton icon="thumbUp" label={t('Good response')} active={m.feedback === 1} onClick={() => onFeedback(m, m.feedback === 1 ? 0 : 1)} />
          <IconButton icon="thumbDown" label={t('Bad response')} active={m.feedback === -1} onClick={() => onFeedback(m, m.feedback === -1 ? 0 : -1)} />
          {(modelName || settings.show_timestamps || tokens) && (
            <span className="msg-time">{[modelName, tokens && `↑ ${fmtTokens(tokens.input)} · ↓ ${fmtTokens(tokens.output)} ${t('tokens')}`, settings.show_timestamps && dateTime(m.created_at)].filter(Boolean).join(' · ')}</span>
          )}
        </div>
      )}
    </div>
  );
}

// ---------- Conversation ----------
// `embedded` renders the chat inside another page (the Code workspace) without
// the artifact side panel; `onTurnEnd` fires after every finished reply.
export function Conversation({ id, embedded = false, onTurnEnd }) {
  const { upsertConversation, models, settings, refreshModels, removeConversation } = useApp();
  const location = useLocation();
  const navigate = useNavigate();
  const toast = useToast();
  const dialog = useDialog();
  const actions = useConversationActions();
  const [conv, setConv] = useState(null);
  const [messages, setMessages] = useState([]);
  const [error, setError] = useState(null);
  const [streaming, setStreaming] = useState(false);
  const [notConfigured, setNotConfigured] = useState(false);
  const [modelId, setModelId] = useState(null);
  const [panel, setPanel] = useState(null);
  const [activity, setActivity] = useState(null);
  const ctrlRef = useRef(null);
  const scrollRef = useRef(null);
  const stickRef = useRef(true);
  const composerRef = useRef(null);
  const initialSent = useRef(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const data = await api.get(`/api/conversations/${id}`);
      setConv(data);
      setMessages(data.messages);
      setModelId((m) => m || data.model_id || settings.default_model_id || null);
      return data;
    } catch (e) {
      setError(e);
      return null;
    }
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    load().then((data) => {
      const initial = location.state?.initial;
      if (data && initial && !initialSent.current && data.messages.length === 0) {
        initialSent.current = true;
        navigate(location.pathname, { replace: true, state: null });
        send(initial);
      }
    });
    return () => ctrlRef.current?.abort();
  }, [load]); // eslint-disable-line react-hooks/exhaustive-deps

  const scrollToBottom = (force) => {
    const el = scrollRef.current;
    if (el && (force || stickRef.current)) el.scrollTop = el.scrollHeight;
  };
  useEffect(() => scrollToBottom(), [messages]);

  // The server asked this computer to run a tool in the chat's local folder.
  const handleLocalRequest = async (evt) => {
    const local = window.rongptDesktop?.local;
    let payload = null;
    if (!local) payload = { ok: false, output: 'This folder is on a computer that is reachable only from the RonGPT desktop app.' };
    else if (evt.approval) {
      const a = evt.call.args || {};
      const go = await dialog.confirm({
        title: t('Allow this action on your computer?'),
        message: `${describeCall(evt.call)}\n\n${a.command || a.path || ''}`, confirmLabel: t('Allow'), danger: evt.call.name !== 'edit_file',
      });
      if (!go) payload = { ok: false, denied: true, output: 'The user denied this tool call.' };
    }
    if (!payload) payload = await local.run(evt.folder_id, evt.call.name, evt.call.args, evt.timeout_sec);
    await api.post(`/api/agent/local/${evt.id}`, payload).catch(() => {});
  };

  const runStream = async (url, body) => {
    const ctrl = new AbortController();
    ctrlRef.current = ctrl;
    setStreaming(true);
    setActivity({ phase: 'thinking', round: 0, max: 0, since: Date.now(), started: Date.now(), chars: 0, argChars: 0, inTokens: 0, outTokens: 0, thinking: '' });
    setNotConfigured(false);
    stickRef.current = true;
    let autoOpened = false;
    try {
      for await (const evt of streamNdjson(url, body, { signal: ctrl.signal })) {
        if (evt.type === 'user_message') setMessages((list) => [...list.filter((x) => x.id !== evt.message.id), evt.message]);
        else if (evt.type === 'truncate') setMessages((list) => list.filter((x) => x.seq < evt.from_seq));
        else if (evt.type === 'title') {
          setConv((c) => ({ ...c, title: evt.title }));
          upsertConversation({ ...conv, id, title: evt.title, updated_at: Date.now(), pinned: conv?.pinned || false });
        } else if (evt.type === 'assistant_start') {
          setMessages((list) => (list.some((x) => x.id === evt.message.id)
            ? list.map((x) => (x.id === evt.message.id ? { ...x, ...evt.message } : x)) : [...list, evt.message]));
        } else if (evt.type === 'local_tool_request') {
          await handleLocalRequest(evt);
        } else if (evt.type === 'status') {
          setActivity((a) => ({
            ...a, phase: evt.phase, round: evt.round, max: evt.max, call: evt.call || null, preparing: null, argChars: 0,
            thinking: evt.phase === 'thinking' ? '' : a?.thinking,
            since: a && a.phase === evt.phase && a.call?.id === evt.call?.id ? a.since : Date.now(),
          }));
        } else if (evt.type === 'thinking') {
          setActivity((a) => a && ({ ...a, thinking: `${a.thinking || ''}${evt.text}`.slice(-8000), chars: a.chars + evt.text.length }));
        } else if (evt.type === 'tool_progress') {
          setActivity((a) => a && ({ ...a, phase: 'preparing', preparing: { name: evt.name, label: evt.label, chars: evt.chars }, argChars: evt.chars }));
        } else if (evt.type === 'usage') {
          const u = usageTokens(evt.usage);
          if (u) setActivity((a) => a && ({ ...a, inTokens: u.input, outTokens: u.output, chars: 0, argChars: 0 }));
        } else if (evt.type === 'delta' || evt.type === 'tool_call' || evt.type === 'tool_result' || evt.type === 'approval_required') {
          if (evt.type === 'delta') setActivity((a) => a && ({ ...a, phase: 'writing', chars: a.chars + evt.text.length }));
          else if (evt.type === 'tool_call') setActivity((a) => a && ({ ...a, chars: a.chars + a.argChars, argChars: 0 }));
          setMessages((list) => {
            const copy = [...list];
            const last = copy[copy.length - 1];
            if (evt.type === 'delta') copy[copy.length - 1] = appendText(last, evt.text);
            else if (evt.type === 'tool_call') copy[copy.length - 1] = addCall(last, evt.call);
            else copy[copy.length - 1] = updateCall(last, evt.call);
            return copy;
          });
        } else if (evt.type === 'done') {
          setMessages((list) => list.map((x) => (x.id === evt.message.id ? evt.message : x)));
          onTurnEnd?.(evt.message);
          if (!embedded && settings.chat_auto_open_artifacts && !autoOpened) {
            const b = extractCodeBlocks(evt.message.content).map((x) => ({ ...x, type: artifactTypeForLang(x.lang, x.code) }))
              .find((x) => ['html', 'svg', 'react'].includes(x.type));
            if (b) {
              autoOpened = true;
              setPanel({ ...b, messageId: evt.message.id });
            }
          }
        }
      }
    } catch (e) {
      if (e.name === 'AbortError') {
        setMessages((list) => list.map((m, i) => (i === list.length - 1 && m.status === 'streaming' ? { ...m, status: 'stopped' } : m)));
      } else if (e instanceof ApiError && e.code === 'AI_NOT_CONFIGURED') {
        setNotConfigured(true);
        refreshModels().catch(() => {});
        return 'not_configured';
      } else toast.error(e);
    } finally {
      setStreaming(false);
      setActivity(null);
      ctrlRef.current = null;
      // Sync the sidebar with the server's view (title may have been set during the stream).
      api.get(`/api/conversations/${id}`).then(({ messages: _m, project: _p, ...fresh }) => upsertConversation(fresh)).catch(() => {});
    }
    return 'ok';
  };

  const effortNow = () => {
    const model = models.find((x) => x.id === modelId) || models.find((x) => x.is_default) || models[0];
    return model ? getEffort(model) : null;
  };
  const send = async ({ content, attachments }) => {
    const result = await runStream(`/api/conversations/${id}/messages`, {
      content, attachments: attachments.map((a) => a.id), model_id: modelId, reasoning_effort: effortNow(),
    });
    if (result === 'not_configured') {
      composerRef.current?.setText(content);
      const fresh = await api.get(`/api/conversations/${id}`).catch(() => null);
      if (fresh && fresh.messages.length === 0 && location.state?.created) {
        await api.del(`/api/conversations/${id}`).catch(() => {});
        removeConversation(id);
      }
    }
  };
  const decide = async (m, call, decision) => {
    try {
      const r = await api.post(`/api/agent/approvals/${call.approval_id}`, { decision });
      setMessages((list) => list.map((x) => (x.id === m.id ? updateCall(x, r.call) : x)));
      if (r.remaining === 0) await runStream(`/api/conversations/${id}/messages/${m.id}/continue`, {});
    } catch (e) {
      toast.error(e);
      load();
    }
  };
  const regenerate = (m) => runStream(`/api/conversations/${id}/regenerate`, { message_id: m.id, model_id: modelId, reasoning_effort: effortNow() });
  const edit = (m, content) => runStream(`/api/conversations/${id}/messages/${m.id}/edit`, { content, model_id: modelId, reasoning_effort: effortNow() });
  const feedback = async (m, value) => {
    setMessages((list) => list.map((x) => (x.id === m.id ? { ...x, feedback: value } : x)));
    try {
      await api.post(`/api/conversations/${id}/messages/${m.id}/feedback`, { value });
      if (value) toast.success(t('Thanks for the feedback.'));
    } catch (e) {
      toast.error(e);
    }
  };
  const openCode = useCallback(({ lang, code, messageId }) => {
    const type = artifactTypeForLang(lang, code);
    setPanel({ lang, code, type: type === 'code' && lang === 'markdown' ? 'markdown' : type, messageId });
  }, []);

  const changeFolder = async (f) => {
    try {
      await api.patch(`/api/conversations/${id}`, {
        workspace_id: f?.kind === 'server' ? f.id : null, local_folder: f?.kind === 'local' ? { id: f.id, name: f.name } : null,
      });
      await load();
    } catch (e) {
      toast.error(e);
    }
  };

  const changeModel = async (mid) => {
    setModelId(mid);
    api.patch(`/api/conversations/${id}`, { model_id: mid }).catch(() => {});
  };

  if (error) return <div className="page"><ErrorState error={error} onRetry={load} /></div>;

  const modelName = (mid) => models.find((x) => x.id === mid)?.name;

  return (
    <div className={cx('chat', panel && 'has-panel', embedded && 'is-embedded')}>
      <div className="chat-column">
        <header className="chat-header">
          <div className="chat-title">
            {conv?.project && <Link to={`/projects/${conv.project.id}`} className="crumb"><Icon name="folder" size={13} />{conv.project.name}</Link>}
            {conv?.project && <span className="crumb-sep">/</span>}
            {conv ? <button type="button" className="chat-title-btn" onClick={() => actions.rename(conv).then(load)}>{chatTitle(conv.title)}</button> : <Skeleton width={180} />}
          </div>
          {conv && !embedded && (
            <FolderPicker value={conv.local_folder ? { kind: 'local', ...conv.local_folder } : conv.workspace_id ? { kind: 'server', id: conv.workspace_id } : null} onChange={changeFolder} />
          )}
          {conv && (
            <Menu align="end" trigger={<IconButton icon="dots" label={t('Conversation actions')} />} items={[
              { label: conv.pinned ? t('Unpin') : t('Pin'), icon: 'pin', onClick: () => actions.pin(conv).then(load) },
              { label: t('Rename'), icon: 'edit', onClick: () => actions.rename(conv).then(load) },
              {
                label: t('Export as Markdown'), icon: 'download', onClick: async () => {
                  const r = await api.raw('GET', `/api/conversations/${id}/export`);
                  downloadBlob(await r.blob(), `${safeFilename(conv.title, 'chat')}.md`);
                },
              },
              { label: t('Archive'), icon: 'archive', onClick: () => actions.archive(conv) },
              '-',
              { label: t('Delete'), icon: 'trash', danger: true, onClick: () => actions.remove(conv) },
            ]} />
          )}
        </header>
        <div className="chat-scroll" ref={scrollRef} onScroll={(e) => {
          const el = e.currentTarget;
          stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}>
          <div className="chat-thread">
            {!conv && <div className="thread-skeleton"><Skeleton width="60%" height={18} /><Skeleton width="85%" /><Skeleton width="70%" /></div>}
            {messages.map((m, i) => (m.role === 'user'
              ? <UserMessage key={m.id} m={m} onEdit={edit} streaming={streaming} />
              : <AssistantMessage key={m.id} m={m} isLast={i === messages.length - 1} streaming={streaming}
                onRegenerate={regenerate} onFeedback={feedback} onOpenCode={openCode} onDecide={decide} modelName={modelName(m.model_id)} activity={activity} />))}
            {notConfigured && <AiNotice compact />}
          </div>
        </div>
        <div className="chat-composer-wrap">
          <Composer ref={composerRef} onSend={send} onStop={() => ctrlRef.current?.abort()} streaming={streaming}
            placeholder={t('Reply to RonGPT…')} modelId={modelId} onModelChange={changeModel} projectId={conv?.project_id} autoFocus />
          <div className="composer-note">{t('RonGPT can make mistakes. Verify important information.')}</div>
        </div>
      </div>
      {panel && !embedded && <ArtifactPanel panel={panel} onClose={() => setPanel(null)} conversationId={id} projectId={conv?.project_id} />}
    </div>
  );
}

// ---------- New chat (welcome) ----------
function NewChat() {
  const { user, aiConfigured, models, settings, upsertConversation, conversations } = useApp();
  const [params] = useSearchParams();
  const projectId = params.get('project');
  const navigate = useNavigate();
  const location = useLocation();
  const toast = useToast();
  const initialAttachments = location.state?.attach ? [location.state.attach] : undefined;
  const [modelId, setModelId] = useState(settings.default_model_id || null);
  const [project, setProject] = useState(null);
  const [folder, setFolder] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (projectId) api.get(`/api/projects/${projectId}`).then(setProject).catch(() => setProject(null));
    else setProject(null);
  }, [projectId]);

  const start = async (payload) => {
    if (!aiConfigured) return;
    setBusy(true);
    try {
      const conv = await api.post('/api/conversations', { project_id: projectId || null, model_id: modelId,
        workspace_id: folder?.kind === 'server' ? folder.id : null, local_folder: folder?.kind === 'local' ? { id: folder.id, name: folder.name } : null });
      upsertConversation(conv);
      navigate(`/chat/${conv.id}`, { state: { initial: payload, created: true } });
    } catch (e) {
      toast.error(e);
      setBusy(false);
    }
  };

  const suggestions = [
    [t('Write'), t('Draft a clear project update for my team')],
    [t('Learn'), t('Explain how public-key cryptography works')],
    [t('Code'), t('Build a responsive HTML pricing page')],
    [t('Analyze'), t('Help me structure a data analysis plan')],
  ];
  const composerRef = useRef(null);

  return (
    <div className="welcome">
      <div className="welcome-inner">
        {project && (
          <Link to={`/projects/${project.id}`} className="welcome-project"><Icon name="folder" size={14} /> {project.name}</Link>
        )}
        <h1 className="welcome-title">{greeting(user?.name)}</h1>
        {!aiConfigured && <AiNotice />}
        {aiConfigured && <div className="welcome-folder"><FolderPicker value={folder} onChange={setFolder} /></div>}
        <Composer ref={composerRef} onSend={start} disabled={!aiConfigured || busy} modelId={modelId} onModelChange={setModelId}
          projectId={projectId} autoFocus initialAttachments={initialAttachments} placeholder={aiConfigured ? t('How can I help you today?') : t('Chat is unavailable until an AI provider is configured')} />
        {aiConfigured && (
          <div className="suggestions">
            {suggestions.map(([k, s]) => (
              <button key={k} type="button" className="suggestion" title={s} onClick={() => composerRef.current?.setText(s)}>
                <span>{k}</span>
              </button>
            ))}
          </div>
        )}
        {models.length > 0 && conversations.length > 0 && (
          <div className="welcome-recent">
            <h2>{t('Recent chats')}</h2>
            <div className="recent-grid">
              {conversations.slice(0, 6).map((c) => (
                <Link key={c.id} to={`/chat/${c.id}`} className="recent-card">
                  <Icon name="chat" size={14} />
                  <span>{chatTitle(c.title)}</span>
                </Link>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default function ChatPage() {
  const { id } = useParams();
  return id ? <Conversation key={id} id={id} /> : <NewChat />;
}
