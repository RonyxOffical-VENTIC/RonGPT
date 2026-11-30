// Installer API. Only reachable while RonGPT is not installed, and only for
// callers that present the one-time setup key printed in the server console.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Router } from 'express';
import {
  DATA_DIR, LOG_DIR, ROOT_DIR, LOCK_FILE, PRODUCT, isInstalled, readSetupToken, saveConfig,
  getMasterKey, SETUP_TOKEN_FILE, resetConfigCache,
} from '../config.js';
import { ah, badRequest, HttpError } from '../lib/http.js';
import { validate, v, passwordIssues } from '../lib/validate.js';
import { createDatabase, resolveSqlitePath } from '../db/index.js';
import { runMigrations } from '../db/migrate.js';
import { hashPassword, encryptSecret, uuid } from '../lib/crypto.js';
import { runRequirementChecks } from './checks.js';
import { rateLimit } from '../middleware/auth.js';
import { systemLog } from '../lib/log.js';
import { tr } from '../lib/i18n.js';

const LANGUAGES = ['en', 'de', 'fr', 'es', 'it', 'nl', 'pt', 'pl', 'tr', 'ja', 'zh'];

function keyMatches(given) {
  const expected = readSetupToken();
  if (!expected || !given) return false;
  const a = Buffer.from(String(given).trim().toUpperCase());
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function guard(req, res, next) {
  if (isInstalled()) return next(new HttpError(403, tr('RonGPT is already installed. The installer is locked.')));
  if (!keyMatches(req.headers['x-setup-key'])) return next(new HttpError(401, tr('A valid setup key is required.')));
  next();
}

const envSchema = {
  app_name: v.string({ required: true, max: 60, label: 'Application name' }),
  app_url: v.url({ required: true, label: 'Application URL' }),
  app_env: v.oneOf(['production', 'development'], { required: true, label: 'Environment' }),
  port: v.int({ required: true, min: 1, max: 65535, label: 'Port' }),
  storage_path: v.string({ required: true, max: 500, label: 'Storage location' }),
};

const dbSchema = {
  type: v.oneOf(['sqlite', 'postgres', 'mysql'], { required: true, label: 'Database type' }),
  file: v.string({ max: 500, label: 'Database file' }),
  host: v.string({ max: 255, label: 'Host' }),
  port: v.int({ min: 1, max: 65535, label: 'Port' }),
  name: v.string({ max: 64, pattern: /^[A-Za-z0-9_\-]+$/, label: 'Database name' }),
  user: v.string({ max: 128, label: 'Username' }),
  password: v.string({ max: 512, trim: false, label: 'Password' }),
  ssl: v.bool(),
};

const configSchema = {
  default_language: v.oneOf(LANGUAGES, { required: true, label: 'Default language' }),
  default_theme: v.oneOf(['system', 'light', 'dark'], { required: true, label: 'Default theme' }),
  timezone: v.string({ required: true, max: 64, label: 'Timezone' }),
  registration_enabled: v.bool(),
  store_ip_addresses: v.bool(),
  activity_logging: v.bool(),
  max_upload_mb: v.int({ min: 1, max: 1024, label: 'Maximum upload size' }),
  auto_title_chats: v.bool(),
};

function validateDb(input) {
  const cfg = validate(input, dbSchema);
  if (cfg.type === 'sqlite') {
    cfg.file = cfg.file || 'data/rongpt.sqlite';
    if (!/\.(sqlite|sqlite3|db)$/i.test(cfg.file)) throw badRequest(tr('SQLite file must end with .sqlite, .sqlite3 or .db'));
  } else {
    if (!cfg.host) throw badRequest(tr('Host is required.'));
    if (!cfg.name) throw badRequest(tr('Database name is required.'));
    if (!cfg.user) throw badRequest(tr('Username is required.'));
    cfg.port = cfg.port || (cfg.type === 'postgres' ? 5432 : 3306);
  }
  return cfg;
}

function validateTimezone(tz) {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function validateEnvironment(input) {
  const env = validate(input, envSchema);
  if (env.storage_path.includes('\0')) throw badRequest(tr('Storage location is invalid.'));
  return env;
}

// Shows paths inside the installation directory as relative paths.
function displayPath(p) {
  const rel = path.relative(ROOT_DIR, p);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.split(path.sep).join('/') : p;
}

function resolveStorage(p) {
  return path.isAbsolute(p) ? p : path.resolve(ROOT_DIR, p);
}

async function testConnection(cfg) {
  const started = Date.now();
  let database;
  try {
    database = await createDatabase(cfg);
    await database.get('SELECT 1 AS ok');
    const version = await database.version();
    // Verify we can create objects, which migrations require.
    const probe = `rongpt_probe_${crypto.randomBytes(3).toString('hex')}`;
    await database.exec(`CREATE TABLE ${probe} (id INTEGER)`);
    await database.exec(`DROP TABLE ${probe}`);
    let existing = false;
    try {
      const row = await database.get('SELECT COUNT(*) AS n FROM users');
      existing = Number(row?.n) > 0;
    } catch {
      existing = false;
    }
    return { ok: true, version, latencyMs: Date.now() - started, existingData: existing };
  } catch (err) {
    const missingDb = err.code === '3D000' || err.errno === 1049;
    return { ok: false, error: err.message, code: err.code || null, missingDatabase: missingDb };
  } finally {
    if (database) await database.close().catch(() => {});
  }
}

export function installerRouter({ onInstalled }) {
  const r = Router();

  r.get('/status', (req, res) => {
    res.json({ installed: isInstalled(), product: PRODUCT, setupKeyRequired: !isInstalled() });
  });

  r.post('/verify-key', rateLimit({ windowMs: 10 * 60_000, max: 10 }), (req, res, next) => {
    if (isInstalled()) return next(new HttpError(403, tr('RonGPT is already installed. The installer is locked.')));
    if (!keyMatches(req.body?.key)) return next(badRequest(tr('The setup key is not correct. Check the server console or data/setup-token.txt.')));
    res.json({ ok: true });
  });

  r.get('/requirements', guard, ah(async (req, res) => {
    res.json(await runRequirementChecks(req, { storagePath: req.query.storage }));
  }));

  r.get('/defaults', guard, (req, res) => {
    const proto = req.secure || req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http';
    res.json({
      environment: {
        app_name: 'RonGPT',
        app_url: `${proto}://${req.headers.host}`,
        app_env: process.env.NODE_ENV === 'production' ? 'production' : 'development',
        port: Number(process.env.PORT || req.socket.localPort || 3000),
        storage_path: displayPath(path.join(DATA_DIR, 'storage')),
        database_file: displayPath(path.join(DATA_DIR, 'rongpt.sqlite')),
        install_dir: ROOT_DIR,
        data_dir: DATA_DIR,
        detected_env: Object.keys(process.env).filter((k) => k.startsWith('RONGPT_') || ['PORT', 'NODE_ENV'].includes(k))
          .map((k) => ({ key: k, set: true })),
      },
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
      timezones: typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : ['UTC'],
      languages: LANGUAGES,
    });
  });

  r.post('/validate-environment', guard, ah(async (req, res) => {
    const env = validateEnvironment(req.body);
    const storage = resolveStorage(env.storage_path);
    try {
      fs.mkdirSync(storage, { recursive: true });
      fs.accessSync(storage, fs.constants.W_OK);
    } catch (err) {
      throw badRequest(tr('Storage location is not writable: {v0}', { v0: err.message }));
    }
    res.json({ ok: true, resolved: { storage } });
  }));

  r.post('/test-database', guard, rateLimit({ windowMs: 60_000, max: 20 }), ah(async (req, res) => {
    const cfg = validateDb(req.body);
    if (cfg.type === 'sqlite') cfg.file = resolveSqlitePath(cfg.file);
    res.json(await testConnection(cfg));
  }));

  r.post('/create-database', guard, ah(async (req, res) => {
    const cfg = validateDb(req.body);
    if (cfg.type === 'sqlite') return res.json({ ok: true, message: tr('SQLite databases are created automatically.') });
    const admin = await createDatabase({ ...cfg, name: cfg.type === 'postgres' ? 'postgres' : undefined });
    try {
      const q = cfg.type === 'postgres' ? `CREATE DATABASE "${cfg.name}"` : `CREATE DATABASE \`${cfg.name}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`;
      await admin.exec(q);
      res.json({ ok: true, message: tr('Database "{name}" was created.', { name: cfg.name }) });
    } catch (err) {
      res.json({ ok: false, error: err.message });
    } finally {
      await admin.close().catch(() => {});
    }
  }));

  r.post('/run', guard, ah(async (req, res) => {
    // Validate everything up front, before writing anything.
    const env = validateEnvironment(req.body?.environment);
    const dbCfg = validateDb(req.body?.database);
    const config = validate(req.body?.configuration, configSchema);
    if (!validateTimezone(config.timezone)) throw badRequest(tr('Unknown timezone.'));
    const admin = validate(req.body?.admin, {
      name: v.string({ required: true, max: 100, label: 'Display name' }),
      email: v.email(),
      password: v.string({ required: true, max: 256, trim: false, label: 'Password' }),
    });
    const issues = passwordIssues(admin.password, 10);
    if (issues.length) throw badRequest(tr('Password must contain {issues}.', { issues: issues.join(', ') }));

    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.flushHeaders?.();
    const send = (obj) => res.write(JSON.stringify(obj) + '\n');
    const step = async (id, label, fn) => {
      send({ type: 'step', id, label, status: 'running' });
      try {
        const detail = await fn();
        send({ type: 'step', id, label, status: 'done', detail: detail || null });
      } catch (err) {
        send({ type: 'step', id, label, status: 'error', detail: err.message });
        throw err;
      }
    };

    let database;
    try {
      const storage = resolveStorage(env.storage_path);
      await step('dirs', tr('Initializing directories'), async () => {
        for (const d of [DATA_DIR, LOG_DIR, storage, path.join(storage, 'uploads')]) {
          fs.mkdirSync(d, { recursive: true });
          fs.accessSync(d, fs.constants.W_OK);
        }
        return tr('Data: {data} · Storage: {storage}', { data: DATA_DIR, storage });
      });

      await step('env', tr('Preparing environment and secrets'), async () => {
        getMasterKey({ create: true });
        return process.env.RONGPT_SECRET ? tr('Using RONGPT_SECRET.') : tr('Generated encryption key (data/secret.key).');
      });

      await step('db', tr('Connecting to database'), async () => {
        const conn = { ...dbCfg, file: dbCfg.type === 'sqlite' ? resolveSqlitePath(dbCfg.file) : undefined };
        database = await createDatabase(conn);
        await database.get('SELECT 1 AS ok');
        return await database.version();
      });

      await step('migrate', tr('Running database migrations'), async () => {
        const applied = await runMigrations(database, (msg) => send({ type: 'log', message: msg }));
        return applied.length ? tr('Applied {count} migration(s).', { count: applied.length }) : tr('Schema already up to date.');
      });

      await step('admin', tr('Creating administrator account'), async () => {
        const count = await database.get('SELECT COUNT(*) AS n FROM users');
        const existing = await database.get('SELECT id FROM users WHERE email = ?', [admin.email]);
        if (existing) throw new Error(tr('A user with this email already exists in the selected database.'));
        const ts = Date.now();
        const id = uuid();
        await database.run(
          'INSERT INTO users (id, email, name, password_hash, role_id, status, created_at, updated_at, password_changed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [id, admin.email, admin.name, await hashPassword(admin.password), 'admin', 'active', ts, ts, ts],
        );
        return Number(count?.n) > 0 ? tr('Added {email} to existing user base.', { email: admin.email }) : tr('Created {email}.', { email: admin.email });
      });

      await step('settings', tr('Saving application configuration'), async () => {
        const ts = Date.now();
        const values = {
          app_name: env.app_name, app_url: env.app_url, default_language: config.default_language,
          default_theme: config.default_theme, timezone: config.timezone,
          registration_enabled: Boolean(config.registration_enabled),
          store_ip_addresses: config.store_ip_addresses !== false,
          activity_logging: config.activity_logging !== false,
          max_upload_mb: config.max_upload_mb || 25,
          auto_title_chats: config.auto_title_chats !== false,
        };
        for (const [k, val] of Object.entries(values)) {
          await database.run('DELETE FROM app_settings WHERE setting_key = ?', [k]);
          await database.run('INSERT INTO app_settings (setting_key, setting_value, updated_at) VALUES (?, ?, ?)', [k, JSON.stringify(val), ts]);
        }
        const fileCfg = {
          version: PRODUCT.version,
          app: { name: env.app_name, url: env.app_url, env: env.app_env, port: env.port },
          storage: { path: env.storage_path },
          database: {
            type: dbCfg.type,
            ...(dbCfg.type === 'sqlite'
              ? { file: dbCfg.file }
              : { host: dbCfg.host, port: dbCfg.port, name: dbCfg.name, user: dbCfg.user, ssl: Boolean(dbCfg.ssl), password_enc: encryptSecret(dbCfg.password || '') }),
          },
          installedAt: new Date().toISOString(),
        };
        saveConfig(fileCfg);
        return tr('Configuration written to data/config.json.');
      });

      await step('lock', tr('Locking installer'), async () => {
        fs.writeFileSync(LOCK_FILE, JSON.stringify({
          installedAt: new Date().toISOString(), version: PRODUCT.version, by: admin.email, database: dbCfg.type,
        }, null, 2));
        fs.rmSync(SETUP_TOKEN_FILE, { force: true });
        return tr('Installer locked. A reset requires server access (npm run installer:reset).');
      });

      await step('init', tr('Starting application'), async () => {
        resetConfigCache();
        await onInstalled(database);
        database = null; // now owned by the application
        return tr('RonGPT is running.');
      });

      systemLog('info', 'Installation completed', { admin: admin.email, database: dbCfg.type });
      send({ type: 'complete', appUrl: env.app_url, summary: {
        appName: env.app_name, appUrl: env.app_url, environment: env.app_env, database: dbCfg.type,
        admin: admin.email, storage: env.storage_path, language: config.default_language, theme: config.default_theme,
        timezone: config.timezone, version: PRODUCT.version,
      } });
    } catch (err) {
      systemLog('error', 'Installation failed', { error: err.message });
      send({ type: 'failed', error: err.message });
      if (database) await database.close().catch(() => {});
    }
    res.end();
  }));

  return r;
}
