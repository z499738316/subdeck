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
import type { Database } from 'node:sqlite';
import type { BuiltApp } from '../src/composition/fastify-app.js';
import { buildApp } from '../src/composition/fastify-app.js';
import { AGGREGATE_FORMAT_LIST } from '../src/modules/b3b/aggregates/links.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import { initDb } from '../src/platform/db.js';
import { rawRequest } from './helpers/b4-raw-http.ts';
import { registerSeedSecretKey, seedAggregate } from './helpers/b3b-seed.ts';

type RawOptions = { method?: string; headers?: Record<string, string>; body?: string };
type RawResponse = {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  text: string;
  raw: Buffer;
};

const TOKEN = 'fixture-access-token';
const SUB_SLUG = 'b6a-error-sub';
const LONG = 'a'.repeat(5000);
const PUBLIC_FAMILIES = ['/sub', '/profile', '/rules', '/tvbox', '/booksource', '/opml', '/raw'];
const EXPIRED_PAST = '2000-01-01T00:00:00.000Z';
const EXPIRED_NODE_NAME = '当前订阅已到期停止';
const EXPIRED_OPEN_SLUG = 'b6a-expired-open';
const EXPIRED_TOKEN_SLUG = 'b6a-expired-token';
const EXPIRED_TOKEN = 'b6a-expired-token-value';
const EXPIRED_OFF_SLUG = 'b6a-expired-off';
const EXPIRED_RULES_SLUG = 'b6a-expired-rules';

let app: BuiltApp | null = null;
let db: Database | null = null;
let dataDir = '';
let staticRoot = '';
let port = 0;

test.before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-b6a-public-err-'));
  fs.chmodSync(dataDir, 0o700);
  const seedKey = generateSecretKey(path.join(dataDir, 'secret.key'));
  staticRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-b6a-static-'));
  fs.writeFileSync(path.join(staticRoot, 'index.html'), '<!doctype html><title>fixture</title>');
  ({ db } = initDb({ dataDir }));
  registerSeedSecretKey(db, seedKey);
  seedAggregate(db, {
    slug: SUB_SLUG,
    name: 'B6a 公开错误夹具',
    kind: 'substore',
    access_token: TOKEN,
    enabled: 1,
  });
  seedAggregate(db, {
    slug: EXPIRED_OPEN_SLUG,
    name: '到期开放订阅',
    kind: 'substore',
    enabled: 1,
    expires_at: EXPIRED_PAST,
  });
  seedAggregate(db, {
    slug: EXPIRED_TOKEN_SLUG,
    name: '到期密钥订阅',
    kind: 'substore',
    enabled: 1,
    expires_at: EXPIRED_PAST,
    access_token: EXPIRED_TOKEN,
  });
  seedAggregate(db, {
    slug: EXPIRED_OFF_SLUG,
    name: '到期手动停用订阅',
    kind: 'substore',
    enabled: 0,
    expires_at: EXPIRED_PAST,
  });
  seedAggregate(db, {
    slug: EXPIRED_RULES_SLUG,
    name: '到期规则聚合',
    kind: 'rules',
    enabled: 1,
    expires_at: EXPIRED_PAST,
    config: JSON.stringify({ ruleType: 'proxy', behavior: 'classical', format: 'text' }),
  });
  app = await buildApp({ db, dataDir, staticRoot });
  const address = (await app.listen({ port: 0, host: '127.0.0.1' })) as string;
  port = Number(new URL(address).port);
});

test.after(async () => {
  try {
    await app?.close?.();
  } finally {
    try {
      db?.close();
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
      fs.rmSync(staticRoot, { recursive: true, force: true });
    }
  }
});

function get(pathname: string, options: RawOptions = {}) {
  return rawRequest(port, { path: pathname, ...options }) as Promise<RawResponse>;
}

function assertNoJsonEnvelope(response: RawResponse, label: string) {
  assert.equal(String(response.headers['content-type']).includes('application/json'), false, label);
  assert.equal(response.text.includes('"error"'), false, `${label} 不得输出 3.0 JSON 错误体`);
}

/** 公开面纯文本 404：状态/体/缓存头；ETag/CORS 由插件统一追加。 */
function assertPlain404(response: RawResponse, label: string) {
  assert.equal(response.status, 404, `${label} status`);
  assert.equal(response.headers['content-type'], 'text/plain; charset=utf-8', `${label} type`);
  assert.equal(response.text, 'Not Found', `${label} body`);
  assert.equal(response.headers['cache-control'], 'no-store', `${label} cache-control`);
  assert.equal(response.headers['x-content-type-options'], 'nosniff', `${label} nosniff`);

  assert.equal(response.headers['last-modified'], undefined, `${label} 不应有 Last-Modified`);

  assert.equal(response.headers.allow, undefined, `${label} 不应是 405`);
  assertNoJsonEnvelope(response, label);
}

function assertPlainText(response: RawResponse, status: number, text: string, label: string) {
  assert.equal(response.status, status, `${label} status`);
  assert.equal(response.headers['content-type'], 'text/plain; charset=utf-8', `${label} type`);
  assert.equal(response.text, text, `${label} body`);
  assert.equal(response.headers['cache-control'], 'no-store', `${label} cache-control`);

  assertNoJsonEnvelope(response, label);
}

function familyPath(family: string, suffix: string) {
  return `${family}/${suffix}`;
}

test('非法百分号：7 个公开家族 GET 纯文本 404，HEAD 同头空 body', async () => {
  for (const family of PUBLIC_FAMILIES) {
    const pathname = familyPath(family, '%zz');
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
  }
});

test('超长路径参数：公开家族 404 纯文本，不是 414 JSON', async () => {
  for (const family of PUBLIC_FAMILIES) {
    const pathname = familyPath(family, LONG);
    const response = await get(pathname);
    assertPlain404(response, `${family} 超长段`);
    assert.notEqual(response.status, 414, `${family} 不得是 414`);
  }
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

test('非 GET/HEAD：公开路径仍是纯文本 404，不新增 405/OPTIONS/415', async () => {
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
  // 4.1 起旧 /deck 前缀已整体 404，公开家族不再有 /deck 形态。
  assertPlain404(await get(`/sub/${SUB_SLUG}.yaml`, { method: 'GET' }), 'GET /sub/<slug>.yaml');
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

test('到期订阅默认 target 返回 mihomo 占位订阅，不触达订阅引擎与内容快照', async () => {
  const res = await get(`/sub/${EXPIRED_OPEN_SLUG}`);
  assert.equal(res.status, 200, res.text);
  assert.equal(res.headers['content-type'], 'text/yaml; charset=utf-8');
  assert.match(res.text, /proxies:/);
  assert.ok(res.text.includes(EXPIRED_NODE_NAME));
  assert.equal(res.headers['x-subdeck-format'], 'mihomo');
  assert.equal(res.headers['x-subdeck-mode'], 'expired');
  assert.equal(res.headers['x-subdeck-expired'], '1');
  assert.equal(res.headers['x-subdeck-cache'], undefined);
  assert.equal(res.headers['cache-control'], 'no-cache');
  assert.equal(res.headers['access-control-allow-origin'], '*');
  if (!db) throw new Error('db 未初始化');
  const row = db.prepare('SELECT COUNT(*) AS c FROM subscription_content_cache').get() as {
    c: number;
  };
  assert.equal(Number(row.c), 0);
});

test('到期订阅全部 target 格式均返回含提示节点的占位内容', async () => {
  for (const format of AGGREGATE_FORMAT_LIST) {
    const res = await get(`/sub/${EXPIRED_OPEN_SLUG}?target=${format.id}`);
    assert.equal(res.status, 200, `${format.id}: ${res.text}`);
    assert.equal(res.headers['content-type'], format.contentType, `${format.id} content-type`);
    assert.equal(res.headers['x-subdeck-format'], format.id, `${format.id} format`);
    assert.equal(res.headers['x-subdeck-mode'], 'expired', `${format.id} mode`);
    assert.equal(res.headers['x-subdeck-expired'], '1', `${format.id} expired`);
    assert.equal(res.headers['x-subdeck-cache'], undefined, `${format.id} 无缓存头`);
    let body = res.text;
    if (format.id === 'v2ray' || format.id === 'shadowrocket' || format.id === 'default') {
      body = Buffer.from(res.text, 'base64').toString('utf8');
    }
    if (['uri', 'v2ray', 'shadowrocket', 'default'].includes(format.id)) {
      body = decodeURIComponent(body);
    }
    assert.ok(body.includes(EXPIRED_NODE_NAME), `${format.id} 包含提示节点名称`);
  }
  const singbox = JSON.parse((await get(`/sub/${EXPIRED_OPEN_SLUG}?target=singbox`)).text) as {
    outbounds?: Array<{ tag?: string }>;
  };
  assert.equal(singbox.outbounds?.[0]?.tag, EXPIRED_NODE_NAME);
  const plain = JSON.parse((await get(`/sub/${EXPIRED_OPEN_SLUG}?target=json`)).text) as Array<{
    name?: string;
  }>;
  assert.equal(plain[0]?.name, EXPIRED_NODE_NAME);
});

test('到期订阅鉴权与格式校验：缺/错 token 404，非法格式 400，合法 token 返回占位', async () => {
  const missing = await get(`/sub/${EXPIRED_TOKEN_SLUG}`);
  assert.equal(missing.status, 404);
  assert.equal(missing.text, 'Not Found');
  const wrong = await get(`/sub/${EXPIRED_TOKEN_SLUG}?token=wrong`);
  assert.equal(wrong.status, 404);
  assert.equal(wrong.text, 'Not Found');
  const badFormat = await get(`/sub/${EXPIRED_TOKEN_SLUG}?token=${EXPIRED_TOKEN}&target=bad`);
  assert.equal(badFormat.status, 400);
  assert.equal(badFormat.text, 'Unsupported Format');
  const ok = await get(`/sub/${EXPIRED_TOKEN_SLUG}?token=${EXPIRED_TOKEN}`);
  assert.equal(ok.status, 200, ok.text);
  assert.ok(ok.text.includes(EXPIRED_NODE_NAME));
  assert.equal(ok.headers['x-subdeck-expired'], '1');
});

test('到期订阅手动停用仍 404；非订阅聚合到期仍 404', async () => {
  const off = await get(`/sub/${EXPIRED_OFF_SLUG}`);
  assert.equal(off.status, 404);
  assert.equal(off.text, 'Not Found');
  const rules = await get(`/rules/proxy/${EXPIRED_RULES_SLUG}`);
  assert.equal(rules.status, 404);
  assert.equal(rules.text, 'Not Found');
});

test('到期订阅 HEAD 返回同头空正文', async () => {
  const res = await get(`/sub/${EXPIRED_OPEN_SLUG}`, { method: 'HEAD' });
  assert.equal(res.status, 200);
  assert.equal(res.text, '');
  assert.equal(res.headers['x-subdeck-expired'], '1');
  assert.equal(res.headers['x-subdeck-mode'], 'expired');
});
