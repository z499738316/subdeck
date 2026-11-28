// P3 公开端点契约测试：13 条路径 / 8 个家族的匿名、Token、格式、方法与错误矩阵。
// 真实 server.js + 本机桩引擎；错误文案、响应头、ETag/304/HEAD 与迁移前一致。
import assert from 'node:assert/strict';
import { Database } from 'node:sqlite';
import test from 'node:test';
import { startSyntheticInstance } from './helpers/p2cd-instance.js';
import { startSubstoreStub } from './helpers/substore-stub-engine.js';
import { PUBLIC_TOKEN, SUB_SOURCE, seedPublicFixtures } from './helpers/public-fixtures.js';

let stub = null;
let instance = null;
let fixtures = null;

async function publicGet(pathname, { method = 'GET', headers = {}, ifNoneMatch } = {}) {
  const requestHeaders = { ...headers };
  if (ifNoneMatch) requestHeaders['if-none-match'] = ifNoneMatch;
  const res = await instance.request(pathname, { method, auth: false, headers: requestHeaders });
  res.byteLength = res.buffer.length;
  return res;
}

function expectPublicContent(res, contentTypePart, label) {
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

function expectNotFound(res, label) {
  assert.equal(res.status, 404, `${label}: ${res.text}`);
  assert.equal(res.text, 'Not Found', label);
  assert.equal(res.headers['cache-control'], 'no-store', `${label} cache-control`);
  assert.equal(res.headers['content-type'], 'text/plain; charset=utf-8', label);
  return res;
}

function expectTextError(res, status, text, label) {
  assert.equal(res.status, status, `${label}: ${res.text}`);
  assert.equal(res.text, text, label);
  assert.equal(res.headers['cache-control'], 'no-store', `${label} cache-control`);
  return res;
}

function expectNoSecret(res, secret, label) {
  assert.ok(!res.text.includes(secret), `${label} 不应出现明文密钥`);
  assert.ok(!JSON.stringify(Object.keys(res.headers)).includes(secret));
}

test.before(async () => {
  stub = await startSubstoreStub();
  instance = await startSyntheticInstance({
    preload: false,
    env: { SUBSTORE_API_URL: stub.origin },
  });
  await instance.login();
  fixtures = await seedPublicFixtures(instance, stub);
});

test.after(async () => {
  if (instance) await instance.dispose();
  if (stub) await stub.close();
});

test.afterEach(() => {
  stub.setBehavior(null);
  stub.resetRequests();
});

test('家族 1：/status/<slug> 强制 Token、CSP/noindex、HEAD 与未知 slug', async () => {
  const { statusToken } = fixtures;
  expectNotFound(await publicGet('/status/family'), 'status 匿名');
  expectNotFound(
    await publicGet(`/status/family?token=${encodeURIComponent(statusToken)}x`),
    'status 错 token',
  );
  expectNotFound(await publicGet('/status/unknown?token=x'), 'status 未知 slug');

  const ok = expectPublicContent(
    await publicGet(`/status/family?token=${encodeURIComponent(statusToken)}`),
    'text/html',
    'status 正确 token',
  );
  assert.ok(ok.text.startsWith('<!doctype html>'));
  assert.match(String(ok.headers['content-security-policy']), /default-src 'none'/);
  assert.equal(ok.headers['referrer-policy'], 'no-referrer');
  assert.equal(ok.headers['x-robots-tag'], 'noindex, nofollow');
  expectNoSecret(ok, statusToken, 'status 响应');

  const head = await publicGet(`/status/family?token=${encodeURIComponent(statusToken)}`, {
    method: 'HEAD',
  });
  assert.equal(head.status, 200);
  assert.equal(head.byteLength, 0);
  assert.equal(Number(head.headers['content-length']), Buffer.byteLength(ok.text));
});

test('家族 2：/profile/<slug>.yaml 强制 Token、ETag/304 与/access-token 头', async () => {
  expectNotFound(await publicGet('/profile/profile-agg.yaml'), 'profile 匿名');
  expectNotFound(
    await publicGet(`/profile/profile-agg.yaml?token=${PUBLIC_TOKEN}x`),
    'profile 错 token',
  );
  expectNotFound(await publicGet('/profile/missing.yaml?token=x'), 'profile 未知 slug');

  const ok = expectPublicContent(
    await publicGet(`/profile/profile-agg.yaml?token=${encodeURIComponent(PUBLIC_TOKEN)}`),
    'text/yaml',
    'profile 正确 token',
  );
  assert.match(ok.text, /^# Sub-Deck 整包配置/);

  const byHeader = await publicGet('/profile/profile-agg.yaml', {
    headers: { 'x-access-token': PUBLIC_TOKEN },
  });
  expectPublicContent(byHeader, 'text/yaml', 'profile x-access-token');

  const cached = await publicGet(
    `/profile/profile-agg.yaml?token=${encodeURIComponent(PUBLIC_TOKEN)}`,
    {
      ifNoneMatch: ok.headers.etag,
    },
  );
  assert.equal(cached.status, 304);
  assert.equal(cached.headers.etag, ok.headers.etag);
  assert.equal(cached.byteLength, 0);
});

test('家族 3/4：/sub/<slug> Token 优先级与鉴权', async () => {
  const open = expectPublicContent(
    await publicGet('/sub/sub-open.yaml'),
    'text/yaml',
    'sub yaml 匿名',
  );
  assert.ok(open.text.includes('proxies:'));
  assert.equal(open.headers['x-subdeck-format'], 'mihomo');
  assert.equal(open.headers['x-subdeck-mode'], 'passthrough');

  expectNotFound(await publicGet('/sub/sub-token.yaml'), 'sub 密钥匿名');
  expectNotFound(await publicGet('/sub/sub-token.yaml?token=wrong'), 'sub 密钥错误');
  expectNotFound(
    await publicGet('/sub/sub-token.yaml', { headers: { 'x-token': 'wrong' } }),
    'sub x-token 错误',
  );
  expectNotFound(await publicGet('/sub/sub-disabled.yaml'), 'sub 停用');
  expectNotFound(await publicGet('/sub/missing.yaml'), 'sub 未知 slug');

  const byQuery = expectPublicContent(
    await publicGet(`/sub/sub-token.yaml?token=${encodeURIComponent(PUBLIC_TOKEN)}`),
    'text/yaml',
    'sub 查询 token',
  );
  expectNoSecret(byQuery, PUBLIC_TOKEN, 'sub 查询 token 响应体不含密钥');
  expectPublicContent(
    await publicGet('/sub/sub-token.yaml', { headers: { 'x-access-token': PUBLIC_TOKEN } }),
    'text/yaml',
    'sub x-access-token',
  );
  expectPublicContent(
    await publicGet('/sub/sub-token.yaml', { headers: { 'x-token': PUBLIC_TOKEN } }),
    'text/yaml',
    'sub x-token',
  );
  // 查询参数优先：查询正确 + 头部错误仍通过；查询错误 + 头部正确仍 404。
  expectPublicContent(
    await publicGet(`/sub/sub-token.yaml?token=${encodeURIComponent(PUBLIC_TOKEN)}`, {
      headers: { 'x-access-token': 'wrong' },
    }),
    'text/yaml',
    'sub 查询优先',
  );
  expectNotFound(
    await publicGet('/sub/sub-token.yaml?token=wrong', {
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
  expectPublicContent(
    await publicGet('/sub/sub-open.yaml?target=json'),
    'text/yaml',
    'yaml 忽略 target',
  );

  expectTextError(
    await publicGet('/sub/sub-open?target=bad'),
    400,
    'Unsupported Format',
    'sub 非法格式',
  );
  expectNotFound(await publicGet('/sub/sub-token?target=bad'), 'sub 未鉴权先于格式校验');

  expectTextError(
    await publicGet('/sub/sub-open.yaml', { method: 'POST' }),
    404,
    'Not Found',
    'sub POST',
  );
});

test('家族 3/4：格式选项透传与引擎 502/503 映射', async () => {
  stub.resetRequests();
  await publicGet('/sub/sub-open.yaml?prettyYaml=true&noFlow=1&includeUnsupportedProxy=yes');
  let request = stub.requestsFor('/download/collection/').at(-1);
  assert.equal(request.search.includes('prettyYaml=true'), true);
  assert.equal(request.search.includes('noFlow=true'), true);
  assert.equal(request.search.includes('includeUnsupportedProxy=true'), true);

  stub.setBehavior({ kind: 'http-error', status: 500, pathPrefix: '/download/collection/' });
  expectTextError(await publicGet('/sub/sub-open.yaml'), 502, 'Format Unavailable', 'sub 引擎 500');
  stub.setBehavior(null);

  const disable = await instance.request(
    `/api/substore/subscriptions/${encodeURIComponent(SUB_SOURCE)}/enabled`,
    {
      method: 'PATCH',
      body: { enabled: false },
    },
  );
  assert.equal(disable.status, 200, disable.text);
  try {
    expectTextError(
      await publicGet('/sub/sub-open.yaml'),
      503,
      'All Subscriptions Disabled',
      'sub 全停用',
    );
  } finally {
    await instance.request(
      `/api/substore/subscriptions/${encodeURIComponent(SUB_SOURCE)}/enabled`,
      {
        method: 'PATCH',
        body: { enabled: true },
      },
    );
  }
});

test('家族 5/6：/rules/proxy 只查聚合，资源直链一律 404', async () => {
  const agg = expectPublicContent(
    await publicGet('/rules/proxy/rules-proxy-agg.list'),
    'text/plain',
    'rules 聚合 .list',
  );
  assert.equal(agg.headers['x-subdeck-mode'], 'rules-aggregate');
  assert.equal(agg.headers['x-subdeck-rule-type'], 'proxy');
  assert.equal(agg.headers['x-subdeck-rules'], '2');
  assert.match(agg.text, /DOMAIN-SUFFIX,alpha\.example,PROXY/);

  // 资源直链停用：启用/停用/带 token 全部 404，且与未知 slug 同响应。
  for (const pathname of [
    '/rules/proxy/rule-proxy-res.list',
    '/rules/proxy/rule-disabled-res.list',
    '/rules/proxy/rule-token-res.list',
    `/rules/proxy/rule-token-res.list?token=${encodeURIComponent(PUBLIC_TOKEN)}`,
    '/rules/proxy/rules-replace-agg.list',
    '/rules/proxy/missing.list',
  ]) {
    expectNotFound(await publicGet(pathname), pathname);
  }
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

  const list = await publicGet('/rules/proxy/rules-proxy-agg.list');
  const cached = await publicGet('/rules/proxy/rules-proxy-agg.list', {
    ifNoneMatch: list.headers.etag,
  });
  assert.equal(cached.status, 304);
  const head = await publicGet('/rules/proxy/rules-proxy-agg.list', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.byteLength, 0);
});

test('家族 7：/rules/replacerule 与 /rules/tocrule 只查聚合', async () => {
  const replaceAgg = expectPublicContent(
    await publicGet('/rules/replacerule/rules-replace-agg.json'),
    'application/json',
    'replace 聚合',
  );
  assert.equal(replaceAgg.headers['x-subdeck-mode'], 'replace-rules-aggregate');
  assert.equal(replaceAgg.headers['x-subdeck-rule-type'], 'replace');
  expectNotFound(await publicGet('/rules/replacerule/rule-replace-res.json'), 'replace 资源');

  const tocAgg = expectPublicContent(
    await publicGet('/rules/tocrule/rules-toc-agg.json'),
    'application/json',
    'toc 聚合',
  );
  assert.equal(tocAgg.headers['x-subdeck-mode'], 'toc-rules-aggregate');
  expectNotFound(await publicGet('/rules/tocrule/rule-toc-res.json'), 'toc 资源');
  expectNotFound(await publicGet('/rules/replacerule/missing.json'), 'replace 未知');
  expectNotFound(await publicGet('/rules/tocrule/rule-proxy-res.json'), 'toc 类型不匹配');
});

test('家族 8：/tvbox 多仓/单仓、资源回落、停用不回落', async () => {
  const multi = expectPublicContent(
    await publicGet('/tvbox/tvbox-agg.json'),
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
  assert.ok(!multi.text.includes('/tvbox/tvbox-res.json'));
  const subSource = await publicGet(new URL(multiBody.urls[0].url).pathname);
  expectPublicContent(subSource, 'application/json', 'tvbox 聚合子地址');

  const single = expectPublicContent(
    await publicGet('/tvbox/tvbox-agg.json?format=single'),
    'application/json',
    'tvbox 单仓',
  );
  assert.equal(single.headers['x-subdeck-mode'], 'tvbox-single');
  assert.ok(single.text.includes('Site A'));

  expectNotFound(await publicGet('/tvbox/tvbox-res.json'), 'tvbox 资源');
  expectNotFound(await publicGet('/tvbox/tvbox-res.json?format=single'), 'tvbox 资源单仓');
  expectNotFound(await publicGet('/tvbox/raw-res.json'), 'tvbox 类型不匹配');
  expectNotFound(await publicGet('/tvbox/missing.json'), 'tvbox 未知');
});

test('家族 8：停用/鉴权失败的聚合不回落同名资源（直接构造历史冲突数据）', async () => {
  const db = new Database(instance.dbPath);
  const now = new Date().toISOString();
  const insertResource = db.prepare(
    `INSERT INTO resources
       (slug, name, kind, behavior, format, interval, description, content,
        access_token, enabled, revision, created_at, updated_at)
     VALUES (?, ?, 'tvbox_json', 'classical', 'json', 86400, '', ?, NULL, 1, 1, ?, ?)`,
  );
  const insertAggregate = db.prepare(
    `INSERT INTO aggregates
       (slug, name, collection, kind, config, rule_ids, rule_policies, options,
        access_token, enabled, hidden, revision, created_at, updated_at)
     VALUES (?, ?, '', 'tvbox', ?, '[]', '{}', '{}', ?, ?, 0, 1, ?, ?)`,
  );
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
    insertAggregate.run(
      'shadow-auth',
      'Shadow Auth Agg',
      JSON.stringify({ sources: [], customResourceIds: [fixtures.resources.tvboxResource.id] }),
      'auth-token-value',
      1,
      now,
      now,
    );
  } finally {
    db.close();
  }

  expectNotFound(await publicGet('/tvbox/shadow-off.json'), '停用聚合不回落');
  expectNotFound(await publicGet('/tvbox/shadow-auth.json'), '鉴权失败不回落');
  expectNotFound(await publicGet('/tvbox/shadow-auth.json?token=wrong'), '错误 token 不回落');
  const allowed = expectPublicContent(
    await publicGet('/tvbox/shadow-auth.json?token=auth-token-value'),
    'application/json',
    '正确 token 命中聚合',
  );
  assert.ok(!allowed.text.includes('Shadow Auth'));
});

async function createFileAggregate(body) {
  const result = await instance.request('/api/aggregates', { method: 'POST', body });
  assert.equal(result.status, 201, result.text);
  return result.body.aggregate;
}

async function assertBooksAndLegacyResourcePaths() {
  const books = expectPublicContent(
    await publicGet('/booksource/book-agg.json'),
    'application/json',
    'booksource 聚合',
  );
  assert.equal(books.headers['x-subdeck-mode'], 'book-source-aggregate');
  assert.equal(books.headers['x-subdeck-book-sources'], '1');
  expectNotFound(await publicGet('/booksource/book-res.json'), 'booksource 资源');
  expectNotFound(await publicGet('/booksource/raw-res.json'), 'booksource 类型不匹配');
  expectNotFound(await publicGet('/booksource/missing.json'), 'booksource 未知');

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
    config: { format: 'opml', resourceIds: [fixtures.resources.opmlResource.id] },
  });
  const opml = expectPublicContent(
    await publicGet('/opml/opml-file-agg.xml'),
    'application/xml',
    'opml 文件聚合',
  );
  assert.match(opml.text, /<opml version="2.0">/);
  assert.ok(opml.text.includes('https://feed.example/a.xml'));
  assert.ok(!opml.text.includes('opml-res'), '文件聚合不得输出资源 slug');
}

async function assertRawFileAggregates() {
  await createFileAggregate({
    name: '合成 raw 文件聚合',
    slug: 'raw-file-agg',
    kind: 'file',
    config: { format: 'raw', resourceIds: [fixtures.resources.rawResource.id] },
  });
  const raw = expectPublicContent(
    await publicGet('/raw/raw-file-agg.txt'),
    'text/plain',
    'raw 文件聚合',
  );
  assert.equal(raw.text, 'synthetic raw content\n');

  await createFileAggregate({
    name: '合成受保护 raw 文件聚合',
    slug: 'raw-token-file-agg',
    kind: 'file',
    config: { format: 'raw', resourceIds: [fixtures.resources.rawToken.id] },
    accessToken: PUBLIC_TOKEN,
  });
  expectNotFound(await publicGet('/raw/raw-token-file-agg.txt'), '文件聚合 token 匿名');
  expectNotFound(await publicGet('/raw/raw-token-file-agg.txt?token=wrong'), '文件聚合 token 错误');
  const rawToken = expectPublicContent(
    await publicGet(`/raw/raw-token-file-agg.txt?token=${encodeURIComponent(PUBLIC_TOKEN)}`),
    'text/plain',
    '文件聚合 token 正确',
  );
  assert.equal(rawToken.text, 'synthetic secret content\n');

  const cached = await publicGet('/raw/raw-file-agg.txt', { ifNoneMatch: raw.headers.etag });
  assert.equal(cached.status, 304);
  const head = await publicGet('/raw/raw-file-agg.txt', { method: 'HEAD' });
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
  const profile = await instance.request('/api/aggregates', {
    method: 'POST',
    body: {
      name: '空整包',
      slug: 'profile-empty',
      kind: 'profile',
      accessToken: PUBLIC_TOKEN,
      config: {
        subscriptions: [{ name: SUB_SOURCE, interval: 3600 }],
        rules: [],
        groups: [],
      },
    },
  });
  assert.equal(profile.status, 201, profile.text);
  await instance.request(`/api/substore/subscriptions/${encodeURIComponent(SUB_SOURCE)}/enabled`, {
    method: 'PATCH',
    body: { enabled: false },
  });
  try {
    expectTextError(
      await publicGet(`/profile/profile-empty.yaml?token=${encodeURIComponent(PUBLIC_TOKEN)}`),
      409,
      'No Usable Members',
      'profile 无可用成员',
    );
  } finally {
    await instance.request(
      `/api/substore/subscriptions/${encodeURIComponent(SUB_SOURCE)}/enabled`,
      {
        method: 'PATCH',
        body: { enabled: true },
      },
    );
  }

  for (const [pathname, label] of [
    ['/sub/', '空 slug'],
    ['/raw/raw-res.txt/', '尾斜杠'],
    ['/profile/profile-agg.yaml/extra', '多余路径'],
    ['/rules/proxy/rules-proxy-agg.list/extra', '规则多余路径'],
    ['/tvbox/tvbox-agg.JSON', '大小写扩展名'],
  ]) {
    const res = await publicGet(pathname);
    assert.equal(res.status, 404, label);
  }
});
