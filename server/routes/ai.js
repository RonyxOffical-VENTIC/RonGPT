// AI actions for documents and tables. They call the configured provider for
// real; when none is configured the client receives AI_NOT_CONFIGURED.
import { Router } from 'express';
import { ah, badRequest } from '../lib/http.js';
import { validate, v } from '../lib/validate.js';
import { requireAuth } from '../middleware/auth.js';
import { resolveModel, streamCompletion } from '../ai/registry.js';
import { getUserSettings } from '../lib/settings.js';
import { db } from '../db/index.js';
import { tr } from '../lib/i18n.js';

const DOC_TASKS = {
  rewrite: 'Rewrite the following text, preserving its meaning while improving clarity and flow.',
  summarize: 'Summarize the following text concisely, keeping the key points.',
  expand: 'Expand the following text with more detail, examples and explanation while keeping its tone.',
  shorten: 'Shorten the following text substantially while keeping the essential meaning.',
  improve: 'Improve the writing of the following text: grammar, word choice, structure and readability.',
  translate: 'Translate the following text into {language}. Preserve formatting.',
  explain: 'Explain the following text in clear, simple terms.',
  continue: 'Continue writing the following text naturally, matching its style. Return only the continuation.',
};

const TABLE_TASKS = {
  analyze: 'Analyze the following dataset (CSV). Describe its structure, data quality issues and notable patterns.',
  summarize: 'Summarize the following dataset (CSV) in a few clear paragraphs and a short bullet list of key figures.',
  insights: 'Derive actionable insights from the following dataset (CSV). Be specific and cite values.',
  trends: 'Identify and explain trends, correlations and outliers in the following dataset (CSV).',
  transform: 'Transform the following dataset (CSV) according to this instruction: {instruction}\nReturn ONLY the resulting CSV inside a single ```csv code block, with a header row.',
};

export function aiRouter() {
  const r = Router();
  r.use(requireAuth);

  r.get('/status', ah(async (req, res) => {
    const row = await db().get(
      'SELECT COUNT(*) AS n FROM ai_models m JOIN ai_providers p ON p.id = m.provider_id WHERE m.available = 1 AND p.enabled = 1',
    );
    res.json({ configured: Number(row?.n) > 0 });
  }));

  r.post('/task', ah(async (req, res) => {
    const input = validate(req.body, {
      scope: v.oneOf(['document', 'table'], { required: true }),
      task: v.string({ required: true, max: 40 }),
      text: v.text({ required: true, max: 300_000 }),
      instruction: v.string({ max: 2000 }),
      language: v.string({ max: 60 }),
      model_id: v.nullableId(),
    });
    const perm = input.scope === 'document' ? 'documents.use' : 'tables.use';
    if (!req.user.permissions.includes(perm) || !req.user.permissions.includes('chat.use')) throw badRequest(tr('AI actions are not available for your role.'));
    const template = (input.scope === 'document' ? DOC_TASKS : TABLE_TASKS)[input.task];
    if (!template) throw badRequest(tr('Unknown AI action.'));
    if (input.task === 'transform' && !input.instruction) throw badRequest(tr('Describe the transformation.'));
    const us = await getUserSettings(req.user.id);
    const resolved = await resolveModel(input.model_id, us.default_model_id);
    const prompt = template.replace('{language}', input.language || 'English').replace('{instruction}', input.instruction || '');
    const system = 'You are a precise writing and data assistant inside RonGPT. Return only the requested output without preamble.';

    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.flushHeaders?.();
    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) controller.abort();
    });
    try {
      for await (const evt of streamCompletion({
        resolved, system, signal: controller.signal,
        messages: [{ role: 'user', content: `${prompt}\n\n---\n${input.text}` }],
      })) {
        if (evt.type === 'text') res.write(JSON.stringify({ type: 'delta', text: evt.text }) + '\n');
      }
      res.write(JSON.stringify({ type: 'done', model: resolved.model.name }) + '\n');
    } catch (err) {
      if (!controller.signal.aborted) res.write(JSON.stringify({ type: 'error', error: err.message }) + '\n');
    }
    res.end();
  }));

  return r;
}
