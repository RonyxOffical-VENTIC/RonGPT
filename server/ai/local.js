// Tool calls for a folder on the user's own computer. The server cannot reach
// that disk, so it asks the desktop app (over the open chat stream) to run the
// call and waits for the answer, which the app posts to /api/agent/local/:id.
import { uuid } from '../lib/crypto.js';

export const LOCAL_TOOLS = new Set(['list_files', 'read_file', 'write_file', 'edit_file', 'delete_file', 'search_files', 'run_command']);
const APPROVAL_WAIT_MS = 10 * 60_000;
const pending = new Map();

// Resolves to { ok, output, denied }. `approval` makes the app ask the user first.
export function requestLocal({ send, userId, signal, folder, call, label, approval, timeoutMs = 60_000 }) {
  return new Promise((resolve) => {
    const id = uuid();
    const wait = (approval ? APPROVAL_WAIT_MS : 0) + timeoutMs + 15_000;
    const done = (result) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      pending.delete(id);
      resolve(result);
    };
    const onAbort = () => done({ ok: false, output: 'Cancelled.' });
    const timer = setTimeout(() => done({ ok: false, output: 'The RonGPT desktop app did not answer in time. Is it still open on the computer that owns the folder?' }), wait);
    signal?.addEventListener('abort', onAbort, { once: true });
    pending.set(id, { userId, done });
    send({
      type: 'local_tool_request', id, folder_id: folder.id, approval: Boolean(approval),
      timeout_sec: Math.round(timeoutMs / 1000), call: { id: call.id, name: call.name, label, args: call.args },
    });
  });
}

export function answerLocal(userId, id, payload) {
  const p = pending.get(id);
  if (!p || p.userId !== userId) return false;
  p.done({ ok: Boolean(payload.ok), output: String(payload.output ?? '').slice(0, 250_000), denied: Boolean(payload.denied) });
  return true;
}
