import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { uploadFiles } from '../lib/api.js';
import { useApp } from '../lib/store.jsx';
import { formatBytes } from '../lib/format.js';
import { Icon } from './icons.jsx';
import { Menu, Spinner, cx, useToast } from './ui.jsx';
import { t } from '../i18n/index.js';
import { EFFORT_LABELS, useEffort } from '../lib/effort.js';
export function ModelPicker({ value, onChange, compact }) {
  const { models, can } = useApp();
  const navigate = useNavigate();
  const current = models.find((m) => m.id === value) || models.find((m) => m.is_default) || models[0];
  if (!models.length) {
    return (
      <button type="button" className="model-pill is-empty" onClick={() => can('admin.providers') && navigate('/settings/ai')}
        title={can('admin.providers') ? t('Configure an AI provider') : t('No AI model is configured')}>
        <Icon name="cpu" size={14} /> {t('No model configured')}
      </button>
    );
  }
  return (
    <Menu align="end" trigger={(
      <button type="button" className="model-pill" aria-label={t('Select model')}>
        <span>{current?.name}</span><Icon name="chevronDown" size={13} />
      </button>
    )}
    items={[
      ...models.map((m) => ({
        label: `${m.id === current?.id ? '✓ ' : ''}${m.name}`, hint: compact ? undefined : m.provider_name, onClick: () => onChange(m.id),
      })),
      ...(can('admin.providers') ? ['-', { label: t('Manage models'), icon: 'settings', onClick: () => navigate('/settings/ai') }] : []),
    ]} />
  );
}

// Reasoning depth picker; only shown for models that declare reasoning efforts.
export function EffortPicker({ modelId }) {
  const { models } = useApp();
  const model = models.find((m) => m.id === modelId) || models.find((m) => m.is_default) || models[0];
  const [effort, setEffort, options] = useEffort(model);
  if (options.length < 2) return null;
  return (
    <Menu align="end" trigger={(
      <button type="button" className="model-pill effort-pill" aria-label={t('Reasoning effort')} title={t('Reasoning effort')}>
        <Icon name="cpu" size={13} /><span>{t(EFFORT_LABELS[effort] || effort)}</span><Icon name="chevronDown" size={13} />
      </button>
    )}
    items={options.map((o) => ({ label: `${o === effort ? '✓ ' : ''}${t(EFFORT_LABELS[o] || o)}`, onClick: () => setEffort(o) }))} />
  );
}

export function AttachmentChip({ a, onRemove }) {
  const warn = a.parse_status && !['parsed', 'not_applicable'].includes(a.parse_status);
  return (
    <div className={cx('attach-chip', a.uploading && 'is-uploading', a.error && 'is-error')}
      title={a.error || (warn ? t('This file\'s contents cannot be read by RonGPT; only its name will be referenced.') : a.name)}>
      <Icon name={a.category === 'image' ? 'image' : 'file'} size={14} />
      <span className="attach-name">{a.name}</span>
      <span className="attach-meta">
        {a.uploading ? `${Math.round((a.progress || 0) * 100)}%` : a.error ? t('Failed') : warn ? t('Not readable') : formatBytes(a.size)}
      </span>
      {a.uploading && <Spinner size={12} />}
      {onRemove && <button type="button" aria-label={t('Remove {name}', { name: a.name })} onClick={onRemove}><Icon name="close" size={12} /></button>}
    </div>
  );
}

const Composer = forwardRef(function Composer({
  onSend, onStop, streaming, disabled, placeholder: placeholderProp, modelId, onModelChange, projectId, autoFocus, footer,
  initialAttachments,
}, ref) {
  const { settings, can } = useApp();
  const placeholder = placeholderProp || t('How can I help you today?');
  const toast = useToast();
  const [text, setText] = useState('');
  const [attachments, setAttachments] = useState(() => initialAttachments || []);
  const [dragging, setDragging] = useState(false);
  const taRef = useRef(null);
  const fileRef = useRef(null);
  const dragDepth = useRef(0);

  useLayoutEffect(() => {
    const ta = taRef.current;
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(ta.scrollHeight, 320)}px`;
  }, [text]);

  useEffect(() => {
    if (autoFocus) taRef.current?.focus();
  }, [autoFocus]);

  const addFiles = async (fileList) => {
    if (!can('files.use')) return toast.error(t('Your role cannot upload files.'));
    const files = [...fileList];
    if (!files.length) return;
    const temp = files.map((f) => ({ tempId: Math.random().toString(36).slice(2), name: f.name, size: f.size, uploading: true, progress: 0 }));
    setAttachments((a) => [...a, ...temp]);
    try {
      const created = await uploadFiles(files, {
        projectId,
        onProgress: (p) => setAttachments((a) => a.map((x) => (temp.some((t) => t.tempId === x.tempId) ? { ...x, progress: p } : x))),
      });
      setAttachments((a) => [...a.filter((x) => !temp.some((t) => t.tempId === x.tempId)), ...created]);
    } catch (err) {
      setAttachments((a) => a.map((x) => (temp.some((t) => t.tempId === x.tempId) ? { ...x, uploading: false, error: err.message } : x)));
      toast.error(err);
    }
  };

  useImperativeHandle(ref, () => ({
    addFiles,
    setText: (t) => {
      setText(t);
      setTimeout(() => taRef.current?.focus(), 0);
    },
    focus: () => taRef.current?.focus(),
  }));

  const ready = attachments.filter((a) => a.id && !a.error);
  const uploading = attachments.some((a) => a.uploading);
  const canSend = !disabled && !streaming && !uploading && (text.trim() || ready.length);

  const submit = () => {
    if (!canSend) return;
    onSend({ content: text.trim(), attachments: ready });
    setText('');
    setAttachments([]);
  };

  const onKeyDown = (e) => {
    const enterSends = settings.send_with_enter !== false;
    if (e.key === 'Enter' && !e.isComposing) {
      if ((enterSends && !e.shiftKey) || (!enterSends && (e.ctrlKey || e.metaKey))) {
        e.preventDefault();
        submit();
      }
    }
  };

  return (
    <div className={cx('composer', dragging && 'is-dragging')}
      onDragEnter={(e) => {
        if (![...(e.dataTransfer?.types || [])].includes('Files')) return;
        dragDepth.current++;
        setDragging(true);
      }}
      onDragOver={(e) => e.preventDefault()}
      onDragLeave={() => {
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (!dragDepth.current) setDragging(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        dragDepth.current = 0;
        setDragging(false);
        if (e.dataTransfer?.files?.length) addFiles(e.dataTransfer.files);
      }}>
      {dragging && <div className="drop-hint"><Icon name="upload" size={18} /> {t('Drop files to attach')}</div>}
      {attachments.length > 0 && (
        <div className="attach-row">
          {attachments.map((a) => (
            <AttachmentChip key={a.id || a.tempId} a={a} onRemove={a.uploading ? null : () => setAttachments((list) => list.filter((x) => x !== a))} />
          ))}
        </div>
      )}
      <textarea ref={taRef} className="composer-input" rows={1} value={text} placeholder={placeholder} disabled={disabled}
        onChange={(e) => setText(e.target.value)} onKeyDown={onKeyDown} aria-label={t('Message')}
        onPaste={(e) => {
          const files = [...(e.clipboardData?.files || [])];
          if (files.length) {
            e.preventDefault();
            addFiles(files);
          }
        }} />
      <div className="composer-bar">
        <div className="composer-left">
          {can('files.use') && (
            <>
              <button type="button" className="icon-btn" aria-label={t('Attach files')} title={t('Attach files')} onClick={() => fileRef.current?.click()} disabled={disabled}>
                <Icon name="paperclip" size={17} />
              </button>
              <input ref={fileRef} type="file" multiple hidden onChange={(e) => {
                addFiles(e.target.files);
                e.target.value = '';
              }} />
            </>
          )}
          {footer}
        </div>
        <div className="composer-right">
          {onModelChange && <EffortPicker modelId={modelId} />}
          {onModelChange && <ModelPicker value={modelId} onChange={onModelChange} />}
          {streaming ? (
            <button type="button" className="send-btn is-stop" onClick={onStop} aria-label={t('Stop generating')} title={t('Stop generating')}>
              <Icon name="stop" size={14} strokeWidth={2.5} />
            </button>
          ) : (
            <button type="button" className="send-btn" onClick={submit} disabled={!canSend} aria-label={t('Send message')} title={t('Send message')}>
              <Icon name="send" size={16} strokeWidth={2} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
});

export default Composer;
