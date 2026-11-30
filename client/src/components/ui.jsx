// Shared component system.
import { Component, createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './icons.jsx';
import { t } from '../i18n/index.js';
export function cx(...c) {
  return c.filter(Boolean).join(' ');
}

export function Button({ variant = 'secondary', size = 'md', icon, iconRight, loading, children, className, ...rest }) {
  return (
    <button type="button" className={cx('btn', `btn-${variant}`, `btn-${size}`, loading && 'is-loading', className)}
      disabled={loading || rest.disabled} {...rest}>
      {loading ? <Spinner size={14} /> : icon && <Icon name={icon} size={size === 'sm' ? 14 : 16} />}
      {children && <span>{children}</span>}
      {iconRight && <Icon name={iconRight} size={14} />}
    </button>
  );
}

export function IconButton({ icon, label, size = 16, active, className, ...rest }) {
  return (
    <button type="button" className={cx('icon-btn', active && 'is-active', className)} aria-label={label} title={label} {...rest}>
      <Icon name={icon} size={size} />
    </button>
  );
}

export function Spinner({ size = 16 }) {
  return <span className="spinner" style={{ width: size, height: size }} role="status" aria-label={t('Loading')} />;
}

export function Field({ label, hint, error, children, htmlFor, className }) {
  return (
    <div className={cx('field', error && 'has-error', className)}>
      {label && <label className="field-label" htmlFor={htmlFor}>{label}</label>}
      {children}
      {error ? <div className="field-error" role="alert">{error}</div> : hint && <div className="field-hint">{hint}</div>}
    </div>
  );
}

export function Input({ label, hint, error, className, id, ...rest }) {
  const auto = useId();
  const fid = id || auto;
  const input = <input id={fid} className={cx('input', className)} aria-invalid={Boolean(error)} {...rest} />;
  if (!label && !hint && !error) return input;
  return <Field label={label} hint={hint} error={error} htmlFor={fid}>{input}</Field>;
}

export function Textarea({ label, hint, error, className, id, ...rest }) {
  const auto = useId();
  const fid = id || auto;
  const el = <textarea id={fid} className={cx('input textarea', className)} aria-invalid={Boolean(error)} {...rest} />;
  if (!label && !hint && !error) return el;
  return <Field label={label} hint={hint} error={error} htmlFor={fid}>{el}</Field>;
}

export function Select({ label, hint, error, options, className, id, ...rest }) {
  const auto = useId();
  const fid = id || auto;
  const el = (
    <div className="select-wrap">
      <select id={fid} className={cx('input select', className)} {...rest}>
        {options.map((o) => (typeof o === 'string'
          ? <option key={o} value={o}>{o}</option>
          : <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option>))}
      </select>
      <Icon name="chevronDown" size={14} className="select-caret" />
    </div>
  );
  if (!label && !hint && !error) return el;
  return <Field label={label} hint={hint} error={error} htmlFor={fid}>{el}</Field>;
}

export function Switch({ checked, onChange, label, description, disabled }) {
  const id = useId();
  return (
    <div className={cx('switch-row', disabled && 'is-disabled')}>
      <div className="switch-text">
        <label htmlFor={id} className="switch-label">{label}</label>
        {description && <div className="switch-desc">{description}</div>}
      </div>
      <button id={id} type="button" role="switch" aria-checked={Boolean(checked)} disabled={disabled}
        className={cx('switch', checked && 'is-on')} onClick={() => onChange(!checked)}>
        <span className="switch-thumb" />
      </button>
    </div>
  );
}

export function Checkbox({ checked, onChange, label, disabled }) {
  return (
    <label className={cx('checkbox', disabled && 'is-disabled')}>
      <input type="checkbox" checked={Boolean(checked)} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className="checkbox-box"><Icon name="check" size={12} strokeWidth={2.4} /></span>
      {label && <span>{label}</span>}
    </label>
  );
}

export function Badge({ tone = 'neutral', children }) {
  return <span className={cx('badge', `badge-${tone}`)}>{children}</span>;
}

export function StatusDot({ status }) {
  const tone = { pass: 'ok', ok: 'ok', connected: 'ok', warn: 'warn', untested: 'muted', fail: 'err', error: 'err' }[status] || 'muted';
  return <span className={cx('status-dot', `dot-${tone}`)} aria-hidden="true" />;
}

export function Skeleton({ width, height = 14, className, style }) {
  return <span className={cx('skeleton', className)} style={{ width, height, ...style }} aria-hidden="true" />;
}

export function SkeletonList({ rows = 5 }) {
  return (
    <div className="skeleton-list" aria-busy="true">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="skeleton-row">
          <Skeleton width={`${40 + ((i * 17) % 40)}%`} />
          <Skeleton width="18%" height={12} />
        </div>
      ))}
    </div>
  );
}

export function EmptyState({ icon = 'info', title, children, action }) {
  return (
    <div className="empty-state">
      <div className="empty-icon"><Icon name={icon} size={22} /></div>
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {action && <div className="empty-action">{action}</div>}
    </div>
  );
}

export function ErrorState({ error, onRetry }) {
  return (
    <div className="empty-state is-error" role="alert">
      <div className="empty-icon"><Icon name="alert" size={22} /></div>
      <h3>{t('Something went wrong')}</h3>
      <p>{error?.message || String(error)}</p>
      {onRetry && <Button onClick={onRetry} icon="refresh">{t('Try again')}</Button>}
    </div>
  );
}

export function Alert({ tone = 'info', title, children, action }) {
  return (
    <div className={cx('alert', `alert-${tone}`)} role={tone === 'error' ? 'alert' : 'status'}>
      <Icon name={tone === 'error' || tone === 'warn' ? 'alert' : 'info'} size={16} />
      <div className="alert-body">
        {title && <strong>{title}</strong>}
        {children && <div>{children}</div>}
      </div>
      {action}
    </div>
  );
}

// ---------- Modal ----------
export function Modal({ open, onClose, title, children, footer, size = 'md', description }) {
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const prev = document.activeElement;
    const t = setTimeout(() => {
      const el = ref.current?.querySelector('[data-autofocus], input, textarea, select, button.btn-primary');
      el?.focus();
    }, 20);
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose?.();
      }
      if (e.key === 'Tab' && ref.current) {
        const f = ref.current.querySelectorAll('button:not([disabled]), [href], input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])');
        if (!f.length) return;
        const first = f[0];
        const last = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      clearTimeout(t);
      document.removeEventListener('keydown', onKey, true);
      prev?.focus?.();
    };
  }, [open, onClose]);
  if (!open) return null;
  return createPortal(
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose?.()}>
      <div className={cx('modal', `modal-${size}`)} role="dialog" aria-modal="true" aria-label={title} ref={ref}>
        {title && (
          <div className="modal-head">
            <div>
              <h2>{title}</h2>
              {description && <p className="modal-desc">{description}</p>}
            </div>
            {onClose && <IconButton icon="close" label={t('Close')} onClick={onClose} />}
          </div>
        )}
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

// ---------- Dialog service (confirm / prompt) ----------
const DialogContext = createContext(null);

export function DialogProvider({ children }) {
  const [state, setState] = useState(null);
  const [value, setValue] = useState('');
  const confirm = useCallback((opts) => new Promise((resolve) => setState({ kind: 'confirm', ...opts, resolve })), []);
  const prompt = useCallback((opts) => {
    setValue(opts.defaultValue || '');
    return new Promise((resolve) => setState({ kind: 'prompt', ...opts, resolve }));
  }, []);
  const close = (result) => {
    state?.resolve(result);
    setState(null);
  };
  return (
    <DialogContext.Provider value={{ confirm, prompt }}>
      {children}
      <Modal open={Boolean(state)} onClose={() => close(state?.kind === 'prompt' ? null : false)} title={state?.title} size="sm"
        footer={(
          <>
            <Button variant="ghost" onClick={() => close(state?.kind === 'prompt' ? null : false)}>{state?.cancelLabel || t('Cancel')}</Button>
            <Button variant={state?.danger ? 'danger' : 'primary'} data-autofocus={state?.kind === 'confirm' ? true : undefined}
              disabled={state?.kind === 'prompt' && state?.required !== false && !value.trim()}
              onClick={() => close(state?.kind === 'prompt' ? value : true)}>
              {state?.confirmLabel || (state?.kind === 'prompt' ? t('Save') : t('Confirm'))}
            </Button>
          </>
        )}>
        {state?.message && <p className="dialog-message">{state.message}</p>}
        {state?.kind === 'prompt' && (
          <form onSubmit={(e) => {
            e.preventDefault();
            if (value.trim() || state.required === false) close(value);
          }}>
            {state.multiline
              ? <Textarea value={value} onChange={(e) => setValue(e.target.value)} label={state.label} rows={4} data-autofocus />
              : <Input value={value} onChange={(e) => setValue(e.target.value)} label={state.label} placeholder={state.placeholder} data-autofocus maxLength={state.maxLength || 200} />}
          </form>
        )}
      </Modal>
    </DialogContext.Provider>
  );
}

export function useDialog() {
  return useContext(DialogContext);
}

// ---------- Toasts ----------
const ToastContext = createContext(null);
let quietToasts = false;
export function setToastsQuiet(v) {
  quietToasts = v;
}

export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const dismiss = useCallback((id) => setToasts((t) => t.filter((x) => x.id !== id)), []);
  const push = useCallback((toast) => {
    const id = Math.random().toString(36).slice(2);
    const t = { id, tone: 'neutral', duration: 4000, ...toast };
    setToasts((list) => [...list.slice(-4), t]);
    if (t.duration) setTimeout(() => dismiss(id), t.duration);
    return id;
  }, [dismiss]);
  const api = useRef(null);
  api.current = {
    show: push,
    success: (message, opts) => (quietToasts && !opts?.action ? null : push({ message, tone: 'success', ...opts })),
    error: (message, opts) => push({ message: message?.message || String(message), tone: 'error', duration: 6000, ...opts }),
    info: (message, opts) => (quietToasts && !opts?.action ? null : push({ message, ...opts })),
    dismiss,
  };
  const stable = useRef({
    show: (...a) => api.current.show(...a), success: (...a) => api.current.success(...a),
    error: (...a) => api.current.error(...a), info: (...a) => api.current.info(...a), dismiss: (...a) => api.current.dismiss(...a),
  });
  return (
    <ToastContext.Provider value={stable.current}>
      {children}
      {createPortal(
        <div className="toasts" aria-live="polite">
          {toasts.map((item) => (
            <div key={item.id} className={cx('toast', `toast-${item.tone}`)}>
              {item.tone === 'success' && <Icon name="check" size={15} />}
              {item.tone === 'error' && <Icon name="alert" size={15} />}
              <span className="toast-msg">{item.message}</span>
              {item.action && (
                <button type="button" className="toast-action" onClick={() => {
                  item.action.onClick();
                  dismiss(item.id);
                }}>{item.action.label}</button>
              )}
              <button type="button" className="toast-close" aria-label={t('Dismiss')} onClick={() => dismiss(item.id)}><Icon name="close" size={13} /></button>
            </div>
          ))}
        </div>,
        document.body,
      )}
    </ToastContext.Provider>
  );
}

export function useToast() {
  return useContext(ToastContext);
}

// ---------- Dropdown menu ----------
export function Menu({ trigger, items, align = 'start', className }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState(null);
  const btnRef = useRef(null);
  const menuRef = useRef(null);

  useLayoutEffect(() => {
    if (!open || !btnRef.current) return;
    const r = btnRef.current.getBoundingClientRect();
    const menuW = 220;
    let left = align === 'end' ? r.right - menuW : r.left;
    left = Math.max(8, Math.min(left, window.innerWidth - menuW - 8));
    const below = r.bottom + 4;
    const estimated = items.length * 36 + 12;
    const top = below + estimated > window.innerHeight - 8 ? Math.max(8, r.top - estimated - 4) : below;
    setPos({ left, top });
  }, [open, align, items.length]);

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => {
      if (!menuRef.current?.contains(e.target) && !btnRef.current?.contains(e.target)) setOpen(false);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') {
        setOpen(false);
        btnRef.current?.focus();
      }
      if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
        e.preventDefault();
        const els = [...(menuRef.current?.querySelectorAll('button:not([disabled])') || [])];
        const i = els.indexOf(document.activeElement);
        const next = e.key === 'ArrowDown' ? els[(i + 1) % els.length] : els[(i - 1 + els.length) % els.length];
        next?.focus();
      }
    };
    const onScroll = () => setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', onScroll);
    setTimeout(() => menuRef.current?.querySelector('button:not([disabled])')?.focus(), 10);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onScroll);
    };
  }, [open]);

  return (
    <>
      <span ref={btnRef} className={cx('menu-trigger', className)} onClick={(e) => {
        e.stopPropagation();
        e.preventDefault();
        setOpen((o) => !o);
      }}>
        {trigger}
      </span>
      {open && pos && createPortal(
        <div className="menu" role="menu" ref={menuRef} style={{ left: pos.left, top: pos.top }}>
          {items.filter(Boolean).map((item, i) => (item === '-'
            ? <div key={`sep${i}`} className="menu-sep" />
            : (
              <button key={item.label} type="button" role="menuitem" className={cx('menu-item', item.danger && 'is-danger')}
                disabled={item.disabled} onClick={(e) => {
                  e.stopPropagation();
                  setOpen(false);
                  item.onClick?.();
                }}>
                {item.icon && <Icon name={item.icon} size={15} />}
                <span>{item.label}</span>
                {item.hint && <kbd>{item.hint}</kbd>}
              </button>
            )))}
        </div>,
        document.body,
      )}
    </>
  );
}

export function Tabs({ tabs, value, onChange, className }) {
  return (
    <div className={cx('tabs', className)} role="tablist">
      {tabs.map((t) => (
        <button key={t.value} type="button" role="tab" aria-selected={value === t.value}
          className={cx('tab', value === t.value && 'is-active')} onClick={() => onChange(t.value)}>
          {t.icon && <Icon name={t.icon} size={14} />}
          {t.label}
          {t.count != null && <span className="tab-count">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function PageHeader({ title, description, actions, back }) {
  return (
    <header className="page-header">
      <div className="page-title">
        {back}
        <div>
          <h1>{title}</h1>
          {description && <p>{description}</p>}
        </div>
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </header>
  );
}

export function CopyButton({ text, label: labelProp, small }) {
  const label = labelProp || t('Copy');
  const [done, setDone] = useState(false);
  const toast = useToast();
  return (
    <button type="button" className={cx('copy-btn', small && 'is-small')} aria-label={label} title={label}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(typeof text === 'function' ? text() : text);
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        } catch {
          toast.error(t('Clipboard access was denied by the browser.'));
        }
      }}>
      <Icon name={done ? 'check' : 'copy'} size={14} />
      {!small && <span>{done ? t('Copied') : label}</span>}
    </button>
  );
}

export function useDebounced(value, delay = 250) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), delay);
    return () => clearTimeout(t);
  }, [value, delay]);
  return v;
}

export function SearchInput({ value, onChange, placeholder: placeholderProp, autoFocus, inputRef }) {
  const placeholder = placeholderProp || t('Search');
  return (
    <div className="search-input">
      <Icon name="search" size={15} />
      <input ref={inputRef} type="search" value={value} placeholder={placeholder} autoFocus={autoFocus}
        onChange={(e) => onChange(e.target.value)} aria-label={placeholder} />
      {value && <button type="button" aria-label={t('Clear search')} onClick={() => onChange('')}><Icon name="close" size={13} /></button>}
    </div>
  );
}

// Contains render errors to the current page instead of blanking the app.
export class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidUpdate(prev) {
    if (prev.resetKey !== this.props.resetKey && this.state.error) this.setState({ error: null });
  }

  render() {
    if (this.state.error) {
      return (
        <div className="page"><div className="page-inner narrow">
          <ErrorState error={new Error(t('This page failed to render: {error}', { error: this.state.error.message }))} onRetry={() => this.setState({ error: null })} />
        </div></div>
      );
    }
    return this.props.children;
  }
}
