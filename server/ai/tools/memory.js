// Long-term memory: short facts the user (or the agent with the user's
// consent setting) saved. Retrieval is keyword ranking, no embeddings.
import { db } from '../../db/index.js';
import { uuid } from '../../lib/crypto.js';
import { tr } from '../../lib/i18n.js';
import { registerTool } from './registry.js';

export const MEMORY_CATEGORIES = ['general', 'preference', 'personal', 'work', 'project', 'instruction'];
const STOP = new Set(('the and for with that this you your are was were have has had not but from they them what when where which who how why can could would should will into about there their then than also just only very more most some such each other over under again once here all any both few own same too out off our ours yourself ich und der die das ein eine ist nicht mit für auf den dem des von zu im in es sie er wir ihr du mein meine dein deine wie was wer wo'.split(' ')));

export function keywords(text) {
  return [...new Set(String(text || '').toLowerCase().normalize('NFKC').split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 3 && !STOP.has(w)))].slice(0, 40);
}

export function scoreMemory(content, words) {
  const hay = String(content).toLowerCase();
  let score = 0;
  for (const w of words) {
    if (hay.includes(w)) score += 1 + Math.min(w.length, 12) / 12;
  }
  return score;
}

// Top-K memories for a query: keyword matches first, then the most recent
// entries to fill the remaining slots.
export async function relevantMemories(userId, query, { projectId = null, k = 6 } = {}) {
  const rows = await db().all(
    `SELECT id, scope, project_id, category, content, updated_at FROM memories
     WHERE user_id = ? AND (scope = 'user' OR project_id = ?) ORDER BY updated_at DESC LIMIT 500`,
    [userId, projectId || ''],
  );
  const words = keywords(query);
  const scored = rows.map((m) => ({ ...m, score: scoreMemory(m.content, words) }));
  const hits = scored.filter((m) => m.score > 0).sort((a, b) => b.score - a.score || b.updated_at - a.updated_at).slice(0, k);
  for (const m of scored) {
    if (hits.length >= k) break;
    if (!hits.includes(m)) hits.push(m);
  }
  return hits;
}

export async function createMemory(userId, { content, category = 'general', scope = 'user', projectId = null, sourceConversationId = null }) {
  const ts = Date.now();
  const id = uuid();
  await db().run(
    `INSERT INTO memories (id, user_id, scope, project_id, category, content, source_conversation_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, userId, scope, scope === 'project' ? projectId : null, MEMORY_CATEGORIES.includes(category) ? category : 'general',
      String(content).trim().slice(0, 2000), sourceConversationId, ts, ts],
  );
  return db().get('SELECT * FROM memories WHERE id = ?', [id]);
}

const memoryOn = (ctx) => Boolean(ctx.userSettings?.memory_enabled);

registerTool({
  name: 'remember',
  label: 'Save memory',
  description: 'Save a short, durable fact about the user or their work to long-term memory (only when the user asks you to remember something or states a lasting preference). Never store secrets, passwords or keys.',
  input_schema: {
    type: 'object',
    properties: {
      content: { type: 'string', description: 'The fact to remember, one sentence', maxLength: 2000 },
      category: { type: 'string', enum: MEMORY_CATEGORIES, description: 'Category' },
      scope: { type: 'string', enum: ['user', 'project'], description: 'Whole account or only the current project' },
    },
    required: ['content'],
  },
  available: memoryOn,
  handler: async ({ content, category, scope = 'user' }, ctx) => {
    if (/(api[_-]?key|password|passwort|secret|token)\s*[:=]/i.test(content) || /\bsk-[A-Za-z0-9]{12,}/.test(content)) {
      return tr('Not saved: memories must not contain secrets such as passwords or API keys.');
    }
    const projectScope = scope === 'project' && ctx.conversation?.project_id;
    const m = await createMemory(ctx.user.id, {
      content, category, scope: projectScope ? 'project' : 'user', projectId: ctx.conversation?.project_id, sourceConversationId: ctx.conversation?.id,
    });
    return tr('Saved to memory ({category}): {content}', { category: m.category, content: m.content });
  },
});

registerTool({
  name: 'search_memory',
  label: 'Search memory',
  description: 'Search the user\'s saved long-term memories by keywords.',
  input_schema: { type: 'object', properties: { query: { type: 'string', description: 'Keywords' } }, required: ['query'] },
  available: memoryOn,
  handler: async ({ query }, ctx) => {
    const words = keywords(query);
    const rows = await relevantMemories(ctx.user.id, query, { projectId: ctx.conversation?.project_id, k: 10 });
    const hits = rows.filter((m) => scoreMemory(m.content, words) > 0);
    return hits.length ? hits.map((m) => `- [${m.category}] ${m.content}`).join('\n') : tr('No saved memories match "{query}".', { query });
  },
});
