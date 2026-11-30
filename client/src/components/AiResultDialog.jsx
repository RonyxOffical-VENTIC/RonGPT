// Runs an AI action and shows its streamed output with apply options.
import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../lib/api.js';
import { runAiTask } from '../lib/aiTask.js';
import Markdown from './Markdown.jsx';
import { Alert, Button, Modal, Spinner } from './ui.jsx';
import { AiNotice } from '../pages/Chat.jsx';
import { t } from '../i18n/index.js';
export default function AiResultDialog({ request, onClose, actions = [] }) {
  const [text, setText] = useState('');
  const [error, setError] = useState(null);
  const [running, setRunning] = useState(false);
  const [notConfigured, setNotConfigured] = useState(false);
  const ctrl = useRef(null);

  useEffect(() => {
    if (!request) return undefined;
    setText('');
    setError(null);
    setNotConfigured(false);
    setRunning(true);
    const c = new AbortController();
    ctrl.current = c;
    runAiTask(request.payload, { onText: setText, signal: c.signal })
      .catch((e) => {
        if (e.name === 'AbortError') return;
        if (e instanceof ApiError && e.code === 'AI_NOT_CONFIGURED') setNotConfigured(true);
        else setError(e.message);
      })
      .finally(() => setRunning(false));
    return () => c.abort();
  }, [request]);

  return (
    <Modal open={Boolean(request)} onClose={() => { ctrl.current?.abort(); onClose(); }} title={request?.title} size="lg"
      footer={(
        <>
          {running && <Button variant="ghost" onClick={() => ctrl.current?.abort()}>{t('Stop')}</Button>}
          <Button variant="ghost" onClick={() => { ctrl.current?.abort(); onClose(); }}>{t('Close')}</Button>
          {!running && text && actions.map((a) => (
            <Button key={a.label} variant={a.primary ? 'primary' : 'secondary'} onClick={() => { a.onClick(text); onClose(); }}>{a.label}</Button>
          ))}
        </>
      )}>
      {notConfigured && <AiNotice compact />}
      {error && <Alert tone="error" title={t('The AI action failed')}>{error}</Alert>}
      {!notConfigured && !error && !text && running && <div className="center-pad"><Spinner /> <span className="muted">{t('Waiting for the model…')}</span></div>}
      {text && <div className="ai-result"><Markdown content={text} /></div>}
    </Modal>
  );
}
