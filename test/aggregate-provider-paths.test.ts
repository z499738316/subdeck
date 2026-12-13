// AC-03 聚合内 provider / 子地址：profile、TVBox 多仓、订阅聚合预览。
// 真实 server.js + 临时 DATA_DIR + 本机 Sub-Store 桩；所有 token 为测试假值。
import assert from 'node:assert/strict';
import { Database } from 'node:sqlite';
import test from 'node:test';
import { startSyntheticInstance } from './helpers/p2cd-instance.ts';
import { startSubstoreStub } from './helpers/substore-stub-engine.ts';

const PROFILE_TOKEN = 'r3-profile-token-a';
const PROFILE_TOKEN_NEW = 'r3-profile-token-b';
const TVBOX_TOKEN = 'r3-tvbox-token-a';
const TVBOX_TOKEN_NEW = 'r3-tvbox-token-b';
const RESOURCE_TOKEN = 'r3-resource-token-secret';

type Resource = { id: number; name: string; slug: string };
type UrlEntry = { url: string };
type AggregateRule = { type: string; id: number; interval: number };
type AggregateConfig = {
  subscriptions?: unknown[];
  rules?: AggregateRule[];
  groups?: unknown;
  final?: string;
  sources?: unknown[];
  customResourceIds?: number[];
};
type Aggregate = { id: number; name: string; slug: string; config: AggregateConfig };
type Fixtures = Awaited<ReturnType<typeof seedRulesAndProfile>> &
  Awaited<ReturnType<typeof seedTvboxAggregate>>;
type StubState = {
  subscriptions: Array<Record<string, unknown>>;
  collections: Array<Record<string, unknown>>;
  requests: Array<{ method: string | undefined; pathname: string; search: string; body: unknown }>;
  behavior: unknown;
  downloadBody?: string;
  downloadBodies?: Record<string, string>;
};
type Stub = Omit<Awaited<ReturnType<typeof startSubstoreStub>>, 'state'> & { state: StubState };
type PublicResponse = {
  status: number;
  text: string;
  headers: Record<string, string>;
};
type JsonBody = {
  data: {
    resource?: Resource;
    aggregate?: Aggregate;
    config?: AggregateConfig;
    tokensMasked?: boolean;
    content: string;
    kind?: string;
    stats?: { providers?: number; skipped?: number };
  };
};
type HttpResult = PublicResponse & { body: JsonBody };
type RequestOptions = {
  method?: string;
  body?: unknown;
  rawBody?: string;
  headers?: Record<string, string>;
  auth?: boolean;
};
type Context = Omit<Awaited<ReturnType<typeof startSyntheticInstance>>, 'request'> & {
  request: (pathname: string, options?: RequestOptions) => Promise<HttpResult>;
};

let stub: Stub;
let instance: Context;
let db: Database;
let fixtures: Fixtures;

async function publicGet(
  pathname: string,
  { method = 'GET', headers = {} }: { method?: string; headers?: Record<string, string> } = {},
) {
  return instance.request(pathname, { method, auth: false, headers });
}

function expectNotFound(response: PublicResponse, label: string) {
  assert.equal(response.status, 404, `${label}: ${response.text}`);
  assert.equal(response.headers['cache-control'], 'no-store', `${label} no-store`);
  assert.equal(response.headers.location, undefined, `${label} 无重定向`);
}

function providerPaths(content: string) {
  const urls = [...content.matchAll(/^\s*url: "([^"]+)"$/gm)].map((match) => match[1]);
  return urls
    .filter((url) => url.includes('/rule/'))
    .map((url) => {
      if (/^https?:\/\//i.test(url)) {
        const parsed = new URL(url);
        return `${parsed.pathname}${parsed.search}`;
      }
      return url;
    });
}

async function downloadProfile(aggregateId: number) {
  const result = await instance.request(`/api/v1/aggregates/${aggregateId}/profile/download`);
  assert.equal(result.status, 200, result.text);
  return result;
}

async function previewProfile(aggregateId: number) {
  const result = await instance.request(`/api/v1/aggregates/${aggregateId}/profile/preview`);
  assert.equal(result.status, 200, result.text);
  return result;
}

function replaceToken(url: string, token: string) {
  const [base] = url.split('?');
  return `${base}?token=${encodeURIComponent(token)}`;
}

function replaceKey(url: string) {
  const parsed = /(rule|source)\/([0-9a-f]{16})/.exec(url);
  assert.ok(parsed, url);
  const bogus = parsed[2] === '0'.repeat(16) ? 'f'.repeat(16) : '0'.repeat(16);
  return url.replace(parsed[0], `${parsed[1]}/${bogus}`);
}

async function startProviderStack() {
  stub = await startSubstoreStub();
  stub.state.subscriptions = [
    { name: 'r3-provider-sub', source: 'remote', url: 'https://upstream.example/synthetic' },
  ];
  stub.state.downloadBody =
    'proxies:\n- {"name":"r3-node-a","type":"ss","server":"1.2.3.4","port":443,"cipher":"aes-128-gcm"}\n';
  instance = await startSyntheticInstance({
    preload: false,
    env: { SUBSTORE_API_URL: stub.origin },
  });
  await instance.login();
  db = new Database(instance.dbPath);
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec('PRAGMA journal_mode = WAL');
}

async function seedRulesAndProfile() {
  const ruleResource = await createResource({
    name: 'Provider 规则资源',
    kind: 'rules',
    ruleType: 'proxy',
    behavior: 'classical',
    format: 'text',
    content: 'DOMAIN-SUFFIX,r3-provider-resource.example,PROXY\n',
  });
  const ruleResourceTwo = await createResource({
    name: 'Provider 规则资源二',
    kind: 'rules',
    ruleType: 'proxy',
    behavior: 'domain',
    format: 'text',
    content: 'DOMAIN-SUFFIX,r3-provider-resource-two.example,PROXY\n',
  });
  const undeclaredRule = await createResource({
    name: 'Provider 未声明规则',
    kind: 'rules',
    ruleType: 'proxy',
    behavior: 'classical',
    format: 'text',
    content: 'DOMAIN-SUFFIX,r3-provider-undeclared.example,PROXY\n',
  });
  const rulesAggregate = await createAggregate({
    name: 'Provider 规则聚合',
    kind: 'rules',
    config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
    ruleIds: [ruleResource.id],
    accessToken: 'r3-aggregate-source-token',
  });
  const profile = await createAggregate({
    name: 'Provider 整包',
    kind: 'profile',
    accessToken: PROFILE_TOKEN,
    config: {
      subscriptions: [],
      rules: [
        { type: 'resource', id: ruleResource.id, interval: 86400 },
        { type: 'aggregate', id: rulesAggregate.id, interval: 7200 },
      ],
      groups: [
        {
          name: 'PROXY',
          type: 'select',
          members: [{ type: 'builtin', name: 'DIRECT' }],
        },
      ],
      final: 'PROXY',
    },
  });
  return { ruleResource, ruleResourceTwo, undeclaredRule, rulesAggregate, profile };
}

async function seedTvboxAggregate() {
  const tvboxResource = await createResource({
    name: 'Provider TVBox 源',
    kind: 'tvbox_json',
    content: JSON.stringify({
      sites: [{ key: 'r3-site', name: 'R3 站点', type: 0, api: 'https://r3-tvbox.example/api' }],
      lives: [],
    }),
  });
  // 3.0 资源不再有 token；子地址只允许携带聚合 token。
  const tvboxAggregate = await createAggregate({
    name: 'Provider TVBox 聚合',
    kind: 'tvbox',
    accessToken: TVBOX_TOKEN,
    config: {
      sources: [{ name: '外部索引', url: 'https://tvbox-remote.example/index.json' }],
      customResourceIds: [tvboxResource.id],
    },
  });
  return { tvboxResource, tvboxAggregate };
}

test.before(async () => {
  await startProviderStack();
  fixtures = { ...(await seedRulesAndProfile()), ...(await seedTvboxAggregate()) };
});

test.after(async () => {
  try {
    db?.close();
  } catch {
    /* ignore */
  }
  if (instance) await instance.dispose();
  if (stub) await stub.close();
});

async function createResource(body: unknown): Promise<Resource> {
  const result = await instance.request('/api/v1/resources', { method: 'POST', body });
  assert.equal(result.status, 201, result.text);
  assert.ok(result.body.data.resource);
  return result.body.data.resource;
}

async function createAggregate(body: unknown): Promise<Aggregate> {
  const result = await instance.request('/api/v1/aggregates', { method: 'POST', body });
  assert.equal(result.status, 201, result.text);
  assert.ok(result.body.data.aggregate);
  return result.body.data.aggregate;
}

test('profile YAML：provider 使用 profile 自有路径/token，预览掩码、下载完整', async () => {
  const { profile } = fixtures;
  const preview = await previewProfile(profile.id);
  assert.equal(preview.body.data.tokensMasked, true);
  assert.ok(!preview.body.data.content.includes(PROFILE_TOKEN), '预览不得回显完整 profile token');
  assert.match(
    preview.body.data.content,
    new RegExp(`/profile/${profile.slug}/rule/[0-9a-f]{16}(?!\\.)`),
  );
  assert.ok(!preview.body.data.content.includes('/rules/proxy/'), '预览不得出现资源直链');
  assert.ok(!preview.body.data.content.includes(fixtures.ruleResource.slug));
  assert.ok(!preview.body.data.content.includes('r3-aggregate-source-token'));
  const previewPaths = providerPaths(preview.body.data.content);
  assert.equal(previewPaths.length, 2);
  for (const path of previewPaths) {
    assert.match(path, /token=\*\*\*\*$/, path);
  }

  const first = await downloadProfile(profile.id);
  const second = await downloadProfile(profile.id);
  assert.equal(first.text, second.text, '同配置 provider key 稳定可复现');
  const paths = providerPaths(first.text);
  assert.equal(paths.length, 2, first.text);
  for (const path of paths) {
    assert.match(path, new RegExp(`^/profile/${profile.slug}/rule/[0-9a-f]{16}(?!\\.)\\?token=`));
    assert.ok(!path.includes(fixtures.ruleResource.slug));
    assert.ok(!path.includes(fixtures.rulesAggregate.slug));
    assert.ok(path.includes(encodeURIComponent(PROFILE_TOKEN)), '下载使用 profile 完整 token');
    const response = await publicGet(path);
    assert.equal(response.status, 200, `${path}: ${response.text}`);
    assert.equal(response.headers['cache-control'], 'no-cache');
    assert.ok(!response.text.includes('r3-provider-undeclared'), '只服务已声明源');
  }

  // 资源 provider 内容 = 资源内容；聚合 provider 内容 = 聚合合并内容。
  const contents = [];
  for (const path of paths) {
    contents.push((await publicGet(path)).text);
  }
  assert.ok(contents.some((text) => text.includes('r3-provider-resource.example')));
  assert.ok(contents.some((text) => text.includes('Sub-Deck 代理规则聚合')));
  assert.ok(contents.every((text) => !text.includes('r3-provider-undeclared.example')));
  // 旧 .yaml / provider 旧 .list 后缀即使 token 正确也 404。
  expectNotFound(
    await publicGet(`/profile/${profile.slug}.yaml?token=${encodeURIComponent(PROFILE_TOKEN)}`),
    'profile 旧 .yaml',
  );
  expectNotFound(
    await publicGet(`${paths[0].split('?')[0]}.list?token=${encodeURIComponent(PROFILE_TOKEN)}`),
    'provider 旧 .list',
  );
});

test('profile provider：未知 key / 缺失 token / 错误 token / 停用 profile 均 404', async () => {
  const { profile } = fixtures;
  const download = await downloadProfile(profile.id);
  const [path] = providerPaths(download.text);
  assert.ok(path);
  const unknown = replaceKey(path);
  expectNotFound(await publicGet(unknown), '未知 provider key');
  expectNotFound(await publicGet(path.split('?')[0]), '缺失 token');
  expectNotFound(await publicGet(replaceToken(path, 'wrong-token')), '错误 token');

  const current = await instance.request(`/api/v1/aggregates/${profile.id}`);
  const disabled = await instance.request(`/api/v1/aggregates/${profile.id}/enabled`, {
    method: 'PUT',
    headers: { 'if-match': current.headers.etag },
    body: { enabled: false },
  });
  assert.equal(disabled.status, 200, disabled.text);
  expectNotFound(await publicGet(path), '停用 profile');
  const enabled = await instance.request(`/api/v1/aggregates/${profile.id}/enabled`, {
    method: 'PUT',
    headers: { 'if-match': disabled.headers.etag },
    body: { enabled: true },
  });
  assert.equal(enabled.status, 200, enabled.text);
  assert.equal((await publicGet(path)).status, 200);
});

test('profile 停用成员：provider 被跳过，旧 URL 404；重新启用后恢复', async () => {
  const { profile, ruleResourceTwo } = fixtures;
  const currentProfile = await instance.request(`/api/v1/aggregates/${profile.id}`);
  assert.ok(profile.config.rules);
  const updated = await instance.request(`/api/v1/aggregates/${profile.id}`, {
    method: 'PUT',
    headers: { 'if-match': currentProfile.headers.etag },
    body: {
      name: profile.name,
      config: {
        subscriptions: [],
        rules: [
          { type: 'resource', id: profile.config.rules[0].id, interval: 86400 },
          { type: 'resource', id: ruleResourceTwo.id, interval: 10800 },
          { type: 'aggregate', id: fixtures.rulesAggregate.id, interval: 7200 },
        ],
        groups: profile.config.groups,
        final: 'PROXY',
      },
    },
  });
  assert.equal(updated.status, 200, updated.text);
  const before = await downloadProfile(profile.id);
  assert.equal(providerPaths(before.text).length, 3);

  const resourceCurrent = await instance.request(`/api/v1/resources/${ruleResourceTwo.id}`);
  const disabledResource = await instance.request(`/api/v1/resources/${ruleResourceTwo.id}`, {
    method: 'PUT',
    headers: { 'if-match': resourceCurrent.headers.etag },
    body: { name: ruleResourceTwo.name, enabled: false },
  });
  assert.equal(disabledResource.status, 200, disabledResource.text);
  const after = await downloadProfile(profile.id);
  const afterPaths = providerPaths(after.text);
  assert.equal(afterPaths.length, 2, '停用成员不输出 provider');
  for (const path of providerPaths(before.text)) {
    const url = path.split('?')[0];
    const response = await publicGet(path);
    if (afterPaths.some((item) => item.split('?')[0] === url)) {
      assert.equal(response.status, 200, path);
    } else {
      assert.equal(response.status, 404, `停用成员的旧 provider 必须 404: ${path}`);
    }
  }

  const reenabled = await instance.request(`/api/v1/resources/${ruleResourceTwo.id}`, {
    method: 'PUT',
    headers: { 'if-match': disabledResource.headers.etag },
    body: { name: ruleResourceTwo.name, enabled: true },
  });
  assert.equal(reenabled.status, 200, reenabled.text);
  assert.equal(providerPaths((await downloadProfile(profile.id)).text).length, 3);
});

test('profile token 轮换：重新下载得到新 URL，旧 token 立即 404', async () => {
  const { profile } = fixtures;
  const before = await downloadProfile(profile.id);
  const oldPaths = providerPaths(before.text);
  const currentProfile = await instance.request(`/api/v1/aggregates/${profile.id}`);
  const rotated = await instance.request(`/api/v1/aggregates/${profile.id}`, {
    method: 'PUT',
    headers: { 'if-match': currentProfile.headers.etag },
    body: {
      name: profile.name,
      config: currentProfile.body.data.config,
      accessToken: PROFILE_TOKEN_NEW,
    },
  });
  assert.equal(rotated.status, 200, rotated.text);
  assert.ok(rotated.body.data.aggregate);
  const after = await downloadProfile(profile.id);
  const newPaths = providerPaths(after.text);
  assert.equal(newPaths.length, oldPaths.length);
  for (const path of newPaths) {
    assert.ok(path.includes(encodeURIComponent(PROFILE_TOKEN_NEW)));
    assert.equal((await publicGet(path)).status, 200);
    const withOldToken = replaceToken(path, PROFILE_TOKEN);
    assert.notEqual(withOldToken, path);
    expectNotFound(await publicGet(withOldToken), '旧 profile token');
  }
  // 恢复原 token，避免影响后续断言。
  const restored = await instance.request(`/api/v1/aggregates/${profile.id}`, {
    method: 'PUT',
    headers: { 'if-match': rotated.headers.etag },
    body: {
      name: profile.name,
      config: rotated.body.data.aggregate.config,
      accessToken: PROFILE_TOKEN,
    },
  });
  assert.equal(restored.status, 200, restored.text);
});

test('TVBox 多仓：customResourceIds 子地址为聚合自有路径/聚合 token，不含资源 slug/token', async () => {
  const { tvboxAggregate, tvboxResource } = fixtures;
  const indexResponse = await publicGet(
    `/tvbox/${tvboxAggregate.slug}?token=${encodeURIComponent(TVBOX_TOKEN)}`,
  );
  assert.equal(indexResponse.status, 200, indexResponse.text);
  const index = JSON.parse(indexResponse.text);
  assert.ok(Array.isArray(index.urls));
  const local = index.urls.find((item: { url: string }) => item.url.includes('/source/'));
  assert.ok(local, indexResponse.text);
  assert.match(
    local.url,
    new RegExp(`^https?://[^/]+/tvbox/${tvboxAggregate.slug}/source/[0-9a-f]{16}\\.json\\?token=`),
  );
  assert.ok(!local.url.includes(tvboxResource.slug));
  assert.ok(!local.url.includes('token=' + RESOURCE_TOKEN));
  assert.ok(!indexResponse.text.includes(RESOURCE_TOKEN));
  const path = new URL(local.url).pathname + new URL(local.url).search;
  assert.ok(path.includes(encodeURIComponent(TVBOX_TOKEN)));
  const source = await publicGet(path);
  assert.equal(source.status, 200, source.text);
  assert.ok(source.text.includes('r3-tvbox.example'));
  assert.equal(source.headers['x-subdeck-mode'], 'tvbox-aggregate-source');
  assert.ok(!source.text.includes(RESOURCE_TOKEN));

  expectNotFound(await publicGet(path.split('?')[0]), 'TVBox 子地址缺失 token');
  expectNotFound(await publicGet(replaceToken(path, 'wrong-token')), 'TVBox 子地址错误 token');
  expectNotFound(await publicGet(replaceKey(path)), 'TVBox 未知 key');

  const single = await publicGet(
    `/tvbox/${tvboxAggregate.slug}?format=single&token=${encodeURIComponent(TVBOX_TOKEN)}`,
  );
  assert.equal(single.status, 200, single.text);
  assert.ok(!single.text.includes('/tvbox/'));
  assert.ok(!single.text.includes(RESOURCE_TOKEN));
  // 旧 .json 后缀即使聚合存在、token 正确也 404。
  expectNotFound(
    await publicGet(`/tvbox/${tvboxAggregate.slug}.json?token=${encodeURIComponent(TVBOX_TOKEN)}`),
    'TVBox 聚合旧 .json',
  );
  expectNotFound(
    await publicGet(
      `/tvbox/${tvboxAggregate.slug}.json?format=single&token=${encodeURIComponent(TVBOX_TOKEN)}`,
    ),
    'TVBox 单仓旧 .json',
  );
});

test('TVBox 停用资源与 token 轮换：索引重建、旧子地址 404、旧 token 404', async () => {
  const { tvboxAggregate, tvboxResource } = fixtures;
  const before = JSON.parse(
    (await publicGet(`/tvbox/${tvboxAggregate.slug}?token=${encodeURIComponent(TVBOX_TOKEN)}`))
      .text,
  );
  const localBefore = before.urls.find((item: UrlEntry) => item.url.includes('/source/'));
  assert.ok(localBefore);
  const oldTokenPath = new URL(localBefore.url).pathname + new URL(localBefore.url).search;

  const tvboxCurrent = await instance.request(`/api/v1/resources/${tvboxResource.id}`);
  const disabled = await instance.request(`/api/v1/resources/${tvboxResource.id}`, {
    method: 'PUT',
    headers: { 'if-match': tvboxCurrent.headers.etag },
    body: { name: tvboxResource.name, enabled: false },
  });
  assert.equal(disabled.status, 200, disabled.text);
  const afterDisable = await publicGet(
    `/tvbox/${tvboxAggregate.slug}?token=${encodeURIComponent(TVBOX_TOKEN)}`,
  );
  assert.equal(afterDisable.status, 200, afterDisable.text);
  const afterIndex = JSON.parse(afterDisable.text);
  assert.ok(
    !afterIndex.urls.some((item: UrlEntry) => item.url.includes('/source/')),
    '停用后索引不含子地址',
  );
  expectNotFound(await publicGet(oldTokenPath), '停用资源的旧子地址');

  const reenabled = await instance.request(`/api/v1/resources/${tvboxResource.id}`, {
    method: 'PUT',
    headers: { 'if-match': disabled.headers.etag },
    body: { name: tvboxResource.name, enabled: true },
  });
  assert.equal(reenabled.status, 200, reenabled.text);

  // token 轮换：索引 URL 使用新 token，旧 token 访问旧子地址 404。
  const current = await instance.request(`/api/v1/aggregates/${tvboxAggregate.id}`);
  const rotated = await instance.request(`/api/v1/aggregates/${tvboxAggregate.id}`, {
    method: 'PUT',
    headers: { 'if-match': current.headers.etag },
    body: {
      name: tvboxAggregate.name,
      config: current.body.data.config,
      accessToken: TVBOX_TOKEN_NEW,
    },
  });
  assert.equal(rotated.status, 200, rotated.text);
  const rotatedIndex = JSON.parse(
    (await publicGet(`/tvbox/${tvboxAggregate.slug}?token=${encodeURIComponent(TVBOX_TOKEN_NEW)}`))
      .text,
  );
  const localAfter = rotatedIndex.urls.find((item: UrlEntry) => item.url.includes('/source/'));
  assert.ok(localAfter);
  assert.ok(localAfter.url.includes(encodeURIComponent(TVBOX_TOKEN_NEW)));
  assert.equal(
    (await publicGet(new URL(localAfter.url).pathname + new URL(localAfter.url).search)).status,
    200,
  );
  expectNotFound(await publicGet(oldTokenPath), '轮换后旧 token 子地址');
});

test('订阅聚合预览不生成 rule-providers / 资源直链 / 资源 token', async () => {
  const preview = await instance.request('/api/v1/aggregates/preview', {
    method: 'POST',
    body: {
      name: '订阅聚合预览',
      slug: 'r3-sub-preview',
      kind: 'substore',
      subscriptions: ['r3-provider-sub'],
    },
  });
  assert.equal(preview.status, 200, preview.text);
  assert.equal(preview.body.data.kind, 'substore');
  assert.ok(preview.body.data.content.includes('r3-node-a'), preview.body.data.content);
  assert.ok(!preview.body.data.content.includes('rule-providers:'), '预览不应生成 rule-providers');
  assert.ok(!preview.body.data.content.includes('/rules/proxy/'), '预览不得出现资源直链');
  assert.ok(!preview.body.data.content.includes(fixtures.ruleResource.slug));
  assert.ok(!preview.body.data.content.includes('r3-aggregate-source-token'));
  assert.ok(preview.body.data.stats);
  assert.equal(preview.body.data.stats.providers, 0);
  assert.equal(preview.body.data.stats.skipped, 0);
});
