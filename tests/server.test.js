// Server tests: unit tests for security primitives plus an end-to-end run of
// the installer, authentication, authorization and streaming chat against a
// local test double of an OpenAI-compatible endpoint.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'rongpt-test-'));
process.env.RONGPT_DATA_DIR = DATA;
process.env.RONGPT_SECRET = 'unit-test-secret';

const { hashPassword, verifyPassword, encryptSecret, decryptSecret, maskSecret } = await import('../server/lib/crypto.js');
const { validate, v, passwordIssues } = await import('../server/lib/validate.js');
const { withLanguage, tr } = await import('../server/lib/i18n.js');
const { TABLES, createTableSql } = await import('../server/db/schema.js');

test('password hashing verifies only the correct password', async () => {
  const h = await hashPassword('Correct-Horse-1');
  assert.match(h, /^scrypt\$/);
  assert.equal(await verifyPassword('Correct-Horse-1', h), true);
  assert.equal(await verifyPassword('wrong', h), false);
  assert.notEqual(h, await hashPassword('Correct-Horse-1'), 'salts differ');
});

test('secrets round-trip through AES-GCM and detect tampering', () => {
  const enc = encryptSecret('sk-test-123456789');
  assert.notEqual(enc, 'sk-test-123456789');
  assert.equal(decryptSecret(enc), 'sk-test-123456789');
  const parts = enc.split(':');
  parts[3] = Buffer.from('tampered').toString('base64');
  assert.throws(() => decryptSecret(parts.join(':')));
  assert.equal(maskSecret('sk-test-123456789'), 'sk-••••6789');
});

test('validation rejects bad input', () => withLanguage('en', () => {
  assert.throws(() => validate({ email: 'nope' }, { email: v.email() }), /valid email/);
  assert.deepEqual(validate({ email: ' A@B.co ' }, { email: v.email() }), { email: 'a@b.co' });
  assert.throws(() => validate({ url: 'javascript:alert(1)' }, { url: v.url() }), /http/);
  assert.deepEqual(passwordIssues('Abcdefghi1'), []);
  assert.ok(passwordIssues('short').length >= 2);
}));

test('server messages follow the request language', () => {
  assert.equal(withLanguage('de', () => tr('{name} is required.', { name: tr('Email') })), 'E-Mail ist erforderlich.');
  assert.equal(withLanguage('en', () => tr('{name} is required.', { name: tr('Email') })), 'Email is required.');
});

test('schema renders DDL for every dialect', () => {
  for (const dialect of ['sqlite', 'postgres', 'mysql']) {
    for (const t of TABLES) {
      const [create] = createTableSql(t, dialect);
      assert.match(create, new RegExp(`CREATE TABLE IF NOT EXISTS ${t.name}`));
      if (dialect === 'mysql') assert.match(create, /ENGINE=InnoDB/);
    }
  }
});

// ---------------- End-to-end ----------------
let server;
let mock;
const PORT = 3800 + Math.floor(Math.random() * 150);
const MOCK_PORT = PORT + 150;
const base = `http://127.0.0.1:${PORT}`;

class Client {
  constructor() {
    this.cookies = {};
    this.headers = {};
  }

  async req(method, url, body, extra = {}) {
    const res = await fetch(base + url, {
      method,
      headers: {
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        Cookie: Object.entries(this.cookies).map(([k, val]) => `${k}=${val}`).join('; '),
        'X-CSRF-Token': this.cookies.rongpt_csrf || '',
        ...this.headers,
        ...extra,
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const [k, ...rest] = pair.split('=');
      this.cookies[k] = rest.join('=');
    }
    return res;
  }

  async json(method, url, body) {
    const res = await this.req(method, url, body);
    return { status: res.status, body: await res.json().catch(() => null) };
  }

  async ndjson(url, body) {
    const res = await this.req('POST', url, body);
    const text = await res.text();
    return { status: res.status, events: text.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) };
  }
}

before(async () => {
  mock = http.createServer((req, res) => {
    if (req.url.endsWith('/models')) {
      res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify({ data: [{ id: 'test-model' }] }));
    }
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = JSON.parse(raw || '{}');
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const echo = body.messages.at(-1).content;
      for (const piece of ['Echo: ', echo]) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`);
      res.end('data: [DONE]\n\n');
    });
  }).listen(MOCK_PORT);

  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/index.js'], {
    cwd: ROOT, env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('server did not start')), 15000);
    server.stdout.on('data', (d) => {
      if (String(d).includes('listening')) {
        clearTimeout(t);
        resolve();
      }
    });
  });
});

after(async () => {
  mock?.close();
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  // Windows may hold the database file briefly after the process exits.
  fs.rmSync(DATA, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

test('installer, auth, authorization and chat work end to end', async () => {
  const c = new Client();
  assert.equal((await c.json('GET', '/api/bootstrap')).body.installed, false);
  assert.equal((await c.json('GET', '/api/conversations')).status, 503);

  // Health and desktop endpoints answer before installation (used by the desktop app).
  assert.deepEqual((await c.json('GET', '/api/health')).body.installed, false);
  assert.equal((await c.json('GET', '/api/desktop/info')).body.client, null);
  assert.equal((await c.req('GET', '/download')).status, 200);
  assert.equal((await c.req('GET', '/updates/client/latest.yml')).status, 404);

  // Installer requires the setup key and CSRF token.
  assert.equal((await c.json('GET', '/api/install/requirements')).status, 401);
  const key = fs.readFileSync(path.join(DATA, 'setup-token.txt'), 'utf8').trim();
  assert.equal((await c.json('POST', '/api/install/verify-key', { key: 'WRONG' })).status, 400);
  c.headers['X-Setup-Key'] = key;
  const reqs = await c.json('GET', '/api/install/requirements');
  assert.equal(reqs.body.canContinue, true);

  const sqlite = path.join(DATA, 'test.sqlite');
  assert.equal((await c.json('POST', '/api/install/test-database', { type: 'sqlite', file: sqlite })).body.ok, true);
  const install = await c.ndjson('/api/install/run', {
    environment: { app_name: 'RonGPT', app_url: base, app_env: 'development', port: PORT, storage_path: path.join(DATA, 'storage') },
    database: { type: 'sqlite', file: sqlite },
    admin: { name: 'Admin', email: 'admin@example.test', password: 'AdminPass123' },
    configuration: { default_language: 'en', default_theme: 'system', timezone: 'UTC' },
  });
  assert.equal(install.events.at(-1).type, 'complete', JSON.stringify(install.events.at(-1)));
  assert.ok(fs.existsSync(path.join(DATA, 'install.lock')));
  assert.equal((await c.json('GET', '/api/install/requirements')).status, 403, 'installer locked');

  // CSRF: a state-changing request without the token is rejected.
  const noCsrf = await c.req('POST', '/api/auth/login', { email: 'admin@example.test', password: 'AdminPass123' }, { 'X-CSRF-Token': 'bad' });
  assert.equal(noCsrf.status, 403);

  assert.equal((await c.json('POST', '/api/auth/login', { email: 'admin@example.test', password: 'nope' })).status, 401);
  assert.equal((await c.json('POST', '/api/auth/login', { email: 'admin@example.test', password: 'AdminPass123' })).status, 200);
  const boot = (await c.json('GET', '/api/bootstrap')).body;
  assert.equal(boot.user.role, 'admin');
  assert.equal(boot.ai.configured, false);

  // Chat without a provider reports AI_NOT_CONFIGURED and stores nothing.
  const conv = (await c.json('POST', '/api/conversations', {})).body;
  const noAi = await c.json('POST', `/api/conversations/${conv.id}/messages`, { content: 'hi' });
  assert.equal(noAi.status, 409);
  assert.equal(noAi.body.code, 'AI_NOT_CONFIGURED');
  assert.equal((await c.json('GET', `/api/conversations/${conv.id}`)).body.messages.length, 0);

  // Configure a provider + model; the key is never returned.
  const provider = (await c.json('POST', '/api/admin/providers', {
    name: 'Test', type: 'openai-compatible', base_url: `http://127.0.0.1:${MOCK_PORT}/v1`, api_key: 'sk-secret-value-1234',
  })).body;
  assert.equal(JSON.stringify(provider).includes('sk-secret-value-1234'), false);
  const tested = (await c.json('POST', `/api/admin/providers/${provider.id}/test`)).body;
  assert.equal(tested.ok, true);
  assert.deepEqual(tested.discovered, ['test-model']);
  await c.json('POST', '/api/admin/providers/models', { provider_id: provider.id, name: 'Test model', model_identifier: 'test-model', capabilities: ['chat'] });

  const chat = await c.ndjson(`/api/conversations/${conv.id}/messages`, { content: 'ping' });
  const done = chat.events.find((e) => e.type === 'done');
  assert.equal(done.message.status, 'complete');
  assert.equal(done.message.content, 'Echo: ping');
  assert.equal(chat.events.find((e) => e.type === 'title').title, 'ping');

  // A member cannot reach admin endpoints or other users' data.
  await c.json('POST', '/api/admin/users', { name: 'Member', email: 'member@example.test', password: 'MemberPass123', role_id: 'member' });
  const m = new Client();
  await m.json('GET', '/api/bootstrap');
  assert.equal((await m.json('POST', '/api/auth/login', { email: 'member@example.test', password: 'MemberPass123' })).status, 200);
  assert.equal((await m.json('GET', '/api/admin/overview')).status, 403);
  assert.equal((await m.json('GET', `/api/conversations/${conv.id}`)).status, 404);

  // Blocked upload types are refused.
  const form = new FormData();
  form.append('files', new Blob(['MZ']), 'tool.exe');
  const up = await fetch(`${base}/api/files`, {
    method: 'POST', body: form,
    headers: { Cookie: Object.entries(m.cookies).map(([k, val]) => `${k}=${val}`).join('; '), 'X-CSRF-Token': m.cookies.rongpt_csrf },
  });
  assert.equal(up.status, 400);
});
