// Adapter for the Anthropic Messages API protocol.
import { readSse, errorFromResponse } from '../sse.js';
import { tr } from '../../lib/i18n.js';

function headers(provider) {
  return {
    'Content-Type': 'application/json',
    'x-api-key': provider.apiKey || '',
    'anthropic-version': provider.config.api_version || '2023-06-01',
    ...(provider.headers || {}),
  };
}

function base(provider) {
  return (provider.baseUrl || 'https://api.anthropic.com').replace(/\/+$/, '');
}

function toWire(messages) {
  return messages.map((m) => ({
    role: m.role,
    content: m.images?.length
      ? [
        ...m.images.map((img) => ({ type: 'image', source: { type: 'base64', media_type: img.mime, data: img.base64 } })),
        { type: 'text', text: m.content || ' ' },
      ]
      : (m.content || ' '),
  }));
}

export const anthropicAdapter = {
  type: 'anthropic',
  label: 'Anthropic Messages API',
  description: 'Endpoints implementing the Anthropic Messages protocol.',
  fields: [
    { key: 'base_url', label: 'Base URL', required: true, placeholder: 'https://api.anthropic.com' },
    { key: 'api_key', label: 'API key', secret: true, required: true },
  ],
  configFields: [
    { key: 'api_version', label: 'API version header', default: '2023-06-01' },
    { key: 'default_max_tokens', label: 'Default max output tokens', default: 4096, type: 'number' },
    { key: 'timeout_ms', label: 'Request timeout (ms)', default: 120000, type: 'number' },
  ],

  async testConnection(provider) {
    const res = await fetch(`${base(provider)}/v1/models`, { headers: headers(provider), signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw await errorFromResponse(res);
    const body = await res.json().catch(() => ({}));
    const ids = Array.isArray(body.data) ? body.data.map((m) => m.id).filter(Boolean) : [];
    return { message: tr('Connected. The endpoint reported {count} model identifier(s).', { count: ids.length }), discovered: ids };
  },

  async *streamChat({ provider, model, messages, system, signal, maxTokens, temperature }) {
    const body = {
      model: model.model_identifier,
      max_tokens: maxTokens || Number(provider.config.default_max_tokens) || 4096,
      messages: toWire(messages),
      stream: true,
    };
    if (system) body.system = system;
    if (temperature != null) body.temperature = temperature;
    const timeout = AbortSignal.timeout(Number(provider.config.timeout_ms) || 120000);
    const res = await fetch(model.endpoint || `${base(provider)}/v1/messages`, {
      method: 'POST', headers: headers(provider), body: JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!res.ok) throw await errorFromResponse(res);
    let stopReason = null;
    const usage = {};
    for await (const evt of readSse(res, signal)) {
      let j;
      try {
        j = JSON.parse(evt.data);
      } catch {
        continue;
      }
      if (j.type === 'content_block_delta' && j.delta?.type === 'text_delta') yield { type: 'text', text: j.delta.text };
      else if (j.type === 'message_start' && j.message?.usage) Object.assign(usage, j.message.usage);
      else if (j.type === 'message_delta') {
        if (j.delta?.stop_reason) stopReason = j.delta.stop_reason;
        if (j.usage) Object.assign(usage, j.usage);
      } else if (j.type === 'error') throw new Error(j.error?.message || tr('Provider stream error'));
    }
    if (Object.keys(usage).length) yield { type: 'usage', usage };
    yield { type: 'done', stopReason };
  },
};
