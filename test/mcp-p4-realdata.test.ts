import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { Database } from 'node:sqlite';
import test, { after, before } from 'node:test';
import {
  REALTEST_DIR_ENV,
  assertSnapshotUnchanged,
  readOnlyRows,
  realtestDirFromEnv,
  startRealCopyInstance,
} from './helpers/realtest-instance.ts';

type RealCopy = NonNullable<Awaited<ReturnType<typeof startRealCopyInstance>>>;
type Instance = RealCopy['instance'];
type HttpResult = Awaited<ReturnType<Instance['request']>>;
type RequestOptions = {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
  auth?: boolean;
};
type InstanceWithRequest = Omit<Instance, 'request'> & {
  request: (pathname: string, options?: RequestOptions) => Promise<HttpResult>;
};
type TableSnapshot = { count: number; digest: string };
type Snapshot = Record<string, TableSnapshot>;
type ResourceRow = { id: number; slug: string };
type DisposeEvidence = Awaited<ReturnType<RealCopy['dispose']>>;

/*
 * P4 真库只读副本验证。
 *
 * master 只读；所有写操作只发生在临时副本，对象统一 p4test- 前缀，
 * finally 清理后用 SQL 复核零残留。真实字段只做计数/digest，不输出值；
 * 公开端点只做 initialize/ping/内置 tools/list，绝不触发真实上游 tools/list。
 */

const masterDir = realtestDirFromEnv();
const skip = masterDir ? false : `${REALTEST_DIR_ENV} 未设置（测试阶段必须设置并 0 skip）`;
const prefix = `p4test-${crypto.randomBytes(4).toString('hex')}-`;
const TABLES = [
  'mcp_servers',
  'mcp_profiles',
  'mcp_profile_tools',
  'mcp_tool_prefs',
  'mcp_tokens',
  'mcp_aggregations',
  'mcp_aggregation_servers',
  'mcp_aggregation_tools',
  'mcp_tool_cache',
];

let real: RealCopy | null = null;
let instance: InstanceWithRequest | null = null;
let baseline: Snapshot | null = null;
let realResource: ResourceRow | null = null;
let realAggregation: ResourceRow | null = null;
let createdResourceId = 0;
let createdAggregationId = 0;
let createdMemberId = 0;
let builtinToken = '';
let resourceToken = '';
let disposeEvidence: DisposeEvidence | null = null;

function requireInstance(): InstanceWithRequest {
  assert.ok(instance, '实例必须已启动');
  return instance;
}

function requireBaseline(): Snapshot {
  assert.ok(baseline, '基线快照必须已采集');
  return baseline;
}

function requireReal(): RealCopy {
  assert.ok(real, '真库副本必须已启动');
  return real;
}

function digest(value: unknown): string {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(value ?? null))
    .digest('hex');
}

function tableSnapshot(): Snapshot {
  const result: Snapshot = {};
  for (const table of TABLES) {
    const rows = requireInstance().query.all(`SELECT * FROM ${table} ORDER BY rowid`);
    result[table] = { count: rows.length, digest: digest(rows) };
  }
  return result;
}

function expectSameSnapshot(actual: Snapshot, expected: Snapshot, label: string) {
  for (const table of TABLES) {
    assert.equal(actual[table].count, expected[table].count, `${label} ${table} 行数`);
    assert.equal(actual[table].digest, expected[table].digest, `${label} ${table} 内容`);
  }
}

function summarize(result: HttpResult) {
  return `status=${result.status} error.code=${result.body?.error?.code || ''}`;
}

async function api(
  pathname: string,
  { method = 'GET', body, auth = true }: RequestOptions = {},
): Promise<HttpResult> {
  return requireInstance().request(pathname, { method, body, auth });
}

function expectStatus(result: HttpResult, status: number, label: string) {
  assert.equal(result.status, status, `${label} ${summarize(result)}`);
}

function expectOkJson(result: HttpResult, label: string) {
  expectStatus(result, 200, label);
  assert.match(result.headers['content-type'] || '', /^application\/json; charset=utf-8$/, label);
}

function prefixLeftovers() {
  const count = (table: string, column: string, pattern: string) =>
    Number(
      requireInstance().query.get(`SELECT COUNT(*) AS n FROM ${table} WHERE ${column} LIKE ?`, [
        pattern,
      ]).n,
    );
  return {
    servers: count('mcp_servers', 'slug', `${prefix}%`),
    aggregations: count('mcp_aggregations', 'slug', `${prefix}%`),
    members: count('mcp_aggregation_servers', 'slug', `${prefix}%`),
    tokens: count('mcp_tokens', 'name', `${prefix}%`),
  };
}

function assertNoTokenHashes(result: HttpResult, label: string) {
  const hashes = requireInstance().query.all('SELECT token_hash FROM mcp_tokens');
  for (const row of hashes) {
    assert.equal(result.text.includes(row.token_hash), false, `${label} 泄露 token_hash`);
  }
  assert.doesNotMatch(result.text, /config_cipher|token_hash/, `${label} 泄露内部字段`);
}

function writeCopy(sql: string, params: string[] = []) {
  const db = new Database(requireInstance().dbPath);
  try {
    db.exec('PRAGMA busy_timeout=5000');
    return db.prepare(sql).run(...params);
  } finally {
    db.close();
  }
}

async function createFixtureObjects() {
  const resource = await api('/api/v1/mcp/servers', {
    method: 'POST',
    body: {
      name: `${prefix}资源`,
      slug: `${prefix}res`,
      transport: 'http',
      url: 'http://127.0.0.1:9/mcp',
      allowPrivate: true,
      directEnabled: false,
      timeout: 1,
    },
  });
  expectStatus(resource, 201, '副本创建资源');
  createdResourceId = resource.body.data.server.id;
  const aggregation = await api('/api/v1/mcp/aggregations', {
    method: 'POST',
    body: { name: `${prefix}聚合`, slug: `${prefix}agg` },
  });
  expectStatus(aggregation, 201, '副本创建聚合');
  createdAggregationId = aggregation.body.data.aggregation.id;
  const member = await api(`/api/v1/mcp/aggregations/${createdAggregationId}/servers`, {
    method: 'POST',
    body: {
      name: `${prefix}成员`,
      slug: `${prefix}mem`,
      transport: 'http',
      url: 'http://127.0.0.1:9/mcp',
      allowPrivate: true,
      timeout: 1,
    },
  });
  expectStatus(member, 201, '副本创建成员');
  createdMemberId = member.body.data.server.id;
  const token = await api(`/api/v1/mcp/servers/${createdResourceId}/tokens`, {
    method: 'POST',
    body: { name: `${prefix}token-res`, profile: 'full' },
  });
  expectStatus(token, 201, '副本创建资源 Token');
  resourceToken = token.body.data.plaintext;
  assert.match(resourceToken, /^sk-[A-Za-z0-9]{48}$/);
}

async function cleanupFixtureObjects() {
  if (createdMemberId && createdAggregationId) {
    await api(`/api/v1/mcp/aggregations/${createdAggregationId}/servers/${createdMemberId}`, {
      method: 'DELETE',
    });
  }
  if (createdAggregationId) {
    await api(`/api/v1/mcp/aggregations/${createdAggregationId}?confirm=1`, { method: 'DELETE' });
  }
  if (createdResourceId) {
    await api(`/api/v1/mcp/servers/${createdResourceId}`, { method: 'DELETE' });
  }
  writeCopy('DELETE FROM mcp_tokens WHERE name LIKE ?', [`${prefix}%`]);
}

before(async () => {
  real = await startRealCopyInstance();
  if (!real) return;
  instance = real.instance;
  realResource =
    requireInstance().query.get(
      'SELECT id, slug FROM mcp_servers WHERE builtin = 0 AND enabled = 1 AND direct_enabled = 1 ORDER BY id LIMIT 1',
    ) || null;
  realAggregation =
    requireInstance().query.get(
      'SELECT id, slug FROM mcp_aggregations WHERE enabled = 1 ORDER BY id LIMIT 1',
    ) || null;
  baseline = tableSnapshot();
});

after(async () => {
  if (!real) return;
  await cleanupFixtureObjects();
  const leftovers = prefixLeftovers();
  assert.deepEqual(
    leftovers,
    { servers: 0, aggregations: 0, members: 0, tokens: 0 },
    '测试对象残留',
  );
  assertSnapshotUnchanged(real.masterBefore, real.snapshotMaster(), '真库 master（用例结束）');
  disposeEvidence = await real.dispose();
  assert.equal(disposeEvidence.netAttempts, 0, '真库副本不得有网络尝试');
});

test('真库副本启动后 9 张 MCP 表可读且真实对象只读分布一致', { skip }, () => {
  assert.equal(prefixLeftovers().servers, 0);
  for (const table of TABLES) {
    const rows = requireInstance().query.all(`SELECT * FROM ${table}`);
    assert.ok(Array.isArray(rows), `${table} 可读`);
  }
  assert.equal(requireBaseline().mcp_profiles.count, 4, '4 个 Profile');
  for (const table of TABLES) {
    assert.ok(Number.isInteger(requireBaseline()[table].count), `${table} 行数`);
    assert.match(requireBaseline()[table].digest, /^[0-9a-f]{64}$/, `${table} digest`);
  }
});

test('真实对象管理 API 只读访问、未登录 401、响应不含内部字段', { skip }, async () => {
  const endpoints = [
    '/api/v1/mcp/servers',
    '/api/v1/mcp/aggregations',
    '/api/v1/mcp/tokens',
    '/api/v1/mcp/profiles',
    '/api/v1/mcp/tools',
    '/api/v1/mcp/public-url',
    '/api/v1/mcp/export',
    '/api/v1/mcp/servers/0',
    '/api/v1/mcp/servers/0/tokens',
  ];
  for (const pathname of endpoints) {
    const unauth = await api(pathname, { auth: false });
    expectStatus(unauth, 401, `${pathname} 未登录`);
    const result = await api(pathname);
    expectOkJson(result, pathname);
    assertNoTokenHashes(result, pathname);
    if (pathname === '/api/v1/mcp/servers') {
      assert.equal(result.body.meta.builtin.id, 0, '内置项在 meta.builtin');
      assert.equal(
        result.body.data.some((item: { id: number }) => item.id === 0),
        false,
        'data 只含外部项',
      );
    }
    if (pathname === '/api/v1/mcp/tokens') {
      for (const item of result.body.data) assert.equal(item.tokenPrefix.length, 12);
    }
  }
  if (realResource) {
    const detail = await api(`/api/v1/mcp/servers/${realResource.id}`);
    expectOkJson(detail, '真实资源详情');
    assert.equal(detail.body.data.server.id, realResource.id);
    assertNoTokenHashes(detail, '真实资源详情');
  }
  if (realAggregation) {
    const detail = await api(`/api/v1/mcp/aggregations/${realAggregation.id}`);
    expectOkJson(detail, '真实聚合详情');
    assert.equal(detail.body.data.aggregation.id, realAggregation.id);
    const tokens = await api(`/api/v1/mcp/aggregations/${realAggregation.id}/tokens`);
    expectOkJson(tokens, '真实聚合 Token 列表');
    assertNoTokenHashes(tokens, '真实聚合 Token 列表');
  }
  expectSameSnapshot(tableSnapshot(), requireBaseline(), '只读阶段');
});

test(
  '公开 MCP：内置 initialize/tools-list/SSE，坏 Token 401，不校验 Accept',
  { skip },
  async () => {
    const token = await api('/api/v1/mcp/tokens', {
      method: 'POST',
      body: { name: `${prefix}token-builtin`, profile: 'full' },
    });
    expectStatus(token, 201, '副本创建内置 Token');
    builtinToken = token.body.data.plaintext;
    const init = await requireInstance().request('/mcp', {
      method: 'POST',
      auth: false,
      body: { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
      headers: { authorization: `Bearer ${builtinToken}`, accept: 'text/plain' },
    });
    expectStatus(init, 200, '内置 initialize 任意 Accept');
    assert.equal(init.body.result.serverInfo.name, 'subdeck');
    const ping = await requireInstance().request('/mcp', {
      method: 'POST',
      auth: false,
      body: { jsonrpc: '2.0', id: 2, method: 'ping' },
      headers: { authorization: `Bearer ${builtinToken}` },
    });
    expectStatus(ping, 200, '内置 ping');
    const list = await requireInstance().request('/mcp', {
      method: 'POST',
      auth: false,
      body: { jsonrpc: '2.0', id: 3, method: 'tools/list' },
      headers: { authorization: `Bearer ${builtinToken}` },
    });
    expectStatus(list, 200, '内置 tools/list');
    assert.ok(Array.isArray(list.body.result.tools));
    const bad = await requireInstance().request('/mcp', {
      method: 'POST',
      auth: false,
      body: { jsonrpc: '2.0', id: 4, method: 'ping' },
      headers: { authorization: 'Bearer sdk_00000000_invalid' },
    });
    expectStatus(bad, 401, '坏 Token');
    const controller = new AbortController();
    const response = await fetch(`${requireInstance().baseUrl}/mcp`, {
      headers: { authorization: `Bearer ${builtinToken}`, accept: 'application/json' },
      signal: controller.signal,
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') || '', /^text\/event-stream/);
    assert.ok(response.body, 'SSE 响应必须有 body');
    const reader = response.body.getReader();
    const first = await reader.read();
    controller.abort();
    assert.ok(first.value, '首帧必须包含数据');
    assert.match(Buffer.from(first.value).toString('utf8'), /event: endpoint/);
  },
);

test('公开 MCP：真实资源/聚合 initialize 与绑定不匹配 403', { skip }, async () => {
  if (realResource) {
    const token = await api(`/api/v1/mcp/servers/${realResource.id}/tokens`, {
      method: 'POST',
      body: { name: `${prefix}token-real-res`, profile: 'full' },
    });
    expectStatus(token, 201, '真实资源 Token');
    const init = await requireInstance().request(
      `/mcp/s/${encodeURIComponent(realResource.slug)}`,
      {
        method: 'POST',
        auth: false,
        body: { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
        headers: { authorization: `Bearer ${token.body.data.plaintext}` },
      },
    );
    expectStatus(init, 200, '真实资源 initialize');
    const mismatch = await requireInstance().request(
      `/mcp/s/${encodeURIComponent(realResource.slug)}`,
      {
        method: 'POST',
        auth: false,
        body: { jsonrpc: '2.0', id: 2, method: 'ping' },
        headers: { authorization: `Bearer ${builtinToken}` },
      },
    );
    expectStatus(mismatch, 403, '内置 Token 绑定不匹配');
    assert.equal(mismatch.body.error.data.error_code, 'token_endpoint_mismatch');
  }
  if (realAggregation) {
    const token = await api(`/api/v1/mcp/aggregations/${realAggregation.id}/tokens`, {
      method: 'POST',
      body: { name: `${prefix}token-real-agg`, profile: 'full' },
    });
    expectStatus(token, 201, '真实聚合 Token');
    const init = await requireInstance().request(
      `/mcp/g/${encodeURIComponent(realAggregation.slug)}`,
      {
        method: 'POST',
        auth: false,
        body: { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
        headers: { authorization: `Bearer ${token.body.data.plaintext}` },
      },
    );
    expectStatus(init, 200, '真实聚合 initialize');
  }
});

test('副本写操作：创建-读取-删除全链路并清理，master 六字段不变', { skip }, async () => {
  await createFixtureObjects();
  const resource = await api(`/api/v1/mcp/servers/${createdResourceId}`);
  expectOkJson(resource, '副本资源详情');
  assert.equal(resource.body.data.server.slug, `${prefix}res`);
  const aggregation = await api(`/api/v1/mcp/aggregations/${createdAggregationId}`);
  expectOkJson(aggregation, '副本聚合详情');
  assert.equal(aggregation.body.data.aggregation.serverCount, 1);
  const exportResult = await api('/api/v1/mcp/export?target=resource&id=0');
  expectOkJson(exportResult, '副本导出');
  assert.ok(exportResult.body.data.config.mcpServers.subdeck);
  await cleanupFixtureObjects();
  createdResourceId = 0;
  createdAggregationId = 0;
  createdMemberId = 0;
  const leftovers = prefixLeftovers();
  assert.deepEqual(
    leftovers,
    { servers: 0, aggregations: 0, members: 0, tokens: 0 },
    '清理后零残留',
  );
  assertSnapshotUnchanged(
    requireReal().masterBefore,
    requireReal().snapshotMaster(),
    '写阶段 master',
  );
  expectSameSnapshot(tableSnapshot(), requireBaseline(), '清理后');
});

test('真实字段未外泄：响应/审计不含 token_hash 或 config_cipher', { skip }, () => {
  const hashes = readOnlyRows(requireInstance().dbPath, 'SELECT token_hash FROM mcp_tokens').map(
    (row) => row.token_hash,
  ) as string[];
  const audits = requireInstance().query.all('SELECT action, detail FROM audit_logs');
  for (const row of audits) {
    const detail = String(row.detail || '');
    assert.doesNotMatch(detail, /config_cipher|token_hash/, row.action);
    for (const hash of hashes) assert.equal(detail.includes(hash), false, row.action);
  }
  assert.ok(Array.isArray(hashes));
});
