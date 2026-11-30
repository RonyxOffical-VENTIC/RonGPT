import { tr } from '../lib/i18n.js';

// Minimal Server-Sent Events reader for streaming HTTP responses (fetch API).
export async function* readSse(response, signal) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      if (signal?.aborted) break;
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buffer.search(/\r?\n\r?\n/)) >= 0) {
        const raw = buffer.slice(0, idx);
        buffer = buffer.slice(idx + (buffer[idx] === '\r' ? 4 : 2));
        let event = 'message';
        const data = [];
        for (const line of raw.split(/\r?\n/)) {
          if (line.startsWith('event:')) event = line.slice(6).trim();
          else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
        }
        if (data.length) yield { event, data: data.join('\n') };
      }
    }
  } finally {
    reader.releaseLock?.();
  }
}

export async function errorFromResponse(response) {
  let text = '';
  try {
    text = await response.text();
  } catch {
    /* ignore */
  }
  let message = text;
  try {
    const j = JSON.parse(text);
    message = j.error?.message || j.message || j.error || text;
  } catch {
    /* not json */
  }
  const err = new Error(tr('Provider returned HTTP {status}', { status: response.status }) + (message ? `: ${String(message).slice(0, 500)}` : ''));
  err.status = response.status;
  return err;
}
