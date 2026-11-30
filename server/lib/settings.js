// Application-wide settings (admin) and per-user settings with defaults.
import { db } from '../db/index.js';
import { parseJson } from './http.js';

export const APP_SETTING_DEFAULTS = {
  app_name: 'RonGPT',
  app_url: '',
  default_language: 'en',
  default_theme: 'system',
  timezone: 'UTC',
  registration_enabled: false,
  default_role: 'member',
  session_ttl_hours: 24,
  remember_days: 30,
  password_min_length: 10,
  max_upload_mb: 25,
  store_ip_addresses: true,
  activity_logging: true,
  global_system_prompt: '',
  max_context_messages: 40,
  auto_title_chats: true,
  allow_user_providers: false,
  // Agent platform. The terminal is off until an administrator enables it.
  agent_max_steps: 8,
  agent_timeout_sec: 300,
  terminal_enabled: false,
  terminal_timeout_sec: 60,
  terminal_allowlist: [],
  web_fetch_enabled: true,
};

const cache = { app: null };

export async function getAppSettings() {
  if (cache.app) return cache.app;
  const rows = await db().all('SELECT setting_key, setting_value FROM app_settings');
  const out = { ...APP_SETTING_DEFAULTS };
  for (const r of rows) {
    if (r.setting_key in APP_SETTING_DEFAULTS) out[r.setting_key] = parseJson(r.setting_value, out[r.setting_key]);
  }
  cache.app = out;
  return out;
}

export async function updateAppSettings(patch, database = db()) {
  const ts = Date.now();
  for (const [key, value] of Object.entries(patch)) {
    if (!(key in APP_SETTING_DEFAULTS)) continue;
    const json = JSON.stringify(value);
    const existing = await database.get('SELECT setting_key FROM app_settings WHERE setting_key = ?', [key]);
    if (existing) await database.run('UPDATE app_settings SET setting_value = ?, updated_at = ? WHERE setting_key = ?', [json, ts, key]);
    else await database.run('INSERT INTO app_settings (setting_key, setting_value, updated_at) VALUES (?, ?, ?)', [key, json, ts]);
  }
  cache.app = null;
  return getAppSettings();
}

export const USER_SETTING_DEFAULTS = {
  theme: null, // null = follow application default
  language: null,
  font_size: 'medium',
  chat_font: 'sans',
  density: 'comfortable',
  sidebar_collapsed: false,
  send_with_enter: true,
  show_timestamps: false,
  notifications_sound: false,
  notifications_toasts: true,
  reduce_motion: false,
  custom_instructions: '',
  about_me: '',
  response_style: 'balanced',
  response_language: '',
  default_model_id: null,
  chat_save_history: true,
  chat_archive_after_days: 0,
  chat_auto_open_artifacts: true,
  project_default_view: 'chats',
  project_include_files_in_context: true,
  editor_autosave: true,
  editor_autosave_delay: 1200,
  editor_spellcheck: true,
  editor_font: 'serif',
  editor_width: 'normal',
  export_format: 'markdown',
  upload_auto_parse: true,
  search_recent_enabled: true,
  agent_tools_enabled: true,
  memory_enabled: false,
};

export async function getUserSettings(userId) {
  const row = await db().get('SELECT data FROM user_settings WHERE user_id = ?', [userId]);
  return { ...USER_SETTING_DEFAULTS, ...parseJson(row?.data, {}) };
}

export async function updateUserSettings(userId, patch) {
  const current = await getUserSettings(userId);
  const next = { ...current };
  for (const [k, val] of Object.entries(patch || {})) {
    if (!(k in USER_SETTING_DEFAULTS)) continue;
    const def = USER_SETTING_DEFAULTS[k];
    if (typeof def === 'boolean') next[k] = Boolean(val);
    else if (typeof def === 'number') next[k] = Number.isFinite(Number(val)) ? Number(val) : def;
    else if (typeof val === 'string') next[k] = val.slice(0, 8000);
    else if (val === null) next[k] = null;
  }
  const ts = Date.now();
  const exists = await db().get('SELECT user_id FROM user_settings WHERE user_id = ?', [userId]);
  if (exists) await db().run('UPDATE user_settings SET data = ?, updated_at = ? WHERE user_id = ?', [JSON.stringify(next), ts, userId]);
  else await db().run('INSERT INTO user_settings (user_id, data, updated_at) VALUES (?, ?, ?)', [userId, JSON.stringify(next), ts]);
  return next;
}
