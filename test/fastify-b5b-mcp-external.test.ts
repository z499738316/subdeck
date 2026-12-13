/*
 * B5b-AC-06 外部横切与框架级错误：`/mcp` 是冻结的外部协议面。
 * 真实回环端口 + 原始路径请求（`%zz`/超长不能经 fetch 归一化）；临时 DATA_DIR；0 真实外网。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { rawRequest } from './helpers/b4-raw-http.ts';
import { closeB5b, createB5bApp } from './helpers/b5b-app.ts';
import type { RuntimeServices } from '../src/composition/runtime-services.js';

type B5bContext = Awaited<ReturnType<typeof createB5bApp>>;
type AppOptions = Parameters<typeof createB5bApp>[0];
type RawOptions = {
  method?: string;
  path?: string;
  headers?: Record<string, string>;
  body?: string;
};
type RawResponse = {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  text: string;
  raw: Buffer;
};

const JSON_TYPE = 'application/json; charset=utf-8';
const GATEWAY_METHODS = ['DELETE', 'GET', 'HEAD', 'OPTIONS', 'PATCH', 'POST', 'PUT'];
const METHOD_NOT_ALLOWED = {
  jsonrpc: '2.0',
  error: {
    code: -32600,
    message: 'Method Not Allowed',
    data: { error_code: 'method_not_allowed' },
  },
};
const ENDPOINT_NOT_FOUND = {
  jsonrpc: '2.0',
  error: {
    code: -32004,
    message: 'Endpoint not found',
    data: { error_code: 'endpoint_not_found' },
  },
};
const UNAUTHORIZED = {
  jsonrpc: '2.0',
  error: {
    code: -32001,
    message: 'Unauthorized',
    data: { error_code: 'unauthorized' },
  },
};
const INITIALIZE = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'b5b-external-test', version: '1.0.0' },
  },
};

async function setup(t: TestContext, options: AppOptions = {}) {
  const ctx = await createB5bApp(options);
  t.after(() => closeB5b(ctx));
  const base = await ctx.listen();
  return { ctx, base, port: Number(new URL(base).port) };
}

function request(
  port: number,
  method: string,
  pathName: string,
  body?: string,
  headers: Record<string, string> = {},
) {
  return rawRequest(port, {
    method,
    path: pathName,
    headers,
    body,
  } as RawOptions) as Promise<RawResponse>;
}

function assertJsonRpc(result: RawResponse, status: number, expected: unknown) {
  assert.equal(result.status, status);
  assert.equal(result.headers['content-type'], JSON_TYPE);
  assert.equal(result.headers['cache-control'], 'no-store');
  assert.deepEqual(JSON.parse(result.text), expected);
}

function assertExternalHeaders(headers: RawResponse['headers']) {
  assert.equal(headers['x-content-type-options'], 'nosniff');
  assert.equal(headers['referrer-policy'], 'no-referrer');
  assert.equal(headers['x-frame-options'], 'DENY');
  assert.equal(headers['access-control-allow-origin'], undefined);
  assert.equal(headers['content-disposition'], undefined);
  assert.equal(headers['location'], undefined);
}

// 批次 10j：单行查询必有结果；缺失即失败（与直接解引用等价的显式守卫）。
function requireRow(db: B5bContext['db'], sql: string) {
  const row = db.prepare(sql).get();
  assert.ok(row, `查询无结果：${sql}`);
  return row;
}

// 批次 10j：app.services 在多入口 seam 交集下退化为 never，边界收窄到组合根 RuntimeServices。
function requireServices(context: B5bContext): RuntimeServices {
  assert.ok(context.app.services, 'services 未装配');
  return context.app.services as RuntimeServices;
}

function createBuiltinToken(ctx: B5bContext) {
  return requireServices(ctx).b5b.admin.tokens.create(
    { name: 'b5b-external-test' },
    { endpointType: 'resource', endpointId: 0 },
  ).plaintext;
}

function accessLogCount(ctx: B5bContext) {
  return requireRow(ctx.db, 'SELECT COUNT(*) AS n FROM access_logs').n;
}

test('B5b-AC-06：/mcp 七方法——GET/POST 进入协议，其余 405，HEAD 空体', async (t: TestContext) => {
  const { port } = await setup(t);
  const methodCases: Array<[string, string | undefined]> = [
    ['GET', undefined],
    ['POST', '{}'],
  ];
  for (const [method, body] of methodCases) {
    const result = await request(port, method, '/mcp', body, { 'content-type': JSON_TYPE });
    assertJsonRpc(result, 401, UNAUTHORIZED);
    assert.equal(result.headers['www-authenticate'], 'Bearer');
    assert.notEqual(result.headers['content-type'], 'text/event-stream; charset=utf-8');
  }
  for (const method of ['PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
    const result = await request(port, method, '/mcp');
    assertJsonRpc(result, 405, METHOD_NOT_ALLOWED);
    assert.equal(result.headers.allow, 'GET, POST');
    assert.equal(result.headers['www-authenticate'], undefined);
  }
  const head = await request(port, 'HEAD', '/mcp');
  assert.equal(head.status, 405);
  assert.equal(head.headers.allow, 'GET, POST');
  assert.equal(head.headers['content-type'], JSON_TYPE);
  assert.equal(head.headers['cache-control'], 'no-store');
  assert.equal(head.raw.length, 0);
});

test('B5b-AC-06：网关内非法路径/多段/超长/非法百分号均 404 协议 JSON', async (t: TestContext) => {
  const { port } = await setup(t);
  const paths = [
    '/mcp/',
    '/mcp/x',
    '/mcp/s/',
    '/mcp/s/a/b',
    '/mcp/g/a/b',
    '/mcp/s/%zz',
    '/mcp/g/%zz',
    `/mcp/s/${'a'.repeat(5000)}`,
    `/mcp/g/${'a'.repeat(5000)}`,
  ];
  for (const pathName of paths) {
    const result = await request(port, 'GET', pathName);
    assertJsonRpc(result, 404, ENDPOINT_NOT_FOUND);
    assertExternalHeaders(result.headers);
  }
  // 方法先于端点：未知/非法路径优先 404，而不是 405。
  assertJsonRpc(await request(port, 'PUT', '/mcp/s/%zz'), 404, ENDPOINT_NOT_FOUND);
  assertJsonRpc(await request(port, 'PUT', '/mcp/s/missing'), 404, ENDPOINT_NOT_FOUND);
});

test('B5b-AC-06：TRACE/PROPFIND/MKCOL 等未注册方法仍走协议 405/404 出口', async (t: TestContext) => {
  const { port } = await setup(t);
  for (const method of ['TRACE', 'PROPFIND', 'MKCOL']) {
    const result = await request(port, method, '/mcp');
    assertJsonRpc(result, 405, METHOD_NOT_ALLOWED);
    assert.equal(result.headers.allow, 'GET, POST');
    assert.equal(result.headers['www-authenticate'], undefined);
    assertExternalHeaders(result.headers);
  }
  for (const pathName of ['/mcp/', '/mcp/x', '/mcp/s/missing', '/mcp/g/missing']) {
    for (const method of ['TRACE', 'PROPFIND']) {
      const result = await request(port, method, pathName);
      assertJsonRpc(result, 404, ENDPOINT_NOT_FOUND);
      assertExternalHeaders(result.headers);
    }
  }
  // 严格字面之外的路径仍按旧外层入口：非网关，纯文本 404。
  for (const pathName of ['/mcpfoo', '/deck/mcp']) {
    const result = await request(port, 'TRACE', pathName);
    assert.equal(result.status, 404);
    assert.equal(result.headers['content-type'], 'text/plain; charset=utf-8');
    assert.doesNotMatch(result.text, /jsonrpc/);
  }
});

test('B5b-AC-06：/mcpfoo 与 /deck/mcp 不是网关（纯文本 404，无协议体）', async (t: TestContext) => {
  const { port } = await setup(t);
  for (const pathName of ['/mcpfoo', '/deck/mcp']) {
    const result = await request(port, 'GET', pathName);
    assert.equal(result.status, 404);
    assert.equal(result.headers['content-type'], 'text/plain; charset=utf-8');
    assert.equal(result.text, 'Not Found');
    assertExternalHeaders(result.headers);
    assert.doesNotMatch(result.text, /jsonrpc/);
    assert.doesNotMatch(result.text, /event: endpoint/);
  }
});

test('B5b-AC-06：Cookie/query 不能替代 Bearer，跨站 Origin 不影响正确 Bearer', async (t: TestContext) => {
  const { ctx, port } = await setup(t, { withAdmin: true });
  const token = createBuiltinToken(ctx);
  const initBody = JSON.stringify(INITIALIZE);
  const cookieOnly = await request(port, 'POST', '/mcp', initBody, {
    'content-type': JSON_TYPE,
    cookie: ctx.cookie,
    origin: 'https://evil.example',
  });
  assertJsonRpc(cookieOnly, 401, UNAUTHORIZED);
  const queryOnly = await request(
    port,
    'POST',
    `/mcp?token=${encodeURIComponent(token)}`,
    initBody,
    {
      'content-type': JSON_TYPE,
    },
  );
  assertJsonRpc(queryOnly, 401, UNAUTHORIZED);
  const evilOrigin = await request(port, 'POST', '/mcp', initBody, {
    'content-type': JSON_TYPE,
    origin: 'https://evil.example',
    authorization: `Bearer ${token}`,
  });
  assert.equal(evilOrigin.status, 200);
  const body = JSON.parse(evilOrigin.text);
  assert.equal(body.jsonrpc, '2.0');
  assert.equal(body.id, 1);
  assert.equal(body.result.serverInfo.name, 'subdeck');
  assertExternalHeaders(evilOrigin.headers);
});

test('B5b-AC-06：网关各状态保留旧安全三头、无 CORS，且不写 access_logs', async (t: TestContext) => {
  const { ctx, port } = await setup(t);
  const before = accessLogCount(ctx);
  const token = createBuiltinToken(ctx);
  const samples = [
    ['GET', '/mcp'],
    ['PUT', '/mcp'],
    ['GET', '/mcp/x'],
    ['GET', '/mcp/s/%zz'],
    ['GET', '/mcpfoo'],
    ['GET', '/deck/mcp'],
  ];
  for (const [method, pathName] of samples) {
    const result = await request(port, method, pathName);
    assertExternalHeaders(result.headers);
  }
  const ok = await request(port, 'POST', '/mcp', JSON.stringify(INITIALIZE), {
    'content-type': JSON_TYPE,
    authorization: `Bearer ${token}`,
  });
  assert.equal(ok.status, 200);
  assertExternalHeaders(ok.headers);
  assert.equal(accessLogCount(ctx), before);
});

test('B5b-AC-06：/mcp 根注册 7 方法×2 条 url，/deck 下不注册', async (t: TestContext) => {
  const ctx = await createB5bApp();
  t.after(() => closeB5b(ctx));
  const external = ctx.app.routeManifest.filter(
    (route) => route.url === '/mcp' || route.url === '/mcp/*',
  );
  assert.equal(external.length, 14);
  for (const url of ['/mcp', '/mcp/*']) {
    const routes = external.filter((route) => route.url === url);
    assert.equal(routes.length, 7, url);
    assert.deepEqual(
      routes.flatMap((route) => route.methods.map((method) => String(method).toUpperCase())).sort(),
      GATEWAY_METHODS,
      url,
    );
  }
  assert.equal(
    ctx.app.routeManifest.some(
      (route) => route.url === '/deck/mcp' || route.url.startsWith('/deck/mcp/'),
    ),
    false,
  );
});
