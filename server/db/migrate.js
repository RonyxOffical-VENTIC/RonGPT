// Versioned migrations. Each migration runs once and is recorded in `migrations`.
import { TABLES, createTableSql, DEFAULT_ROLES, AGENT_TABLES, AGENT_COLUMNS } from './schema.js';

export const MIGRATIONS = [
  {
    id: '001_initial_schema',
    description: 'Create core tables',
    async up(db) {
      for (const table of TABLES) {
        for (const sql of createTableSql(table, db.dialect)) {
          try {
            await db.exec(sql);
          } catch (err) {
            // MySQL has no CREATE INDEX IF NOT EXISTS; tolerate re-runs after a failed install.
            if (db.dialect === 'mysql' && err.errno === 1061) continue;
            throw err;
          }
        }
      }
    },
  },
  {
    id: '002_default_roles',
    description: 'Seed system roles and permissions',
    async up(db) {
      const ts = Date.now();
      for (const role of DEFAULT_ROLES) {
        const exists = await db.get('SELECT id FROM roles WHERE id = ?', [role.id]);
        if (!exists) {
          await db.run('INSERT INTO roles (id, name, description, is_system, created_at) VALUES (?, ?, ?, 1, ?)',
            [role.id, role.name, role.description, ts]);
        }
        for (const perm of role.permissions) {
          const has = await db.get('SELECT role_id FROM role_permissions WHERE role_id = ? AND permission = ?', [role.id, perm]);
          if (!has) await db.run('INSERT INTO role_permissions (role_id, permission) VALUES (?, ?)', [role.id, perm]);
        }
      }
    },
  },
  {
    id: '003_agent_platform',
    description: 'Agent tools, workspaces, approvals, memory, notifications and AI development',
    async up(db) {
      // Fresh installs already have these from 001 (TABLES is current); upgrades get them here.
      for (const table of TABLES.filter((t) => AGENT_TABLES.includes(t.name))) {
        for (const sql of createTableSql(table, db.dialect)) {
          try {
            await db.exec(sql);
          } catch (err) {
            if (db.dialect === 'mysql' && err.errno === 1061) continue;
            throw err;
          }
        }
      }
      const types = { id: 'VARCHAR(64)', text: db.dialect === 'mysql' ? 'LONGTEXT' : 'TEXT' };
      for (const [table, column, type] of AGENT_COLUMNS) {
        let exists = true;
        try {
          await db.get(`SELECT ${column} FROM ${table} WHERE 1 = 0`);
        } catch {
          exists = false;
        }
        if (!exists) await db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${types[type]}`);
      }
      // New permissions: administrators get everything, members get code workspaces.
      const grants = { admin: ['code.use', 'agent.terminal'], member: ['code.use'] };
      for (const [roleId, perms] of Object.entries(grants)) {
        if (!(await db.get('SELECT id FROM roles WHERE id = ?', [roleId]))) continue;
        for (const perm of perms) {
          const has = await db.get('SELECT role_id FROM role_permissions WHERE role_id = ? AND permission = ?', [roleId, perm]);
          if (!has) await db.run('INSERT INTO role_permissions (role_id, permission) VALUES (?, ?)', [roleId, perm]);
        }
      }
    },
  },
  {
    id: '004_workspace_categories',
    description: 'Categories for code workspaces',
    async up(db) {
      try {
        await db.get('SELECT category FROM workspaces WHERE 1 = 0');
      } catch {
        await db.exec('ALTER TABLE workspaces ADD COLUMN category VARCHAR(255)');
      }
    },
  },
  {
    id: '005_local_folders',
    description: "Folders on the user's own computer for chats",
    async up(db) {
      try {
        await db.get('SELECT local_folder FROM conversations WHERE 1 = 0');
      } catch {
        await db.exec(`ALTER TABLE conversations ADD COLUMN local_folder ${db.dialect === 'mysql' ? 'LONGTEXT' : 'TEXT'}`);
      }
    },
  },
];

export async function ensureMigrationsTable(db) {
  const textType = db.dialect === 'mysql' ? 'VARCHAR(255)' : 'VARCHAR(255)';
  await db.exec(`CREATE TABLE IF NOT EXISTS migrations (id VARCHAR(64) PRIMARY KEY, description ${textType}, applied_at BIGINT NOT NULL)`);
}

export async function pendingMigrations(db) {
  await ensureMigrationsTable(db);
  const done = new Set((await db.all('SELECT id FROM migrations')).map((r) => r.id));
  return MIGRATIONS.filter((m) => !done.has(m.id));
}

export async function runMigrations(db, onProgress = () => {}) {
  const pending = await pendingMigrations(db);
  for (const m of pending) {
    onProgress(`Applying migration ${m.id}: ${m.description}`);
    await m.up(db);
    await db.run('INSERT INTO migrations (id, description, applied_at) VALUES (?, ?, ?)', [m.id, m.description, Date.now()]);
  }
  return pending.map((m) => m.id);
}
