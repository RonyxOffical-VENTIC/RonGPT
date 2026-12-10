// Magic Service: built-in provider preset for the internal OpenAI-compatible
// Magic Intelligence API. The key is stored encrypted like any other provider key.
import { db } from '../db/index.js';
import { encryptSecret, uuid } from '../lib/crypto.js';

export const MAGIC_BASE_URL = 'https://intelligence.magicservices.de/api/v1';
export const MAGIC_PROVIDER_NAME = 'Magic Service';

const CLAUDE = ['low', 'medium', 'high', 'xhigh', 'max'];
const CODEX = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
const DEEPSEEK = ['low', 'high', 'max'];

// The Magic API runs conversations only (no tools, no file system), so none of
// these models gets the tool_calling capability.
export const MAGIC_MODELS = [
  { id: 'claude-sonnet-5-5', name: 'Magic Service Sonnet 5.5', efforts: CLAUDE, def: 'high', vision: true },
  { id: 'claude-opus-5-5', name: 'Magic Service Opus 5.5', efforts: CLAUDE, def: 'high', vision: true },
  { id: 'claude-fable-5-1', name: 'Magic Service Fable 5.1', efforts: CLAUDE, def: 'high', vision: true },
  { id: 'claude-fable-5', name: 'Magic Service Fable 5', efforts: CLAUDE, def: 'high', vision: true },
  { id: 'gpt-6.2-astra', name: 'Magic Service GPT-6.2 Astra', efforts: CODEX, def: 'high', vision: true, code: true },
  { id: 'gpt-6.2-sol', name: 'Magic Service GPT-6.2 Sol', efforts: CODEX, def: 'high', vision: true, code: true },
  { id: 'gpt-6-astra', name: 'Magic Service GPT-6 Astra', efforts: CODEX, def: 'high', vision: true, code: true },
  { id: 'deepseek-v4-pro', name: 'Magic Service DeepSeek V4 Pro', efforts: DEEPSEEK, def: 'high' },
  { id: 'deepseek-flash', name: 'Magic Service DeepSeek V4.1 Flash', efforts: DEEPSEEK, def: 'low' },
];

// Creates or updates the Magic Service provider and its models. Existing
// models keep their position, availability and default flag.
export async function connectMagicService(apiKey) {
  const key = String(apiKey || '').trim();
  if (!key) throw new Error('API key is required.');
  const ts = Date.now();
  let provider = await db().get('SELECT * FROM ai_providers WHERE base_url = ?', [MAGIC_BASE_URL]);
  if (provider) {
    await db().run("UPDATE ai_providers SET api_key_enc = ?, enabled = 1, status = 'untested', updated_at = ? WHERE id = ?", [encryptSecret(key), ts, provider.id]);
  } else {
    const count = await db().get('SELECT COUNT(*) AS n FROM ai_providers');
    const id = uuid();
    await db().run(
      `INSERT INTO ai_providers (id, name, type, base_url, api_key_enc, headers_enc, config, enabled, is_default, status, created_at, updated_at)
       VALUES (?, ?, 'openai-compatible', ?, ?, ?, ?, 1, ?, 'untested', ?, ?)`,
      [id, MAGIC_PROVIDER_NAME, MAGIC_BASE_URL, encryptSecret(key), encryptSecret('{}'), JSON.stringify({ timeout_ms: 600000 }), Number(count.n) === 0, ts, ts],
    );
    provider = { id };
  }
  const existing = await db().all('SELECT id, model_identifier FROM ai_models WHERE provider_id = ?', [provider.id]);
  const max = await db().get('SELECT MAX(sort_order) AS m FROM ai_models');
  const total = await db().get('SELECT COUNT(*) AS n FROM ai_models');
  let order = Number(max?.m) || 0;
  let first = Number(total.n) === 0;
  for (const m of MAGIC_MODELS) {
    const caps = ['chat', 'streaming', 'reasoning', ...(m.vision ? ['vision'] : []), ...(m.code ? ['code'] : [])];
    const config = JSON.stringify({ reasoning_efforts: m.efforts, default_effort: m.def });
    const row = existing.find((e) => e.model_identifier === m.id);
    if (row) {
      await db().run('UPDATE ai_models SET name = ?, capabilities = ?, config = ?, updated_at = ? WHERE id = ?', [m.name, JSON.stringify(caps), config, ts, row.id]);
    } else {
      await db().run(
        `INSERT INTO ai_models (id, provider_id, name, model_identifier, capabilities, config, available, is_default, sort_order, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, 'untested', ?, ?)`,
        [uuid(), provider.id, m.name, m.id, JSON.stringify(caps), config, first, ++order, ts, ts],
      );
      first = false;
    }
  }
  return { provider_id: provider.id, models: MAGIC_MODELS.length };
}

// Optional auto-connect on startup: MAGIC_SERVICE_API_KEY connects once, when the
// provider does not exist yet.
export async function ensureMagicServiceFromEnv() {
  const key = process.env.MAGIC_SERVICE_API_KEY;
  if (!key) return;
  const existing = await db().get('SELECT id FROM ai_providers WHERE base_url = ?', [MAGIC_BASE_URL]);
  if (!existing) await connectMagicService(key);
}
