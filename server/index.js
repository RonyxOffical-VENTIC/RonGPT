// RonGPT server entry point.
// Runs in installer mode until installation completes, then serves the app.
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import {
  CLIENT_DIST, PRODUCT, isInstalled, loadConfig, ensureSetupToken, serverPort, getMasterKey, SETUP_TOKEN_FILE,
} from './config.js';
import { createDatabase, setDb, hasDb, db } from './db/index.js';
import { runMigrations } from './db/migrate.js';
import { ensureMagicServiceFromEnv } from './ai/magic.js';
import { decryptSecret } from './lib/crypto.js';
import { HttpError } from './lib/http.js';
import { systemLog } from './lib/log.js';
import { csrf, loadUser, requireAuth } from './middleware/auth.js';
import { installerRouter } from './installer/routes.js';
import { authRouter, accountRouter, bootstrapHandler } from './routes/auth.js';
import { conversationsRouter } from './routes/conversations.js';
import { providersAdminRouter, modelsRouter } from './routes/providers.js';
import { projectsRouter, documentsRouter, tablesRouter, artifactsRouter } from './routes/workspace.js';
import { filesRouter } from './routes/files.js';
import { searchRouter } from './routes/search.js';
import { adminRouter } from './routes/admin.js';
import { aiRouter } from './routes/ai.js';
import { workspacesRouter } from './routes/workspaces.js';
import { agentRouter, notificationsRouter, memoriesRouter } from './routes/agent.js';
import { aiDevRouter } from './routes/aidev.js';
import { sandboxRouter } from './sandbox.js';
import { desktopRouter } from './desktop.js';

import { tr, languageMiddleware } from './lib/i18n.js';

const app = express();
app.disable('x-powered-by');
if (process.env.RONGPT_TRUST_PROXY) app.set('trust proxy', process.env.RONGPT_TRUST_PROXY === 'true' ? true : process.env.RONGPT_TRUST_PROXY);

let installed = false;

async function activate(database) {
  setDb(database);
  await runMigrations(database, (m) => systemLog('info', m));
  installed = true;
}

async function startInstalled() {
  const cfg = loadConfig();
  getMasterKey();
  const dbCfg = { ...cfg.database };
  if (dbCfg.password_enc) dbCfg.password = decryptSecret(dbCfg.password_enc);
  const database = await createDatabase(dbCfg);
  await activate(database);
  await ensureMagicServiceFromEnv().catch((e) => systemLog('warn', 'Magic Service auto-connect failed', { error: e.message }));
  // Replies that were mid-stream when the server stopped can never complete.
  await database.run(
    "UPDATE messages SET status = 'error', error = ? WHERE status = 'streaming'",
    ['The server restarted before this reply finished.'],
  );
  await database.run("UPDATE agent_runs SET status = 'failed', error = ?, finished_at = ? WHERE status = 'running'",
    ['The server restarted before this run finished.', Date.now()]);
  await database.run("UPDATE messages SET status = 'error', error = ? WHERE status = 'awaiting_approval' AND id IN (SELECT message_id FROM agent_approvals WHERE status = 'pending' AND expires_at < ?)",
    ['The approval requests for this reply expired.', Date.now()]);
  await database.run("UPDATE agent_approvals SET status = 'expired', decided_at = ? WHERE status = 'pending' AND expires_at < ?", [Date.now(), Date.now()]);
  // Periodically remove expired sessions.
  setInterval(() => {
    if (hasDb()) db().run('DELETE FROM sessions WHERE expires_at < ?', [Date.now()]).catch(() => {});
  }, 3600_000).unref();
}

// ---- Security headers ----
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (!req.path.startsWith('/sandbox/')) {
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Content-Security-Policy', [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:",
      "font-src 'self' data:",
      "connect-src 'self'",
      "frame-src 'self' blob:",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'self'",
    ].join('; '));
  }
  next();
});

app.use('/sandbox', sandboxRouter());

app.use(languageMiddleware);
app.use('/api', express.json({ limit: '25mb' }));
app.use('/api', csrf);

// Health check answers before installation too (used by the desktop app to find servers).
app.get('/api/health', (req, res) => res.json({ ok: true, product: 'RonGPT', version: PRODUCT.version, installed }));
app.use('/api/install', installerRouter({ onInstalled: activate }));
app.use(desktopRouter());

// Everything below requires a completed installation.
app.use('/api', (req, res, next) => {
  if (!installed) {
    if (req.path === '/bootstrap') return res.json({ installed: false, product: PRODUCT });
    return next(Object.assign(new HttpError(503, tr('RonGPT is not installed yet.')), { code: 'NOT_INSTALLED' }));
  }
  next();
});
app.use('/api', loadUser);

app.get('/api/bootstrap', bootstrapHandler());
app.use('/api/auth', authRouter());
app.use('/api/account', accountRouter());
app.use('/api/models', modelsRouter());
app.use('/api/admin/providers', requireAuth, providersAdminRouter());
app.use('/api/admin/ai-dev', requireAuth, aiDevRouter());
app.use('/api/admin', requireAuth, adminRouter());
app.use('/api/conversations', requireAuth, conversationsRouter());
app.use('/api/projects', requireAuth, projectsRouter());
app.use('/api/documents', requireAuth, documentsRouter());
app.use('/api/tables', requireAuth, tablesRouter());
app.use('/api/artifacts', requireAuth, artifactsRouter());
app.use('/api/files', requireAuth, filesRouter());
app.use('/api/search', searchRouter());
app.use('/api/ai', aiRouter());
app.use('/api/workspaces', requireAuth, workspacesRouter());
app.use('/api/agent', requireAuth, agentRouter());
app.use('/api/notifications', requireAuth, notificationsRouter());
app.use('/api/memories', requireAuth, memoriesRouter());

app.use('/api', (req, res, next) => next(new HttpError(404, tr('Endpoint not found.'))));

// ---- Web client ----
if (fs.existsSync(path.join(CLIENT_DIST, 'index.html'))) {
  app.use(express.static(CLIENT_DIST, { index: false, maxAge: '1h' }));
  app.get(/.*/, (req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(CLIENT_DIST, 'index.html'));
  });
} else {
  app.get('/', (req, res) => res.type('text').send('RonGPT API is running. Build the client with "npm run build" or use "npm run dev".'));
}

// ---- Errors ----
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err.type === 'entity.too.large') err = new HttpError(413, tr('The request is too large.'));
  if (err.type === 'entity.parse.failed') err = new HttpError(400, tr('Malformed JSON body.'));
  const status = err.status && err.status >= 400 && err.status < 600 ? err.status : 500;
  if (status >= 500) systemLog('error', err.message, { path: req.path, stack: err.stack?.split('\n').slice(0, 5).join(' | ') });
  if (res.headersSent) return res.end();
  const expose = status < 500 || process.env.NODE_ENV !== 'production';
  res.status(status).json({
    error: expose ? err.message : tr('An unexpected error occurred. The details were written to the server log.'),
    code: err.code || null,
    details: err.details || null,
  });
});

async function main() {
  if (isInstalled()) {
    try {
      await startInstalled();
    } catch (err) {
      systemLog('error', 'Failed to start installed application', { error: err.message });
      console.error(`\n[RonGPT] Could not start: ${err.message}\nCheck data/config.json and the database server.\n`);
      process.exit(1);
    }
  } else {
    const token = ensureSetupToken();
    console.log('\n──────────────────────────────────────────────');
    console.log('  RonGPT is not installed yet.');
    console.log(`  Open the app in your browser to run the installer.`);
    console.log(`  Setup key: ${token}`);
    console.log(`  (also stored in ${SETUP_TOKEN_FILE})`);
    console.log('──────────────────────────────────────────────\n');
  }
  const port = serverPort();
  const host = process.env.HOST || '0.0.0.0';
  app.listen(port, host, () => {
    console.log(`[RonGPT] ${installed ? 'Application' : 'Installer'} listening on http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`);
    systemLog('info', `Server started on port ${port}`, { installed });
  });
}

main();
