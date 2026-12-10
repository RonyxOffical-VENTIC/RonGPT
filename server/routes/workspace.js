// Projects, documents, tables and artifacts.
import { Router } from 'express';
import { db } from '../db/index.js';
import { ah, badRequest, notFound, parseJson } from '../lib/http.js';
import { validate, v } from '../lib/validate.js';
import { uuid } from '../lib/crypto.js';
import { requirePermission } from '../middleware/auth.js';
import { audit } from '../lib/log.js';
import { tr } from '../lib/i18n.js';

async function assertProject(req, projectId) {
  if (!projectId) return;
  const p = await db().get('SELECT id FROM projects WHERE id = ? AND user_id = ?', [projectId, req.user.id]);
  if (!p) throw badRequest(tr('Project not found.'));
}

function listQuery(req, table, columns, orderBy = 'updated_at DESC') {
  const params = [req.user.id];
  let where = 't.user_id = ?';
  if (req.query.project === 'none') where += ' AND t.project_id IS NULL';
  else if (req.query.project) {
    where += ' AND t.project_id = ?';
    params.push(req.query.project);
  }
  return { sql: `SELECT ${columns}, p.name AS project_name FROM ${table} t LEFT JOIN projects p ON p.id = t.project_id WHERE ${where}`, params, orderBy };
}

// ---------------- Projects ----------------
export function projectsRouter() {
  const r = Router();
  r.use(requirePermission('projects.use'));
  const schema = {
    name: v.string({ required: true, max: 120, label: 'Name' }),
    description: v.string({ max: 2000, label: 'Description' }),
    instructions: v.text({ max: 50_000, label: 'Instructions' }),
    archived: v.bool(),
  };

  r.get('/', ah(async (req, res) => {
    const rows = await db().all(
      `SELECT p.*,
        (SELECT COUNT(*) FROM conversations c WHERE c.project_id = p.id) AS chat_count,
        (SELECT COUNT(*) FROM documents d WHERE d.project_id = p.id) AS document_count,
        (SELECT COUNT(*) FROM data_tables t WHERE t.project_id = p.id) AS table_count,
        (SELECT COUNT(*) FROM files f WHERE f.project_id = p.id) AS file_count,
        (SELECT COUNT(*) FROM artifacts a WHERE a.project_id = p.id) AS artifact_count
       FROM projects p WHERE p.user_id = ? AND p.archived = ? ORDER BY p.updated_at DESC`,
      [req.user.id, req.query.archived === '1' ? 1 : 0],
    );
    res.json(rows.map((p) => ({ ...p, archived: Boolean(p.archived) })));
  }));

  r.post('/', ah(async (req, res) => {
    const input = validate(req.body, schema);
    const ts = Date.now();
    const id = uuid();
    await db().run('INSERT INTO projects (id, user_id, name, description, instructions, archived, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?)',
      [id, req.user.id, input.name, input.description || '', input.instructions || '', ts, ts]);
    res.status(201).json(await db().get('SELECT * FROM projects WHERE id = ?', [id]));
  }));

  r.get('/:id', ah(async (req, res) => {
    const p = await db().get('SELECT * FROM projects WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
    if (!p) throw notFound(tr('Project not found.'));
    res.json({ ...p, archived: Boolean(p.archived) });
  }));

  r.patch('/:id', ah(async (req, res) => {
    const p = await db().get('SELECT * FROM projects WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
    if (!p) throw notFound(tr('Project not found.'));
    const input = validate({ name: p.name, ...req.body }, schema);
    await db().run('UPDATE projects SET name = ?, description = ?, instructions = ?, archived = ?, updated_at = ? WHERE id = ?',
      [input.name, input.description ?? p.description, input.instructions ?? p.instructions, input.archived ?? Boolean(p.archived), Date.now(), p.id]);
    res.json(await db().get('SELECT * FROM projects WHERE id = ?', [p.id]));
  }));

  // Deleting a project keeps its contents unless delete_contents is set.
  r.delete('/:id', ah(async (req, res) => {
    const p = await db().get('SELECT * FROM projects WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
    if (!p) throw notFound(tr('Project not found.'));
    const deleteContents = req.query.delete_contents === '1';
    await db().transaction(async (tx) => {
      for (const t of ['conversations', 'documents', 'data_tables', 'artifacts']) {
        if (deleteContents) await tx.run(`DELETE FROM ${t} WHERE project_id = ? AND user_id = ?`, [p.id, req.user.id]);
        else await tx.run(`UPDATE ${t} SET project_id = NULL WHERE project_id = ?`, [p.id]);
      }
      await tx.run('UPDATE files SET project_id = NULL WHERE project_id = ?', [p.id]);
      await tx.run('DELETE FROM projects WHERE id = ?', [p.id]);
    });
    await audit(req, 'project.deleted', { targetType: 'project', targetId: p.id, details: { name: p.name, deleteContents } });
    res.json({ ok: true });
  }));

  return r;
}

// ---------------- Documents ----------------
export function documentsRouter() {
  const r = Router();
  r.use(requirePermission('documents.use'));
  const schema = {
    title: v.string({ max: 200, label: 'Title' }),
    content: v.text({ max: 5_000_000 }),
    plain_text: v.text({ max: 5_000_000 }),
    project_id: v.nullableId(),
  };
  const countWords = (t) => (String(t || '').trim().match(/\S+/g) || []).length;

  r.get('/', ah(async (req, res) => {
    const q = listQuery(req, 'documents', 't.id, t.title, t.project_id, t.word_count, t.created_at, t.updated_at');
    let sql = q.sql;
    if (req.query.q) {
      sql += ' AND (LOWER(t.title) LIKE ? OR LOWER(t.plain_text) LIKE ?)';
      const s = `%${String(req.query.q).toLowerCase().slice(0, 100)}%`;
      q.params.push(s, s);
    }
    res.json(await db().all(`${sql} ORDER BY t.${q.orderBy} LIMIT 500`, q.params));
  }));

  r.post('/', ah(async (req, res) => {
    const input = validate(req.body, schema);
    await assertProject(req, input.project_id);
    const ts = Date.now();
    const id = uuid();
    await db().run(
      'INSERT INTO documents (id, user_id, project_id, title, content, plain_text, word_count, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [id, req.user.id, input.project_id || null, input.title || 'Untitled document', input.content || '', input.plain_text || '', countWords(input.plain_text), ts, ts],
    );
    res.status(201).json(await db().get('SELECT * FROM documents WHERE id = ?', [id]));
  }));

  r.get('/:id', ah(async (req, res) => {
    const d = await db().get(
      'SELECT d.*, p.name AS project_name FROM documents d LEFT JOIN projects p ON p.id = d.project_id WHERE d.id = ? AND d.user_id = ?',
      [req.params.id, req.user.id],
    );
    if (!d) throw notFound(tr('Document not found.'));
    res.json(d);
  }));

  r.patch('/:id', ah(async (req, res) => {
    const d = await db().get('SELECT * FROM documents WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
    if (!d) throw notFound(tr('Document not found.'));
    const input = validate(req.body, schema);
    if (input.project_id !== undefined) await assertProject(req, input.project_id);
    const next = {
      title: input.title !== undefined ? (input.title || 'Untitled document') : d.title,
      content: input.content ?? d.content,
      plain_text: input.plain_text ?? d.plain_text,
      project_id: input.project_id !== undefined ? input.project_id : d.project_id,
    };
    const ts = Date.now();
    await db().run('UPDATE documents SET title = ?, content = ?, plain_text = ?, word_count = ?, project_id = ?, updated_at = ? WHERE id = ?',
      [next.title, next.content, next.plain_text, countWords(next.plain_text), next.project_id, ts, d.id]);
    res.json({ ok: true, updated_at: ts });
  }));

  r.post('/:id/duplicate', ah(async (req, res) => {
    const d = await db().get('SELECT * FROM documents WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
    if (!d) throw notFound(tr('Document not found.'));
    const ts = Date.now();
    const id = uuid();
    await db().run(
      'INSERT INTO documents (id, user_id, project_id, title, content, plain_text, word_count, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [id, req.user.id, d.project_id, `${d.title} (copy)`.slice(0, 200), d.content, d.plain_text, d.word_count, ts, ts],
    );
    res.status(201).json({ id });
  }));

  r.delete('/:id', ah(async (req, res) => {
    const result = await db().run('DELETE FROM documents WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
    if (!result.changes) throw notFound(tr('Document not found.'));
    res.json({ ok: true });
  }));

  return r;
}

// ---------------- Tables ----------------
const MAX_COLUMNS = 200;
const MAX_ROWS = 50_000;

export function cleanColumns(columns) {
  if (!Array.isArray(columns) || columns.length > MAX_COLUMNS) throw badRequest(tr('Tables support up to {MAX_COLUMNS} columns.', { MAX_COLUMNS }));
  return columns.map((c) => ({
    id: String(c.id || uuid()).slice(0, 64),
    name: String(c.name ?? '').slice(0, 120) || 'Column',
    type: ['text', 'number', 'date', 'boolean'].includes(c.type) ? c.type : 'text',
    width: Number.isFinite(Number(c.width)) ? Math.max(60, Math.min(800, Number(c.width))) : 180,
  }));
}

export function cleanRows(rows, columns) {
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw badRequest(tr('Tables support up to {v0} rows.', { v0: MAX_ROWS.toLocaleString() }));
  const ids = columns.map((c) => c.id);
  return rows.map((row) => {
    const out = { _id: String(row?._id || uuid()).slice(0, 64) };
    for (const id of ids) {
      const val = row?.[id];
      out[id] = val == null ? '' : String(val).slice(0, 10_000);
    }
    return out;
  });
}

export function tablesRouter() {
  const r = Router();
  r.use(requirePermission('tables.use'));

  r.get('/', ah(async (req, res) => {
    const q = listQuery(req, 'data_tables', 't.id, t.name, t.description, t.project_id, t.row_count, t.columns_json, t.created_at, t.updated_at');
    let sql = q.sql;
    if (req.query.q) {
      sql += ' AND LOWER(t.name) LIKE ?';
      q.params.push(`%${String(req.query.q).toLowerCase().slice(0, 100)}%`);
    }
    const rows = await db().all(`${sql} ORDER BY t.${q.orderBy} LIMIT 500`, q.params);
    res.json(rows.map((t) => ({ ...t, column_count: parseJson(t.columns_json, []).length, columns_json: undefined })));
  }));

  r.post('/', ah(async (req, res) => {
    const input = validate(req.body, {
      name: v.string({ max: 200, label: 'Name' }), description: v.string({ max: 2000 }), project_id: v.nullableId(),
      columns: v.any(), rows: v.any(),
    });
    await assertProject(req, input.project_id);
    const columns = cleanColumns(input.columns || [
      { name: 'Name', type: 'text' }, { name: 'Value', type: 'text' }, { name: 'Notes', type: 'text' },
    ]);
    const rows = cleanRows(input.rows || Array.from({ length: 5 }, () => ({})), columns);
    const ts = Date.now();
    const id = uuid();
    await db().transaction(async (tx) => {
      await tx.run(
        'INSERT INTO data_tables (id, user_id, project_id, name, description, columns_json, row_count, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [id, req.user.id, input.project_id || null, input.name || 'Untitled table', input.description || '', JSON.stringify(columns), rows.length, ts, ts],
      );
      await tx.run('INSERT INTO table_data (table_id, rows_json, updated_at) VALUES (?, ?, ?)', [id, JSON.stringify(rows), ts]);
    });
    res.status(201).json({ id });
  }));

  r.get('/:id', ah(async (req, res) => {
    const t = await db().get(
      'SELECT t.*, p.name AS project_name FROM data_tables t LEFT JOIN projects p ON p.id = t.project_id WHERE t.id = ? AND t.user_id = ?',
      [req.params.id, req.user.id],
    );
    if (!t) throw notFound(tr('Table not found.'));
    const data = await db().get('SELECT rows_json FROM table_data WHERE table_id = ?', [t.id]);
    res.json({ ...t, columns: parseJson(t.columns_json, []), rows: parseJson(data?.rows_json, []), columns_json: undefined });
  }));

  r.put('/:id', ah(async (req, res) => {
    const t = await db().get('SELECT * FROM data_tables WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
    if (!t) throw notFound(tr('Table not found.'));
    const input = validate(req.body, {
      name: v.string({ max: 200 }), description: v.string({ max: 2000 }), project_id: v.nullableId(), columns: v.any(), rows: v.any(),
    });
    if (input.project_id !== undefined) await assertProject(req, input.project_id);
    const columns = input.columns ? cleanColumns(input.columns) : parseJson(t.columns_json, []);
    const ts = Date.now();
    await db().transaction(async (tx) => {
      let rowCount = t.row_count;
      if (input.rows) {
        const rows = cleanRows(input.rows, columns);
        rowCount = rows.length;
        await tx.run('UPDATE table_data SET rows_json = ?, updated_at = ? WHERE table_id = ?', [JSON.stringify(rows), ts, t.id]);
      }
      await tx.run('UPDATE data_tables SET name = ?, description = ?, project_id = ?, columns_json = ?, row_count = ?, updated_at = ? WHERE id = ?', [
        input.name !== undefined ? (input.name || 'Untitled table') : t.name, input.description ?? t.description,
        input.project_id !== undefined ? input.project_id : t.project_id, JSON.stringify(columns), rowCount, ts, t.id,
      ]);
    });
    res.json({ ok: true, updated_at: ts });
  }));

  r.delete('/:id', ah(async (req, res) => {
    const result = await db().run('DELETE FROM data_tables WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
    if (!result.changes) throw notFound(tr('Table not found.'));
    res.json({ ok: true });
  }));

  return r;
}

// ---------------- Artifacts ----------------
export const ARTIFACT_TYPES = ['html', 'react', 'svg', 'markdown', 'code'];

export function artifactsRouter() {
  const r = Router();
  r.use(requirePermission('artifacts.use'));
  const schema = {
    title: v.string({ max: 200, label: 'Title' }),
    type: v.oneOf(ARTIFACT_TYPES, { label: 'Type' }),
    language: v.string({ max: 40 }),
    content: v.text({ max: 2_000_000 }),
    project_id: v.nullableId(),
    conversation_id: v.nullableId(),
    message_id: v.nullableId(),
    note: v.string({ max: 200 }),
  };

  r.get('/', ah(async (req, res) => {
    const q = listQuery(req, 'artifacts', 't.id, t.title, t.type, t.language, t.project_id, t.conversation_id, t.current_version, t.created_at, t.updated_at');
    let sql = q.sql;
    if (req.query.q) {
      sql += ' AND LOWER(t.title) LIKE ?';
      q.params.push(`%${String(req.query.q).toLowerCase().slice(0, 100)}%`);
    }
    if (req.query.conversation) {
      sql += ' AND t.conversation_id = ?';
      q.params.push(req.query.conversation);
    }
    res.json(await db().all(`${sql} ORDER BY t.${q.orderBy} LIMIT 500`, q.params));
  }));

  r.post('/', ah(async (req, res) => {
    const input = validate(req.body, schema);
    await assertProject(req, input.project_id);
    if (input.conversation_id) {
      const c = await db().get('SELECT id, project_id FROM conversations WHERE id = ? AND user_id = ?', [input.conversation_id, req.user.id]);
      if (!c) throw badRequest(tr('Conversation not found.'));
      if (input.project_id === undefined) input.project_id = c.project_id;
    }
    const ts = Date.now();
    const id = uuid();
    const content = input.content || '';
    await db().transaction(async (tx) => {
      await tx.run(
        `INSERT INTO artifacts (id, user_id, project_id, conversation_id, message_id, title, type, language, content, current_version, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        [id, req.user.id, input.project_id || null, input.conversation_id || null, input.message_id || null,
          input.title || 'Untitled artifact', input.type || 'html', input.language || null, content, ts, ts],
      );
      await tx.run('INSERT INTO artifact_versions (id, artifact_id, version, title, content, note, created_at) VALUES (?, ?, 1, ?, ?, ?, ?)',
        [uuid(), id, input.title || 'Untitled artifact', content, input.note || 'Created', ts]);
    });
    res.status(201).json({ id });
  }));

  r.get('/:id', ah(async (req, res) => {
    const a = await db().get(
      'SELECT a.*, p.name AS project_name FROM artifacts a LEFT JOIN projects p ON p.id = a.project_id WHERE a.id = ? AND a.user_id = ?',
      [req.params.id, req.user.id],
    );
    if (!a) throw notFound(tr('Artifact not found.'));
    const versions = await db().all('SELECT id, version, title, note, created_at FROM artifact_versions WHERE artifact_id = ? ORDER BY version DESC', [a.id]);
    res.json({ ...a, versions });
  }));

  r.get('/:id/versions/:version', ah(async (req, res) => {
    const a = await db().get('SELECT id FROM artifacts WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
    if (!a) throw notFound(tr('Artifact not found.'));
    const ver = await db().get('SELECT * FROM artifact_versions WHERE artifact_id = ? AND version = ?', [a.id, Number(req.params.version)]);
    if (!ver) throw notFound(tr('Version not found.'));
    res.json(ver);
  }));

  // Saving content creates a new version; metadata-only edits do not.
  r.patch('/:id', ah(async (req, res) => {
    const a = await db().get('SELECT * FROM artifacts WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
    if (!a) throw notFound(tr('Artifact not found.'));
    const input = validate(req.body, schema);
    if (input.project_id !== undefined) await assertProject(req, input.project_id);
    const ts = Date.now();
    const contentChanged = input.content !== undefined && input.content !== a.content;
    const version = contentChanged ? a.current_version + 1 : a.current_version;
    const title = input.title !== undefined ? (input.title || 'Untitled artifact') : a.title;
    await db().transaction(async (tx) => {
      await tx.run('UPDATE artifacts SET title = ?, type = ?, language = ?, content = ?, project_id = ?, current_version = ?, updated_at = ? WHERE id = ?', [
        title, input.type || a.type, input.language !== undefined ? input.language : a.language,
        input.content ?? a.content, input.project_id !== undefined ? input.project_id : a.project_id, version, ts, a.id,
      ]);
      if (contentChanged) {
        await tx.run('INSERT INTO artifact_versions (id, artifact_id, version, title, content, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
          [uuid(), a.id, version, title, input.content, input.note || null, ts]);
      }
    });
    res.json({ ok: true, version, updated_at: ts });
  }));

  r.delete('/:id', ah(async (req, res) => {
    const result = await db().run('DELETE FROM artifacts WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
    if (!result.changes) throw notFound(tr('Artifact not found.'));
    res.json({ ok: true });
  }));

  return r;
}
