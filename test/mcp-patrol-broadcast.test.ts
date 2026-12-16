/*
 * A17：MCP 后台巡检工具变更广播 tools/list_changed——资源/聚合/无关/内置多流隔离、
 * 无变化/失败/端点停用不广播、同一轮不重复广播。回环动态 stub，无真实外联。
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import type { TestContext } from 'node:test';
import type { AddressInfo } from 'node:net';
import { closeB5b, createB5bApp, streamReader } from './helpers/b5b-app.ts';
import { runMcpPatrolCycle } from '../src/modules/b6a/tasks.js';
import type { RuntimeServices } from '../src/composition/runtime-services.js';

type B5bContext = Awaited<ReturnType<typeof createB5bApp>>;
type Context = Omit<B5bContext, 'request'> & {
  request: (
    method: string,
    url: string,
    options?: { body?: unknown },
  ) => Promise<Awaited<ReturnType<B5bContext['request']>>>;
};

interface DynamicStub {
  url: string;
  tools: string[];
  fail: boolean;
  listCalls: number;
  close(): Promise<void>;
}

function requireServices(context: Context): RuntimeServices {
  assert.ok(context.app.services, 'services 未装配');
  return context.app.services as RuntimeServices;
}

function requireBody(response: Response) {
  assert.ok(response.body, '缺少响应体');
  return { body: response.body };
}

function readStubBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => resolve(body));
  });
}

function parseStubMessage(body: string): { id?: unknown; method?: string } {
  try {
    return JSON.parse(body || '{}');
  } catch {
    return {};
  }
}

function sendStubJson(res: http.ServerResponse, headers: Record<string, string>, body: unknown) {
  res.writeHead(200, headers).end(JSON.stringify(body));
}

function stubReplyFor(state: DynamicStub, message: { id?: unknown; method?: string }) {
  if (message.method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id: message.id,
      result: {
        protocolVersion: '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'dynamic', version: '1' },
      },
    };
  }
  if (message.method === 'tools/list') {
    state.listCalls += 1;
    return {
      jsonrpc: '2.0',
      id: message.id,
      result: {
        tools: state.tools.map((name) => ({
          name,
          description: name,
          inputSchema: { type: 'object', properties: {} },
        })),
      },
    };
  }
  return { jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'no' } };
}

async function startDynamicStub(tools: string[]): Promise<DynamicStub> {
  const state: DynamicStub = {
    url: '',
    tools: [...tools],
    fail: false,
    listCalls: 0,
    close: async () => {},
  };
  const server = http.createServer((req, res) => {
    void readStubBody(req).then((body) => {
      const headers = { 'content-type': 'application/json', 'mcp-session-id': 'patrol-stub' };
      const message = parseStubMessage(body);
      if (message.id === undefined) return void res.writeHead(202, headers).end();
      if (state.fail) return void res.writeHead(500, headers).end('fail');
      sendStubJson(res, headers, stubReplyFor(state, message));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  state.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
  state.close = () =>
    new Promise<void>((resolve) => {
      server.closeAllConnections?.();
      server.close(() => resolve());
    });
  return state;
}

async function createResource(ctx: Context, stub: DynamicStub, slug: string) {
  const created = await ctx.request('POST', '/api/v1/mcp/servers', {
    body: {
      name: `Patrol ${slug}`,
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
    body: { name: `tok-${slug}`, profile: 'full', rateLimit: 600 },
  });
  assert.equal(token.status, 201, token.text);
  return { id, slug, token: token.json.data.plaintext as string };
}

async function createAggregationWithMember(
  ctx: Context,
  stub: DynamicStub,
  slug: string,
  memberSlug: string,
) {
  const created = await ctx.request('POST', '/api/v1/mcp/aggregations', {
    body: { name: `PatrolAgg ${slug}`, slug },
  });
  assert.equal(created.status, 201, created.text);
  const id = created.json.data.aggregation.id as number;
  const member = await ctx.request('POST', `/api/v1/mcp/aggregations/${id}/servers`, {
    body: {
      name: `Member ${memberSlug}`,
      slug: memberSlug,
      transport: 'http',
      url: stub.url,
      allowPrivate: true,
      timeout: 5,
    },
  });
  assert.equal(member.status, 201, member.text);
  const token = await ctx.request('POST', `/api/v1/mcp/aggregations/${id}/tokens`, {
    body: { name: `agg-tok-${slug}`, profile: 'full', rateLimit: 600 },
  });
  assert.equal(token.status, 201, token.text);
  return {
    id,
    slug,
    memberId: member.json.data.server.id as number,
    token: token.json.data.plaintext as string,
  };
}

async function openStream(base: string, pathName: string, token: string) {
  const response = await fetch(`${base}${pathName}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(response.status, 200);
  const reader = streamReader(requireBody(response));
  await reader.readUntil('event: endpoint', 3000);
  return reader;
}

function countNotifications(reader: { text: string }) {
  return reader.text.split('notifications/tools/list_changed').length - 1;
}

function patrolContext(ctx: Context) {
  const services = requireServices(ctx);
  return {
    db: ctx.db,
    services: {
      b5b: { admin: services.b5b.admin, gateway: services.b5b.gateway },
    },
    clock: () => Date.now(),
    signal: new AbortController().signal,
    stopped: new Set<string>(),
  };
}

async function patrolAndPump(
  ctx: Context,
  streams: Array<{ pump(ms: number): Promise<void> }>,
  ms = 150,
) {
  await runMcpPatrolCycle(patrolContext(ctx));
  for (const stream of streams) await stream.pump(ms);
}

function assertNotificationCounts(
  streams: Array<{ text: string }>,
  expected: number[],
  labels: string[],
) {
  expected.forEach((count, index) => {
    assert.equal(countNotifications(streams[index]), count, labels[index]);
  });
}

async function warmPatrolCaches(
  services: RuntimeServices,
  resourceR: { id: number },
  aggA: { id: number; memberId: number },
  resourceU: { id: number },
  aggU: { id: number; memberId: number },
) {
  await services.b5b.admin.checks.checkResource(resourceR.id);
  await services.b5b.admin.checks.checkMember(aggA.id, aggA.memberId);
  await services.b5b.admin.checks.checkResource(resourceU.id);
  await services.b5b.admin.checks.checkMember(aggU.id, aggU.memberId);
}

test('后台巡检广播：资源/聚合受影响流各一次，无关与内置流不收到；无变化不重复', async (t: TestContext) => {
  const stubA = await startDynamicStub(['a1', 'a2']);
  const stubB = await startDynamicStub(['b1']);
  const ctx = (await createB5bApp({ withAdmin: true, seed: null })) as Context;
  t.after(async () => {
    await closeB5b(ctx);
    await stubA.close();
    await stubB.close();
  });
  const base = await ctx.listen();
  const services = requireServices(ctx);
  const resourceR = await createResource(ctx, stubA, 'patrol-r');
  const aggA = await createAggregationWithMember(ctx, stubA, 'patrol-a', 'patrol-m');
  const resourceU = await createResource(ctx, stubB, 'patrol-u');
  const aggU = await createAggregationWithMember(ctx, stubB, 'patrol-u-agg', 'patrol-u-m');
  const builtinTokenRes = await ctx.request('POST', '/api/v1/mcp/tokens', {
    body: { name: 'patrol-builtin', profile: 'full', rateLimit: 600 },
  });
  const builtinToken = builtinTokenRes.json.data.plaintext as string;
  await warmPatrolCaches(services, resourceR, aggA, resourceU, aggU);
  const streams = await Promise.all([
    openStream(base, `/mcp/s/${resourceR.slug}`, resourceR.token),
    openStream(base, `/mcp/g/${aggA.slug}`, aggA.token),
    openStream(base, `/mcp/s/${resourceU.slug}`, resourceU.token),
    openStream(base, `/mcp/g/${aggU.slug}`, aggU.token),
    openStream(base, '/mcp', builtinToken),
  ]);
  const rStream = streams[0];
  const labels = Array(5).fill('无变化不得广播');

  await patrolAndPump(ctx, streams);
  assertNotificationCounts(streams, [0, 0, 0, 0, 0], labels);
  stubA.tools = ['a1', 'a2', 'a3'];
  await patrolAndPump(ctx, streams, 200);
  assertNotificationCounts(
    streams,
    [1, 1, 0, 0, 0],
    [
      '资源端点自身收到一次',
      '包含该成员的聚合端点收到一次',
      '无关资源不收到',
      '无关聚合不收到',
      '内置端点不收到',
    ],
  );
  assert.equal(rStream.text.includes('a3'), false, '通知不得携带工具名');

  await patrolAndPump(ctx, streams);
  assertNotificationCounts(streams, [1, 1, 0, 0, 0], labels);

  stubA.tools = ['a1'];
  await patrolAndPump(ctx, streams, 200);
  assertNotificationCounts(streams, [2, 2, 0, 0, 0], labels);
  for (const stream of streams) await stream.close();
});

test('后台巡检广播条件：检查失败/工具为空/端点停用时不广播', async (t: TestContext) => {
  const stubA = await startDynamicStub(['a1']);
  const ctx = (await createB5bApp({ withAdmin: true, seed: null })) as Context;
  t.after(async () => {
    await closeB5b(ctx);
    await stubA.close();
  });
  const base = await ctx.listen();
  const services = requireServices(ctx);
  const resourceR = await createResource(ctx, stubA, 'patrol-cond-r');
  const aggA = await createAggregationWithMember(ctx, stubA, 'patrol-cond-a', 'patrol-cond-m');
  await services.b5b.admin.checks.checkResource(resourceR.id);
  await services.b5b.admin.checks.checkMember(aggA.id, aggA.memberId);
  const rStream = await openStream(base, `/mcp/s/${resourceR.slug}`, resourceR.token);
  const aStream = await openStream(base, `/mcp/g/${aggA.slug}`, aggA.token);

  // 检查失败（HTTP 500）：不广播。
  stubA.fail = true;
  await runMcpPatrolCycle(patrolContext(ctx));
  await rStream.pump(150);
  await aStream.pump(150);
  assert.equal(countNotifications(rStream), 0, '失败不广播');
  assert.equal(countNotifications(aStream), 0, '失败不广播');
  stubA.fail = false;

  // 端点停用：即使上游工具变化也不广播（资源与聚合分别测）。
  ctx.db.prepare('UPDATE mcp_servers SET enabled = 0 WHERE id = ?').run(resourceR.id);
  ctx.db.prepare('UPDATE mcp_aggregations SET enabled = 0 WHERE id = ?').run(aggA.id);
  stubA.tools = ['a1', 'a2'];
  await runMcpPatrolCycle(patrolContext(ctx));
  await rStream.pump(150);
  await aStream.pump(150);
  assert.equal(countNotifications(rStream), 0, '停用资源不广播');
  assert.equal(countNotifications(aStream), 0, '停用聚合不广播');
  await rStream.close();
  await aStream.close();
});

test('后台巡检广播：同一聚合多成员同轮变更，聚合端点每轮只广播一次', async (t: TestContext) => {
  const stub = await startDynamicStub(['m1', 'm2']);
  const ctx = (await createB5bApp({ withAdmin: true, seed: null })) as Context;
  t.after(async () => {
    await closeB5b(ctx);
    await stub.close();
  });
  const base = await ctx.listen();
  const services = requireServices(ctx);
  const agg = await createAggregationWithMember(ctx, stub, 'patrol-multi', 'patrol-multi-m1');
  const second = await ctx.request('POST', `/api/v1/mcp/aggregations/${agg.id}/servers`, {
    body: {
      name: 'Member patrol-multi-m2',
      slug: 'patrol-multi-m2',
      transport: 'http',
      url: stub.url,
      allowPrivate: true,
      timeout: 5,
    },
  });
  assert.equal(second.status, 201, second.text);
  const member2Id = second.json.data.server.id as number;
  await services.b5b.admin.checks.checkMember(agg.id, agg.memberId);
  await services.b5b.admin.checks.checkMember(agg.id, member2Id);
  const stream = await openStream(base, `/mcp/g/${agg.slug}`, agg.token);

  stub.tools = ['m1', 'm2', 'm3'];
  await patrolAndPump(ctx, [stream], 200);
  assert.equal(countNotifications(stream), 1, '同一轮多成员变更只广播一次');

  stub.tools = ['m1'];
  await patrolAndPump(ctx, [stream], 200);
  assert.equal(countNotifications(stream), 2, '下一轮再变更仍广播一次');
  await stream.close();
});
