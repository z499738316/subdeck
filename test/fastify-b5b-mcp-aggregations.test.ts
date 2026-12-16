import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { closeB5b, createB5bApp, startMcpStub } from './helpers/b5b-app.ts';
import type { RuntimeServices } from '../src/composition/runtime-services.js';

type B5bContext = Awaited<ReturnType<typeof createB5bApp>>;
type Stub = Awaited<ReturnType<typeof startMcpStub>>;
type StubOptions = Parameters<typeof startMcpStub>[0];
type HttpResult = Awaited<ReturnType<B5bContext['request']>>;
type RequestOptions = {
  body?: unknown;
  headers?: Record<string, string>;
  origin?: string | null;
};
type Context = Omit<B5bContext, 'request'> & {
  request: (method: string, url: string, options?: RequestOptions) => Promise<HttpResult>;
};
type Aggregation = { id: number; slug: string; name: string };
type Member = { id: number; slug: string };

// 批次 10j：单行查询必有结果；缺失即失败（与直接解引用等价的显式守卫）。
function requireRow(db: Context['db'], sql: string, ...params: Array<string | number>) {
  const row = db.prepare(sql).get(...params);
  assert.ok(row, `查询无结果：${sql}`);
  return row;
}

// 批次 10j：app.services 在多入口 seam 交集下退化为 never，边界收窄到组合根 RuntimeServices。
function requireServices(context: Context): RuntimeServices {
  assert.ok(context.app.services, 'services 未装配');
  return context.app.services as RuntimeServices;
}

async function setup(t: TestContext, stubOptions: StubOptions = {}) {
  const stub = await startMcpStub(stubOptions);
  const ctx = (await createB5bApp({ withAdmin: true })) as Context;
  t.after(async () => {
    await closeB5b(ctx);
    await stub.close();
  });
  return { ctx, stub };
}

async function createAggregation(
  ctx: Context,
  body: Record<string, unknown> = {},
): Promise<Aggregation> {
  const created = await ctx.request('POST', '/api/v1/mcp/aggregations', {
    body: { name: 'B5b 聚合', slug: 'b5b-agg', ...body },
  });
  assert.equal(created.status, 201, created.text);
  return created.json.data.aggregation;
}

async function createMember(ctx: Context, aggregationId: number, stub: Stub): Promise<Member> {
  const created = await ctx.request('POST', `/api/v1/mcp/aggregations/${aggregationId}/servers`, {
    body: { name: 'B5b 成员', slug: 'm1', transport: 'http', url: stub.url, allowPrivate: true },
  });
  assert.equal(created.status, 201, created.text);
  return created.json.data.server;
}

async function enableAggregationTools(ctx: Context, aggregationId: number): Promise<string[]> {
  const config = await ctx.request(
    'GET',
    `/api/v1/mcp/aggregations/${aggregationId}/tools?refresh=true`,
  );
  assert.equal(config.status, 200, config.text);
  const names = config.json.data.tools.map((tool: { name: string }) => tool.name);
  const saved = await ctx.request('PUT', `/api/v1/mcp/aggregations/${aggregationId}/tools`, {
    body: { tools: Object.fromEntries(names.map((name: string) => [name, true])) },
  });
  assert.equal(saved.status, 200, saved.text);
  return names;
}

test('B5b-AC-02 聚合 CRUD：201+Location/204/confirm 严格/slug 409/404', async (t: TestContext) => {
  const { ctx } = await setup(t);
  const aggregation = await createAggregation(ctx);
  assert.equal(aggregation.slug, 'b5b-agg');

  const list = await ctx.request('GET', '/api/v1/mcp/aggregations');
  assert.equal(list.status, 200, list.text);
  assert.equal(list.json.meta.aggregationCount, 1);
  assert.equal(list.json.pagination.total, 1);

  const dup = await ctx.request('POST', '/api/v1/mcp/aggregations', {
    body: { name: 'dup', slug: 'b5b-agg' },
  });
  assert.equal(dup.status, 409);
  assert.equal(dup.json.error.code, 'slug_conflict');

  const cross = await ctx.request('POST', '/api/v1/mcp/aggregations', {
    body: { name: 'cross', resourceId: 1 },
  });
  assert.equal(cross.status, 422);

  const got = await ctx.request('GET', `/api/v1/mcp/aggregations/${aggregation.id}`);
  assert.equal(got.status, 200);
  const updated = await ctx.request('PUT', `/api/v1/mcp/aggregations/${aggregation.id}`, {
    body: { name: 'B5b 改名' },
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.json.data.aggregation.name, 'B5b 改名');

  const missingConfirm = await ctx.request('DELETE', `/api/v1/mcp/aggregations/${aggregation.id}`);
  assert.equal(missingConfirm.status, 400);
  assert.equal(missingConfirm.json.error.code, 'confirmation_required');
  const looseConfirm = await ctx.request(
    'DELETE',
    `/api/v1/mcp/aggregations/${aggregation.id}?confirm=1`,
  );
  assert.equal(looseConfirm.status, 422);
  const deleted = await ctx.request(
    'DELETE',
    `/api/v1/mcp/aggregations/${aggregation.id}?confirm=true`,
  );
  assert.equal(deleted.status, 204);
  assert.equal(deleted.text, '');
  const nonNumeric = await ctx.request('GET', '/api/v1/mcp/aggregations/abc');
  assert.equal(nonNumeric.status, 404);
});

test('B5b-AC-02 成员 CRUD、工具刷新与 check：失败仍 200', async (t: TestContext) => {
  const { ctx, stub } = await setup(t);
  const aggregation = await createAggregation(ctx);
  const member = await createMember(ctx, aggregation.id, stub);
  assert.equal(member.slug, 'm1');

  const memberList = await ctx.request('GET', `/api/v1/mcp/aggregations/${aggregation.id}`);
  assert.equal(memberList.json.data.aggregation.members.length, 1);
  const memberDup = await ctx.request(
    'POST',
    `/api/v1/mcp/aggregations/${aggregation.id}/servers`,
    { body: { name: 'dup', slug: 'm1', transport: 'http', url: stub.url, allowPrivate: true } },
  );
  assert.equal(memberDup.status, 409);

  const names = await enableAggregationTools(ctx, aggregation.id);
  assert.ok(names.some((name) => name.includes('__')));

  const tools = await ctx.request('GET', `/api/v1/mcp/aggregations/${aggregation.id}/tools`);
  assert.equal(tools.status, 200);
  assert.equal(tools.json.data.enabledCount, names.length);

  const memberCheck = await ctx.request(
    'POST',
    `/api/v1/mcp/aggregations/${aggregation.id}/servers/${member.id}/actions/check`,
    { body: {} },
  );
  assert.equal(memberCheck.status, 200, memberCheck.text);
  assert.equal(memberCheck.json.data.result.status, 'on');

  const aggCheck = await ctx.request(
    'POST',
    `/api/v1/mcp/aggregations/${aggregation.id}/actions/check`,
    { body: {} },
  );
  assert.equal(aggCheck.status, 200, aggCheck.text);
  assert.equal(aggCheck.json.data.results.length, 1);

  const memberUpdated = await ctx.request(
    'PUT',
    `/api/v1/mcp/aggregations/${aggregation.id}/servers/${member.id}`,
    { body: { name: 'B5b 成员改名' } },
  );
  assert.equal(memberUpdated.status, 200);
  const memberDeleted = await ctx.request(
    'DELETE',
    `/api/v1/mcp/aggregations/${aggregation.id}/servers/${member.id}`,
  );
  assert.equal(memberDeleted.status, 204);
  assert.equal(memberDeleted.text, '');
});

test('B5b-AC-02 聚合 Token 与删除级联：撤销 Token/清成员/清工具/清缓存/关流', async (t: TestContext) => {
  const { ctx, stub } = await setup(t);
  const aggregation = await createAggregation(ctx);
  const member = await createMember(ctx, aggregation.id, stub);
  await enableAggregationTools(ctx, aggregation.id);
  const token = await ctx.request('POST', `/api/v1/mcp/aggregations/${aggregation.id}/tokens`, {
    body: { name: 'agg-token', rateLimit: 60 },
  });
  assert.equal(token.status, 201, token.text);
  assert.equal(token.json.data.plaintext.length, 51);
  const tokenId = token.json.data.item.id;

  const base = await ctx.listen();
  const stream = await fetch(`${base}/mcp/g/${aggregation.slug}`);
  assert.equal(stream.status, 401);
  const authedStream = await fetch(`${base}/mcp/g/${aggregation.slug}`, {
    headers: { authorization: `Bearer ${token.json.data.plaintext}` },
  });
  assert.equal(authedStream.status, 200);
  assert.ok(authedStream.body, '缺少 SSE 响应体');
  const reader = authedStream.body.getReader();
  const first = new TextDecoder().decode((await reader.read()).value);
  assert.match(first, /event: endpoint/);
  await reader.cancel();

  const deleted = await ctx.request(
    'DELETE',
    `/api/v1/mcp/aggregations/${aggregation.id}?confirm=true`,
  );
  assert.equal(deleted.status, 204, deleted.text);
  const counts = {
    aggregation: requireRow(ctx.db, 'SELECT COUNT(*) AS n FROM mcp_aggregations').n,
    member: requireRow(ctx.db, 'SELECT COUNT(*) AS n FROM mcp_aggregation_servers').n,
    tools: requireRow(ctx.db, 'SELECT COUNT(*) AS n FROM mcp_aggregation_tools').n,
    cache: requireRow(ctx.db, 'SELECT COUNT(*) AS n FROM mcp_tool_cache').n,
    activeTokens: requireRow(
      ctx.db,
      'SELECT COUNT(*) AS n FROM mcp_tokens WHERE revoked_at IS NULL',
    ).n,
  };
  assert.deepEqual(counts, { aggregation: 0, member: 0, tools: 0, cache: 0, activeTokens: 0 });
  const revoked = requireRow(
    ctx.db,
    'SELECT revoked_at, enabled FROM mcp_tokens WHERE id = ?',
    tokenId,
  );
  assert.ok(revoked.revoked_at);
  assert.equal(revoked.enabled, 0);
  const after = await fetch(`${base}/mcp/g/${aggregation.slug}`, {
    headers: { authorization: `Bearer ${token.json.data.plaintext}` },
  });
  assert.equal(after.status, 404);
  void member;
});

test('B5b-AC-02 删除事务失败回滚：触发器失败时不留半套', async (t: TestContext) => {
  const { ctx, stub } = await setup(t);
  const aggregation = await createAggregation(ctx);
  const member = await createMember(ctx, aggregation.id, stub);
  const token = await ctx.request('POST', `/api/v1/mcp/aggregations/${aggregation.id}/tokens`, {
    body: { name: 'rollback-token' },
  });
  assert.equal(token.status, 201);
  ctx.db.exec(`
    CREATE TRIGGER b5b_block_delete BEFORE DELETE ON mcp_aggregations
    BEGIN SELECT RAISE(ABORT, 'blocked'); END;
  `);
  const failed = await ctx.request(
    'DELETE',
    `/api/v1/mcp/aggregations/${aggregation.id}?confirm=true`,
  );
  assert.equal(failed.status, 500, failed.text);
  assert.equal(requireRow(ctx.db, 'SELECT COUNT(*) AS n FROM mcp_aggregations').n, 1);
  assert.equal(requireRow(ctx.db, 'SELECT COUNT(*) AS n FROM mcp_aggregation_servers').n, 1);
  assert.equal(
    requireRow(ctx.db, 'SELECT COUNT(*) AS n FROM mcp_tokens WHERE revoked_at IS NULL').n,
    1,
  );
  ctx.db.exec('DROP TRIGGER b5b_block_delete');
  const retried = await ctx.request(
    'DELETE',
    `/api/v1/mcp/aggregations/${aggregation.id}?confirm=true`,
  );
  assert.equal(retried.status, 204, retried.text);
  assert.equal(requireRow(ctx.db, 'SELECT COUNT(*) AS n FROM mcp_aggregations').n, 0);
  void member;
});

test('B5b-AC-02 到期聚合：创建保持停用、网关 403 endpoint_disabled', async (t: TestContext) => {
  const { ctx } = await setup(t);
  const created = await ctx.request('POST', '/api/v1/mcp/aggregations', {
    body: { name: '过期聚合', slug: 'b5b-expired', expiresAt: '2020-01-01T00:00:00.000Z' },
  });
  assert.equal(created.status, 201, created.text);
  assert.equal(created.json.data.aggregation.enabled, false);
  const token = await ctx.request(
    'POST',
    `/api/v1/mcp/aggregations/${created.json.data.aggregation.id}/tokens`,
    { body: { name: 'expired-token' } },
  );
  assert.equal(token.status, 201, token.text);
  const base = await ctx.listen();
  const response = await fetch(`${base}/mcp/g/b5b-expired`, {
    headers: { authorization: `Bearer ${token.json.data.plaintext}` },
  });
  assert.equal(response.status, 403);
  assert.match(await response.text(), /endpoint_disabled/);
});

test('B5b-AC-07 成员创建审计 detail 白名单：不含上游 host', async (t: TestContext) => {
  const { ctx } = await setup(t);
  const aggregation = await createAggregation(ctx);
  const created = await ctx.request('POST', `/api/v1/mcp/aggregations/${aggregation.id}/servers`, {
    body: {
      name: 'member-audit',
      slug: 'member-audit',
      transport: 'http',
      url: 'http://192.0.2.7:8888/mcp',
      allowPrivate: true,
    },
  });
  assert.equal(created.status, 201, created.text);
  const row = ctx.db
    .prepare(
      "SELECT detail FROM audit_logs WHERE action = 'mcp.member_create' ORDER BY id DESC LIMIT 1",
    )
    .get() as { detail: string };
  assert.deepEqual(Object.keys(JSON.parse(row.detail)).sort(), [
    'aggregationId',
    'envCount',
    'headerCount',
    'slug',
    'transport',
  ]);
  for (const canary of ['192.0.2.7', '8888']) {
    assert.equal(row.detail.includes(canary), false, canary);
  }
});

function auditCounts(ctx: Context, actions: string[]) {
  return Object.fromEntries(
    actions.map((action) => [
      action,
      requireRow(ctx.db, 'SELECT COUNT(*) AS n FROM audit_logs WHERE action = ?', action).n,
    ]),
  );
}

async function expectAggregationUpdateFailure(ctx: Context, aggregation: Aggregation) {
  const renamed = await ctx.request('PUT', `/api/v1/mcp/aggregations/${aggregation.id}`, {
    body: { name: 'should-not-apply' },
  });
  assert.equal(renamed.status, 503, renamed.text);
  assert.equal(renamed.json.error.code, 'unavailable');
  const row = requireRow(ctx.db, 'SELECT name FROM mcp_aggregations WHERE id = ?', aggregation.id);
  assert.equal(row.name, 'B5b 聚合');
}

async function expectToolsUpdateFailure(
  ctx: Context,
  aggregation: Aggregation,
  toolName: string,
  prefsBefore: number,
) {
  const tools = await ctx.request('PUT', `/api/v1/mcp/aggregations/${aggregation.id}/tools`, {
    body: { tools: { [toolName]: false } },
  });
  assert.equal(tools.status, 503, tools.text);
  assert.equal(
    requireRow(ctx.db, 'SELECT COUNT(*) AS n FROM mcp_aggregation_tools').n,
    prefsBefore,
  );
}

async function expectMemberDeleteFailure(ctx: Context, aggregation: Aggregation, memberId: number) {
  const removed = await ctx.request(
    'DELETE',
    `/api/v1/mcp/aggregations/${aggregation.id}/servers/${memberId}`,
  );
  assert.equal(removed.status, 503, removed.text);
  assert.equal(
    requireRow(ctx.db, 'SELECT COUNT(*) AS n FROM mcp_aggregation_servers WHERE id = ?', memberId)
      .n,
    1,
  );
}

test('B5b-AC-02 写前解密校验：坏密文时聚合/成员/工具开关与 SSE 不变', async (t: TestContext) => {
  const { ctx, stub } = await setup(t);
  const aggregation = await createAggregation(ctx);
  const member = await createMember(ctx, aggregation.id, stub);
  const names = await enableAggregationTools(ctx, aggregation.id);
  assert.ok(names.length > 0);
  const prefsBefore = Number(
    requireRow(ctx.db, 'SELECT COUNT(*) AS n FROM mcp_aggregation_tools').n,
  );
  const auditActions = ['mcp.aggregation_update', 'mcp.member_delete', 'mcp.tools_update'];
  const auditBefore = auditCounts(ctx, auditActions);
  const token = await ctx.request('POST', `/api/v1/mcp/aggregations/${aggregation.id}/tokens`, {
    body: { name: 'guard-token' },
  });
  assert.equal(token.status, 201, token.text);
  const base = await ctx.listen();
  const stream = await fetch(`${base}/mcp/g/${aggregation.slug}`, {
    headers: { authorization: `Bearer ${token.json.data.plaintext}` },
  });
  assert.equal(stream.status, 200);
  assert.ok(stream.body, '缺少 SSE 响应体');
  const reader = stream.body.getReader();
  await reader.read();
  assert.equal(requireServices(ctx).b5b.gateway.streamCount(), 1);

  ctx.db
    .prepare('UPDATE mcp_aggregation_servers SET config_cipher = ? WHERE id = ?')
    .run('corrupt-cipher', member.id);
  await expectAggregationUpdateFailure(ctx, aggregation);
  await expectToolsUpdateFailure(ctx, aggregation, names[0], prefsBefore);
  await expectMemberDeleteFailure(ctx, aggregation, member.id);
  assert.equal(requireServices(ctx).b5b.gateway.streamCount(), 1);
  assert.deepEqual(auditCounts(ctx, auditActions), auditBefore);
  await reader.cancel();
});

test('W3-1 MCP 聚合列表：q 搜索、分页 total 与 meta.stats', async (t: TestContext) => {
  const { ctx } = await setup(t);
  await createAggregation(ctx, { name: 'Alpha Agg', slug: 'alpha-agg', description: 'first' });
  await createAggregation(ctx, {
    name: 'Beta Agg',
    slug: 'beta-agg',
    description: 'Second',
    enabled: false,
  });
  await createAggregation(ctx, {
    name: 'Gamma Agg',
    slug: 'gamma-agg',
    expiresAt: '2000-01-01T00:00:00.000Z',
  });
  const search = await ctx.request('GET', '/api/v1/mcp/aggregations?q=SECOND');
  assert.equal(search.status, 200, search.text);
  assert.deepEqual(
    search.json.data.map((item: { slug: string }) => item.slug),
    ['beta-agg'],
  );
  assert.equal(search.json.pagination.total, 1);
  assert.equal(search.json.meta.aggregationCount, 3);
  assert.equal(search.json.meta.stats.total, 3);
  assert.equal(search.json.meta.stats.expired, 1);
  assert.equal(search.json.meta.stats.enabled, 1);
  assert.equal(search.json.meta.stats.protected, 0);
  const paged = await ctx.request('GET', '/api/v1/mcp/aggregations?pageSize=2&page=2');
  assert.equal(paged.json.data.length, 1);
  assert.equal(paged.json.pagination.total, 3);
});
