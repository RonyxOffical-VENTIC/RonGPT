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
    if (m.role === 'tool') {
      out.push({ role: 'tool', tool_call_id: m.tool_call_id, content: m.content || '' });
    } else if (m.role === 'assistant' && m.tool_calls?.length) {
      out.push({
        role: 'assistant',
        content: m.content || null,
        tool_calls: m.tool_calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args ?? {}) } })),
      });
    } else if (m.images?.length) {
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

export function parseToolArgs(raw) {
  if (raw && typeof raw === 'object') return raw;
  try {
    const v = JSON.parse(raw || '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : { __invalid_json: String(raw) };
  } catch {
    return { __invalid_json: String(raw) };
  }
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

  async *streamChat({ provider, model, messages, system, signal, maxTokens, temperature, tools, reasoningEffort }) {
    const body = {
      model: model.model_identifier,
      messages: toWire(messages, system),
      stream: true,
      stream_options: { include_usage: true },
    };
    if (maxTokens) body.max_tokens = maxTokens;
    if (temperature != null) body.temperature = temperature;
    if (reasoningEffort) body.reasoning_effort = reasoningEffort;
    if (tools?.length) {
      body.tools = tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));
    }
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
      const msg = j.choices?.[0]?.message || {};
      if (msg.content) yield { type: 'text', text: msg.content };
      for (const [i, c] of (msg.tool_calls || []).entries()) {
        yield { type: 'tool_call', id: c.id || 'call_' + i, name: c.function?.name, args: parseToolArgs(c.function?.arguments) };
      }
      if (j.usage) yield { type: 'usage', usage: j.usage };
      yield { type: 'done', stopReason: j.choices?.[0]?.finish_reason || null };
      return;
    }
    let stopReason = null;
    const calls = [];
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
      // Reasoning models stream their thinking separately (field name varies by provider).
      const thought = choice?.delta?.reasoning_content ?? choice?.delta?.reasoning;
      if (typeof thought === 'string' && thought) yield { type: 'reasoning', text: thought };
      // Tool calls arrive in fragments keyed by index; arguments are concatenated JSON.
      for (const tc of choice?.delta?.tool_calls || []) {
        const i = tc.index ?? calls.length;
        const acc = calls[i] || (calls[i] = { id: '', name: '', args: '' });
        if (tc.id) acc.id = tc.id;
        if (tc.function?.name) acc.name += tc.function.name;
        if (tc.function?.arguments) acc.args += tc.function.arguments;
        if (acc.name) yield { type: 'tool_progress', name: acc.name, chars: acc.args.length };
      }
      if (choice?.finish_reason) stopReason = choice.finish_reason;
      if (j.usage) yield { type: 'usage', usage: j.usage };
    }
    for (const [i, c] of calls.entries()) {
      if (c?.name) yield { type: 'tool_call', id: c.id || 'call_' + i, name: c.name, args: parseToolArgs(c.args) };
    }
    yield { type: 'done', stopReason };
  },
};
