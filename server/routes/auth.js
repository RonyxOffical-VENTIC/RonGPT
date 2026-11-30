import { Router } from 'express';
import { db } from '../db/index.js';
import { ah, badRequest, unauthorized, forbidden, notFound } from '../lib/http.js';
import { validate, v, assertPassword } from '../lib/validate.js';
import { hashPassword, verifyPassword, randomToken, sha256, uuid } from '../lib/crypto.js';
import { createSession, destroySession, rateLimit, requireAuth } from '../middleware/auth.js';
import { getAppSettings, getUserSettings, updateUserSettings } from '../lib/settings.js';
import { audit } from '../lib/log.js';
import { PRODUCT } from '../config.js';
import { tr } from '../lib/i18n.js';

// A constant hash used to keep login timing similar for unknown emails.
let dummyHash = null;

export function authRouter() {
  const r = Router();
  const limiter = rateLimit({ windowMs: 15 * 60_000, max: 20 });

  r.post('/login', limiter, ah(async (req, res) => {
    const input = validate(req.body, {
      email: v.email(),
      password: v.string({ required: true, max: 256, trim: false, label: 'Password' }),
      remember: v.bool(),
    });
    const user = await db().get('SELECT * FROM users WHERE email = ?', [input.email]);
    if (!dummyHash) dummyHash = await hashPassword('timing-equalizer');
    const ok = await verifyPassword(input.password, user?.password_hash || dummyHash);
    if (!user || !ok) {
      await audit(req, 'auth.login_failed', { level: 'warn', details: { email: input.email }, userId: user?.id });
      throw unauthorized(tr('The email or password is incorrect.'));
    }
    if (user.status !== 'active') throw forbidden(tr('This account has been disabled. Contact your administrator.'));
    await createSession(req, res, user, Boolean(input.remember));
    await db().run('UPDATE users SET last_login_at = ? WHERE id = ?', [Date.now(), user.id]);
    await audit(req, 'auth.login', { userId: user.id });
    res.json({ ok: true });
  }));

  r.post('/logout', ah(async (req, res) => {
    if (req.user) await audit(req, 'auth.logout');
    await destroySession(req, res);
    res.json({ ok: true });
  }));

  r.post('/register', limiter, ah(async (req, res) => {
    const settings = await getAppSettings();
    if (!settings.registration_enabled) throw forbidden(tr('Registration is disabled. Ask an administrator for an account.'));
    const input = validate(req.body, {
      name: v.string({ required: true, max: 100, label: 'Name' }),
      email: v.email(),
      password: v.string({ required: true, max: 256, trim: false, label: 'Password' }),
    });
    assertPassword(input.password, settings.password_min_length);
    const exists = await db().get('SELECT id FROM users WHERE email = ?', [input.email]);
    if (exists) throw badRequest(tr('An account with this email already exists.'));
    const ts = Date.now();
    const user = {
      id: uuid(), email: input.email, name: input.name, role_id: settings.default_role || 'member',
    };
    await db().run(
      'INSERT INTO users (id, email, name, password_hash, role_id, status, created_at, updated_at, password_changed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [user.id, user.email, user.name, await hashPassword(input.password), user.role_id, 'active', ts, ts, ts],
    );
    await createSession(req, res, user, false);
    await audit(req, 'auth.register', { userId: user.id });
    res.status(201).json({ ok: true });
  }));

  // Password reset. Email delivery is not part of this installation, so a
  // reset request is recorded for administrators, who can issue reset links.
  r.post('/password/forgot', limiter, ah(async (req, res) => {
    const { email } = validate(req.body, { email: v.email() });
    const user = await db().get('SELECT id FROM users WHERE email = ?', [email]);
    if (user) await audit(req, 'auth.password_reset_requested', { userId: user.id, details: { email } });
    res.json({
      ok: true,
      delivery: 'none',
      message: tr('Email delivery is not configured on this installation. Your administrator has been notified in the audit log and can issue a reset link.'),
    });
  }));

  r.get('/password/reset/:token', ah(async (req, res) => {
    const row = await db().get('SELECT * FROM password_resets WHERE id = ?', [sha256(req.params.token)]);
    if (!row || row.used_at || row.expires_at < Date.now()) throw notFound(tr('This reset link is invalid or has expired.'));
    const user = await db().get('SELECT email FROM users WHERE id = ?', [row.user_id]);
    const settings = await getAppSettings();
    res.json({ ok: true, email: user?.email, minLength: settings.password_min_length });
  }));

  r.post('/password/reset', limiter, ah(async (req, res) => {
    const input = validate(req.body, {
      token: v.string({ required: true, max: 200 }),
      password: v.string({ required: true, max: 256, trim: false, label: 'Password' }),
    });
    const settings = await getAppSettings();
    assertPassword(input.password, settings.password_min_length);
    const row = await db().get('SELECT * FROM password_resets WHERE id = ?', [sha256(input.token)]);
    if (!row || row.used_at || row.expires_at < Date.now()) throw badRequest(tr('This reset link is invalid or has expired.'));
    const ts = Date.now();
    await db().transaction(async (tx) => {
      await tx.run('UPDATE users SET password_hash = ?, password_changed_at = ?, updated_at = ? WHERE id = ?',
        [await hashPassword(input.password), ts, ts, row.user_id]);
      await tx.run('UPDATE password_resets SET used_at = ? WHERE id = ?', [ts, row.id]);
      await tx.run('DELETE FROM sessions WHERE user_id = ?', [row.user_id]);
    });
    await audit(req, 'auth.password_reset', { userId: row.user_id });
    res.json({ ok: true });
  }));

  return r;
}

export function bootstrapHandler() {
  return ah(async (req, res) => {
    const settings = await getAppSettings();
    const base = {
      installed: true,
      product: PRODUCT,
      app: {
        name: settings.app_name, url: settings.app_url, defaultTheme: settings.default_theme,
        defaultLanguage: settings.default_language, timezone: settings.timezone,
        registrationEnabled: settings.registration_enabled, passwordMinLength: settings.password_min_length,
        maxUploadMb: settings.max_upload_mb,
      },
      user: null,
    };
    if (req.user) {
      base.user = req.user;
      base.settings = await getUserSettings(req.user.id);
      const ai = await db().get(
        `SELECT COUNT(*) AS n FROM ai_models m JOIN ai_providers p ON p.id = m.provider_id
         WHERE m.available = 1 AND p.enabled = 1`,
      );
      base.ai = { configured: Number(ai?.n) > 0 };
      base.agent = { terminalEnabled: Boolean(settings.terminal_enabled), webFetchEnabled: Boolean(settings.web_fetch_enabled), maxSteps: settings.agent_max_steps };
    }
    res.json(base);
  });
}

export function accountRouter() {
  const r = Router();
  r.use(requireAuth);

  r.patch('/profile', ah(async (req, res) => {
    const input = validate(req.body, {
      name: v.string({ required: true, max: 100, label: 'Name' }),
      email: v.email(),
    });
    const clash = await db().get('SELECT id FROM users WHERE email = ? AND id <> ?', [input.email, req.user.id]);
    if (clash) throw badRequest(tr('This email is already used by another account.'));
    await db().run('UPDATE users SET name = ?, email = ?, updated_at = ? WHERE id = ?', [input.name, input.email, Date.now(), req.user.id]);
    await audit(req, 'account.profile_updated');
    res.json({ ok: true });
  }));

  r.post('/password', rateLimit({ windowMs: 15 * 60_000, max: 10 }), ah(async (req, res) => {
    const input = validate(req.body, {
      current: v.string({ required: true, max: 256, trim: false, label: 'Current password' }),
      password: v.string({ required: true, max: 256, trim: false, label: 'New password' }),
      signOutOthers: v.bool(),
    });
    const settings = await getAppSettings();
    const user = await db().get('SELECT password_hash FROM users WHERE id = ?', [req.user.id]);
    if (!(await verifyPassword(input.current, user.password_hash))) throw badRequest(tr('Current password is incorrect.'));
    assertPassword(input.password, settings.password_min_length);
    const ts = Date.now();
    await db().run('UPDATE users SET password_hash = ?, password_changed_at = ?, updated_at = ? WHERE id = ?',
      [await hashPassword(input.password), ts, ts, req.user.id]);
    if (input.signOutOthers) await db().run('DELETE FROM sessions WHERE user_id = ? AND id <> ?', [req.user.id, req.sessionId]);
    await audit(req, 'account.password_changed');
    res.json({ ok: true });
  }));

  r.get('/sessions', ah(async (req, res) => {
    const rows = await db().all(
      'SELECT id, created_at, last_seen_at, expires_at, remember, ip, user_agent FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY last_seen_at DESC',
      [req.user.id, Date.now()],
    );
    res.json(rows.map((s) => ({ ...s, id: s.id.slice(0, 16), current: s.id === req.sessionId })));
  }));

  r.delete('/sessions/:id', ah(async (req, res) => {
    const rows = await db().all('SELECT id FROM sessions WHERE user_id = ?', [req.user.id]);
    const target = rows.find((s) => s.id.startsWith(req.params.id) && req.params.id.length >= 16);
    if (!target) throw notFound(tr('Session not found.'));
    await db().run('DELETE FROM sessions WHERE id = ?', [target.id]);
    res.json({ ok: true });
  }));

  r.post('/sessions/revoke-others', ah(async (req, res) => {
    const r2 = await db().run('DELETE FROM sessions WHERE user_id = ? AND id <> ?', [req.user.id, req.sessionId]);
    await audit(req, 'account.sessions_revoked');
    res.json({ ok: true, revoked: r2.changes });
  }));

  r.get('/settings', ah(async (req, res) => res.json(await getUserSettings(req.user.id))));
  r.patch('/settings', ah(async (req, res) => res.json(await updateUserSettings(req.user.id, req.body))));

  // ---- Privacy: data export and deletion ----
  r.get('/export', ah(async (req, res) => {
    const { exportUserData } = await import('../lib/userdata.js');
    const data = await exportUserData(req.user);
    await audit(req, 'account.data_exported');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="rongpt-export-${new Date().toISOString().slice(0, 10)}.json"`);
    res.send(JSON.stringify(data, null, 2));
  }));

  r.post('/data/clear', ah(async (req, res) => {
    const { scope } = validate(req.body, {
      scope: v.oneOf(['chats', 'documents', 'tables', 'artifacts', 'files', 'projects', 'everything'], { required: true }),
    });
    const uid = req.user.id;
    const { deleteUserFiles, deleteUserData } = await import('../lib/userdata.js');
    if (scope === 'everything') await deleteUserData(uid, { keepAccount: true });
    else if (scope === 'files') await deleteUserFiles(uid);
    else {
      const table = { chats: 'conversations', documents: 'documents', tables: 'data_tables', artifacts: 'artifacts', projects: 'projects' }[scope];
      if (scope === 'projects') {
        for (const t of ['conversations', 'documents', 'data_tables', 'artifacts', 'files']) {
          await db().run(`UPDATE ${t} SET project_id = NULL WHERE user_id = ?`, [uid]);
        }
      }
      await db().run(`DELETE FROM ${table} WHERE user_id = ?`, [uid]);
    }
    await audit(req, 'account.data_cleared', { details: { scope } });
    res.json({ ok: true });
  }));

  r.delete('/', ah(async (req, res) => {
    const { password } = validate(req.body, { password: v.string({ required: true, trim: false, label: 'Password' }) });
    const user = await db().get('SELECT password_hash, role_id FROM users WHERE id = ?', [req.user.id]);
    if (!(await verifyPassword(password, user.password_hash))) throw badRequest(tr('Password is incorrect.'));
    if (user.role_id === 'admin') {
      const admins = await db().get("SELECT COUNT(*) AS n FROM users WHERE role_id = 'admin' AND status = 'active'");
      if (Number(admins.n) <= 1) throw badRequest(tr('You are the only administrator. Assign another administrator first.'));
    }
    await audit(req, 'account.deleted', { details: { email: req.user.email } });
    const { deleteUserData } = await import('../lib/userdata.js');
    await deleteUserData(req.user.id);
    await db().run('DELETE FROM users WHERE id = ?', [req.user.id]);
    await destroySession(req, res);
    res.json({ ok: true });
  }));

  return r;
}

export async function createResetLink(userId, createdBy) {
  const token = randomToken(32);
  const ts = Date.now();
  await db().run('INSERT INTO password_resets (id, user_id, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?)',
    [sha256(token), userId, createdBy, ts, ts + 24 * 36e5]);
  return token;
}
