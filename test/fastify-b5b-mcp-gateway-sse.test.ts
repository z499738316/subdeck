import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { closeB5b, createB5bApp, startMcpStub, streamReader } from './helpers/b5b-app.ts';
import { flushAppAccessLogs } from './helpers/access-log-flush.ts';
import type { RuntimeServices } from '../src/composition/runtime-services.js';

type B5bContext = Awaited<ReturnType<typeof createB5bApp>>;
type Stub = Awaited<ReturnType<typeof startMcpStub>>;
type AppOptions = Parameters<typeof createB5bApp>[0];
type HttpResult = Awaited<ReturnType<B5bContext['request']>>;
type RequestOptions = {
  body?: unknown;
  headers?: Record<string, string>;
  origin?: string | null;
};
type Context = Omit<B5bContext, 'request'> & {
  request: (method: string, url: string, options?: RequestOptions) => Promise<HttpResult>;
};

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

// 批次 10j：SSE 响应体必存在；缺失即失败（与直接解引用等价的显式守卫）。
function requireBody(response: Response): { body: ReadableStream<Uint8Array> } {
  assert.ok(response.body, '缺少 SSE 响应体');
  return { body: response.body };
}

async function setup(t: TestContext, appOptions: AppOptions = {}) {
  const stub = await startMcpStub();
  const ctx = (await createB5bApp({ withAdmin: true, seed: null, ...appOptions })) as Context;
  t.after(async () => {
    await closeB5b(ctx);
    await stub.close();
  });
  return { ctx, stub };
}

async function builtinToken(ctx: Context, extra: Record<string, unknown> = {}) {
  const created = await ctx.request('POST', '/api/v1/mcp/tokens', {
    body: { name: 'sse-builtin', profile: 'full', rateLimit: 600, ...extra },
  });
  assert.equal(created.status, 201, created.text);
  return created.json.data;
}

async function createResource(ctx: Context, stub: Stub, extra: Record<string, unknown> = {}) {
  const created = await ctx.request('POST', '/api/v1/mcp/servers', {
    body: {
      name: 'SSE 资源',
      transport: 'http',
      url: stub.url,
      allowPrivate: true,
      directEnabled: true,
      timeout: 10,
      ...extra,
    },
  });
  assert.equal(created.status, 201, created.text);
  return created.json.data.server;
}

async function resourceToken(ctx: Context, serverId: number) {
  const created = await ctx.request('POST', `/api/v1/mcp/servers/${serverId}/tokens`, {
    body: { name: 'sse-resource', profile: 'full', rateLimit: 600 },
  });
  assert.equal(created.status, 201, created.text);
  return created.json.data;
}

async function openStream(base: string, pathName: string, token: string) {
  const response = await fetch(`${base}${pathName}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  return { response, reader: streamReader(requireBody(response)) };
}

type OpenedStream = Awaited<ReturnType<typeof openStream>>;

test('B5b-AC-04 SSE 三路径：四头逐字、首帧路径、Accept 忽略', async (t: TestContext) => {
  const { ctx, stub } = await setup(t);
  const base = await ctx.listen();
  const server = await createResource(ctx, stub, { slug: 'sse-res' });
  const builtin = await builtinToken(ctx);
  const resource = await resourceToken(ctx, server.id);
  const created = await ctx.request('POST', '/api/v1/mcp/aggregations', {
    body: { name: 'SSE 聚合', slug: 'sse-agg' },
  });
  assert.equal(created.status, 201);
  const aggToken = await ctx.request(
    'POST',
    `/api/v1/mcp/aggregations/${created.json.data.aggregation.id}/tokens`,
    { body: { name: 'sse-agg-token' } },
  );
  const cases: Array<[string, string, string]> = [
    ['/mcp', builtin.plaintext, '/mcp'],
    ['/mcp/s/sse-res', resource.plaintext, '/mcp/s/sse-res'],
    ['/mcp/g/sse-agg', aggToken.json.data.plaintext, '/mcp/g/sse-agg'],
    ['/mcp/s/subdeck', builtin.plaintext, '/mcp/s/subdeck'],
    ['/mcp?x=1', builtin.plaintext, '/mcp'],
  ];
  for (const [pathName, token, expected] of cases) {
    const { response, reader } = await openStream(base, pathName, token);
    assert.equal(response.status, 200, pathName);
    assert.equal(response.headers.get('content-type'), 'text/event-stream; charset=utf-8');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('connection'), 'keep-alive');
    assert.equal(response.headers.get('x-accel-buffering'), 'no');
    assert.equal(response.headers.get('access-control-allow-origin'), null);
    await reader.readUntil('event: endpoint', 3000);
    assert.match(reader.text, new RegExp(`event: endpoint\\ndata: ${expected}\\n\\n`));
    await reader.close();
  }
  const accepted = await fetch(`${base}/mcp`, {
    headers: { authorization: `Bearer ${builtin.plaintext}`, accept: 'application/json' },
  });
  assert.equal(accepted.status, 200);
  const plainAccept = streamReader(requireBody(accepted));
  await plainAccept.readUntil('event: endpoint', 3000);
  assert.match(plainAccept.text, /text\/event-stream|event: endpoint/);
  await plainAccept.close();
});

test('B5b-AC-04 SSE 认证/绑定/停用矩阵：401/403 且不建流', async (t: TestContext) => {
  const { ctx, stub } = await setup(t);
  const base = await ctx.listen();
  const server = await createResource(ctx, stub, { slug: 'sse-auth' });
  const builtin = await builtinToken(ctx);
  const cases: Array<[string, Record<string, string>]> = [
    [`${base}/mcp`, {}],
    [`${base}/mcp?token=${builtin.plaintext}`, {}],
    [`${base}/mcp`, { authorization: 'Bearer sk-' + 'A'.repeat(48) }],
    [`${base}/mcp`, { cookie: `cd_session=${builtin.plaintext}` }],
    [`${base}/mcp`, { authorization: `Basic ${Buffer.from('a:b').toString('base64')}` }],
  ];
  for (const [url, headers] of cases) {
    const response = await fetch(url, { headers });
    assert.equal(response.status, 401, url);
    assert.equal(response.headers.get('www-authenticate'), 'Bearer');
    assert.match(await response.text(), /unauthorized/);
  }
  assert.equal(requireServices(ctx).b5b.gateway.streamCount(), 0);
  const binding = await fetch(`${base}/mcp/s/${server.slug}`, {
    headers: { authorization: `Bearer ${builtin.plaintext}` },
  });
  assert.equal(binding.status, 403);
  assert.match(await binding.text(), /token_endpoint_mismatch/);

  const off = await ctx.request('PUT', '/api/v1/mcp/servers/0', { body: { enabled: false } });
  assert.equal(off.status, 200);
  const builtinOff = await fetch(`${base}/mcp`, {
    headers: { authorization: `Bearer ${builtin.plaintext}` },
  });
  assert.equal(builtinOff.status, 403);
  assert.match(await builtinOff.text(), /server_disabled/);
  await ctx.request('PUT', '/api/v1/mcp/servers/0', { body: { enabled: true } });

  const resource = await resourceToken(ctx, server.id);
  await ctx.request('PUT', `/api/v1/mcp/servers/${server.id}`, { body: { directEnabled: false } });
  const resourceOff = await fetch(`${base}/mcp/s/${server.slug}`, {
    headers: { authorization: `Bearer ${resource.plaintext}` },
  });
  assert.equal(resourceOff.status, 403);
  assert.match(await resourceOff.text(), /endpoint_disabled/);
});

test('B5b-AC-04 SSE 撤销/轮换/停用/删除关流：先 message 再 EOF，reason 正确', async (t: TestContext) => {
  const { ctx, stub } = await setup(t);
  const base = await ctx.listen();
  const server = await createResource(ctx, stub, { slug: 'sse-close' });
  const resource = await resourceToken(ctx, server.id);
  const { reader } = await openStream(base, `/mcp/s/${server.slug}`, resource.plaintext);
  await reader.readUntil('event: endpoint', 3000);
  await ctx.request('POST', `/api/v1/mcp/tokens/${resource.item.id}/actions/rotate`, {
    body: {},
  });
  await reader.readUntil('token_rotated', 3000);
  assert.match(reader.text, /"reason":"token_rotated"/);
  await reader.pump(200);
  assert.equal(requireServices(ctx).b5b.gateway.streamCount(), 0);

  const revokeToken = await resourceToken(ctx, server.id);
  const revoked = await openStream(base, `/mcp/s/${server.slug}`, revokeToken.plaintext);
  await revoked.reader.readUntil('event: endpoint', 3000);
  await ctx.request('DELETE', `/api/v1/mcp/tokens/${revokeToken.item.id}`);
  await revoked.reader.readUntil('token_revoked', 3000);
  assert.match(revoked.reader.text, /"reason":"token_revoked"/);
  await revoked.reader.pump(200);
  assert.equal(requireServices(ctx).b5b.gateway.streamCount(), 0);
});

test('B5b-AC-04 SSE 端点停用/删除关流：endpoint_disabled/endpoint_deleted', async (t: TestContext) => {
  const { ctx, stub } = await setup(t);
  const base = await ctx.listen();
  const server = await createResource(ctx, stub, { slug: 'sse-endpoint' });
  const tokenInfo = await resourceToken(ctx, server.id);
  const first = await openStream(base, `/mcp/s/${server.slug}`, tokenInfo.plaintext);
  await first.reader.readUntil('event: endpoint', 3000);
  await ctx.request('PUT', `/api/v1/mcp/servers/${server.id}`, { body: { enabled: false } });
  await first.reader.readUntil('endpoint_disabled', 3000);
  assert.match(first.reader.text, /"reason":"endpoint_disabled"/);
  await first.reader.pump(200);
  assert.equal(requireServices(ctx).b5b.gateway.streamCount(), 0);

  const secondToken = await resourceToken(ctx, server.id);
  await ctx.request('PUT', `/api/v1/mcp/servers/${server.id}`, { body: { enabled: true } });
  const second = await openStream(base, `/mcp/s/${server.slug}`, secondToken.plaintext);
  await second.reader.readUntil('event: endpoint', 3000);
  await ctx.request('DELETE', `/api/v1/mcp/servers/${server.id}`);
  await second.reader.readUntil('endpoint_deleted', 3000);
  assert.match(second.reader.text, /"reason":"endpoint_deleted"/);
  await second.reader.pump(200);
  assert.equal(requireServices(ctx).b5b.gateway.streamCount(), 0);
});

test('B5b-AC-04 SSE 断开清理/重连/广播只到注册流/并发 5 条', async (t: TestContext) => {
  const { ctx } = await setup(t);
  const base = await ctx.listen();
  const token = await builtinToken(ctx);
  const streams: OpenedStream[] = [];
  for (let index = 0; index < 5; index += 1) {
    const opened = await openStream(base, '/mcp', token.plaintext);
    await opened.reader.readUntil('event: endpoint', 3000);
    streams.push(opened);
  }
  assert.equal(requireServices(ctx).b5b.gateway.streamCount(), 5);
  for (const opened of streams) await opened.reader.close();
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(requireServices(ctx).b5b.gateway.streamCount(), 0);
  // 否定断言先 flush：访问日志走进程内有界队列，行未落库时断言 0 行会假通过。
  flushAppAccessLogs(ctx.app);
  assert.equal(requireRow(ctx.db, 'SELECT COUNT(*) AS n FROM access_logs').n, 0);

  const first = await openStream(base, '/mcp', token.plaintext);
  await first.reader.readUntil('event: endpoint', 3000);
  const second = await openStream(base, '/mcp', token.plaintext);
  await second.reader.readUntil('event: endpoint', 3000);
  await first.reader.close();
  await new Promise((resolve) => setTimeout(resolve, 200));
  const before = second.reader.text.split('notifications/tools/list_changed').length - 1;
  await ctx.request('PUT', '/api/v1/mcp/tools', { body: { prefs: { list_resources: false } } });
  await second.reader.pump(500);
  const after = second.reader.text.split('notifications/tools/list_changed').length - 1;
  assert.equal(after - before, 1);
  await second.reader.close();
  await ctx.request('POST', '/api/v1/mcp/tools/actions/reset', { body: {} });
});

test(
  'B5b-AC-04 SSE 心跳 25s：: keep-alive 且连接关闭后停止',
  { timeout: 40_000 },
  async (t: TestContext) => {
    const { ctx } = await setup(t);
    const base = await ctx.listen();
    const token = await builtinToken(ctx);
    const { reader } = await openStream(base, '/mcp', token.plaintext);
    await reader.readUntil('event: endpoint', 3000);
    const heartbeat = await reader.readUntil(': keep-alive', 32_000);
    assert.ok(heartbeat.includes(': keep-alive'), '25s 后必须出现心跳注释帧');
    await reader.close();
  },
);

test('B5b-AC-04 聚合自然到期：心跳周期按 endpoint_disabled 关流', async (t: TestContext) => {
  let now = Date.UTC(2026, 0, 1);
  const { ctx } = await setup(t, { b5bClock: () => now, b5bHeartbeatMs: 40 });
  const base = await ctx.listen();
  const expiresAt = new Date(now + 60_000).toISOString();
  const created = await ctx.request('POST', '/api/v1/mcp/aggregations', {
    body: { name: 'expire-stream', slug: 'expire-stream', expiresAt },
  });
  assert.equal(created.status, 201, created.text);
  const aggregationId = created.json.data.aggregation.id;
  const token = await ctx.request('POST', `/api/v1/mcp/aggregations/${aggregationId}/tokens`, {
    body: { name: 'expire-stream-token' },
  });
  assert.equal(token.status, 201, token.text);
  const { response, reader } = await openStream(
    base,
    '/mcp/g/expire-stream',
    token.json.data.plaintext,
  );
  assert.equal(response.status, 200);
  await reader.readUntil('event: endpoint', 3000);
  assert.equal(requireServices(ctx).b5b.gateway.streamCount(), 1);

  now += 61_000;
  await reader.readUntil('endpoint_disabled', 3000);
  assert.match(reader.text, /"reason":"endpoint_disabled"/);
  await reader.pump(200);
  assert.equal(requireServices(ctx).b5b.gateway.streamCount(), 0);
  await reader.close();
});
