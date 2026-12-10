// Provider registry and AI service layer. Adapters implement a protocol; all
// concrete providers, endpoints, keys and models are configured by administrators.
import { db } from '../db/index.js';
import { decryptSecret } from '../lib/crypto.js';
import { parseJson, HttpError } from '../lib/http.js';
import { openaiAdapter } from './adapters/openai.js';
import { anthropicAdapter } from './adapters/anthropic.js';
import { tr } from '../lib/i18n.js';

const ADAPTERS = new Map([openaiAdapter, anthropicAdapter].map((a) => [a.type, a]));

export function registerAdapter(adapter) {
  ADAPTERS.set(adapter.type, adapter);
}

export function getAdapter(type) {
  return ADAPTERS.get(type) || null;
}

export function listProviderTypes() {
  return [...ADAPTERS.values()].map((a) => ({
    type: a.type, label: a.label, description: a.description, fields: a.fields, configFields: a.configFields,
  }));
}

export const CAPABILITIES = [
  { key: 'chat', label: 'Chat' },
  { key: 'vision', label: 'Vision' },
  { key: 'file_analysis', label: 'File analysis' },
  { key: 'tool_calling', label: 'Tool calling' },
  { key: 'code', label: 'Code' },
  { key: 'image_generation', label: 'Image generation' },
  { key: 'reasoning', label: 'Reasoning' },
  { key: 'streaming', label: 'Streaming' },
];

export class AiNotConfiguredError extends HttpError {
  constructor(message) {
    super(409, message || tr('No AI provider is configured. An administrator must add a provider and a model in Settings → AI.'));
    this.code = 'AI_NOT_CONFIGURED';
  }
}

export function hydrateProvider(row) {
  let apiKey = null;
  let headers = {};
  try {
    apiKey = decryptSecret(row.api_key_enc);
    headers = parseJson(decryptSecret(row.headers_enc), {}) || {};
  } catch {
    throw new HttpError(500, tr('Stored credentials for provider "{name}" could not be decrypted. Re-enter the API key.', { name: row.name }));
  }
  return {
    id: row.id, name: row.name, type: row.type, baseUrl: row.base_url, apiKey, headers,
    config: parseJson(row.config, {}),
  };
}

// Resolves the model to use: explicit id → user default → global default → first available.
export async function resolveModel(modelId, userDefaultId) {
  const rows = await db().all(
    `SELECT m.*, p.name AS provider_name FROM ai_models m JOIN ai_providers p ON p.id = m.provider_id
     WHERE m.available = 1 AND p.enabled = 1 ORDER BY m.is_default DESC, p.is_default DESC, m.sort_order ASC, m.created_at ASC`,
  );
  if (!rows.length) throw new AiNotConfiguredError();
  const pick = rows.find((m) => m.id === modelId) || rows.find((m) => m.id === userDefaultId) || rows[0];
  const providerRow = await db().get('SELECT * FROM ai_providers WHERE id = ?', [pick.provider_id]);
  const adapter = getAdapter(providerRow.type);
  if (!adapter) throw new HttpError(500, tr('No adapter is installed for provider type "{type}".', { type: providerRow.type }));
  return {
    model: { ...pick, capabilities: parseJson(pick.capabilities, []), config: parseJson(pick.config, {}) },
    provider: hydrateProvider(providerRow),
    adapter,
  };
}

export function supportsTools(model) {
  return Array.isArray(model?.capabilities) && model.capabilities.includes('tool_calling');
}

// Reasoning effort is optional per model (model.config.reasoning_efforts). An
// unsupported request falls back to the model's default effort.
export function applyReasoningEffort(resolved, requested) {
  const cfg = resolved.model.config || {};
  const allowed = Array.isArray(cfg.reasoning_efforts) ? cfg.reasoning_efforts : [];
  if (!allowed.length) return resolved;
  const effort = allowed.includes(requested) ? requested : allowed.includes(cfg.default_effort) ? cfg.default_effort : null;
  return { ...resolved, reasoningEffort: effort };
}

export async function* streamCompletion({ resolved, messages, system, signal, maxTokens, tools }) {
  const { model, provider, adapter } = resolved;
  const temperature = model.config?.temperature ?? null;
  yield* adapter.streamChat({
    provider, model, messages, system, signal, temperature, tools: tools?.length ? tools : undefined,
    reasoningEffort: resolved.reasoningEffort || undefined,
    maxTokens: maxTokens || model.max_output_tokens || null,
  });
}

export async function completeText(opts) {
  let text = '';
  for await (const evt of streamCompletion(opts)) if (evt.type === 'text') text += evt.text;
  return text;
}
