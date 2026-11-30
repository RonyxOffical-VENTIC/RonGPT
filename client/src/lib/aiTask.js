// Client for document/table AI actions. Streams real provider output.
import { streamNdjson } from './api.js';

export async function runAiTask(payload, { onText, signal }) {
  let text = '';
  for await (const evt of streamNdjson('/api/ai/task', payload, { signal })) {
    if (evt.type === 'delta') {
      text += evt.text;
      onText?.(text);
    } else if (evt.type === 'error') throw new Error(evt.error);
  }
  return text;
}
