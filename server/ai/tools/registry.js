// Tool registry for the RonGPT agent. A tool declares its JSON input schema,
// the permission it needs, its risk level and a timeout. Permissions,
// availability and approval are enforced here and in the agent loop — never
// by the model.
import { tr } from '../../lib/i18n.js';

const TOOLS = new Map();
const MAX_OUTPUT = 30_000;

// def: { id, name, description, input_schema, permission, risk: 'safe'|'approval',
//        timeout_ms, handler(args, ctx), available?(ctx), needsApproval?(args, ctx), label }
export function registerTool(def) {
  for (const k of ['name', 'description', 'input_schema', 'handler']) {
    if (!def[k]) throw new Error(`Tool definition is missing "${k}"`);
  }
  if (!/^[a-z][a-z0-9_]{1,63}$/.test(def.name)) throw new Error(`Invalid tool name "${def.name}"`);
  TOOLS.set(def.name, { id: def.name, risk: 'safe', timeout_ms: 30_000, ...def });
}

export function getTool(name) {
  return TOOLS.get(name) || null;
}

export function listTools() {
  return [...TOOLS.values()];
}

// Tools the given context may use: permission held by the user's role and the
// tool's own availability check (settings, workspace binding, …).
export async function availableTools(ctx) {
  const out = [];
  for (const tool of TOOLS.values()) {
    if (tool.permission && !ctx.user.permissions.includes(tool.permission)) continue;
    try {
      if (tool.available && !(await tool.available(ctx))) continue;
    } catch {
      continue;
    }
    out.push(tool);
  }
  return out;
}

export function toolSpecs(tools) {
  return tools.map((t) => ({ name: t.name, description: t.description, parameters: t.input_schema }));
}

export async function requiresApproval(tool, args, ctx) {
  if (tool.needsApproval) return Boolean(await tool.needsApproval(args, ctx));
  return tool.risk === 'approval';
}

const TYPE_CHECK = {
  string: (x) => typeof x === 'string',
  integer: (x) => Number.isInteger(x),
  number: (x) => typeof x === 'number' && Number.isFinite(x),
  boolean: (x) => typeof x === 'boolean',
  array: (x) => Array.isArray(x),
  object: (x) => x !== null && typeof x === 'object' && !Array.isArray(x),
};

// Validates arguments against the subset of JSON Schema the tools use.
export function validateArgs(schema, args) {
  if (!TYPE_CHECK.object(args)) return tr('Tool arguments must be a JSON object.');
  if (args.__invalid_json !== undefined) return tr('Tool arguments were not valid JSON.');
  for (const key of schema.required || []) {
    if (args[key] === undefined || args[key] === null) return tr('Missing required argument "{key}".', { key });
  }
  for (const [key, value] of Object.entries(args)) {
    const prop = schema.properties?.[key];
    if (!prop) {
      if (schema.additionalProperties === false) return tr('Unknown argument "{key}".', { key });
      continue;
    }
    if (value === undefined || value === null) continue;
    if (prop.type && TYPE_CHECK[prop.type] && !TYPE_CHECK[prop.type](value)) {
      return tr('Argument "{key}" must be of type {type}.', { key, type: prop.type });
    }
    if (prop.enum && !prop.enum.includes(value)) return tr('Argument "{key}" has an unsupported value.', { key });
    if (prop.maxLength && typeof value === 'string' && value.length > prop.maxLength) {
      return tr('Argument "{key}" is too long.', { key });
    }
  }
  return null;
}

function stringify(result) {
  if (result == null) return '';
  return typeof result === 'string' ? result : JSON.stringify(result, null, 2);
}

export function truncate(text, max = MAX_OUTPUT) {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n… [${tr('output truncated: {removed} more characters', { removed: text.length - max })}]`;
}

// Runs a tool with argument validation, a timeout and error capture. The
// result is always a string the model can read.
export async function executeTool(tool, args, ctx) {
  const problem = validateArgs(tool.input_schema, args);
  if (problem) return { ok: false, output: problem };
  const timeout = AbortSignal.timeout(tool.timeout_ms);
  const signal = ctx.signal ? AbortSignal.any([ctx.signal, timeout]) : timeout;
  const started = Date.now();
  try {
    const aborted = new Promise((_, reject) => {
      if (signal.aborted) reject(signal.reason);
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
    const result = await Promise.race([Promise.resolve().then(() => tool.handler(args, { ...ctx, signal })), aborted]);
    return { ok: true, output: truncate(stringify(result)), ms: Date.now() - started };
  } catch (err) {
    const timedOut = timeout.aborted && !ctx.signal?.aborted;
    const message = timedOut
      ? tr('The tool did not finish within {seconds} seconds.', { seconds: Math.round(tool.timeout_ms / 1000) })
      : err?.message || String(err);
    return { ok: false, output: truncate(message), ms: Date.now() - started };
  }
}
