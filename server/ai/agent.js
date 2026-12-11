// RonGPT Core: the agent loop. The model runs, requested tools are checked
// (permission, availability, approval) and executed by the server, results are
// appended and the model runs again until it answers without tool calls, a
// tool needs approval, the step limit or the time limit is reached, or the
// client disconnects.
import { db } from '../db/index.js';
import { uuid } from '../lib/crypto.js';
import { parseJson } from '../lib/http.js';
import { audit, systemLog } from '../lib/log.js';
import { tr } from '../lib/i18n.js';
import { getAppSettings, getUserSettings } from '../lib/settings.js';
import { streamCompletion, supportsTools } from './registry.js';
import { stepsToTurns } from './context.js';
import { availableTools, executeTool, getTool, requiresApproval, toolSpecs, truncate, validateArgs } from './tools/index.js';
import { workspaceRoot } from './tools/workspace.js';
import { LOCAL_TOOLS, requestLocal } from './local.js';

export const APPROVAL_TTL_MS = 24 * 3600_000;

export async function notify(userId, { type, title, body = null, link = null }) {
  try {
    await db().run('INSERT INTO notifications (id, user_id, type, title, body, link, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [uuid(), userId, type, String(title).slice(0, 250), body ? String(body).slice(0, 2000) : null, link, Date.now()]);
  } catch (err) {
    systemLog('warn', 'Failed to create notification', { error: err.message });
  }
}

// Everything a tool may see about the current request. Secrets are never part of it.
export async function toolContext(user, conversation, { signal } = {}) {
  const [app, userSettings] = await Promise.all([getAppSettings(), getUserSettings(user.id)]);
  let workspace = null;
  // A folder on the user's computer replaces the server workspace.
  const local = parseJson(conversation?.local_folder, null);
  if (!local?.id && conversation?.workspace_id) {
    const ws = await db().get('SELECT id, name FROM workspaces WHERE id = ? AND user_id = ?', [conversation.workspace_id, user.id]);
    if (ws) workspace = { id: ws.id, name: ws.name, root: workspaceRoot(user.id, ws.id, { create: true }) };
  }
  return {
    user: { id: user.id, name: user.name, email: user.email, permissions: user.permissions || [] },
    conversation, workspace, local: local?.id ? { id: String(local.id), name: String(local.name || '') } : null, app, userSettings, signal,
  };
}

// Public view of a call for the client (arguments are shown so the user can
// judge an approval; outputs are capped).
export function publicCall(c) {
  const tool = getTool(c.name);
  return {
    id: c.id, name: c.name, label: tool?.label || c.name, args: c.args, status: c.status, risk: tool?.risk || 'safe',
    output: c.output == null ? null : String(c.output).slice(0, 20_000), approval_id: c.approval_id || null, ms: c.ms ?? null,
  };
}

function addUsage(total, u) {
  if (!u) return total;
  const out = { ...(total || {}) };
  for (const [k, val] of Object.entries(u)) if (typeof val === 'number') out[k] = (out[k] || 0) + val;
  return out;
}

export function joinText(steps) {
  return steps.map((s) => s.text).filter(Boolean).join('\n\n');
}

// Simple per-key mutex so approval decisions on one message do not race.
const locks = new Map();
export async function withLock(key, fn) {
  const prev = locks.get(key) || Promise.resolve();
  let release;
  const next = new Promise((r) => { release = r; });
  locks.set(key, prev.then(() => next));
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (locks.get(key) === next) locks.delete(key);
  }
}

// Runs the loop for one assistant message. `steps` holds earlier steps when
// the turn resumes after an approval. Returns the final state; the caller
// persists the message.
export async function runAgentLoop({
  req, conversation, resolved, assistantId, baseHistory, system, steps, send, signal, ctx, tools, persist,
}) {
  const app = ctx.app;
  const maxSteps = Math.min(50, Math.max(1, Number(app.agent_max_steps) || 8));
  const specs = toolSpecs(tools);
  let usage = null;
  let pending = false;
  let limitReached = false;
  // A resumed turn continues the same budget: earlier steps and tool calls
  // count, so agent_max_steps limits the whole turn and the run reports totals.
  const earlier = steps.flatMap((s) => s.calls || []);
  let toolCount = earlier.length;
  const used = new Set(earlier.map((c) => c.name));
  let round = steps.length;

  while (true) {
    if (signal.aborted) break;
    if (round >= maxSteps) {
      limitReached = true;
      break;
    }
    round += 1;
    const cur = { text: '', calls: [] };
    steps.push(cur);
    const messages = [...baseHistory, ...stepsToTurns(steps.slice(0, -1))];
    let lastProgress = 0;
    send({ type: 'status', phase: 'thinking', round, max: maxSteps });
    for await (const evt of streamCompletion({ resolved, messages, system, signal, tools: specs })) {
      if (evt.type === 'text') {
        cur.text += evt.text;
        send({ type: 'delta', text: evt.text });
      } else if (evt.type === 'tool_call' && specs.length) {
        const call = { id: String(evt.id || uuid()).slice(0, 120), name: String(evt.name || ''), args: evt.args || {}, status: 'running' };
        cur.calls.push(call);
        send({ type: 'tool_call', call: publicCall(call) });
      } else if (evt.type === 'reasoning') {
        send({ type: 'thinking', text: evt.text });
      } else if (evt.type === 'tool_progress') {
        // Throttled: a long file argument arrives in many small fragments.
        if (Date.now() - lastProgress > 400) {
          lastProgress = Date.now();
          send({ type: 'tool_progress', name: evt.name, label: getTool(evt.name)?.label || evt.name, chars: evt.chars });
        }
      } else if (evt.type === 'usage') {
        usage = addUsage(usage, evt.usage);
        send({ type: 'usage', usage });
      }
    }
    if (!cur.calls.length || signal.aborted) break;

    for (const call of cur.calls) {
      if (signal.aborted) {
        call.status = 'cancelled';
        continue;
      }
      const tool = tools.find((t) => t.name === call.name);
      toolCount += 1;
      used.add(call.name);
      send({ type: 'status', phase: 'tool', round, max: maxSteps, call: { id: call.id, name: call.name, label: tool?.label || call.name, args: call.args } });
      if (!tool) {
        call.status = 'error';
        call.output = tr('The tool "{name}" is not available in this conversation.', { name: call.name });
        send({ type: 'tool_result', call: publicCall(call) });
        continue;
      }
      if (ctx.local && LOCAL_TOOLS.has(tool.name)) {
        // Runs on the user's computer; approval is asked there, inside this same stream.
        const problem = validateArgs(tool.input_schema, call.args);
        let r;
        if (problem) r = { ok: false, output: problem };
        else {
          const timeoutMs = Math.min(600, Math.max(5, Number(app.terminal_timeout_sec) || 60)) * 1000;
          const started = Date.now();
          r = await requestLocal({
            send, userId: ctx.user.id, signal, folder: ctx.local, call, label: tool.label || tool.name,
            approval: await requiresApproval(tool, call.args, ctx), timeoutMs: tool.name === 'run_command' ? timeoutMs : 30_000,
          });
          r.ms = Date.now() - started;
        }
        call.status = r.denied ? 'denied' : r.ok ? 'done' : 'error';
        call.output = truncate(r.output || '');
        call.ms = r.ms;
        send({ type: 'tool_result', call: publicCall(call) });
        await audit(req, `tool.${call.name}`, { targetType: 'conversation', targetId: conversation.id, details: { ok: r.ok, ms: r.ms, local: true } });
        continue;
      }
      if (await requiresApproval(tool, call.args, ctx)) {
        const approvalId = uuid();
        const ts = Date.now();
        await db().run(
          `INSERT INTO agent_approvals (id, user_id, conversation_id, message_id, tool_call_id, tool, args, status, created_at, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
          [approvalId, ctx.user.id, conversation.id, assistantId, call.id, call.name, JSON.stringify(call.args), ts, ts + APPROVAL_TTL_MS],
        );
        call.status = 'awaiting_approval';
        call.approval_id = approvalId;
        pending = true;
        send({ type: 'approval_required', call: publicCall(call), approval: { id: approvalId, tool: call.name, expires_at: ts + APPROVAL_TTL_MS } });
        await notify(ctx.user.id, {
          type: 'approval_required', title: tr('Approval needed: {tool}', { tool: tool.label || tool.name }),
          body: conversation.title, link: `/chat/${conversation.id}`,
        });
        continue;
      }
      const r = await executeTool(tool, call.args, ctx);
      call.status = r.ok ? 'done' : 'error';
      call.output = r.output;
      call.ms = r.ms;
      send({ type: 'tool_result', call: publicCall(call) });
      await audit(req, `tool.${call.name}`, { targetType: 'conversation', targetId: conversation.id, details: { ok: r.ok, ms: r.ms } });
    }
    await persist({ steps, status: 'streaming' });
    if (pending) break;
  }
  return { usage, pending, limitReached, toolCount, rounds: round, used: [...used] };
}

// Applies a user's decision to a pending approval: executes the tool (after
// re-checking permission and availability) or records the denial.
export async function decideApproval(req, approvalId, decision) {
  const a = await db().get('SELECT * FROM agent_approvals WHERE id = ? AND user_id = ?', [approvalId, req.user.id]);
  if (!a) return { error: 404, message: tr('Approval not found.') };
  return withLock(`msg:${a.message_id}`, async () => {
    const fresh = await db().get('SELECT * FROM agent_approvals WHERE id = ?', [a.id]);
    if (fresh.status !== 'pending') return { error: 409, message: tr('This request was already answered ({status}).', { status: fresh.status }) };
    if (fresh.expires_at < Date.now()) {
      await db().run("UPDATE agent_approvals SET status = 'expired', decided_at = ? WHERE id = ?", [Date.now(), a.id]);
      return { error: 409, message: tr('This approval request has expired.') };
    }
    const msg = await db().get('SELECT * FROM messages WHERE id = ?', [a.message_id]);
    const conversation = await db().get('SELECT * FROM conversations WHERE id = ? AND user_id = ?', [a.conversation_id, req.user.id]);
    if (!msg || !conversation) return { error: 404, message: tr('Message not found.') };
    const steps = parseJson(msg.tool_calls, []);
    const call = steps.flatMap((s) => s.calls || []).find((c) => c.approval_id === a.id);
    if (!call) return { error: 409, message: tr('The tool call for this approval no longer exists.') };

    if (decision === 'approve') {
      const ctx = await toolContext(req.user, conversation);
      const tools = await availableTools(ctx);
      const tool = tools.find((t) => t.name === call.name);
      if (!tool) {
        call.status = 'error';
        call.output = tr('The tool "{name}" is no longer available (permission or setting changed).', { name: call.name });
      } else {
        const r = await executeTool(tool, call.args, ctx);
        call.status = r.ok ? 'done' : 'error';
        call.output = r.output;
        call.ms = r.ms;
      }
    } else {
      call.status = 'denied';
      call.output = tr('The user denied this tool call.');
    }
    const ts = Date.now();
    await db().run('UPDATE agent_approvals SET status = ?, decided_at = ? WHERE id = ?', [decision === 'approve' ? 'approved' : 'denied', ts, a.id]);
    await db().run('UPDATE messages SET tool_calls = ?, updated_at = ? WHERE id = ?', [JSON.stringify(steps), ts, msg.id]);
    await audit(req, `agent.approval_${decision === 'approve' ? 'approved' : 'denied'}`, {
      targetType: 'tool', targetId: call.name, details: { conversation: conversation.id, status: call.status },
    });
    const remaining = steps.flatMap((s) => s.calls || []).filter((c) => c.status === 'awaiting_approval').length;
    return { call: publicCall(call), remaining, message_id: msg.id, conversation_id: conversation.id };
  });
}

// Pending approvals in a conversation become void when the user moves on.
export async function cancelPendingApprovals(conversationId) {
  await db().run("UPDATE agent_approvals SET status = 'cancelled', decided_at = ? WHERE conversation_id = ? AND status = 'pending'", [Date.now(), conversationId]);
  const msgs = await db().all("SELECT id, tool_calls FROM messages WHERE conversation_id = ? AND status = 'awaiting_approval'", [conversationId]);
  for (const m of msgs) {
    const steps = parseJson(m.tool_calls, []);
    for (const c of steps.flatMap((s) => s.calls || [])) {
      if (c.status === 'awaiting_approval') {
        c.status = 'cancelled';
        c.output = 'The user continued the conversation without answering this approval request.';
      }
    }
    await db().run("UPDATE messages SET status = 'complete', tool_calls = ? WHERE id = ?", [JSON.stringify(steps), m.id]);
  }
}

export { supportsTools, availableTools };
