// AC-01 文件聚合（kind=file）：归一化 / API / 列表 / 统计 / 公开路径 / slug / Token。
// 真实 server.js + 临时 DATA_DIR；资源与聚合全部走管理 API，公开路径只做 404/Token 断言，
// 内容合并矩阵见 file-aggregate-public.test.js。
import assert from 'node:assert/strict';
import test from 'node:test';
import { startSyntheticInstance } from './helpers/p2cd-instance.ts';
import { SLUG_PREFIXES } from '../src/shared/slug.js';

type Instance = Awaited<ReturnType<typeof startSyntheticInstance>>;
type DataNode = Aggregate[] & {
  resource?: Resource;
  aggregate?: Aggregate;
  config?: { format?: string; resourceIds?: number[] };
  revision?: number;
};
type HttpResult = {
  status: number;
  headers: Record<string, string>;
  buffer: Buffer;
  text: string;
  body: { data: DataNode };
};
type RequestOptions = {
  method?: string;
  body?: unknown;
  rawBody?: unknown;
  headers?: Record<string, string>;
  auth?: boolean;
};
type InstanceWithRequest = Omit<Instance, 'request'> & {
  request: (pathname: string, options?: RequestOptions) => Promise<HttpResult>;
};
type Resource = { id: number; name?: string };
type Aggregate = {
  id: number;
  name: string;
  kind: string;
  slug: string;
  publicPath: string;
  enabled: boolean;
  hidden: boolean;
  revision: number;
  hasAccessToken: boolean;
  config: { format?: string; resourceIds?: number[] };
  stats: {
    format?: string;
    resources?: number;
    enabledResources?: number;
    feeds?: number;
    bytes?: number;
  };
};
type Fixtures = {
  opmlA: Resource;
  opmlB: Resource;
  rawA: Resource;
  rawB: Resource;
  rule: Resource;
  rulesAgg: Aggregate;
};
type PublicGetOptions = { method?: string; headers?: Record<string, string> };

let instance: InstanceWithRequest | null = null;
let fixtures: Fixtures | null = null;

function requireInstance(): InstanceWithRequest {
  if (instance === null) throw new Error('instance 尚未初始化');
  return instance;
}

function requireFixtures(): Fixtures {
  if (fixtures === null) throw new Error('fixtures 尚未初始化');
  return fixtures;
}

function aggPath(aggregate: Aggregate) {
  return aggregate.publicPath;
}

async function publicGet(
  pathname: string,
  { method = 'GET', headers = {} }: PublicGetOptions = {},
) {
  return requireInstance().request(pathname, { method, auth: false, headers });
}

async function createResource(body: Record<string, unknown>) {
  const result = await requireInstance().request('/api/v1/resources', { method: 'POST', body });
  assert.equal(result.status, 201, result.text);
  const resource = result.body.data.resource;
  if (resource === undefined) throw new Error('资源创建响应缺少 resource');
  return resource;
}

async function createAggregate(body: Record<string, unknown>) {
  const result = await requireInstance().request('/api/v1/aggregates', { method: 'POST', body });
  assert.equal(result.status, 201, result.text);
  const aggregate = result.body.data.aggregate;
  if (aggregate === undefined) throw new Error('聚合创建响应缺少 aggregate');
  return aggregate;
}

function expectRejected(
  result: { status: number; text: string; body: unknown },
  pattern: RegExp,
  label: string,
) {
  assert.equal(result.status, 422, `${label}: ${result.text}`);
  assert.match(JSON.stringify(result.body), pattern, label);
}

const OPML_A = JSON.stringify({
  version: 1,
  title: 'OPML A',
  feeds: [
    { title: 'Feed A', xmlUrl: 'https://a.example/feed.xml', category: '科技' },
    { title: 'Feed B', xmlUrl: 'https://b.example/feed.xml', category: '科技' },
  ],
});
const OPML_B = JSON.stringify({
  version: 1,
  title: 'OPML B',
  feeds: [
    { title: 'Feed B 重复', xmlUrl: 'https://b.example/feed.xml' },
    { title: 'Feed C', xmlUrl: 'https://c.example/feed.xml', htmlUrl: 'https://c.example' },
  ],
});
const RAW_A = 'alpha\nbeta';
const RAW_B = 'gamma\n';

test.before(async () => {
  instance = (await startSyntheticInstance({ preload: false })) as InstanceWithRequest;
  await requireInstance().login();
  const opmlA = await createResource({ name: '文件聚合 OPML A', kind: 'opml', content: OPML_A });
  const opmlB = await createResource({ name: '文件聚合 OPML B', kind: 'opml', content: OPML_B });
  const rawA = await createResource({ name: '文件聚合 raw A', kind: 'raw', content: RAW_A });
  const rawB = await createResource({ name: '文件聚合 raw B', kind: 'raw', content: RAW_B });
  const rule = await createResource({
    name: '文件聚合 非文件资源',
    kind: 'rules',
    ruleType: 'proxy',
    behavior: 'classical',
    format: 'text',
    content: 'DOMAIN,file-agg.example,REJECT\n',
  });
  const rulesAgg = await createAggregate({
    name: '文件聚合 对照规则聚合',
    kind: 'rules',
    config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
    ruleIds: [rule.id],
  });
  fixtures = { opmlA, opmlB, rawA, rawB, rule, rulesAgg };
});

test.after(async () => {
  if (instance) await instance.dispose();
});

test('公开路径/前缀：file 使用 /opml|/raw 路径，slug 以 file- 开头且前缀已登记', () => {
  assert.ok(SLUG_PREFIXES.includes('file'), 'SLUG_PREFIXES 必须包含 file');
  assert.equal(SLUG_PREFIXES.length, 17);
  assert.equal(SLUG_PREFIXES[SLUG_PREFIXES.length - 1], 'file');
});

test('创建 OPML 单资源：公开路径、slug、默认启停与统计', async () => {
  const aggregate = await createAggregate({
    name: '文件聚合 OPML 单资源',
    kind: 'file',
    config: { format: 'opml', resourceIds: [requireFixtures().opmlA.id] },
  });
  assert.match(aggregate.slug, /^file-[a-z0-9]{8}$/);
  assert.equal(aggregate.publicPath, aggPath(aggregate));
  assert.equal(aggregate.publicPath, `/opml/${aggregate.slug}`);
  assert.equal(aggregate.enabled, true);
  assert.equal(aggregate.hidden, false);
  assert.deepEqual(aggregate.config, { format: 'opml', resourceIds: [requireFixtures().opmlA.id] });
  assert.equal(aggregate.stats.format, 'opml');
  assert.equal(aggregate.stats.resources, 1);
  assert.equal(aggregate.stats.enabledResources, 1);
  assert.equal(aggregate.stats.feeds, 2);
  assert.equal(Object.hasOwn(aggregate.stats, 'bytes'), false);
  assert.equal(aggregate.hasAccessToken, false);
});

test('创建 OPML 多资源：保持选择顺序，feeds 按 xmlUrl 去重计数', async () => {
  const aggregate = await createAggregate({
    name: '文件聚合 OPML 多资源',
    kind: 'file',
    config: {
      format: 'opml',
      resourceIds: [requireFixtures().opmlB.id, requireFixtures().opmlA.id],
    },
  });
  assert.deepEqual(aggregate.config.resourceIds, [
    requireFixtures().opmlB.id,
    requireFixtures().opmlA.id,
  ]);
  assert.equal(aggregate.stats.resources, 2);
  assert.equal(aggregate.stats.enabledResources, 2);
  // A: [a,b] + B: [b,c] → 合并去重后 3 个 xmlUrl。
  assert.equal(aggregate.stats.feeds, 3);
  assert.equal(aggregate.publicPath, `/opml/${aggregate.slug}`);
});

test('创建 raw 单/多资源：公开路径与字节统计', async () => {
  const single = await createAggregate({
    name: '文件聚合 raw 单资源',
    kind: 'file',
    config: { format: 'raw', resourceIds: [requireFixtures().rawA.id] },
  });
  assert.match(single.slug, /^file-[a-z0-9]{8}$/);
  assert.equal(single.publicPath, `/raw/${single.slug}`);
  assert.equal(single.stats.format, 'raw');
  assert.equal(single.stats.resources, 1);
  assert.equal(single.stats.enabledResources, 1);
  assert.equal(single.stats.bytes, Buffer.byteLength(RAW_A, 'utf8'));
  assert.equal(Object.hasOwn(single.stats, 'feeds'), false);

  const multi = await createAggregate({
    name: '文件聚合 raw 多资源',
    kind: 'file',
    config: { format: 'raw', resourceIds: [requireFixtures().rawB.id, requireFixtures().rawA.id] },
  });
  assert.deepEqual(multi.config.resourceIds, [
    requireFixtures().rawB.id,
    requireFixtures().rawA.id,
  ]);
  assert.equal(multi.stats.resources, 2);
  assert.equal(
    multi.stats.bytes,
    Buffer.byteLength(RAW_B, 'utf8') + Buffer.byteLength(RAW_A, 'utf8'),
  );
});

async function postInvalidFileAggregate(config: unknown) {
  return requireInstance().request('/api/v1/aggregates', {
    method: 'POST',
    body: { name: '文件聚合 非法', kind: 'file', config },
  });
}

test('拒绝空选择、重复 id、错 kind、混选与非法格式，且不写库', async () => {
  const before = await requireInstance().request('/api/v1/aggregates?kind=file');
  const countBefore = before.body.data.length;
  const a = requireFixtures().opmlA.id;
  const raw = requireFixtures().rawA.id;
  const cases: Array<[Record<string, unknown>, RegExp, string]> = [
    [{ format: 'opml', resourceIds: [] }, /至少选择一个 OPML 资源|config\.resourceIds/, '空选择'],
    [{ format: 'opml', resourceIds: [a, a] }, /资源不能重复选择/, '重复 id'],
    [{ format: 'opml', resourceIds: [raw] }, /不是 OPML 资源/, 'opml 格式选 raw 资源'],
    [{ format: 'raw', resourceIds: [a] }, /不是 raw 资源/, 'raw 格式选 opml 资源'],
    [{ format: 'opml', resourceIds: [a, raw] }, /不是 OPML 资源/, 'opml/raw 混选'],
    [{ format: 'yaml', resourceIds: [a] }, /文件格式无效/, '非法格式'],
    [{ resourceIds: [a] }, /文件格式无效/, '缺失格式'],
    [
      { format: 'opml', resourceIds: ['x'] },
      /至少选择一个 OPML 资源|config\.resourceIds/,
      '非法 id 类型',
    ],
  ];
  for (const [config, pattern, label] of cases) {
    expectRejected(await postInvalidFileAggregate(config), pattern, label);
  }
  const after = await requireInstance().request('/api/v1/aggregates?kind=file');
  assert.equal(after.body.data.length, countBefore, '非法输入不得写库');
});

test('格式创建后不可更改：编辑改 format 返回 400 且原配置不变', async () => {
  const aggregate = await createAggregate({
    name: '文件聚合 格式锁定',
    kind: 'file',
    config: { format: 'opml', resourceIds: [requireFixtures().opmlA.id] },
  });
  const current = await requireInstance().request(`/api/v1/aggregates/${aggregate.id}`);
  const changed = await requireInstance().request(`/api/v1/aggregates/${aggregate.id}`, {
    method: 'PUT',
    headers: { 'if-match': current.headers.etag },
    body: {
      name: aggregate.name,
      config: { format: 'raw', resourceIds: [requireFixtures().rawA.id] },
    },
  });
  expectRejected(changed, /文件格式创建后不可更改/, '编辑改格式');
  const readBack = await requireInstance().request(`/api/v1/aggregates/${aggregate.id}`);
  assert.equal(readBack.status, 200);
  assert.deepEqual(readBack.body.data.config, {
    format: 'opml',
    resourceIds: [requireFixtures().opmlA.id],
  });
  assert.equal(readBack.body.data.revision, aggregate.revision);
});

test('访问密钥：5 位拒绝、16 位通过且公开路径受保护', async () => {
  const short = await requireInstance().request('/api/v1/aggregates', {
    method: 'POST',
    body: {
      name: '文件聚合 短密钥',
      kind: 'file',
      config: { format: 'raw', resourceIds: [requireFixtures().rawA.id] },
      accessToken: '12345',
    },
  });
  expectRejected(short, /body\.accessToken|格式不正确/, '5 位密钥');

  const aggregate = await createAggregate({
    name: '文件聚合 受保护',
    kind: 'file',
    config: { format: 'raw', resourceIds: [requireFixtures().rawA.id] },
    accessToken: 'abc1234567890123',
  });
  assert.equal(aggregate.hasAccessToken, true);

  const denied = await publicGet(aggregate.publicPath);
  assert.equal(denied.status, 404);
  assert.equal(denied.headers['cache-control'], 'no-store');
  assert.equal((await publicGet(`${aggregate.publicPath}?token=wrong`)).status, 404);
  const allowed = await publicGet(`${aggregate.publicPath}?token=abc1234567890123`);
  assert.equal(allowed.status, 200);
  assert.equal(allowed.text, RAW_A);

  // 自定义 sk- 前缀值同样允许（不新增格式强校验）。
  const skCustom = 'sk-customValue_With-dash123';
  const custom = await createAggregate({
    name: '文件聚合 自定义 sk- 密钥',
    kind: 'file',
    config: { format: 'raw', resourceIds: [requireFixtures().rawA.id] },
    accessToken: skCustom,
  });
  assert.equal(custom.hasAccessToken, true);
  assert.equal((await publicGet(`${custom.publicPath}?token=wrong`)).status, 404);
  assert.equal(
    (await publicGet(`${custom.publicPath}?token=${encodeURIComponent(skCustom)}`)).status,
    200,
  );
});

test('列表包含文件聚合：?kind=file 只返回文件类型，路径/统计/启停字段完整', async () => {
  const list = await requireInstance().request('/api/v1/aggregates?kind=file');
  assert.equal(list.status, 200, list.text);
  const fileItems = list.body.data;
  assert.ok(fileItems.length >= 5, `file 聚合数量 ${fileItems.length}`);
  for (const item of fileItems) {
    assert.equal(item.kind, 'file');
    assert.ok(['opml', 'raw'].includes(item.config.format ?? ''));
    assert.match(item.publicPath, /^\/(opml|raw)\/file-[a-z0-9]{8}$/);
    assert.equal(typeof item.enabled, 'boolean');
    assert.equal(typeof item.stats.resources, 'number');
    assert.ok(Object.hasOwn(item.stats, 'feeds') || Object.hasOwn(item.stats, 'bytes'));
  }
  const plain = await requireInstance().request('/api/v1/aggregates');
  assert.ok(
    plain.body.data.some((item) => item.kind !== 'file'),
    '未带 kind 的列表仍包含其他聚合类型',
  );
  assert.deepEqual(
    plain.body.data.filter((item) => item.kind === 'file').map((item) => item.id),
    fileItems.map((item) => item.id),
    '?kind=file 是未带筛选列表的子集',
  );
});

test('停用聚合：公开路径 404（no-store，无 ETag/重定向），启用后恢复', async () => {
  const aggregate = await createAggregate({
    name: '文件聚合 停用测试',
    kind: 'file',
    config: { format: 'raw', resourceIds: [requireFixtures().rawA.id] },
  });
  const detail = await requireInstance().request(`/api/v1/aggregates/${aggregate.id}`);
  const disabled = await requireInstance().request(`/api/v1/aggregates/${aggregate.id}/enabled`, {
    method: 'PUT',
    headers: { 'if-match': detail.headers.etag },
    body: { enabled: false },
  });
  assert.equal(disabled.status, 200, disabled.text);
  const denied = await publicGet(aggregate.publicPath);
  assert.equal(denied.status, 404);
  assert.equal(denied.text, 'Not Found');
  assert.equal(denied.headers['cache-control'], 'no-store');

  assert.equal(denied.headers.location, undefined);

  const enabled = await requireInstance().request(`/api/v1/aggregates/${aggregate.id}/enabled`, {
    method: 'PUT',
    headers: { 'if-match': disabled.headers.etag },
    body: { enabled: true },
  });
  assert.equal(enabled.status, 200, enabled.text);
  const allowed = await publicGet(aggregate.publicPath);
  assert.equal(allowed.status, 200, allowed.text);
  assert.equal(allowed.text, RAW_A);
});
