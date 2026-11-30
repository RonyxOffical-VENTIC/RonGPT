// Adapter for APIs implementing the OpenAI-compatible Chat Completions protocol.
// This covers many hosted providers, gateways and local servers; the base URL,
// paths, key and headers come entirely from the administrator's configuration.
import { readSse, errorFromResponse } from '../sse.js';
import { tr } from '../../lib/i18n.js';

function headers(provider) {
  const h = { 'Content-Type': 'application/json', ...(provider.headers || {}) };
  if (provider.apiKey) h.Authorization = `Bearer ${provider.apiKey}`;
  return h;
}

function url(provider, p, override) {
  if (override) return override;
  return `${provider.baseUrl.replace(/\/+$/, '')}${p.startsWith('/') ? p : '/' + p}`;
}

function toWire(messages, system) {
  const out = [];
  if (system) out.push({ role: 'system', content: system });
  for (const m of messages) {
    if (m.images?.length) {
      out.push({
        role: m.role,
        content: [
          { type: 'text', text: m.content || '' },
          ...m.images.map((img) => ({ type: 'image_url', image_url: { url: `data:${img.mime};base64,${img.base64}` } })),
        ],
      });
    } else out.push({ role: m.role, content: m.content || '' });
  }
  return out;
}

export const openaiAdapter = {
  type: 'openai-compatible',
  label: 'OpenAI-compatible API',
  description: 'Any endpoint implementing the Chat Completions protocol: hosted providers, gateways or self-hosted servers.',
  fields: [
    { key: 'base_url', label: 'Base URL', required: true, placeholder: 'https://api.example.com/v1' },
    { key: 'api_key', label: 'API key', secret: true, required: false },
  ],
  configFields: [
    { key: 'chat_path', label: 'Chat path', default: '/chat/completions' },
    { key: 'models_path', label: 'Models path', default: '/models' },
    { key: 'timeout_ms', label: 'Request timeout (ms)', default: 120000, type: 'number' },
  ],

  async testConnection(provider) {
    const res = await fetch(url(provider, provider.config.models_path || '/models'), {
      headers: headers(provider), signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw await errorFromResponse(res);
    const body = await res.json().catch(() => ({}));
    const ids = Array.isArray(body.data) ? body.data.map((m) => m.id).filter(Boolean) : [];
    return { message: tr('Connected. The endpoint reported {count} model identifier(s).', { count: ids.length }), discovered: ids };
  },

  async *streamChat({ provider, model, messages, system, signal, maxTokens, temperature }) {
    const body = {
      model: model.model_identifier,
      messages: toWire(messages, system),
      stream: true,
      stream_options: { include_usage: true },
    };
    if (maxTokens) body.max_tokens = maxTokens;
    if (temperature != null) body.temperature = temperature;
    const timeout = AbortSignal.timeout(Number(provider.config.timeout_ms) || 120000);
    const res = await fetch(url(provider, provider.config.chat_path || '/chat/completions', model.endpoint), {
      method: 'POST', headers: headers(provider), body: JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!res.ok) throw await errorFromResponse(res);
    const ctype = res.headers.get('content-type') || '';
    if (!ctype.includes('text/event-stream')) {
      // Some servers ignore `stream`; accept a regular JSON completion.
      const j = await res.json();
      const text = j.choices?.[0]?.message?.content || '';
      if (text) yield { type: 'text', text };
      if (j.usage) yield { type: 'usage', usage: j.usage };
      yield { type: 'done', stopReason: j.choices?.[0]?.finish_reason || null };
      return;
    }
    let stopReason = null;
    for await (const evt of readSse(res, signal)) {
      if (evt.data === '[DONE]') break;
      let j;
      try {
        j = JSON.parse(evt.data);
      } catch {
        continue;
      }
      if (j.error) throw new Error(j.error.message || tr('Provider stream error'));
      const choice = j.choices?.[0];
      const delta = choice?.delta?.content;
      if (delta) yield { type: 'text', text: delta };
      if (choice?.finish_reason) stopReason = choice.finish_reason;
      if (j.usage) yield { type: 'usage', usage: j.usage };
    }
    yield { type: 'done', stopReason };
  },
};
