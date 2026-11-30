// File manager: upload, list, preview, download, rename, move, delete.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { Router } from 'express';
import multer from 'multer';
import { db } from '../db/index.js';
import { ah, badRequest, notFound, HttpError } from '../lib/http.js';
import { validate, v } from '../lib/validate.js';
import { uuid } from '../lib/crypto.js';
import { requirePermission } from '../middleware/auth.js';
import { getAppSettings, getUserSettings } from '../lib/settings.js';
import {
  extOf, categoryOf, isBlocked, sanitizeName, uploadsDir, storedPath, extractText, INLINE_IMAGE_TYPES,
} from '../files/storage.js';
import { tr } from '../lib/i18n.js';

function shape(f) {
  return {
    id: f.id, name: f.name, ext: f.ext, mime: f.mime, size: Number(f.size), category: f.category, project_id: f.project_id,
    project_name: f.project_name, parse_status: f.parse_status, parse_message: f.parse_message,
    has_text: Boolean(f.has_text), created_at: f.created_at, updated_at: f.updated_at,
  };
}

function hashFile(p) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(p).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
  });
}

export function filesRouter() {
  const r = Router();
  r.use(requirePermission('files.use'));

  r.get('/', ah(async (req, res) => {
    const params = [req.user.id];
    let where = 'f.user_id = ?';
    if (req.query.project === 'none') where += ' AND f.project_id IS NULL';
    else if (req.query.project) {
      where += ' AND f.project_id = ?';
      params.push(req.query.project);
    }
    if (req.query.category) {
      where += ' AND f.category = ?';
      params.push(req.query.category);
    }
    if (req.query.q) {
      where += ' AND LOWER(f.name) LIKE ?';
      params.push(`%${String(req.query.q).toLowerCase().slice(0, 100)}%`);
    }
    const order = { name: 'f.name ASC', size: 'f.size DESC', oldest: 'f.created_at ASC' }[req.query.sort] || 'f.created_at DESC';
    const rows = await db().all(
      `SELECT f.id, f.name, f.ext, f.mime, f.size, f.category, f.project_id, f.parse_status, f.parse_message, f.created_at, f.updated_at,
        CASE WHEN f.text_content IS NULL THEN 0 ELSE 1 END AS has_text, p.name AS project_name
       FROM files f LEFT JOIN projects p ON p.id = f.project_id WHERE ${where} ORDER BY ${order} LIMIT 1000`, params,
    );
    const usage = await db().get('SELECT COALESCE(SUM(size), 0) AS bytes, COUNT(*) AS n FROM files WHERE user_id = ?', [req.user.id]);
    const byCat = await db().all('SELECT category, COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes FROM files WHERE user_id = ? GROUP BY category', [req.user.id]);
    res.json({ files: rows.map(shape), usage: { bytes: Number(usage.bytes), count: Number(usage.n), byCategory: byCat.map((c) => ({ ...c, n: Number(c.n), bytes: Number(c.bytes) })) } });
  }));

  r.post('/', ah(async (req, res, next) => {
    const settings = await getAppSettings();
    const upload = multer({
      storage: multer.diskStorage({
        destination: (_req, _file, cb) => cb(null, uploadsDir()),
        filename: (_req, file, cb) => {
          const ext = extOf(file.originalname);
          cb(null, `${uuid()}${ext ? '.' + ext : ''}`);
        },
      }),
      limits: { fileSize: settings.max_upload_mb * 1024 * 1024, files: 20 },
      fileFilter: (_req, file, cb) => {
        const ext = extOf(file.originalname);
        if (isBlocked(ext)) return cb(new HttpError(400, tr('Files of type .{ext} are not allowed.', { ext })));
        cb(null, true);
      },
    }).array('files', 20);
    await new Promise((resolve, reject) => upload(req, res, (err) => {
      if (!err) return resolve();
      if (err.code === 'LIMIT_FILE_SIZE') return reject(badRequest(tr('Files must be smaller than {max_upload_mb} MB.', { max_upload_mb: settings.max_upload_mb })));
      reject(err instanceof HttpError ? err : badRequest(err.message));
    }));
    const projectId = req.body?.project_id || null;
    if (projectId) {
      const p = await db().get('SELECT id FROM projects WHERE id = ? AND user_id = ?', [projectId, req.user.id]);
      if (!p) {
        for (const f of req.files || []) fs.rmSync(f.path, { force: true });
        throw badRequest(tr('Project not found.'));
      }
    }
    if (!req.files?.length) throw badRequest(tr('No files were uploaded.'));
    const us = await getUserSettings(req.user.id);
    const created = [];
    for (const f of req.files) {
      // Busboy decodes names as latin1; recover UTF-8 names.
      const original = sanitizeName(Buffer.from(f.originalname, 'latin1').toString('utf8'));
      const ext = extOf(original);
      const parsed = us.upload_auto_parse ? extractText(f.path, ext) : { status: 'pending', message: 'Automatic parsing is disabled.', text: null };
      const ts = Date.now();
      const row = {
        id: uuid(), user_id: req.user.id, project_id: projectId, name: original, stored_name: f.filename,
        mime: INLINE_IMAGE_TYPES[ext] || f.mimetype || 'application/octet-stream', ext, size: f.size,
        category: categoryOf(ext), sha256: await hashFile(f.path), parse_status: parsed.status, parse_message: parsed.message,
        text_content: parsed.text, created_at: ts, updated_at: ts,
      };
      await db().run(
        `INSERT INTO files (id, user_id, project_id, name, stored_name, mime, ext, size, category, sha256, parse_status, parse_message, text_content, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [row.id, row.user_id, row.project_id, row.name, row.stored_name, row.mime, row.ext, row.size, row.category, row.sha256,
          row.parse_status, row.parse_message, row.text_content, row.created_at, row.updated_at],
      );
      created.push(shape({ ...row, has_text: Boolean(row.text_content) }));
    }
    res.status(201).json(created);
  }));

  async function own(req) {
    const f = await db().get('SELECT * FROM files WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
    if (!f) throw notFound(tr('File not found.'));
    return f;
  }

  r.get('/:id', ah(async (req, res) => {
    const f = await own(req);
    res.json({ ...shape({ ...f, has_text: Boolean(f.text_content) }), text_preview: f.text_content ? f.text_content.slice(0, 200_000) : null });
  }));

  // Download (attachment) or inline view for safe types only.
  r.get('/:id/content', ah(async (req, res) => {
    const f = await own(req);
    const p = storedPath(f.stored_name);
    if (!fs.existsSync(p)) throw notFound(tr('The stored file is missing.'));
    const inline = req.query.inline === '1' && (INLINE_IMAGE_TYPES[f.ext] || f.ext === 'pdf');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // PDFs need the browser's built-in viewer, which a CSP sandbox disables.
    res.setHeader('Content-Security-Policy', inline && f.ext === 'pdf'
      ? "frame-ancestors 'self'"
      : "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
    res.setHeader('Content-Type', inline ? (INLINE_IMAGE_TYPES[f.ext] || 'application/pdf') : 'application/octet-stream');
    res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name)}`);
    res.setHeader('Content-Length', f.size);
    fs.createReadStream(p).pipe(res);
  }));

  r.patch('/:id', ah(async (req, res) => {
    const f = await own(req);
    const input = validate(req.body, { name: v.string({ max: 200, label: 'Name' }), project_id: v.nullableId() });
    if (input.project_id) {
      const p = await db().get('SELECT id FROM projects WHERE id = ? AND user_id = ?', [input.project_id, req.user.id]);
      if (!p) throw badRequest(tr('Project not found.'));
    }
    let name = f.name;
    if (input.name) {
      name = sanitizeName(input.name);
      // Keep the extension stable so categorization and parsing remain accurate.
      if (extOf(name) !== f.ext && f.ext) name = `${name}.${f.ext}`;
    }
    await db().run('UPDATE files SET name = ?, project_id = ?, updated_at = ? WHERE id = ?',
      [name, input.project_id !== undefined ? input.project_id : f.project_id, Date.now(), f.id]);
    res.json({ ok: true });
  }));

  r.post('/:id/parse', ah(async (req, res) => {
    const f = await own(req);
    const parsed = extractText(storedPath(f.stored_name), f.ext);
    await db().run('UPDATE files SET parse_status = ?, parse_message = ?, text_content = ?, updated_at = ? WHERE id = ?',
      [parsed.status, parsed.message, parsed.text, Date.now(), f.id]);
    res.json({ parse_status: parsed.status, parse_message: parsed.message });
  }));

  r.delete('/:id', ah(async (req, res) => {
    const f = await own(req);
    fs.rmSync(storedPath(f.stored_name), { force: true });
    await db().run('DELETE FROM files WHERE id = ?', [f.id]);
    res.json({ ok: true });
  }));

  return r;
}
