import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Database } from 'node:sqlite';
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
    const server = http.createServer(handleFakeEngineRequest);
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      engine = server;
      const { port } = server.address();
      engineBase = `http://127.0.0.1:${port}`;
      resolve();
    });
  });
}

async function handleFakeEngineRequest(req, res) {
  const url = new URL(req.url, 'http://127.0.0.1');
  const pathname = decodeURIComponent(url.pathname);
  engineState.requests.push({ method: req.method, path: pathname });
  try {
    if (await routeFakeEngineSubscription(req, res, pathname)) return;
    if (await routeFakeEngineCollection(req, res, pathname)) return;
    if (req.method === 'GET' && pathname.startsWith('/download/collection/')) {
      res.writeHead(200, { 'content-type': 'text/yaml; charset=utf-8' });
      res.end('proxies: []\n');
      return;
    }
    json(res, 404, { status: 'failed', error: { message: `unhandled ${req.method} ${pathname}` } });
  } catch (err) {
    json(res, 500, { status: 'failed', error: { message: err.message } });
  }
}

async function routeFakeEngineSubscription(req, res, pathname) {
  if (req.method === 'GET' && pathname === '/api/subs') {
    json(res, 200, { status: 'success', data: engineState.subscriptions });
    return true;
  }
  if (req.method === 'POST' && pathname === '/api/subs') {
    const body = await readBody(req);
    engineState.subscriptions.push(body);
    json(res, 200, { status: 'success', data: body });
    return true;
  }
  if (req.method === 'PATCH' && pathname.startsWith('/api/sub/')) {
    const oldName = pathname.slice('/api/sub/'.length);
    const body = await readBody(req);
    const item = engineState.subscriptions.find((entry) => entry.name === oldName);
    if (!item) {
      json(res, 404, { status: 'failed', error: { message: 'not found' } });
      return true;
    }
    Object.assign(item, body);
    if (body.name) item.name = body.name;
    json(res, 200, { status: 'success', data: item });
    return true;
  }
  if (req.method === 'DELETE' && pathname.startsWith('/api/sub/')) {
    const name = pathname.slice('/api/sub/'.length);
    engineState.subscriptions = engineState.subscriptions.filter((entry) => entry.name !== name);
    json(res, 200, { status: 'success', data: {} });
    return true;
  }
  return false;
}

async function routeFakeEngineCollection(req, res, pathname) {
  if (req.method === 'GET' && pathname === '/api/collections') {
    json(res, 200, { status: 'success', data: engineState.collections });
    return true;
  }
  if (req.method === 'POST' && pathname === '/api/collections') {
    const body = await readBody(req);
    if (!engineState.collections.some((entry) => entry.name === body.name)) {
      engineState.collections.push(body);
    }
    json(res, 200, { status: 'success', data: body });
    return true;
  }
  if (req.method === 'PATCH' && pathname.startsWith('/api/collection/')) {
    const name = pathname.slice('/api/collection/'.length);
    const body = await readBody(req);
    const item = engineState.collections.find((entry) => entry.name === name);
    if (!item) {
      json(res, 404, { status: 'failed', error: { message: 'not found' } });
      return true;
    }
    Object.assign(item, body);
    json(res, 200, { status: 'success', data: item });
    return true;
  }
  if (req.method === 'DELETE' && pathname.startsWith('/api/collection/')) {
    const name = pathname.slice('/api/collection/'.length);
    engineState.collections = engineState.collections.filter((entry) => entry.name !== name);
    json(res, 200, { status: 'success', data: {} });
    return true;
  }
  return false;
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
  let data;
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

async function copyLink(name, body) {
  return api(`/api/substore/subscriptions/${encodeURIComponent(name)}/link`, {
    method: 'POST',
    ...(body === undefined ? {} : { body }),
  });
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
  db = new Database(path.join(dataDir, 'subdeck.db'));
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
  const pathName = `/sub/${slug}`;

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

  // 旧 .yaml 路径不再参与鉴权：匿名/正确/错误 token 一律 404 no-store。
  for (const [suffix, label] of [
    ['.yaml', '旧 .yaml 匿名'],
    [`.yaml?token=${encodeURIComponent(TOKEN)}`, '旧 .yaml 正确 token'],
    ['.yaml?token=wrong-token', '旧 .yaml 错 token'],
    ['.yml', '旧 .yml 匿名'],
  ]) {
    const res = await publicGet(`/sub/${slug}${suffix}`);
    assert.equal(res.response.status, 404, label);
    assert.equal(res.text, 'Not Found', `${label} 不得返回订阅内容`);
    assert.equal(res.response.headers.get('cache-control'), 'no-store', `${label} no-store`);
    assert.equal(res.response.headers.get('etag'), null, `${label} 无 ETag`);
    assert.equal(res.response.headers.get('location'), null, `${label} 无 Location`);
  }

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
  assert.equal((await publicGet(`/sub/${slug}?token=${encodeURIComponent(TOKEN)}`)).response.status, 404);
  assert.equal((await publicGet(`/sub/${slug}?token=${encodeURIComponent(NEW_TOKEN)}`)).response.status, 200);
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
  assert.equal((await publicGet(`/sub/${slug}`)).response.status, 404);
  assert.equal((await publicGet(`/sub/${slug}?token=${encodeURIComponent(NEW_TOKEN)}`)).response.status, 200);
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
  assert.equal((await publicGet(`/sub/${oldSlug}?token=${encodeURIComponent(NEW_TOKEN)}`)).response.status, 200);

  const copied = await copyLink('sub-a-renamed');
  assert.equal(copied.response.status, 200, copied.text);
  assert.ok(copied.data.url.includes(`token=${encodeURIComponent(NEW_TOKEN)}`));

  const unauth = await fetch(`${base}/api/substore/subscriptions/sub-a-renamed/link`, { method: 'POST' });
  assert.ok([401, 403].includes(unauth.status), `未登录复制接口应拒绝，实际 ${unauth.status}`);

  const deleted = await api('/api/substore/subscriptions/sub-a-renamed', { method: 'DELETE' });
  assert.equal(deleted.response.status, 200, deleted.text);
  assert.equal(hiddenAggregatesFor('sub-a-renamed').length, 0);
  assert.equal((await publicGet(`/sub/${oldSlug}?token=${encodeURIComponent(NEW_TOKEN)}`)).response.status, 404);
  assert.equal((await api('/api/substore/subscriptions/sub-a-renamed')).response.status, 404);
});

/* ------------------------------------------------------------------ */
/* AC-SUBFMT-02/03/04/05：复制链接按客户端格式与选项                    */
/* ------------------------------------------------------------------ */

test('复制链接无 body/target 缺省保持 mihomo 兼容，其他格式使用规范 id', async () => {
  await createSub('fmt-a');
  const first = await copyLink('fmt-a');
  assert.equal(first.response.status, 200, `${first.text}\n${serverLog}`);
  assert.equal(first.response.headers.get('cache-control'), 'no-store');
  const slug = hiddenAggregatesFor('fmt-a')[0].slug;
  const mihomoUrl = `${base}/sub/${slug}`;
  assert.equal(first.data.url, mihomoUrl);
  assert.equal(first.data.hasAccessToken, false);
  assert.equal(first.data.link.publicPath, `/sub/${slug}`);
  assert.deepEqual(first.data.format, { id: 'mihomo', label: 'Clash.Meta (mihomo)' });

  // 无 body / {} / 空 target / mihomo 与既有别名都返回同一条默认链接。
  for (const body of [
    {},
    { target: '' },
    { target: null },
    { target: 'mihomo' },
    { target: 'clash' },
    { target: 'ClashMeta' },
    { unknownField: 'ignored' },
  ]) {
    const copied = await copyLink('fmt-a', body);
    assert.equal(copied.response.status, 200, copied.text);
    assert.equal(copied.data.url, mihomoUrl, `body=${JSON.stringify(body)}`);
    assert.equal(copied.data.format.id, 'mihomo');
  }

  // 非 mihomo 由 slug 重新拼 /sub/<slug>?target=<规范 id>，不对默认路径做字符串替换。
  const singbox = await copyLink('fmt-a', { target: 'singbox' });
  assert.equal(singbox.data.url, `${base}/sub/${slug}?target=singbox`);
  assert.deepEqual(singbox.data.format, { id: 'singbox', label: 'sing-box' });

  const general = await copyLink('fmt-a', { target: 'base64' });
  assert.equal(general.data.url, `${base}/sub/${slug}?target=default`);
  assert.equal(general.data.format.id, 'default');

  const qx = await copyLink('fmt-a', { target: 'qx' });
  assert.equal(qx.data.url, `${base}/sub/${slug}?target=quantumultx`);
  assert.equal(qx.data.format.id, 'quantumultx');
  assert.equal(qx.data.link.publicPath, `/sub/${slug}`, 'link.publicPath 始终是默认 mihomo 路径');

  const json = await copyLink('fmt-a', { target: 'json' });
  assert.equal(json.data.url, `${base}/sub/${slug}?target=json`);
});

test('复制链接的格式选项按固定顺序追加，仅 true 生效', async () => {
  const all = await copyLink('fmt-a', {
    target: 'singbox',
    includeUnsupportedProxy: true,
    prettyYaml: true,
    noFlow: true,
  });
  assert.equal(
    all.data.url,
    `${base}/sub/${hiddenAggregatesFor('fmt-a')[0].slug}?target=singbox&includeUnsupportedProxy=true&prettyYaml=true&noFlow=true`
  );

  const partial = await copyLink('fmt-a', {
    target: 'singbox',
    includeUnsupportedProxy: false,
    prettyYaml: true,
    noFlow: true,
  });
  assert.equal(
    partial.data.url,
    `${base}/sub/${hiddenAggregatesFor('fmt-a')[0].slug}?target=singbox&prettyYaml=true&noFlow=true`
  );

  // mihomo 的默认路径在存在选项时用 ? 起头。
  const mihomoOptions = await copyLink('fmt-a', {
    includeUnsupportedProxy: true,
    prettyYaml: true,
    noFlow: true,
  });
  assert.equal(
    mihomoOptions.data.url,
    `${base}/sub/${hiddenAggregatesFor('fmt-a')[0].slug}?includeUnsupportedProxy=true&prettyYaml=true&noFlow=true`
  );

  const disabled = await copyLink('fmt-a', {
    target: 'singbox',
    includeUnsupportedProxy: true,
    prettyYaml: false,
    noFlow: false,
  });
  assert.equal(
    disabled.data.url,
    `${base}/sub/${hiddenAggregatesFor('fmt-a')[0].slug}?target=singbox&includeUnsupportedProxy=true`
  );
});

test('复制链接对访问密钥做 encodeURIComponent，有 query 时用 & 连接', async () => {
  const encodedToken = 'sub+token/=&测试';
  await createSub('fmt-token', { accessToken: encodedToken });
  const copied = await copyLink('fmt-token', { target: 'qx', prettyYaml: true });
  assert.equal(copied.response.status, 200, copied.text);
  const slug = hiddenAggregatesFor('fmt-token')[0].slug;
  assert.equal(
    copied.data.url,
    `${base}/sub/${slug}?target=quantumultx&prettyYaml=true&token=${encodeURIComponent(encodedToken)}`
  );
  assert.equal(copied.data.hasAccessToken, true);
  assert.equal(JSON.stringify(copied.data.format).includes(encodedToken), false, 'format 元数据不含 token');
  assert.equal(JSON.stringify(copied.data.link).includes(encodedToken), false, 'link 元数据不含 token');

  const mihomo = await copyLink('fmt-token');
  assert.equal(
    mihomo.data.url,
    `${base}/sub/${slug}?token=${encodeURIComponent(encodedToken)}`
  );

  // 编码后的 token 仍可通过公开链接访问。
  const publicRes = await publicGet(
    `/sub/${slug}?target=singbox&token=${encodeURIComponent(encodedToken)}`
  );
  assert.equal(publicRes.response.status, 200, publicRes.text);
});

test('未知格式与非法选项返回 400，且不创建或修改隐藏链接', async () => {
  await createSub('fmt-unknown');
  assert.equal(hiddenAggregatesFor('fmt-unknown').length, 0);
  for (const body of [
    { target: 'not-a-format' },
    { target: 'ClashMetaXX' },
    { target: 42 },
    { target: { id: 'singbox' } },
  ]) {
    const res = await copyLink('fmt-unknown', body);
    assert.equal(res.response.status, 400, `body=${JSON.stringify(body)} ${res.text}`);
    assert.equal(res.data.error.message, '不支持的订阅格式');
    assert.equal(hiddenAggregatesFor('fmt-unknown').length, 0, '未知格式不得创建隐藏链接');
  }

  await createSub('fmt-opt');
  for (const body of [
    { target: 'singbox', includeUnsupportedProxy: 'true' },
    { target: 'singbox', prettyYaml: 1 },
    { target: 'singbox', noFlow: null },
  ]) {
    const res = await copyLink('fmt-opt', body);
    assert.equal(res.response.status, 400, `body=${JSON.stringify(body)} ${res.text}`);
    assert.equal(res.data.error.message, '订阅格式选项不合法');
    assert.equal(hiddenAggregatesFor('fmt-opt').length, 0, '非法选项不得创建隐藏链接');
  }

  // 已存在的隐藏链接与 token 在错误请求前后保持不变。
  const safeSlug = hiddenAggregatesFor('fmt-token')[0].slug;
  const safeToken = hiddenAggregatesFor('fmt-token')[0].access_token;
  const before = JSON.stringify(hiddenAggregatesFor('fmt-token'));
  const badTarget = await copyLink('fmt-token', { target: 'nope' });
  assert.equal(badTarget.response.status, 400);
  const badOption = await copyLink('fmt-token', { target: 'singbox', prettyYaml: 'yes' });
  assert.equal(badOption.response.status, 400);
  assert.equal(JSON.stringify(hiddenAggregatesFor('fmt-token')), before, '错误请求不得修改隐藏链接');
  assert.equal(hiddenAggregatesFor('fmt-token')[0].slug, safeSlug);
  assert.equal(hiddenAggregatesFor('fmt-token')[0].access_token, safeToken);
});

test('复制链接错误顺序：订阅不存在 404、停用 400 先于格式校验；未登录拒绝', async () => {
  const missing = await copyLink('fmt-missing', { target: 'nope' });
  assert.equal(missing.response.status, 404, missing.text);

  await createSub('fmt-off');
  const disabled = await api('/api/substore/subscriptions/fmt-off/enabled', {
    method: 'PATCH',
    body: { enabled: false },
  });
  assert.equal(disabled.response.status, 200, disabled.text);
  const off = await copyLink('fmt-off', { target: 'nope' });
  assert.equal(off.response.status, 400, off.text);
  assert.match(off.data.error.message, /代理订阅停用，请先启用后再创建公开链接/);
  assert.equal(hiddenAggregatesFor('fmt-off').length, 0, '停用订阅不得创建隐藏链接');

  const unauth = await fetch(`${base}/api/substore/subscriptions/fmt-a/link`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ target: 'singbox' }),
  });
  assert.ok([401, 403].includes(unauth.status), `未登录复制接口应拒绝，实际 ${unauth.status}`);

  const badJson = await fetch(`${base}/api/substore/subscriptions/fmt-a/link`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: '{not-json',
  });
  assert.equal(badJson.status, 400);
});

test('复制链接审计只记录 target/选项/created/hasAccessToken，不记录 URL/token', async () => {
  const token = 'sub+token/=&测试';
  const auditCopy = await copyLink('fmt-token', {
    target: 'qx',
    includeUnsupportedProxy: true,
    prettyYaml: true,
    noFlow: true,
  });
  assert.equal(auditCopy.response.status, 200, auditCopy.text);
  const row = db
    .prepare("SELECT detail FROM audit_logs WHERE action = 'subscription.link' ORDER BY id DESC LIMIT 1")
    .get();
  assert.ok(row, '应写入 subscription.link 审计');
  const detail = JSON.parse(row.detail);
  assert.equal(detail.target, 'quantumultx', '审计记录规范格式 id');
  assert.equal(detail.includeUnsupportedProxy, true);
  assert.equal(detail.prettyYaml, true);
  assert.equal(detail.noFlow, true);
  assert.equal(detail.hasAccessToken, true);
  assert.equal(typeof detail.created, 'boolean');
  assert.equal(row.detail.includes(token), false, '审计 detail 不含 token');
  assert.equal(row.detail.includes(encodeURIComponent(token)), false, '审计 detail 不含编码 token');
  assert.equal(row.detail.includes('/sub/'), false, '审计 detail 不含完整链接');
  assert.deepEqual(Object.keys(detail).sort(), [
    'created',
    'hasAccessToken',
    'includeUnsupportedProxy',
    'noFlow',
    'prettyYaml',
    'target',
  ]);

  const alias = await copyLink('fmt-a', { target: 'clash' });
  assert.equal(alias.response.status, 200, alias.text);
  const aliasRow = db
    .prepare("SELECT detail FROM audit_logs WHERE action = 'subscription.link' ORDER BY id DESC LIMIT 1")
    .get();
  assert.equal(JSON.parse(aliasRow.detail).target, 'mihomo', '别名审计记录规范 id');
  assert.equal(JSON.parse(aliasRow.detail).hasAccessToken, false);
});

test('复制链接接口不因未知 target 或选项触发订阅引擎转换请求', async () => {
  const downloads = () =>
    engineState.requests.filter((entry) => entry.path.startsWith('/download/')).length;
  const before = downloads();
  await copyLink('fmt-a', { target: 'nope' });
  await copyLink('fmt-a', { target: 'singbox', noFlow: 'yes' });
  assert.equal(downloads(), before, '错误请求不应触发订阅转换');
});
