// P3 公开端点契约测试（4.1）：10 条无后缀成功路径 / 10 个家族 × 旧后缀 404 矩阵。
// 真实 server.js + 本机桩引擎；旧后缀（.yaml/.yml/.json/.xml/.txt/.list，大小写不敏感）
// 在 slug 查询之前统一 404；仅保留 /rules/proxy/<slug>.sing-box.json、
// /rules/proxy/<slug>.adguard.txt、/tvbox/<slug>/source/<key>.json 三个格式/子资源端点。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { Database } from 'node:sqlite';
import test from 'node:test';
import { startSyntheticInstance } from './helpers/p2cd-instance.ts';
import { startSubstoreStub } from './helpers/substore-stub-engine.ts';
import { PUBLIC_TOKEN, SUB_SOURCE, seedPublicFixtures } from './helpers/public-fixtures.ts';
import { seedAggregate, seedMigratedAccessKey } from './helpers/b3b-seed.ts';
import { ageCache } from './helpers/subscription-content-cache.ts';
import { aggregateProviderKey } from '../src/shared/aggregate-provider-key.js';
import { subscriptionIdForName } from '../src/modules/b3b/subscription-id.js';

const SUB_ID = subscriptionIdForName(SUB_SOURCE);

type RequestOptions = {
  method?: string;
  body?: unknown;
  rawBody?: string | Buffer;
  headers?: Record<string, string>;
  auth?: boolean;
};

type PublicFormat = {
  id: string;
  ext: string;
  contentType: string;
  description: string;
  aggregate: boolean;
};

type PublicBody = {
  data: { aggregate: { id: number; slug?: string } };
  meta: { formats: PublicFormat[] };
};

type HttpResult = {
  status: number;
  headers: Record<string, string | undefined>;
  buffer: Buffer;
  text: string;
  byteLength?: number;
  body: PublicBody;
};

type InstanceBase = Awaited<ReturnType<typeof startSyntheticInstance>>;

type Instance = Omit<InstanceBase, 'request'> & {
  request: (pathname: string, options?: RequestOptions) => Promise<HttpResult>;
};

type StubState = {
  subscriptions: Array<Record<string, unknown>>;
  collections: Array<Record<string, unknown>>;
  requests: Array<{ method: string | undefined; pathname: string; search: string; body: unknown }>;
  behavior: unknown;
  downloadBody?: string;
  downloadBodies?: Record<string, string>;
};

type Stub = Omit<Awaited<ReturnType<typeof startSubstoreStub>>, 'state'> & { state: StubState };

type Fixtures = Awaited<ReturnType<typeof seedPublicFixtures>>;

type PublicGetOptions = {
  method?: string;
  headers?: Record<string, string>;
  ifNoneMatch?: string;
};

let stub: Stub | null = null;
let instance: Instance | null = null;
let fixtures: Fixtures | null = null;

// 批次 10j：模块级夹具在 before/after 装配；访问器给出非空视图（未启动即失败）。
function getStub(): Stub {
  assert.ok(stub, 'stub 未启动');
  return stub;
}

function getInstance(): Instance {
  assert.ok(instance, 'instance 未启动');
  return instance;
}

function getFixtures(): Fixtures {
  assert.ok(fixtures, 'fixtures 未初始化');
  return fixtures;
}

// 边界：stub 启动时固定初始化 downloadBodies；测试写入前给出非空视图。
function stubDownloadBodies(): Record<string, string> {
  const bodies = getStub().state.downloadBodies;
  if (!bodies) throw new Error('stub downloadBodies 未初始化');
  return bodies;
}

async function publicGet(
  pathname: string,
  { method = 'GET', headers = {}, ifNoneMatch }: PublicGetOptions = {},
) {
  const requestHeaders = { ...headers };
  if (ifNoneMatch) requestHeaders['if-none-match'] = ifNoneMatch;
  const res = await getInstance().request(pathname, {
    method,
    auth: false,
    headers: requestHeaders,
  });
  res.byteLength = res.buffer.length;
  return res;
}

function expectPublicContent(res: HttpResult, contentTypePart: string, label: string) {
  assert.equal(res.status, 200, `${label}: ${res.text}`);
  assert.ok(
    String(res.headers['content-type']).includes(contentTypePart),
    `${label} content-type=${res.headers['content-type']}`,
  );
  assert.equal(res.headers['cache-control'], 'no-cache', `${label} cache-control`);
  assert.equal(res.headers['access-control-allow-origin'], '*', `${label} CORS`);
  assert.equal(res.headers['x-content-type-options'], 'nosniff', `${label} nosniff`);
  assert.match(String(res.headers.etag), /^"[0-9a-f]{40}"$/, `${label} etag`);
  assert.equal(Number(res.headers['content-length']), res.byteLength, `${label} content-length`);
  return res;
}

/** 公开面 404 统一形状：纯文本、no-store、无重定向/格式头。
 * 注意：@fastify/etag 在插件作用域内会为 404 文本也生成 ETag；
 * 这里断言它只能是 'Not Found' 的哈希，不能是任何 200 内容的 ETag。 */
function expectNotFound(res: HttpResult, label: string) {
  assert.equal(res.status, 404, `${label}: ${res.text}`);
  assert.equal(res.text, 'Not Found', label);
  assert.equal(res.headers['cache-control'], 'no-store', `${label} cache-control`);
  assert.equal(res.headers['content-type'], 'text/plain; charset=utf-8', `${label} content-type`);
  assert.equal(res.headers.location, undefined, `${label} 无 Location`);
  assert.equal(res.headers['last-modified'], undefined, `${label} 无 Last-Modified`);
  if (res.headers.etag !== undefined) {
    assert.equal(
      res.headers.etag,
      `"${createHash('sha1').update('Not Found').digest('hex')}"`,
      `${label} ETag 只能是 404 文本哈希`,
    );
  }
  assert.equal(res.headers['x-subdeck-format'], undefined, `${label} 无格式头`);
  assert.equal(res.headers['x-subdeck-mode'], undefined, `${label} 无模式头`);
  assert.equal(
    Number(res.headers['content-length']),
    Buffer.byteLength('Not Found'),
    `${label} content-length`,
  );
  return res;
}

/** HEAD 404：与 GET 同头，但按 HTTP 语义无正文。 */
function expectHeadNotFound(res: HttpResult, label: string) {
  assert.equal(res.status, 404, `${label}: HEAD status`);
  assert.equal(res.text, '', `${label} HEAD 无正文`);
  assert.equal(res.headers['cache-control'], 'no-store', `${label} HEAD cache-control`);
  assert.equal(
    res.headers['content-type'],
    'text/plain; charset=utf-8',
    `${label} HEAD content-type`,
  );
  assert.equal(res.headers.location, undefined, `${label} HEAD 无 Location`);
  assert.equal(res.headers['last-modified'], undefined, `${label} HEAD 无 Last-Modified`);
  assert.equal(
    Number(res.headers['content-length']),
    Buffer.byteLength('Not Found'),
    `${label} HEAD content-length`,
  );
  return res;
}

function expectTextError(res: HttpResult, status: number, text: string, label: string) {
  assert.equal(res.status, status, `${label}: ${res.text}`);
  assert.equal(res.text, text, label);
  assert.equal(res.headers['cache-control'], 'no-store', `${label} cache-control`);
  return res;
}

function expectNoSecret(res: HttpResult, secret: string, label: string) {
  assert.ok(!res.text.includes(secret), `${label} 不应出现明文密钥`);
  assert.ok(!JSON.stringify(Object.keys(res.headers)).includes(secret));
}

/** 直接清临时库快照：模拟「无快照」路径，保持既有 502 断言不被快照回退覆盖。 */
function clearContentCache(aggregateId: number) {
  const db = new Database(getInstance().dbPath);
  db.exec('PRAGMA busy_timeout = 5000');
  try {
    // 服务进程同时写缓存/访问日志；全量并行时等待锁而不是直接抛 SQLITE_BUSY。
    db.exec('PRAGMA busy_timeout = 5000');
    db.prepare('DELETE FROM subscription_content_cache WHERE aggregate_id = ?').run(
      Number(aggregateId),
    );
  } finally {
    db.close();
  }
}

test.before(async () => {
  stub = await startSubstoreStub();
  instance = await startSyntheticInstance({
    preload: false,
    env: { SUBSTORE_API_URL: getStub().origin },
  });
  await getInstance().login();
  fixtures = await seedPublicFixtures(getInstance(), getStub());
});

test.after(async () => {
  if (instance) await getInstance().dispose();
  if (stub) await getStub().close();
});

test.afterEach(() => {
  getStub().setBehavior(null);
  getStub().resetRequests();
});

test('家族 2：/profile/<slug> 强制 Token、ETag/304 与 x-access-token 头', async () => {
  expectNotFound(await publicGet('/profile/profile-agg'), 'profile 匿名');
  expectNotFound(
    await publicGet(`/profile/profile-agg?token=${PUBLIC_TOKEN}x`),
    'profile 错 token',
  );
  expectNotFound(await publicGet('/profile/missing?token=x'), 'profile 未知 slug');

  const ok = expectPublicContent(
    await publicGet(`/profile/profile-agg?token=${encodeURIComponent(PUBLIC_TOKEN)}`),
    'text/yaml',
    'profile 正确 token',
  );
  assert.match(ok.text, /^# Sub-Deck 整包配置/);

  const byHeader = await publicGet('/profile/profile-agg', {
    headers: { 'x-access-token': PUBLIC_TOKEN },
  });
  expectPublicContent(byHeader, 'text/yaml', 'profile x-access-token');

  const cached = await publicGet(`/profile/profile-agg?token=${encodeURIComponent(PUBLIC_TOKEN)}`, {
    ifNoneMatch: ok.headers.etag,
  });
  assert.equal(cached.status, 304);
  assert.equal(cached.headers.etag, ok.headers.etag);
  assert.equal(cached.byteLength, 0);
});

test('家族 3：/profile/<slug>/rule/<key> 无后缀成功，旧 .list/.json 一律 404', async () => {
  const profile = getFixtures().aggregates.profileAgg;
  const key = aggregateProviderKey(profile.id, 'resource', getFixtures().resources.ruleProxy.id);
  assert.match(key, /^[0-9a-f]{16}$/);
  const providerPath = `/profile/${profile.slug}/rule/${key}`;

  expectNotFound(await publicGet(providerPath), 'provider 匿名');
  expectNotFound(await publicGet(`${providerPath}?token=wrong`), 'provider 错误 token');
  const ok = expectPublicContent(
    await publicGet(`${providerPath}?token=${encodeURIComponent(PUBLIC_TOKEN)}`),
    'text/plain',
    'provider 正确 token',
  );
  assert.match(ok.text, /DOMAIN-SUFFIX,alpha\.example,PROXY/);
  assert.equal(ok.headers['x-subdeck-mode'], 'profile-rule-provider');
  assert.ok(ok.headers['last-modified']);

  const head = await publicGet(`${providerPath}?token=${encodeURIComponent(PUBLIC_TOKEN)}`, {
    method: 'HEAD',
  });
  assert.equal(head.status, 200);
  assert.equal(head.byteLength, 0);

  for (const suffix of ['.list', '.json', '.yaml', '.yml', '.txt', '.xml']) {
    expectNotFound(
      await publicGet(`${providerPath}${suffix}?token=${encodeURIComponent(PUBLIC_TOKEN)}`),
      `provider 旧后缀 ${suffix}`,
    );
  }
});

test('家族 3/4：/sub/<slug> Token 优先级与鉴权', async () => {
  const open = expectPublicContent(await publicGet('/sub/sub-open'), 'text/yaml', 'sub 匿名');
  assert.ok(open.text.includes('proxies:'));
  assert.equal(open.headers['x-subdeck-format'], 'mihomo');
  assert.equal(open.headers['x-subdeck-mode'], 'passthrough');

  expectNotFound(await publicGet('/sub/sub-token'), 'sub 密钥匿名');
  expectNotFound(await publicGet('/sub/sub-token?token=wrong'), 'sub 密钥错误');
  expectNotFound(
    await publicGet('/sub/sub-token', { headers: { 'x-token': 'wrong' } }),
    'sub x-token 错误',
  );
  expectNotFound(await publicGet('/sub/sub-disabled'), 'sub 停用');
  expectNotFound(await publicGet('/sub/missing'), 'sub 未知 slug');

  const byQuery = expectPublicContent(
    await publicGet(`/sub/sub-token?token=${encodeURIComponent(PUBLIC_TOKEN)}`),
    'text/yaml',
    'sub 查询 token',
  );
  expectNoSecret(byQuery, PUBLIC_TOKEN, 'sub 查询 token 响应体不含密钥');
  expectPublicContent(
    await publicGet('/sub/sub-token', { headers: { 'x-access-token': PUBLIC_TOKEN } }),
    'text/yaml',
    'sub x-access-token',
  );
  expectPublicContent(
    await publicGet('/sub/sub-token', { headers: { 'x-token': PUBLIC_TOKEN } }),
    'text/yaml',
    'sub x-token',
  );
  // 查询参数优先：查询正确 + 头部错误仍通过；查询错误 + 头部正确仍 404。
  expectPublicContent(
    await publicGet(`/sub/sub-token?token=${encodeURIComponent(PUBLIC_TOKEN)}`, {
      headers: { 'x-access-token': 'wrong' },
    }),
    'text/yaml',
    'sub 查询优先',
  );
  expectNotFound(
    await publicGet('/sub/sub-token?token=wrong', {
      headers: { 'x-access-token': PUBLIC_TOKEN },
    }),
    'sub 查询错误优先',
  );
});

test('家族 3/4：/sub 格式、非法格式与方法边界', async () => {
  const jsonFormat = expectPublicContent(
    await publicGet('/sub/sub-open?target=json'),
    'application/json',
    'sub target=json',
  );
  assert.equal(jsonFormat.headers['x-subdeck-format'], 'json');

  expectTextError(
    await publicGet('/sub/sub-open?target=bad'),
    400,
    'Unsupported Format',
    'sub 非法格式',
  );
  expectNotFound(await publicGet('/sub/sub-token?target=bad'), 'sub 未鉴权先于格式校验');

  expectTextError(
    await publicGet('/sub/sub-open', { method: 'POST' }),
    404,
    'Not Found',
    'sub POST',
  );
});

test('家族 3/4：格式选项透传与引擎 502/503 映射', async () => {
  getStub().resetRequests();
  await publicGet('/sub/sub-open?prettyYaml=true&noFlow=1&includeUnsupportedProxy=yes');
  const request = getStub().requestsFor('/download/collection/').at(-1);
  assert.ok(request, '必须调用引擎下载');
  assert.equal(request.search.includes('prettyYaml=true'), true);
  assert.equal(request.search.includes('noFlow=true'), true);
  assert.equal(request.search.includes('includeUnsupportedProxy=true'), true);
  assert.equal(
    new URLSearchParams(request.search).get('ignoreFailedRemoteSub'),
    null,
    '正常生成不忽略成员',
  );

  getStub().setBehavior({ kind: 'http-error', status: 500, pathPrefix: '/download/collection/' });
  clearContentCache(getFixtures().aggregates.subOpen.id);
  expectTextError(await publicGet('/sub/sub-open'), 502, 'Format Unavailable', 'sub 引擎 500');
  getStub().setBehavior(null);

  const disable = await getInstance().request(`/api/v1/subscriptions/${SUB_ID}/enabled`, {
    method: 'PUT',
    body: { enabled: false },
  });
  assert.equal(disable.status, 200, disable.text);
  try {
    expectTextError(
      await publicGet('/sub/sub-open'),
      503,
      'All Subscriptions Disabled',
      'sub 全停用',
    );
  } finally {
    await getInstance().request(`/api/v1/subscriptions/${SUB_ID}/enabled`, {
      method: 'PUT',
      body: { enabled: true },
    });
  }
});

test('无快照且单个成员失效：容错重试发布其余成员并写入快照', async () => {
  clearContentCache(getFixtures().aggregates.subOpen.id);
  getStub().resetRequests();
  getStub().setBehavior({
    kind: 'http-error',
    status: 500,
    pathPrefix: '/download/collection/',
    skipWhenIgnoreFailedRemoteSub: true,
  });
  try {
    const res = expectPublicContent(
      await publicGet('/sub/sub-open?target=mihomo'),
      'text/yaml',
      '容错生成',
    );
    assert.equal(res.headers['x-subdeck-cache'], 'fresh');
    const requests = getStub().requestsFor('/download/collection/');
    assert.equal(requests.length, 2, '严格失败后只重试一次');
    assert.equal(
      new URLSearchParams(requests[0].search).get('ignoreFailedRemoteSub'),
      null,
      '首次严格生成',
    );
    assert.equal(
      new URLSearchParams(requests[1].search).get('ignoreFailedRemoteSub'),
      'true',
      '容错重试忽略失效成员',
    );

    // 快照已写入：后续严格生成失败时回退 stale，不再 502。
    getStub().setBehavior({ kind: 'http-error', status: 500, pathPrefix: '/download/collection/' });
    ageCache(getInstance(), getFixtures().aggregates.subOpen.id, 'mihomo');
    const cached = await publicGet('/sub/sub-open');
    assert.equal(cached.status, 200);
    assert.equal(cached.headers['x-subdeck-cache'], 'stale');
    assert.ok(Number(cached.headers['x-subdeck-cache-age']) >= 0);
  } finally {
    clearContentCache(getFixtures().aggregates.subOpen.id);
  }
});

const LEGACY_SUFFIXES = ['.yaml', '.yml', '.json', '.xml', '.txt', '.list'];

function guardShape(res: HttpResult) {
  const pick = (name: string) => res.headers[name];
  return JSON.stringify({
    status: res.status,
    text: res.text,
    cacheControl: pick('cache-control'),
    contentType: pick('content-type'),
    location: pick('location'),
    etag: pick('etag'),
    lastModified: pick('last-modified'),
    contentLength: pick('content-length'),
  });
}

async function assertSubLegacySuffixMatrix() {
  const bases = ['/sub/sub-open', '/sub/sub-token', '/sub/sub-disabled', '/sub/missing'];
  const token = encodeURIComponent(PUBLIC_TOKEN);
  const variants = (base: string): Array<[string, PublicGetOptions]> => [
    [`${base}.yaml`, {}],
    [`${base}.yml`, {}],
    [`${base}.YAML`, {}],
    [`${base}.yaml?target=json`, {}],
    [`${base}.yaml?target=shadowrocket`, {}],
    [`${base}.yaml?token=${token}`, {}],
    [`${base}.yaml?token=wrong`, {}],
    [`${base}.yaml`, { headers: { 'x-access-token': PUBLIC_TOKEN } }],
    [`${base}.yaml`, { headers: { 'x-token': PUBLIC_TOKEN } }],
    [`${base}.yml?token=${token}&target=json`, {}],
  ];
  for (const base of bases) {
    for (const [pathname, options] of variants(base)) {
      expectNotFound(await publicGet(pathname, options), pathname);
    }
  }
  for (const pathname of ['/sub/sub-open.yaml', '/sub/sub-token.yaml', '/sub/sub-open.yml']) {
    const head = await publicGet(pathname, { method: 'HEAD' });
    expectHeadNotFound(head, `${pathname} HEAD`);
    const post = await publicGet(pathname, { method: 'POST' });
    expectNotFound(post, `${pathname} POST`);
  }
  // 正确 token 也不得 200/400/503；不存在/停用/有密钥/未知的 404 形状严格一致。
  const shapes = new Set();
  for (const pathname of ['/sub/sub-open.yaml', '/sub/sub-token.yaml', '/sub/sub-disabled.yaml']) {
    const res = await publicGet(pathname, { headers: { 'x-access-token': PUBLIC_TOKEN } });
    shapes.add(guardShape(res));
  }
  shapes.add(
    guardShape(await publicGet('/sub/missing.yaml', { headers: { 'x-token': PUBLIC_TOKEN } })),
  );
  assert.equal(shapes.size, 1, '不同对象/正确 token 的 404 响应形状必须一致');
}

test('AC-01 /sub 旧后缀任意 token/target/方法一律 404 且不查引擎', async () => {
  getStub().resetRequests();
  await assertSubLegacySuffixMatrix();
  const list = await getInstance().request('/api/v1/aggregates');
  assert.equal(list.status, 200);
  const shadow = list.body.meta.formats.find((format) => format.id === 'shadowrocket');
  assert.ok(shadow, '缺少 shadowrocket 格式');
  assert.equal(shadow.ext, 'txt', 'shadowrocket ext');
  assert.equal(shadow.contentType, 'text/plain; charset=utf-8', 'shadowrocket content-type');
  assert.match(shadow.description, /Base64/, 'shadowrocket 描述');
  assert.equal(shadow.aggregate, false);
  assert.equal(
    getStub().requestsFor('/download/collection/').length,
    0,
    '旧 .yaml/.yml 路径不得触发引擎转换',
  );
});

async function assertAllFormats(formats: PublicFormat[]) {
  // 防御前序用例失败留下的失败冷却：本组必须走到引擎拿 fresh。
  clearContentCache(getFixtures().aggregates.subOpen.id);
  getStub().resetRequests();
  const def = expectPublicContent(await publicGet('/sub/sub-open'), 'text/yaml', '无 target');
  assert.equal(def.headers['x-subdeck-format'], 'mihomo');
  assert.equal(def.headers['x-subdeck-mode'], 'passthrough');
  assert.equal(def.headers['x-subdeck-cache'], 'fresh');
  assert.equal(def.headers['x-subdeck-cache-age'], undefined);
  assert.ok(def.text.includes('proxies:'));
  const defRequest = getStub().requestsFor('/download/collection/').at(-1);
  assert.ok(defRequest, '无 target 必须调用引擎');
  assert.equal(
    new URLSearchParams(defRequest.search).get('target'),
    'ClashMeta',
    '无 target 引擎请求 ClashMeta',
  );
  for (const format of formats) {
    getStub().resetRequests();
    ageCache(getInstance(), getFixtures().aggregates.subOpen.id, format.id);
    const res = expectPublicContent(
      await publicGet(`/sub/sub-open?target=${encodeURIComponent(format.id)}`),
      format.contentType,
      `target=${format.id}`,
    );
    assert.equal(res.headers['x-subdeck-format'], format.id, `target=${format.id} 格式头`);
    assert.equal(res.headers['x-subdeck-mode'], 'passthrough', `target=${format.id} 模式头`);
    assert.equal(res.headers['x-subdeck-cache'], 'fresh', `target=${format.id} fresh 头`);
    const request = getStub().requestsFor('/download/collection/').at(-1);
    assert.ok(request, `target=${format.id} 必须调用引擎`);
    const engineTarget = new URLSearchParams(request.search).get('target');
    if (format.id === 'default') assert.equal(engineTarget, null, 'default 不发送 target');
    else assert.ok(engineTarget, `target=${format.id} 必须发送引擎 target`);
  }
  // 空 target 与 mihomo 别名仍落到默认 mihomo。
  for (const value of ['', 'mihomo', 'clash', 'meta', 'ClashMeta']) {
    const res = await publicGet(`/sub/sub-open?target=${encodeURIComponent(value)}`);
    assert.equal(res.status, 200, `target=${value}`);
    assert.equal(res.headers['x-subdeck-format'], 'mihomo', `target=${value} 归一化`);
    assert.equal(res.headers['x-subdeck-cache'], 'fresh', `target=${value} fresh 头`);
  }
}

test('AC-02 /sub/<slug> 无 target 默认 mihomo，14 种 target 全部命中格式与 content-type', async () => {
  const list = await getInstance().request('/api/v1/aggregates');
  assert.equal(list.status, 200, list.text);
  const formats = list.body.meta.formats;
  assert.deepEqual(
    formats.map((format) => format.id),
    [
      'json',
      'stash',
      'mihomo',
      'surfboard',
      'surge',
      'surgemac',
      'loon',
      'egern',
      'shadowrocket',
      'quantumultx',
      'singbox',
      'v2ray',
      'uri',
      'default',
    ],
    '14 种订阅格式 id',
  );
  await assertAllFormats(formats);
  expectTextError(
    await publicGet('/sub/sub-open?target=not-a-format'),
    400,
    'Unsupported Format',
    '未知格式',
  );
  expectNotFound(await publicGet('/sub/sub-token?target=json'), '未授权先 404');
  expectNotFound(await publicGet('/sub/sub-disabled?target=json'), '停用先 404');
});

function decodeBase64Lines(text: string) {
  return Buffer.from(text, 'base64')
    .toString('utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

function expectBase64UriBody(res: HttpResult, uris: string[]) {
  assert.match(res.text, /^[A-Za-z0-9+/]+={0,2}$/, '严格 base64，无换行/前缀');
  assert.equal(res.text.length % 4, 0, 'base64 长度');
  assert.ok(!/\s/.test(res.text), 'base64 不得含空白');
  assert.ok(!res.text.startsWith('data:'), '不得含 data URI 前缀');
  assert.doesNotMatch(res.text, /^\s*proxies:/m, '不得是 Clash YAML');
  const decoded = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(res.text, 'base64'));
  const lines = decoded
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  assert.deepEqual(lines, uris, '节点 URI 原样返回（仅忽略空行）');
  for (const line of lines) assert.match(line, /^(?:vless|hysteria2|vmess|ss|trojan|tuic):\/\//);
  assert.ok(decoded.includes('node-vless') && decoded.includes('node-hy2'));
  return lines;
}

async function expectShadowrocketAccess(etag: string) {
  const cached = await publicGet('/sub/sub-open?target=shadowrocket', { ifNoneMatch: etag });
  assert.equal(cached.status, 304, 'shadowrocket ETag/304');
  expectNotFound(await publicGet('/sub/sub-token?target=shadowrocket'), 'shadowrocket 匿名');
  expectNotFound(
    await publicGet('/sub/sub-token?target=shadowrocket&token=wrong'),
    'shadowrocket 错 token',
  );
  const tokenShadow = expectPublicContent(
    await publicGet(`/sub/sub-token?target=shadowrocket&token=${encodeURIComponent(PUBLIC_TOKEN)}`),
    'text/plain',
    'shadowrocket 正确 token',
  );
  assert.equal(tokenShadow.headers['x-subdeck-cache'], 'fresh', 'shadowrocket fresh 头');
  expectNotFound(await publicGet('/sub/sub-disabled?target=shadowrocket'), 'shadowrocket 停用');
  getStub().setBehavior({ kind: 'http-error', status: 500, pathPrefix: '/download/collection/' });
  clearContentCache(getFixtures().aggregates.subOpen.id);
  expectTextError(
    await publicGet('/sub/sub-open?target=shadowrocket'),
    502,
    'Format Unavailable',
    'shadowrocket 引擎失败',
  );
  getStub().setBehavior(null);
}

test('AC-03 shadowrocket 输出 Base64 URI 列表，可解码且节点集合与 v2ray 一致', async () => {
  const uris = [
    'vless://11111111-2222-3333-4444-555555555555@example.test:443?encryption=none&security=reality&sni=example.test&fp=chrome&pbk=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA&sid=0123#node-vless',
    'hysteria2://synthetic-pass@example.test:8443?sni=example.test&insecure=1#node-hy2',
    'ss://YWVzLTEyOC1nY206c3ludGhldGljLXNlY3JldA==@example.test:8388#node-ss',
  ];
  stubDownloadBodies().V2Ray = Buffer.from(`${uris.join('\n')}\n`, 'utf8').toString('base64');
  try {
    clearContentCache(getFixtures().aggregates.subOpen.id);
    getStub().resetRequests();
    const res = expectPublicContent(
      await publicGet('/sub/sub-open?target=shadowrocket'),
      'text/plain; charset=utf-8',
      'shadowrocket',
    );
    assert.equal(res.headers['x-subdeck-format'], 'shadowrocket');
    assert.equal(res.headers['x-subdeck-cache'], 'fresh');
    const request = getStub().requestsFor('/download/collection/').at(-1);
    assert.ok(request, 'shadowrocket 必须调用引擎');
    assert.equal(
      new URLSearchParams(request.search).get('target'),
      'V2Ray',
      'shadowrocket 映射引擎 V2Ray target',
    );
    const lines = expectBase64UriBody(res, uris);
    const v2 = await publicGet('/sub/sub-open?target=v2ray');
    assert.equal(v2.status, 200);
    assert.deepEqual([...lines].sort(), decodeBase64Lines(v2.text).sort(), '节点集合与 v2ray 一致');
    const resEtag = res.headers.etag;
    assert.ok(resEtag, 'shadowrocket 响应缺少 ETag');
    await expectShadowrocketAccess(resEtag);
  } finally {
    delete stubDownloadBodies().V2Ray;
  }
});

test('家族 5/6：/rules/proxy 只查聚合，资源直链一律 404', async () => {
  const agg = expectPublicContent(
    await publicGet('/rules/proxy/rules-proxy-agg'),
    'text/plain',
    'rules 聚合',
  );
  assert.equal(agg.headers['x-subdeck-mode'], 'rules-aggregate');
  assert.equal(agg.headers['x-subdeck-rule-type'], 'proxy');
  assert.equal(agg.headers['x-subdeck-rules'], '2');
  assert.match(agg.text, /DOMAIN-SUFFIX,alpha\.example,PROXY/);

  // 资源直链停用：启用/停用/带 token 全部 404，且与未知 slug 同响应。
  for (const pathname of [
    '/rules/proxy/rule-proxy-res',
    '/rules/proxy/rule-disabled-res',
    '/rules/proxy/rule-token-res',
    `/rules/proxy/rule-token-res?token=${encodeURIComponent(PUBLIC_TOKEN)}`,
    '/rules/proxy/rules-replace-agg',
    '/rules/proxy/missing',
  ]) {
    expectNotFound(await publicGet(pathname), pathname);
  }
  // 旧 .list 后缀即使聚合存在也 404（守卫先于 slug 查询）。
  expectNotFound(await publicGet('/rules/proxy/rules-proxy-agg.list'), 'rules 聚合旧 .list');
});

test('家族 5/6：/rules 格式转换头、304/HEAD 与资源格式路由边界', async () => {
  const singBoxAgg = expectPublicContent(
    await publicGet('/rules/proxy/rules-proxy-agg.sing-box.json'),
    'application/json',
    'rules 聚合 sing-box',
  );
  assert.equal(singBoxAgg.headers['x-subdeck-mode'], 'rules-aggregate');
  assert.equal(singBoxAgg.headers['x-subdeck-format'], 'sing-box');
  const adguardAgg = expectPublicContent(
    await publicGet('/rules/proxy/rules-proxy-agg.adguard.txt'),
    'text/plain',
    'rules 聚合 adguard',
  );
  assert.equal(adguardAgg.headers['x-subdeck-mode'], 'rules-aggregate');

  // 格式路由同样只查聚合：资源 slug 一律 404，不返回转换内容或 401/403。
  expectNotFound(
    await publicGet('/rules/proxy/rule-proxy-res.sing-box.json'),
    'rules 资源 sing-box',
  );
  expectNotFound(
    await publicGet('/rules/proxy/rule-replace-res.sing-box.json'),
    'rules 格式路由资源类型不匹配',
  );

  const list = await publicGet('/rules/proxy/rules-proxy-agg');
  const cached = await publicGet('/rules/proxy/rules-proxy-agg', {
    ifNoneMatch: list.headers.etag,
  });
  assert.equal(cached.status, 304);
  const head = await publicGet('/rules/proxy/rules-proxy-agg', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.byteLength, 0);
});

test('家族 7：/rules/replacerule 与 /rules/tocrule 只查聚合', async () => {
  const replaceAgg = expectPublicContent(
    await publicGet('/rules/replacerule/rules-replace-agg'),
    'application/json',
    'replace 聚合',
  );
  assert.equal(replaceAgg.headers['x-subdeck-mode'], 'replace-rules-aggregate');
  assert.equal(replaceAgg.headers['x-subdeck-rule-type'], 'replace');
  expectNotFound(await publicGet('/rules/replacerule/rule-replace-res'), 'replace 资源');

  const tocAgg = expectPublicContent(
    await publicGet('/rules/tocrule/rules-toc-agg'),
    'application/json',
    'toc 聚合',
  );
  assert.equal(tocAgg.headers['x-subdeck-mode'], 'toc-rules-aggregate');
  expectNotFound(await publicGet('/rules/tocrule/rule-toc-res'), 'toc 资源');
  expectNotFound(await publicGet('/rules/replacerule/missing'), 'replace 未知');
  expectNotFound(await publicGet('/rules/tocrule/rule-proxy-res'), 'toc 类型不匹配');
  // 旧 .json 后缀即使聚合存在也 404。
  expectNotFound(await publicGet('/rules/replacerule/rules-replace-agg.json'), 'replace 旧 .json');
  expectNotFound(await publicGet('/rules/tocrule/rules-toc-agg.json'), 'toc 旧 .json');
});

test('家族 8：/tvbox 多仓/单仓、资源回落、停用不回落', async () => {
  const multi = expectPublicContent(
    await publicGet('/tvbox/tvbox-agg'),
    'application/json',
    'tvbox 多仓',
  );
  assert.equal(multi.headers['x-subdeck-mode'], 'tvbox-multi-repo');
  assert.equal(multi.headers['x-subdeck-urls'], '1');
  // 单配置子地址改为聚合自有路径 + 不透明 key，不出现资源 slug/直链。
  const multiBody = JSON.parse(multi.text);
  assert.equal(multiBody.urls.length, 1);
  assert.match(
    multiBody.urls[0].url,
    /^https:\/\/public\.example\/tvbox\/tvbox-agg\/source\/[0-9a-f]{16}\.json$/,
  );
  assert.ok(!multi.text.includes('/tvbox/tvbox-res'));
  assert.ok(!multi.text.includes('/tvbox/tvbox-res.json'));
  const subSource = await publicGet(new URL(multiBody.urls[0].url).pathname);
  expectPublicContent(subSource, 'application/json', 'tvbox 聚合子地址');

  const single = expectPublicContent(
    await publicGet('/tvbox/tvbox-agg?format=single'),
    'application/json',
    'tvbox 单仓',
  );
  assert.equal(single.headers['x-subdeck-mode'], 'tvbox-single');
  assert.ok(single.text.includes('Site A'));

  expectNotFound(await publicGet('/tvbox/tvbox-res'), 'tvbox 资源');
  expectNotFound(await publicGet('/tvbox/tvbox-res?format=single'), 'tvbox 资源单仓');
  expectNotFound(await publicGet('/tvbox/raw-res'), 'tvbox 类型不匹配');
  expectNotFound(await publicGet('/tvbox/missing'), 'tvbox 未知');
  // 旧 .json 后缀即使聚合存在也 404；子资源例外 .json 仍 200（上方已断言）。
  expectNotFound(await publicGet('/tvbox/tvbox-agg.json'), 'tvbox 聚合旧 .json');
  expectNotFound(await publicGet('/tvbox/tvbox-agg.json?format=single'), 'tvbox 单仓旧 .json');
});

function seedShadowConflictRows(): void {
  const db = new Database(getInstance().dbPath);
  db.exec('PRAGMA busy_timeout = 5000');
  const now = new Date().toISOString();
  const insertResource = db.prepare(
    `INSERT INTO resources
       (slug, name, kind, behavior, format, interval, description, content,
        enabled, revision, created_at, updated_at)
     VALUES (?, ?, 'tvbox_json', 'classical', 'json', 86400, '', ?, 1, 1, ?, ?)`,
  );
  const insertAggregate = db.prepare(
    `INSERT INTO aggregates
       (slug, name, collection, kind, config, rule_ids, rule_policies, options,
        access_token, access_keys_migrated, enabled, hidden, revision, created_at, updated_at)
     VALUES (?, ?, '', 'tvbox', ?, '[]', '{}', '{}', ?, 1, ?, 0, 1, ?, ?)`,
  );
  const key = fs.readFileSync(path.join(path.dirname(getInstance().dbPath), 'secret.key'));
  const content = JSON.stringify({ sites: [{ name: 'Shadow', api: 'https://shadow.example' }] });
  try {
    insertResource.run('shadow-off', 'Shadow Off', content, now, now);
    insertAggregate.run(
      'shadow-off',
      'Shadow Off Agg',
      JSON.stringify({ sources: [] }),
      null,
      0,
      now,
      now,
    );
    insertResource.run('shadow-auth', 'Shadow Auth', content, now, now);
    const authId = Number(
      insertAggregate.run(
        'shadow-auth',
        'Shadow Auth Agg',
        JSON.stringify({
          sources: [],
          customResourceIds: [getFixtures().resources.tvboxResource.id],
        }),
        null,
        1,
        now,
        now,
      ).lastInsertRowid,
    );
    seedMigratedAccessKey(db, key, authId, 'auth-token-value');
  } finally {
    db.close();
  }
}

test('家族 8：停用/鉴权失败的聚合不回落同名资源（直接构造历史冲突数据）', async () => {
  seedShadowConflictRows();

  expectNotFound(await publicGet('/tvbox/shadow-off'), '停用聚合不回落');
  expectNotFound(await publicGet('/tvbox/shadow-auth'), '鉴权失败不回落');
  expectNotFound(await publicGet('/tvbox/shadow-auth?token=wrong'), '错误 token 不回落');
  const allowed = expectPublicContent(
    await publicGet('/tvbox/shadow-auth?token=auth-token-value'),
    'application/json',
    '正确 token 命中聚合',
  );
  assert.ok(!allowed.text.includes('Shadow Auth'));
  // 同名旧后缀路径仍被守卫拒绝，即使聚合 token 正确。
  expectNotFound(
    await publicGet('/tvbox/shadow-auth.json?token=auth-token-value'),
    '同名聚合旧 .json 仍 404',
  );
});

async function createFileAggregate(body: unknown) {
  const result = await getInstance().request('/api/v1/aggregates', { method: 'POST', body });
  assert.equal(result.status, 201, result.text);
  return result.body.data.aggregate;
}

async function assertBooksAndLegacyResourcePaths() {
  const books = expectPublicContent(
    await publicGet('/booksource/book-agg'),
    'application/json',
    'booksource 聚合',
  );
  assert.equal(books.headers['x-subdeck-mode'], 'book-source-aggregate');
  assert.equal(books.headers['x-subdeck-book-sources'], '1');
  expectNotFound(await publicGet('/booksource/book-res'), 'booksource 资源');
  expectNotFound(await publicGet('/booksource/raw-res'), 'booksource 类型不匹配');
  expectNotFound(await publicGet('/booksource/missing'), 'booksource 未知');
  expectNotFound(await publicGet('/booksource/book-agg.json'), 'booksource 聚合旧 .json');

  const oldResourcePaths = [
    ['/opml/opml-res.xml', 'opml 资源'],
    [`/opml/opml-res.xml?token=${encodeURIComponent(PUBLIC_TOKEN)}`, 'opml 资源旧 token'],
    ['/raw/raw-res.txt', 'raw 资源'],
    ['/raw/raw-token.txt', 'raw 密钥资源匿名'],
    [`/raw/raw-token.txt?token=${encodeURIComponent(PUBLIC_TOKEN)}`, 'raw 密钥资源旧 token'],
    ['/raw/raw-disabled.txt', 'raw 停用资源'],
    ['/opml/missing.xml', 'opml 未知'],
    ['/raw/missing.txt', 'raw 未知'],
  ];
  for (const [pathname, label] of oldResourcePaths) {
    expectNotFound(await publicGet(pathname), label);
    const headRes = await publicGet(pathname, { method: 'HEAD' });
    assert.equal(headRes.status, 404, `${label} HEAD`);
    assert.equal(headRes.text, '', `${label} HEAD 无 body`);
    assert.equal(headRes.headers['cache-control'], 'no-store', `${label} HEAD no-store`);
  }
}

async function assertOpmlFileAggregate() {
  await createFileAggregate({
    name: '合成 OPML 文件聚合',
    slug: 'opml-file-agg',
    kind: 'file',
    config: { format: 'opml', resourceIds: [getFixtures().resources.opmlResource.id] },
  });
  const opml = expectPublicContent(
    await publicGet('/opml/opml-file-agg'),
    'application/xml',
    'opml 文件聚合',
  );
  assert.match(opml.text, /<opml version="2.0">/);
  assert.ok(opml.text.includes('https://feed.example/a.xml'));
  assert.ok(!opml.text.includes('opml-res'), '文件聚合不得输出资源 slug');
  expectNotFound(await publicGet('/opml/opml-file-agg.xml'), 'opml 聚合旧 .xml');
}

async function assertRawFileAggregates() {
  await createFileAggregate({
    name: '合成 raw 文件聚合',
    slug: 'raw-file-agg',
    kind: 'file',
    config: { format: 'raw', resourceIds: [getFixtures().resources.rawResource.id] },
  });
  const raw = expectPublicContent(
    await publicGet('/raw/raw-file-agg'),
    'text/plain',
    'raw 文件聚合',
  );
  assert.equal(raw.text, 'synthetic raw content\n');
  expectNotFound(await publicGet('/raw/raw-file-agg.txt'), 'raw 聚合旧 .txt');

  await createFileAggregate({
    name: '合成受保护 raw 文件聚合',
    slug: 'raw-token-file-agg',
    kind: 'file',
    config: { format: 'raw', resourceIds: [getFixtures().resources.rawToken.id] },
    accessToken: PUBLIC_TOKEN,
  });
  expectNotFound(await publicGet('/raw/raw-token-file-agg'), '文件聚合 token 匿名');
  expectNotFound(await publicGet('/raw/raw-token-file-agg?token=wrong'), '文件聚合 token 错误');
  const rawToken = expectPublicContent(
    await publicGet(`/raw/raw-token-file-agg?token=${encodeURIComponent(PUBLIC_TOKEN)}`),
    'text/plain',
    '文件聚合 token 正确',
  );
  assert.equal(rawToken.text, 'synthetic secret content\n');
  expectNotFound(
    await publicGet(`/raw/raw-token-file-agg.txt?token=${encodeURIComponent(PUBLIC_TOKEN)}`),
    '文件聚合旧 .txt 正确 token 仍 404',
  );

  // 自定义 sk- 前缀 token 不被格式强校验拒绝，公开访问语义不变。
  const SK_CUSTOM = 'sk-customValue_With-dash123';
  await createFileAggregate({
    name: '合成自定义 sk- 文件聚合',
    slug: 'raw-sk-file-agg',
    kind: 'file',
    config: { format: 'raw', resourceIds: [getFixtures().resources.rawToken.id] },
    accessToken: SK_CUSTOM,
  });
  expectNotFound(await publicGet('/raw/raw-sk-file-agg'), '自定义 sk- 匿名');
  expectNotFound(await publicGet('/raw/raw-sk-file-agg?token=wrong'), '自定义 sk- 错误');
  const skOk = expectPublicContent(
    await publicGet(`/raw/raw-sk-file-agg?token=${encodeURIComponent(SK_CUSTOM)}`),
    'text/plain',
    '自定义 sk- 正确',
  );
  assert.equal(skOk.text, 'synthetic secret content\n');

  const cached = await publicGet('/raw/raw-file-agg', { ifNoneMatch: raw.headers.etag });
  assert.equal(cached.status, 304);
  const head = await publicGet('/raw/raw-file-agg', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.byteLength, 0);
  assert.equal(Number(head.headers['content-length']), Buffer.byteLength(raw.text));
}

test('家族 9/10：/booksource 聚合、/opml /raw 文件聚合与资源直链 404', async () => {
  await assertBooksAndLegacyResourcePaths();
  await assertOpmlFileAggregate();
  await assertRawFileAggregates();
});

test('家族 2：整包无可用成员映射 409；未知格式与方法边界', async () => {
  const profile = await getInstance().request('/api/v1/aggregates', {
    method: 'POST',
    body: {
      name: '空整包',
      slug: 'profile-empty',
      kind: 'profile',
      accessToken: PUBLIC_TOKEN,
      config: {
        subscriptions: [SUB_SOURCE],
        rules: [],
        groups: [],
      },
    },
  });
  assert.equal(profile.status, 201, profile.text);
  await getInstance().request(`/api/v1/subscriptions/${SUB_ID}/enabled`, {
    method: 'PUT',
    body: { enabled: false },
  });
  try {
    expectTextError(
      await publicGet(`/profile/profile-empty?token=${encodeURIComponent(PUBLIC_TOKEN)}`),
      409,
      'No Usable Members',
      'profile 无可用成员',
    );
  } finally {
    await getInstance().request(`/api/v1/subscriptions/${SUB_ID}/enabled`, {
      method: 'PUT',
      body: { enabled: true },
    });
  }

  for (const [pathname, label] of [
    ['/sub/', '空 slug'],
    ['/raw/raw-res/', '尾斜杠'],
    ['/profile/profile-agg/extra', '多余路径'],
    ['/rules/proxy/rules-proxy-agg/extra', '规则多余路径'],
    ['/tvbox/tvbox-agg.JSON', '大小写扩展名'],
  ]) {
    const res = await publicGet(pathname);
    assert.equal(res.status, 404, label);
  }
});

test('AC-01 10 个公开家族 × 旧后缀统一 404（含大小写与正确/错误 token）', async () => {
  const profile = getFixtures().aggregates.profileAgg;
  const providerKey = aggregateProviderKey(
    profile.id,
    'resource',
    getFixtures().resources.ruleProxy.id,
  );
  const families = [
    ['/sub/<slug>', '/sub/sub-open'],
    ['/profile/<slug>', '/profile/profile-agg'],
    ['/profile/<slug>/rule/<key>', `/profile/${profile.slug}/rule/${providerKey}`],
    ['/rules/proxy/<slug>', '/rules/proxy/rules-proxy-agg'],
    ['/rules/replacerule/<slug>', '/rules/replacerule/rules-replace-agg'],
    ['/rules/tocrule/<slug>', '/rules/tocrule/rules-toc-agg'],
    ['/tvbox/<slug>', '/tvbox/tvbox-agg'],
    ['/booksource/<slug>', '/booksource/book-agg'],
    ['/opml/<slug>', '/opml/opml-file-agg'],
    ['/raw/<slug>', '/raw/raw-token-file-agg'],
  ];
  const token = encodeURIComponent(PUBLIC_TOKEN);
  const shapes = new Set();
  getStub().resetRequests();
  for (const [label, base] of families) {
    for (const suffix of LEGACY_SUFFIXES) {
      const res = await publicGet(`${base}${suffix}?token=${token}`);
      expectNotFound(res, `${label} ${suffix} 正确 token`);
      shapes.add(guardShape(res));
    }
    // 大小写变体同样大小写不敏感 404。
    const upper = await publicGet(`${base}.YAML?token=${token}`);
    expectNotFound(upper, `${label} .YAML 正确 token`);
    shapes.add(guardShape(upper));
    // 错误 token 也不得改变 404 形状。
    const wrong = await publicGet(`${base}.yaml?token=wrong-token`);
    expectNotFound(wrong, `${label} .yaml 错误 token`);
    shapes.add(guardShape(wrong));
  }
  assert.equal(shapes.size, 1, '10 个家族旧后缀 404 形状必须一致');
  assert.equal(
    getStub().requestsFor('/download/collection/').length,
    0,
    '任何旧后缀路径都不得触发 Sub-Store 引擎',
  );
});

test('AC-01 异常 slug：数据库存在字面 guard-sub.yaml 时 /sub/guard-sub.yaml 仍 404', async () => {
  const db = new Database(getInstance().dbPath);
  db.exec('PRAGMA busy_timeout = 5000');
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    seedAggregate(db, {
      slug: 'guard-sub.yaml',
      name: '字面后缀 slug 聚合',
      kind: 'substore',
      config: JSON.stringify({ subscriptions: [SUB_SOURCE] }),
      enabled: 1,
    });
  } finally {
    db.close();
  }
  // 即使对象存在且 token 正确，路径级守卫也必须先于 slug 查询返回 404。
  expectNotFound(await publicGet('/sub/guard-sub.yaml'), '字面 slug 无 token');
  expectNotFound(
    await publicGet(`/sub/guard-sub.yaml?token=${encodeURIComponent(PUBLIC_TOKEN)}`),
    '字面 slug 正确 token',
  );
  expectNotFound(
    await publicGet('/sub/guard-sub.yaml', { headers: { 'x-access-token': PUBLIC_TOKEN } }),
    '字面 slug 头部 token',
  );
  expectNotFound(await publicGet('/sub/guard-sub.yaml.json'), '字面 slug 再叠后缀');
});

test('AC-01 保留端点例外仍 200：.sing-box.json / .adguard.txt / source/<key>.json', async () => {
  expectPublicContent(
    await publicGet('/rules/proxy/rules-proxy-agg.sing-box.json'),
    'application/json',
    'sing-box 例外',
  );
  expectPublicContent(
    await publicGet('/rules/proxy/rules-proxy-agg.adguard.txt'),
    'text/plain',
    'adguard 例外',
  );
  const multi = expectPublicContent(
    await publicGet('/tvbox/tvbox-agg'),
    'application/json',
    'tvbox',
  );
  const localUrl = JSON.parse(multi.text).urls.find((item: { url: string }) =>
    item.url.includes('/source/'),
  ).url;
  expectPublicContent(
    await publicGet(new URL(localUrl).pathname),
    'application/json',
    'tvbox source 例外',
  );
});
