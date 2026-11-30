// Export and deletion of a user's data.
import fs from 'node:fs';
import path from 'node:path';
import { workspacesDir } from '../ai/tools/workspace.js';
import { db } from '../db/index.js';
import { storedPath } from '../files/storage.js';
import { parseJson } from './http.js';

export async function deleteUserFiles(userId) {
  const files = await db().all('SELECT stored_name FROM files WHERE user_id = ?', [userId]);
  for (const f of files) fs.rmSync(storedPath(f.stored_name), { force: true });
  await db().run('DELETE FROM files WHERE user_id = ?', [userId]);
}

export async function deleteUserData(userId, { keepAccount = false } = {}) {
  await deleteUserFiles(userId);
  // Child rows (messages, versions, table data) cascade via foreign keys.
  fs.rmSync(path.join(workspacesDir(), userId), { recursive: true, force: true, maxRetries: 3 });
  const content = ['agent_runs', 'agent_approvals', 'notifications', 'memories', 'conversations', 'workspaces', 'documents', 'data_tables', 'artifacts', 'projects'];
  const account = keepAccount ? [] : ['user_settings', 'sessions', 'password_resets'];
  for (const t of [...content, ...account]) {
    await db().run(`DELETE FROM ${t} WHERE user_id = ?`, [userId]);
  }
}

export async function exportUserData(user) {
  const d = db();
  const uid = user.id;
  const conversations = await d.all('SELECT * FROM conversations WHERE user_id = ? ORDER BY created_at', [uid]);
  for (const c of conversations) {
    c.messages = (await d.all('SELECT id, role, content, attachments, status, feedback, created_at FROM messages WHERE conversation_id = ? ORDER BY seq', [c.id]))
      .map((m) => ({ ...m, attachments: parseJson(m.attachments, []) }));
  }
  const tables = await d.all('SELECT * FROM data_tables WHERE user_id = ?', [uid]);
  for (const t of tables) {
    const data = await d.get('SELECT rows_json FROM table_data WHERE table_id = ?', [t.id]);
    t.columns = parseJson(t.columns_json, []);
    t.rows = parseJson(data?.rows_json, []);
    delete t.columns_json;
  }
  const artifacts = await d.all('SELECT * FROM artifacts WHERE user_id = ?', [uid]);
  return {
    exportedAt: new Date().toISOString(),
    format: 'rongpt-export-v1',
    account: { id: user.id, name: user.name, email: user.email, role: user.role, created_at: user.created_at },
    settings: parseJson((await d.get('SELECT data FROM user_settings WHERE user_id = ?', [uid]))?.data, {}),
    projects: await d.all('SELECT * FROM projects WHERE user_id = ?', [uid]),
    conversations,
    documents: await d.all('SELECT id, project_id, title, content, word_count, created_at, updated_at FROM documents WHERE user_id = ?', [uid]),
    tables,
    artifacts,
    files: await d.all('SELECT id, project_id, name, mime, size, category, parse_status, created_at FROM files WHERE user_id = ?', [uid]),
    memories: await d.all('SELECT id, scope, project_id, category, content, created_at, updated_at FROM memories WHERE user_id = ?', [uid]),
    workspaces: await d.all('SELECT id, name, description, created_at, updated_at FROM workspaces WHERE user_id = ?', [uid]),
  };
}
