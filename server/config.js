// Configuration, paths and installation state for RonGPT.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export const ROOT_DIR = path.resolve(here, '..');
export const DATA_DIR = path.resolve(process.env.RONGPT_DATA_DIR || path.join(ROOT_DIR, 'data'));
export const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
export const LOCK_FILE = path.join(DATA_DIR, 'install.lock');
export const SECRET_FILE = path.join(DATA_DIR, 'secret.key');
export const SETUP_TOKEN_FILE = path.join(DATA_DIR, 'setup-token.txt');
export const LOG_DIR = path.join(DATA_DIR, 'logs');
export const CLIENT_DIST = path.join(ROOT_DIR, 'client', 'dist');

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
export const APP_VERSION = pkg.version;
export const PRODUCT = {
  name: 'RonGPT',
  developer: 'Ronyx',
  poweredBy: 'Magic Services',
  version: APP_VERSION,
};

let cachedConfig = null;

export function isInstalled() {
  return fs.existsSync(LOCK_FILE) && fs.existsSync(CONFIG_FILE);
}

export function readLock() {
  try {
    return JSON.parse(fs.readFileSync(LOCK_FILE, 'utf8'));
  } catch {
    return null;
  }
}

export function loadConfig() {
  if (cachedConfig) return cachedConfig;
  if (!fs.existsSync(CONFIG_FILE)) return null;
  cachedConfig = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  return cachedConfig;
}

export function saveConfig(config) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = CONFIG_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(config, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, CONFIG_FILE);
  cachedConfig = config;
}

export function resetConfigCache() {
  cachedConfig = null;
}

export function storageDir() {
  const cfg = loadConfig();
  const p = cfg?.storage?.path || path.join(DATA_DIR, 'storage');
  return path.isAbsolute(p) ? p : path.resolve(ROOT_DIR, p);
}

// Master key used to encrypt secrets at rest (provider API keys, DB password).
// RONGPT_SECRET overrides the generated key file.
let masterKey = null;
export function getMasterKey({ create = false } = {}) {
  if (masterKey) return masterKey;
  if (process.env.RONGPT_SECRET) {
    masterKey = crypto.createHash('sha256').update(process.env.RONGPT_SECRET).digest();
    return masterKey;
  }
  if (fs.existsSync(SECRET_FILE)) {
    masterKey = Buffer.from(fs.readFileSync(SECRET_FILE, 'utf8').trim(), 'hex');
    return masterKey;
  }
  if (!create) throw new Error('Master key not found. Set RONGPT_SECRET or reinstall.');
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const key = crypto.randomBytes(32);
  fs.writeFileSync(SECRET_FILE, key.toString('hex'), { mode: 0o600 });
  masterKey = key;
  return masterKey;
}

// One-time setup key that protects the installer from being completed by
// anyone other than the person with access to the server console/filesystem.
export function ensureSetupToken() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (fs.existsSync(SETUP_TOKEN_FILE)) return fs.readFileSync(SETUP_TOKEN_FILE, 'utf8').trim();
  const token = crypto.randomBytes(9).toString('base64url').toUpperCase().replace(/[^A-Z0-9]/g, 'X');
  const formatted = token.match(/.{1,4}/g).join('-');
  fs.writeFileSync(SETUP_TOKEN_FILE, formatted, { mode: 0o600 });
  return formatted;
}

export function readSetupToken() {
  try {
    return fs.readFileSync(SETUP_TOKEN_FILE, 'utf8').trim();
  } catch {
    return null;
  }
}

export function serverPort() {
  return Number(process.env.PORT || loadConfig()?.app?.port || 3000);
}
