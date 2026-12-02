import assert from 'node:assert/strict';
import dns from 'node:dns';
import dnsPromises from 'node:dns/promises';
import { syncBuiltinESMExports } from 'node:module';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { closeWorld } from './helpers/s420-mcp-world.js';
import { startSyntheticInstance } from './helpers/p2cd-instance.js';

/*
 * S4-20 C1 矩阵③：MCP endpoint 路由矩阵（handleMcpEndpoint）。
 *
 * - synthetic 实例（preload:false，TRUST_PROXY=127.0.0.1 → X-Forwarded-For 可变造 IP）
 *   + 回环 mock 上游 + queryReadOnly 查 audit_logs；
 * - 覆盖：/mcp 别名、/mcp/s/、/mcp/g/、404/405/401(audit+WWW-Authenticate)/绑定 403/
 *   启停 403/GET SSE（写头/endpoint 事件/注册广播/25s 心跳/close 反注册可观测面）/
 *   POST 415/413×2/-32700@HTTP200/批 400/202/-32601/initialize/ping/tools/list 分页/
 *   tools/call/限流顺序 ip→endpoint→token→tool（网络工具 30/min）/工具开关四级/
 *   截断 20000/64000（64000 经根导出 handleMcpEndpoint 在本进程内以桩 fetch 验证）；
 * - 全部临时 DATA_DIR + 回环，零真实外呼；失败断言不输出 token 明文。
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packageVersion = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;

const { handleMcpEndpoint } = await import('../src/mcp-gateway.js');
const { createMcpToken } = await import('../src/mcp-tokens.js');
const { db } = await import('../src/db.js');

let instance = null;
let mock = null;
const auditMarkers = [];

test.before(async () => {
  mock = await startMockUpstream();
  instance = await startSyntheticInstance({ preload: false });
  await instance.login();
});

test.after(async () => {
  if (instance) await instance.dispose();
  if (mock) await mock.close();
  try {
    db.close();
  } catch {
    /* already closed */
  }
  await closeWorld();
});

/* ------------------------------ mock 上游 ------------------------------ */

const SIX_TOOLS = ['echo', 'sum', 'info', 'alpha', 'beta', 'gamma'];

async function startMockUpstream() {
  const server = http.createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      let message;
      try {
        message = JSON.parse(body);
      } catch {
        message = null;
      }
      const headers = { 'content-type': 'application/json', 'mcp-session-id': 's420-mock-sess' };
      if (!message || message.id === undefined) {
        res.writeHead(202, headers).end();
        return;
      }
      let result = {};
      if (message.method === 'initialize') {
        result = {
          protocolVersion: '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 's420-routes-mock', version: '1.0.0' },
        };
      } else if (message.method === 'tools/list') {
        const names = req.url.startsWith('/mcp150')
          ? Array.from({ length: 150 }, (_, index) => `tool-${String(index + 1).padStart(4, '0')}`)
          : SIX_TOOLS;
        result = {
          tools: names.map((name) => ({
            name,
            description: name,
            inputSchema: { type: 'object', properties: {} },
          })),
        };
      } else if (message.method === 'tools/call') {
        result = { content: [{ type: 'text', text: `called:${message.params?.name}` }] };
      }
      res.writeHead(200, headers).end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

/* ------------------------------ 实例封装 ------------------------------ */

async function api(pathname, options = {}) {
  return instance.request(pathname, options);
}

async function rpc(payload, { token, pathName = '/mcp', headers = {}, method = 'POST' } = {}) {
  const response = await fetch(`${instance.baseUrl}${pathName}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body:
      method === 'GET' || method === 'DELETE'
        ? undefined
        : typeof payload === 'string'
          ? payload
          : JSON.stringify(payload),
  });
  const text = await response.text();
  let json;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { response, text, json };
}

function toolCall(name, args = {}, id = 1) {
  return { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } };
}

async function createResource(body) {
  const result = await api('/api/mcp/servers', { method: 'POST', body });
  assert.equal(result.status, 201, result.text);
  return result.body.server;
}

async function enableResourceTools(id) {
  const config = await api(`/api/mcp/servers/${id}/tools`);
  assert.equal(config.status, 200, config.text);
  const tools = Object.fromEntries(config.body.tools.map((tool) => [tool.name, true]));
  const saved = await api(`/api/mcp/servers/${id}/tools`, { method: 'PUT', body: { tools } });
  assert.equal(saved.status, 200, saved.text);
  return config.body;
}

async function createToken(endpointType, id, body = {}) {
  const pathName =
    endpointType === 'aggregation'
      ? `/api/mcp/aggregations/${id}/tokens`
      : `/api/mcp/servers/${id}/tokens`;
  const result = await api(pathName, {
    method: 'POST',
    body: {
      name: `s420-${endpointType}-${id}-${Date.now()}-${auditMarkers.length}`,
      profile: 'full',
      rateLimit: 600,
      ...body,
    },
  });
  assert.equal(result.status, 201, result.text);
  auditMarkers.push(result.body.item.id);
  return result.body;
}

async function createDirectResource(name, urlPath = '/mcp', extra = {}) {
  const server = await createResource({
    name,
    transport: 'http',
    url: `${mock.url}${urlPath}`,
    allowPrivate: true,
    directEnabled: true,
    timeout: 10,
    ...extra,
  });
  await enableResourceTools(server.id);
  return server;
}

/** 查询本实例 audit_logs（detail 是 JSON 文本）。 */
async function auditRows(action, { limit = 200 } = {}) {
  return instance.query.all(
    `SELECT id, action, detail, username, ip FROM audit_logs WHERE action = ? ORDER BY id DESC LIMIT ?`,
    [action, limit],
  );
}

function parseDetail(row) {
  try {
    return JSON.parse(row.detail);
  } catch {
    return {};
  }
}

/* ------------------------------ 路由与守卫 ------------------------------ */

test('路由与 404：/mcp 别名、/mcp/s/、/mcp/g/ 可达；未知路径 404 endpoint_not_found', async () => {
  const created = await createToken('resource', 0, { profile: 'readonly' });
  const ping = { jsonrpc: '2.0', id: 1, method: 'ping' };
  const alias = await rpc(ping, { token: created.token });
  assert.equal(alias.response.status, 200, alias.text);
  assert.deepEqual(alias.json.result, {});
  const wrongPaths = ['/mcp/nope', '/mcp/x', '/mcp/s/a/b', '/mcp/g/a/b', '/mcp/s/unknown-s420'];
  for (const pathName of wrongPaths) {
    const outcome = await rpc(ping, { token: created.token, pathName });
    assert.equal(outcome.response.status, 404, pathName);
    assert.equal(outcome.json.error.code, -32004);
    assert.equal(outcome.json.error.data.error_code, 'endpoint_not_found');
  }
  assert.equal(
    (await rpc(ping, { token: created.token, pathName: '/mcp/nope' })).text,
    '{"jsonrpc":"2.0","error":{"code":-32004,"message":"Endpoint not found","data":{"error_code":"endpoint_not_found"}}}',
    '404 响应体必须锁定 rpcError 载荷键序',
  );
});

test('方法守卫 405：PUT/DELETE 返回 Allow: GET, POST + method_not_allowed', async () => {
  const created = await createToken('resource', 0, { profile: 'readonly' });
  for (const method of ['PUT', 'DELETE']) {
    const outcome = await rpc(null, { token: created.token, method, headers: {} });
    assert.equal(outcome.response.status, 405, method);
    assert.equal(outcome.response.headers.get('allow'), 'GET, POST');
    assert.equal(outcome.json.error.data.error_code, 'method_not_allowed');
    assert.equal(outcome.json.error.code, -32600);
  }
  assert.equal(
    (await rpc(null, { token: created.token, method: 'PUT', headers: {} })).text,
    '{"jsonrpc":"2.0","error":{"code":-32600,"message":"Method Not Allowed","data":{"error_code":"method_not_allowed"}}}',
  );
});

test('鉴权 401：无/错/query token → 401 + WWW-Authenticate + mcp.denied 审计（token 空）', async () => {
  const before = (await auditRows('mcp.denied')).map((row) => row.id);
  const missing = await rpc({ jsonrpc: '2.0', id: 1, method: 'ping' });
  assert.equal(missing.response.status, 401, missing.text);
  assert.equal(missing.response.headers.get('www-authenticate'), 'Bearer');
  assert.equal(missing.json.error.code, -32001);
  assert.equal(missing.json.error.data.error_code, 'unauthorized');
  assert.equal(
    missing.text,
    '{"jsonrpc":"2.0","error":{"code":-32001,"message":"Unauthorized","data":{"error_code":"unauthorized"}}}',
    '401 响应体必须锁定 rpcError 载荷键序',
  );

  // 新格式错值（长度合法但无对应 hash）与旧 sdk_ 错值都必须 401。
  for (const wrongToken of [`sk-${'A'.repeat(48)}`, 'sdk_wrong_token']) {
    const wrong = await rpc({ jsonrpc: '2.0', id: 1, method: 'ping' }, { token: wrongToken });
    assert.equal(wrong.response.status, 401);
    assert.equal(wrong.response.headers.get('www-authenticate'), 'Bearer');
  }

  const queryToken = await fetch(`${instance.baseUrl}/mcp?token=s420-query-token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
  });
  assert.equal(queryToken.status, 401);

  const rows = (await auditRows('mcp.denied')).filter((row) => !before.includes(row.id));
  assert.ok(rows.length >= 3, '应有 mcp.denied 审计');
  for (const row of rows) {
    const detail = parseDetail(row);
    assert.equal(detail.token, '', '401 审计 token 必须为空');
    assert.equal(detail.tokenId, 0);
    assert.equal(detail.reason, 'unauthorized');
    assert.equal(detail.method, 'POST');
    assert.equal(detail.endpointType, 'resource');
    assert.equal(detail.endpointId, 0);
  }
});

test('绑定 403：token 与端点不匹配 → token_endpoint_mismatch + 审计', async () => {
  const server = await createDirectResource('S420 绑定资源');
  const created = await createToken('resource', 0, { profile: 'readonly' });
  const before = (await auditRows('mcp.denied')).map((row) => row.id);
  const outcome = await rpc(
    { jsonrpc: '2.0', id: 1, method: 'ping' },
    {
      token: created.token,
      pathName: `/mcp/s/${server.slug}`,
    },
  );
  assert.equal(outcome.response.status, 403, outcome.text);
  assert.equal(outcome.json.error.code, -32003);
  assert.equal(outcome.json.error.data.error_code, 'token_endpoint_mismatch');
  const rows = (await auditRows('mcp.denied')).filter((row) => !before.includes(row.id));
  assert.ok(rows.length >= 1, '应有 mcp.denied 审计');
  const detail = parseDetail(rows[0]);
  assert.equal(detail.reason, 'token_endpoint_mismatch');
  assert.equal(detail.endpointSlug, server.slug);
  assert.equal(detail.tokenId, created.item.id);
});

test('启停 403：内置 server_disabled / 资源 direct 关闭 endpoint_disabled / 聚合停用 endpoint_disabled', async () => {
  const builtinToken = await createToken('resource', 0, { profile: 'readonly' });
  const disabled = await api('/api/mcp/servers/0', { method: 'PUT', body: { enabled: false } });
  assert.equal(disabled.status, 200, disabled.text);
  try {
    const outcome = await rpc(
      { jsonrpc: '2.0', id: 1, method: 'ping' },
      { token: builtinToken.token },
    );
    assert.equal(outcome.response.status, 403, outcome.text);
    assert.equal(outcome.json.error.data.error_code, 'server_disabled');
    assert.equal(outcome.json.error.message, 'Server disabled');
    assert.equal(outcome.json.error.code, -32003);
  } finally {
    await api('/api/mcp/servers/0', { method: 'PUT', body: { enabled: true } });
  }

  const server = await createDirectResource('S420 启停资源');
  const tokenInfo = await createToken('resource', server.id);
  const off = await api(`/api/mcp/servers/${server.id}`, {
    method: 'PUT',
    body: { directEnabled: false },
  });
  assert.equal(off.status, 200, off.text);
  const resourceDenied = await rpc(
    { jsonrpc: '2.0', id: 1, method: 'ping' },
    {
      token: tokenInfo.token,
      pathName: `/mcp/s/${server.slug}`,
    },
  );
  assert.equal(resourceDenied.response.status, 403, resourceDenied.text);
  assert.equal(resourceDenied.json.error.data.error_code, 'endpoint_disabled');
  assert.equal(resourceDenied.json.error.message, 'Endpoint disabled');
  await api(`/api/mcp/servers/${server.id}`, { method: 'PUT', body: { directEnabled: true } });

  const created = await api('/api/mcp/aggregations', {
    method: 'POST',
    body: { name: 'S420 启停聚合', slug: 's420-agg-disabled' },
  });
  assert.equal(created.status, 201, created.text);
  const aggregation = created.body.aggregation;
  const aggToken = await createToken('aggregation', aggregation.id);
  const aggOff = await api(`/api/mcp/aggregations/${aggregation.id}`, {
    method: 'PUT',
    body: { name: 'S420 启停聚合', enabled: false },
  });
  assert.equal(aggOff.status, 200, aggOff.text);
  const aggDenied = await rpc(
    { jsonrpc: '2.0', id: 1, method: 'ping' },
    {
      token: aggToken.token,
      pathName: `/mcp/g/${aggregation.slug}`,
    },
  );
  assert.equal(aggDenied.response.status, 403, aggDenied.text);
  assert.equal(aggDenied.json.error.data.error_code, 'endpoint_disabled');
  assert.equal(aggDenied.json.error.message, 'Endpoint disabled');
});

/* ------------------------------ POST 守卫矩阵 ------------------------------ */

test('POST 守卫：415 / 声明 413 / 流式 413 / 坏 JSON -32700@HTTP200 / 批 400', async () => {
  const created = await createToken('resource', 0, { profile: 'readonly' });
  const token = created.token;

  const wrongType = await rpc(
    { jsonrpc: '2.0', id: 1, method: 'ping' },
    {
      token,
      headers: { 'content-type': 'text/plain' },
    },
  );
  assert.equal(wrongType.response.status, 415, wrongType.text);
  assert.equal(wrongType.json.error.data.error_code, 'unsupported_media_type');
  assert.equal(wrongType.json.error.code, -32700);

  const declared = await rpc(
    JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', pad: 'x'.repeat(1024 * 1024 + 10) }),
    { token },
  );
  assert.equal(declared.response.status, 413, declared.text);
  assert.equal(declared.json.error.data.error_code, 'payload_too_large');

  const chunked = await new Promise((resolve, reject) => {
    const request = http.request(
      `${instance.baseUrl}/mcp`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      },
      (response) => {
        let text = '';
        response.setEncoding('utf8');
        response.on('data', (chunk) => {
          text += chunk;
        });
        response.on('end', () => resolve({ status: response.statusCode, text }));
      },
    );
    request.on('error', reject);
    const chunk = 'x'.repeat(64 * 1024);
    for (let index = 0; index < 17; index += 1) request.write(chunk);
    request.end();
  });
  assert.equal(chunked.status, 413, chunked.text);
  assert.ok(chunked.text.includes('payload_too_large'), chunked.text.slice(0, 200));

  const parseError = await rpc('{', { token });
  assert.equal(parseError.response.status, 200, '坏 JSON 必须回 HTTP 200');
  assert.equal(parseError.json.error.data.error_code, 'parse_error');
  assert.equal(parseError.json.error.code, -32700);

  const batch = await rpc([{ jsonrpc: '2.0', id: 1, method: 'ping' }], { token });
  assert.equal(batch.response.status, 400, batch.text);
  assert.equal(batch.json.error.data.error_code, 'invalid_request');
  assert.equal(batch.json.error.code, -32600);
});

test('notification 202 空 body + Cache-Control；未知方法 -32601；ping/initialize 形状', async () => {
  const created = await createToken('resource', 0, { profile: 'readonly' });
  const token = created.token;

  const notification = await rpc(
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { token },
  );
  assert.equal(notification.response.status, 202);
  assert.equal(notification.text, '');
  assert.equal(notification.response.headers.get('cache-control'), 'no-store');

  const unknown = await rpc({ jsonrpc: '2.0', id: 5, method: 'resources/list' }, { token });
  assert.equal(unknown.response.status, 200, unknown.text);
  assert.equal(unknown.json.error.code, -32601);
  assert.equal(unknown.json.error.data.error_code, 'method_not_found');

  const initialized = await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize' }, { token });
  assert.equal(initialized.response.status, 200, initialized.text);
  assert.equal(
    initialized.text,
    `{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18","capabilities":{"tools":{"listChanged":true}},"serverInfo":{"name":"subdeck","version":"${packageVersion}"}}}`,
    'initializeResult 键序必须锁定',
  );
  const ping = await rpc({ jsonrpc: '2.0', id: 2, method: 'ping' }, { token });
  assert.deepEqual(ping.json.result, {});
});

test('tools/list 分页：100/页、nextCursor base64url 偏移、非法 cursor -32602', async () => {
  const server = await createDirectResource('S420 分页资源', '/mcp150');
  const tokenInfo = await createToken('resource', server.id);
  const pathName = `/mcp/s/${server.slug}`;
  const first = await rpc(
    { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    { token: tokenInfo.token, pathName },
  );
  assert.equal(first.response.status, 200, first.text);
  assert.equal(first.json.result.tools.length, 100);
  assert.equal(first.json.result.tools[0].name, 'tool-0001');
  assert.ok(first.json.result.nextCursor);
  assert.equal(
    first.json.result.nextCursor,
    Buffer.from('100').toString('base64url'),
    'nextCursor 必须是 base64url 偏移',
  );
  const second = await rpc(
    {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list',
      params: { cursor: first.json.result.nextCursor },
    },
    { token: tokenInfo.token, pathName },
  );
  assert.equal(second.json.result.tools.length, 50);
  assert.equal(second.json.result.tools[0].name, 'tool-0101');
  assert.equal(second.json.result.nextCursor, undefined);

  for (const raw of ['bad', '9999', '-1']) {
    const invalid = await rpc(
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/list',
        params: { cursor: Buffer.from(raw).toString('base64url') },
      },
      { token: tokenInfo.token, pathName },
    );
    assert.equal(invalid.json.error.code, -32602, raw);
    assert.equal(invalid.json.error.data.error_code, 'invalid_cursor');
  }
});

test('serverInfo.name 按端点：内置 subdeck / 资源 subdeck-s-<slug> / 聚合 subdeck-g-<slug>', async () => {
  const server = await createDirectResource('S420 名称资源');
  const resourceToken = await createToken('resource', server.id);
  const initialized = await rpc(
    { jsonrpc: '2.0', id: 1, method: 'initialize' },
    {
      token: resourceToken.token,
      pathName: `/mcp/s/${server.slug}`,
    },
  );
  assert.equal(initialized.json.result.serverInfo.name, `subdeck-s-${server.slug}`);

  const created = await api('/api/mcp/aggregations', {
    method: 'POST',
    body: { name: 'S420 名称聚合', slug: 's420-agg-name' },
  });
  const aggregation = created.body.aggregation;
  const aggToken = await createToken('aggregation', aggregation.id);
  const aggInit = await rpc(
    { jsonrpc: '2.0', id: 1, method: 'initialize' },
    {
      token: aggToken.token,
      pathName: `/mcp/g/${aggregation.slug}`,
    },
  );
  assert.equal(aggInit.json.result.serverInfo.name, `subdeck-g-${aggregation.slug}`);
});

/* ------------------------------ GET SSE ------------------------------ */

/*
 * 无损 SSE 读取器：后台持续 read（不做 read/timeout 竞速——竞速会遗留孤儿 read，
 * 静默吞掉后续 chunk）；readUntil 只轮询缓冲区。
 */
function streamReader(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let stopped = false;
  const pump = (async () => {
    while (!stopped) {
      const { done, value } = await reader.read();
      if (value) buffer += decoder.decode(value, { stream: true });
      if (done) break;
    }
  })();
  pump.catch(() => null);
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  return {
    async readUntil(needle, timeoutMs) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (buffer.includes(needle)) return buffer;
        await sleep(50);
      }
      return buffer;
    },
    async pump(durationMs) {
      const deadline = Date.now() + durationMs;
      while (Date.now() < deadline) await sleep(50);
    },
    get text() {
      return buffer;
    },
    async close() {
      stopped = true;
      try {
        await reader.cancel();
      } catch {
        /* ignore */
      }
    },
  };
}

function countNeedle(text, needle) {
  return text.split(needle).length - 1;
}

test('GET SSE：写头、endpoint 事件、注册广播、close 后其余流正常、25s 心跳', async () => {
  const tokenA = await createToken('resource', 0, { profile: 'readonly' });
  const tokenB = await createToken('resource', 0, { profile: 'readonly' });
  const streamA = await fetch(`${instance.baseUrl}/mcp`, {
    headers: { authorization: `Bearer ${tokenA.token}` },
  });
  const streamB = await fetch(`${instance.baseUrl}/mcp`, {
    headers: { authorization: `Bearer ${tokenB.token}` },
  });
  assert.equal(streamA.status, 200);
  assert.equal(streamA.headers.get('content-type'), 'text/event-stream; charset=utf-8');
  assert.equal(streamA.headers.get('cache-control'), 'no-store');
  assert.equal(streamA.headers.get('x-accel-buffering'), 'no');
  const readerA = streamReader(streamA);
  const readerB = streamReader(streamB);
  try {
    await readerA.readUntil('event: endpoint', 5000);
    assert.ok(readerA.text.includes('data: /mcp'), 'endpoint 事件应携带路径');
    await readerB.readUntil('event: endpoint', 5000);

    const toggled = await api('/api/mcp/servers/0/tools', {
      method: 'PUT',
      body: { tools: { list_resources: false } },
    });
    assert.equal(toggled.status, 200, toggled.text);
    await readerA.readUntil('notifications/tools/list_changed', 5000);
    await readerB.readUntil('notifications/tools/list_changed', 5000);
    await api('/api/mcp/tools/reset', { method: 'POST' });

    // close 反注册的可观测面：A 关闭后再广播，B 仍恰好收到一次。
    await readerB.pump(300);
    const beforeCount = countNeedle(readerB.text, 'notifications/tools/list_changed');
    await readerA.close();
    await new Promise((resolve) => setTimeout(resolve, 150));
    const toggledAgain = await api('/api/mcp/servers/0/tools', {
      method: 'PUT',
      body: { tools: { list_resources: false } },
    });
    assert.equal(toggledAgain.status, 200, toggledAgain.text);
    await readerB.pump(600);
    const afterCount = countNeedle(readerB.text, 'notifications/tools/list_changed');
    assert.equal(afterCount - beforeCount, 1, '广播必须只到达注册中的流一次');
    await api('/api/mcp/tools/reset', { method: 'POST' });

    // 25s 心跳：保持连接等待注释帧（单用例一次，接受 ~26s 成本）。
    const heartbeat = await readerB.readUntil(': keep-alive', 32_000);
    assert.ok(heartbeat.includes(': keep-alive'), '连接保持 25s 以上必须收到心跳注释帧');
  } finally {
    await readerA.close();
    await readerB.close();
    await api('/api/mcp/tools/reset', { method: 'POST' }).catch(() => null);
  }
});

/* ------------------------------ 限流矩阵 ------------------------------ */

async function callWithIp(token, pathName, name, xff, args = {}) {
  return rpc(toolCall(name, args), {
    token,
    pathName,
    headers: { 'x-forwarded-for': xff },
  });
}

/** 从固定 XFF IP 连发 count 次成功调用（工具轮换），全部断言 200。 */
async function burstOk(token, pathName, xff, count, label) {
  const rotation = SIX_TOOLS;
  for (let index = 0; index < count; index += 1) {
    const outcome = await callWithIp(token, pathName, rotation[index % rotation.length], xff);
    assert.equal(outcome.response.status, 200, `${label} 第 ${index + 1} 次应放行`);
  }
}

async function rateLimitedIds() {
  return (await auditRows('mcp.rate_limited', { limit: 500 })).map((row) => row.id);
}

/** 429 的 scope 只落在 mcp.rate_limited 审计 detail（响应体只有 retry_after）。 */
async function assertRateLimited(outcome, scope, beforeIds = []) {
  assert.equal(outcome.response.status, 429, outcome.text);
  assert.equal(outcome.json.error.data.error_code, 'rate_limited', outcome.text);
  assert.ok(Number(outcome.response.headers.get('retry-after')) >= 1);
  const rows = (await auditRows('mcp.rate_limited', { limit: 500 })).filter(
    (row) => !beforeIds.includes(row.id),
  );
  assert.ok(rows.length >= 1, '限流应写 mcp.rate_limited 审计');
  const scopes = rows.map((row) => parseDetail(row).scope);
  assert.ok(scopes.includes(scope), `审计 scope 应包含 ${scope}（实际：${scopes.join(',')}）`);
  return rows.map((row) => row.id);
}

test('网络工具限流 30/min：fetch_url 第 31 次 429 scope=tool', async () => {
  const created = await createToken('resource', 0, { profile: 'builder', rateLimit: 600 });
  const xff = '10.42.0.30';
  const args = { url: 'http://127.0.0.1:1/s420-blocked' };
  const before = await rateLimitedIds();
  let last;
  for (let index = 0; index < 31; index += 1) {
    last = await callWithIp(created.token, '/mcp', 'fetch_url', xff, args);
    if (index < 30) {
      assert.equal(
        last.response.status,
        200,
        `第 ${index + 1} 次应放行：${last.text.slice(0, 160)}`,
      );
    }
  }
  await assertRateLimited(last, 'tool', before);
});

test('限流顺序 token 先于 tool：两桶皆满时观察 scope=token', async () => {
  const server = await createDirectResource('S420 限流顺序');
  const pathName = `/mcp/s/${server.slug}`;
  const tokenA = await createToken('resource', server.id, { rateLimit: 600 });
  const tokenB = await createToken('resource', server.id, { rateLimit: 1 });
  const xff = '10.42.0.31';
  for (let index = 0; index < 60; index += 1) {
    const outcome = await callWithIp(tokenA.token, pathName, 'echo', xff);
    assert.equal(outcome.response.status, 200, `第 ${index + 1} 次应放行`);
  }
  // tokenB 第 1 次：token 桶 1/1 放行，tool 桶 61 > 60 → scope=tool。
  let before = await rateLimitedIds();
  const toolScope = await callWithIp(tokenB.token, pathName, 'echo', xff);
  const seen = await assertRateLimited(toolScope, 'tool', before);
  // tokenB 第 2 次：token 桶与 tool 桶皆满 → 观察 scope=token，证明 token 检查在前。
  before = before.concat(seen);
  const tokenScope = await callWithIp(tokenB.token, pathName, 'echo', xff);
  await assertRateLimited(tokenScope, 'token', before);
});

test('限流 ip 120/min：第 121 次 429 scope=ip', async () => {
  const server = await createDirectResource('S420 限流 ip');
  const pathName = `/mcp/s/${server.slug}`;
  const tokenInfo = await createToken('resource', server.id, { rateLimit: 600 });
  const xff = '10.42.0.121';
  const rotation = ['echo', 'sum', 'info'];
  const before = await rateLimitedIds();
  let last;
  for (let index = 0; index < 121; index += 1) {
    last = await callWithIp(tokenInfo.token, pathName, rotation[index % 3], xff);
    if (index < 120) {
      assert.equal(last.response.status, 200, `第 ${index + 1} 次应放行`);
    }
  }
  await assertRateLimited(last, 'ip', before);
});

test('限流 endpoint 300/min 与顺序 ip→endpoint→token', async () => {
  const server = await createDirectResource('S420 限流 endpoint');
  const pathName = `/mcp/s/${server.slug}`;
  const mainToken = await createToken('resource', server.id, { rateLimit: 600 });
  const tinyToken = await createToken('resource', server.id, { rateLimit: 1 });
  const rotation = SIX_TOOLS;

  // 阶段 1：IP-A 打满 120（6 工具轮换，各 20）。
  await burstOk(mainToken.token, pathName, '10.43.0.1', 120, '阶段1');
  // 阶段 2：小限流 token 成功一次（其 token 桶 1/1 打满）。
  const warm = await callWithIp(tinyToken.token, pathName, rotation[0], '10.43.0.9');
  assert.equal(warm.response.status, 200, warm.text);
  // 阶段 3：IP-B/C/D 共 179 次，endpoint 桶恰好到 300。
  await burstOk(mainToken.token, pathName, '10.43.0.2', 60, '阶段3-B');
  await burstOk(mainToken.token, pathName, '10.43.0.3', 60, '阶段3-C');
  await burstOk(mainToken.token, pathName, '10.43.0.4', 59, '阶段3-D');
  const before = await rateLimitedIds();
  // 观察 (i)：新 IP 请求 → endpoint 301 > 300 → scope=endpoint（token/tool 均未满）。
  const endpointScope = await callWithIp(mainToken.token, pathName, rotation[1], '10.43.0.5');
  const seen = await assertRateLimited(endpointScope, 'endpoint', before);
  // 观察 (ii)：IP-A（ip 满）+ endpoint 满 → scope=ip，证明 ip 检查先于 endpoint。
  const ipScope = await callWithIp(mainToken.token, pathName, rotation[2], '10.43.0.1');
  await assertRateLimited(ipScope, 'ip', before.concat(seen));
  // 观察 (iii)：小 token（token 满）+ endpoint 满 + ip 空 → scope=endpoint，证明 endpoint 先于 token。
  const tokenVsEndpoint = await callWithIp(tinyToken.token, pathName, rotation[3], '10.43.0.6');
  await assertRateLimited(tokenVsEndpoint, 'endpoint', before.concat(seen));
});

/* ------------------------------ 工具开关四级 ------------------------------ */

test('工具开关（资源 pref/token scope/内置 profile）：endpoint_switch / token_scope / profile', async () => {
  const server = await createDirectResource('S420 开关资源');
  const pathName = `/mcp/s/${server.slug}`;
  const tokenInfo = await createToken('resource', server.id);
  const off = await api(`/api/mcp/servers/${server.id}/tools`, {
    method: 'PUT',
    body: { tools: { echo: false, sum: true, info: true, alpha: true, beta: true, gamma: true } },
  });
  assert.equal(off.status, 200, off.text);
  const before = (await auditRows('mcp.denied')).map((row) => row.id);
  const denied = await rpc(toolCall('echo'), { token: tokenInfo.token, pathName });
  assert.equal(denied.response.status, 200, denied.text);
  assert.equal(denied.json.error.data.error_code, 'tool_disabled');
  assert.equal(denied.json.error.data.reason, 'endpoint_switch');
  const resourceDeniedRows = (await auditRows('mcp.denied')).filter(
    (row) => !before.includes(row.id),
  );
  assert.ok(resourceDeniedRows.length >= 1, '资源 pref 拒绝应有审计');
  assert.equal(parseDetail(resourceDeniedRows[0]).reason, 'endpoint_switch');

  const scoped = await createToken('resource', server.id, { toolScope: ['sum'] });
  const scopeDenied = await rpc(toolCall('info'), { token: scoped.token, pathName });
  assert.equal(scopeDenied.json.error.data.error_code, 'tool_disabled');
  assert.equal(scopeDenied.json.error.data.reason, 'token_scope');

  const readonlyToken = await createToken('resource', 0, { profile: 'readonly' });
  const profileDenied = await rpc(toolCall('fetch_url', { url: 'http://127.0.0.1:1/x' }), {
    token: readonlyToken.token,
  });
  assert.equal(profileDenied.json.error.data.error_code, 'tool_disabled');
  assert.equal(profileDenied.json.error.data.reason, 'profile');
});

test('工具开关（聚合 pref）：mcp_aggregation_tools 关闭 → tool_disabled endpoint_switch', async () => {
  const created = await api('/api/mcp/aggregations', {
    method: 'POST',
    body: { name: 'S420 开关聚合', slug: 's420-agg-switch' },
  });
  const aggregation = created.body.aggregation;
  const member = await api(`/api/mcp/aggregations/${aggregation.id}/servers`, {
    method: 'POST',
    body: {
      name: 'S420 开关成员',
      transport: 'http',
      url: `${mock.url}/mcp`,
      allowPrivate: true,
      timeout: 5,
    },
  });
  assert.equal(member.status, 201, member.text);
  const refreshed = await api(`/api/mcp/aggregations/${aggregation.id}/tools?refresh=1`);
  assert.equal(refreshed.status, 200, refreshed.text);
  const toolNames = refreshed.body.tools.map((tool) => tool.name);
  assert.ok(toolNames.length >= 1, '聚合应发现成员工具');
  const keep = toolNames[0];
  const drop = toolNames[1] || toolNames[0];
  const prefs = Object.fromEntries(toolNames.map((name) => [name, name !== drop]));
  const saved = await api(`/api/mcp/aggregations/${aggregation.id}/tools`, {
    method: 'PUT',
    body: { tools: prefs },
  });
  assert.equal(saved.status, 200, saved.text);
  const aggToken = await createToken('aggregation', aggregation.id);
  const aggDenied = await rpc(toolCall(drop), {
    token: aggToken.token,
    pathName: `/mcp/g/${aggregation.slug}`,
  });
  assert.equal(aggDenied.json.error.data.error_code, 'tool_disabled');
  assert.equal(aggDenied.json.error.data.reason, 'endpoint_switch');
  const aggAllowed = await rpc(toolCall(keep), {
    token: aggToken.token,
    pathName: `/mcp/g/${aggregation.slug}`,
  });
  assert.equal(aggAllowed.response.status, 200, aggAllowed.text);
});

/* ------------------------------ 截断矩阵 ------------------------------ */

test('非 fetch 工具结果截断 20000：read_resource_content 超 20000 → content 截断 + truncated + 审计', async () => {
  const createdResource = await api('/api/resources', {
    method: 'POST',
    body: {
      name: 'S420 截断资源',
      slug: 's420-trunc-raw',
      kind: 'raw',
      format: 'text',
      content: 'A'.repeat(30_000),
      enabled: true,
    },
  });
  assert.equal(createdResource.status, 201, createdResource.text);
  const resourceId = createdResource.body.resource.id;
  const tokenInfo = await createToken('resource', 0, { profile: 'builder' });
  const before = (await auditRows('mcp.call', { limit: 500 })).map((row) => row.id);
  const outcome = await rpc(
    toolCall('read_resource_content', { resource_id: resourceId, max_chars: 50_000 }),
    { token: tokenInfo.token },
  );
  assert.equal(outcome.response.status, 200, outcome.text);
  const structured = outcome.json.result.structuredContent;
  assert.equal(structured.ok, true);
  assert.equal(structured.content.length, 20_000, '网关必须截到 20000');
  assert.equal(structured.content, 'A'.repeat(20_000));
  assert.equal(structured.truncated, true);
  assert.equal(outcome.json.result.isError, false);
  const rows = (await auditRows('mcp.call', { limit: 500 })).filter(
    (row) => !before.includes(row.id),
  );
  const row = rows.find((item) => parseDetail(item).tool === 'read_resource_content');
  assert.ok(row, '截断调用应有 mcp.call 审计');
  assert.equal(parseDetail(row).truncated, true, '审计必须记录 truncated');
});

/** 在桩 fetch/dns 下经根导出 handleMcpEndpoint 执行一次 tools/call。 */
async function callBuiltinWithFetchStub(token, name, args, bodyText) {
  const previousFetch = globalThis.fetch;
  const previousLookup = dns.lookup;
  const previousLookupPromises = dnsPromises.lookup;
  const stubLookup = (hostname, options, callback) => {
    if (hostname !== 's420-fetch.example') {
      return previousLookup(hostname, options, callback);
    }
    const result = [{ address: '93.184.216.34', family: 4 }];
    const cb = typeof options === 'function' ? options : callback;
    if (cb) return cb(null, result);
    return Promise.resolve(result);
  };
  dns.lookup = stubLookup;
  dnsPromises.lookup = stubLookup;
  syncBuiltinESMExports();
  globalThis.fetch = async () =>
    new Response(bodyText, { status: 200, headers: { 'content-type': 'text/plain' } });
  try {
    return await requestInProcess(token, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    });
  } finally {
    globalThis.fetch = previousFetch;
    dns.lookup = previousLookup;
    dnsPromises.lookup = previousLookupPromises;
    syncBuiltinESMExports();
  }
}

test('fetch_raw 结果截断 64000（本进程经根导出 handleMcpEndpoint，桩 fetch 零外呼）', async () => {
  const tokenInfo = createMcpToken(
    { name: 's420-fetch-trunc', profile: 'builder', rateLimit: 600 },
    { endpointType: 'resource', endpointId: 0 },
  );
  const outcome = await callBuiltinWithFetchStub(
    tokenInfo.token,
    'fetch_raw',
    { url: 'http://s420-fetch.example/big', max_bytes: 1_048_576 },
    'B'.repeat(70_000),
  );
  assert.equal(outcome.status, 200, outcome.text);
  const structured = outcome.json.result.structuredContent;
  assert.equal(structured.ok, true);
  assert.equal(structured.content.length, 64_000, 'fetch_raw 必须截到 64000');
  assert.equal(structured.content, 'B'.repeat(64_000));
  assert.equal(structured.truncated, true);
});

test('fetch_url 使用 64000 预算：30000 字符结果不被按 20000 截断', async () => {
  const tokenInfo = createMcpToken(
    { name: 's420-fetch-budget', profile: 'builder', rateLimit: 600 },
    { endpointType: 'resource', endpointId: 0 },
  );
  const outcome = await callBuiltinWithFetchStub(
    tokenInfo.token,
    'fetch_url',
    { url: 'http://s420-fetch.example/mid', max_chars: 30_000 },
    'C'.repeat(30_000),
  );
  assert.equal(outcome.status, 200, outcome.text);
  const structured = outcome.json.result.structuredContent;
  assert.equal(structured.ok, true);
  assert.equal(structured.text.length, 30_000);
  assert.equal(
    structured.truncated,
    false,
    '30000 字符在 20000 与 64000 之间：fetch 工具必须用 64000 预算不被截断',
  );
});

/** 本进程内直接调用根导出 handleMcpEndpoint（伪造 req/res，回环零外呼）。 */
async function requestInProcess(token, message) {
  const body = JSON.stringify(message);
  const req = {
    method: 'POST',
    url: '/mcp',
    headers: {
      'content-type': 'application/json',
      'content-length': String(Buffer.byteLength(body)),
      authorization: `Bearer ${token}`,
    },
    socket: { remoteAddress: '127.0.0.1' },
    [Symbol.asyncIterator]: async function* iterate() {
      yield Buffer.from(body);
    },
  };
  const captured = { status: 0, headers: null, body: '' };
  const res = {
    writeHead(status, headers) {
      captured.status = status;
      captured.headers = headers;
    },
    write(chunk) {
      captured.body += chunk;
    },
    end(chunk) {
      if (chunk) captured.body += chunk;
    },
    on() {},
  };
  await handleMcpEndpoint(req, res, '/mcp');
  let json;
  try {
    json = JSON.parse(captured.body);
  } catch {
    json = null;
  }
  return { status: captured.status, text: captured.body, json };
}
