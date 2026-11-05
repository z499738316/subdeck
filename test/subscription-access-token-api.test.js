import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-subscription-token-api-test-'));
const TOKEN = 'sub-token-0123456789abcdef';
const NEW_TOKEN = 'sub-token-new-0123456789abcdef';

let engine = null;
let engineBase = '';
let engineState = { subscriptions: [], collections: [], requests: [] };
let child = null;
let base = '';
let cookie = '';
let serverLog = '';
let db = null;

function json(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString('utf8');
  return text ? JSON.parse(text) : {};
}

function startFakeEngine() {
  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      const pathname = decodeURIComponent(url.pathname);
      engineState.requests.push({ method: req.method, path: pathname });
      try {
        if (req.method === 'GET' && pathname === '/api/subs') {
          json(res, 200, { status: 'success', data: engineState.subscriptions });
          return;
        }
        if (req.method === 'POST' && pathname === '/api/subs') {
          const body = await readBody(req);
          engineState.subscriptions.push(body);
          json(res, 200, { status: 'success', data: body });
          return;
        }
        if (req.method === 'PATCH' && pathname.startsWith('/api/sub/')) {
          const oldName = pathname.slice('/api/sub/'.length);
          const body = await readBody(req);
          const item = engineState.subscriptions.find((entry) => entry.name === oldName);
          if (!item) {
            json(res, 404, { status: 'failed', error: { message: 'not found' } });
            return;
          }
          Object.assign(item, body);
          if (body.name) item.name = body.name;
          json(res, 200, { status: 'success', data: item });
          return;
        }
        if (req.method === 'DELETE' && pathname.startsWith('/api/sub/')) {
          const name = pathname.slice('/api/sub/'.length);
          engineState.subscriptions = engineState.subscriptions.filter((entry) => entry.name !== name);
          json(res, 200, { status: 'success', data: {} });
          return;
        }
        if (req.method === 'GET' && pathname === '/api/collections') {
          json(res, 200, { status: 'success', data: engineState.collections });
          return;
        }
        if (req.method === 'POST' && pathname === '/api/collections') {
          const body = await readBody(req);
          if (!engineState.collections.some((entry) => entry.name === body.name)) {
            engineState.collections.push(body);
          }
          json(res, 200, { status: 'success', data: body });
          return;
        }
        if (req.method === 'PATCH' && pathname.startsWith('/api/collection/')) {
          const name = pathname.slice('/api/collection/'.length);
          const body = await readBody(req);
          const item = engineState.collections.find((entry) => entry.name === name);
          if (!item) {
            json(res, 404, { status: 'failed', error: { message: 'not found' } });
            return;
          }
          Object.assign(item, body);
          json(res, 200, { status: 'success', data: item });
          return;
        }
        if (req.method === 'DELETE' && pathname.startsWith('/api/collection/')) {
          const name = pathname.slice('/api/collection/'.length);
          engineState.collections = engineState.collections.filter((entry) => entry.name !== name);
          json(res, 200, { status: 'success', data: {} });
          return;
        }
        if (req.method === 'GET' && pathname.startsWith('/download/collection/')) {
          res.writeHead(200, { 'content-type': 'text/yaml; charset=utf-8' });
          res.end('proxies: []\n');
          return;
        }
        json(res, 404, { status: 'failed', error: { message: `unhandled ${req.method} ${pathname}` } });
      } catch (err) {
        json(res, 500, { status: 'failed', error: { message: err.message } });
      }
    });
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      engine = server;
      const { port } = server.address();
      engineBase = `http://127.0.0.1:${port}`;
      resolve();
    });
  });
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function waitForServer(timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`临时服务提前退出（${child.exitCode}）：\n${serverLog}`);
    try {
      const response = await fetch(`${base}/api/auth/me`);
      if (response.ok) return;
    } catch {
      /* 服务尚未就绪 */
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`临时服务未就绪：\n${serverLog}`);
}

async function api(pathname, { method = 'GET', body, auth = true } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (auth && cookie) headers.cookie = cookie;
  const response = await fetch(`${base}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  return { response, text, data };
}

async function publicGet(pathname, headers = {}) {
  const response = await fetch(`${base}${pathname}`, { headers });
  return { response, text: await response.text() };
}

async function createSub(name, extra = {}) {
  const created = await api('/api/substore/subscriptions', {
    method: 'POST',
    body: { name, source: 'remote', url: 'https://example.com/sub', ...extra },
  });
  assert.equal(created.response.status, 201, created.text);
  return created.data.subscription;
}

async function copyLink(name) {
  return api(`/api/substore/subscriptions/${encodeURIComponent(name)}/link`, { method: 'POST' });
}

function hiddenAggregatesFor(name) {
  const rows = db
    .prepare(`SELECT id, slug, access_token, config FROM aggregates WHERE kind = 'substore' AND hidden = 1`)
    .all();
  return rows.filter((row) => {
    try {
      const config = JSON.parse(row.config || '{}');
      return Array.isArray(config.subscriptions) && config.subscriptions.length === 1 && config.subscriptions[0] === name;
    } catch {
      return false;
    }
  });
}

function assertNoToken(value, token) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  assert.ok(!text.includes(token), '响应中不应出现明文访问密钥');
  assert.ok(!text.includes(`?token=${encodeURIComponent(token)}`), '读取响应中不应出现完整链接');
}

test.before(async () => {
  await startFakeEngine();
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ['--no-warnings', 'server.js'], {
    cwd: root,
    env: {
      ...process.env,
      DATA_DIR: dataDir,
      PORT: String(port),
      HOST: '127.0.0.1',
      SUBSTORE_EMBEDDED: 'false',
      SUBSTORE_API_URL: engineBase,
      ADMIN_PASSWORD: '',
      PROXY_SECRET: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  child.stdout.on('data', (chunk) => {
    serverLog += chunk;
  });
  child.stderr.on('data', (chunk) => {
    serverLog += chunk;
  });
  await waitForServer();

  const setup = await api('/api/auth/setup', {
    method: 'POST',
    auth: false,
    body: { username: 'subtokentest', password: 'sub-token-password-123' },
  });
  assert.equal(setup.response.status, 201, setup.text);
  cookie = setup.response.headers.getSetCookie().map((item) => item.split(';')[0]).join('; ');
  assert.ok(cookie);
  db = new DatabaseSync(path.join(dataDir, 'subdeck.db'));
});

test.after(async () => {
  try {
    db?.close();
  } catch {
    /* already closed */
  }
  if (child) {
    child.kill('SIGTERM');
    await new Promise((resolve) => child.once('exit', resolve));
  }
  if (engine) await new Promise((resolve) => engine.close(resolve));
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('读取接口只返回 hasAccessToken 与掩码，保存密钥不主动创建链接', async () => {
  await createSub('sub-a');
  const before = await copyLink('sub-a');
  assert.equal(before.response.status, 200, `${before.text}\n${serverLog}`);
  assert.equal(before.response.headers.get('cache-control'), 'no-store');
  assert.equal(before.data.hasAccessToken, false);
  assert.ok(before.data.url.startsWith(`${base}/sub/`));
  assert.ok(!before.data.url.includes('token='));

  const detail = await api('/api/substore/subscriptions/sub-a');
  assert.equal(detail.response.status, 200, detail.text);
  assert.equal(detail.data.subscription.hasAccessToken, false);
  assert.equal(detail.data.subscription.accessTokenMask, '');
  assertNoToken(detail.data, TOKEN);

  const saved = await api('/api/substore/subscriptions/sub-a', {
    method: 'PUT',
    body: { name: 'sub-a', accessToken: TOKEN },
  });
  assert.equal(saved.response.status, 200, saved.text);
  assert.equal(saved.response.headers.get('cache-control'), 'no-store');
  assert.ok(saved.data.oneTimeLink.includes(`token=${encodeURIComponent(TOKEN)}`));
  assert.equal(saved.data.subscription.hasAccessToken, true);
  assert.equal(saved.data.subscription.accessTokenMask, 'sub-…cdef');

  const again = await api('/api/substore/subscriptions/sub-a');
  assert.equal(again.data.subscription.hasAccessToken, true);
  assertNoToken(again.data, TOKEN);
  const list = await api('/api/substore/subscriptions');
  assertNoToken(list.data, TOKEN);

  const hidden = hiddenAggregatesFor('sub-a');
  assert.equal(hidden.length, 1);
  assert.equal(hidden[0].access_token, TOKEN);
  assert.equal(String(db.prepare("SELECT secret_encrypted FROM subscription_access_tokens WHERE name = 'sub-a'").get().secret_encrypted || '').includes(TOKEN), false);
});

test('公开订阅链接按 ?token=、x-access-token、x-token 校验，清除后恢复公开', async () => {
  const slug = hiddenAggregatesFor('sub-a')[0].slug;
  const pathName = `/sub/${slug}.yaml`;

  const missing = await publicGet(pathName);
  assert.equal(missing.response.status, 404);
  const wrong = await publicGet(`${pathName}?token=wrong-token`);
  assert.equal(wrong.response.status, 404);

  const query = await publicGet(`${pathName}?token=${encodeURIComponent(TOKEN)}`);
  assert.equal(query.response.status, 200, query.text);
  const header = await publicGet(pathName, { 'x-access-token': TOKEN });
  assert.equal(header.response.status, 200, header.text);
  const legacyHeader = await publicGet(pathName, { 'x-token': TOKEN });
  assert.equal(legacyHeader.response.status, 200, legacyHeader.text);

  // 公开访问日志不记录查询串，?token= 不会落库。
  const logs = await api('/api/logs/access?q=/sub/&pageSize=100');
  assert.equal(logs.response.status, 200, logs.text);
  assert.ok(logs.data.items.length >= 4);
  for (const item of logs.data.items) {
    assert.ok(!String(item.path).includes('token='), `访问日志不应包含 token：${item.path}`);
  }

  const cleared = await api('/api/substore/subscriptions/sub-a', {
    method: 'PUT',
    body: { name: 'sub-a', clearAccessToken: true },
  });
  assert.equal(cleared.response.status, 200, cleared.text);
  assert.equal(cleared.data.subscription.hasAccessToken, false);
  assert.equal(cleared.data.oneTimeLink, undefined);
  assert.equal((await publicGet(pathName)).response.status, 200);
  assert.equal((await publicGet(`${pathName}?token=${encodeURIComponent(TOKEN)}`)).response.status, 200);
});

test('普通聚合不受订阅访问密钥影响；已有链接在修改密钥后返回一次性新链接', async () => {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO aggregates
      (slug, name, kind, collection, rule_ids, rule_policies, options, config,
       access_token, enabled, hidden, revision, created_at, updated_at)
     VALUES (?, ?, 'substore', '', '[]', '{}', '{}', ?, NULL, 1, 0, 1, ?, ?)`
  ).run('normal-aggregate', '普通聚合', JSON.stringify({ subscriptions: ['sub-a'] }), now, now);

  const saved = await api('/api/substore/subscriptions/sub-a', {
    method: 'PUT',
    body: { name: 'sub-a', accessToken: TOKEN },
  });
  assert.equal(saved.response.status, 200, saved.text);
  assert.ok(saved.data.oneTimeLink.includes(`token=${encodeURIComponent(TOKEN)}`));
  const normal = db.prepare("SELECT access_token FROM aggregates WHERE slug = 'normal-aggregate'").get();
  assert.equal(normal.access_token, null);
  assert.equal(hiddenAggregatesFor('sub-a')[0].access_token, TOKEN);

  const modified = await api('/api/substore/subscriptions/sub-a', {
    method: 'PUT',
    body: { name: 'sub-a', accessToken: NEW_TOKEN },
  });
  assert.equal(modified.response.status, 200, modified.text);
  assert.ok(modified.data.oneTimeLink.includes(`token=${encodeURIComponent(NEW_TOKEN)}`));
  const slug = hiddenAggregatesFor('sub-a')[0].slug;
  assert.equal((await publicGet(`/sub/${slug}.yaml?token=${encodeURIComponent(TOKEN)}`)).response.status, 404);
  assert.equal((await publicGet(`/sub/${slug}.yaml?token=${encodeURIComponent(NEW_TOKEN)}`)).response.status, 200);
});

test('先保存密钥后首次复制链接会懒创建并自动带 token', async () => {
  await createSub('sub-b', { accessToken: NEW_TOKEN });
  assert.equal(hiddenAggregatesFor('sub-b').length, 0, '保存密钥不应主动创建独立链接');
  const copied = await copyLink('sub-b');
  assert.equal(copied.response.status, 200, copied.text);
  assert.equal(copied.response.headers.get('cache-control'), 'no-store');
  assert.ok(copied.data.url.includes(`token=${encodeURIComponent(NEW_TOKEN)}`));
  assert.equal(copied.data.hasAccessToken, true);
  const slug = hiddenAggregatesFor('sub-b')[0].slug;
  assert.equal((await publicGet(`/sub/${slug}.yaml`)).response.status, 404);
  assert.equal((await publicGet(`/sub/${slug}.yaml?token=${encodeURIComponent(NEW_TOKEN)}`)).response.status, 200);
});

test('改名后密钥跟随订阅，删除后链接失效；复制接口未登录返回 401/403', async () => {
  const renamed = await api('/api/substore/subscriptions/sub-a', {
    method: 'PUT',
    body: { name: 'sub-a-renamed' },
  });
  assert.equal(renamed.response.status, 200, renamed.text);
  assert.equal(renamed.data.subscription.name, 'sub-a-renamed');
  assert.equal(renamed.data.subscription.hasAccessToken, true);
  const oldSlug = hiddenAggregatesFor('sub-a-renamed')[0].slug;
  assert.equal((await publicGet(`/sub/${oldSlug}.yaml?token=${encodeURIComponent(NEW_TOKEN)}`)).response.status, 200);

  const copied = await copyLink('sub-a-renamed');
  assert.equal(copied.response.status, 200, copied.text);
  assert.ok(copied.data.url.includes(`token=${encodeURIComponent(NEW_TOKEN)}`));

  const unauth = await fetch(`${base}/api/substore/subscriptions/sub-a-renamed/link`, { method: 'POST' });
  assert.ok([401, 403].includes(unauth.status), `未登录复制接口应拒绝，实际 ${unauth.status}`);

  const deleted = await api('/api/substore/subscriptions/sub-a-renamed', { method: 'DELETE' });
  assert.equal(deleted.response.status, 200, deleted.text);
  assert.equal(hiddenAggregatesFor('sub-a-renamed').length, 0);
  assert.equal((await publicGet(`/sub/${oldSlug}.yaml?token=${encodeURIComponent(NEW_TOKEN)}`)).response.status, 404);
  assert.equal((await api('/api/substore/subscriptions/sub-a-renamed')).response.status, 404);
});
