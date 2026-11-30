// Admin: RonGPT AI Development. Datasets are validated from uploaded files;
// model registry entries point at configured provider models. Training needs
// a GPU worker, which this installation does not have — the API says so
// instead of pretending to train.
import fs from 'node:fs';
import { Router } from 'express';
import { db } from '../db/index.js';
import { ah, badRequest, notFound, parseJson } from '../lib/http.js';
import { validate, v } from '../lib/validate.js';
import { uuid } from '../lib/crypto.js';
import { requirePermission } from '../middleware/auth.js';
import { audit } from '../lib/log.js';
import { tr } from '../lib/i18n.js';
import { storedPath } from '../files/storage.js';

const MAX_DATASET_BYTES = 200 * 1024 * 1024;
const MAX_ERRORS = 20;

// Minimal RFC 4180 CSV record splitter (quoted fields, escaped quotes, CRLF).
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"' && field === '') quoted = true;
    else if (ch === ',') { row.push(field); field = ''; } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += ch;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return { rows: rows.filter((r) => !(r.length === 1 && r[0] === '')), unterminated: quoted };
}

export function validateDataset(text, format) {
  const errors = [];
  let rows = 0;
  let columns = null;
  if (format === 'jsonl') {
    const keys = new Map();
    text.split(/\r?\n/).forEach((line, i) => {
      if (!line.trim()) return;
      try {
        const obj = JSON.parse(line);
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error(tr('not a JSON object'));
        rows += 1;
        for (const k of Object.keys(obj)) keys.set(k, (keys.get(k) || 0) + 1);
      } catch (err) {
        if (errors.length < MAX_ERRORS) errors.push(tr('Line {line}: {error}', { line: i + 1, error: err.message.slice(0, 120) }));
      }
    });
    columns = [...keys.entries()].sort((a, b) => b[1] - a[1]).slice(0, 30).map(([k, n]) => ({ name: k, present: n }));
    if (rows && columns.length) {
      const chat = keys.has('messages');
      const pair = (keys.has('prompt') && keys.has('completion')) || (keys.has('input') && keys.has('output'));
      if (!chat && !pair) errors.push(tr('No common training layout found (expected "messages", "prompt"/"completion" or "input"/"output").'));
    }
  } else {
    const { rows: parsed, unterminated } = parseCsv(text);
    if (unterminated) errors.push(tr('The file ends inside a quoted field.'));
    const header = parsed.shift() || [];
    if (!header.length || header.every((h) => !h.trim())) errors.push(tr('The CSV file has no header row.'));
    columns = header.map((h) => ({ name: h.trim() }));
    parsed.forEach((r, i) => {
      if (r.length !== header.length && errors.length < MAX_ERRORS) {
        errors.push(tr('Row {row}: expected {expected} fields, found {found}.', { row: i + 2, expected: header.length, found: r.length }));
      }
    });
    rows = parsed.length;
  }
  if (!rows) errors.push(tr('The dataset contains no rows.'));
  return { rows, columns, errors, valid: errors.length === 0 };
}

function shapeDataset(d) {
  return { ...d, validation: parseJson(d.validation, null) };
}

export function aiDevRouter() {
  const r = Router();
  r.use(requirePermission('admin.access', 'admin.providers'));

  r.get('/status', ah(async (req, res) => {
    // No training backend is integrated; report this honestly.
    res.json({ training: { available: false, reason: tr('Training requires a GPU worker – not configured.') } });
  }));

  // Uploaded files the admin can turn into datasets.
  r.get('/files', ah(async (req, res) => {
    const rows = await db().all(
      "SELECT id, name, ext, size, created_at FROM files WHERE user_id = ? AND ext IN ('jsonl', 'csv', 'json', 'txt') ORDER BY created_at DESC LIMIT 200",
      [req.user.id],
    );
    res.json(rows);
  }));

  r.get('/datasets', ah(async (req, res) => {
    res.json((await db().all('SELECT * FROM ai_datasets ORDER BY name ASC, version DESC')).map(shapeDataset));
  }));

  r.post('/datasets', ah(async (req, res) => {
    const input = validate(req.body, {
      name: v.string({ required: true, max: 120, label: 'Name' }), description: v.string({ max: 2000 }),
      file_id: v.string({ required: true, max: 64, label: 'File' }), format: v.oneOf(['jsonl', 'csv'], { label: 'Format' }),
    });
    const file = await db().get('SELECT * FROM files WHERE id = ? AND user_id = ?', [input.file_id, req.user.id]);
    if (!file) throw notFound(tr('File not found.'));
    const format = input.format || (file.ext === 'csv' ? 'csv' : 'jsonl');
    if (file.size > MAX_DATASET_BYTES) throw badRequest(tr('Datasets larger than 200 MB are not supported.'));
    let text;
    try {
      text = fs.readFileSync(storedPath(file.stored_name), 'utf8');
    } catch {
      throw badRequest(tr('The stored file could not be read.'));
    }
    const result = validateDataset(text, format);
    const prev = await db().get('SELECT MAX(version) AS v FROM ai_datasets WHERE name = ?', [input.name]);
    const id = uuid();
    await db().run(
      `INSERT INTO ai_datasets (id, name, description, version, format, file_id, file_name, size, row_count, status, validation, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, input.name, input.description || null, (Number(prev?.v) || 0) + 1, format, file.id, file.name, file.size, result.rows,
        result.valid ? 'valid' : 'invalid', JSON.stringify({ columns: result.columns, errors: result.errors }), req.user.id, Date.now()],
    );
    await audit(req, 'admin.dataset_created', { targetType: 'dataset', targetId: id, details: { rows: result.rows, valid: result.valid } });
    res.status(201).json(shapeDataset(await db().get('SELECT * FROM ai_datasets WHERE id = ?', [id])));
  }));

  r.delete('/datasets/:id', ah(async (req, res) => {
    const result = await db().run('DELETE FROM ai_datasets WHERE id = ?', [req.params.id]);
    if (!result.changes) throw notFound(tr('Dataset not found.'));
    await db().run('UPDATE ai_dev_models SET dataset_id = NULL WHERE dataset_id = ?', [req.params.id]);
    await audit(req, 'admin.dataset_deleted', { targetType: 'dataset', targetId: req.params.id });
    res.json({ ok: true });
  }));

  r.get('/models', ah(async (req, res) => {
    const rows = await db().all(
      `SELECT d.*, m.name AS base_model_name, m.model_identifier, p.name AS provider_name, s.name AS dataset_name, s.version AS dataset_version
       FROM ai_dev_models d LEFT JOIN ai_models m ON m.id = d.base_model_id LEFT JOIN ai_providers p ON p.id = m.provider_id
       LEFT JOIN ai_datasets s ON s.id = d.dataset_id ORDER BY d.created_at DESC`,
    );
    res.json(rows);
  }));

  r.post('/models', ah(async (req, res) => {
    const input = validate(req.body, {
      name: v.string({ required: true, max: 120, label: 'Name' }), base_model_id: v.string({ required: true, max: 64, label: 'Base model' }),
      dataset_id: v.nullableId(), notes: v.string({ max: 4000 }),
    });
    if (!(await db().get('SELECT id FROM ai_models WHERE id = ?', [input.base_model_id]))) throw badRequest(tr('Unknown base model.'));
    if (input.dataset_id && !(await db().get('SELECT id FROM ai_datasets WHERE id = ?', [input.dataset_id]))) throw badRequest(tr('Dataset not found.'));
    const ts = Date.now();
    const id = uuid();
    await db().run(
      'INSERT INTO ai_dev_models (id, name, base_model_id, dataset_id, status, notes, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [id, input.name, input.base_model_id, input.dataset_id || null, 'registered', input.notes || null, req.user.id, ts, ts],
    );
    await audit(req, 'admin.dev_model_registered', { targetType: 'dev_model', targetId: id });
    res.status(201).json(await db().get('SELECT * FROM ai_dev_models WHERE id = ?', [id]));
  }));

  r.delete('/models/:id', ah(async (req, res) => {
    const result = await db().run('DELETE FROM ai_dev_models WHERE id = ?', [req.params.id]);
    if (!result.changes) throw notFound(tr('Registry entry not found.'));
    res.json({ ok: true });
  }));

  return r;
}
