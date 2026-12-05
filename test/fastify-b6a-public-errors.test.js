/*
 * B6a 返工（prep M1）：公开订阅外部错误形态。
 *
 * 旧入口在框架级解析失败（非法百分号/超长路径参数）时是 404 纯文本；非法 query
 * （?token=%zz / ?target=%zz）进入公开 handler 后输出 404/400 文本。3.0 入口
 * 不得把这些公开家族请求改写成 3.0 JSON 400/414/415。
 *
 * 用真实回环端口 + 临时 3.0 库/静态根/secret.key；聚合行直接写临时库（不触达
 * Sub-Store 引擎），只验证错误路径。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildApp } from '../src/composition/fastify-app.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import { initDb } from '../src/platform/db.js';
import { rawRequest } from './helpers/b4-raw-http.js';
import { seedAggregate } from './helpers/b3b-seed.js';

const TOKEN = 'fixture-access-token';
const SUB_SLUG = 'b6a-error-sub';
const LONG = 'a'.repeat(5000);
const PUBLIC_FAMILIES = ['/sub', '/profile', '/rules', '/tvbox', '/booksource', '/opml', '/raw'];

let app = null;
let db = null;
let dataDir = '';
let staticRoot = '';
let port = 0;

test.before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-b6a-public-err-'));
  fs.chmodSync(dataDir, 0o700);
  generateSecretKey(path.join(dataDir, 'secret.key'));
  staticRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-b6a-static-'));
  fs.writeFileSync(path.join(staticRoot, 'index.html'), '<!doctype html><title>fixture</title>');
  ({ db } = initDb({ dataDir }));
  seedAggregate(db, {
    slug: SUB_SLUG,
    name: 'B6a 公开错误夹具',
    kind: 'substore',
    access_token: TOKEN,
    enabled: 1,
  });
  app = await buildApp({ db, dataDir, staticRoot });
  const address = await app.listen({ port: 0, host: '127.0.0.1' });
  port = Number(new URL(address).port);
});

test.after(async () => {
  try {
    await app?.close();
  } finally {
    try {
      db?.close();
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
      fs.rmSync(staticRoot, { recursive: true, force: true });
    }
  }
});

function get(pathname, options = {}) {
  return rawRequest(port, { path: pathname, ...options });
}

function assertNoJsonEnvelope(response, label) {
  assert.equal(String(response.headers['content-type']).includes('application/json'), false, label);
  assert.equal(response.text.includes('"error"'), false, `${label} 不得输出 3.0 JSON 错误体`);
}

/** 公开面纯文本 404：旧协议状态/头/体；无 CORS/ETag/Last-Modified/405。 */
function assertPlain404(response, label) {
  assert.equal(response.status, 404, `${label} status`);
  assert.equal(response.headers['content-type'], 'text/plain; charset=utf-8', `${label} type`);
  assert.equal(response.text, 'Not Found', `${label} body`);
  assert.equal(response.headers['cache-control'], 'no-store', `${label} cache-control`);
  assert.equal(response.headers['x-content-type-options'], 'nosniff', `${label} nosniff`);
  assert.equal(response.headers.etag, undefined, `${label} 不应有 ETag`);
  assert.equal(response.headers['last-modified'], undefined, `${label} 不应有 Last-Modified`);
  assert.equal(response.headers['access-control-allow-origin'], undefined, `${label} 不应有 CORS`);
  assert.equal(response.headers.allow, undefined, `${label} 不应是 405`);
  assertNoJsonEnvelope(response, label);
}

function assertPlainText(response, status, text, label) {
  assert.equal(response.status, status, `${label} status`);
  assert.equal(response.headers['content-type'], 'text/plain; charset=utf-8', `${label} type`);
  assert.equal(response.text, text, `${label} body`);
  assert.equal(response.headers['cache-control'], 'no-store', `${label} cache-control`);
  assert.equal(response.headers.etag, undefined, `${label} 不应有 ETag`);
  assert.equal(response.headers['access-control-allow-origin'], undefined, `${label} 不应有 CORS`);
  assertNoJsonEnvelope(response, label);
}

function familyPath(family, suffix) {
  return `${family}/${suffix}`;
}

test('非法百分号：7 个公开家族 GET 纯文本 404（含 /deck 前缀），HEAD 同头空 body', async () => {
  for (const family of PUBLIC_FAMILIES) {
    const pathname = familyPath(family, family === '/profile' ? '%zz.yaml' : '%zz');
    const response = await get(pathname);
    assertPlain404(response, pathname);
    const head = await get(pathname, { method: 'HEAD' });
    assert.equal(head.status, 404, `${pathname} HEAD status`);
    assert.equal(head.text, '', `${pathname} HEAD 空 body`);
    assert.equal(
      head.headers['content-type'],
      'text/plain; charset=utf-8',
      `${pathname} HEAD type`,
    );
    assert.equal(head.headers['cache-control'], 'no-store', `${pathname} HEAD cache-control`);
    assert.equal(head.headers['content-length'], response.headers['content-length']);
    assert.equal(head.headers.etag, undefined);
    assert.equal(head.headers['access-control-allow-origin'], undefined);
  }
  assertPlain404(await get('/deck/sub/%zz'), '/deck/sub/%zz');
  assertPlain404(await get('/deck/rules/%zz'), '/deck/rules/%zz');
});

test('超长路径参数：公开家族 404 纯文本，不是 414 JSON', async () => {
  for (const family of PUBLIC_FAMILIES) {
    const pathname = familyPath(family, family === '/profile' ? `${LONG}.yaml` : LONG);
    const response = await get(pathname);
    assertPlain404(response, `${family} 超长段`);
    assert.notEqual(response.status, 414, `${family} 不得是 414`);
  }
  const deck = await get(`/deck/sub/${LONG}`);
  assertPlain404(deck, '/deck/sub 超长段');
});

test('非法 query：错误 token 仍 404 文本；合法 token + 非法 target 为 400 文本', async () => {
  const badToken = await get(`/sub/${SUB_SLUG}?token=%zz`);
  assertPlain404(badToken, 'query token=%zz');

  const badTokenHead = await get(`/sub/${SUB_SLUG}?token=%zz`, { method: 'HEAD' });
  assert.equal(badTokenHead.status, 404);
  assert.equal(badTokenHead.text, '');

  const badTarget = await get(`/sub/${SUB_SLUG}?token=${encodeURIComponent(TOKEN)}&target=%zz`);
  assertPlainText(badTarget, 400, 'Unsupported Format', 'query target=%zz');

  const badTargetHead = await get(
    `/sub/${SUB_SLUG}?token=${encodeURIComponent(TOKEN)}&target=%zz`,
    { method: 'HEAD' },
  );
  assert.equal(badTargetHead.status, 400);
  assert.equal(badTargetHead.text, '');
});

test('非 GET/HEAD 与 /deck 前缀：公开路径仍是纯文本 404，不新增 405/OPTIONS/415', async () => {
  assertPlain404(await get(`/sub/${SUB_SLUG}`, { method: 'POST' }), 'POST /sub/<slug>');
  assertPlain404(
    await get(`/sub/${SUB_SLUG}`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: 'x',
    }),
    'POST text/plain 不得被 415 拦截',
  );
  assertPlain404(await get(`/sub/${SUB_SLUG}`, { method: 'OPTIONS' }), 'OPTIONS /sub/<slug>');
  assertPlain404(await get('/sub/%zz', { method: 'POST' }), 'POST /sub/%zz');
  assertPlain404(await get(`/deck/sub/${SUB_SLUG}`), '/deck/sub/<slug>');
  assertPlain404(await get(`/deck/sub/${SUB_SLUG}`, { method: 'POST' }), 'POST /deck/sub/<slug>');
});

test('对照：管理 API 404 仍是 3.0 JSON；/health 非 GET/HEAD 仍 405', async () => {
  const api = await get('/api/v1/does-not-exist');
  assert.equal(api.status, 404);
  assert.equal(api.headers['content-type'], 'application/json; charset=utf-8');
  const body = JSON.parse(api.text);
  assert.equal(body.error.code, 'not_found');
  assert.ok(body.error.requestId);

  const longApi = await get(`/api/v1/hosts/${LONG}`);
  assert.equal(longApi.status, 414);
  assert.equal(JSON.parse(longApi.text).error.code, 'uri_too_long');

  // 近似前缀不命中公开家族（严格段边界），仍是 3.0 框架错误出口。
  for (const nearPrefix of ['/submarine/%zz', '/profilex/%zz', '/rawfeed/%zz']) {
    const near = await get(nearPrefix);
    assert.equal(near.status, 400, `${nearPrefix} status`);
    assert.equal(near.headers['content-type'], 'application/json; charset=utf-8');
    assert.equal(JSON.parse(near.text).error.code, 'invalid_query');
  }

  const health = await get('/health', { method: 'POST' });
  assert.equal(health.status, 405);
  assert.equal(health.headers.allow, 'GET, HEAD');
  assert.equal(health.text, 'Method Not Allowed');
});
