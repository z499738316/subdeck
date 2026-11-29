import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { Database } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { sendJson, startFakeServer } from './helpers/fake-http-server.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-family-test-'));
const dbPath = path.join(dataDir, 'subdeck.db');
let child = null;
let base = '';
let cookie = '';
let serverLog = '';
let slowServer = null;
let slowPort = 0;
let fake = null;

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
    if (child.exitCode !== null) {
      throw new Error(`临时服务提前退出（${child.exitCode}）：\n${serverLog}`);
    }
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

async function api(pathname, { method = 'GET', body, auth = true, headers = {} } = {}) {
  const requestHeaders = { ...headers };
  if (body !== undefined) requestHeaders['content-type'] = 'application/json';
  if (auth && cookie) requestHeaders.cookie = cookie;
  const response = await fetch(`${base}${pathname}`, {
    method,
    headers: requestHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { response, text, json };
}

function openDb() {
  const database = new Database(dbPath);
  database.exec('PRAGMA busy_timeout = 5000');
  return database;
}

async function startFakeAndSlowServers() {
  fake = await startFakeServer((req, res) => {
    if (req.url === '/ok') {
      sendJson(res, 200, { ok: true });
      return;
    }
    if (req.url === '/login') {
      sendJson(res, 401, { error: 'login required' });
      return;
    }
    if (req.url === '/missing') {
      sendJson(res, 404, { error: 'not found' });
      return;
    }
    if (req.url === '/boom') {
      sendJson(res, 500, { error: 'boom' });
      return;
    }
    if (req.url === '/redirect-ok') {
      res.writeHead(302, { location: '/ok' });
      res.end();
      return;
    }
    if (req.url === '/redirect-metadata') {
      res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' });
      res.end();
      return;
    }
    if (req.url === '/big') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('x'.repeat(96 * 1024));
      return;
    }
    sendJson(res, 200, { ok: true });
  });

  const slowPortCandidate = await freePort();
  slowPort = slowPortCandidate;
  slowServer = net.createServer(() => {
    /* 接受连接但永不响应，触发 5 秒超时。 */
  });
  await new Promise((resolve) => slowServer.listen(slowPort, '127.0.0.1', resolve));
}

async function startFamilyServiceProcess() {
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
      ADMIN_PASSWORD: '',
      PROXY_SECRET: '',
      TRUST_PROXY: '127.0.0.1',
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
    body: { username: 'familytest', password: 'family-password-123' },
  });
  assert.equal(setup.response.status, 201, setup.text);
  cookie = setup.response.headers.getSetCookie().map((item) => item.split(';')[0]).join('; ');
}

test.before(async () => {
  await startFakeAndSlowServers();
  await startFamilyServiceProcess();
});

// 临时 DATA_DIR 必须在 finally 里删除：原先等待 slowServer.close 回调（挂起连接未断开时永不触发），
// 后续的 rmSync 不执行，每次运行都在系统临时目录留下 subdeck-family-test-*。
test.after(async () => {
  try {
    if (child && child.exitCode === null) {
      child.kill('SIGTERM');
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 3000);
        child.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
      if (child.exitCode === null) child.kill('SIGKILL');
    }
    await fake?.close();
    // 不等待 close 回调：挂起连接未断开时回调不会触发，等待会让后续清理永不执行。
    slowServer?.close(() => {});
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

async function createService(overrides = {}) {
  const result = await api('/api/family/services', {
    method: 'POST',
    body: {
      name: '客厅 NAS',
      group: '家里',
      url: `${fake.url}/ok`,
      allowPrivate: true,
      intervalSeconds: 300,
      enabled: true,
      ...overrides,
    },
  });
  assert.equal(result.response.status, 201, result.text);
  return result.json.service;
}

async function checkService(id) {
  const result = await api(`/api/family/services/${id}/check`, { method: 'POST' });
  assert.equal(result.response.status, 200, result.text);
  return result.json;
}

test('D11 服务 CRUD 只返回 host，URL 不进入列表', async () => {
  const created = await createService();
  assert.equal(created.name, '客厅 NAS');
  assert.equal(created.group, '家里');
  assert.match(created.host, /^127\.0\.0\.1:\d+$/);
  assert.equal(Object.hasOwn(created, 'url'), false);

  const list = await api('/api/family/services');
  assert.equal(list.response.status, 200);
  assert.ok(Array.isArray(list.json.items));
  assert.ok(!list.text.includes('/ok'), '列表不能包含 URL 路径');
  assert.ok(!list.text.includes('"url"'), '列表不能返回 url 字段');
  assert.ok(list.json.items.some((item) => item.id === created.id && item.host === created.host));

  const updated = await api(`/api/family/services/${created.id}`, {
    method: 'PUT',
    body: { name: '客厅 NAS 2', group: '家里', intervalSeconds: 120, enabled: false },
  });
  assert.equal(updated.response.status, 200, updated.text);
  assert.equal(updated.json.service.name, '客厅 NAS 2');
  assert.equal(updated.json.service.intervalSeconds, 120);
  assert.equal(updated.json.service.enabled, false);
  assert.equal(updated.json.service.host, created.host);

  const disabledCheck = await api(`/api/family/services/${created.id}/check`, { method: 'POST' });
  assert.equal(disabledCheck.response.status, 400, disabledCheck.text);
  assert.equal(disabledCheck.json.error.message, '家庭服务停用，请先启用');

  const status = await api('/api/family/status');
  assert.equal(status.response.status, 200);
  assert.equal(status.json.probeEnabled, true);
  assert.equal(status.json.counts.disabled, 1);
  assert.equal(status.json.statusPage.enabled, false);
  assert.ok(status.json.counts);
});

test('D11 默认阻止内网与云元数据，allowPrivate 也不能放行 169.254.169.254', async () => {
  const privateUrl = await api('/api/family/services', {
    method: 'POST',
    body: { name: '内网', url: `${fake.url}/ok`, allowPrivate: false },
  });
  assert.equal(privateUrl.response.status, 400, privateUrl.text);

  const metadata = await api('/api/family/services', {
    method: 'POST',
    body: { name: '元数据', url: 'http://169.254.169.254/latest/meta-data/', allowPrivate: true },
  });
  assert.equal(metadata.response.status, 400, metadata.text);
  assert.match(metadata.text, /云元数据/);

  const badProtocol = await api('/api/family/services', {
    method: 'POST',
    body: { name: 'FTP', url: 'ftp://example.com/a', allowPrivate: true },
  });
  assert.equal(badProtocol.response.status, 400);

  const badInterval = await api('/api/family/services', {
    method: 'POST',
    body: { name: '间隔', url: `${fake.url}/ok`, allowPrivate: true, intervalSeconds: 10 },
  });
  assert.equal(badInterval.response.status, 400);
});

test('D11 只读探测：在线 / 需登录 / 异常 / 超时 / 重定向复检 / UA 与请求头', async () => {
  const online = await createService({ name: '在线服务', url: `${fake.url}/ok` });
  const onlineResult = await checkService(online.id);
  assert.equal(onlineResult.result.status, 'online');
  assert.equal(onlineResult.result.httpStatus, 200);
  assert.ok(onlineResult.result.elapsedMs >= 0);
  const okRequest = fake.requests.filter((req) => req.url === '/ok').at(-1);
  assert.equal(okRequest.headers['user-agent'], 'Sub-Deck-StatusProbe/1.0');
  assert.equal(okRequest.headers.cookie, undefined);
  assert.equal(okRequest.headers.authorization, undefined);
  assert.equal(okRequest.headers['x-test'], undefined);

  const login = await createService({ name: '需要登录', url: `${fake.url}/login` });
  assert.equal((await checkService(login.id)).result.status, 'auth');

  const missing = await createService({ name: '四零四', url: `${fake.url}/missing` });
  assert.equal((await checkService(missing.id)).result.status, 'error');
  assert.equal((await checkService(missing.id)).result.httpStatus, 404);

  const boom = await createService({ name: '五百', url: `${fake.url}/boom` });
  assert.equal((await checkService(boom.id)).result.status, 'error');

  const redirect = await createService({ name: '跳转', url: `${fake.url}/redirect-ok` });
  const redirectResult = await checkService(redirect.id);
  assert.equal(redirectResult.result.status, 'online');
  const redirectReq = fake.requests.filter((req) => req.url === '/redirect-ok').at(-1);
  const finalReq = fake.requests.filter((req) => req.url === '/ok').at(-1);
  assert.equal(redirectReq.headers['user-agent'], 'Sub-Deck-StatusProbe/1.0');
  assert.equal(finalReq.headers['user-agent'], 'Sub-Deck-StatusProbe/1.0');

  const blocked = await createService({ name: '跳转元数据', url: `${fake.url}/redirect-metadata` });
  const blockedResult = await checkService(blocked.id);
  assert.equal(blockedResult.result.status, 'offline');
  assert.equal(blockedResult.result.errorCode, 'redirect_blocked');

  const slow = await createService({
    name: '超时',
    url: `http://127.0.0.1:${slowPort}/never`,
    intervalSeconds: 300,
  });
  const slowResult = await checkService(slow.id);
  assert.equal(slowResult.result.status, 'offline');
  assert.equal(slowResult.result.errorCode, 'timeout');

  const big = await createService({ name: '大响应', url: `${fake.url}/big` });
  assert.equal((await checkService(big.id)).result.status, 'online');
});

test('D11 历史只保留最近 100 条，删除服务级联删除历史', async () => {
  const service = await createService({ name: '历史服务', url: `${fake.url}/ok` });
  await checkService(service.id);
  const db = openDb();
  try {
    const now = Date.now();
    const insert = db.prepare(
      `INSERT INTO family_service_checks
        (service_id, status, http_status, elapsed_ms, error_code, checked_at)
       VALUES (?, 'online', 200, 12, '', ?)`
    );
    for (let index = 0; index < 120; index += 1) {
      insert.run(service.id, new Date(now - index * 60_000).toISOString());
    }
    const before = db
      .prepare('SELECT COUNT(*) AS count FROM family_service_checks WHERE service_id = ?')
      .get(service.id);
    assert.ok(Number(before.count) > 100);
  } finally {
    db.close();
  }
  await checkService(service.id);
  const history = await api(`/api/family/services/${service.id}/checks`);
  assert.equal(history.response.status, 200, history.text);
  assert.equal(history.json.items.length, 100);
  assert.ok(!history.text.includes('/ok'));
  assert.ok(!history.text.includes('127.0.0.1'));

  assert.equal((await api(`/api/family/services/${service.id}`, { method: 'DELETE' })).response.status, 200);
  const db2 = openDb();
  try {
    const remaining = db2
      .prepare('SELECT COUNT(*) AS count FROM family_service_checks WHERE service_id = ?')
      .get(service.id);
    assert.equal(Number(remaining.count), 0);
  } finally {
    db2.close();
  }
  assert.equal((await api(`/api/family/services/${service.id}/checks`)).response.status, 404);
});

test('D11 手动全部检查限频 60 秒，全局开关可关闭', async () => {
  const first = await api('/api/family/check-all', { method: 'POST' });
  assert.equal(first.response.status, 200, first.text);
  assert.ok(first.json.checked >= 1);

  const second = await api('/api/family/check-all', { method: 'POST' });
  assert.equal(second.response.status, 429, second.text);
  assert.ok(second.json.error.retryAfterSeconds > 0);

  const off = await api('/api/family/probe', { method: 'PUT', body: { enabled: false } });
  assert.equal(off.response.status, 200, off.text);
  assert.equal(off.json.probeEnabled, false);
  const disabledCheckAll = await api('/api/family/check-all', { method: 'POST' });
  assert.equal(disabledCheckAll.response.status, 400, disabledCheckAll.text);

  const on = await api('/api/family/probe', { method: 'PUT', body: { enabled: true } });
  assert.equal(on.json.probeEnabled, true);
});

async function seedPublicStatusPageServices() {
  const visible = await createService({ name: '公开 NAS', group: '公开分组', url: `${fake.url}/ok` });
  await checkService(visible.id);
  await createService({
    name: '<script>alert(1)</script>',
    group: '<b>注入分组</b>',
    url: `${fake.url}/ok`,
  });
  await createService({
    name: '停用服务',
    group: '隐藏分组',
    url: `${fake.url}/ok`,
    enabled: false,
  });

  const enabled = await api('/api/family/status-page', {
    method: 'PUT',
    body: { enabled: true, slug: 'home-status' },
  });
  assert.equal(enabled.response.status, 200, enabled.text);
  assert.equal(enabled.json.statusPage.enabled, true);
  assert.equal(enabled.json.statusPage.slug, 'home-status');
  assert.equal(enabled.json.statusPage.hasToken, true);
  assert.ok(enabled.json.statusPage.maskedToken);
  assert.ok(!enabled.json.statusPage.maskedToken.includes(enabled.json.token));
  const firstToken = enabled.json.token;
  assert.ok(typeof firstToken === 'string' && firstToken.length >= 16);
  return firstToken;
}

async function assertPublicStatusPage(firstToken) {
  const page = await fetch(`${base}/status/home-status?token=${encodeURIComponent(firstToken)}`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type'), /text\/html/);
  assert.equal(page.headers.get('access-control-allow-origin'), '*');
  assert.equal(page.headers.get('cache-control'), 'no-cache');
  assert.match(page.headers.get('content-security-policy') || '', /default-src 'none'/);
  const html = await page.text();
  assert.ok(html.includes('公开 NAS'));
  assert.ok(html.includes('公开分组'));
  assert.ok(html.includes('在线'));
  assert.ok(!html.includes('停用服务'));
  assert.ok(!html.includes('127.0.0.1'));
  assert.ok(!html.includes('/ok'));
  assert.ok(!html.includes(firstToken));
  assert.ok(!html.includes('HTTP'));
  assert.ok(!html.includes('<script'));
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(html.includes('&lt;b&gt;注入分组&lt;/b&gt;'));
  assert.ok(!html.includes('<b>注入分组</b>'));

  const etag = page.headers.get('etag');
  assert.ok(etag);
  const cached = await fetch(`${base}/status/home-status?token=${encodeURIComponent(firstToken)}`, {
    headers: { 'if-none-match': etag },
  });
  assert.equal(cached.status, 304);

  const head = await fetch(`${base}/status/home-status?token=${encodeURIComponent(firstToken)}`, {
    method: 'HEAD',
  });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');

  const wrong = await fetch(`${base}/status/home-status?token=wrong-token`);
  assert.equal(wrong.status, 404);
  const noToken = await fetch(`${base}/status/home-status`);
  assert.equal(noToken.status, 404);
  const wrongSlug = await fetch(`${base}/status/other?token=${encodeURIComponent(firstToken)}`);
  assert.equal(wrongSlug.status, 404);

  const link = await api('/api/family/status-page/link', { method: 'POST' });
  assert.equal(link.response.status, 200, link.text);
  assert.match(link.response.headers.get('cache-control') || '', /no-store/);
  assert.ok(link.json.url.includes('/status/home-status?token='));
  assert.ok(link.json.url.includes(firstToken));
}

async function assertStatusPageRotationAndDisable(firstToken) {
  const rotated = await api('/api/family/status-page', {
    method: 'PUT',
    body: { enabled: true, slug: 'home-status', rotateToken: true },
  });
  assert.equal(rotated.response.status, 200, rotated.text);
  const secondToken = rotated.json.token;
  assert.ok(secondToken && secondToken !== firstToken);
  assert.equal((await fetch(`${base}/status/home-status?token=${encodeURIComponent(firstToken)}`)).status, 404);
  assert.equal((await fetch(`${base}/status/home-status?token=${encodeURIComponent(secondToken)}`)).status, 200);

  const disabled = await api('/api/family/status-page', {
    method: 'PUT',
    body: { enabled: false, slug: 'home-status' },
  });
  assert.equal(disabled.json.statusPage.enabled, false);
  assert.equal((await fetch(`${base}/status/home-status?token=${encodeURIComponent(secondToken)}`)).status, 404);
}

test('D11 公开状态页：token、脱敏、ETag/304、HEAD、轮换与停用', async () => {
  const firstToken = await seedPublicStatusPageServices();
  await assertPublicStatusPage(firstToken);
  await assertStatusPageRotationAndDisable(firstToken);
});
