// AI provider and model management (administrators) plus the model list for users.
import { Router } from 'express';
import { db } from '../db/index.js';
import { ah, badRequest, notFound, parseJson } from '../lib/http.js';
import { validate, v } from '../lib/validate.js';
import { encryptSecret, decryptSecret, maskSecret, uuid } from '../lib/crypto.js';
import { requireAuth, requirePermission } from '../middleware/auth.js';
import { audit } from '../lib/log.js';
import { getAdapter, listProviderTypes, CAPABILITIES, hydrateProvider } from '../ai/registry.js';
import { streamCompletion } from '../ai/registry.js';
import { connectMagicService } from '../ai/magic.js';
import { tr } from '../lib/i18n.js';

const CAP_KEYS = CAPABILITIES.map((c) => c.key);

function publicProvider(row, modelCount = 0) {
  let keyMask = null;
  let headerKeys = [];
  try {
    keyMask = maskSecret(decryptSecret(row.api_key_enc));
    headerKeys = Object.keys(parseJson(decryptSecret(row.headers_enc), {}) || {});
  } catch {
    keyMask = 'unreadable';
  }
  return {
    id: row.id, name: row.name, type: row.type, base_url: row.base_url, has_api_key: Boolean(row.api_key_enc),
    api_key_mask: keyMask, header_keys: headerKeys, config: parseJson(row.config, {}), enabled: Boolean(row.enabled),
    is_default: Boolean(row.is_default), status: row.status, status_message: row.status_message,
    last_tested_at: row.last_tested_at, created_at: row.created_at, updated_at: row.updated_at, model_count: modelCount,
  };
}

function publicModel(row) {
  return {
    id: row.id, provider_id: row.provider_id, provider_name: row.provider_name, name: row.name,
    model_identifier: row.model_identifier, endpoint: row.endpoint, context_window: row.context_window,
    max_output_tokens: row.max_output_tokens, capabilities: parseJson(row.capabilities, []), config: parseJson(row.config, {}),
    available: Boolean(row.available), is_default: Boolean(row.is_default), sort_order: row.sort_order, status: row.status,
    status_message: row.status_message, last_tested_at: row.last_tested_at, provider_enabled: row.provider_enabled == null ? undefined : Boolean(row.provider_enabled),
  };
}

function parseHeaders(input) {
  if (input == null || input === '') return {};
  let obj = input;
  if (typeof input === 'string') {
    try {
      obj = JSON.parse(input);
    } catch {
      throw badRequest(tr('Custom headers must be a JSON object.'));
    }
  }
  if (typeof obj !== 'object' || Array.isArray(obj)) throw badRequest(tr('Custom headers must be a JSON object.'));
  for (const [k, val] of Object.entries(obj)) {
    if (!/^[A-Za-z0-9-]{1,100}$/.test(k) || typeof val !== 'string') throw badRequest(tr('Invalid header: {k}', { k }));
  }
  return obj;
}

const providerSchema = {
  name: v.string({ required: true, max: 100, label: 'Name' }),
  type: v.string({ required: true, max: 64, label: 'Provider type' }),
  base_url: v.url({ label: 'Base URL' }),
  api_key: v.string({ max: 4000, label: 'API key' }),
  clear_api_key: v.bool(),
  headers: v.any(),
  config: v.any(),
  enabled: v.bool(),
};

function cleanConfig(adapter, config) {
  const out = {};
  for (const f of adapter.configFields || []) {
    const raw = config?.[f.key];
    if (raw === undefined || raw === '') continue;
    out[f.key] = f.type === 'number' ? Number(raw) : String(raw).slice(0, 500);
    if (f.type === 'number' && !Number.isFinite(out[f.key])) throw badRequest(tr('{label} must be a number.', { label: f.label }));
  }
  return out;
}

export function modelsRouter() {
  const r = Router();
  r.use(requireAuth);
  // Models visible to users (no credentials).
  r.get('/', ah(async (req, res) => {
    const rows = await db().all(
      `SELECT m.*, p.name AS provider_name FROM ai_models m JOIN ai_providers p ON p.id = m.provider_id
       WHERE m.available = 1 AND p.enabled = 1 ORDER BY m.sort_order ASC, m.created_at ASC`,
    );
    res.json(rows.map((m) => {
      const pm = publicModel(m);
      delete pm.endpoint;
      delete pm.status_message;
      return pm;
    }));
  }));
  return r;
}

export function providersAdminRouter() {
  const r = Router();
  r.use(requirePermission('admin.providers'));

  r.get('/meta', (req, res) => res.json({ types: listProviderTypes(), capabilities: CAPABILITIES }));

  r.get('/', ah(async (req, res) => {
    const rows = await db().all('SELECT * FROM ai_providers ORDER BY is_default DESC, created_at ASC');
    const counts = await db().all('SELECT provider_id, COUNT(*) AS n FROM ai_models GROUP BY provider_id');
    const map = Object.fromEntries(counts.map((c) => [c.provider_id, Number(c.n)]));
    res.json(rows.map((row) => publicProvider(row, map[row.id] || 0)));
  }));

  // One-click preset: Magic Service provider with all of its models.
  r.post('/magic-service', ah(async (req, res) => {
    const { api_key } = validate(req.body, { api_key: v.string({ required: true, max: 4000, label: 'API key' }) });
    const result = await connectMagicService(api_key);
    await audit(req, 'provider.magic_service_connected', { targetType: 'provider', targetId: result.provider_id });
    res.status(201).json(result);
  }));

  r.post('/', ah(async (req, res) => {
    const input = validate(req.body, providerSchema);
    const adapter = getAdapter(input.type);
    if (!adapter) throw badRequest(tr('Unknown provider type.'));
    for (const f of adapter.fields) {
      const val = f.key === 'api_key' ? input.api_key : input[f.key];
      if (f.required && !val) throw badRequest(tr('{label} is required for this provider type.', { label: f.label }));
    }
    const ts = Date.now();
    const id = uuid();
    const count = await db().get('SELECT COUNT(*) AS n FROM ai_providers');
    await db().run(
      `INSERT INTO ai_providers (id, name, type, base_url, api_key_enc, headers_enc, config, enabled, is_default, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'untested', ?, ?)`,
      [id, input.name, input.type, input.base_url || null, encryptSecret(input.api_key),
        encryptSecret(JSON.stringify(parseHeaders(input.headers))), JSON.stringify(cleanConfig(adapter, input.config)),
        input.enabled !== false, Number(count.n) === 0, ts, ts],
    );
    await audit(req, 'provider.created', { targetType: 'provider', targetId: id, details: { name: input.name, type: input.type } });
    res.status(201).json(publicProvider(await db().get('SELECT * FROM ai_providers WHERE id = ?', [id])));
  }));

  r.patch('/:id', ah(async (req, res) => {
    const row = await db().get('SELECT * FROM ai_providers WHERE id = ?', [req.params.id]);
    if (!row) throw notFound(tr('Provider not found.'));
    const input = validate({ name: row.name, type: row.type, ...req.body }, providerSchema);
    const adapter = getAdapter(row.type);
    const sets = ['name = ?', 'base_url = ?', 'updated_at = ?', "status = 'untested'"];
    const params = [input.name, input.base_url ?? row.base_url, Date.now()];
    if (input.api_key) {
      sets.push('api_key_enc = ?');
      params.push(encryptSecret(input.api_key));
    } else if (input.clear_api_key) sets.push('api_key_enc = NULL');
    if (input.headers !== undefined) {
      sets.push('headers_enc = ?');
      params.push(encryptSecret(JSON.stringify(parseHeaders(input.headers))));
    }
    if (input.config !== undefined && adapter) {
      sets.push('config = ?');
      params.push(JSON.stringify(cleanConfig(adapter, input.config)));
    }
    if (input.enabled !== undefined) {
      sets.push('enabled = ?');
      params.push(input.enabled);
    }
    await db().run(`UPDATE ai_providers SET ${sets.join(', ')} WHERE id = ?`, [...params, row.id]);
    await audit(req, 'provider.updated', { targetType: 'provider', targetId: row.id, details: { keyChanged: Boolean(input.api_key) } });
    res.json(publicProvider(await db().get('SELECT * FROM ai_providers WHERE id = ?', [row.id])));
  }));

  r.post('/:id/default', ah(async (req, res) => {
    const row = await db().get('SELECT id FROM ai_providers WHERE id = ?', [req.params.id]);
    if (!row) throw notFound(tr('Provider not found.'));
    await db().transaction(async (tx) => {
      await tx.run('UPDATE ai_providers SET is_default = 0');
      await tx.run('UPDATE ai_providers SET is_default = 1 WHERE id = ?', [row.id]);
    });
    res.json({ ok: true });
  }));

  r.delete('/:id', ah(async (req, res) => {
    const row = await db().get('SELECT id, name FROM ai_providers WHERE id = ?', [req.params.id]);
    if (!row) throw notFound(tr('Provider not found.'));
    await db().run('DELETE FROM ai_models WHERE provider_id = ?', [row.id]);
    await db().run('DELETE FROM ai_providers WHERE id = ?', [row.id]);
    await audit(req, 'provider.deleted', { targetType: 'provider', targetId: row.id, details: { name: row.name } });
    res.json({ ok: true });
  }));

  // Performs a real request against the provider's model listing endpoint.
  r.post('/:id/test', ah(async (req, res) => {
    const row = await db().get('SELECT * FROM ai_providers WHERE id = ?', [req.params.id]);
    if (!row) throw notFound(tr('Provider not found.'));
    const adapter = getAdapter(row.type);
    const ts = Date.now();
    try {
      const result = await adapter.testConnection(hydrateProvider(row));
      await db().run("UPDATE ai_providers SET status = 'connected', status_message = ?, last_tested_at = ? WHERE id = ?", [result.message, ts, row.id]);
      res.json({ ok: true, message: result.message, discovered: result.discovered || [] });
    } catch (err) {
      const msg = err.name === 'TimeoutError' ? tr('Connection timed out.') : err.message;
      await db().run("UPDATE ai_providers SET status = 'error', status_message = ?, last_tested_at = ? WHERE id = ?", [msg, ts, row.id]);
      res.json({ ok: false, message: msg });
    }
  }));

  // ---- Models ----
  const modelSchema = {
    provider_id: v.string({ required: true, max: 64, label: 'Provider' }),
    name: v.string({ required: true, max: 120, label: 'Display name' }),
    model_identifier: v.string({ required: true, max: 200, label: 'Model identifier' }),
    endpoint: v.url({ label: 'Endpoint override' }),
    context_window: v.int({ min: 1, max: 100_000_000, label: 'Context window' }),
    max_output_tokens: v.int({ min: 1, max: 10_000_000, label: 'Max output tokens' }),
    capabilities: v.array({ of: (c) => (CAP_KEYS.includes(c) ? [c] : [undefined, `Unknown capability: ${c}`]), max: 20 }),
    temperature: v.any(),
    available: v.bool(),
  };

  function modelConfig(input, base = {}) {
    const { temperature: _drop, ...rest } = base;
    if (input.temperature === undefined || input.temperature === '' || input.temperature === null) return rest;
    const t = Number(input.temperature);
    if (!Number.isFinite(t) || t < 0 || t > 2) throw badRequest(tr('Temperature must be between 0 and 2.'));
    return { ...rest, temperature: t };
  }

  r.get('/models/all', ah(async (req, res) => {
    const rows = await db().all(
      `SELECT m.*, p.name AS provider_name, p.enabled AS provider_enabled FROM ai_models m
       JOIN ai_providers p ON p.id = m.provider_id ORDER BY m.sort_order ASC, m.created_at ASC`,
    );
    res.json(rows.map(publicModel));
  }));

  r.post('/models', ah(async (req, res) => {
    const input = validate(req.body, modelSchema);
    const provider = await db().get('SELECT id FROM ai_providers WHERE id = ?', [input.provider_id]);
    if (!provider) throw badRequest(tr('Provider not found.'));
    const ts = Date.now();
    const id = uuid();
    const max = await db().get('SELECT MAX(sort_order) AS m FROM ai_models');
    const count = await db().get('SELECT COUNT(*) AS n FROM ai_models');
    await db().run(
      `INSERT INTO ai_models (id, provider_id, name, model_identifier, endpoint, context_window, max_output_tokens, capabilities, config,
        available, is_default, sort_order, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'untested', ?, ?)`,
      [id, input.provider_id, input.name, input.model_identifier, input.endpoint || null, input.context_window || null,
        input.max_output_tokens || null, JSON.stringify(input.capabilities || ['chat']), JSON.stringify(modelConfig(input)),
        input.available !== false, Number(count.n) === 0, (Number(max?.m) || 0) + 1, ts, ts],
    );
    await audit(req, 'model.created', { targetType: 'model', targetId: id, details: { name: input.name } });
    res.status(201).json({ id });
  }));

  r.patch('/models/:id', ah(async (req, res) => {
    const row = await db().get('SELECT * FROM ai_models WHERE id = ?', [req.params.id]);
    if (!row) throw notFound(tr('Model not found.'));
    const input = validate({ provider_id: row.provider_id, name: row.name, model_identifier: row.model_identifier, ...req.body }, modelSchema);
    await db().run(
      `UPDATE ai_models SET provider_id = ?, name = ?, model_identifier = ?, endpoint = ?, context_window = ?, max_output_tokens = ?,
       capabilities = ?, config = ?, available = ?, updated_at = ?, status = 'untested' WHERE id = ?`,
      [input.provider_id, input.name, input.model_identifier, input.endpoint || null, input.context_window ?? null,
        input.max_output_tokens ?? null, JSON.stringify(input.capabilities ?? parseJson(row.capabilities, [])),
        JSON.stringify(input.temperature !== undefined ? modelConfig(input, parseJson(row.config, {})) : parseJson(row.config, {})),
        input.available ?? Boolean(row.available), Date.now(), row.id],
    );
    await audit(req, 'model.updated', { targetType: 'model', targetId: row.id });
    res.json({ ok: true });
  }));

  r.post('/models/:id/default', ah(async (req, res) => {
    const row = await db().get('SELECT id FROM ai_models WHERE id = ?', [req.params.id]);
    if (!row) throw notFound(tr('Model not found.'));
    await db().transaction(async (tx) => {
      await tx.run('UPDATE ai_models SET is_default = 0');
      await tx.run('UPDATE ai_models SET is_default = 1 WHERE id = ?', [row.id]);
    });
    res.json({ ok: true });
  }));

  r.post('/models/reorder', ah(async (req, res) => {
    const { ids } = validate(req.body, { ids: v.array({ of: (x) => (typeof x === 'string' ? [x] : [undefined, 'Invalid id']) }) });
    await db().transaction(async (tx) => {
      for (let i = 0; i < (ids || []).length; i++) await tx.run('UPDATE ai_models SET sort_order = ? WHERE id = ?', [i + 1, ids[i]]);
    });
    res.json({ ok: true });
  }));

  r.delete('/models/:id', ah(async (req, res) => {
    const row = await db().get('SELECT id, name FROM ai_models WHERE id = ?', [req.params.id]);
    if (!row) throw notFound(tr('Model not found.'));
    await db().run('DELETE FROM ai_models WHERE id = ?', [row.id]);
    await audit(req, 'model.deleted', { targetType: 'model', targetId: row.id, details: { name: row.name } });
    res.json({ ok: true });
  }));

  // Sends a minimal real prompt to the model and reports the actual outcome.
  r.post('/models/:id/test', ah(async (req, res) => {
    const row = await db().get('SELECT * FROM ai_models WHERE id = ?', [req.params.id]);
    if (!row) throw notFound(tr('Model not found.'));
    const providerRow = await db().get('SELECT * FROM ai_providers WHERE id = ?', [row.provider_id]);
    const adapter = getAdapter(providerRow.type);
    const started = Date.now();
    let text = '';
    try {
      const resolved = {
        model: { ...row, capabilities: parseJson(row.capabilities, []), config: parseJson(row.config, {}) },
        provider: hydrateProvider(providerRow), adapter,
      };
      for await (const evt of streamCompletion({
        resolved, messages: [{ role: 'user', content: 'Reply with the single word: ready' }], maxTokens: 16,
      })) if (evt.type === 'text') text += evt.text;
      const msg = tr('Responded in {ms} ms: "{text}"', { ms: Date.now() - started, text: text.trim().slice(0, 80) });
      await db().run("UPDATE ai_models SET status = 'ok', status_message = ?, last_tested_at = ? WHERE id = ?", [msg, Date.now(), row.id]);
      res.json({ ok: true, message: msg });
    } catch (err) {
      const msg = err.name === 'TimeoutError' ? tr('Request timed out.') : err.message;
      await db().run("UPDATE ai_models SET status = 'error', status_message = ?, last_tested_at = ? WHERE id = ?", [msg, Date.now(), row.id]);
      res.json({ ok: false, message: msg });
    }
  }));

  return r;
}
