// Audit and system logging. Audit events go to the database when available;
// system events are always appended to data/logs/system.log.
import fs from 'node:fs';
import path from 'node:path';
import { LOG_DIR } from '../config.js';
import { hasDb, db } from '../db/index.js';
import { uuid } from './crypto.js';

export function systemLog(level, message, extra) {
  const line = JSON.stringify({ t: new Date().toISOString(), level, message, ...(extra ? { extra } : {}) });
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    fs.appendFileSync(path.join(LOG_DIR, 'system.log'), line + '\n');
  } catch {
    // Logging must never break the request path.
  }
  if (level === 'error') console.error(`[RonGPT] ${message}`, extra || '');
}

// Security-relevant events are always recorded; general activity only when
// the administrator has enabled activity logging.
const ALWAYS = /^(auth\.|admin\.|account\.|provider\.|model\.|agent\.|tool\.)/;

export async function audit(req, action, { targetType, targetId, details, level = 'info', userId } = {}) {
  if (!hasDb()) return;
  try {
    const { getAppSettings } = await import('./settings.js');
    const settings = await getAppSettings();
    if (!ALWAYS.test(action) && !settings.activity_logging) return;
    const ip = settings.store_ip_addresses ? req?.ip || null : null;
    await db().run(
      'INSERT INTO audit_logs (id, user_id, level, action, target_type, target_id, details, ip, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [uuid(), userId ?? req?.user?.id ?? null, level, action, targetType || null, targetId || null,
        details ? JSON.stringify(details) : null, ip, Date.now()],
    );
  } catch (err) {
    systemLog('error', 'Failed to write audit log', { action, error: err.message });
  }
}

export function readSystemLog(limit = 200) {
  try {
    const content = fs.readFileSync(path.join(LOG_DIR, 'system.log'), 'utf8');
    return content.trim().split('\n').slice(-limit).reverse().map((l) => {
      try { return JSON.parse(l); } catch { return { message: l }; }
    });
  } catch {
    return [];
  }
}
