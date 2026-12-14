import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { closeB5b, createB5bApp, rpc, startMcpStub } from './helpers/b5b-app.ts';

type RpcSeam = (
  base: string,
  pathName: string,
  payload: unknown,
  options?: RpcOptions,
) => ReturnType<typeof rpc>;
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
type RpcOptions = { token?: string; headers?: Record<string, string>; method?: string };
type RpcResponse = {
  status: number;
  text: string;
  headers: http.IncomingHttpHeaders;
};

async function setup(t: TestContext, appOptions: AppOptions = {}) {
  const stub = await startMcpStub({ toolCount: 150 });
  const ctx = (await createB5bApp({ withAdmin: true, ...appOptions })) as Context;
  t.after(async () => {
    await closeB5b(ctx);
    await stub.close();
  });
  return { ctx, stub };
}

async function builtinToken(ctx: Context, extra: Record<string, unknown> = {}) {
  const created = await ctx.request('POST', '/api/v1/mcp/tokens', {
    body: { name: 'rpc-builtin', profile: 'full', rateLimit: 600, ...extra },
  });
  assert.equal(created.status, 201, created.text);
  return created.json.data;
}

async function resourceFixture(ctx: Context, stub: Stub, slug = 'rpc-res') {
  const created = await ctx.request('POST', '/api/v1/mcp/servers', {
    body: {
      name: 'RPC 资源',
      slug,
      transport: 'http',
      url: stub.url,
      allowPrivate: true,
      directEnabled: true,
      timeout: 10,
    },
  });
  assert.equal(created.status, 201, created.text);
  const tools = await ctx.request(
    'GET',
    `/api/v1/mcp/servers/${created.json.data.server.id}/tools`,
  );
  const names: string[] = tools.json.data.tools.map((item: { name: string }) => item.name);
  await ctx.request('PUT', `/api/v1/mcp/servers/${created.json.data.server.id}/tools`, {
    body: { tools: Object.fromEntries(names.map((name: string) => [name, true])) },
  });
  const token = await ctx.request(
    'POST',
    `/api/v1/mcp/servers/${created.json.data.server.id}/tokens`,
    { body: { name: 'rpc-resource', rateLimit: 600 } },
  );
  return {
    server: created.json.data.server,
    path: `/mcp/s/${created.json.data.server.slug}`,
    plaintext: token.json.data.plaintext,
  };
}

async function rawRequest(
  port: number,
  {
    method = 'POST',
    pathName = '/mcp',
    headers = {},
    body = null,
    chunks = null,
  }: {
    method?: string;
    pathName?: string;
    headers?: Record<string, string>;
    body?: string | null;
    chunks?: string[] | null;
  },
) {
  return new Promise<RpcResponse>((resolve, reject) => {
    const request = http.request(
      { host: '127.0.0.1', port, method, path: pathName, headers },
      (response) => {
        let text = '';
        response.setEncoding('utf8');
        response.on('data', (chunk) => {
          text += chunk;
        });
        response.on('end', () =>
          resolve({ status: response.statusCode ?? 0, text, headers: response.headers }),
        );
      },
    );
    request.on('error', reject);
    if (chunks) {
      for (const chunk of chunks) request.write(chunk);
      request.end();
      return;
    }
    if (body !== null) request.end(body);
    else request.end();
  });
}

test('B5b-AC-05 POST 守卫：415/413 声明与流式', async (t: TestContext) => {
  const { ctx } = await setup(t);
  const base = await ctx.listen();
  const port = Number(new URL(base).port);
  const token = (await builtinToken(ctx)).plaintext;

  const wrongType = await (rpc as RpcSeam)(
    base,
    '/mcp',
    { jsonrpc: '2.0', id: 1, method: 'ping' },
    { token, headers: { 'content-type': 'text/plain' } },
  );
  assert.equal(wrongType.response.status, 415);
  assert.equal(wrongType.json.error.code, -32700);

  const declared = await rawRequest(port, {
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
      'content-length': String(1024 * 1024 + 10),
    },
  });
  assert.equal(declared.status, 413);
  assert.match(declared.text, /payload_too_large/);

  const chunked = await rawRequest(port, {
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    chunks: Array.from({ length: 17 }, () => 'x'.repeat(64 * 1024)),
  });
  assert.equal(chunked.status, 413);
  assert.match(chunked.text, /payload_too_large/);
});

test('B5b-AC-05 坏 JSON 200/空 body 200/批 400/通知 202/未知方法', async (t: TestContext) => {
  const { ctx } = await setup(t);
  const base = await ctx.listen();
  const token = (await builtinToken(ctx)).plaintext;

  const parseError = await (rpc as RpcSeam)(base, '/mcp', '{', { token });
  assert.equal(parseError.response.status, 200);
  assert.equal(parseError.json.error.data.error_code, 'parse_error');
  const empty = await (rpc as RpcSeam)(base, '/mcp', '', { token });
  assert.equal(empty.response.status, 200);
  assert.equal(empty.json.error.data.error_code, 'parse_error');
  const batch = await (rpc as RpcSeam)(base, '/mcp', [{ jsonrpc: '2.0', id: 1, method: 'ping' }], {
    token,
  });
  assert.equal(batch.response.status, 400);
  assert.equal(batch.json.error.code, -32600);

  const notification = await (rpc as RpcSeam)(
    base,
    '/mcp',
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { token },
  );
  assert.equal(notification.response.status, 202);
  assert.equal(notification.text, '');
  assert.equal(notification.headers.get('content-type'), null);
  assert.equal(notification.headers.get('content-length'), null);
  assert.equal(notification.headers.get('cache-control'), 'no-store');

  const unknown = await (rpc as RpcSeam)(
    base,
    '/mcp',
    { jsonrpc: '2.0', id: 9, method: 'resources/list' },
    { token },
  );
  assert.equal(unknown.response.status, 200);
  assert.equal(unknown.json.error.code, -32601);
});

test('B5b-AC-05 initialize/ping 形状与判定顺序：405/404 先于鉴权', async (t: TestContext) => {
  const { ctx, stub } = await setup(t);
  const base = await ctx.listen();
  const token = (await builtinToken(ctx)).plaintext;
  const init = await (rpc as RpcSeam)(
    base,
    '/mcp',
    { jsonrpc: '2.0', id: 1, method: 'initialize' },
    { token },
  );
  assert.equal(init.response.status, 200, init.text);
  assert.deepEqual(init.json.result, {
    protocolVersion: '2025-06-18',
    capabilities: { tools: { listChanged: true } },
    serverInfo: {
      name: 'subdeck',
      version: JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
        .version,
    },
  });
  const ping = await (rpc as RpcSeam)(
    base,
    '/mcp',
    { jsonrpc: '2.0', id: 2, method: 'ping' },
    { token },
  );
  assert.deepEqual(ping.json.result, {});

  const put = await (rpc as RpcSeam)(base, '/mcp', null, { method: 'PUT' });
  assert.equal(put.response.status, 405);
  assert.equal(put.headers.get('allow'), 'GET, POST');
  const missingSlug = await (rpc as RpcSeam)(base, '/mcp/s/missing', null, { method: 'PUT' });
  assert.equal(missingSlug.response.status, 404);
  const wrongToken = await (rpc as RpcSeam)(
    base,
    '/mcp/s/missing',
    { jsonrpc: '2.0', id: 1, method: 'ping' },
    { token: 'sk-' + 'A'.repeat(48) },
  );
  assert.equal(wrongToken.response.status, 404);

  const fixture = await resourceFixture(ctx, stub);
  const source = await ctx.request('POST', '/api/v1/mcp/servers', {
    body: { name: 'disabled-source', transport: 'http', url: stub.url, allowPrivate: true },
  });
  void source;
  const disabled = await ctx.request('PUT', `/api/v1/mcp/servers/${fixture.server.id}`, {
    body: { enabled: false },
  });
  assert.equal(disabled.status, 200);
  const disabledButWrongType = await (rpc as RpcSeam)(
    base,
    fixture.path,
    { jsonrpc: '2.0', id: 1, method: 'ping' },
    { token: fixture.plaintext, headers: { 'content-type': 'text/plain' } },
  );
  assert.equal(disabledButWrongType.response.status, 403, disabledButWrongType.text);
  assert.match(disabledButWrongType.text, /endpoint_disabled/);
});

test('B5b-AC-05 cursor：150 工具 100/50、base64url 偏移、非法 cursor', async (t: TestContext) => {
  const { ctx, stub } = await setup(t);
  const base = await ctx.listen();
  const fixture = await resourceFixture(ctx, stub);
  const first = await (rpc as RpcSeam)(
    base,
    fixture.path,
    { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    {
      token: fixture.plaintext,
    },
  );
  assert.equal(first.json.result.tools.length, 100);
  assert.equal(first.json.result.nextCursor, Buffer.from('100').toString('base64url'));
  const second = await (rpc as RpcSeam)(
    base,
    fixture.path,
    {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list',
      params: { cursor: first.json.result.nextCursor },
    },
    { token: fixture.plaintext },
  );
  assert.equal(second.json.result.tools.length, 50);
  assert.equal(second.json.result.nextCursor, undefined);
  for (const raw of ['bad', '9999', '-1']) {
    const invalid = await (rpc as RpcSeam)(
      base,
      fixture.path,
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/list',
        params: { cursor: Buffer.from(raw).toString('base64url') },
      },
      { token: fixture.plaintext },
    );
    assert.equal(invalid.json.error.code, -32602, raw);
  }
  const emptyPage = await (rpc as RpcSeam)(
    base,
    fixture.path,
    {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/list',
      params: { cursor: Buffer.from('150').toString('base64url') },
    },
    { token: fixture.plaintext },
  );
  assert.deepEqual(emptyPage.json.result.tools, []);
});

test('B5b-AC-05 tools/call：未知/禁用/参数错误/上游错误脱敏', async (t: TestContext) => {
  const { ctx, stub } = await setup(t);
  const base = await ctx.listen();
  const fixture = await resourceFixture(ctx, stub);
  const missing = await (rpc as RpcSeam)(
    base,
    fixture.path,
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'nope' } },
    { token: fixture.plaintext },
  );
  assert.equal(missing.json.error.data.error_code, 'tool_not_found');
  const invalidArgs = await (rpc as RpcSeam)(
    base,
    fixture.path,
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'tool-0001', arguments: [] } },
    { token: fixture.plaintext },
  );
  assert.equal(invalidArgs.json.error.data.error_code, 'invalid_arguments');
  const call = await (rpc as RpcSeam)(
    base,
    fixture.path,
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'tool-0001', arguments: {} } },
    { token: fixture.plaintext },
  );
  assert.equal(call.response.status, 200);
  assert.match(call.text, /called:tool-0001/);

  const broken = await startMcpStub({ failCall: true });
  const brokenFixture = await resourceFixture(ctx, broken, 'rpc-broken');
  const upstreamError = await (rpc as RpcSeam)(
    base,
    brokenFixture.path,
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'tool-0001', arguments: {} } },
    { token: brokenFixture.plaintext },
  );
  assert.equal(upstreamError.json.error.code, -32603);
  assert.equal(upstreamError.text.includes('secret.example'), false);
  await broken.close();
});

test('B5b-AC-05 内置工具截断 20k/64k：注入 fetch/assertSafeUrl，0 真实外网', async (t: TestContext) => {
  let fetchCalls = 0;
  const fetchImpl = async () => {
    fetchCalls += 1;
    return new Response('F'.repeat(70_000), {
      status: 200,
      headers: { 'content-type': 'text/plain' },
    });
  };
  const { ctx } = await setup(t, {
    fetchImpl,
    b5bToolAssertSafeUrl: async (url: string) => new URL(String(url)),
  });
  const base = await ctx.listen();
  const token = (await builtinToken(ctx, { profile: 'builder' })).plaintext;
  const resource = await ctx.request('POST', '/api/v1/resources', {
    body: {
      name: 'RPC 截断资源',
      slug: 'rpc-trunc',
      kind: 'raw',
      format: 'text',
      content: 'A'.repeat(30_000),
      enabled: true,
    },
  });
  assert.equal(resource.status, 201, resource.text);
  const readCall = await (rpc as RpcSeam)(
    base,
    '/mcp',
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'read_resource_content',
        arguments: { resource_id: resource.json.data.resource.id, max_chars: 50_000 },
      },
    },
    { token },
  );
  assert.equal(readCall.json.result.structuredContent.content.length, 20_000);
  assert.equal(readCall.json.result.structuredContent.truncated, true);

  const fetchCall = await (rpc as RpcSeam)(
    base,
    '/mcp',
    {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'fetch_url', arguments: { url: 'https://b5b-fetch.example/x' } },
    },
    { token },
  );
  assert.equal(fetchCall.response.status, 200, fetchCall.text);
  assert.ok(fetchCalls >= 1);
});

test('B5b-AC-05 tools/call Token 限流：429 + Retry-After + scope=token 审计', async (t: TestContext) => {
  const { ctx } = await setup(t);
  const base = await ctx.listen();
  const token = (await builtinToken(ctx, { rateLimit: 1 })).plaintext;
  const body = {
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'list_resources', arguments: {} },
  };
  const first = await (rpc as RpcSeam)(base, '/mcp', body, { token });
  assert.equal(first.response.status, 200, first.text);
  const second = await (rpc as RpcSeam)(base, '/mcp', { ...body, id: 2 }, { token });
  assert.equal(second.response.status, 429, second.text);
  assert.equal(second.json.error.code, -32000);
  assert.equal(second.json.error.data.error_code, 'rate_limited');
  assert.ok(Number(second.headers.get('retry-after')) >= 1);
  const audit = ctx.db
    .prepare(
      "SELECT detail FROM audit_logs WHERE action = 'mcp.rate_limited' ORDER BY id DESC LIMIT 1",
    )
    .get() as { detail: string };
  assert.ok(audit);
  assert.match(audit.detail, /"scope":"token"/);
  const ping = await (rpc as RpcSeam)(
    base,
    '/mcp',
    { jsonrpc: '2.0', id: 3, method: 'ping' },
    { token },
  );
  assert.equal(ping.response.status, 200, '非 tools/call 不受限流');
});

test('B5b-AC-05 上游错误脱敏：裸 host/IP/authorization/api_key canary 0 命中', async (t: TestContext) => {
  const canary =
    'connect ECONNREFUSED 192.0.2.5:3000 internal-host authorization: token CANARY_AUTH api_key=CANARY_KEY';
  const stub = await startMcpStub({ failCall: true, failMessage: canary, toolCount: 2 });
  const ctx = await createB5bApp({ withAdmin: true });
  t.after(async () => {
    await closeB5b(ctx);
    await stub.close();
  });
  const fixture = await resourceFixture(ctx, stub, 'rpc-canary');
  const base = await ctx.listen();
  const call = await (rpc as RpcSeam)(
    base,
    fixture.path,
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'tool-0001', arguments: {} },
    },
    { token: fixture.plaintext },
  );
  assert.equal(call.response.status, 200, call.text);
  assert.equal(call.json.error.code, -32603);
  for (const value of ['192.0.2.5', 'internal-host', 'CANARY_AUTH', 'CANARY_KEY']) {
    assert.equal(call.text.includes(value), false, `response:${value}`);
  }
  const audit = ctx.db
    .prepare("SELECT detail FROM audit_logs WHERE action = 'mcp.call' ORDER BY id DESC LIMIT 1")
    .get() as { detail: string };
  assert.ok(audit);
  for (const value of ['192.0.2.5', 'internal-host', 'CANARY_AUTH', 'CANARY_KEY']) {
    assert.equal(audit.detail.includes(value), false, `audit:${value}`);
  }
});

test('B5b-AC-05 上游 tools/call 结果按 20k 截断', async (t: TestContext) => {
  const stub = await startMcpStub({
    toolCount: 2,
    callResult: { content: [{ type: 'text', text: 'Z'.repeat(50_000) }] },
  });
  const ctx = await createB5bApp({ withAdmin: true });
  t.after(async () => {
    await closeB5b(ctx);
    await stub.close();
  });
  const fixture = await resourceFixture(ctx, stub, 'rpc-truncate');
  const base = await ctx.listen();
  const call = await (rpc as RpcSeam)(
    base,
    fixture.path,
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'tool-0001', arguments: {} },
    },
    { token: fixture.plaintext },
  );
  assert.equal(call.response.status, 200, call.text);
  assert.match(call.text, /"truncated":true/);
  // content[0].text 与 structuredContent 各带一份 20k 截断结果，总长约为 2×20k。
  assert.ok(call.text.length < 45_000, `响应应被截断，实际 ${call.text.length}`);
  assert.equal(call.json.result.structuredContent.data.length, 20_000);
  assert.equal(call.text.includes('Z'.repeat(30_000)), false);
  const audit = ctx.db
    .prepare("SELECT detail FROM audit_logs WHERE action = 'mcp.call' ORDER BY id DESC LIMIT 1")
    .get() as { detail: string };
  assert.equal(JSON.parse(audit.detail).truncated, true);
});
