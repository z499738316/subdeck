import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Database } from 'node:sqlite';
import test from 'node:test';

import os from 'node:os';
import path from 'node:path';
import { startSyntheticInstance } from './helpers/p2cd-instance.ts';
import { generateSecretKey } from '../src/platform/crypto.js';

type Instance = Awaited<ReturnType<typeof startSyntheticInstance>>;
type TokenItem = {
  id: number;
  tokenPrefix: string;
  expiresAt: string;
  status: string;
  enabled: boolean;
  revokedAt: string;
};
type TokenPayload = TokenItem & {
  plaintext: string;
  prefix?: string;
  previousPrefix?: string;
  token?: unknown;
  tokenHash?: unknown;
  token_hash?: unknown;
  item: TokenItem;
};
type Resource = { id: number; slug: string };
type Aggregation = { id: number; slug: string };
type DataPayload = TokenPayload &
  TokenPayload[] & {
    server?: Resource;
    aggregation?: Aggregation;
  };
type ResultPayload = {
  protocolVersion?: string;
  capabilities: { tools: { listChanged: boolean } };
  serverInfo: { name: string; version: string };
  tools: Array<{ name: string; inputSchema?: { type?: string } }>;
  isError?: boolean;
  content: Array<{ text: string }>;
  structuredContent: { ok?: boolean };
};
type ErrorPayload = {
  code?: number | string;
  data: { error_code: string; retry_after?: number };
};
type JsonBody = {
  jsonrpc?: string;
  id?: unknown;
  data: DataPayload;
  result: ResultPayload;
  error: ErrorPayload;
};
type HttpResult = {
  status: number;
  headers: Record<string, string>;
  buffer: Buffer;
  text: string;
  body: JsonBody;
};
type RequestOptions = {
  method?: string;
  body?: unknown;
  rawBody?: string | Buffer;
  headers?: Record<string, string>;
  auth?: boolean;
};
type InstanceWithRequest = Omit<Instance, 'request'> & {
  request: (pathname: string, options?: RequestOptions) => Promise<HttpResult>;
};
type PostOptions = {
  token?: string;
  path?: string;
  headers?: Record<string, string>;
  rawBody?: string | Buffer;
  contentType?: string | null;
};
type OpenSseOptions = { token?: string; headers?: Record<string, string> };
type SseStream = {
  response: Response;
  controller: AbortController;
  reader: ReadableStreamDefaultReader<Uint8Array> | null;
};

/*
 * P4 MCP 管理 handler 迁移：公开 MCP 端点端到端契约测试。
 *
 * 只使用 mkdtemp 临时实例与 127.0.0.1 回环；资源上游指向 127.0.0.1:9
 * 且只做 initialize/ping/SSE，不触发 check、tools/list 或真实上游连接。
 * 覆盖三入口（/mcp、/mcp/s/<slug>、/mcp/g/<slug>）、判定顺序、Token
 * 生命周期与响应头契约。
 */

const TOKEN_RE = /^sk-[A-Za-z0-9]{48}$/;
const JSON_TYPE = 'application/json; charset=utf-8';
const BODY_LIMIT = 1024 * 1024;
const packageVersion = JSON.parse(
  fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
).version;

let inst: InstanceWithRequest;
let resource: Resource;
let aggregation: Aggregation;
let builtinToken: TokenPayload;
let resourceToken: TokenPayload;
let aggregationToken: TokenPayload;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function assertJsonHeaders(res: HttpResult, label: string) {
  assert.equal(res.headers['content-type'], JSON_TYPE, `${label}: content-type`);
  assert.equal(res.headers['cache-control'], 'no-store', `${label}: cache-control`);
}

function assertRpcError(
  res: HttpResult,
  status: number,
  errorCode: string,
  label: string,
  code: number | undefined = undefined,
) {
  assert.equal(res.status, status, `${label}: ${res.text}`);
  assertJsonHeaders(res, label);
  assert.equal(res.body?.jsonrpc, '2.0', `${label}: jsonrpc`);
  assert.equal(res.body?.error?.data?.error_code, errorCode, `${label}: ${res.text}`);
  if (code !== undefined) assert.equal(res.body?.error?.code, code, `${label}: code`);
  assert.equal(res.body?.id, undefined, `${label}: 错误响应不应带 id`);
}

function ping(id = 1) {
  return { jsonrpc: '2.0', id, method: 'ping' };
}

function postRpc(
  payload: unknown,
  {
    token,
    path = '/mcp',
    headers = {},
    rawBody,
    contentType = 'application/json',
  }: PostOptions = {},
) {
  const requestHeaders = { ...headers };
  if (contentType) requestHeaders['content-type'] = contentType;
  if (token) requestHeaders.authorization = `Bearer ${token}`;
  return inst.request(path, {
    method: 'POST',
    rawBody: rawBody !== undefined ? rawBody : JSON.stringify(payload),
    headers: requestHeaders,
    auth: false,
  });
}

async function createToken(
  endpointType: string,
  endpointId: number,
  body: Record<string, unknown> = {},
): Promise<TokenPayload> {
  const pathname =
    endpointType === 'aggregation'
      ? `/api/v1/mcp/aggregations/${endpointId}/tokens`
      : `/api/v1/mcp/servers/${endpointId}/tokens`;
  const res = await inst.request(pathname, {
    method: 'POST',
    body: {
      name: `p4-${endpointType}-${endpointId}-${Date.now()}`,
      profile: 'full',
      rateLimit: 600,
      ...body,
    },
  });
  assert.equal(res.status, 201, res.text);
  assert.match(res.body.data.plaintext, TOKEN_RE);
  assert.equal(res.body.data.item.tokenPrefix, res.body.data.plaintext.slice(0, 12));
  assert.equal(res.body.data.item.tokenPrefix.length, 12);
  return res.body.data;
}

function forceTokenExpired(tokenId: number) {
  const database = new Database(inst.dbPath);
  try {
    database.exec('PRAGMA busy_timeout = 5000');
    const result = database
      .prepare('UPDATE mcp_tokens SET expires_at = ? WHERE id = ?')
      .run(new Date(Date.now() - 60_000).toISOString(), Number(tokenId));
    assert.equal(Number(result.changes), 1, '过期 Token 行必须更新');
  } finally {
    database.close();
  }
}

function openSse(
  pathname: string,
  { token, headers = {} }: OpenSseOptions = {},
): Promise<SseStream> {
  const controller = new AbortController();
  const requestHeaders = { ...headers };
  if (token) requestHeaders.authorization = `Bearer ${token}`;
  return fetch(`${inst.baseUrl}${pathname}`, {
    headers: requestHeaders,
    signal: controller.signal,
  }).then((response) => ({
    response,
    controller,
    reader: response.body ? response.body.getReader() : null,
  }));
}

async function readFirstSseEvent(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  timeoutMs = 5000,
): Promise<string> {
  const decoder = new TextDecoder();
  let buffer = '';
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && !buffer.includes('\n\n')) {
    const remaining = Math.max(20, deadline - Date.now());
    const read = await Promise.race([reader.read(), delay(remaining).then((): null => null)]);
    if (!read) break;
    if (read.value) buffer += decoder.decode(read.value, { stream: true });
    if (read.done) break;
  }
  return buffer;
}

async function readUntilSse(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  needle: string,
  timeoutMs: number,
): Promise<string> {
  const decoder = new TextDecoder();
  let buffer = '';
  const deadline = Date.now() + timeoutMs;
  // 复用同一个 pending read：每次超时都重新 reader.read() 会让最早那条待定
  // read 拿走后续数据，导致心跳永远读不到。
  let pending: Promise<ReadableStreamReadResult<Uint8Array>> | null = null;
  while (Date.now() < deadline && !buffer.includes(needle)) {
    pending = pending || reader.read();
    const remaining = Math.max(20, deadline - Date.now());
    const read = await Promise.race([
      pending,
      delay(Math.min(1000, remaining)).then((): null => null),
    ]);
    if (!read) continue;
    pending = null;
    if (read.value) buffer += decoder.decode(read.value, { stream: true });
    if (read.done) break;
  }
  return buffer;
}

async function closeSse(stream: SseStream): Promise<void> {
  stream.controller.abort();
  try {
    if (stream.reader) await stream.reader.cancel();
  } catch {
    /* 连接已中止 */
  }
  await delay(30);
}

test.before(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-mcp-public-'));
  // 3.0 空库不生成 secret.key；MCP 端点配置加密需要配对 key（见 schema-3.0 §9）。
  generateSecretKey(path.join(dir, 'secret.key'));
  inst = (await startSyntheticInstance({ dataDir: dir })) as InstanceWithRequest;
  await inst.login();

  const created = await inst.request('/api/v1/mcp/servers', {
    method: 'POST',
    body: {
      name: 'P4 公开端点资源',
      slug: 'p4-public-resource',
      transport: 'http',
      url: 'http://127.0.0.1:9/mcp',
      allowPrivate: true,
      directEnabled: true,
      timeout: 1,
    },
  });
  assert.equal(created.status, 201, created.text);
  const createdServer = created.body.data.server;
  assert.ok(createdServer, '资源创建响应必须带 server');
  resource = createdServer;

  const aggregationCreated = await inst.request('/api/v1/mcp/aggregations', {
    method: 'POST',
    body: { name: 'P4 公开端点聚合', slug: 'p4-public-agg' },
  });
  assert.equal(aggregationCreated.status, 201, aggregationCreated.text);
  const createdAggregation = aggregationCreated.body.data.aggregation;
  assert.ok(createdAggregation, '聚合创建响应必须带 aggregation');
  aggregation = createdAggregation;

  builtinToken = await createToken('resource', 0);
  resourceToken = await createToken('resource', resource.id);
  aggregationToken = await createToken('aggregation', aggregation.id);
});

test.after(async () => {
  try {
    if (inst) await inst.dispose();
  } finally {
    if (inst?.dataDir) fs.rmSync(inst.dataDir, { recursive: true, force: true });
  }
});

/* --------------------------- 入口与路径解析 --------------------------- */

test('内置别名：/mcp 与 /mcp/s/subdeck 共用同一端点与 Token', async () => {
  const builtin = await postRpc(
    { jsonrpc: '2.0', id: 1, method: 'initialize' },
    { token: builtinToken.plaintext },
  );
  assert.equal(builtin.status, 200, builtin.text);
  assertJsonHeaders(builtin, 'builtin initialize');
  assert.deepEqual(builtin.body.result, {
    protocolVersion: '2025-06-18',
    capabilities: { tools: { listChanged: true } },
    serverInfo: { name: 'subdeck', version: packageVersion },
  });

  const alias = await postRpc(
    { jsonrpc: '2.0', id: 1, method: 'initialize' },
    { token: builtinToken.plaintext, path: '/mcp/s/subdeck' },
  );
  assert.equal(alias.status, 200, alias.text);
  assert.deepEqual(alias.body, builtin.body, '/mcp 与 /mcp/s/subdeck 必须等价');

  const builtinList = await postRpc(
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { token: builtinToken.plaintext },
  );
  const aliasList = await postRpc(
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { token: builtinToken.plaintext, path: '/mcp/s/subdeck' },
  );
  assert.equal(builtinList.status, 200, builtinList.text);
  assert.deepEqual(aliasList.body, builtinList.body);
});

test('资源与空聚合入口：initialize 正常，空聚合 tools/list 为 [] 且调用 tool_not_found', async () => {
  const resourceInit = await postRpc(
    { jsonrpc: '2.0', id: 3, method: 'initialize' },
    { token: resourceToken.plaintext, path: `/mcp/s/${resource.slug}` },
  );
  assert.equal(resourceInit.status, 200, resourceInit.text);
  assert.equal(resourceInit.body.result.serverInfo.name, `subdeck-s-${resource.slug}`);
  assert.equal(resourceInit.body.result.serverInfo.version, packageVersion);
  const resourcePing = await postRpc(ping(4), {
    token: resourceToken.plaintext,
    path: `/mcp/s/${resource.slug}`,
  });
  assert.equal(resourcePing.status, 200, resourcePing.text);
  assert.deepEqual(resourcePing.body.result, {});

  const aggregationInit = await postRpc(
    { jsonrpc: '2.0', id: 5, method: 'initialize' },
    { token: aggregationToken.plaintext, path: `/mcp/g/${aggregation.slug}` },
  );
  assert.equal(aggregationInit.status, 200, aggregationInit.text);
  assert.equal(aggregationInit.body.result.serverInfo.name, `subdeck-g-${aggregation.slug}`);
  const aggregationList = await postRpc(
    { jsonrpc: '2.0', id: 6, method: 'tools/list' },
    { token: aggregationToken.plaintext, path: `/mcp/g/${aggregation.slug}` },
  );
  assert.equal(aggregationList.status, 200, aggregationList.text);
  assert.deepEqual(aggregationList.body.result.tools, [], '空聚合 tools/list 必须是 []');
  const aggregationCall = await postRpc(
    { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'echo' } },
    { token: aggregationToken.plaintext, path: `/mcp/g/${aggregation.slug}` },
  );
  assertRpcError(aggregationCall, 200, 'tool_not_found', '空聚合调用', -32602);
});

test('未知路径：/mcp/ 前缀内 404 endpoint_not_found，/mcpfoo 为普通 404', async () => {
  for (const pathname of ['/mcp/x', '/mcp/s/', '/mcp/g/', '/mcp/s/no-such', '/mcp/g/no-such']) {
    const res = await postRpc(ping(), { token: builtinToken.plaintext, path: pathname });
    assertRpcError(res, 404, 'endpoint_not_found', pathname, -32004);
  }
  const unknownGet = await inst.request('/mcp/x', { method: 'GET', auth: false });
  assertRpcError(unknownGet, 404, 'endpoint_not_found', 'GET /mcp/x', -32004);

  // /mcpfoo 不进入网关（顶层只匹配 /mcp 与 /mcp/ 前缀），返回普通 404。
  const boundary = await inst.request('/mcpfoo', {
    method: 'POST',
    rawBody: '{}',
    headers: { 'content-type': 'application/json' },
    auth: false,
  });
  assert.equal(boundary.status, 404, boundary.text);
  assert.equal(boundary.text, 'Not Found');
  assert.match(boundary.headers['content-type'], /^text\/plain/);
});

/* ----------------------------- 方法与鉴权 ----------------------------- */

test('非 GET/POST 方法：405 + Allow: GET, POST，方法判定先于鉴权', async () => {
  const entryPaths = ['/mcp', `/mcp/s/${resource.slug}`, `/mcp/g/${aggregation.slug}`];
  for (const pathname of entryPaths) {
    for (const method of ['PUT', 'DELETE', 'PATCH', 'OPTIONS']) {
      const res = await inst.request(pathname, { method, auth: false });
      assert.equal(res.status, 405, `${method} ${pathname}`);
      assert.equal(res.headers.allow, 'GET, POST', `${method} ${pathname}: Allow`);
      assertJsonHeaders(res, `${method} ${pathname}`);
      assert.equal(res.body.error.data.error_code, 'method_not_allowed');
    }
    const head = await inst.request(pathname, { method: 'HEAD', auth: false });
    assert.equal(head.status, 405, `HEAD ${pathname}`);
    assert.equal(head.headers.allow, 'GET, POST', `HEAD ${pathname}: Allow`);
  }

  const putBadToken = await inst.request('/mcp', {
    method: 'PUT',
    headers: { authorization: 'Bearer not-a-token' },
    auth: false,
  });
  assert.equal(putBadToken.status, 405, '方法判定先于鉴权');
  assert.equal(putBadToken.body.error.data.error_code, 'method_not_allowed');
});

test('Token 认证分支：无/错/query/撤销/过期 Token 401 + WWW-Authenticate: Bearer', async () => {
  const entryPaths = ['/mcp', `/mcp/s/${resource.slug}`, `/mcp/g/${aggregation.slug}`];
  for (const pathname of entryPaths) {
    const noAuth = await postRpc(ping(), { path: pathname });
    assertRpcError(noAuth, 401, 'unauthorized', `无 Token ${pathname}`, -32001);
    assert.equal(noAuth.headers['www-authenticate'], 'Bearer', pathname);
  }

  const wrongToken = `sdk_${'0'.repeat(8)}_${'0'.repeat(48)}`;
  for (const [label, headers] of [
    ['错 Token', { authorization: `Bearer ${wrongToken}` }],
    ['Basic', { authorization: 'Basic YWRtaW46YWRtaW4=' }],
    ['空 Bearer', { authorization: 'Bearer ' }],
  ] as Array<[string, { authorization: string }]>) {
    const res = await inst.request('/mcp', {
      method: 'POST',
      rawBody: JSON.stringify(ping()),
      headers: { 'content-type': 'application/json', ...headers },
      auth: false,
    });
    assertRpcError(res, 401, 'unauthorized', label, -32001);
    assert.equal(res.headers['www-authenticate'], 'Bearer', label);
  }

  const queryOnly = await inst.request(`/mcp?token=${encodeURIComponent(builtinToken.plaintext)}`, {
    method: 'POST',
    rawBody: JSON.stringify(ping()),
    headers: { 'content-type': 'application/json' },
    auth: false,
  });
  assertRpcError(queryOnly, 401, 'unauthorized', 'query Token 不参与认证', -32001);

  const revoked = await createToken('resource', 0, { name: '撤销分支 Token' });
  const revokeRes = await inst.request(`/api/v1/mcp/tokens/${revoked.item.id}`, {
    method: 'DELETE',
  });
  assert.equal(revokeRes.status, 204, revokeRes.text);
  const revokedCall = await postRpc(ping(), { token: revoked.plaintext });
  assertRpcError(revokedCall, 401, 'unauthorized', '已吊销 Token', -32001);
  assert.equal(revokedCall.headers['www-authenticate'], 'Bearer');

  const expired = await createToken('resource', 0, { name: '过期分支 Token' });
  forceTokenExpired(expired.item.id);
  const expiredCall = await postRpc(ping(), { token: expired.plaintext });
  assertRpcError(expiredCall, 401, 'unauthorized', '过期 Token', -32001);
  assert.equal(expiredCall.headers['www-authenticate'], 'Bearer');
});

/* --------------------------- 端点绑定与启停 --------------------------- */

test('Token 与端点绑定不匹配：403 token_endpoint_mismatch', async () => {
  const mismatches: Array<[string, string, string]> = [
    ['/mcp', resourceToken.plaintext, '资源 Token 访问内置'],
    ['/mcp', aggregationToken.plaintext, '聚合 Token 访问内置'],
    [`/mcp/s/${resource.slug}`, builtinToken.plaintext, '内置 Token 访问资源'],
    [`/mcp/s/${resource.slug}`, aggregationToken.plaintext, '聚合 Token 访问资源'],
    [`/mcp/g/${aggregation.slug}`, resourceToken.plaintext, '资源 Token 访问聚合'],
    [`/mcp/g/${aggregation.slug}`, builtinToken.plaintext, '内置 Token 访问聚合'],
  ];
  for (const [pathname, token, label] of mismatches) {
    const res = await postRpc(ping(), { token, path: pathname });
    assertRpcError(res, 403, 'token_endpoint_mismatch', label, -32003);
  }
});

test('内置停用：/mcp 与 /mcp/s/subdeck 返回 403 server_disabled，恢复后可用', async () => {
  const builtinOff = await inst.request('/api/v1/mcp/servers/0', {
    method: 'PUT',
    body: { enabled: false },
  });
  assert.equal(builtinOff.status, 200, builtinOff.text);
  for (const pathname of ['/mcp', '/mcp/s/subdeck']) {
    const res = await postRpc(ping(), { token: builtinToken.plaintext, path: pathname });
    assertRpcError(res, 403, 'server_disabled', `内置停用 ${pathname}`, -32003);
  }
  const builtinGet = await inst.request('/mcp', {
    method: 'GET',
    headers: { authorization: `Bearer ${builtinToken.plaintext}` },
    auth: false,
  });
  assertRpcError(builtinGet, 403, 'server_disabled', '内置停用 GET', -32003);

  const builtinOn = await inst.request('/api/v1/mcp/servers/0', {
    method: 'PUT',
    body: { enabled: true },
  });
  assert.equal(builtinOn.status, 200, builtinOn.text);
  const builtinRestored = await postRpc(ping(), { token: builtinToken.plaintext });
  assert.equal(builtinRestored.status, 200, builtinRestored.text);
});

test('资源停用 / 直连关闭：403 endpoint_disabled，恢复后可用', async () => {
  const resourcePath = `/mcp/s/${resource.slug}`;
  const resourceOff = await inst.request(`/api/v1/mcp/servers/${resource.id}`, {
    method: 'PUT',
    body: { enabled: false },
  });
  assert.equal(resourceOff.status, 200, resourceOff.text);
  const resourceDisabled = await postRpc(ping(), {
    token: resourceToken.plaintext,
    path: resourcePath,
  });
  assertRpcError(resourceDisabled, 403, 'endpoint_disabled', '资源停用', -32003);

  const resourceOn = await inst.request(`/api/v1/mcp/servers/${resource.id}`, {
    method: 'PUT',
    body: { enabled: true },
  });
  assert.equal(resourceOn.status, 200, resourceOn.text);
  const directOff = await inst.request(`/api/v1/mcp/servers/${resource.id}`, {
    method: 'PUT',
    body: { directEnabled: false },
  });
  assert.equal(directOff.status, 200, directOff.text);
  const directDisabled = await postRpc(ping(), {
    token: resourceToken.plaintext,
    path: resourcePath,
  });
  assertRpcError(directDisabled, 403, 'endpoint_disabled', '资源直连关闭', -32003);

  const directOn = await inst.request(`/api/v1/mcp/servers/${resource.id}`, {
    method: 'PUT',
    body: { directEnabled: true },
  });
  assert.equal(directOn.status, 200, directOn.text);
  const resourceRestored = await postRpc(ping(), {
    token: resourceToken.plaintext,
    path: resourcePath,
  });
  assert.equal(resourceRestored.status, 200, resourceRestored.text);
});

test('聚合停用：403 endpoint_disabled，恢复后可用', async () => {
  const aggregationPath = `/mcp/g/${aggregation.slug}`;
  const aggregationOff = await inst.request(`/api/v1/mcp/aggregations/${aggregation.id}`, {
    method: 'PUT',
    body: { enabled: false },
  });
  assert.equal(aggregationOff.status, 200, aggregationOff.text);
  const aggregationDisabled = await postRpc(ping(), {
    token: aggregationToken.plaintext,
    path: aggregationPath,
  });
  assertRpcError(aggregationDisabled, 403, 'endpoint_disabled', '聚合停用', -32003);

  const aggregationOn = await inst.request(`/api/v1/mcp/aggregations/${aggregation.id}`, {
    method: 'PUT',
    body: { enabled: true },
  });
  assert.equal(aggregationOn.status, 200, aggregationOn.text);
  const aggregationRestored = await postRpc(ping(), {
    token: aggregationToken.plaintext,
    path: aggregationPath,
  });
  assert.equal(aggregationRestored.status, 200, aggregationRestored.text);
});

/* -------------------------------- SSE -------------------------------- */

test('GET SSE：各入口 200 text/event-stream，首帧 endpoint，Accept 不影响，断流后仍可服务', async () => {
  const targets: Array<{ path: string; token: string; accept?: string }> = [
    { path: '/mcp', token: builtinToken.plaintext, accept: 'text/plain' },
    { path: '/mcp/s/subdeck', token: builtinToken.plaintext },
    { path: `/mcp/s/${resource.slug}`, token: resourceToken.plaintext, accept: 'application/json' },
    {
      path: `/mcp/g/${aggregation.slug}`,
      token: aggregationToken.plaintext,
      accept: 'text/event-stream',
    },
  ];
  for (const target of targets) {
    const headers: Record<string, string> = {};
    if (target.accept) headers.accept = target.accept;
    const stream = await openSse(target.path, { token: target.token, headers });
    try {
      assert.equal(stream.response.status, 200, target.path);
      assert.match(
        stream.response.headers.get('content-type') || '',
        /^text\/event-stream/,
        `${target.path}: content-type`,
      );
      assert.equal(stream.response.headers.get('cache-control'), 'no-store', target.path);
      assert.equal(stream.response.headers.get('x-accel-buffering'), 'no', target.path);
      assert.ok(stream.reader, 'SSE 流必须有 reader');
      const buffer = await readFirstSseEvent(stream.reader);
      assert.match(buffer, /event: endpoint/, `${target.path}: 首帧事件`);
      assert.ok(buffer.includes(`data: ${target.path}`), `${target.path}: ${buffer}`);
      assert.notEqual(stream.response.status, 406, '不得因 Accept 返回 406');
    } finally {
      await closeSse(stream);
    }
  }

  // 关闭连接后同一 Token 仍可正常请求（close 钩子注销流，不悬挂）。
  const afterClose = await postRpc(ping(), { token: builtinToken.plaintext });
  assert.equal(afterClose.status, 200, afterClose.text);

  const noAuthGet = await inst.request('/mcp', { method: 'GET', auth: false });
  assertRpcError(noAuthGet, 401, 'unauthorized', 'GET 无 Token', -32001);
  assert.equal(noAuthGet.headers['www-authenticate'], 'Bearer');
});

test('GET SSE：25 秒发送 keep-alive 心跳帧', { timeout: 40_000 }, async () => {
  const stream = await openSse('/mcp', { token: builtinToken.plaintext });
  try {
    assert.equal(stream.response.status, 200);
    assert.ok(stream.reader, 'SSE 流必须有 reader');
    const buffer = await readUntilSse(stream.reader, ': keep-alive', 32_000);
    assert.match(buffer, /: keep-alive/, '25 秒内必须收到 SSE 心跳帧');
  } finally {
    await closeSse(stream);
  }
});

/* ------------------------- POST 分支与 JSON-RPC ------------------------- */

test('POST Content-Type / 大小 / JSON 解析：415、413、parse_error', async () => {
  const noContentType = await postRpc(null, {
    token: builtinToken.plaintext,
    rawBody: Buffer.from('{}'),
    contentType: null,
  });
  assertRpcError(noContentType, 415, 'unsupported_media_type', '缺 Content-Type', -32700);

  for (const contentType of [
    'text/plain',
    'application/x-www-form-urlencoded',
    'text/event-stream',
  ]) {
    const res = await postRpc(ping(), { token: builtinToken.plaintext, contentType });
    assertRpcError(res, 415, 'unsupported_media_type', `错误 Content-Type ${contentType}`, -32700);
  }

  const jsonCharset = await postRpc(ping(2), {
    token: builtinToken.plaintext,
    contentType: 'application/json; charset=utf-8',
  });
  assert.equal(jsonCharset.status, 200, jsonCharset.text);
  assert.deepEqual(jsonCharset.body.result, {});

  const acceptIgnored = await postRpc(ping(3), {
    token: builtinToken.plaintext,
    headers: { accept: 'text/plain' },
  });
  assert.equal(acceptIgnored.status, 200, acceptIgnored.text);
  assert.deepEqual(acceptIgnored.body.result, {});

  const oversized = await postRpc(null, {
    token: builtinToken.plaintext,
    rawBody: 'x'.repeat(BODY_LIMIT + 1),
  });
  assertRpcError(oversized, 413, 'payload_too_large', '超大 body', -32600);

  const illegalJson = await postRpc(null, { token: builtinToken.plaintext, rawBody: '{' });
  assertRpcError(illegalJson, 200, 'parse_error', '非法 JSON', -32700);

  const emptyBody = await postRpc(null, { token: builtinToken.plaintext, rawBody: '' });
  assertRpcError(emptyBody, 200, 'parse_error', '空 body', -32700);
});

test('JSON-RPC envelope 与通知：batch 400、invalid_request、method_not_found、202', async () => {
  const batch = await postRpc([{ jsonrpc: '2.0', id: 1, method: 'ping' }], {
    token: builtinToken.plaintext,
  });
  assertRpcError(batch, 400, 'invalid_request', 'JSON 数组', -32600);

  for (const [label, rawBody] of [
    ['缺少 jsonrpc/method', '{}'],
    ['JSON 标量', '42'],
    ['jsonrpc 非 2.0', JSON.stringify({ jsonrpc: '1.0', id: 1, method: 'ping' })],
    ['method 非字符串', JSON.stringify({ jsonrpc: '2.0', id: 1, method: 5 })],
  ]) {
    const res = await postRpc(null, { token: builtinToken.plaintext, rawBody });
    assertRpcError(res, 200, 'invalid_request', label, -32600);
  }

  const unknownMethod = await postRpc(
    { jsonrpc: '2.0', id: 9, method: 'resources/list' },
    { token: builtinToken.plaintext },
  );
  assertRpcError(unknownMethod, 200, 'method_not_found', '未知 method', -32601);

  const notification = await postRpc(
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { token: builtinToken.plaintext },
  );
  assert.equal(notification.status, 202, notification.text);
  assert.equal(notification.text, '');
  assert.equal(notification.headers['cache-control'], 'no-store');
  assert.equal(notification.headers['content-type'], undefined);
});

/* --------------------------- 判定顺序交叉场景 --------------------------- */

test('判定顺序：路径 → 方法 → 认证 → 绑定 → Content-Type → 大小 → JSON 解析', async () => {
  const badToken = `sdk_${'0'.repeat(8)}_${'0'.repeat(48)}`;

  // 1. 未知 slug 先于认证 → 404。
  const unknownSlug = await postRpc(ping(), {
    token: badToken,
    path: '/mcp/s/no-such-slug',
  });
  assertRpcError(unknownSlug, 404, 'endpoint_not_found', 'C1 路径先于认证', -32004);

  // 2. 方法先于认证 → 405。
  const methodFirst = await inst.request('/mcp', {
    method: 'PUT',
    headers: { authorization: `Bearer ${badToken}` },
    auth: false,
  });
  assert.equal(methodFirst.status, 405, methodFirst.text);
  assert.equal(methodFirst.headers.allow, 'GET, POST');
  assert.equal(methodFirst.body.error.data.error_code, 'method_not_allowed');

  // 3. 认证先于 Content-Type → 401。
  const authFirst = await postRpc(ping(), { token: badToken, contentType: 'text/plain' });
  assertRpcError(authFirst, 401, 'unauthorized', 'C3 认证先于 Content-Type', -32001);

  // 4. 端点绑定先于 Content-Type → 403。
  const bindingFirst = await postRpc(ping(), {
    token: aggregationToken.plaintext,
    path: `/mcp/s/${resource.slug}`,
    contentType: 'text/plain',
  });
  assertRpcError(bindingFirst, 403, 'token_endpoint_mismatch', 'C4 绑定先于 Content-Type', -32003);

  // 5. Content-Type 先于 body 大小 → 415。
  const contentTypeFirst = await postRpc(null, {
    token: builtinToken.plaintext,
    rawBody: 'x'.repeat(BODY_LIMIT + 1),
    contentType: 'text/plain',
  });
  assertRpcError(
    contentTypeFirst,
    415,
    'unsupported_media_type',
    'C5 Content-Type 先于大小',
    -32700,
  );

  // 6. 大小先于 JSON 解析 → 413。
  const sizeFirst = await postRpc(null, {
    token: builtinToken.plaintext,
    rawBody: 'x'.repeat(BODY_LIMIT + 1),
  });
  assertRpcError(sizeFirst, 413, 'payload_too_large', 'C6 大小先于 JSON 解析', -32600);

  // 7. 合法大小才进入 JSON 解析 → 200 parse_error。
  const parseFirst = await postRpc(null, { token: builtinToken.plaintext, rawBody: '{' });
  assertRpcError(parseFirst, 200, 'parse_error', 'C7 合法大小到 JSON 解析', -32700);
});

/* -------------------------- 内置工具成功路径 -------------------------- */

function builtinToolCall(id: number, name: string) {
  return {
    jsonrpc: '2.0',
    id,
    method: 'tools/call',
    params: { name, arguments: {} },
  };
}

test('内置 JSON-RPC 成功：initialize/ping/tools/list/tools/call', async () => {
  const initialized = await postRpc(
    { jsonrpc: '2.0', id: 10, method: 'initialize' },
    { token: builtinToken.plaintext },
  );
  assert.equal(initialized.status, 200, initialized.text);
  assert.equal(initialized.body.result.protocolVersion, '2025-06-18');
  assert.equal(initialized.body.result.capabilities.tools.listChanged, true);
  assert.equal(initialized.body.result.serverInfo.name, 'subdeck');
  assert.equal(initialized.body.result.serverInfo.version, packageVersion);

  const pinged = await postRpc(ping(11), { token: builtinToken.plaintext });
  assert.equal(pinged.status, 200, pinged.text);
  assert.deepEqual(pinged.body.result, {});

  const listed = await postRpc(
    { jsonrpc: '2.0', id: 12, method: 'tools/list' },
    { token: builtinToken.plaintext },
  );
  assert.equal(listed.status, 200, listed.text);
  assertJsonHeaders(listed, 'tools/list');
  const tools = listed.body.result.tools;
  assert.ok(Array.isArray(tools) && tools.length > 0, listed.text);
  assert.equal(new Set(tools.map((tool) => tool.name)).size, tools.length);
  assert.equal(
    tools.some((tool) => tool.name.startsWith('propose_')),
    false,
  );
  assert.ok(tools.some((tool) => tool.name === 'list_resources'));
  for (const tool of tools) {
    assert.equal(tool.inputSchema?.type, 'object', tool.name);
  }

  const called = await postRpc(builtinToolCall(13, 'list_resources'), {
    token: builtinToken.plaintext,
  });
  assert.equal(called.status, 200, called.text);
  assertJsonHeaders(called, 'tools/call');
  assert.equal(called.body.result.isError, false, called.text);
  assert.equal(JSON.parse(called.body.result.content[0].text).ok, true);
  assert.equal(called.body.result.structuredContent.ok, true);

  const missingName = await postRpc(
    { jsonrpc: '2.0', id: 14, method: 'tools/call', params: { arguments: {} } },
    { token: builtinToken.plaintext },
  );
  assertRpcError(missingName, 200, 'invalid_arguments', 'tools/call 缺 name', -32602);

  const unknownTool = await postRpc(builtinToolCall(15, 'not_exists'), {
    token: builtinToken.plaintext,
  });
  assertRpcError(unknownTool, 200, 'tool_not_found', '未知内置工具', -32602);
});

test('Token 限流：429 rate_limited + Retry-After', async () => {
  const limited = await createToken('resource', 0, { name: '限流 Token', rateLimit: 1 });
  const firstCall = await postRpc(builtinToolCall(16, 'list_resources'), {
    token: limited.plaintext,
  });
  assert.equal(firstCall.status, 200, firstCall.text);
  assert.equal(firstCall.body.result.isError, false);
  const secondCall = await postRpc(builtinToolCall(17, 'list_resources'), {
    token: limited.plaintext,
  });
  assertRpcError(secondCall, 429, 'rate_limited', 'Token 限流', -32000);
  assert.ok(Number(secondCall.headers['retry-after']) >= 1, secondCall.text);
  assert.ok(Number(secondCall.body.error.data.retry_after) >= 1, secondCall.text);
});

/* --------------------------- Token 生命周期 --------------------------- */

test('Token 创建与列表掩码：明文只出现一次，列表仅 12 位前缀，无明文/哈希', async () => {
  const created = await createToken('resource', 0, { name: '生命周期 Token' });

  const listed = await inst.request('/api/v1/mcp/servers/0/tokens');
  assert.equal(listed.status, 200, listed.text);
  assertJsonHeaders(listed, 'Token 列表');
  const item = listed.body.data.find((entry) => entry.id === created.item.id);
  assert.ok(item, '列表必须包含新建 Token');
  assert.equal(item.tokenPrefix.length, 12);
  assert.equal(item.prefix, item.tokenPrefix);
  assert.equal(item.token, undefined);
  assert.equal(item.plaintext, undefined);
  assert.equal(item.tokenHash, undefined);
  assert.equal(item.token_hash, undefined);
  assert.equal(JSON.stringify(item).includes(created.plaintext), false);
  assert.equal(listed.text.includes(created.plaintext), false, '列表不得出现明文 Token');
  assert.equal(listed.text.includes('token_hash'), false);
  assert.equal(/"[0-9a-f]{64}"/.test(listed.text), false, '列表不得出现 Token 哈希');
});

test('Token 轮换：旧 Token 401、新 Token 200，有效期不顺延', async () => {
  const created = await createToken('resource', 0, { name: '轮换 Token' });
  const rotated = await inst.request(`/api/v1/mcp/tokens/${created.item.id}/actions/rotate`, {
    method: 'POST',
  });
  assert.equal(rotated.status, 200, rotated.text);
  assert.match(rotated.body.data.plaintext, TOKEN_RE);
  assert.notEqual(rotated.body.data.plaintext, created.plaintext);
  assert.equal(rotated.body.data.previousPrefix, created.item.tokenPrefix);
  assert.equal(rotated.body.data.item.tokenPrefix, rotated.body.data.plaintext.slice(0, 12));
  assert.equal(rotated.body.data.item.expiresAt, created.item.expiresAt, '轮换不顺延有效期');

  const oldCall = await postRpc(ping(), { token: created.plaintext });
  assertRpcError(oldCall, 401, 'unauthorized', '轮换后旧 Token', -32001);
  const newCall = await postRpc(ping(), { token: rotated.body.data.plaintext });
  assert.equal(newCall.status, 200, newCall.text);
});

test('Token 吊销：撤销后 401，已撤销 Token 不可轮换', async () => {
  const created = await createToken('resource', 0, { name: '吊销 Token' });
  const revoked = await inst.request(`/api/v1/mcp/tokens/${created.item.id}`, {
    method: 'DELETE',
  });
  assert.equal(revoked.status, 204, revoked.text);
  const afterRevoke = await inst.request('/api/v1/mcp/servers/0/tokens');
  const revokedItem = afterRevoke.body.data.find((entry) => entry.id === created.item.id);
  assert.ok(revokedItem, '列表必须包含已吊销 Token');
  assert.equal(revokedItem.status, 'revoked');
  assert.equal(revokedItem.enabled, false);
  assert.ok(revokedItem.revokedAt);
  const revokedCall = await postRpc(ping(), { token: created.plaintext });
  assertRpcError(revokedCall, 401, 'unauthorized', '吊销后 Token', -32001);

  const rotateRevoked = await inst.request(`/api/v1/mcp/tokens/${created.item.id}/actions/rotate`, {
    method: 'POST',
  });
  assert.equal(rotateRevoked.status, 400, rotateRevoked.text);
  assert.equal(rotateRevoked.body.error.code, 'token_revoked');
});

test('DELETE /api/v1/mcp/tokens/:id 吊销且幂等', async () => {
  const created = await createToken('resource', 0, { name: 'DELETE 幂等 Token' });
  const deleted = await inst.request(`/api/v1/mcp/tokens/${created.item.id}`, {
    method: 'DELETE',
  });
  assert.equal(deleted.status, 204, deleted.text);
  const deletedCall = await postRpc(ping(), { token: created.plaintext });
  assertRpcError(deletedCall, 401, 'unauthorized', 'DELETE 吊销后 Token', -32001);

  const reRevoke = await inst.request(`/api/v1/mcp/tokens/${created.item.id}`, {
    method: 'DELETE',
  });
  assert.equal(reRevoke.status, 204, reRevoke.text);
  const listed = await inst.request('/api/v1/mcp/servers/0/tokens');
  const item = listed.body.data.find((entry) => entry.id === created.item.id);
  assert.ok(item, '列表必须包含重复吊销的 Token');
  assert.equal(item.status, 'revoked', '重复吊销必须幂等');
});

test('过期 Token：401 unauthorized，列表状态 expired', async () => {
  const expiring = await createToken('resource', 0, { name: '过期 Token' });
  forceTokenExpired(expiring.item.id);

  const expiredCall = await postRpc(ping(), { token: expiring.plaintext });
  assertRpcError(expiredCall, 401, 'unauthorized', '过期 Token', -32001);
  assert.equal(expiredCall.headers['www-authenticate'], 'Bearer');

  const listed = await inst.request('/api/v1/mcp/servers/0/tokens');
  assert.equal(listed.body.data.find((entry) => entry.id === expiring.item.id)?.status, 'expired');
});
