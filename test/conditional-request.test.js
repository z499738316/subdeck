import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { ifNoneMatchMatches } from '../src/http/http-conditional.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-conditional-test-'));

let child = null;
let base = '';
let cookie = '';
let serverLog = '';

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
  let json;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { response, text, json };
}

function publicGet(pathname, headers = {}, method = 'GET') {
  return fetch(`${base}${pathname}`, { method, headers });
}

test.before(async () => {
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
      SUB_DECK_HOLIDAY_SCHEDULER: '0',
      ADMIN_PASSWORD: '',
      AI_THINKING_MODE: 'off',
      TRUST_PROXY: '127.0.0.1',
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
    body: { username: 'condtest', password: 'cond-password-123' },
  });
  assert.equal(setup.response.status, 201, setup.text);
  cookie = setup.response.headers
    .getSetCookie()
    .map((item) => item.split(';')[0])
    .join('; ');
});

test.after(async () => {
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
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('If-None-Match 弱比较：强弱标签、多值、通配与非法值', () => {
  // 强弱标签 opaque 相同即匹配。
  assert.equal(ifNoneMatchMatches('"abc"', '"abc"'), true);
  assert.equal(ifNoneMatchMatches('W/"abc"', '"abc"'), true);
  assert.equal(ifNoneMatchMatches('"abc"', 'W/"abc"'), true);
  assert.equal(ifNoneMatchMatches('W/"abc"', 'W/"abc"'), true);
  // 逗号分隔多值，任意一项匹配即可。
  assert.equal(ifNoneMatchMatches('"x", W/"abc", "y"', '"abc"'), true);
  assert.equal(ifNoneMatchMatches('  "x" ,"abc"  ', '"abc"'), true);
  // 通配。
  assert.equal(ifNoneMatchMatches('*', '"abc"'), true);
  assert.equal(ifNoneMatchMatches('*', 'W/"abc"'), true);
  assert.equal(ifNoneMatchMatches('"x", *', '"abc"'), true);
  // 不匹配 / 大小写敏感。
  assert.equal(ifNoneMatchMatches('"x"', '"abc"'), false);
  assert.equal(ifNoneMatchMatches('"ABC"', '"abc"'), false);
  // 空值与非法值忽略。
  assert.equal(ifNoneMatchMatches('', '"abc"'), false);
  assert.equal(ifNoneMatchMatches('   ', '"abc"'), false);
  assert.equal(ifNoneMatchMatches(undefined, '"abc"'), false);
  assert.equal(ifNoneMatchMatches(null, '"abc"'), false);
  assert.equal(ifNoneMatchMatches(42, '"abc"'), false);
  assert.equal(ifNoneMatchMatches('*', ''), false);
  assert.equal(ifNoneMatchMatches('*', undefined), false);
  assert.equal(ifNoneMatchMatches('"abc"', 'abc'), false);
  assert.equal(ifNoneMatchMatches('garbage, "abc"', '"abc"'), true);
  assert.equal(ifNoneMatchMatches('W/"abc', '"abc"'), false);
  assert.equal(ifNoneMatchMatches('"abc"x', '"abc"'), false);
  assert.equal(ifNoneMatchMatches('"abc" "def"', '"abc"'), false);
  // 引号内逗号不切分。
  assert.equal(ifNoneMatchMatches('"a,b"', '"a,b"'), true);
  assert.equal(ifNoneMatchMatches('"a,b"', '"a"'), false);
  assert.equal(ifNoneMatchMatches('"*"', '"abc"'), false);
  // 数组形式的重复请求头。
  assert.equal(ifNoneMatchMatches(['W/"abc"'], '"abc"'), true);
  assert.equal(ifNoneMatchMatches(['"x"', '"abc"'], '"abc"'), true);
  assert.equal(ifNoneMatchMatches(['"x"', '"y"'], '"abc"'), false);
});

async function createResource(body) {
  const result = await api('/api/resources', { method: 'POST', body });
  assert.equal(result.response.status, 201, result.text);
  return result.json.resource;
}

async function createConditionalRequestResource() {
  const resource = await createResource({
    name: '条件请求规则',
    slug: 'cond-rules',
    kind: 'rules',
    ruleType: 'proxy',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    content: 'DOMAIN-SUFFIX,cond.example,PROXY\n',
    enabled: true,
  });
  // 资源直链已停用：条件请求行为在规则聚合公开路径上验证。
  assert.equal(Object.hasOwn(resource, 'publicPath'), false);
  assert.equal((await publicGet('/rules/proxy/cond-rules.list')).status, 404);
  const aggregate = await api('/api/aggregates', {
    method: 'POST',
    body: {
      name: '条件请求规则聚合',
      slug: 'cond-rules-agg',
      kind: 'rules',
      config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
      ruleIds: [resource.id],
    },
  });
  assert.equal(aggregate.response.status, 201, aggregate.text);
  const publicPath = '/rules/proxy/cond-rules-agg.list';

  const first = await publicGet(publicPath);
  assert.equal(first.status, 200);
  const body = await first.text();
  assert.match(body, /cond\.example/);
  const etag = first.headers.get('etag');
  assert.ok(etag && etag.startsWith('"') && !etag.startsWith('W/'), '应用应发强 ETag');
  assert.equal(first.headers.get('cache-control'), 'no-cache');
  assert.equal(first.headers.get('access-control-allow-origin'), '*');
  return { resource, publicPath, etag };
}

async function assertConditionalRequestBehavior(resource, publicPath, etag) {
  const strong = await publicGet(publicPath, { 'if-none-match': etag });
  assert.equal(strong.status, 304);
  assert.equal(await strong.text(), '');
  assert.equal(strong.headers.get('etag'), etag);
  assert.equal(strong.headers.get('cache-control'), 'no-cache');
  assert.equal(strong.headers.get('access-control-allow-origin'), '*');
  assert.equal(strong.headers.get('x-content-type-options'), 'nosniff');

  const weak = await publicGet(publicPath, { 'if-none-match': `W/${etag}` });
  assert.equal(weak.status, 304);

  const multi = await publicGet(publicPath, { 'if-none-match': `"stale", W/${etag}, "other"` });
  assert.equal(multi.status, 304);

  const wildcard = await publicGet(publicPath, { 'if-none-match': '*' });
  assert.equal(wildcard.status, 304);

  const wrong = await publicGet(publicPath, { 'if-none-match': '"stale"' });
  assert.equal(wrong.status, 200);
  assert.match(await wrong.text(), /cond\.example/);

  const headNotModified = await publicGet(publicPath, { 'if-none-match': `W/${etag}` }, 'HEAD');
  assert.equal(headNotModified.status, 304);
  assert.equal(await headNotModified.text(), '');

  const headPlain = await publicGet(publicPath, {}, 'HEAD');
  assert.equal(headPlain.status, 200);
  assert.equal(await headPlain.text(), '');

  // 内容变化必须返回 200 和新 ETag，不能误判 304。
  const updated = await api(`/api/resources/${resource.id}`, {
    method: 'PUT',
    body: { content: 'DOMAIN-SUFFIX,cond2.example,PROXY\n' },
  });
  assert.equal(updated.response.status, 200, updated.text);
  const changed = await publicGet(publicPath, { 'if-none-match': etag });
  assert.equal(changed.status, 200);
  assert.match(await changed.text(), /cond2\.example/);
  const newEtag = changed.headers.get('etag');
  assert.ok(newEtag);
  assert.notEqual(newEtag, etag);
  assert.equal((await publicGet(publicPath, { 'if-none-match': newEtag })).status, 304);
}

test('公开聚合：弱 ETag/多值/通配 304，错误值 200，内容变化新 ETag，304 头完整', async () => {
  const { resource, publicPath, etag } = await createConditionalRequestResource();
  await assertConditionalRequestBehavior(resource, publicPath, etag);
});

async function createSecretAggregateFixture() {
  const secret = await createResource({
    name: '条件请求密钥规则',
    slug: 'cond-secret',
    kind: 'rules',
    ruleType: 'proxy',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    content: 'DOMAIN-SUFFIX,secret.example,PROXY\n',
    // 资源 accessToken 输入被忽略；token 只配置在聚合上。
    accessToken: 'cond-secret-value',
    enabled: true,
  });
  const aggregate = await api('/api/aggregates', {
    method: 'POST',
    body: {
      name: '条件请求密钥聚合',
      slug: 'cond-secret-agg',
      kind: 'rules',
      config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
      ruleIds: [secret.id],
      accessToken: 'cond-secret-value',
    },
  });
  assert.equal(aggregate.response.status, 201, aggregate.text);
  return { aggregate, publicPath: '/rules/proxy/cond-secret-agg.list' };
}

async function assertSecretAggregateAccess(publicPath, aggregate) {
  // 旧资源直链即使带旧 token 也 404。
  for (const query of ['', '?token=cond-secret-value', '?token=wrong-token']) {
    assert.equal((await publicGet(`/rules/proxy/cond-secret.list${query}`)).status, 404, query);
  }

  assert.equal((await publicGet(publicPath)).status, 404);
  const authorized = await publicGet(`${publicPath}?token=cond-secret-value`);
  assert.equal(authorized.status, 200);
  await authorized.text();
  const etag = authorized.headers.get('etag');
  assert.ok(etag);

  assert.equal(
    (await publicGet(`${publicPath}?token=wrong-token`, { 'if-none-match': etag })).status,
    404,
  );
  assert.equal((await publicGet(publicPath, { 'if-none-match': etag })).status, 404);

  const disabled = await api(`/api/aggregates/${aggregate.json.aggregate.id}/enabled`, {
    method: 'PATCH',
    body: { enabled: false, revision: aggregate.json.aggregate.revision },
  });
  assert.equal(disabled.response.status, 200, disabled.text);
  assert.equal(
    (await publicGet(`${publicPath}?token=cond-secret-value`, { 'if-none-match': etag })).status,
    404,
  );
}

async function assertNoConditionalForUnknownAndApi() {
  assert.equal(
    (await publicGet('/rules/proxy/no-such-resource.list', { 'if-none-match': '*' })).status,
    404,
  );
  const apiResponse = await fetch(`${base}/api/auth/me`, {
    headers: { 'if-none-match': '*' },
  });
  assert.notEqual(apiResponse.status, 304);
  assert.match(apiResponse.headers.get('cache-control') || '', /no-store/);
  await apiResponse.text();
}

test('鉴权与 404 优先于 304：错误 token、停用聚合、旧资源路径均 404', async () => {
  const { aggregate, publicPath } = await createSecretAggregateFixture();
  await assertSecretAggregateAccess(publicPath, aggregate);
  await assertNoConditionalForUnknownAndApi();
});

async function createConditionalStatusPage() {
  const service = await api('/api/family/services', {
    method: 'POST',
    body: {
      name: '条件状态页服务',
      group: '条件分组',
      url: 'http://127.0.0.1:9/status-check',
      allowPrivate: true,
      intervalSeconds: 300,
      enabled: true,
    },
  });
  assert.equal(service.response.status, 201, service.text);
  const serviceId = service.json.service.id;

  const enabled = await api('/api/family/status-page', {
    method: 'PUT',
    body: { enabled: true, slug: 'cond-status' },
  });
  assert.equal(enabled.response.status, 200, enabled.text);
  const token = enabled.json.token;
  assert.ok(token);
  const publicPath = `/status/cond-status?token=${encodeURIComponent(token)}`;

  const first = await publicGet(publicPath);
  assert.equal(first.status, 200);
  const html = await first.text();
  assert.ok(html.includes('条件状态页服务'));
  assert.ok(!html.includes(token));
  const etag = first.headers.get('etag');
  assert.ok(etag);
  return { serviceId, token, publicPath, etag };
}

async function assertConditionalStatusPageHeaders({ serviceId, token, publicPath, etag }) {
  const notModified = await publicGet(publicPath, { 'if-none-match': `W/${etag}` });
  assert.equal(notModified.status, 304);
  assert.equal(await notModified.text(), '');
  assert.equal(notModified.headers.get('etag'), etag);
  assert.equal(notModified.headers.get('cache-control'), 'no-cache');
  assert.equal(notModified.headers.get('access-control-allow-origin'), '*');
  assert.equal(notModified.headers.get('x-content-type-options'), 'nosniff');
  assert.match(notModified.headers.get('content-security-policy') || '', /default-src 'none'/);
  assert.equal(notModified.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(notModified.headers.get('x-robots-tag'), 'noindex, nofollow');
  const headerDump = [...notModified.headers].map(([key, value]) => `${key}: ${value}`).join('\n');
  assert.ok(!headerDump.includes(token), '304 响应头不得包含 token');

  // 错误/缺失 token 即使 ETag 正确也必须 404。
  assert.equal(
    (await publicGet('/status/cond-status?token=wrong-token', { 'if-none-match': etag })).status,
    404,
  );
  assert.equal((await publicGet('/status/cond-status', { 'if-none-match': etag })).status, 404);
  assert.equal(
    (await publicGet('/status/other-status?token=x', { 'if-none-match': etag })).status,
    404,
  );

  const head = await publicGet(publicPath, { 'if-none-match': `W/${etag}` }, 'HEAD');
  assert.equal(head.status, 304);
  assert.equal(await head.text(), '');

  // 内容变化返回 200 和新 ETag。
  const renamed = await api(`/api/family/services/${serviceId}`, {
    method: 'PUT',
    body: { name: '条件状态页服务已更新' },
  });
  assert.equal(renamed.response.status, 200, renamed.text);
  const changed = await publicGet(publicPath, { 'if-none-match': etag });
  assert.equal(changed.status, 200);
  const changedHtml = await changed.text();
  assert.ok(changedHtml.includes('条件状态页服务已更新'));
  assert.ok(!changedHtml.includes(token));
  assert.notEqual(changed.headers.get('etag'), etag);
}

test('公开状态页：弱 ETag 304 保留 CSP/noindex/CORS，且无 token 泄露', async () => {
  const scenario = await createConditionalStatusPage();
  await assertConditionalStatusPageHeaders(scenario);
});
