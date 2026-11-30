// Database adapter with a single async interface over SQLite, PostgreSQL and MySQL.
// SQL is written with `?` placeholders; the PostgreSQL adapter rewrites them.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT_DIR } from '../config.js';

function normalizeParams(params = []) {
  return params.map((p) => {
    if (p === undefined) return null;
    if (typeof p === 'boolean') return p ? 1 : 0;
    if (p !== null && typeof p === 'object') return JSON.stringify(p);
    return p;
  });
}

function toPg(sql) {
  let i = 0;
  return sql.replace(/\?/g, () => `$${++i}`);
}

export function resolveSqlitePath(file) {
  const p = file || 'data/rongpt.sqlite';
  return path.isAbsolute(p) ? p : path.resolve(ROOT_DIR, p);
}

async function createSqlite(cfg) {
  const { DatabaseSync } = await import('node:sqlite');
  const file = resolveSqlitePath(cfg.file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  const api = {
    dialect: 'sqlite',
    async all(sql, params) {
      return db.prepare(sql).all(...normalizeParams(params));
    },
    async get(sql, params) {
      return db.prepare(sql).get(...normalizeParams(params)) || null;
    },
    async run(sql, params) {
      const r = db.prepare(sql).run(...normalizeParams(params));
      return { changes: Number(r.changes) };
    },
    async exec(sql) {
      db.exec(sql);
    },
    async transaction(fn) {
      db.exec('BEGIN');
      try {
        const result = await fn(api);
        db.exec('COMMIT');
        return result;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
    async version() {
      return 'SQLite ' + db.prepare('select sqlite_version() as v').get().v;
    },
    async close() {
      db.close();
    },
    info: { file },
  };
  return api;
}

async function createPostgres(cfg) {
  const pg = (await import('pg')).default;
  pg.types.setTypeParser(20, (v) => (v === null ? null : Number(v)));
  const pool = new pg.Pool({
    host: cfg.host, port: Number(cfg.port || 5432), database: cfg.name, user: cfg.user,
    password: cfg.password || undefined, ssl: cfg.ssl ? { rejectUnauthorized: false } : undefined,
    max: 10, connectionTimeoutMillis: 8000,
  });
  const wrap = (client) => ({
    dialect: 'postgres',
    async all(sql, params) {
      return (await client.query(toPg(sql), normalizeParams(params))).rows;
    },
    async get(sql, params) {
      return (await client.query(toPg(sql), normalizeParams(params))).rows[0] || null;
    },
    async run(sql, params) {
      const r = await client.query(toPg(sql), normalizeParams(params));
      return { changes: r.rowCount };
    },
    async exec(sql) {
      await client.query(sql);
    },
  });
  const api = {
    ...wrap(pool),
    async transaction(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await fn(wrap(client));
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    },
    async version() {
      return (await pool.query('select version() as v')).rows[0].v.split(' on ')[0];
    },
    async close() {
      await pool.end();
    },
    info: { host: cfg.host, port: cfg.port, database: cfg.name },
  };
  return api;
}

async function createMysql(cfg) {
  const mysql = await import('mysql2/promise');
  const pool = mysql.createPool({
    host: cfg.host, port: Number(cfg.port || 3306), database: cfg.name, user: cfg.user,
    password: cfg.password || undefined, connectionLimit: 10, connectTimeout: 8000,
    charset: 'utf8mb4', ssl: cfg.ssl ? { rejectUnauthorized: false } : undefined,
  });
  const wrap = (conn) => ({
    dialect: 'mysql',
    async all(sql, params) {
      const [rows] = await conn.query(sql, normalizeParams(params));
      return rows;
    },
    async get(sql, params) {
      const [rows] = await conn.query(sql, normalizeParams(params));
      return rows[0] || null;
    },
    async run(sql, params) {
      const [r] = await conn.query(sql, normalizeParams(params));
      return { changes: r.affectedRows };
    },
    async exec(sql) {
      await conn.query(sql);
    },
  });
  const api = {
    ...wrap(pool),
    async transaction(fn) {
      const conn = await pool.getConnection();
      try {
        await conn.beginTransaction();
        const result = await fn(wrap(conn));
        await conn.commit();
        return result;
      } catch (err) {
        await conn.rollback();
        throw err;
      } finally {
        conn.release();
      }
    },
    async version() {
      const [rows] = await pool.query('select version() as v');
      return 'MySQL ' + rows[0].v;
    },
    async close() {
      await pool.end();
    },
    info: { host: cfg.host, port: cfg.port, database: cfg.name },
  };
  return api;
}

export async function createDatabase(cfg) {
  switch (cfg.type) {
    case 'sqlite': return createSqlite(cfg);
    case 'postgres': return createPostgres(cfg);
    case 'mysql': return createMysql(cfg);
    default: throw new Error(`Unsupported database type: ${cfg.type}`);
  }
}

// Shared instance used by the running application.
let instance = null;
export function setDb(db) {
  instance = db;
}
export function db() {
  if (!instance) throw new Error('Database is not initialized.');
  return instance;
}
export function hasDb() {
  return Boolean(instance);
}
