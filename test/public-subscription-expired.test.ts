/*
 * 订阅聚合到期占位订阅：不自动停用；鉴权通过后按 target 返回只含提示节点的合法内容；
 * 错/缺 token、手动停用、非订阅聚合到期仍按原语义 404。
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
import { seedAggregate } from './helpers/b3b-seed.ts';
import { rawRequest } from './helpers/b4-raw-http.ts';

const NODE_NAME = '当前订阅已到期停止';
const PAST = '2000-01-01T00:00:00.000Z';
const OPEN_SLUG = 'expired-sub-open';
const TOKEN_SLUG = 'expired-sub-token';
const TOKEN = 'expired-sub-token-value';
const OFF_SLUG = 'expired-sub-off';
const RULES_SLUG = 'expired-rules';

let app: BuiltApp | null = null;
let db: Database | null = null;
let dataDir = '';
let staticRoot = '';
let port = 0;

type RawResponse = {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  text: string;
};

test.before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-public-expired-'));
  fs.chmodSync(dataDir, 0o700);
  generateSecretKey(path.join(dataDir, 'secret.key'));
  staticRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-public-expired-static-'));
  fs.writeFileSync(path.join(staticRoot, 'index.html'), '<!doctype html><title>fixture</title>');
  ({ db } = initDb({ dataDir }));
  seedAggregate(db, {
    slug: OPEN_SLUG,
    name: '到期开放订阅',
    kind: 'substore',
    enabled: 1,
    expires_at: PAST,
  });
  seedAggregate(db, {
    slug: TOKEN_SLUG,
    name: '到期密钥订阅',
    kind: 'substore',
    enabled: 1,
    expires_at: PAST,
    access_token: TOKEN,
  });
  seedAggregate(db, {
    slug: OFF_SLUG,
    name: '到期手动停用订阅',
    kind: 'substore',
    enabled: 0,
    expires_at: PAST,
  });
  seedAggregate(db, {
    slug: RULES_SLUG,
    name: '到期规则聚合',
    kind: 'rules',
    enabled: 1,
    expires_at: PAST,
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

function get(
  pathname: string,
  options: { method?: string; headers?: Record<string, string> } = {},
): Promise<RawResponse> {
  return rawRequest(port, { path: pathname, ...options }) as Promise<RawResponse>;
}

test('到期订阅默认 target 返回 mihomo 占位订阅，不触达订阅引擎与内容快照', async () => {
  const res = await get(`/sub/${OPEN_SLUG}`);
  assert.equal(res.status, 200, res.text);
  assert.equal(res.headers['content-type'], 'text/yaml; charset=utf-8');
  assert.match(res.text, /proxies:/);
  assert.ok(res.text.includes(NODE_NAME));
  assert.equal(res.headers['x-subdeck-format'], 'mihomo');
  assert.equal(res.headers['x-subdeck-mode'], 'expired');
  assert.equal(res.headers['x-subdeck-expired'], '1');
  assert.equal(res.headers['x-subdeck-cache'], undefined);
  assert.equal(res.headers['cache-control'], 'no-cache');
  assert.equal(res.headers['access-control-allow-origin'], '*');
  const row = db!.prepare('SELECT COUNT(*) AS c FROM subscription_content_cache').get() as {
    c: number;
  };
  assert.equal(Number(row.c), 0);
});

test('到期订阅全部 target 格式均返回含提示节点的占位内容', async () => {
  for (const format of AGGREGATE_FORMAT_LIST) {
    const res = await get(`/sub/${OPEN_SLUG}?target=${format.id}`);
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
    assert.ok(body.includes(NODE_NAME), `${format.id} 包含提示节点名称`);
  }
  const singbox = JSON.parse((await get(`/sub/${OPEN_SLUG}?target=singbox`)).text) as {
    outbounds?: Array<{ tag?: string }>;
  };
  assert.equal(singbox.outbounds?.[0]?.tag, NODE_NAME);
  const plain = JSON.parse((await get(`/sub/${OPEN_SLUG}?target=json`)).text) as Array<{
    name?: string;
  }>;
  assert.equal(plain[0]?.name, NODE_NAME);
});

test('到期订阅鉴权与格式校验：缺/错 token 404，非法格式 400，合法 token 返回占位', async () => {
  const missing = await get(`/sub/${TOKEN_SLUG}`);
  assert.equal(missing.status, 404);
  assert.equal(missing.text, 'Not Found');
  const wrong = await get(`/sub/${TOKEN_SLUG}?token=wrong`);
  assert.equal(wrong.status, 404);
  assert.equal(wrong.text, 'Not Found');
  const badFormat = await get(`/sub/${TOKEN_SLUG}?token=${TOKEN}&target=bad`);
  assert.equal(badFormat.status, 400);
  assert.equal(badFormat.text, 'Unsupported Format');
  const ok = await get(`/sub/${TOKEN_SLUG}?token=${TOKEN}`);
  assert.equal(ok.status, 200, ok.text);
  assert.ok(ok.text.includes(NODE_NAME));
  assert.equal(ok.headers['x-subdeck-expired'], '1');
});

test('到期订阅手动停用仍 404；非订阅聚合到期仍 404', async () => {
  const off = await get(`/sub/${OFF_SLUG}`);
  assert.equal(off.status, 404);
  assert.equal(off.text, 'Not Found');
  const rules = await get(`/rules/proxy/${RULES_SLUG}`);
  assert.equal(rules.status, 404);
  assert.equal(rules.text, 'Not Found');
});

test('到期订阅 HEAD 返回同头空正文', async () => {
  const res = await get(`/sub/${OPEN_SLUG}`, { method: 'HEAD' });
  assert.equal(res.status, 200);
  assert.equal(res.text, '');
  assert.equal(res.headers['x-subdeck-expired'], '1');
  assert.equal(res.headers['x-subdeck-mode'], 'expired');
});
