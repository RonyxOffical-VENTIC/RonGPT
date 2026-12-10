// Tools for RonGPT's own data: tables, documents and artifacts, plus the plan
// tool that drives the live progress view in the chat. They act as the
// signed-in user, honor the conversation's project and need the same role
// permission as the matching page.
import { db } from '../../db/index.js';
import { uuid } from '../../lib/crypto.js';
import { parseJson } from '../../lib/http.js';
import { tr } from '../../lib/i18n.js';
import { markdownToHtml, htmlToPlain } from '../../lib/markdown.js';
import { cleanColumns, cleanRows } from '../../routes/workspace.js';
import { registerTool } from './registry.js';

const S = (description, extra = {}) => ({ type: 'string', description, ...extra });
const MAX_LIST = 50;
const COLUMN_TYPES = ['text', 'number', 'date', 'boolean'];
const ARTIFACT_TYPES = ['html', 'react', 'svg', 'markdown', 'code'];

const fail = (msg) => {
  throw new Error(msg);
};
const projectOf = (ctx) => ctx.conversation?.project_id || null;
const countWords = (t) => (String(t || '').trim().match(/\S+/g) || []).length;
const link = (kind, id) => `/${kind}/${id}`;

// ---------------------------------------------------------------- tables
async function ownTable(ctx, id) {
  const t = await db().get('SELECT * FROM data_tables WHERE id = ? AND user_id = ?', [String(id || ''), ctx.user.id]);
  if (!t) fail(tr('Table not found.'));
  const data = await db().get('SELECT rows_json FROM table_data WHERE table_id = ?', [t.id]);
  return { t, columns: parseJson(t.columns_json, []), rows: parseJson(data?.rows_json, []) };
}

// Column given as id, name (case-insensitive) or 1-based position.
function findColumn(columns, ref) {
  const s = String(ref ?? '').trim();
  const byId = columns.find((c) => c.id === s);
  if (byId) return byId;
  const byName = columns.find((c) => c.name.toLowerCase() === s.toLowerCase());
  if (byName) return byName;
  if (/^\d+$/.test(s) && columns[Number(s) - 1]) return columns[Number(s) - 1];
  return fail(tr('Column "{name}" not found. Existing columns: {list}.', { name: s, list: columns.map((c) => c.name).join(', ') }));
}

// A row may be an array (values in column order) or an object keyed by column name.
function toRow(columns, row) {
  const out = {};
  if (Array.isArray(row)) columns.forEach((c, i) => { out[c.id] = row[i]; });
  else if (row && typeof row === 'object') {
    for (const [k, val] of Object.entries(row)) {
      const col = columns.find((c) => c.id === k || c.name.toLowerCase() === k.toLowerCase());
      if (col) out[col.id] = val;
    }
  }
  return out;
}

async function saveRows(t, columns, rows) {
  const clean = cleanRows(rows, columns);
  const ts = Date.now();
  await db().transaction(async (tx) => {
    await tx.run('UPDATE table_data SET rows_json = ?, updated_at = ? WHERE table_id = ?', [JSON.stringify(clean), ts, t.id]);
    await tx.run('UPDATE data_tables SET columns_json = ?, row_count = ?, updated_at = ? WHERE id = ?', [JSON.stringify(columns), clean.length, ts, t.id]);
  });
  return clean;
}

function renderTable(columns, rows, start = 0) {
  const head = ['#', ...columns.map((c) => c.name)].join(' | ');
  const body = rows.map((r, i) => [start + i + 1, ...columns.map((c) => String(r[c.id] ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' '))].join(' | '));
  return [head, ...body].join('\n');
}

const COLUMNS_SCHEMA = {
  type: 'array',
  description: `Columns in order. Each item: {"name": "Price", "type": "${COLUMN_TYPES.join('|')}"}. A plain string is also accepted and means a text column.`,
  items: { type: 'object' },
};
const ROWS_SCHEMA = {
  type: 'array',
  description: 'Rows. Each row is either an array of values in column order (["Apples", 3, "2025-01-31", true]) or an object keyed by column name ({"Name": "Apples", "Qty": 3}). Numbers: plain digits with "." as decimal separator. Dates: ISO "YYYY-MM-DD". Booleans: true/false.',
  items: { type: ['array', 'object'] },
};

registerTool({
  name: 'list_tables',
  label: 'List tables',
  description: 'List the user\'s data tables (spreadsheets) with id, name, columns and row count. Use this to find a table before reading or changing it.',
  input_schema: { type: 'object', properties: { query: S('Only tables whose name contains this text') } },
  permission: 'tables.use',
  handler: async ({ query }, ctx) => {
    const params = [ctx.user.id];
    let where = 'user_id = ?';
    if (query) {
      where += ' AND LOWER(name) LIKE ?';
      params.push(`%${String(query).toLowerCase().slice(0, 100)}%`);
    }
    const rows = await db().all(`SELECT id, name, description, columns_json, row_count FROM data_tables WHERE ${where} ORDER BY updated_at DESC LIMIT ${MAX_LIST}`, params);
    if (!rows.length) return tr('No tables found.');
    return rows.map((r) => `${r.id} · ${r.name} · ${r.row_count} rows · columns: ${parseJson(r.columns_json, []).map((c) => `${c.name} (${c.type})`).join(', ')}`).join('\n');
  },
});

registerTool({
  name: 'create_table',
  label: 'Create table',
  description: 'Create a new data table (spreadsheet) with typed columns and rows in the Tables area. Use it whenever the user asks for a table, list, overview, plan, budget, schedule, comparison or any structured data they may want to edit. Prefer a real table over a Markdown table in the chat when the data is meant to be kept. Returns the table id and link.',
  input_schema: {
    type: 'object',
    properties: { name: S('Table name', { maxLength: 200 }), description: S('Short description', { maxLength: 2000 }), columns: COLUMNS_SCHEMA, rows: ROWS_SCHEMA },
    required: ['name', 'columns'],
  },
  permission: 'tables.use',
  handler: async ({ name, description, columns, rows }, ctx) => {
    if (!Array.isArray(columns) || !columns.length) fail(tr('A table needs at least one column.'));
    const cols = cleanColumns(columns.map((c) => (typeof c === 'string' ? { name: c, type: 'text' } : c)));
    const data = cleanRows((rows || []).map((r) => toRow(cols, r)), cols);
    const id = uuid();
    const ts = Date.now();
    await db().transaction(async (tx) => {
      await tx.run(
        'INSERT INTO data_tables (id, user_id, project_id, name, description, columns_json, row_count, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [id, ctx.user.id, projectOf(ctx), String(name).slice(0, 200), description || '', JSON.stringify(cols), data.length, ts, ts],
      );
      await tx.run('INSERT INTO table_data (table_id, rows_json, updated_at) VALUES (?, ?, ?)', [id, JSON.stringify(data), ts]);
    });
    return tr('Created table "{name}" with {cols} columns and {rows} rows.', { name, cols: cols.length, rows: data.length }) + `\nid: ${id}\nOpen: ${link('tables', id)}`;
  },
});

registerTool({
  name: 'read_table',
  label: 'Read table',
  description: 'Read the columns and rows of a data table. Row numbers (#) start at 1 and are what update_table_cells and delete_table_rows use.',
  input_schema: {
    type: 'object',
    properties: { id: S('Table id from list_tables'), offset: { type: 'integer', description: 'Rows to skip (default 0)' }, limit: { type: 'integer', description: 'Max rows (default 100, max 500)' } },
    required: ['id'],
  },
  permission: 'tables.use',
  handler: async ({ id, offset = 0, limit = 100 }, ctx) => {
    const { t, columns, rows } = await ownTable(ctx, id);
    const start = Math.max(0, offset);
    const slice = rows.slice(start, start + Math.min(500, Math.max(1, limit)));
    return `${t.name} (${rows.length} rows)\ncolumns: ${columns.map((c) => `${c.name} (${c.type})`).join(', ')}\n\n${renderTable(columns, slice, start)}${start + slice.length < rows.length ? `\n… ${rows.length - start - slice.length} more rows` : ''}`;
  },
});

registerTool({
  name: 'add_table_rows',
  label: 'Add table rows',
  description: 'Append rows to an existing table.',
  input_schema: { type: 'object', properties: { id: S('Table id'), rows: ROWS_SCHEMA }, required: ['id', 'rows'] },
  permission: 'tables.use',
  handler: async ({ id, rows }, ctx) => {
    const { t, columns, rows: existing } = await ownTable(ctx, id);
    const next = [...existing, ...rows.map((r) => toRow(columns, r))];
    await saveRows(t, columns, next);
    return tr('Added {count} rows to "{name}" (now {total}).', { count: rows.length, name: t.name, total: next.length }) + `\nOpen: ${link('tables', t.id)}`;
  },
});

registerTool({
  name: 'update_table_cells',
  label: 'Update table cells',
  description: 'Change individual cells. Each update names a row number (starting at 1, as shown by read_table), a column (name, id or position) and the new value.',
  input_schema: {
    type: 'object',
    properties: {
      id: S('Table id'),
      updates: { type: 'array', description: 'List of {"row": 2, "column": "Price", "value": 9.5}', items: { type: 'object' } },
    },
    required: ['id', 'updates'],
  },
  permission: 'tables.use',
  handler: async ({ id, updates }, ctx) => {
    const { t, columns, rows } = await ownTable(ctx, id);
    for (const u of updates) {
      const row = rows[Number(u?.row) - 1];
      if (!row) fail(tr('Row {row} does not exist (the table has {total} rows).', { row: u?.row, total: rows.length }));
      row[findColumn(columns, u.column).id] = u.value;
    }
    await saveRows(t, columns, rows);
    return tr('Updated {count} cells in "{name}".', { count: updates.length, name: t.name });
  },
});

registerTool({
  name: 'edit_table_structure',
  label: 'Edit table structure',
  description: 'Rename the table, add columns, rename columns or change a column type. Existing data is kept.',
  input_schema: {
    type: 'object',
    properties: {
      id: S('Table id'), name: S('New table name'),
      add_columns: { ...COLUMNS_SCHEMA, description: 'Columns to append: [{"name": "Status", "type": "text"}]' },
      rename_columns: { type: 'array', description: 'List of {"column": "Old name", "name": "New name"}', items: { type: 'object' } },
      set_column_types: { type: 'array', description: 'List of {"column": "Price", "type": "number"}', items: { type: 'object' } },
    },
    required: ['id'],
  },
  permission: 'tables.use',
  handler: async ({ id, name, add_columns: add, rename_columns: renames, set_column_types: types }, ctx) => {
    const { t, columns, rows } = await ownTable(ctx, id);
    for (const r of renames || []) findColumn(columns, r.column).name = String(r.name).slice(0, 120);
    for (const c of types || []) {
      if (!COLUMN_TYPES.includes(c.type)) fail(tr('Unknown column type "{type}".', { type: c.type }));
      findColumn(columns, c.column).type = c.type;
    }
    const merged = [...columns, ...cleanColumns((add || []).map((c) => (typeof c === 'string' ? { name: c, type: 'text' } : c)))];
    await saveRows(t, merged, rows);
    if (name) await db().run('UPDATE data_tables SET name = ? WHERE id = ?', [String(name).slice(0, 200), t.id]);
    return tr('Table "{name}" updated ({cols} columns).', { name: name || t.name, cols: merged.length });
  },
});

registerTool({
  name: 'delete_table_rows',
  label: 'Delete table rows',
  description: 'Delete rows by row number (starting at 1). Requires the user\'s approval.',
  input_schema: { type: 'object', properties: { id: S('Table id'), rows: { type: 'array', description: 'Row numbers to delete', items: { type: 'integer' } } }, required: ['id', 'rows'] },
  permission: 'tables.use',
  risk: 'approval',
  handler: async ({ id, rows: numbers }, ctx) => {
    const { t, columns, rows } = await ownTable(ctx, id);
    const drop = new Set(numbers.map((n) => Number(n) - 1));
    const next = rows.filter((_, i) => !drop.has(i));
    await saveRows(t, columns, next);
    return tr('Deleted {count} rows from "{name}" ({total} left).', { count: rows.length - next.length, name: t.name, total: next.length });
  },
});

// ---------------------------------------------------------------- documents
async function ownDocument(ctx, id) {
  const d = await db().get('SELECT * FROM documents WHERE id = ? AND user_id = ?', [String(id || ''), ctx.user.id]);
  if (!d) fail(tr('Document not found.'));
  return d;
}

registerTool({
  name: 'list_documents',
  label: 'List documents',
  description: 'List the user\'s documents (title, id, word count).',
  input_schema: { type: 'object', properties: { query: S('Only documents whose title or text contains this') } },
  permission: 'documents.use',
  handler: async ({ query }, ctx) => {
    const params = [ctx.user.id];
    let where = 'user_id = ?';
    if (query) {
      const s = `%${String(query).toLowerCase().slice(0, 100)}%`;
      where += ' AND (LOWER(title) LIKE ? OR LOWER(plain_text) LIKE ?)';
      params.push(s, s);
    }
    const rows = await db().all(`SELECT id, title, word_count FROM documents WHERE ${where} ORDER BY updated_at DESC LIMIT ${MAX_LIST}`, params);
    return rows.length ? rows.map((d) => `${d.id} · ${d.title} · ${d.word_count} words`).join('\n') : tr('No documents found.');
  },
});

registerTool({
  name: 'create_document',
  label: 'Create document',
  description: 'Create a rich-text document in the Documents area. Write the content as Markdown: # headings, **bold**, *italic*, lists (- and 1.), task lists (- [ ]), > quotes, ``` code blocks, links, horizontal rules and pipe tables (| a | b |). Use it for letters, reports, notes, plans, articles, README-style texts and anything the user wants to keep and edit. Returns the document id and link.',
  input_schema: { type: 'object', properties: { title: S('Document title', { maxLength: 200 }), markdown: S('Full document content as Markdown') }, required: ['title', 'markdown'] },
  permission: 'documents.use',
  handler: async ({ title, markdown }, ctx) => {
    const html = markdownToHtml(markdown);
    const plain = htmlToPlain(html);
    const id = uuid();
    const ts = Date.now();
    await db().run(
      'INSERT INTO documents (id, user_id, project_id, title, content, plain_text, word_count, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [id, ctx.user.id, projectOf(ctx), String(title).slice(0, 200), html, plain, countWords(plain), ts, ts],
    );
    return tr('Created document "{title}" ({words} words).', { title, words: countWords(plain) }) + `\nid: ${id}\nOpen: ${link('documents', id)}`;
  },
});

registerTool({
  name: 'read_document',
  label: 'Read document',
  description: 'Read the text of a document.',
  input_schema: { type: 'object', properties: { id: S('Document id from list_documents') }, required: ['id'] },
  permission: 'documents.use',
  handler: async ({ id }, ctx) => {
    const d = await ownDocument(ctx, id);
    return `# ${d.title}\n\n${d.plain_text || ''}`;
  },
});

registerTool({
  name: 'update_document',
  label: 'Update document',
  description: 'Change a document. mode "append" adds Markdown at the end, "replace" overwrites the whole content (read the document first and keep what should stay). Optionally rename it.',
  input_schema: {
    type: 'object',
    properties: { id: S('Document id'), markdown: S('Markdown to append or the new full content'), mode: S('append or replace (default append)', { enum: ['append', 'replace'] }), title: S('New title', { maxLength: 200 }) },
    required: ['id'],
  },
  permission: 'documents.use',
  handler: async ({ id, markdown, mode = 'append', title }, ctx) => {
    const d = await ownDocument(ctx, id);
    let content = d.content || '';
    if (markdown) {
      const html = markdownToHtml(markdown);
      content = mode === 'replace' ? html : content + html;
    }
    const plain = markdown ? htmlToPlain(content) : d.plain_text;
    await db().run('UPDATE documents SET title = ?, content = ?, plain_text = ?, word_count = ?, updated_at = ? WHERE id = ?',
      [title ? String(title).slice(0, 200) : d.title, content, plain, countWords(plain), Date.now(), d.id]);
    return tr('Updated document "{title}".', { title: title || d.title }) + `\nOpen: ${link('documents', d.id)}`;
  },
});

// ---------------------------------------------------------------- artifacts
async function ownArtifact(ctx, id) {
  const a = await db().get('SELECT * FROM artifacts WHERE id = ? AND user_id = ?', [String(id || ''), ctx.user.id]);
  if (!a) fail(tr('Artifact not found.'));
  return a;
}

registerTool({
  name: 'list_artifacts',
  label: 'List artifacts',
  description: 'List the user\'s saved artifacts (apps, pages, graphics, code).',
  input_schema: { type: 'object', properties: { query: S('Only artifacts whose title contains this') } },
  permission: 'artifacts.use',
  handler: async ({ query }, ctx) => {
    const params = [ctx.user.id];
    let where = 'user_id = ?';
    if (query) {
      where += ' AND LOWER(title) LIKE ?';
      params.push(`%${String(query).toLowerCase().slice(0, 100)}%`);
    }
    const rows = await db().all(`SELECT id, title, type, current_version FROM artifacts WHERE ${where} ORDER BY updated_at DESC LIMIT ${MAX_LIST}`, params);
    return rows.length ? rows.map((a) => `${a.id} · ${a.title} · ${a.type} · v${a.current_version}`).join('\n') : tr('No artifacts found.');
  },
});

registerTool({
  name: 'create_artifact',
  label: 'Create artifact',
  description: `Create an artifact the user can preview live and edit: a complete interactive page or app. type "html" = one self-contained HTML file (inline CSS and JS, no build step, no external network needed); "react" = a single React component (export default, hooks allowed, no imports needed); "svg" = a graphic; "markdown" = formatted text; "code" = any other source file (set language). Always deliver complete, working content, never placeholders. Returns the artifact id and link.`,
  input_schema: {
    type: 'object',
    properties: { title: S('Title', { maxLength: 200 }), type: S('Artifact type', { enum: ARTIFACT_TYPES }), content: S('Complete source'), language: S('Language for type "code", e.g. python') },
    required: ['title', 'type', 'content'],
  },
  permission: 'artifacts.use',
  handler: async ({ title, type, content, language }, ctx) => {
    const id = uuid();
    const ts = Date.now();
    await db().transaction(async (tx) => {
      await tx.run(
        `INSERT INTO artifacts (id, user_id, project_id, conversation_id, message_id, title, type, language, content, current_version, created_at, updated_at)
         VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, 1, ?, ?)`,
        [id, ctx.user.id, projectOf(ctx), ctx.conversation?.id || null, String(title).slice(0, 200), type, language || null, content, ts, ts],
      );
      await tx.run('INSERT INTO artifact_versions (id, artifact_id, version, title, content, note, created_at) VALUES (?, ?, 1, ?, ?, ?, ?)', [uuid(), id, String(title).slice(0, 200), content, 'Created by RonGPT', ts]);
    });
    return tr('Created {type} artifact "{title}".', { type, title }) + `\nid: ${id}\nOpen: ${link('artifacts', id)}`;
  },
});

registerTool({
  name: 'read_artifact',
  label: 'Read artifact',
  description: 'Read the current source of an artifact.',
  input_schema: { type: 'object', properties: { id: S('Artifact id from list_artifacts') }, required: ['id'] },
  permission: 'artifacts.use',
  handler: async ({ id }, ctx) => {
    const a = await ownArtifact(ctx, id);
    return `${a.title} (${a.type}, v${a.current_version})\n\n${a.content}`;
  },
});

registerTool({
  name: 'update_artifact',
  label: 'Update artifact',
  description: 'Save a new version of an artifact with the complete new content (previous versions stay available to the user).',
  input_schema: { type: 'object', properties: { id: S('Artifact id'), content: S('Complete new source'), title: S('New title'), note: S('Short note about what changed', { maxLength: 200 }) }, required: ['id', 'content'] },
  permission: 'artifacts.use',
  handler: async ({ id, content, title, note }, ctx) => {
    const a = await ownArtifact(ctx, id);
    const version = a.current_version + 1;
    const next = title ? String(title).slice(0, 200) : a.title;
    const ts = Date.now();
    await db().transaction(async (tx) => {
      await tx.run('UPDATE artifacts SET title = ?, content = ?, current_version = ?, updated_at = ? WHERE id = ?', [next, content, version, ts, a.id]);
      await tx.run('INSERT INTO artifact_versions (id, artifact_id, version, title, content, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [uuid(), a.id, version, next, content, note || null, ts]);
    });
    return tr('Saved version {version} of "{title}".', { version, title: next }) + `\nOpen: ${link('artifacts', a.id)}`;
  },
});

// ---------------------------------------------------------------- plan
// Stateless: the arguments are the plan. The chat renders the latest call as a
// live checklist, so the user sees what is planned, running and finished.
registerTool({
  name: 'update_plan',
  label: 'Plan',
  description: 'Show the user a live checklist of your plan. For any task with more than two steps, call this first with all steps (the first "in_progress"), and call it again whenever a step starts or finishes, always sending the complete list. Keep step titles short (max 80 characters) and in the user\'s language.',
  input_schema: {
    type: 'object',
    properties: {
      steps: {
        type: 'array',
        description: 'Complete list of steps: [{"title": "Read the data", "status": "pending|in_progress|done"}]',
        items: { type: 'object' },
      },
    },
    required: ['steps'],
  },
  handler: ({ steps }) => {
    const done = steps.filter((s) => s?.status === 'done').length;
    return tr('Plan updated: {done} of {total} steps done.', { done, total: steps.length });
  },
});
