// Global search across the user's workspace.
import { Router } from 'express';
import { db } from '../db/index.js';
import { ah } from '../lib/http.js';
import { requireAuth } from '../middleware/auth.js';

function snippet(text, q, len = 140) {
  if (!text) return '';
  const plain = String(text).replace(/\s+/g, ' ');
  const i = plain.toLowerCase().indexOf(q);
  if (i < 0) return plain.slice(0, len);
  const start = Math.max(0, i - 50);
  return (start > 0 ? '…' : '') + plain.slice(start, start + len) + (start + len < plain.length ? '…' : '');
}

export function searchRouter() {
  const r = Router();
  r.use(requireAuth);

  r.get('/', ah(async (req, res) => {
    const q = String(req.query.q || '').trim().toLowerCase().slice(0, 100);
    const types = String(req.query.types || 'chats,documents,projects,files,tables,artifacts').split(',');
    const limit = Math.min(Number(req.query.limit) || 8, 50);
    if (!q) return res.json({ query: q, results: [] });
    const like = `%${q}%`;
    const uid = req.user.id;
    const perms = req.user.permissions;
    const out = [];
    const d = db();

    if (types.includes('chats') && perms.includes('chat.use')) {
      const byTitle = await d.all(
        `SELECT id, title, updated_at, archived FROM conversations WHERE user_id = ? AND LOWER(title) LIKE ? ORDER BY updated_at DESC LIMIT ${limit}`, [uid, like]);
      const byMessage = await d.all(
        `SELECT c.id, c.title, c.updated_at, c.archived, m.content FROM messages m JOIN conversations c ON c.id = m.conversation_id
         WHERE c.user_id = ? AND LOWER(m.content) LIKE ? ORDER BY m.created_at DESC LIMIT ${limit * 2}`, [uid, like]);
      const seen = new Set();
      for (const c of [...byTitle, ...byMessage]) {
        if (seen.has(c.id) || seen.size >= limit) continue;
        seen.add(c.id);
        out.push({ type: 'chat', id: c.id, title: c.title, snippet: c.content ? snippet(c.content, q) : '', updated_at: c.updated_at, archived: Boolean(c.archived) });
      }
    }
    if (types.includes('documents') && perms.includes('documents.use')) {
      for (const x of await d.all(
        `SELECT id, title, plain_text, updated_at FROM documents WHERE user_id = ? AND (LOWER(title) LIKE ? OR LOWER(plain_text) LIKE ?) ORDER BY updated_at DESC LIMIT ${limit}`,
        [uid, like, like])) out.push({ type: 'document', id: x.id, title: x.title, snippet: snippet(x.plain_text, q), updated_at: x.updated_at });
    }
    if (types.includes('projects') && perms.includes('projects.use')) {
      for (const x of await d.all(
        `SELECT id, name, description, updated_at FROM projects WHERE user_id = ? AND (LOWER(name) LIKE ? OR LOWER(description) LIKE ? OR LOWER(instructions) LIKE ?) ORDER BY updated_at DESC LIMIT ${limit}`,
        [uid, like, like, like])) out.push({ type: 'project', id: x.id, title: x.name, snippet: snippet(x.description, q), updated_at: x.updated_at });
    }
    if (types.includes('files') && perms.includes('files.use')) {
      for (const x of await d.all(
        `SELECT id, name, text_content, category, updated_at FROM files WHERE user_id = ? AND (LOWER(name) LIKE ? OR LOWER(text_content) LIKE ?) ORDER BY updated_at DESC LIMIT ${limit}`,
        [uid, like, like])) out.push({ type: 'file', id: x.id, title: x.name, snippet: x.text_content ? snippet(x.text_content, q) : x.category, updated_at: x.updated_at });
    }
    if (types.includes('tables') && perms.includes('tables.use')) {
      for (const x of await d.all(
        `SELECT t.id, t.name, t.description, t.updated_at FROM data_tables t LEFT JOIN table_data td ON td.table_id = t.id
         WHERE t.user_id = ? AND (LOWER(t.name) LIKE ? OR LOWER(t.description) LIKE ? OR LOWER(td.rows_json) LIKE ?) ORDER BY t.updated_at DESC LIMIT ${limit}`,
        [uid, like, like, like])) out.push({ type: 'table', id: x.id, title: x.name, snippet: snippet(x.description, q), updated_at: x.updated_at });
    }
    if (types.includes('artifacts') && perms.includes('artifacts.use')) {
      for (const x of await d.all(
        `SELECT id, title, type, content, updated_at FROM artifacts WHERE user_id = ? AND (LOWER(title) LIKE ? OR LOWER(content) LIKE ?) ORDER BY updated_at DESC LIMIT ${limit}`,
        [uid, like, like])) out.push({ type: 'artifact', id: x.id, title: x.title, snippet: `${x.type} · ${snippet(x.content, q, 100)}`, updated_at: x.updated_at });
    }
    res.json({ query: q, results: out });
  }));

  return r;
}
