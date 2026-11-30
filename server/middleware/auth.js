// Cookie sessions, CSRF protection, authentication and permission checks.
import crypto from 'node:crypto';
import { db, hasDb } from '../db/index.js';
import { randomToken, sha256 } from '../lib/crypto.js';
import { unauthorized, forbidden, HttpError } from '../lib/http.js';
import { getAppSettings } from '../lib/settings.js';
import { tr } from '../lib/i18n.js';

export const SESSION_COOKIE = 'rongpt_session';
export const CSRF_COOKIE = 'rongpt_csrf';

export function parseCookies(req) {
  const header = req.headers.cookie;
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const k = part.slice(0, idx).trim();
    try {
      out[k] = decodeURIComponent(part.slice(idx + 1).trim());
    } catch {
      out[k] = part.slice(idx + 1).trim();
    }
  }
  return out;
}

function isSecure(req) {
  return req.secure || req.headers['x-forwarded-proto'] === 'https';
}

export function setCookie(req, res, name, value, { maxAge, httpOnly = true } = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'SameSite=Lax'];
  if (httpOnly) parts.push('HttpOnly');
  if (isSecure(req)) parts.push('Secure');
  if (maxAge != null) parts.push(`Max-Age=${Math.floor(maxAge / 1000)}`);
  const existing = res.getHeader('Set-Cookie');
  const list = existing ? (Array.isArray(existing) ? existing : [existing]) : [];
  res.setHeader('Set-Cookie', [...list, parts.join('; ')]);
}

export function clearCookie(req, res, name) {
  setCookie(req, res, name, '', { maxAge: 0 });
}

// Double-submit CSRF: a readable cookie must be echoed in the X-CSRF-Token header
// for every state-changing request. Cross-site pages cannot read the cookie.
export function csrf(req, res, next) {
  req.cookies = parseCookies(req);
  let token = req.cookies[CSRF_COOKIE];
  if (!token) {
    token = randomToken(24);
    setCookie(req, res, CSRF_COOKIE, token, { httpOnly: false, maxAge: 365 * 864e5 });
    req.cookies[CSRF_COOKIE] = token;
  }
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const header = req.headers['x-csrf-token'];
  const a = Buffer.from(String(header || ''));
  const b = Buffer.from(String(req.cookies[CSRF_COOKIE] || ''));
  if (!header || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return next(new HttpError(403, tr('Security token missing or invalid. Reload the page and try again.')));
  }
  next();
}

const permissionCache = new Map();
export async function permissionsForRole(roleId) {
  if (permissionCache.has(roleId)) return permissionCache.get(roleId);
  const rows = await db().all('SELECT permission FROM role_permissions WHERE role_id = ?', [roleId]);
  const set = new Set(rows.map((r) => r.permission));
  permissionCache.set(roleId, set);
  return set;
}
export function clearPermissionCache() {
  permissionCache.clear();
}

export async function createSession(req, res, user, remember) {
  const settings = await getAppSettings();
  const token = randomToken(32);
  const ts = Date.now();
  const ttl = remember ? settings.remember_days * 864e5 : settings.session_ttl_hours * 36e5;
  await db().run(
    'INSERT INTO sessions (id, user_id, created_at, expires_at, last_seen_at, remember, ip, user_agent) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [sha256(token), user.id, ts, ts + ttl, ts, remember ? 1 : 0,
      settings.store_ip_addresses ? req.ip : null, String(req.headers['user-agent'] || '').slice(0, 250)],
  );
  // Without "remember me" the cookie is a browser-session cookie.
  setCookie(req, res, SESSION_COOKIE, token, { maxAge: remember ? ttl : undefined });
  return token;
}

export async function destroySession(req, res) {
  const token = req.cookies?.[SESSION_COOKIE];
  if (token && hasDb()) await db().run('DELETE FROM sessions WHERE id = ?', [sha256(token)]);
  clearCookie(req, res, SESSION_COOKIE);
}

// Loads req.user when a valid session cookie is present.
export async function loadUser(req, res, next) {
  try {
    req.user = null;
    const token = req.cookies?.[SESSION_COOKIE];
    if (!token || !hasDb()) return next();
    const sid = sha256(token);
    const row = await db().get(
      `SELECT s.id AS sid, s.expires_at, s.last_seen_at, s.remember, u.id, u.email, u.name, u.role_id, u.status, u.created_at, u.last_login_at
       FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?`, [sid],
    );
    const ts = Date.now();
    if (!row || row.expires_at < ts || row.status !== 'active') {
      if (row) await db().run('DELETE FROM sessions WHERE id = ?', [sid]);
      clearCookie(req, res, SESSION_COOKIE);
      return next();
    }
    // Sliding expiry for non-remembered sessions; touch at most once a minute.
    if (ts - row.last_seen_at > 60_000) {
      const settings = await getAppSettings();
      const expires = row.remember ? row.expires_at : ts + settings.session_ttl_hours * 36e5;
      await db().run('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?', [ts, expires, sid]);
    }
    const perms = await permissionsForRole(row.role_id);
    req.sessionId = sid;
    req.user = {
      id: row.id, email: row.email, name: row.name, role: row.role_id, status: row.status,
      created_at: row.created_at, last_login_at: row.last_login_at, permissions: [...perms],
    };
    next();
  } catch (err) {
    next(err);
  }
}

export function requireAuth(req, res, next) {
  if (!req.user) return next(unauthorized());
  next();
}

export function requirePermission(...perms) {
  return (req, res, next) => {
    if (!req.user) return next(unauthorized());
    const missing = perms.filter((p) => !req.user.permissions.includes(p));
    if (missing.length) return next(forbidden());
    next();
  };
}

// Basic in-memory rate limiter for sensitive endpoints.
const buckets = new Map();
export function rateLimit({ windowMs, max, key = (req) => req.ip }) {
  return (req, res, next) => {
    const k = `${req.path}:${key(req)}`;
    const ts = Date.now();
    const b = buckets.get(k) || { count: 0, reset: ts + windowMs };
    if (ts > b.reset) {
      b.count = 0;
      b.reset = ts + windowMs;
    }
    b.count += 1;
    buckets.set(k, b);
    if (b.count > max) {
      res.setHeader('Retry-After', Math.ceil((b.reset - ts) / 1000));
      return next(new HttpError(429, tr('Too many attempts. Please wait a moment and try again.')));
    }
    next();
  };
}
setInterval(() => {
  const ts = Date.now();
  for (const [k, b] of buckets) if (ts > b.reset) buckets.delete(k);
}, 60_000).unref();
