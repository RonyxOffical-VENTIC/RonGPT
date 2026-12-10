// Code workspaces: files, terminal (when enabled) and Git for the Code page.
import fs from 'node:fs';
import { Router } from 'express';
import { db } from '../db/index.js';
import { ah, badRequest, forbidden, notFound, HttpError } from '../lib/http.js';
import { validate, v } from '../lib/validate.js';
import { uuid } from '../lib/crypto.js';
import { requirePermission } from '../middleware/auth.js';
import { getAppSettings } from '../lib/settings.js';
import { audit } from '../lib/log.js';
import { tr } from '../lib/i18n.js';
import {
  workspaceRoot, listFiles, readFile, writeFile, makeDir, deletePath,
} from '../ai/tools/workspace.js';
import { runCommand } from '../ai/tools/terminal.js';
import { gitAvailable, gitInit, gitStatus, gitDiff, gitLog, gitCommit } from '../ai/tools/git.js';

function shape(w) {
  return { id: w.id, name: w.name, description: w.description || '', category: w.category || '', created_at: w.created_at, updated_at: w.updated_at };
}

async function ownWorkspace(req) {
  const w = await db().get('SELECT * FROM workspaces WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
  if (!w) throw notFound(tr('Workspace not found.'));
  return { ...w, root: workspaceRoot(req.user.id, w.id, { create: true }) };
}

async function touch(id) {
  await db().run('UPDATE workspaces SET updated_at = ? WHERE id = ?', [Date.now(), id]);
}

export function workspacesRouter() {
  const r = Router();
  r.use(requirePermission('code.use'));

  r.get('/', ah(async (req, res) => {
    const rows = await db().all('SELECT * FROM workspaces WHERE user_id = ? ORDER BY updated_at DESC', [req.user.id]);
    res.json(rows.map(shape));
  }));

  r.post('/', ah(async (req, res) => {
    const input = validate(req.body, { name: v.string({ required: true, max: 120, label: 'Name' }), description: v.string({ max: 2000 }), category: v.string({ max: 60, label: 'Category' }) });
    const ts = Date.now();
    const id = uuid();
    await db().run('INSERT INTO workspaces (id, user_id, name, description, category, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [id, req.user.id, input.name, input.description || null, input.category || null, ts, ts]);
    workspaceRoot(req.user.id, id, { create: true });
    await audit(req, 'workspace.created', { targetType: 'workspace', targetId: id });
    res.status(201).json(shape(await db().get('SELECT * FROM workspaces WHERE id = ?', [id])));
  }));

  r.get('/:id', ah(async (req, res) => {
    const w = await ownWorkspace(req);
    const app = await getAppSettings();
    const conv = await db().get(
      'SELECT id FROM conversations WHERE workspace_id = ? AND user_id = ? AND archived = 0 ORDER BY updated_at DESC LIMIT 1', [w.id, req.user.id],
    );
    res.json({
      ...shape(w),
      conversation_id: conv?.id || null,
      terminal: {
        enabled: Boolean(app.terminal_enabled), permitted: req.user.permissions.includes('agent.terminal'),
        timeout_sec: app.terminal_timeout_sec, allowlist: app.terminal_allowlist || [],
      },
      git: { available: Boolean(await gitAvailable()), version: (await gitAvailable()) || null },
    });
  }));

  r.patch('/:id', ah(async (req, res) => {
    const w = await ownWorkspace(req);
    // An empty string clears the category; a missing field keeps it.
    const input = validate(req.body, { name: v.string({ max: 120 }), description: v.string({ max: 2000 }), category: v.string({ max: 60, label: 'Category' }) });
    const category = typeof req.body?.category === 'string' ? (input.category || null) : w.category;
    await db().run('UPDATE workspaces SET name = ?, description = ?, category = ?, updated_at = ? WHERE id = ?',
      [input.name || w.name, input.description ?? w.description, category, Date.now(), w.id]);
    res.json(shape(await db().get('SELECT * FROM workspaces WHERE id = ?', [w.id])));
  }));

  r.delete('/:id', ah(async (req, res) => {
    const w = await ownWorkspace(req);
    fs.rmSync(w.root, { recursive: true, force: true, maxRetries: 3 });
    await db().run('UPDATE conversations SET workspace_id = NULL WHERE workspace_id = ?', [w.id]);
    await db().run('DELETE FROM workspaces WHERE id = ?', [w.id]);
    await audit(req, 'workspace.deleted', { targetType: 'workspace', targetId: w.id });
    res.json({ ok: true });
  }));

  // ---- Files ----
  r.get('/:id/tree', ah(async (req, res) => {
    const w = await ownWorkspace(req);
    res.json(listFiles(w.root, '.', { max: 3000 }));
  }));

  r.get('/:id/file', ah(async (req, res) => {
    const w = await ownWorkspace(req);
    res.json(readFile(w.root, String(req.query.path || '')));
  }));

  r.put('/:id/file', ah(async (req, res) => {
    const w = await ownWorkspace(req);
    const input = validate(req.body, { path: v.string({ required: true, max: 1024, label: 'Path' }), content: v.text({ max: 3_000_000 }) });
    const out = writeFile(w.root, input.path, input.content ?? '');
    await touch(w.id);
    res.json(out);
  }));

  r.post('/:id/dir', ah(async (req, res) => {
    const w = await ownWorkspace(req);
    const input = validate(req.body, { path: v.string({ required: true, max: 1024, label: 'Path' }) });
    res.json(makeDir(w.root, input.path));
  }));

  r.delete('/:id/file', ah(async (req, res) => {
    const w = await ownWorkspace(req);
    const out = deletePath(w.root, String(req.query.path || ''));
    await touch(w.id);
    res.json(out);
  }));

  // ---- Terminal: the user typed the command, which is the approval. ----
  r.post('/:id/run', ah(async (req, res) => {
    const w = await ownWorkspace(req);
    const app = await getAppSettings();
    if (!app.terminal_enabled) throw new HttpError(409, tr('The terminal is disabled. An administrator can enable it under Admin → Agent & tools.'));
    if (!req.user.permissions.includes('agent.terminal')) throw forbidden(tr('Your role is not allowed to run commands.'));
    const input = validate(req.body, { command: v.string({ required: true, max: 2000, label: 'Command' }) });
    await audit(req, 'tool.run_command', { targetType: 'workspace', targetId: w.id, details: { source: 'terminal', length: input.command.length } });
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();
    const send = (o) => !res.writableEnded && res.write(JSON.stringify(o) + '\n');
    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) controller.abort();
    });
    send({ type: 'start', command: input.command });
    const timeoutMs = Math.min(600, Math.max(5, Number(app.terminal_timeout_sec) || 60)) * 1000;
    const result = await runCommand({
      cwd: w.root, command: input.command, timeoutMs, signal: controller.signal, onOutput: (stream, text) => send({ type: 'output', stream, text }),
    });
    await touch(w.id);
    send({ type: 'exit', code: result.code, timed_out: result.timedOut, cancelled: result.cancelled, error: result.error, ms: result.ms });
    res.end();
  }));

  // ---- Git ----
  r.get('/:id/git/status', ah(async (req, res) => {
    const w = await ownWorkspace(req);
    if (!(await gitAvailable())) return res.json({ available: false, repo: false, files: [] });
    res.json({ available: true, ...(await gitStatus(w.root)) });
  }));

  r.get('/:id/git/diff', ah(async (req, res) => {
    const w = await ownWorkspace(req);
    res.json(await gitDiff(w.root, { file: req.query.path ? String(req.query.path) : undefined }));
  }));

  r.get('/:id/git/log', ah(async (req, res) => {
    const w = await ownWorkspace(req);
    res.json(await gitLog(w.root, { limit: Number(req.query.limit) || 30 }));
  }));

  r.post('/:id/git/init', ah(async (req, res) => {
    const w = await ownWorkspace(req);
    res.json(await gitInit(w.root));
  }));

  r.post('/:id/git/commit', ah(async (req, res) => {
    const w = await ownWorkspace(req);
    const input = validate(req.body, { message: v.string({ required: true, max: 5000, label: 'Commit message' }) });
    if (!input.message) throw badRequest(tr('A commit message is required.'));
    const out = await gitCommit(w.root, { message: input.message, user: req.user });
    await audit(req, 'tool.git_commit', { targetType: 'workspace', targetId: w.id, details: { hash: out.hash } });
    res.json(out);
  }));

  return r;
}
