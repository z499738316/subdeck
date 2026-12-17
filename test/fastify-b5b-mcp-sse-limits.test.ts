/*
 * A14：MCP GET SSE 心跳持久化复核（过期/撤销/轮换/端点停用）、并发流上限 5/50/200、
 * 连接频率限流 IP 60/min 与 Token 30/min、429 JSON-RPC 信封与审计/清理。
 * 使用 createB5bApp + 注入时钟/短心跳/低限额；回环请求，不真实外联。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { closeB5b, createB5bApp, startMcpStub, streamReader } from './helpers/b5b-app.ts';
import type { RuntimeServices } from '../src/composition/runtime-services.js';
import { DEFAULT_SSE_LIMITS } from '../src/modules/b5b/mcp/gateway/sse-control.js';
import {
  MCP_SSE_CONNECT_IP_PER_MINUTE,
  MCP_SSE_CONNECT_TOKEN_PER_MINUTE,
  MCP_SSE_STREAM_LIMIT_PER_ENDPOINT,
  MCP_SSE_STREAM_LIMIT_PER_INSTANCE,
  MCP_SSE_STREAM_LIMIT_PER_TOKEN,
} from '../src/modules/b5b/mcp/constants.js';

type B5bContext = Awaited<ReturnType<typeof createB5bApp>>;
type Stub = Awaited<ReturnType<typeof startMcpStub>>;
type AppOptions = Parameters<typeof createB5bApp>[0];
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

async function setup(t: TestContext, appOptions: AppOptions = {}) {
  const stub = await startMcpStub();
  const ctx = (await createB5bApp({ withAdmin: true, seed: null, ...appOptions })) as Context;
  t.after(async () => {
    await closeB5b(ctx);
    await stub.close();
  });
  return { ctx, stub };
}

async function createResource(ctx: Context, stub: Stub, slug: string) {
  const created = await ctx.request('POST', '/api/v1/mcp/servers', {
    body: {
      name: `SSE-${slug}`,
      slug,
      transport: 'http',
      url: stub.url,
      allowPrivate: true,
      directEnabled: true,
      timeout: 10,
    },
  });
  assert.equal(created.status, 201, created.text);
  return created.json.data.server;
}

async function builtinToken(ctx: Context, body: Record<string, unknown> = {}) {
  const created = await ctx.request('POST', '/api/v1/mcp/tokens', {
    body: {
      name: `sse-${Math.random().toString(16).slice(2)}`,
      profile: 'full',
      rateLimit: 600,
      ...body,
    },
  });
  assert.equal(created.status, 201, created.text);
  return created.json.data;
}

async function resourceToken(ctx: Context, serverId: number, body: Record<string, unknown> = {}) {
  const created = await ctx.request('POST', `/api/v1/mcp/servers/${serverId}/tokens`, {
    body: {
      name: `res-${Math.random().toString(16).slice(2)}`,
      profile: 'full',
      rateLimit: 600,
      ...body,
    },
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

async function waitFor(predicate: () => boolean, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail('waitFor 超时');
}

async function recentAudit(ctx: Context, action: string) {
  const rows = ctx.db
    .prepare('SELECT detail FROM audit_logs WHERE action = ? ORDER BY id DESC LIMIT 1')
    .all(action) as Array<{ detail: string }>;
  return rows[0] ? (JSON.parse(rows[0].detail) as Record<string, unknown>) : null;
}

test('默认限额常量：每 Token 5/每端点 50/每实例 200，IP 60/min，Token 30/min', () => {
  assert.equal(MCP_SSE_STREAM_LIMIT_PER_TOKEN, 5);
  assert.equal(MCP_SSE_STREAM_LIMIT_PER_ENDPOINT, 50);
  assert.equal(MCP_SSE_STREAM_LIMIT_PER_INSTANCE, 200);
  assert.equal(MCP_SSE_CONNECT_IP_PER_MINUTE, 60);
  assert.equal(MCP_SSE_CONNECT_TOKEN_PER_MINUTE, 30);
  assert.equal(DEFAULT_SSE_LIMITS.perToken, 5);
  assert.equal(DEFAULT_SSE_LIMITS.perEndpoint, 50);
  assert.equal(DEFAULT_SSE_LIMITS.perInstance, 200);
  assert.equal(DEFAULT_SSE_LIMITS.connectIpPerMinute, 60);
  assert.equal(DEFAULT_SSE_LIMITS.connectTokenPerMinute, 30);
  assert.ok(DEFAULT_SSE_LIMITS.retryAfterSeconds >= 1);
});

test('心跳持久化复核：Token 过期/撤销/轮换分别按原因关流', async (t: TestContext) => {
  let now = Date.UTC(2026, 0, 10, 0, 0, 0);
  const { ctx, stub } = await setup(t, { b5bClock: () => now, b5bHeartbeatMs: 25 });
  const base = await ctx.listen();
  const server = await createResource(ctx, stub, 'hb-recheck');
  const services = requireServices(ctx);

  const expiring = await resourceToken(ctx, server.id, { expiresInDays: 1 });
  const expiredStream = await openStream(base, `/mcp/s/${server.slug}`, expiring.plaintext);
  await expiredStream.reader.readUntil('event: endpoint', 3000);
  now += 24 * 60 * 60 * 1000 + 1000;
  await expiredStream.reader.readUntil('token_expired', 3000);
  assert.match(expiredStream.reader.text, /"reason":"token_expired"/);
  await waitFor(() => services.b5b.gateway.streamCount() === 0);
  const afterExpire = expiredStream.reader.text.split(': keep-alive').length - 1;
  await expiredStream.reader.pump(80);
  assert.equal(
    expiredStream.reader.text.split(': keep-alive').length - 1,
    afterExpire,
    '关闭后不再发送 keep-alive',
  );

  const revokeToken = await resourceToken(ctx, server.id);
  const revokedStream = await openStream(base, `/mcp/s/${server.slug}`, revokeToken.plaintext);
  await revokedStream.reader.readUntil('event: endpoint', 3000);
  ctx.db
    .prepare('UPDATE mcp_tokens SET revoked_at = ?, enabled = 0 WHERE id = ?')
    .run(new Date(now).toISOString(), revokeToken.item.id);
  await revokedStream.reader.readUntil('token_revoked', 3000);
  assert.match(revokedStream.reader.text, /"reason":"token_revoked"/);
  await waitFor(() => services.b5b.gateway.streamCount() === 0);

  const rotateToken = await resourceToken(ctx, server.id);
  const rotatedStream = await openStream(base, `/mcp/s/${server.slug}`, rotateToken.plaintext);
  await rotatedStream.reader.readUntil('event: endpoint', 3000);
  ctx.db
    .prepare('UPDATE mcp_tokens SET token_hash = ?, revoked_at = NULL, enabled = 1 WHERE id = ?')
    .run(`rotated-hash-${process.pid}`, rotateToken.item.id);
  await rotatedStream.reader.readUntil('token_rotated', 3000);
  assert.match(rotatedStream.reader.text, /"reason":"token_rotated"/);
  await waitFor(() => services.b5b.gateway.streamCount() === 0);
});

test('心跳持久化复核：端点停用按 endpoint_disabled 关流，有效流继续 keep-alive', async (t: TestContext) => {
  const now = Date.UTC(2026, 0, 10, 0, 0, 0);
  const { ctx, stub } = await setup(t, { b5bClock: () => now, b5bHeartbeatMs: 25 });
  const base = await ctx.listen();
  const server = await createResource(ctx, stub, 'hb-endpoint');
  const services = requireServices(ctx);
  const token = await resourceToken(ctx, server.id);
  const stream = await openStream(base, `/mcp/s/${server.slug}`, token.plaintext);
  await stream.reader.readUntil('event: endpoint', 3000);
  ctx.db.prepare('UPDATE mcp_servers SET enabled = 0 WHERE id = ?').run(server.id);
  await stream.reader.readUntil('endpoint_disabled', 3000);
  assert.match(stream.reader.text, /"reason":"endpoint_disabled"/);
  await waitFor(() => services.b5b.gateway.streamCount() === 0);

  ctx.db.prepare('UPDATE mcp_servers SET enabled = 1 WHERE id = ?').run(server.id);
  const healthyToken = await resourceToken(ctx, server.id);
  const healthy = await openStream(base, `/mcp/s/${server.slug}`, healthyToken.plaintext);
  await healthy.reader.readUntil('event: endpoint', 3000);
  const beat = await healthy.reader.readUntil(': keep-alive', 2000);
  assert.ok(beat.includes(': keep-alive'));
  await healthy.reader.close();
  await waitFor(() => services.b5b.gateway.streamCount() === 0);
});

test('并发流上限：同 Token 第 6 条 429 stream_limit_exceeded，释放后可再建', async (t: TestContext) => {
  const { ctx } = await setup(t);
  const base = await ctx.listen();
  const token = await builtinToken(ctx);
  const services = requireServices(ctx);
  const opened: Array<Awaited<ReturnType<typeof openStream>>> = [];
  for (let index = 0; index < 5; index += 1) {
    const stream = await openStream(base, '/mcp', token.plaintext);
    assert.equal(stream.response.status, 200);
    await stream.reader.readUntil('event: endpoint', 3000);
    opened.push(stream);
  }
  assert.equal(services.b5b.gateway.streamCount(), 5);
  const rejected = await fetch(`${base}/mcp`, {
    headers: { authorization: `Bearer ${token.plaintext}` },
  });
  assert.equal(rejected.status, 429);
  assert.match(String(rejected.headers.get('content-type')), /application\/json/);
  assert.equal(rejected.headers.get('cache-control'), 'no-store');
  assert.ok(Number(rejected.headers.get('retry-after')) >= 1);
  const bodyText = await rejected.text();
  const body = JSON.parse(bodyText) as {
    error: { code: number; message: string; data: Record<string, unknown> };
  };
  assert.equal(body.error.code, -32000);
  assert.equal(body.error.message, 'Too Many Streams');
  assert.equal(body.error.data.error_code, 'stream_limit_exceeded');
  assert.equal(body.error.data.limit, 5);
  assert.equal(body.error.data.scope, 'token');
  assert.equal(bodyText.includes(token.plaintext), false, '错误体不得泄漏 Token');
  assert.equal(services.b5b.gateway.streamCount(), 5, '拒绝时不得注册流');
  const audit = await recentAudit(ctx, 'mcp.rate_limited');
  assert.ok(audit);
  assert.equal(audit.scope, 'token');
  assert.equal(JSON.stringify(audit).includes(token.plaintext), false);

  await opened[0].reader.close();
  await waitFor(() => services.b5b.gateway.streamCount() === 4);
  const replaced = await openStream(base, '/mcp', token.plaintext);
  assert.equal(replaced.response.status, 200);
  await replaced.reader.readUntil('event: endpoint', 3000);
  assert.equal(services.b5b.gateway.streamCount(), 5);
  for (const stream of [...opened.slice(1), replaced]) await stream.reader.close();
  await waitFor(() => services.b5b.gateway.streamCount() === 0);
});

test('端点/实例并发上限：低限额注入下分别返回 scope=endpoint/instance 429', async (t: TestContext) => {
  const { ctx, stub } = await setup(t, {
    b5bStreamLimits: { perToken: 10, perEndpoint: 2, perInstance: 3 },
  });
  const base = await ctx.listen();
  const first = await createResource(ctx, stub, 'cap-ep-1');
  const second = await createResource(ctx, stub, 'cap-ep-2');
  const t1 = await resourceToken(ctx, first.id);
  const t2 = await resourceToken(ctx, first.id);
  const t3 = await resourceToken(ctx, first.id);
  const s1 = await openStream(base, `/mcp/s/${first.slug}`, t1.plaintext);
  const s2 = await openStream(base, `/mcp/s/${first.slug}`, t2.plaintext);
  await s1.reader.readUntil('event: endpoint', 3000);
  await s2.reader.readUntil('event: endpoint', 3000);
  const endpointLimited = await fetch(`${base}/mcp/s/${first.slug}`, {
    headers: { authorization: `Bearer ${t3.plaintext}` },
  });
  assert.equal(endpointLimited.status, 429);
  const endpointBody = JSON.parse(await endpointLimited.text()) as {
    error: { data: Record<string, unknown> };
  };
  assert.equal(endpointBody.error.data.error_code, 'stream_limit_exceeded');
  assert.equal(endpointBody.error.data.scope, 'endpoint');
  assert.equal(endpointBody.error.data.limit, 2);

  // 实例上限 3：另一端点开第 3 条后，再开第 4 条被 scope=instance 拒绝。
  const otherToken = await resourceToken(ctx, second.id);
  const s3 = await openStream(base, `/mcp/s/${second.slug}`, otherToken.plaintext);
  await s3.reader.readUntil('event: endpoint', 3000);
  const fourthToken = await resourceToken(ctx, second.id);
  const instanceLimited = await fetch(`${base}/mcp/s/${second.slug}`, {
    headers: { authorization: `Bearer ${fourthToken.plaintext}` },
  });
  assert.equal(instanceLimited.status, 429);
  const instanceBody = JSON.parse(await instanceLimited.text()) as {
    error: { data: Record<string, unknown> };
  };
  assert.equal(instanceBody.error.data.scope, 'instance');
  assert.equal(instanceBody.error.data.limit, 3);
  for (const stream of [s1, s2, s3]) await stream.reader.close();
  await waitFor(() => requireServices(ctx).b5b.gateway.streamCount() === 0);
});

test('连接频率限流：IP 60/min 在鉴权前计数，超限 429 rate_limited', async (t: TestContext) => {
  let now = Date.UTC(2026, 0, 11);
  const { ctx } = await setup(t, { b5bClock: () => now });
  const base = await ctx.listen();
  const token = await builtinToken(ctx);
  // 60 次无效凭据 GET：每次 401 且消耗 IP 桶；不得消耗有效 Token 桶。
  for (let index = 0; index < 60; index += 1) {
    const response = await fetch(`${base}/mcp`, {
      headers: { authorization: 'Bearer sk-' + 'Z'.repeat(48) },
    });
    assert.equal(response.status, 401, `第 ${index + 1} 次应为 401`);
    await response.text();
  }
  const limited = await fetch(`${base}/mcp`, {
    headers: { authorization: `Bearer ${token.plaintext}` },
  });
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get('retry-after')) >= 1);
  const body = JSON.parse(await limited.text()) as {
    error: { code: number; data: Record<string, unknown> };
  };
  assert.equal(body.error.code, -32000);
  assert.equal(body.error.data.error_code, 'rate_limited');
  assert.ok(Number(body.error.data.retry_after) >= 1);
  assert.equal(requireServices(ctx).b5b.gateway.streamCount(), 0);
  const audit = await recentAudit(ctx, 'mcp.rate_limited');
  assert.equal(audit?.scope, 'ip');

  now += 60_001;
  const recovered = await openStream(base, '/mcp', token.plaintext);
  assert.equal(recovered.response.status, 200);
  await recovered.reader.readUntil('event: endpoint', 3000);
  await recovered.reader.close();
  await waitFor(() => requireServices(ctx).b5b.gateway.streamCount() === 0);
});

test('连接频率限流：同 Token 30 次/分钟超限后恢复', async (t: TestContext) => {
  let now = Date.UTC(2026, 0, 12);
  const { ctx } = await setup(t, { b5bClock: () => now, b5bHeartbeatMs: 60_000 });
  const base = await ctx.listen();
  const token = await builtinToken(ctx);
  const services = requireServices(ctx);
  for (let index = 0; index < 30; index += 1) {
    const response = await fetch(`${base}/mcp`, {
      headers: { authorization: `Bearer ${token.plaintext}` },
    });
    assert.equal(response.status, 200, `第 ${index + 1} 次应 200`);
    const reader = response.body?.getReader();
    if (reader) {
      await reader.read();
      await reader.cancel().catch(() => {});
    }
    await waitFor(() => services.b5b.gateway.streamCount() === 0);
  }
  const limited = await fetch(`${base}/mcp`, {
    headers: { authorization: `Bearer ${token.plaintext}` },
  });
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get('retry-after')) >= 1);
  const body = JSON.parse(await limited.text()) as {
    error: { data: Record<string, unknown> };
  };
  assert.equal(body.error.data.error_code, 'rate_limited');
  assert.ok(Number(body.error.data.retry_after) >= 1);
  const audit = await recentAudit(ctx, 'mcp.rate_limited');
  assert.equal(audit?.scope, 'token');
  now += 60_001;
  const recovered = await openStream(base, '/mcp', token.plaintext);
  assert.equal(recovered.response.status, 200);
  await recovered.reader.readUntil('event: endpoint', 3000);
  await recovered.reader.close();
});
