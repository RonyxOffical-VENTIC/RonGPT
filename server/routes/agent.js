// Agent approvals and run history, notifications and long-term memory.
import { Router } from 'express';
import { db } from '../db/index.js';
import { ah, badRequest, notFound, HttpError, parseJson } from '../lib/http.js';
import { validate, v } from '../lib/validate.js';
import { requirePermission } from '../middleware/auth.js';
import { audit } from '../lib/log.js';
import { tr } from '../lib/i18n.js';
import { decideApproval } from '../ai/agent.js';
import { answerLocal } from '../ai/local.js';
import { createMemory, MEMORY_CATEGORIES } from '../ai/tools/memory.js';
import { getTool, listTools } from '../ai/tools/index.js';

export function agentRouter() {
  const r = Router();
  r.use(requirePermission('chat.use'));

  r.get('/tools', ah(async (req, res) => {
    res.json(listTools().map((t) => ({
      name: t.name, label: t.label || t.name, description: t.description, risk: t.risk, permission: t.permission || null,
      permitted: !t.permission || req.user.permissions.includes(t.permission),
    })));
  }));

  r.get('/approvals', ah(async (req, res) => {
    const status = ['pending', 'approved', 'denied', 'expired', 'cancelled'].includes(req.query.status) ? req.query.status : 'pending';
    const rows = await db().all(
      `SELECT a.*, c.title AS conversation_title FROM agent_approvals a JOIN conversations c ON c.id = a.conversation_id
       WHERE a.user_id = ? AND a.status = ? ORDER BY a.created_at DESC LIMIT 100`, [req.user.id, status],
    );
    res.json(rows.map((a) => ({
      id: a.id, tool: a.tool, label: getTool(a.tool)?.label || a.tool, args: parseJson(a.args, {}), status: a.status,
      conversation_id: a.conversation_id, conversation_title: a.conversation_title, message_id: a.message_id,
      created_at: a.created_at, expires_at: a.expires_at, decided_at: a.decided_at,
    })));
  }));

  r.post('/approvals/:id', ah(async (req, res) => {
    const input = validate(req.body, { decision: v.oneOf(['approve', 'deny'], { required: true, label: 'Decision' }) });
    const out = await decideApproval(req, req.params.id, input.decision);
    if (out.error) throw new HttpError(out.error, out.message);
    res.json(out);
  }));

  // The desktop app's answer to a tool call that ran on the user's own computer.
  r.post('/local/:id', ah(async (req, res) => {
    const input = validate(req.body, { ok: v.bool(), output: v.text({ max: 300_000 }), denied: v.bool() });
    if (!answerLocal(req.user.id, req.params.id, input)) throw new HttpError(404, tr('This request is no longer waiting for an answer.'));
    res.json({ ok: true });
  }));

  r.get('/runs', ah(async (req, res) => {
    const limit = Math.min(Number(req.query.limit) || 100, 500);
    const rows = await db().all(
      `SELECT r.*, c.title AS conversation_title, w.name AS workspace_name, m.name AS model_name FROM agent_runs r
       LEFT JOIN conversations c ON c.id = r.conversation_id LEFT JOIN workspaces w ON w.id = r.workspace_id
       LEFT JOIN ai_models m ON m.id = r.model_id WHERE r.user_id = ? ORDER BY r.started_at DESC LIMIT ${limit}`, [req.user.id],
    );
    res.json(rows.map((x) => ({
      id: x.id, status: x.status, steps: x.steps, tool_calls: x.tool_calls, tools_used: parseJson(x.tools_used, []), error: x.error,
      conversation_id: x.conversation_id, conversation_title: x.conversation_title, workspace_id: x.workspace_id, workspace_name: x.workspace_name,
      model_name: x.model_name, started_at: x.started_at, finished_at: x.finished_at,
    })));
  }));

  return r;
}

export function notificationsRouter() {
  const r = Router();

  r.get('/', ah(async (req, res) => {
    const rows = await db().all('SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 50', [req.user.id]);
    const unread = await db().get('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL', [req.user.id]);
    res.json({ unread: Number(unread?.n || 0), items: rows });
  }));

  r.post('/read', ah(async (req, res) => {
    const input = validate(req.body, { ids: v.array({ of: (x) => (typeof x === 'string' && x.length <= 64 ? [x] : [undefined, 'Invalid id']), max: 200 }) });
    const ts = Date.now();
    if (input.ids?.length) {
      await db().run(`UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL AND id IN (${input.ids.map(() => '?').join(',')})`,
        [ts, req.user.id, ...input.ids]);
    } else await db().run('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL', [ts, req.user.id]);
    res.json({ ok: true });
  }));

  r.delete('/', ah(async (req, res) => {
    const result = await db().run('DELETE FROM notifications WHERE user_id = ?', [req.user.id]);
    res.json({ ok: true, removed: result.changes });
  }));

  return r;
}

function shapeMemory(m) {
  return {
    id: m.id, scope: m.scope, project_id: m.project_id, category: m.category, content: m.content,
    source_conversation_id: m.source_conversation_id, created_at: m.created_at, updated_at: m.updated_at,
  };
}

export function memoriesRouter() {
  const r = Router();
  r.use(requirePermission('chat.use'));

  const schema = (required) => ({
    content: v.string({ required, max: 2000, label: 'Content' }),
    category: v.oneOf(MEMORY_CATEGORIES, { label: 'Category' }),
    scope: v.oneOf(['user', 'project'], { label: 'Scope' }),
    project_id: v.nullableId(),
  });

  async function checkProject(req, input) {
    if (input.scope === 'project') {
      if (!input.project_id) throw badRequest(tr('Project memories need a project.'));
      const p = await db().get('SELECT id FROM projects WHERE id = ? AND user_id = ?', [input.project_id, req.user.id]);
      if (!p) throw badRequest(tr('Project not found.'));
    }
  }

  r.get('/', ah(async (req, res) => {
    const params = [req.user.id];
    let where = 'user_id = ?';
    if (req.query.q) {
      where += ' AND LOWER(content) LIKE ?';
      params.push(`%${String(req.query.q).toLowerCase().slice(0, 100)}%`);
    }
    const rows = await db().all(`SELECT * FROM memories WHERE ${where} ORDER BY updated_at DESC LIMIT 1000`, params);
    res.json(rows.map(shapeMemory));
  }));

  r.post('/', ah(async (req, res) => {
    const input = validate(req.body, schema(true));
    await checkProject(req, input);
    const m = await createMemory(req.user.id, {
      content: input.content, category: input.category, scope: input.scope || 'user', projectId: input.project_id,
    });
    await audit(req, 'memory.created', { targetType: 'memory', targetId: m.id });
    res.status(201).json(shapeMemory(m));
  }));

  r.patch('/:id', ah(async (req, res) => {
    const m = await db().get('SELECT * FROM memories WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
    if (!m) throw notFound(tr('Memory not found.'));
    const input = validate(req.body, schema(false));
    const next = { ...m, ...input };
    await checkProject(req, next);
    await db().run('UPDATE memories SET content = ?, category = ?, scope = ?, project_id = ?, updated_at = ? WHERE id = ?',
      [next.content, next.category, next.scope, next.scope === 'project' ? next.project_id : null, Date.now(), m.id]);
    res.json(shapeMemory(await db().get('SELECT * FROM memories WHERE id = ?', [m.id])));
  }));

  r.delete('/:id', ah(async (req, res) => {
    const result = await db().run('DELETE FROM memories WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
    if (!result.changes) throw notFound(tr('Memory not found.'));
    res.json({ ok: true });
  }));

  r.delete('/', ah(async (req, res) => {
    const result = await db().run('DELETE FROM memories WHERE user_id = ?', [req.user.id]);
    await audit(req, 'memory.cleared', { details: { removed: result.changes } });
    res.json({ ok: true, removed: result.changes });
  }));

  return r;
}
