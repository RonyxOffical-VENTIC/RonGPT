// Conversations, messages and streaming chat.
import { Router } from 'express';
import { db } from '../db/index.js';
import { ah, badRequest, conflict, notFound, parseJson } from '../lib/http.js';
import { validate, v } from '../lib/validate.js';
import { uuid } from '../lib/crypto.js';
import { requirePermission } from '../middleware/auth.js';
import { getAppSettings, getUserSettings } from '../lib/settings.js';
import { applyReasoningEffort, resolveModel, streamCompletion } from '../ai/registry.js';
import { buildHistory, buildSystemPrompt } from '../ai/context.js';
import {
  availableTools, cancelPendingApprovals, joinText, notify, publicCall, runAgentLoop, supportsTools, toolContext,
} from '../ai/agent.js';
import { audit, systemLog } from '../lib/log.js';
import { tr } from '../lib/i18n.js';

function publicStep(s) {
  return { text: s.text || '', calls: (s.calls || []).map(publicCall) };
}

function shapeConversation(c) {
  return {
    id: c.id, title: c.title, project_id: c.project_id, workspace_id: c.workspace_id || null, local_folder: parseJson(c.local_folder, null), model_id: c.model_id, pinned: Boolean(c.pinned),
    archived: Boolean(c.archived), created_at: c.created_at, updated_at: c.updated_at, project_name: c.project_name,
  };
}

function shapeMessage(m) {
  const steps = parseJson(m.tool_calls, null);
  return {
    id: m.id, role: m.role, content: m.content || '', attachments: parseJson(m.attachments, []), model_id: m.model_id,
    steps: Array.isArray(steps) && steps.some((s) => s.calls?.length) ? steps.map(publicStep) : null,
    status: m.status, error: m.error, feedback: m.feedback, usage: parseJson(m.usage, null), created_at: m.created_at, seq: m.seq,
  };
}

async function ownConversation(req, id) {
  const c = await db().get('SELECT * FROM conversations WHERE id = ? AND user_id = ?', [id, req.user.id]);
  if (!c) throw notFound(tr('Conversation not found.'));
  return c;
}

async function nextSeq(conversationId) {
  const r = await db().get('SELECT MAX(seq) AS m FROM messages WHERE conversation_id = ?', [conversationId]);
  return (Number(r?.m) || 0) + 1;
}

async function attachmentRefs(userId, ids) {
  if (!ids?.length) return [];
  const rows = await db().all(
    `SELECT id, name, ext, size, category, parse_status FROM files WHERE user_id = ? AND id IN (${ids.map(() => '?').join(',')})`,
    [userId, ...ids],
  );
  if (rows.length !== ids.length) throw badRequest(tr('One or more attachments were not found.'));
  return rows.map((f) => ({ id: f.id, name: f.name, ext: f.ext, size: f.size, category: f.category, parse_status: f.parse_status }));
}

// Folder on the user's own computer: only an id and a display name are stored.
// The path stays on that computer.
function cleanLocalFolder(req, value) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (!req.user.permissions.includes('code.use')) throw badRequest(tr('Your role cannot use code workspaces.'));
  const id = typeof value?.id === 'string' ? value.id.trim() : '';
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw badRequest(tr('Invalid folder.'));
  return JSON.stringify({ id, name: String(value.name || '').slice(0, 120) });
}

function titleFrom(text) {
  const clean = String(text || '').replace(/[#*_`>\[\]]/g, '').replace(/\s+/g, ' ').trim();
  if (!clean) return 'New chat';
  return clean.length > 60 ? `${clean.slice(0, 57).trim()}…` : clean;
}

// Streams an assistant reply as NDJSON and persists it, including partial
// content when the user stops generation. When the model supports tool
// calling, the reply runs through the agent loop (RonGPT Core); `resume`
// continues an assistant message that was waiting for approvals.
async function streamAssistant(req, res, conversation, resolved, { userSeq, preface = [], resume = null }) {
  const user = req.user;
  const ts = resume ? resume.created_at : Date.now();
  const assistantId = resume ? resume.id : uuid();
  const seq = resume ? resume.seq : await nextSeq(conversation.id);
  const steps = resume ? parseJson(resume.tool_calls, []) : [];
  if (resume) {
    await db().run("UPDATE messages SET status = 'streaming', error = NULL, updated_at = ? WHERE id = ?", [Date.now(), assistantId]);
  } else {
    await db().run(
      `INSERT INTO messages (id, conversation_id, seq, role, content, model_id, provider_id, status, created_at, updated_at)
       VALUES (?, ?, ?, 'assistant', '', ?, ?, 'streaming', ?, ?)`,
      [assistantId, conversation.id, seq, resolved.model.id, resolved.provider.id, ts, ts],
    );
  }

  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();
  const send = (obj) => {
    if (!res.writableEnded) res.write(JSON.stringify(obj) + '\n');
  };
  for (const p of preface) send(p);
  send({
    type: 'assistant_start',
    message: {
      id: assistantId, role: 'assistant', content: joinText(steps), steps: steps.length ? steps.map(publicStep) : null,
      status: 'streaming', model_id: resolved.model.id, seq, created_at: ts,
    },
  });

  const controller = new AbortController();
  res.on('close', () => {
    if (!res.writableFinished) controller.abort();
  });

  let usage = resume ? parseJson(resume.usage, null) : null;
  let status = 'complete';
  let error = null;
  let runId = null;
  let result = null;
  const app = await getAppSettings();
  const deadline = AbortSignal.timeout(Math.min(3600, Math.max(10, Number(app.agent_timeout_sec) || 300)) * 1000);
  const signal = AbortSignal.any([controller.signal, deadline]);
  const persist = async ({ status: st }) => {
    await db().run('UPDATE messages SET content = ?, tool_calls = ?, status = ?, updated_at = ? WHERE id = ?',
      [joinText(steps), steps.length ? JSON.stringify(steps) : null, st, Date.now(), assistantId]);
  };
  try {
    const ctx = await toolContext(user, conversation, { signal });
    const tools = supportsTools(resolved.model) && ctx.userSettings.agent_tools_enabled !== false ? await availableTools(ctx) : [];
    const lastUser = await db().get("SELECT content FROM messages WHERE conversation_id = ? AND role = 'user' AND seq <= ? ORDER BY seq DESC LIMIT 1", [conversation.id, userSeq]);
    const system = await buildSystemPrompt(user.id, conversation.project_id, {
      query: lastUser?.content || '', agent: tools.length ? { tools: tools.map((t) => t.name), workspace: ctx.workspace, local: ctx.local } : null,
    });
    const messages = await buildHistory(user.id, conversation.id, resolved.model.capabilities, userSeq, { withTools: tools.length > 0 });
    if (!messages.length) throw new Error(tr('There is no user message to respond to.'));
    if (tools.length) {
      runId = uuid();
      await db().run(
        `INSERT INTO agent_runs (id, user_id, conversation_id, message_id, workspace_id, model_id, status, started_at)
         VALUES (?, ?, ?, ?, ?, ?, 'running', ?)`,
        [runId, user.id, conversation.id, assistantId, ctx.workspace?.id || null, resolved.model.id, Date.now()],
      );
      result = await runAgentLoop({
        req, conversation, resolved, assistantId, baseHistory: messages, system, steps, send, signal, ctx, tools, persist,
      });
      usage = result.usage ? { ...(usage || {}), ...result.usage } : usage;
      if (result.pending) status = 'awaiting_approval';
      if (result.limitReached) error = tr('The agent stopped after {max} steps without a final answer.', { max: app.agent_max_steps });
    } else {
      const cur = { text: '', calls: [] };
      steps.push(cur);
      for await (const evt of streamCompletion({ resolved, messages, system, signal })) {
        if (evt.type === 'text') {
          cur.text += evt.text;
          send({ type: 'delta', text: evt.text });
        } else if (evt.type === 'usage') usage = evt.usage;
      }
    }
    if (signal.aborted) status = 'stopped';
  } catch (err) {
    if (signal.aborted) status = 'stopped';
    else {
      status = 'error';
      error = err.name === 'TimeoutError' ? tr('The AI provider did not respond in time.') : err.message;
      systemLog('warn', 'Chat completion failed', { error, model: resolved.model.id });
    }
  }
  if (deadline.aborted && !controller.signal.aborted) {
    status = 'stopped';
    error = tr('The agent run exceeded the time limit of {seconds} seconds.', { seconds: app.agent_timeout_sec });
  }
  const done = Date.now();
  const hasCalls = steps.some((s) => s.calls?.length);
  const content = joinText(steps);
  await db().run('UPDATE messages SET content = ?, tool_calls = ?, status = ?, error = ?, usage = ?, updated_at = ? WHERE id = ?',
    [content, hasCalls ? JSON.stringify(steps) : null, status, error, usage ? JSON.stringify(usage) : null, done, assistantId]);
  await db().run('UPDATE conversations SET updated_at = ? WHERE id = ?', [done, conversation.id]);
  if (runId) {
    const runStatus = { complete: 'completed', awaiting_approval: 'awaiting_approval', stopped: 'stopped', error: 'failed' }[status] || status;
    await db().run('UPDATE agent_runs SET status = ?, steps = ?, tool_calls = ?, tools_used = ?, error = ?, finished_at = ? WHERE id = ?',
      [runStatus, result?.rounds || 0, result?.toolCount || 0, JSON.stringify(result?.used || []), error, done, runId]);
    // The run that paused for approval was continued by this one.
    if (resume) {
      await db().run("UPDATE agent_runs SET status = 'continued' WHERE message_id = ? AND status = 'awaiting_approval' AND id <> ?", [assistantId, runId]);
    }
    if (status === 'error') {
      await notify(user.id, { type: 'run_failed', title: tr('Agent run failed'), body: error, link: `/chat/${conversation.id}` });
    } else if (status === 'complete' && result?.toolCount) {
      await notify(user.id, {
        type: 'run_finished', title: tr('Agent run finished'), body: tr('{count} tool call(s) in "{title}".', { count: result.toolCount, title: conversation.title }), link: `/chat/${conversation.id}`,
      });
    }
  }
  send({
    type: 'done',
    message: {
      id: assistantId, role: 'assistant', content, steps: hasCalls ? steps.map(publicStep) : null, status, error, usage,
      model_id: resolved.model.id, seq, created_at: ts, feedback: resume?.feedback || 0,
    },
  });
  res.end();
}

export function conversationsRouter() {
  const r = Router();
  r.use(requirePermission('chat.use'));

  r.get('/', ah(async (req, res) => {
    const archived = req.query.archived === '1' ? 1 : 0;
    const params = [req.user.id, archived];
    let where = 'c.user_id = ? AND c.archived = ?';
    if (req.query.project) {
      where += ' AND c.project_id = ?';
      params.push(req.query.project);
    }
    if (req.query.workspace) {
      where += ' AND c.workspace_id = ?';
      params.push(String(req.query.workspace));
    }
    if (req.query.q) {
      where += ' AND LOWER(c.title) LIKE ?';
      params.push(`%${String(req.query.q).toLowerCase().slice(0, 100)}%`);
    }
    const limit = Math.min(Number(req.query.limit) || 200, 500);
    const rows = await db().all(
      `SELECT c.*, p.name AS project_name FROM conversations c LEFT JOIN projects p ON p.id = c.project_id
       WHERE ${where} ORDER BY c.pinned DESC, c.updated_at DESC LIMIT ${limit}`, params,
    );
    res.json(rows.map(shapeConversation));
  }));

  r.post('/', ah(async (req, res) => {
    const input = validate(req.body, {
      title: v.string({ max: 200 }), project_id: v.nullableId(), model_id: v.nullableId(), workspace_id: v.nullableId(),
    });
    if (input.project_id) {
      const p = await db().get('SELECT id FROM projects WHERE id = ? AND user_id = ?', [input.project_id, req.user.id]);
      if (!p) throw badRequest(tr('Project not found.'));
    }
    if (input.workspace_id) {
      if (!req.user.permissions.includes('code.use')) throw badRequest(tr('Your role cannot use code workspaces.'));
      const w = await db().get('SELECT id FROM workspaces WHERE id = ? AND user_id = ?', [input.workspace_id, req.user.id]);
      if (!w) throw badRequest(tr('Workspace not found.'));
    }
    const local = cleanLocalFolder(req, req.body?.local_folder);
    const ts = Date.now();
    const id = uuid();
    await db().run(
      `INSERT INTO conversations (id, user_id, project_id, workspace_id, local_folder, title, model_id, pinned, archived, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?)`,
      [id, req.user.id, input.project_id || null, local ? null : input.workspace_id || null, local || null, input.title || 'New chat', input.model_id || null, ts, ts],
    );
    res.status(201).json(shapeConversation(await db().get('SELECT * FROM conversations WHERE id = ?', [id])));
  }));

  r.get('/:id', ah(async (req, res) => {
    const c = await ownConversation(req, req.params.id);
    const project = c.project_id ? await db().get('SELECT id, name FROM projects WHERE id = ?', [c.project_id]) : null;
    const messages = await db().all('SELECT * FROM messages WHERE conversation_id = ? ORDER BY seq ASC', [c.id]);
    const workspace = c.workspace_id ? await db().get('SELECT id, name, category FROM workspaces WHERE id = ? AND user_id = ?', [c.workspace_id, req.user.id]) : null;
    res.json({ ...shapeConversation(c), project, workspace: workspace ? { ...workspace, category: workspace.category || '' } : null, messages: messages.map(shapeMessage) });
  }));

  r.patch('/:id', ah(async (req, res) => {
    const c = await ownConversation(req, req.params.id);
    const input = validate(req.body, {
      title: v.string({ max: 200, label: 'Title' }), pinned: v.bool(), archived: v.bool(),
      project_id: v.nullableId(), model_id: v.nullableId(), workspace_id: v.nullableId(),
    });
    if (input.project_id) {
      const p = await db().get('SELECT id FROM projects WHERE id = ? AND user_id = ?', [input.project_id, req.user.id]);
      if (!p) throw badRequest(tr('Project not found.'));
    }
    if (input.workspace_id) {
      if (!req.user.permissions.includes('code.use')) throw badRequest(tr('Your role cannot use code workspaces.'));
      const w = await db().get('SELECT id FROM workspaces WHERE id = ? AND user_id = ?', [input.workspace_id, req.user.id]);
      if (!w) throw badRequest(tr('Workspace not found.'));
    }
    const local = cleanLocalFolder(req, req.body?.local_folder);
    const next = { ...c, ...input };
    if (local !== undefined) next.local_folder = local;
    if (local) next.workspace_id = null;
    else if (input.workspace_id) next.local_folder = null;
    if (input.title !== undefined && !input.title) next.title = 'Untitled chat';
    await db().run('UPDATE conversations SET title = ?, pinned = ?, archived = ?, project_id = ?, model_id = ?, workspace_id = ?, local_folder = ? WHERE id = ?',
      [next.title, next.pinned ? 1 : 0, next.archived ? 1 : 0, next.project_id || null, next.model_id || null, next.workspace_id || null, next.local_folder || null, c.id]);
    res.json(shapeConversation(await db().get('SELECT * FROM conversations WHERE id = ?', [c.id])));
  }));

  r.delete('/:id', ah(async (req, res) => {
    const c = await ownConversation(req, req.params.id);
    await db().run('DELETE FROM conversations WHERE id = ?', [c.id]);
    res.json({ ok: true });
  }));

  r.post('/bulk', ah(async (req, res) => {
    const input = validate(req.body, {
      action: v.oneOf(['delete_all', 'archive_all', 'delete_archived'], { required: true }),
    });
    let result;
    if (input.action === 'delete_all') result = await db().run('DELETE FROM conversations WHERE user_id = ?', [req.user.id]);
    if (input.action === 'archive_all') result = await db().run('UPDATE conversations SET archived = 1 WHERE user_id = ? AND archived = 0', [req.user.id]);
    if (input.action === 'delete_archived') result = await db().run('DELETE FROM conversations WHERE user_id = ? AND archived = 1', [req.user.id]);
    await audit(req, `chats.${input.action}`, { details: { count: result.changes } });
    res.json({ ok: true, count: result.changes });
  }));

  // Send a user message and stream the reply.
  r.post('/:id/messages', ah(async (req, res) => {
    const c = await ownConversation(req, req.params.id);
    const input = validate(req.body, {
      content: v.text({ max: 500_000 }),
      attachments: v.array({ of: (x) => (typeof x === 'string' && x.length <= 64 ? [x] : [undefined, 'Invalid attachment']), max: 20 }),
      model_id: v.nullableId(), reasoning_effort: v.string({ max: 20 }),
    });
    if (!input.content?.trim() && !input.attachments?.length) throw badRequest(tr('Message is empty.'));
    const us = await getUserSettings(req.user.id);
    // Resolve before saving anything, so a missing provider leaves no orphan message.
    const resolved = applyReasoningEffort(await resolveModel(input.model_id || c.model_id, us.default_model_id), input.reasoning_effort);
    const refs = await attachmentRefs(req.user.id, input.attachments);
    await cancelPendingApprovals(c.id);
    const ts = Date.now();
    const seq = await nextSeq(c.id);
    const userMsg = { id: uuid(), role: 'user', content: input.content || '', attachments: refs, status: 'complete', seq, created_at: ts, feedback: 0 };
    await db().run(
      `INSERT INTO messages (id, conversation_id, seq, role, content, attachments, status, created_at, updated_at)
       VALUES (?, ?, ?, 'user', ?, ?, 'complete', ?, ?)`,
      [userMsg.id, c.id, seq, userMsg.content, JSON.stringify(refs), ts, ts],
    );
    const app = await getAppSettings();
    const updates = { model_id: resolved.model.id, updated_at: ts };
    let titled = null;
    if (seq === 1 && app.auto_title_chats && (c.title === 'New chat' || !c.title)) {
      titled = titleFrom(input.content || refs[0]?.name);
      updates.title = titled;
    }
    await db().run(`UPDATE conversations SET ${Object.keys(updates).map((k) => `${k} = ?`).join(', ')} WHERE id = ?`,
      [...Object.values(updates), c.id]);
    const preface = [{ type: 'user_message', message: userMsg }];
    if (titled) preface.push({ type: 'title', title: titled });
    await streamAssistant(req, res, { ...c, model_id: resolved.model.id }, resolved, { userSeq: seq, preface });
  }));

  // Regenerate the assistant reply at or after the given message.
  r.post('/:id/regenerate', ah(async (req, res) => {
    const c = await ownConversation(req, req.params.id);
    const input = validate(req.body, { message_id: v.string({ required: true, max: 64 }), model_id: v.nullableId(), reasoning_effort: v.string({ max: 20 }) });
    const target = await db().get('SELECT * FROM messages WHERE id = ? AND conversation_id = ?', [input.message_id, c.id]);
    if (!target || target.role !== 'assistant') throw badRequest(tr('Only assistant replies can be regenerated.'));
    const us = await getUserSettings(req.user.id);
    const resolved = applyReasoningEffort(await resolveModel(input.model_id || target.model_id || c.model_id, us.default_model_id), input.reasoning_effort);
    await cancelPendingApprovals(c.id);
    await db().run('DELETE FROM messages WHERE conversation_id = ? AND seq >= ?', [c.id, target.seq]);
    await streamAssistant(req, res, c, resolved, { userSeq: target.seq - 1, preface: [{ type: 'truncate', from_seq: target.seq }] });
  }));

  // Edit a user message, drop everything after it and stream a new reply.
  r.post('/:id/messages/:mid/edit', ah(async (req, res) => {
    const c = await ownConversation(req, req.params.id);
    const input = validate(req.body, { content: v.text({ required: true, max: 500_000 }), model_id: v.nullableId(), reasoning_effort: v.string({ max: 20 }) });
    const target = await db().get('SELECT * FROM messages WHERE id = ? AND conversation_id = ?', [req.params.mid, c.id]);
    if (!target || target.role !== 'user') throw badRequest(tr('Only your own messages can be edited.'));
    const us = await getUserSettings(req.user.id);
    const resolved = applyReasoningEffort(await resolveModel(input.model_id || c.model_id, us.default_model_id), input.reasoning_effort);
    await cancelPendingApprovals(c.id);
    await db().run('DELETE FROM messages WHERE conversation_id = ? AND seq > ?', [c.id, target.seq]);
    await db().run('UPDATE messages SET content = ?, updated_at = ? WHERE id = ?', [input.content, Date.now(), target.id]);
    const updated = shapeMessage({ ...target, content: input.content });
    await streamAssistant(req, res, c, resolved, {
      userSeq: target.seq, preface: [{ type: 'truncate', from_seq: target.seq + 1 }, { type: 'user_message', message: updated }],
    });
  }));

  // Continue an agent turn after all of its approval requests were answered.
  r.post('/:id/messages/:mid/continue', ah(async (req, res) => {
    const c = await ownConversation(req, req.params.id);
    const msg = await db().get('SELECT * FROM messages WHERE id = ? AND conversation_id = ?', [req.params.mid, c.id]);
    if (msg?.role === 'assistant' && msg.status === 'streaming') throw conflict(tr('This reply is already being continued.'));
    if (!msg || msg.role !== 'assistant' || msg.status !== 'awaiting_approval') throw badRequest(tr('This reply is not waiting for approval.'));
    const steps = parseJson(msg.tool_calls, []);
    if (steps.some((st) => (st.calls || []).some((call) => call.status === 'awaiting_approval'))) {
      throw badRequest(tr('Answer every approval request before continuing.'));
    }
    const last = await db().get('SELECT MAX(seq) AS m FROM messages WHERE conversation_id = ?', [c.id]);
    if (Number(last?.m) !== msg.seq) throw badRequest(tr('Only the latest reply can be continued.'));
    const us = await getUserSettings(req.user.id);
    const resolved = await resolveModel(msg.model_id || c.model_id, us.default_model_id);
    // Claim the message atomically: only one request may move it out of
    // awaiting_approval, so a concurrent second continue cannot run the turn twice.
    const claim = await db().run(
      "UPDATE messages SET status = 'streaming', error = NULL, updated_at = ? WHERE id = ? AND status = 'awaiting_approval'",
      [Date.now(), msg.id],
    );
    if (claim.changes !== 1) throw conflict(tr('This reply is already being continued.'));
    const claimed = await db().get('SELECT * FROM messages WHERE id = ?', [msg.id]);
    await streamAssistant(req, res, c, resolved, { userSeq: msg.seq - 1, resume: claimed });
  }));

  r.post('/:id/messages/:mid/feedback', ah(async (req, res) => {
    const c = await ownConversation(req, req.params.id);
    const input = validate(req.body, { value: v.int({ required: true, min: -1, max: 1 }), note: v.string({ max: 2000 }) });
    const result = await db().run(
      "UPDATE messages SET feedback = ?, feedback_note = ? WHERE id = ? AND conversation_id = ? AND role = 'assistant'",
      [input.value, input.note || null, req.params.mid, c.id],
    );
    if (!result.changes) throw notFound(tr('Message not found.'));
    res.json({ ok: true });
  }));

  r.get('/:id/export', ah(async (req, res) => {
    const c = await ownConversation(req, req.params.id);
    const messages = await db().all('SELECT role, content, created_at FROM messages WHERE conversation_id = ? ORDER BY seq', [c.id]);
    const md = [`# ${c.title}`, '', ...messages.flatMap((m) => [`## ${m.role === 'user' ? tr('You') : 'RonGPT'}`, '', m.content || '', ''])].join('\n');
    res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(c.title.replace(/[^\w\- ]+/g, '').slice(0, 60) || 'chat')}.md"`);
    res.send(md);
  }));

  return r;
}
