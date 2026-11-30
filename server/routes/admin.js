// Administration: users, roles, application settings, system status and logs.
import os from 'node:os';
import fs from 'node:fs';
import { Router } from 'express';
import { db } from '../db/index.js';
import { ah, badRequest, notFound } from '../lib/http.js';
import { validate, v, assertPassword } from '../lib/validate.js';
import { hashPassword, uuid } from '../lib/crypto.js';
import { requirePermission, clearPermissionCache } from '../middleware/auth.js';
import { getAppSettings, updateAppSettings, APP_SETTING_DEFAULTS } from '../lib/settings.js';
import { audit, readSystemLog } from '../lib/log.js';
import { createResetLink } from './auth.js';
import { deleteUserData } from '../lib/userdata.js';
import { PRODUCT, readLock, loadConfig, DATA_DIR, storageDir } from '../config.js';
import { directorySize } from '../files/storage.js';
import { MIGRATIONS } from '../db/migrate.js';
import { PERMISSIONS } from '../db/schema.js';
import { tr } from '../lib/i18n.js';

const startedAt = Date.now();

export function adminRouter() {
  const r = Router();
  r.use(requirePermission('admin.access'));

  // ---- Overview: only real, measured values ----
  r.get('/overview', ah(async (req, res) => {
    const d = db();
    const count = async (sql, p = []) => Number((await d.get(sql, p))?.n || 0);
    const dayAgo = Date.now() - 864e5;
    const counts = {
      users: await count('SELECT COUNT(*) AS n FROM users'),
      active_users: await count("SELECT COUNT(*) AS n FROM users WHERE status = 'active'"),
      active_sessions: await count('SELECT COUNT(*) AS n FROM sessions WHERE expires_at > ?', [Date.now()]),
      conversations: await count('SELECT COUNT(*) AS n FROM conversations'),
      messages: await count('SELECT COUNT(*) AS n FROM messages'),
      messages_24h: await count('SELECT COUNT(*) AS n FROM messages WHERE created_at > ?', [dayAgo]),
      documents: await count('SELECT COUNT(*) AS n FROM documents'),
      tables: await count('SELECT COUNT(*) AS n FROM data_tables'),
      artifacts: await count('SELECT COUNT(*) AS n FROM artifacts'),
      projects: await count('SELECT COUNT(*) AS n FROM projects'),
      files: await count('SELECT COUNT(*) AS n FROM files'),
      providers: await count('SELECT COUNT(*) AS n FROM ai_providers'),
      providers_enabled: await count('SELECT COUNT(*) AS n FROM ai_providers WHERE enabled = 1'),
      models: await count('SELECT COUNT(*) AS n FROM ai_models'),
      models_available: await count('SELECT COUNT(*) AS n FROM ai_models m JOIN ai_providers p ON p.id = m.provider_id WHERE m.available = 1 AND p.enabled = 1'),
    };
    const fileBytes = Number((await d.get('SELECT COALESCE(SUM(size), 0) AS n FROM files'))?.n || 0);
    let dbStatus;
    try {
      const t0 = Date.now();
      await d.get('SELECT 1 AS ok');
      const applied = (await d.all('SELECT id, applied_at FROM migrations ORDER BY applied_at')).map((m) => m.id);
      dbStatus = {
        ok: true, dialect: d.dialect, version: await d.version(), latencyMs: Date.now() - t0, info: d.info,
        migrations: { applied: applied.length, total: MIGRATIONS.length, pending: MIGRATIONS.filter((m) => !applied.includes(m.id)).map((m) => m.id) },
      };
      if (d.dialect === 'sqlite' && d.info?.file && fs.existsSync(d.info.file)) dbStatus.sizeBytes = fs.statSync(d.info.file).size;
    } catch (err) {
      dbStatus = { ok: false, error: err.message };
    }
    const storage = storageDir();
    let disk = null;
    try {
      const st = fs.statfsSync(storage);
      disk = { free: st.bavail * st.bsize, total: st.blocks * st.bsize };
    } catch {
      disk = null;
    }
    const lock = readLock();
    const cfg = loadConfig();
    res.json({
      product: PRODUCT,
      counts,
      database: dbStatus,
      storage: { path: storage, fileBytes, onDisk: directorySize(storage), disk },
      system: {
        node: process.version, platform: `${os.type()} ${os.release()}`, arch: process.arch, hostname: os.hostname(),
        uptimeSec: Math.round((Date.now() - startedAt) / 1000), memory: process.memoryUsage(),
        systemMemory: { free: os.freemem(), total: os.totalmem() }, cpus: os.cpus().length, loadavg: os.loadavg(),
        env: process.env.NODE_ENV || 'not set', pid: process.pid,
      },
      installation: {
        installedAt: lock?.installedAt || cfg?.installedAt || null, version: lock?.version || null, installedBy: lock?.by || null,
        locked: Boolean(lock), dataDir: DATA_DIR, appUrl: cfg?.app?.url || null, environment: cfg?.app?.env || null,
      },
    });
  }));

  // ---- Users ----
  r.get('/users', requirePermission('admin.users'), ah(async (req, res) => {
    const rows = await db().all(
      `SELECT u.id, u.email, u.name, u.role_id, u.status, u.created_at, u.last_login_at,
        (SELECT COUNT(*) FROM conversations c WHERE c.user_id = u.id) AS conversation_count,
        (SELECT COALESCE(SUM(size), 0) FROM files f WHERE f.user_id = u.id) AS storage_bytes
       FROM users u ORDER BY u.created_at ASC`,
    );
    res.json(rows.map((u) => ({ ...u, storage_bytes: Number(u.storage_bytes), conversation_count: Number(u.conversation_count) })));
  }));

  r.post('/users', requirePermission('admin.users'), ah(async (req, res) => {
    const input = validate(req.body, {
      name: v.string({ required: true, max: 100, label: 'Name' }), email: v.email(),
      password: v.string({ required: true, max: 256, trim: false, label: 'Password' }), role_id: v.string({ required: true, max: 64, label: 'Role' }),
    });
    const settings = await getAppSettings();
    assertPassword(input.password, settings.password_min_length);
    if (!(await db().get('SELECT id FROM roles WHERE id = ?', [input.role_id]))) throw badRequest(tr('Unknown role.'));
    if (await db().get('SELECT id FROM users WHERE email = ?', [input.email])) throw badRequest(tr('A user with this email already exists.'));
    const ts = Date.now();
    const id = uuid();
    await db().run(
      'INSERT INTO users (id, email, name, password_hash, role_id, status, created_at, updated_at, password_changed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [id, input.email, input.name, await hashPassword(input.password), input.role_id, 'active', ts, ts, ts],
    );
    await audit(req, 'admin.user_created', { targetType: 'user', targetId: id, details: { email: input.email, role: input.role_id } });
    res.status(201).json({ id });
  }));

  async function guardLastAdmin(userId, nextRole, nextStatus) {
    const u = await db().get('SELECT role_id, status FROM users WHERE id = ?', [userId]);
    if (u?.role_id !== 'admin' || u.status !== 'active') return;
    if (nextRole === 'admin' && nextStatus === 'active') return;
    const n = await db().get("SELECT COUNT(*) AS n FROM users WHERE role_id = 'admin' AND status = 'active'");
    if (Number(n.n) <= 1) throw badRequest(tr('At least one active administrator is required.'));
  }

  r.patch('/users/:id', requirePermission('admin.users'), ah(async (req, res) => {
    const u = await db().get('SELECT * FROM users WHERE id = ?', [req.params.id]);
    if (!u) throw notFound(tr('User not found.'));
    const input = validate(req.body, {
      name: v.string({ max: 100 }), email: v.email({ required: false }), role_id: v.string({ max: 64 }),
      status: v.oneOf(['active', 'disabled']),
    });
    if (input.role_id && !(await db().get('SELECT id FROM roles WHERE id = ?', [input.role_id]))) throw badRequest(tr('Unknown role.'));
    if (input.email && input.email !== u.email && await db().get('SELECT id FROM users WHERE email = ?', [input.email])) {
      throw badRequest(tr('A user with this email already exists.'));
    }
    await guardLastAdmin(u.id, input.role_id || u.role_id, input.status || u.status);
    await db().run('UPDATE users SET name = ?, email = ?, role_id = ?, status = ?, updated_at = ? WHERE id = ?',
      [input.name || u.name, input.email || u.email, input.role_id || u.role_id, input.status || u.status, Date.now(), u.id]);
    if (input.status === 'disabled') await db().run('DELETE FROM sessions WHERE user_id = ?', [u.id]);
    await audit(req, 'admin.user_updated', { targetType: 'user', targetId: u.id, details: input });
    res.json({ ok: true });
  }));

  r.post('/users/:id/reset-link', requirePermission('admin.users'), ah(async (req, res) => {
    const u = await db().get('SELECT id, email FROM users WHERE id = ?', [req.params.id]);
    if (!u) throw notFound(tr('User not found.'));
    const token = await createResetLink(u.id, req.user.id);
    const settings = await getAppSettings();
    const base = settings.app_url || `${req.protocol}://${req.headers.host}`;
    await audit(req, 'admin.reset_link_created', { targetType: 'user', targetId: u.id });
    res.json({ url: `${base}/reset-password/${token}`, expiresInHours: 24 });
  }));

  r.post('/users/:id/revoke-sessions', requirePermission('admin.users'), ah(async (req, res) => {
    const result = await db().run('DELETE FROM sessions WHERE user_id = ?', [req.params.id]);
    await audit(req, 'admin.sessions_revoked', { targetType: 'user', targetId: req.params.id });
    res.json({ ok: true, revoked: result.changes });
  }));

  r.delete('/users/:id', requirePermission('admin.users'), ah(async (req, res) => {
    const u = await db().get('SELECT id, email FROM users WHERE id = ?', [req.params.id]);
    if (!u) throw notFound(tr('User not found.'));
    if (u.id === req.user.id) throw badRequest(tr('Use account settings to delete your own account.'));
    await guardLastAdmin(u.id, null, null);
    await deleteUserData(u.id);
    await db().run('DELETE FROM users WHERE id = ?', [u.id]);
    await audit(req, 'admin.user_deleted', { targetType: 'user', targetId: u.id, details: { email: u.email } });
    res.json({ ok: true });
  }));

  // ---- Roles ----
  r.get('/roles', ah(async (req, res) => {
    const roles = await db().all('SELECT * FROM roles ORDER BY created_at ASC');
    const perms = await db().all('SELECT * FROM role_permissions');
    const users = await db().all('SELECT role_id, COUNT(*) AS n FROM users GROUP BY role_id');
    res.json({
      permissions: PERMISSIONS,
      roles: roles.map((ro) => ({
        ...ro, is_system: Boolean(ro.is_system), permissions: perms.filter((p) => p.role_id === ro.id).map((p) => p.permission),
        user_count: Number(users.find((u) => u.role_id === ro.id)?.n || 0),
      })),
    });
  }));

  r.put('/roles/:id', requirePermission('admin.users'), ah(async (req, res) => {
    const role = await db().get('SELECT * FROM roles WHERE id = ?', [req.params.id]);
    if (!role) throw notFound(tr('Role not found.'));
    if (role.id === 'admin') throw badRequest(tr('The administrator role always has every permission.'));
    const { permissions } = validate(req.body, {
      permissions: v.array({ of: (p) => (PERMISSIONS.includes(p) ? [p] : [undefined, `Unknown permission ${p}`]) }),
    });
    await db().transaction(async (tx) => {
      await tx.run('DELETE FROM role_permissions WHERE role_id = ?', [role.id]);
      for (const p of permissions || []) await tx.run('INSERT INTO role_permissions (role_id, permission) VALUES (?, ?)', [role.id, p]);
    });
    clearPermissionCache();
    await audit(req, 'admin.role_updated', { targetType: 'role', targetId: role.id, details: { permissions } });
    res.json({ ok: true });
  }));

  // ---- Application settings ----
  r.get('/settings', requirePermission('admin.settings'), ah(async (req, res) => res.json(await getAppSettings())));

  r.patch('/settings', requirePermission('admin.settings'), ah(async (req, res) => {
    const input = validate(req.body, {
      app_name: v.string({ max: 60 }), app_url: v.url(), default_language: v.string({ max: 10 }),
      default_theme: v.oneOf(['system', 'light', 'dark']), timezone: v.string({ max: 64 }),
      registration_enabled: v.bool(), default_role: v.string({ max: 64 }),
      session_ttl_hours: v.int({ min: 1, max: 720 }), remember_days: v.int({ min: 1, max: 365 }),
      password_min_length: v.int({ min: 8, max: 128 }), max_upload_mb: v.int({ min: 1, max: 1024 }),
      store_ip_addresses: v.bool(), activity_logging: v.bool(), global_system_prompt: v.text({ max: 50_000 }),
      max_context_messages: v.int({ min: 2, max: 500 }), auto_title_chats: v.bool(),
      agent_max_steps: v.int({ min: 1, max: 50 }), agent_timeout_sec: v.int({ min: 10, max: 3600 }),
      terminal_enabled: v.bool(), terminal_timeout_sec: v.int({ min: 5, max: 600 }), web_fetch_enabled: v.bool(),
      terminal_allowlist: v.array({ of: (x) => (typeof x === 'string' && x.trim() && x.length <= 200 ? [x.trim()] : [undefined, tr('Invalid allowlist entry.')]), max: 100 }),
    });
    if (input.timezone) {
      try {
        new Intl.DateTimeFormat('en', { timeZone: input.timezone });
      } catch {
        throw badRequest(tr('Unknown timezone.'));
      }
    }
    if (input.default_role && !(await db().get('SELECT id FROM roles WHERE id = ?', [input.default_role]))) throw badRequest(tr('Unknown role.'));
    const patch = Object.fromEntries(Object.entries(input).filter(([k]) => k in APP_SETTING_DEFAULTS));
    const next = await updateAppSettings(patch);
    await audit(req, 'admin.settings_updated', { details: Object.keys(patch) });
    if ('terminal_enabled' in patch) await audit(req, `admin.terminal_${patch.terminal_enabled ? 'enabled' : 'disabled'}`, { level: 'warn' });
    res.json(next);
  }));

  // ---- Logs ----
  r.get('/logs', requirePermission('admin.logs'), ah(async (req, res) => {
    const limit = Math.min(Number(req.query.limit) || 200, 1000);
    const params = [];
    let where = '1 = 1';
    if (req.query.level) {
      where += ' AND l.level = ?';
      params.push(req.query.level);
    }
    if (req.query.q) {
      where += ' AND LOWER(l.action) LIKE ?';
      params.push(`%${String(req.query.q).toLowerCase()}%`);
    }
    const audits = await db().all(
      `SELECT l.*, u.email AS user_email FROM audit_logs l LEFT JOIN users u ON u.id = l.user_id WHERE ${where} ORDER BY l.created_at DESC LIMIT ${limit}`, params,
    );
    res.json({ audit: audits, system: readSystemLog(200) });
  }));

  r.delete('/logs', requirePermission('admin.logs'), ah(async (req, res) => {
    const days = Number(req.query.older_than_days) || 90;
    const result = await db().run('DELETE FROM audit_logs WHERE created_at < ?', [Date.now() - days * 864e5]);
    await audit(req, 'admin.logs_pruned', { details: { days, removed: result.changes } });
    res.json({ ok: true, removed: result.changes });
  }));

  // ---- Sessions maintenance ----
  r.post('/sessions/prune', requirePermission('admin.settings'), ah(async (req, res) => {
    const result = await db().run('DELETE FROM sessions WHERE expires_at < ?', [Date.now()]);
    res.json({ ok: true, removed: result.changes });
  }));

  return r;
}
