// Adapter for the Anthropic Messages API protocol.
import { readSse, errorFromResponse } from '../sse.js';
import { tr } from '../../lib/i18n.js';
import { parseToolArgs } from './openai.js';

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

// Tool results become user turns with tool_result blocks; consecutive turns of
// the same role are merged because the protocol requires alternation.
function toWire(messages) {
  const out = [];
  const push = (role, blocks) => {
    const prev = out[out.length - 1];
    if (prev && prev.role === role) prev.content.push(...blocks);
    else out.push({ role, content: blocks });
  };
  for (const m of messages) {
    if (m.role === 'tool') {
      push('user', [{ type: 'tool_result', tool_use_id: m.tool_call_id, content: m.content || ' ' }]);
    } else if (m.role === 'assistant' && m.tool_calls?.length) {
      push('assistant', [
        ...(m.content ? [{ type: 'text', text: m.content }] : []),
        ...m.tool_calls.map((c) => ({ type: 'tool_use', id: c.id, name: c.name, input: c.args ?? {} })),
      ]);
    } else {
      push(m.role, [
        ...(m.images || []).map((img) => ({ type: 'image', source: { type: 'base64', media_type: img.mime, data: img.base64 } })),
        { type: 'text', text: m.content || ' ' },
      ]);
    }
  }
  return out;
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

  async *streamChat({ provider, model, messages, system, signal, maxTokens, temperature, tools }) {
    const body = {
      model: model.model_identifier,
      max_tokens: maxTokens || Number(provider.config.default_max_tokens) || 4096,
      messages: toWire(messages),
      stream: true,
    };
    if (system) body.system = system;
    if (temperature != null) body.temperature = temperature;
    if (tools?.length) body.tools = tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }));
    const timeout = AbortSignal.timeout(Number(provider.config.timeout_ms) || 120000);
    const res = await fetch(model.endpoint || `${base(provider)}/v1/messages`, {
      method: 'POST', headers: headers(provider), body: JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!res.ok) throw await errorFromResponse(res);
    let stopReason = null;
    const usage = {};
    const blocks = new Map();
    for await (const evt of readSse(res, signal)) {
      let j;
      try {
        j = JSON.parse(evt.data);
      } catch {
        continue;
      }
      if (j.type === 'content_block_delta' && j.delta?.type === 'text_delta') yield { type: 'text', text: j.delta.text };
      else if (j.type === 'content_block_delta' && j.delta?.type === 'thinking_delta') yield { type: 'reasoning', text: j.delta.thinking || '' };
      else if (j.type === 'content_block_start' && j.content_block?.type === 'tool_use') {
        blocks.set(j.index, { id: j.content_block.id, name: j.content_block.name, json: '' });
      } else if (j.type === 'content_block_delta' && j.delta?.type === 'input_json_delta') {
        const b = blocks.get(j.index);
        if (b) {
          b.json += j.delta.partial_json || '';
          yield { type: 'tool_progress', name: b.name, chars: b.json.length };
        }
      } else if (j.type === 'content_block_stop' && blocks.has(j.index)) {
        const b = blocks.get(j.index);
        blocks.delete(j.index);
        yield { type: 'tool_call', id: b.id, name: b.name, args: parseToolArgs(b.json || '{}') };
      }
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
