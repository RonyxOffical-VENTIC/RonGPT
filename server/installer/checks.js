// Real system requirement checks for the installer. Every check performs the
// actual operation it reports on; nothing here is simulated.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import { DATA_DIR, LOG_DIR, CLIENT_DIST, ROOT_DIR } from '../config.js';
import { tr } from '../lib/i18n.js';

const MIN_NODE = [22, 13, 0];

function cmpVersion(a, b) {
  for (let i = 0; i < 3; i++) {
    if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) - (b[i] || 0);
  }
  return 0;
}

function writableCheck(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `.write-test-${crypto.randomBytes(4).toString('hex')}`);
    fs.writeFileSync(probe, 'ok');
    const ok = fs.readFileSync(probe, 'utf8') === 'ok';
    fs.unlinkSync(probe);
    return ok ? null : 'Read-back mismatch';
  } catch (err) {
    return err.message;
  }
}

async function moduleAvailable(name) {
  try {
    await import(name);
    return true;
  } catch {
    return false;
  }
}

function formatBytes(n) {
  if (!Number.isFinite(n)) return 'unknown';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n.toFixed(i ? 1 : 0)} ${u[i]}`;
}

export async function runRequirementChecks(req, { storagePath } = {}) {
  const checks = [];
  // Plain strings are translated here; dynamic details are translated where they are built.
  const add = (group, name, status, detail, critical = false) => checks.push({ group: tr(group), name: tr(name), status, detail: tr(detail), critical });

  // Runtime
  const nodeVer = process.versions.node.split('.').map(Number);
  add('Runtime', 'Node.js version', cmpVersion(nodeVer, MIN_NODE) >= 0 ? 'pass' : 'fail',
    tr('Detected {version}; requires {min} or newer.', { version: process.versions.node, min: MIN_NODE.join('.') }), true);
  add('Runtime', 'Platform', 'pass', `${os.type()} ${os.release()} (${process.arch})`);

  let cryptoOk = true;
  try {
    crypto.scryptSync('probe', 'salt', 16, { N: 1024 });
    const c = crypto.createCipheriv('aes-256-gcm', crypto.randomBytes(32), crypto.randomBytes(12));
    c.update('x');
    c.final();
  } catch {
    cryptoOk = false;
  }
  add('Runtime', 'Cryptography (scrypt, AES-256-GCM)', cryptoOk ? 'pass' : 'fail',
    cryptoOk ? 'Password hashing and secret encryption are available.' : 'Required crypto primitives are unavailable.', true);

  // Dependencies
  const deps = [['express', true], ['multer', true]];
  for (const [name, critical] of deps) {
    const ok = await moduleAvailable(name);
    add('Dependencies', tr('Package: {name}', { name }), ok ? 'pass' : 'fail', ok ? 'Installed.' : 'Missing. Run npm install.', critical);
  }

  // Database drivers
  const sqliteOk = await moduleAvailable('node:sqlite');
  const pgOk = await moduleAvailable('pg');
  const mysqlOk = await moduleAvailable('mysql2/promise');
  add('Database', 'SQLite driver (built-in node:sqlite)', sqliteOk ? 'pass' : 'warn',
    sqliteOk ? 'Available.' : 'Not available in this Node.js build.');
  add('Database', 'PostgreSQL driver (pg)', pgOk ? 'pass' : 'warn', pgOk ? 'Installed.' : 'Not installed. Run npm install pg to enable.');
  add('Database', 'MySQL driver (mysql2)', mysqlOk ? 'pass' : 'warn', mysqlOk ? 'Installed.' : 'Not installed. Run npm install mysql2 to enable.');
  add('Database', 'At least one database driver', sqliteOk || pgOk || mysqlOk ? 'pass' : 'fail',
    sqliteOk || pgOk || mysqlOk ? 'A supported database can be used.' : 'No database driver is available.', true);

  // Filesystem
  const dataErr = writableCheck(DATA_DIR);
  add('Filesystem', 'Data directory writable', dataErr ? 'fail' : 'pass', dataErr ? `${DATA_DIR}: ${dataErr}` : DATA_DIR, true);
  const storage = storagePath
    ? (path.isAbsolute(storagePath) ? storagePath : path.resolve(ROOT_DIR, storagePath))
    : path.join(DATA_DIR, 'storage');
  const storageErr = writableCheck(storage);
  add('Filesystem', 'Storage directory writable', storageErr ? 'fail' : 'pass', storageErr ? `${storage}: ${storageErr}` : storage, true);
  const logErr = writableCheck(LOG_DIR);
  add('Filesystem', 'Log directory writable', logErr ? 'warn' : 'pass', logErr ? `${LOG_DIR}: ${logErr}` : LOG_DIR);

  try {
    const st = fs.statfsSync(DATA_DIR);
    const free = st.bavail * st.bsize;
    const status = free < 200 * 1024 ** 2 ? 'fail' : free < 1024 ** 3 ? 'warn' : 'pass';
    add('Filesystem', 'Free disk space', status, tr('{free} available on the data volume.', { free: formatBytes(free) }), true);
  } catch (err) {
    add('Filesystem', 'Free disk space', 'warn', tr('Could not determine: {error}', { error: err.message }));
  }

  // Server
  const freeMem = os.freemem();
  add('Server', 'Available memory', freeMem < 256 * 1024 ** 2 ? 'warn' : 'pass',
    tr('{free} free of {total}.', { free: formatBytes(freeMem), total: formatBytes(os.totalmem()) }));
  const distOk = fs.existsSync(path.join(CLIENT_DIST, 'index.html'));
  add('Server', 'Web client build', distOk ? 'pass' : 'warn',
    distOk ? 'Production build found.' : 'No production build found. Run npm run build before deploying.');

  // Environment
  const env = process.env.NODE_ENV || tr('not set');
  add('Environment', 'NODE_ENV', env === 'production' ? 'pass' : 'warn',
    env === 'production' ? 'production' : tr('{env}. Set NODE_ENV=production for deployments.', { env }));
  add('Environment', 'Secret key source', 'pass',
    process.env.RONGPT_SECRET ? 'RONGPT_SECRET environment variable.' : 'A key file will be generated in the data directory.');
  add('Environment', 'Existing configuration', fs.existsSync(path.join(DATA_DIR, 'config.json')) ? 'warn' : 'pass',
    fs.existsSync(path.join(DATA_DIR, 'config.json'))
      ? 'A previous configuration file exists and will be replaced.'
      : 'No previous configuration found.');

  // Network
  const https = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const host = String(req.headers.host || '');
  const local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host);
  add('Network', 'Connection security', https ? 'pass' : local ? 'pass' : 'warn',
    https ? 'Served over HTTPS.' : local ? 'Local connection.' : 'Served over plain HTTP. Use HTTPS in production.');
  add('Network', 'Listening address', 'pass', tr('{host} (port {port})', { host: host || tr('unknown host'), port: req.socket?.localPort ?? tr('unknown') }));
  try {
    await Promise.race([
      dns.lookup('example.com'),
      new Promise((_, rej) => setTimeout(() => rej(new Error('timed out')), 3000)),
    ]);
    add('Network', 'Outbound DNS resolution', 'pass', 'External hostnames resolve. Cloud AI providers can be reached.');
  } catch (err) {
    add('Network', 'Outbound DNS resolution', 'warn', tr('Failed ({error}). Only local AI endpoints will be reachable.', { error: err.message }));
  }

  const canContinue = !checks.some((c) => c.critical && c.status === 'fail');
  return { checks, canContinue };
}
