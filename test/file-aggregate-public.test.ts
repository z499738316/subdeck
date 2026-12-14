// AC-01 文件聚合公开输出：OPML 合并去重 / raw 拼接 / 上限 / partial / HTTP 语义 / Token。
// 真实 server.js + 临时 DATA_DIR；损坏/超限内容用直接 DB 构造（API 会拒绝），
// 公开请求全部匿名。所有 token 为测试假值，不输出到断言消息。
import assert from 'node:assert/strict';
import { Database } from 'node:sqlite';
import test from 'node:test';
import { startSyntheticInstance } from './helpers/p2cd-instance.ts';

const FILE_TOKEN = 'r3-file-token-123';
const MAX_BYTES = 4 * 1024 * 1024;
const MAX_FEEDS = 5000;

type Instance = Awaited<ReturnType<typeof startSyntheticInstance>>;
type Resource = { id: number };
type Aggregate = { id: number; slug: string; publicPath: string; hasAccessToken: boolean };
type DataNode = { resource?: Resource; aggregate?: Aggregate };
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
type PublicGetOptions = { method?: string; headers?: Record<string, string> };
type InsertRawOptions = {
  slug: string;
  name: string;
  kind: string;
  content: string;
  enabled?: number;
};

let instance: InstanceWithRequest | null = null;
let db: Database | null = null;
const createdResourceIds = [];

function requireInstance(): InstanceWithRequest {
  if (instance === null) throw new Error('instance 尚未初始化');
  return instance;
}

function requireDb(): Database {
  if (db === null) throw new Error('db 尚未初始化');
  return db;
}

async function publicRequest(
  pathname: string,
  { method = 'GET', headers = {} }: PublicGetOptions = {},
) {
  const response = await requireInstance().request(pathname, { method, auth: false, headers });
  return response;
}

function expectNotFound(response: HttpResult, label: string) {
  assert.equal(response.status, 404, `${label}: ${response.text}`);
  assert.equal(response.text, 'Not Found', label);
  assert.equal(response.headers['cache-control'], 'no-store', `${label} no-store`);
  assert.equal(response.headers['content-type'], 'text/plain; charset=utf-8', label);

  assert.equal(response.headers['last-modified'], undefined, `${label} 无 Last-Modified`);
  assert.equal(response.headers.location, undefined, `${label} 无重定向`);
}

function expectPublicOk(response: HttpResult, contentTypePart: string, label: string) {
  assert.equal(response.status, 200, `${label}: ${response.text}`);
  assert.ok(
    String(response.headers['content-type']).includes(contentTypePart),
    `${label} content-type=${response.headers['content-type']}`,
  );
  assert.equal(response.headers['cache-control'], 'no-cache', `${label} cache-control`);
  assert.equal(response.headers['access-control-allow-origin'], '*', `${label} CORS`);
  assert.equal(response.headers['x-content-type-options'], 'nosniff', `${label} nosniff`);
  assert.match(String(response.headers.etag), /^"[0-9a-f]{40}"$/, `${label} 强 ETag`);
  assert.equal(Number(response.headers['content-length']), response.buffer.length, label);
  return response;
}

async function createResource(body: Record<string, unknown>): Promise<Resource> {
  const result = await requireInstance().request('/api/v1/resources', { method: 'POST', body });
  assert.equal(result.status, 201, result.text);
  const resource = result.body.data.resource;
  if (resource === undefined) throw new Error('资源创建响应缺少 resource');
  createdResourceIds.push(resource.id);
  return resource;
}

async function createAggregate(body: Record<string, unknown>): Promise<Aggregate> {
  const result = await requireInstance().request('/api/v1/aggregates', { method: 'POST', body });
  assert.equal(result.status, 201, result.text);
  const aggregate = result.body.data.aggregate;
  if (aggregate === undefined) throw new Error('聚合创建响应缺少 aggregate');
  return aggregate;
}

function insertRawResource({ slug, name, kind, content, enabled = 1 }: InsertRawOptions) {
  const now = new Date().toISOString();
  const result = requireDb()
    .prepare(
      `INSERT INTO resources
        (slug, name, kind, behavior, format, interval, description, content,
         enabled, revision, created_at, updated_at)
       VALUES (?, ?, ?, 'classical', 'text', 86400, '', ?, ?, 1, ?, ?)`,
    )
    .run(slug, name, kind, content, enabled, now, now);
  return Number(result.lastInsertRowid);
}

const OPML_A = JSON.stringify({
  version: 1,
  title: '源 A',
  feeds: [
    { title: 'Feed A', xmlUrl: 'https://a.example/feed.xml', category: '科技' },
    { title: 'Feed & <B>', xmlUrl: 'https://b.example/feed.xml?a=1&b=2', category: '科技' },
  ],
});
const OPML_B = JSON.stringify({
  version: 1,
  title: '源 B',
  feeds: [
    { title: 'Feed B 重复', xmlUrl: 'https://b.example/feed.xml?a=1&b=2' },
    { title: 'Feed C', xmlUrl: 'https://c.example/feed.xml', htmlUrl: 'https://c.example/' },
  ],
});

test.before(async () => {
  instance = (await startSyntheticInstance({ preload: false })) as InstanceWithRequest;
  await requireInstance().login();
  db = new Database(requireInstance().dbPath);
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec('PRAGMA journal_mode = WAL');
});

test.after(async () => {
  try {
    db?.close();
  } catch {
    /* ignore */
  }
  if (instance) await instance.dispose();
});

test('OPML 单资源：title=聚合名、转义、feed 集合与源等价', async () => {
  const resource = await createResource({
    name: '公开 OPML 单资源',
    kind: 'opml',
    content: OPML_A,
  });
  const aggregate = await createAggregate({
    name: '文件聚合 & <OPML> "标题"',
    kind: 'file',
    config: { format: 'opml', resourceIds: [resource.id] },
  });
  const response = expectPublicOk(
    await publicRequest(aggregate.publicPath),
    'application/xml',
    'OPML 单资源',
  );
  assert.match(response.text, /<opml version="2\.0">/);
  assert.ok(
    response.text.includes('<title>文件聚合 &amp; &lt;OPML&gt; &quot;标题&quot;</title>'),
    response.text,
  );
  assert.ok(response.text.includes('xmlUrl="https://a.example/feed.xml"'));
  assert.ok(response.text.includes('xmlUrl="https://b.example/feed.xml?a=1&amp;b=2"'));
  assert.ok(response.text.includes('title="Feed &amp; &lt;B&gt;"'));
  assert.ok(response.text.includes('<outline text="科技" title="科技">'));
  assert.equal(response.headers['x-subdeck-mode'], 'file-aggregate');
  assert.equal(response.headers['x-subdeck-format'], 'opml');
  assert.equal(response.headers['x-subdeck-partial'], undefined);
});

test('OPML 多资源：按选择顺序合并、xmlUrl 首次去重、title 仍为聚合名', async () => {
  const a = await createResource({ name: '公开 OPML A', kind: 'opml', content: OPML_A });
  const b = await createResource({ name: '公开 OPML B', kind: 'opml', content: OPML_B });
  const aggregate = await createAggregate({
    name: '文件聚合 OPML 合并',
    kind: 'file',
    config: { format: 'opml', resourceIds: [b.id, a.id] },
  });
  const response = expectPublicOk(
    await publicRequest(aggregate.publicPath),
    'application/xml',
    'OPML 多资源',
  );
  assert.ok(response.text.includes('<title>文件聚合 OPML 合并</title>'));
  const occurrences = response.text.match(/xmlUrl="https:\/\/b\.example\/feed\.xml\?a=1&amp;b=2"/g);
  assert.ok(occurrences);
  assert.equal(occurrences.length, 1, '重复 xmlUrl 只保留首次出现');
  assert.ok(response.text.includes('title="Feed B 重复"'));
  assert.ok(!response.text.includes('title="Feed B"'));
  for (const url of [
    'https://a.example/feed.xml',
    'https://b.example/feed.xml?a=1&amp;b=2',
    'https://c.example/feed.xml',
  ]) {
    assert.ok(response.text.includes(`xmlUrl="${url}"`), url);
  }
});

test('OPML 空 feeds 视为有效空文档（200）；全损坏成员 502', async () => {
  const emptyId = insertRawResource({
    slug: 'r3-file-opml-empty',
    name: '公开 OPML 空 feeds',
    kind: 'opml',
    content: JSON.stringify({ version: 1, title: '空', feeds: [] }),
  });
  const empty = await createAggregate({
    name: '文件聚合 OPML 空',
    kind: 'file',
    config: { format: 'opml', resourceIds: [emptyId] },
  });
  const response = expectPublicOk(
    await publicRequest(empty.publicPath),
    'application/xml',
    'OPML 空 feeds',
  );
  assert.match(response.text, /<opml version="2\.0">/);
  assert.ok(response.text.includes('<title>文件聚合 OPML 空</title>'));
  assert.equal((response.text.match(/<outline /g) || []).length, 0);

  const brokenId = insertRawResource({
    slug: 'r3-file-opml-broken',
    name: '公开 OPML 损坏',
    kind: 'opml',
    content: '{not-json',
  });
  const broken = await createAggregate({
    name: '文件聚合 OPML 损坏',
    kind: 'file',
    config: { format: 'opml', resourceIds: [brokenId] },
  });
  const failed = await publicRequest(broken.publicPath);
  assert.equal(failed.status, 502, failed.text);
  assert.equal(failed.text, 'File Aggregate Unavailable');
  assert.equal(failed.headers['cache-control'], 'no-store');
});

test('OPML 损坏成员：跳过并带 X-SubDeck-Partial: 1，正常成员仍输出', async () => {
  const valid = await createResource({ name: '公开 OPML 部分有效', kind: 'opml', content: OPML_A });
  const brokenId = insertRawResource({
    slug: 'r3-file-opml-broken-partial',
    name: '公开 OPML 部分损坏',
    kind: 'opml',
    content: '',
  });
  const aggregate = await createAggregate({
    name: '文件聚合 OPML 部分',
    kind: 'file',
    config: { format: 'opml', resourceIds: [valid.id, brokenId] },
  });
  const response = expectPublicOk(
    await publicRequest(aggregate.publicPath),
    'application/xml',
    'OPML partial',
  );
  assert.equal(response.headers['x-subdeck-partial'], '1');
  assert.ok(response.text.includes('xmlUrl="https://a.example/feed.xml"'));
});

test('OPML 超过 5000 feeds → 502（不返回部分拼接内容）', async () => {
  const feeds = Array.from({ length: MAX_FEEDS + 1 }, (_, index) => ({
    title: `feed-${index}`,
    xmlUrl: `https://feeds.example/${index}.xml`,
  }));
  const bigId = insertRawResource({
    slug: 'r3-file-opml-big',
    name: '公开 OPML 超限',
    kind: 'opml',
    content: JSON.stringify({ version: 1, title: 'big', feeds }),
  });
  const aggregate = await createAggregate({
    name: '文件聚合 OPML 超限',
    kind: 'file',
    config: { format: 'opml', resourceIds: [bigId] },
  });
  const response = await publicRequest(aggregate.publicPath);
  assert.equal(response.status, 502, response.text);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.ok(!response.text.includes('feed-0'));
});

test('raw 单资源逐字一致（含/不含末尾换行），Content-Type text/plain', async () => {
  const noNewline = await createResource({
    name: '公开 raw 无末尾换行',
    kind: 'raw',
    content: 'alpha\nbeta',
  });
  const withNewline = await createResource({
    name: '公开 raw 有末尾换行',
    kind: 'raw',
    content: 'alpha\nbeta\n',
  });
  const first = await createAggregate({
    name: '文件聚合 raw 逐字',
    kind: 'file',
    config: { format: 'raw', resourceIds: [noNewline.id] },
  });
  const firstRes = expectPublicOk(
    await publicRequest(first.publicPath),
    'text/plain',
    'raw 单资源',
  );
  assert.equal(firstRes.text, 'alpha\nbeta');
  assert.equal(firstRes.headers['x-subdeck-mode'], 'file-aggregate');
  assert.equal(firstRes.headers['x-subdeck-format'], 'raw');

  const second = await createAggregate({
    name: '文件聚合 raw 末尾换行',
    kind: 'file',
    config: { format: 'raw', resourceIds: [withNewline.id] },
  });
  const secondRes = expectPublicOk(
    await publicRequest(second.publicPath),
    'text/plain',
    'raw 末尾换行',
  );
  assert.equal(secondRes.text, 'alpha\nbeta\n');
});

test('raw 多资源：按顺序拼接，前段非换行补一个 \\n，不插入分隔标题', async () => {
  const a = await createResource({ name: '公开 raw 段 A', kind: 'raw', content: 'alpha\nbeta' });
  const b = await createResource({ name: '公开 raw 段 B', kind: 'raw', content: 'gamma\n' });
  const c = await createResource({ name: '公开 raw 段 C', kind: 'raw', content: 'delta' });
  const aggregate = await createAggregate({
    name: '文件聚合 raw 拼接',
    kind: 'file',
    config: { format: 'raw', resourceIds: [a.id, b.id, c.id] },
  });
  const response = expectPublicOk(
    await publicRequest(aggregate.publicPath),
    'text/plain',
    'raw 多资源',
  );
  assert.equal(response.text, 'alpha\nbeta\ngamma\ndelta');
  assert.ok(!response.text.includes('公开 raw 段'));
  assert.ok(!response.text.includes('delta\ndelta'));

  const noExtra = await createAggregate({
    name: '文件聚合 raw 不双空行',
    kind: 'file',
    config: { format: 'raw', resourceIds: [b.id, c.id] },
  });
  const noExtraRes = await publicRequest(noExtra.publicPath);
  assert.equal(noExtraRes.text, 'gamma\ndelta', '前段已以换行结尾时不补第二个换行');
});

test('raw 空片段：按有效空文本处理，不产生额外空行', async () => {
  const empty = await createResource({ name: '公开 raw 空片段', kind: 'raw', content: '' });
  const text = await createResource({ name: '公开 raw 非空片段', kind: 'raw', content: 'x' });
  const emptyFirst = await createAggregate({
    name: '文件聚合 raw 空前段',
    kind: 'file',
    config: { format: 'raw', resourceIds: [empty.id, text.id] },
  });
  assert.equal((await publicRequest(emptyFirst.publicPath)).text, 'x');
  const emptyLast = await createAggregate({
    name: '文件聚合 raw 空后段',
    kind: 'file',
    config: { format: 'raw', resourceIds: [text.id, empty.id] },
  });
  assert.equal((await publicRequest(emptyLast.publicPath)).text, 'x\n');
});

test('停用/缺失成员跳过并 partial；全部不可用 502', async () => {
  const enabled = await createResource({ name: '公开 raw 启用', kind: 'raw', content: 'keep\n' });
  const disabled = await createResource({
    name: '公开 raw 停用',
    kind: 'raw',
    content: 'drop\n',
    enabled: false,
  });
  const partial = await createAggregate({
    name: '文件聚合 raw partial',
    kind: 'file',
    config: { format: 'raw', resourceIds: [disabled.id, enabled.id] },
  });
  const response = expectPublicOk(
    await publicRequest(partial.publicPath),
    'text/plain',
    'raw partial',
  );
  assert.equal(response.headers['x-subdeck-partial'], '1');
  assert.equal(response.text, 'keep\n');

  // 聚合创建时校验成员存在；成员在创建后被删除 → 公开路径 502（全部不可用）。
  const missing = await createAggregate({
    name: '文件聚合 raw 全部缺失',
    kind: 'file',
    config: { format: 'raw', resourceIds: [enabled.id] },
  });
  const detail = await requireInstance().request(`/api/v1/resources/${enabled.id}`);
  const deleted = await requireInstance().request(`/api/v1/resources/${enabled.id}`, {
    method: 'DELETE',
    headers: { 'if-match': detail.headers.etag },
  });
  assert.equal(deleted.status, 204, deleted.text);
  const failed = await publicRequest(missing.publicPath);
  assert.equal(failed.status, 502, failed.text);
  assert.equal(failed.headers['cache-control'], 'no-store');
  assert.equal(failed.headers['x-subdeck-partial'], undefined);
});

test('raw 超过 4 MB → 502（不返回部分内容）', async () => {
  const bigId = insertRawResource({
    slug: 'r3-file-raw-big',
    name: '公开 raw 超限',
    kind: 'raw',
    content: 'x'.repeat(MAX_BYTES + 1),
  });
  const aggregate = await createAggregate({
    name: '文件聚合 raw 超限',
    kind: 'file',
    config: { format: 'raw', resourceIds: [bigId] },
  });
  const response = await publicRequest(aggregate.publicPath);
  assert.equal(response.status, 502, response.text);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.ok(response.buffer.length < 1024, '不得回传超限内容');
});

test('GET/HEAD/ETag/304/CORS：头部与长度语义与其他聚合一致', async () => {
  const resource = await createResource({
    name: '公开 raw 条件请求',
    kind: 'raw',
    content: 'etag-body',
  });
  const aggregate = await createAggregate({
    name: '文件聚合 raw 条件请求',
    kind: 'file',
    config: { format: 'raw', resourceIds: [resource.id] },
  });
  const get = expectPublicOk(
    await publicRequest(aggregate.publicPath),
    'text/plain',
    '条件请求 GET',
  );
  const etag = get.headers.etag;

  const notModified = await publicRequest(aggregate.publicPath, {
    headers: { 'if-none-match': `W/${etag}` },
  });
  assert.equal(notModified.status, 304);
  assert.equal(notModified.text, '');
  assert.equal(notModified.headers.etag, etag);
  assert.equal(notModified.headers['cache-control'], 'no-cache');
  assert.equal(notModified.headers['access-control-allow-origin'], '*');

  const wildcard = await publicRequest(aggregate.publicPath, {
    headers: { 'if-none-match': '*' },
  });
  // @fastify/etag 只实现精确/弱标签匹配，不做 `*` 通配 304。
  assert.equal(wildcard.status, 200);

  const wrong = await publicRequest(aggregate.publicPath, {
    headers: { 'if-none-match': '"stale"' },
  });
  assert.equal(wrong.status, 200);

  const head = await publicRequest(aggregate.publicPath, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.buffer.length, 0);
  assert.equal(head.headers.etag, etag);
  assert.equal(Number(head.headers['content-length']), get.buffer.length);
  assert.equal(head.headers['cache-control'], 'no-cache');
  assert.equal(head.headers['x-content-type-options'], 'nosniff');

  const head304 = await publicRequest(aggregate.publicPath, {
    method: 'HEAD',
    headers: { 'if-none-match': etag },
  });
  assert.equal(head304.status, 304);
  assert.equal(head304.buffer.length, 0);
});

test('访问密钥：query / X-Access-Token / X-Token；错误缺失 404，停用/未知/错格式 404', async () => {
  const resource = await createResource({
    name: '公开 raw 受保护',
    kind: 'raw',
    content: 'secret-body',
  });
  const aggregate = await createAggregate({
    name: '文件聚合 raw 受保护',
    kind: 'file',
    config: { format: 'raw', resourceIds: [resource.id] },
    accessToken: FILE_TOKEN,
  });

  expectNotFound(await publicRequest(aggregate.publicPath), '缺失 token');
  expectNotFound(await publicRequest(`${aggregate.publicPath}?token=wrong`), '错误 token');
  expectNotFound(
    await publicRequest(aggregate.publicPath, { headers: { 'x-access-token': 'wrong' } }),
    '错误 X-Access-Token',
  );

  const viaQuery = await publicRequest(`${aggregate.publicPath}?token=${FILE_TOKEN}`);
  assert.equal(viaQuery.status, 200);
  assert.equal(viaQuery.text, 'secret-body');
  assert.ok(!viaQuery.text.includes(FILE_TOKEN));
  assert.ok(!JSON.stringify(viaQuery.headers).includes(FILE_TOKEN));

  const viaHeader = await publicRequest(aggregate.publicPath, {
    headers: { 'x-access-token': FILE_TOKEN },
  });
  assert.equal(viaHeader.status, 200);
  const viaXToken = await publicRequest(aggregate.publicPath, {
    headers: { 'x-token': FILE_TOKEN },
  });
  assert.equal(viaXToken.status, 200);

  // 停用聚合 → 404，即使 token 正确。
  const detail = await requireInstance().request(`/api/v1/aggregates/${aggregate.id}`);
  const disabled = await requireInstance().request(`/api/v1/aggregates/${aggregate.id}/enabled`, {
    method: 'PUT',
    headers: { 'if-match': detail.headers.etag },
    body: { enabled: false },
  });
  assert.equal(disabled.status, 200, disabled.text);
  expectNotFound(await publicRequest(`${aggregate.publicPath}?token=${FILE_TOKEN}`), '停用聚合');

  // 未知 slug 与错误格式路径（格式必须与 config.format 一致）。
  expectNotFound(await publicRequest(`/opml/${aggregate.slug}`), 'raw 聚合走 opml 路径');
  expectNotFound(await publicRequest('/raw/file-zzzzzzzz'), '未知 slug');
  expectNotFound(await publicRequest('/raw/file-zzzzzzzz?token=wrong'), '未知 slug 带 token');
  // 旧后缀即使聚合存在也 404。
  expectNotFound(
    await publicRequest(`/raw/${aggregate.slug}.txt?token=${FILE_TOKEN}`),
    'raw 聚合旧 .txt',
  );
});

test('访问密钥新旧格式：旧 base64url 与自定义 sk- 值均可访问，错误值 404', async () => {
  const resource = await createResource({
    name: '公开 raw 新旧 token',
    kind: 'raw',
    content: 'legacy-body',
  });
  const legacyToken = 'legacy-token_With-url-Safe-123';
  const legacy = await createAggregate({
    name: '旧令牌文件聚合',
    kind: 'file',
    config: { format: 'raw', resourceIds: [resource.id] },
    accessToken: legacyToken,
  });
  expectPublicOk(
    await publicRequest(`${legacy.publicPath}?token=${encodeURIComponent(legacyToken)}`),
    'text/plain',
    '旧 base64url token',
  );
  expectNotFound(await publicRequest(`${legacy.publicPath}?token=wrong`), '旧 token 错误值');
  assert.equal(legacy.hasAccessToken, true, '旧值原样保存');

  const skCustom = 'sk-customValue_With-dash123';
  const custom = await createAggregate({
    name: '自定义 sk- 文件聚合',
    kind: 'file',
    config: { format: 'raw', resourceIds: [resource.id] },
    accessToken: skCustom,
  });
  assert.equal(custom.hasAccessToken, true, '自定义 sk- 值不得被格式强校验拒绝');
  expectPublicOk(
    await publicRequest(`${custom.publicPath}?token=${encodeURIComponent(skCustom)}`),
    'text/plain',
    '自定义 sk- token',
  );
});

test('错误 token/停用/未知路径不返回 301/302/401/403', async () => {
  const resource = await createResource({ name: '公开 raw 状态', kind: 'raw', content: 'x' });
  const aggregate = await createAggregate({
    name: '文件聚合 raw 状态',
    kind: 'file',
    config: { format: 'raw', resourceIds: [resource.id] },
    accessToken: FILE_TOKEN,
  });
  const requests = [
    `/raw/${aggregate.slug}`,
    `/raw/${aggregate.slug}?token=wrong`,
    `/raw/${aggregate.slug}.txt?token=${FILE_TOKEN}`,
    '/raw/no-such-file',
  ];
  for (const pathname of requests) {
    const response = await publicRequest(pathname, {
      headers: { 'if-none-match': '"whatever"' },
    });
    assert.equal(response.status, 404, pathname);
    assert.ok(![301, 302, 401, 403].includes(response.status), pathname);
    assert.equal(response.headers.location, undefined, pathname);

    assert.equal(response.headers['www-authenticate'], undefined, pathname);
  }
});
