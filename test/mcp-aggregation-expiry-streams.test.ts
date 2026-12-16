/*
 * R17：MCP 聚合到期扫描按端点关流——仅关闭到期聚合自身 SSE 流，其他聚合/资源/内置流存活。
 * 使用 createB5bApp + 注入时钟与回环 stub；不真实外联。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { closeB5b, createB5bApp, startMcpStub, streamReader } from './helpers/b5b-app.ts';
import { runAggregateExpiryCycle } from '../src/modules/b6a/tasks.js';
import type { RuntimeServices } from '../src/composition/runtime-services.js';

type B5bContext = Awaited<ReturnType<typeof createB5bApp>>;
type Stub = Awaited<ReturnType<typeof startMcpStub>>;
type Context = Omit<B5bContext, 'request'> & {
  request: (
    method: string,
    url: string,
    options?: { body?: unknown },
  ) => Promise<Awaited<ReturnType<B5bContext['request']>>>;
};

function requireServices(context: Context): RuntimeServices {
  assert.ok(context.app.services, 'services 未装配');
  return context.app.services as RuntimeServices;
}

function requireBody(response: Response) {
  assert.ok(response.body, '缺少响应体');
  return { body: response.body };
}

async function openStream(base: string, pathName: string, token: string) {
  const response = await fetch(`${base}${pathName}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(response.status, 200);
  const reader = streamReader(requireBody(response));
  await reader.readUntil('event: endpoint', 3000);
  return { response, reader };
}

async function createAggregation(ctx: Context, slug: string, expiresAt: string) {
  const created = await ctx.request('POST', '/api/v1/mcp/aggregations', {
    body: { name: `Exp ${slug}`, slug, expiresAt },
  });
  assert.equal(created.status, 201, created.text);
  const id = created.json.data.aggregation.id as number;
  const token = await ctx.request('POST', `/api/v1/mcp/aggregations/${id}/tokens`, {
    body: { name: `tok-${slug}`, profile: 'full', rateLimit: 600 },
  });
  assert.equal(token.status, 201, token.text);
  return { id, slug, token: token.json.data.plaintext as string };
}

async function createResource(ctx: Context, stub: Stub, slug: string) {
  const created = await ctx.request('POST', '/api/v1/mcp/servers', {
    body: {
      name: `ExpRes ${slug}`,
      slug,
      transport: 'http',
      url: stub.url,
      allowPrivate: true,
      directEnabled: true,
      timeout: 5,
    },
  });
  assert.equal(created.status, 201, created.text);
  const id = created.json.data.server.id as number;
  const token = await ctx.request('POST', `/api/v1/mcp/servers/${id}/tokens`, {
    body: { name: `res-tok-${slug}`, profile: 'full', rateLimit: 600 },
  });
  assert.equal(token.status, 201, token.text);
  return { id, slug, token: token.json.data.plaintext as string };
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail('waitFor 超时');
}

async function setupExpiryWorld(t: TestContext) {
  const clock = { value: Date.UTC(2026, 0, 20, 0, 0, 0) };
  const stub = await startMcpStub();
  const ctx = (await createB5bApp({
    withAdmin: true,
    seed: null,
    b5bClock: () => clock.value,
    b5bHeartbeatMs: 60_000,
  })) as Context;
  const audits: Array<{ action: string }> = [];
  t.after(async () => {
    await closeB5b(ctx);
    await stub.close();
  });
  const base = await ctx.listen();
  const services = requireServices(ctx);
  const expA = await createAggregation(ctx, 'exp-a', new Date(clock.value + 60_000).toISOString());
  const expB = await createAggregation(
    ctx,
    'exp-b',
    new Date(clock.value + 86_400_000).toISOString(),
  );
  const resource = await createResource(ctx, stub, 'exp-res');
  const builtinTokenRes = await ctx.request('POST', '/api/v1/mcp/tokens', {
    body: { name: 'exp-builtin', profile: 'full', rateLimit: 600 },
  });
  const builtinToken = builtinTokenRes.json.data.plaintext as string;
  return { clock, ctx, stub, audits, base, services, expA, expB, resource, builtinToken };
}

function cycleCtxOf(
  ctx: Context,
  services: RuntimeServices,
  audits: Array<{ action: string }>,
  clock: () => number,
) {
  return {
    db: ctx.db,
    clock,
    log: { warn() {} },
    dispatch: () => ({ matched: 0, queued: 0 }),
    services: {
      settingsService: { readAggregateExpiryReminderDays: () => 7 },
      auditWriter: { write: (entry: { action: string }) => audits.push(entry) },
      b5b: { gateway: services.b5b.gateway },
    },
  };
}

async function assertStreamsSurvive(
  streams: {
    bStream: Awaited<ReturnType<typeof openStream>>;
    rStream: Awaited<ReturnType<typeof openStream>>;
    builtinStream: Awaited<ReturnType<typeof openStream>>;
  },
  gateway: RuntimeServices['b5b']['gateway'],
  aggregationId: number,
) {
  await gateway.broadcastToolsChanged('aggregation', aggregationId);
  await streams.bStream.reader.pump(150);
  assert.equal(streams.bStream.reader.text.includes('notifications/tools/list_changed'), true);
  await streams.rStream.reader.pump(80);
  await streams.builtinStream.reader.pump(80);
  assert.equal(streams.rStream.reader.text.includes('notifications/tools/list_changed'), false);
  assert.equal(
    streams.builtinStream.reader.text.includes('notifications/tools/list_changed'),
    false,
  );
}

test('到期扫描只关闭到期聚合端点流：其他聚合/资源/内置流保持', async (t: TestContext) => {
  const world = await setupExpiryWorld(t);
  const { ctx, base, services, expA, expB, resource, builtinToken, clock, audits } = world;
  const aStream = await openStream(base, `/mcp/g/${expA.slug}`, expA.token);
  const bStream = await openStream(base, `/mcp/g/${expB.slug}`, expB.token);
  const rStream = await openStream(base, `/mcp/s/${resource.slug}`, resource.token);
  const builtinStream = await openStream(base, '/mcp', builtinToken);
  assert.equal(services.b5b.gateway.streamCount(), 4);

  clock.value += 120_000;
  const cycleCtx = cycleCtxOf(ctx, services, audits, () => clock.value);
  runAggregateExpiryCycle(cycleCtx as never, clock.value);
  await aStream.reader.readUntil('endpoint_disabled', 3000);
  assert.match(aStream.reader.text, /"reason":"endpoint_disabled"/);
  await waitFor(() => services.b5b.gateway.streamCount() === 3);
  assert.equal(
    ctx.db.prepare('SELECT enabled FROM mcp_aggregations WHERE id = ?').get(expA.id)?.enabled,
    0,
  );
  assert.equal(
    ctx.db.prepare('SELECT enabled FROM mcp_aggregations WHERE id = ?').get(expB.id)?.enabled,
    1,
  );
  assert.equal(
    audits.filter((entry) => entry.action === 'mcp.aggregation_expire').length,
    1,
    '到期审计一次',
  );

  await assertStreamsSurvive({ bStream, rStream, builtinStream }, services.b5b.gateway, expB.id);
  assert.equal(services.b5b.gateway.streamCount(), 3);

  runAggregateExpiryCycle(cycleCtx as never, clock.value);
  assert.equal(audits.filter((entry) => entry.action === 'mcp.aggregation_expire').length, 1);
  for (const stream of [aStream, bStream, rStream, builtinStream]) await stream.reader.close();
  await waitFor(() => services.b5b.gateway.streamCount() === 0);
});
