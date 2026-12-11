// Portable schema definition. Each table is described once and rendered to
// dialect-specific DDL. Timestamps are stored as epoch milliseconds (BIGINT),
// booleans as 0/1 integers and JSON as text, so the data model behaves the
// same on SQLite, PostgreSQL and MySQL.

const TYPES = {
  sqlite: { id: 'VARCHAR(64)', str: 'VARCHAR(255)', text: 'TEXT', int: 'INTEGER', big: 'BIGINT', bool: 'INTEGER' },
  postgres: { id: 'VARCHAR(64)', str: 'VARCHAR(255)', text: 'TEXT', int: 'INTEGER', big: 'BIGINT', bool: 'INTEGER' },
  mysql: { id: 'VARCHAR(64)', str: 'VARCHAR(255)', text: 'LONGTEXT', int: 'INT', big: 'BIGINT', bool: 'TINYINT' },
};

// column spec: [type, ...flags] flags: 'pk', 'notnull', 'unique', {default}, {ref:'table', onDelete}
function col(name, type, opts = {}) {
  return { name, type, ...opts };
}

export const TABLES = [
  {
    name: 'roles',
    columns: [
      col('id', 'id', { pk: true }),
      col('name', 'str', { notnull: true }),
      col('description', 'str'),
      col('is_system', 'bool', { notnull: true, default: 0 }),
      col('created_at', 'big', { notnull: true }),
    ],
  },
  {
    name: 'role_permissions',
    columns: [
      col('role_id', 'id', { notnull: true, ref: 'roles', onDelete: 'CASCADE' }),
      col('permission', 'id', { notnull: true }),
    ],
    primaryKey: ['role_id', 'permission'],
  },
  {
    name: 'users',
    columns: [
      col('id', 'id', { pk: true }),
      col('email', 'str', { notnull: true, unique: true }),
      col('name', 'str', { notnull: true }),
      col('password_hash', 'str', { notnull: true }),
      col('role_id', 'id', { notnull: true, ref: 'roles' }),
      col('status', 'id', { notnull: true, default: "'active'" }),
      col('created_at', 'big', { notnull: true }),
      col('updated_at', 'big', { notnull: true }),
      col('last_login_at', 'big'),
      col('password_changed_at', 'big'),
    ],
  },
  {
    name: 'sessions',
    columns: [
      col('id', 'id', { pk: true }),
      col('user_id', 'id', { notnull: true, ref: 'users', onDelete: 'CASCADE' }),
      col('created_at', 'big', { notnull: true }),
      col('expires_at', 'big', { notnull: true }),
      col('last_seen_at', 'big', { notnull: true }),
      col('remember', 'bool', { notnull: true, default: 0 }),
      col('ip', 'str'),
      col('user_agent', 'str'),
    ],
    indexes: [['user_id'], ['expires_at']],
  },
  {
    name: 'password_resets',
    columns: [
      col('id', 'id', { pk: true }),
      col('user_id', 'id', { notnull: true, ref: 'users', onDelete: 'CASCADE' }),
      col('created_by', 'id'),
      col('created_at', 'big', { notnull: true }),
      col('expires_at', 'big', { notnull: true }),
      col('used_at', 'big'),
    ],
    indexes: [['user_id']],
  },
  {
    name: 'user_settings',
    columns: [
      col('user_id', 'id', { pk: true, ref: 'users', onDelete: 'CASCADE' }),
      col('data', 'text'),
      col('updated_at', 'big', { notnull: true }),
    ],
  },
  {
    name: 'app_settings',
    columns: [
      col('setting_key', 'id', { pk: true }),
      col('setting_value', 'text'),
      col('updated_at', 'big', { notnull: true }),
    ],
  },
  {
    name: 'projects',
    columns: [
      col('id', 'id', { pk: true }),
      col('user_id', 'id', { notnull: true, ref: 'users', onDelete: 'CASCADE' }),
      col('name', 'str', { notnull: true }),
      col('description', 'text'),
      col('instructions', 'text'),
      col('archived', 'bool', { notnull: true, default: 0 }),
      col('created_at', 'big', { notnull: true }),
      col('updated_at', 'big', { notnull: true }),
    ],
    indexes: [['user_id']],
  },
  {
    name: 'ai_providers',
    columns: [
      col('id', 'id', { pk: true }),
      col('name', 'str', { notnull: true }),
      col('type', 'id', { notnull: true }),
      col('base_url', 'str'),
      col('api_key_enc', 'text'),
      col('headers_enc', 'text'),
      col('config', 'text'),
      col('enabled', 'bool', { notnull: true, default: 1 }),
      col('is_default', 'bool', { notnull: true, default: 0 }),
      col('status', 'id', { notnull: true, default: "'untested'" }),
      col('status_message', 'text'),
      col('last_tested_at', 'big'),
      col('created_at', 'big', { notnull: true }),
      col('updated_at', 'big', { notnull: true }),
    ],
  },
  {
    name: 'ai_models',
    columns: [
      col('id', 'id', { pk: true }),
      col('provider_id', 'id', { notnull: true, ref: 'ai_providers', onDelete: 'CASCADE' }),
      col('name', 'str', { notnull: true }),
      col('model_identifier', 'str', { notnull: true }),
      col('endpoint', 'str'),
      col('context_window', 'int'),
      col('max_output_tokens', 'int'),
      col('capabilities', 'text'),
      col('config', 'text'),
      col('available', 'bool', { notnull: true, default: 1 }),
      col('is_default', 'bool', { notnull: true, default: 0 }),
      col('sort_order', 'int', { notnull: true, default: 0 }),
      col('status', 'id', { notnull: true, default: "'untested'" }),
      col('status_message', 'text'),
      col('last_tested_at', 'big'),
      col('created_at', 'big', { notnull: true }),
      col('updated_at', 'big', { notnull: true }),
    ],
    indexes: [['provider_id']],
  },
  {
    name: 'conversations',
    columns: [
      col('id', 'id', { pk: true }),
      col('user_id', 'id', { notnull: true, ref: 'users', onDelete: 'CASCADE' }),
      col('project_id', 'id'),
      col('title', 'str', { notnull: true }),
      col('model_id', 'id'),
      col('workspace_id', 'id'),
      col('local_folder', 'text'),
      col('pinned', 'bool', { notnull: true, default: 0 }),
      col('archived', 'bool', { notnull: true, default: 0 }),
      col('created_at', 'big', { notnull: true }),
      col('updated_at', 'big', { notnull: true }),
    ],
    indexes: [['user_id', 'updated_at'], ['project_id']],
  },
  {
    name: 'messages',
    columns: [
      col('id', 'id', { pk: true }),
      col('conversation_id', 'id', { notnull: true, ref: 'conversations', onDelete: 'CASCADE' }),
      col('seq', 'int', { notnull: true }),
      col('role', 'id', { notnull: true }),
      col('content', 'text'),
      col('attachments', 'text'),
      col('model_id', 'id'),
      col('provider_id', 'id'),
      col('status', 'id', { notnull: true, default: "'complete'" }),
      col('error', 'text'),
      col('feedback', 'int', { notnull: true, default: 0 }),
      col('feedback_note', 'text'),
      col('usage', 'text'),
      col('tool_calls', 'text'),
      col('created_at', 'big', { notnull: true }),
      col('updated_at', 'big', { notnull: true }),
    ],
    indexes: [['conversation_id', 'seq']],
  },
  {
    name: 'documents',
    columns: [
      col('id', 'id', { pk: true }),
      col('user_id', 'id', { notnull: true, ref: 'users', onDelete: 'CASCADE' }),
      col('project_id', 'id'),
      col('title', 'str', { notnull: true }),
      col('content', 'text'),
      col('plain_text', 'text'),
      col('word_count', 'int', { notnull: true, default: 0 }),
      col('created_at', 'big', { notnull: true }),
      col('updated_at', 'big', { notnull: true }),
    ],
    indexes: [['user_id', 'updated_at'], ['project_id']],
  },
  {
    name: 'data_tables',
    columns: [
      col('id', 'id', { pk: true }),
      col('user_id', 'id', { notnull: true, ref: 'users', onDelete: 'CASCADE' }),
      col('project_id', 'id'),
      col('name', 'str', { notnull: true }),
      col('description', 'text'),
      col('columns_json', 'text'),
      col('row_count', 'int', { notnull: true, default: 0 }),
      col('created_at', 'big', { notnull: true }),
      col('updated_at', 'big', { notnull: true }),
    ],
    indexes: [['user_id', 'updated_at'], ['project_id']],
  },
  {
    name: 'table_data',
    columns: [
      col('table_id', 'id', { pk: true, ref: 'data_tables', onDelete: 'CASCADE' }),
      col('rows_json', 'text'),
      col('updated_at', 'big', { notnull: true }),
    ],
  },
  {
    name: 'artifacts',
    columns: [
      col('id', 'id', { pk: true }),
      col('user_id', 'id', { notnull: true, ref: 'users', onDelete: 'CASCADE' }),
      col('project_id', 'id'),
      col('conversation_id', 'id'),
      col('message_id', 'id'),
      col('title', 'str', { notnull: true }),
      col('type', 'id', { notnull: true }),
      col('language', 'id'),
      col('content', 'text'),
      col('current_version', 'int', { notnull: true, default: 1 }),
      col('created_at', 'big', { notnull: true }),
      col('updated_at', 'big', { notnull: true }),
    ],
    indexes: [['user_id', 'updated_at'], ['project_id']],
  },
  {
    name: 'artifact_versions',
    columns: [
      col('id', 'id', { pk: true }),
      col('artifact_id', 'id', { notnull: true, ref: 'artifacts', onDelete: 'CASCADE' }),
      col('version', 'int', { notnull: true }),
      col('title', 'str'),
      col('content', 'text'),
      col('note', 'str'),
      col('created_at', 'big', { notnull: true }),
    ],
    indexes: [['artifact_id', 'version']],
  },
  {
    name: 'files',
    columns: [
      col('id', 'id', { pk: true }),
      col('user_id', 'id', { notnull: true, ref: 'users', onDelete: 'CASCADE' }),
      col('project_id', 'id'),
      col('name', 'str', { notnull: true }),
      col('stored_name', 'str', { notnull: true }),
      col('mime', 'str'),
      col('ext', 'id'),
      col('size', 'big', { notnull: true, default: 0 }),
      col('category', 'id', { notnull: true }),
      col('sha256', 'id'),
      col('parse_status', 'id', { notnull: true, default: "'pending'" }),
      col('parse_message', 'text'),
      col('text_content', 'text'),
      col('created_at', 'big', { notnull: true }),
      col('updated_at', 'big', { notnull: true }),
    ],
    indexes: [['user_id', 'created_at'], ['project_id']],
  },
  // ---- Agent platform (migration 003) ----
  {
    name: 'workspaces',
    columns: [
      col('id', 'id', { pk: true }),
      col('user_id', 'id', { notnull: true, ref: 'users', onDelete: 'CASCADE' }),
      col('name', 'str', { notnull: true }),
      col('description', 'text'),
      col('category', 'str'),
      col('created_at', 'big', { notnull: true }),
      col('updated_at', 'big', { notnull: true }),
    ],
    indexes: [['user_id', 'updated_at']],
  },
  {
    name: 'agent_runs',
    columns: [
      col('id', 'id', { pk: true }),
      col('user_id', 'id', { notnull: true, ref: 'users', onDelete: 'CASCADE' }),
      col('conversation_id', 'id', { ref: 'conversations', onDelete: 'CASCADE' }),
      col('message_id', 'id'),
      col('workspace_id', 'id'),
      col('model_id', 'id'),
      col('status', 'id', { notnull: true, default: "'running'" }),
      col('steps', 'int', { notnull: true, default: 0 }),
      col('tool_calls', 'int', { notnull: true, default: 0 }),
      col('tools_used', 'text'),
      col('error', 'text'),
      col('started_at', 'big', { notnull: true }),
      col('finished_at', 'big'),
    ],
    indexes: [['user_id', 'started_at']],
  },
  {
    name: 'agent_approvals',
    columns: [
      col('id', 'id', { pk: true }),
      col('user_id', 'id', { notnull: true, ref: 'users', onDelete: 'CASCADE' }),
      col('conversation_id', 'id', { notnull: true, ref: 'conversations', onDelete: 'CASCADE' }),
      col('message_id', 'id', { notnull: true }),
      col('tool_call_id', 'str', { notnull: true }),
      col('tool', 'id', { notnull: true }),
      col('args', 'text'),
      col('status', 'id', { notnull: true, default: "'pending'" }),
      col('created_at', 'big', { notnull: true }),
      col('expires_at', 'big', { notnull: true }),
      col('decided_at', 'big'),
    ],
    indexes: [['user_id', 'status'], ['message_id']],
  },
  {
    name: 'notifications',
    columns: [
      col('id', 'id', { pk: true }),
      col('user_id', 'id', { notnull: true, ref: 'users', onDelete: 'CASCADE' }),
      col('type', 'id', { notnull: true }),
      col('title', 'str', { notnull: true }),
      col('body', 'text'),
      col('link', 'str'),
      col('read_at', 'big'),
      col('created_at', 'big', { notnull: true }),
    ],
    indexes: [['user_id', 'created_at']],
  },
  {
    name: 'memories',
    columns: [
      col('id', 'id', { pk: true }),
      col('user_id', 'id', { notnull: true, ref: 'users', onDelete: 'CASCADE' }),
      col('scope', 'id', { notnull: true, default: "'user'" }),
      col('project_id', 'id'),
      col('category', 'id', { notnull: true, default: "'general'" }),
      col('content', 'text', { notnull: true }),
      col('source_conversation_id', 'id'),
      col('created_at', 'big', { notnull: true }),
      col('updated_at', 'big', { notnull: true }),
    ],
    indexes: [['user_id', 'updated_at']],
  },
  {
    name: 'ai_datasets',
    columns: [
      col('id', 'id', { pk: true }),
      col('name', 'str', { notnull: true }),
      col('description', 'text'),
      col('version', 'int', { notnull: true, default: 1 }),
      col('format', 'id', { notnull: true }),
      col('file_id', 'id'),
      col('file_name', 'str'),
      col('size', 'big', { notnull: true, default: 0 }),
      col('row_count', 'int', { notnull: true, default: 0 }),
      col('status', 'id', { notnull: true }),
      col('validation', 'text'),
      col('created_by', 'id'),
      col('created_at', 'big', { notnull: true }),
    ],
    indexes: [['name', 'version']],
  },
  {
    name: 'ai_dev_models',
    columns: [
      col('id', 'id', { pk: true }),
      col('name', 'str', { notnull: true }),
      col('base_model_id', 'id'),
      col('dataset_id', 'id'),
      col('status', 'id', { notnull: true, default: "'registered'" }),
      col('notes', 'text'),
      col('created_by', 'id'),
      col('created_at', 'big', { notnull: true }),
      col('updated_at', 'big', { notnull: true }),
    ],
  },
  {
    name: 'audit_logs',
    columns: [
      col('id', 'id', { pk: true }),
      col('user_id', 'id'),
      col('level', 'id', { notnull: true, default: "'info'" }),
      col('action', 'str', { notnull: true }),
      col('target_type', 'id'),
      col('target_id', 'id'),
      col('details', 'text'),
      col('ip', 'str'),
      col('created_at', 'big', { notnull: true }),
    ],
    indexes: [['created_at']],
  },
];

export function createTableSql(table, dialect) {
  const types = TYPES[dialect];
  const lines = table.columns.map((c) => {
    let s = `${c.name} ${types[c.type]}`;
    if (c.pk) s += ' PRIMARY KEY';
    if (c.notnull && !c.pk) s += ' NOT NULL';
    if (c.unique) s += ' UNIQUE';
    if (c.default !== undefined) s += ` DEFAULT ${c.default}`;
    return s;
  });
  if (table.primaryKey) lines.push(`PRIMARY KEY (${table.primaryKey.join(', ')})`);
  for (const c of table.columns) {
    if (c.ref) lines.push(`FOREIGN KEY (${c.name}) REFERENCES ${c.ref}(id)${c.onDelete ? ` ON DELETE ${c.onDelete}` : ''}`);
  }
  const suffix = dialect === 'mysql' ? ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci' : '';
  const stmts = [`CREATE TABLE IF NOT EXISTS ${table.name} (\n  ${lines.join(',\n  ')}\n)${suffix}`];
  for (const idx of table.indexes || []) {
    const name = `idx_${table.name}_${idx.join('_')}`;
    stmts.push(dialect === 'mysql'
      ? `CREATE INDEX ${name} ON ${table.name} (${idx.join(', ')})`
      : `CREATE INDEX IF NOT EXISTS ${name} ON ${table.name} (${idx.join(', ')})`);
  }
  return stmts;
}

export const PERMISSIONS = [
  'chat.use', 'documents.use', 'tables.use', 'artifacts.use', 'projects.use', 'files.use', 'code.use', 'agent.terminal',
  'admin.access', 'admin.users', 'admin.providers', 'admin.settings', 'admin.logs',
];

// Tables and columns added after the first release (created by migration 003).
export const AGENT_TABLES = ['workspaces', 'agent_runs', 'agent_approvals', 'notifications', 'memories', 'ai_datasets', 'ai_dev_models'];
export const AGENT_COLUMNS = [['conversations', 'workspace_id', 'id'], ['messages', 'tool_calls', 'text']];

export const DEFAULT_ROLES = [
  { id: 'admin', name: 'Administrator', description: 'Full access including administration.', permissions: PERMISSIONS },
  {
    id: 'member', name: 'Member', description: 'Standard access to the workspace.',
    permissions: ['chat.use', 'documents.use', 'tables.use', 'artifacts.use', 'projects.use', 'files.use', 'code.use'],
  },
  {
    id: 'viewer', name: 'Restricted', description: 'Workspace access without chat or AI features.',
    permissions: ['documents.use', 'tables.use', 'projects.use', 'files.use', 'artifacts.use'],
  },
];
