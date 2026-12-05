import assert from 'node:assert/strict';
import test from 'node:test';

import {
  closeWorld,
  redactSecrets,
  registerSecret,
  rpcMessage,
  secret,
  startRecorder,
} from './helpers/s420-mcp-world.js';
import { startSyntheticInstance } from './helpers/p2cd-instance.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { generateSecretKey } from '../src/platform/crypto.js';

/*
 * S4-20 C1 矩阵①：上游请求头（http / sse 传输）。
 *
 * - 只经 base 公共入口（src/mcp-upstream.js 导出 + 回环 recorder / synthetic 实例）；
 * - 覆盖：systemHeaders/extra/config.headers 覆盖序与键序、客户端凭据绝不转发、
 *   跨源不采纳 mcp-session-id、404/400 → sessionExpired 重初始化、
 *   SSE 跨源首跳 stripCrossOriginHeaders/同源保留全量、accept 与重连 last-event-id、
 *   endpoint 事件 SSRF 复检（file: 拒绝）；
 * - 全部临时 DATA_DIR + 127.0.0.1 回环；失败断言只输出头名/键名，不输出值。
 */

const { SseSession, callUpstreamTool, fetchUpstreamTools } = await import('../src/mcp-upstream.js');
const { MCP_PROTOCOL_VERSION } = await import('../src/mcp-server.js');
const { db } = await import('../src/db.js');

// 3.0 空库不生成 secret.key；MCP 端点配置加密需要配对 key（见 schema-3.0 §9）。
function instanceDataDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-mcp-headers-'));
  generateSecretKey(path.join(dir, 'secret.key'));
  return dir;
}

test.after(async () => {
  try {
    db.close();
  } catch {
    /* already closed */
  }
  await closeWorld();
});

/* ------------------------------ 小工具 ------------------------------ */

const INIT_RESULT = {
  protocolVersion: '2025-06-18',
  capabilities: { tools: {} },
  serverInfo: { name: 's420-headers', version: '1.0.0' },
};
const TOOLS = [{ name: 'echo', description: 'Echo', inputSchema: { type: 'object' } }];

/** 回环 MCP 应答：initialize 带 session id；tools/list 支持 nextCursor；tools/call 回结果。 */
function serveMcp(res, hit, { sessionId = '', tools = TOOLS, nextCursor = '' } = {}) {
  if (hit.method !== 'POST') {
    res.writeHead(405).end();
    return;
  }
  const message = rpcMessage(hit);
  const headers = { 'content-type': 'application/json' };
  if (sessionId) headers['mcp-session-id'] = sessionId;
  if (!message || message.id === undefined) {
    res.writeHead(202, headers).end();
    return;
  }
  let result = {};
  if (message.method === 'initialize') result = INIT_RESULT;
  else if (message.method === 'tools/list') {
    result = {
      tools: tools.map((item) =>
        typeof item === 'string'
          ? { name: item, description: item, inputSchema: { type: 'object' } }
          : item,
      ),
    };
    if (nextCursor) result.nextCursor = nextCursor;
  } else if (message.method === 'tools/call') {
    result = { content: [{ type: 'text', text: 'ok' }] };
  }
  res.writeHead(200, headers).end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
}

function redirect(res, status, location) {
  res.writeHead(status, location === undefined ? {} : { location }).end();
}

function httpRow(url, headers = []) {
  return { transport: 'http', config: { url, headers, allowPrivate: true } };
}

async function settle(promise) {
  try {
    return { value: await promise, error: null };
  } catch (error) {
    return { value: null, error };
  }
}

const CLIENT_CREDENTIAL_KEYS = [
  'authorization',
  'cookie',
  'proxy-authorization',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-subdeck-proxy-token',
  'x-s420-client-custom',
];

/* ---------------------- 覆盖序与键序（postOptions 纯函数面） ---------------------- */

test('请求头覆盖序：systemHeaders 基底 → extra → config.headers 后写覆盖；postOptions 键序快照', async () => {
  const A = await startRecorder('A', (req, res, hit) => serveMcp(res, hit));
  try {
    const config = {
      allowPrivate: true,
      headers: [
        { key: 'accept', value: 'application/s420-custom' },
        { key: 'content-type', value: 'application/json; charset=utf-8' },
        { key: 'x-s420-order-a', value: 'first' },
        { key: 'x-s420-order-b', value: 'keep' },
        { key: 'x-s420-order-a', value: 'second' },
      ],
    };
    const session = new SseSession(`${A.url}/sse`, config, 3000);
    const options = session.postOptions(`${A.url}/messages`);
    assert.equal(options.crossOrigin, false);
    assert.equal(options.allowPrivate, true);
    assert.equal(options.method, 'POST');
    const expectedHeaders = {
      'content-type': 'application/json; charset=utf-8',
      accept: 'application/s420-custom',
      'mcp-protocol-version': MCP_PROTOCOL_VERSION,
      'x-s420-order-a': 'second',
      'x-s420-order-b': 'keep',
    };
    assert.deepEqual(options.headers, expectedHeaders);
    assert.equal(
      Object.keys(options.headers).join(','),
      'content-type,accept,mcp-protocol-version,x-s420-order-a,x-s420-order-b',
      'headers 键序：系统基底在前，config.headers 新键按出现顺序追加',
    );
    assert.equal(
      JSON.stringify(options),
      JSON.stringify({
        allowPrivate: true,
        method: 'POST',
        headers: expectedHeaders,
        crossOrigin: false,
      }),
      'postOptions 外层键序必须保持 allowPrivate/method/headers/crossOrigin',
    );
  } finally {
    await A.close();
  }
});

test('extra(mcp-session-id) 同样被 config.headers 后写覆盖（管理员配置域覆盖会话注入）', async () => {
  const A = await startRecorder('A', (req, res, hit) =>
    serveMcp(res, hit, { sessionId: 's420-sess-a' }),
  );
  try {
    const row = httpRow(`${A.url}/mcp`, [{ key: 'mcp-session-id', value: 's420-cfg-session' }]);
    const result = await callUpstreamTool(row, 'echo', {}, { timeoutMs: 5000 });
    assert.deepEqual(result, { content: [{ type: 'text', text: 'ok' }] });
    const call = A.hits.find((hit) => rpcMessage(hit)?.method === 'tools/call');
    assert.ok(call, '应收到 tools/call');
    assert.equal(
      call.headers['mcp-session-id'],
      's420-cfg-session',
      'config.headers 必须覆盖 extra 注入的 mcp-session-id',
    );
  } finally {
    await A.close();
  }
});

/* ---------------------- 会话固定防线：跨源不采纳 mcp-session-id ---------------------- */

test('跨源响应下发的 mcp-session-id 不被采纳；同源响应采纳并回传', async () => {
  let B = null;
  const A = await startRecorder('A', (req, res, hit) => {
    const message = rpcMessage(hit);
    if (message?.method === 'tools/list' && !message.params?.cursor) {
      return redirect(res, 307, `${B.url}/page1`);
    }
    return serveMcp(res, hit, { sessionId: 's420-sess-a', tools: ['page2'] });
  });
  B = await startRecorder('B', (req, res, hit) =>
    serveMcp(res, hit, { sessionId: 's420-sess-evil-b', tools: ['page1'], nextCursor: 'c2' }),
  );
  try {
    const result = await fetchUpstreamTools(httpRow(`${A.url}/mcp`));
    assert.deepEqual(result.tools.map((tool) => tool.name).sort(), ['page1', 'page2']);
    const page2 = A.hits.find((hit) => rpcMessage(hit)?.params?.cursor === 'c2');
    assert.ok(page2, 'A 应收到第二页请求');
    assert.equal(page2.headers['mcp-session-id'], 's420-sess-a', '不得采纳跨源响应下发的会话 ID');
  } finally {
    await A.close();
    await B.close();
  }

  const same = await startRecorder('S', (req, res, hit) =>
    serveMcp(res, hit, { sessionId: 's420-sess-s' }),
  );
  try {
    await fetchUpstreamTools(httpRow(`${same.url}/mcp`));
    const list = same.hits.find((hit) => rpcMessage(hit)?.method === 'tools/list');
    assert.ok(list, '应收到 tools/list');
    assert.equal(list.headers['mcp-session-id'], 's420-sess-s', '同源会话 ID 必须继续采纳');
  } finally {
    await same.close();
  }
});

/* ---------------------- 404/400 → sessionExpired 重初始化 ---------------------- */

for (const status of [404, 400]) {
  test(`tools/call ${status} → sessionExpired：清空会话重初始化后重发，对调用方透明`, async () => {
    let callsSeen = 0;
    const A = await startRecorder('A', (req, res, hit) => {
      const message = rpcMessage(hit);
      if (message?.method === 'tools/call' && callsSeen === 0) {
        callsSeen += 1;
        res.writeHead(status, { 'content-type': 'text/plain' }).end('session expired');
        return;
      }
      return serveMcp(res, hit, { sessionId: 's420-sess-1' });
    });
    try {
      const result = await callUpstreamTool(
        httpRow(`${A.url}/mcp`),
        'echo',
        {},
        { timeoutMs: 5000 },
      );
      assert.deepEqual(result, { content: [{ type: 'text', text: 'ok' }] });
      const sequence = A.hits.map(
        (hit) => `${rpcMessage(hit)?.method}:${rpcMessage(hit)?.id ?? '-'}`,
      );
      assert.deepEqual(sequence, [
        'initialize:1',
        'notifications/initialized:-',
        'tools/call:2',
        'initialize:3',
        'notifications/initialized:-',
        'tools/call:4',
      ]);
      const retryInit = A.hits.find(
        (hit) => rpcMessage(hit)?.method === 'initialize' && rpcMessage(hit)?.id === 3,
      );
      assert.equal(retryInit.headers['mcp-session-id'], undefined, '重初始化不得携带旧会话 ID');
    } finally {
      await A.close();
    }
  });
}

test('重试后仍 404：错误外抛且只暴露状态码口径', async () => {
  const A = await startRecorder('A', (req, res, hit) => {
    if (rpcMessage(hit)?.method === 'tools/call') {
      res.writeHead(404, { 'content-type': 'text/plain' }).end('gone');
      return;
    }
    return serveMcp(res, hit, { sessionId: 's420-sess-1' });
  });
  try {
    const outcome = await settle(
      callUpstreamTool(httpRow(`${A.url}/mcp`), 'echo', {}, { timeoutMs: 5000 }),
    );
    assert.equal(outcome.error.code, 'upstream_protocol_error');
    assert.equal(outcome.error.message, '上游返回 HTTP 404');
    assert.equal(A.hits.filter((hit) => rpcMessage(hit)?.method === 'initialize').length, 2);
  } finally {
    await A.close();
  }
});

/* ---------------------- SSE：跨源剥离 / 同源保留 / GET 头 ---------------------- */

const SSE_CONFIG = {
  allowPrivate: true,
  headers: [
    { key: 'Authorization', value: 'Bearer s420-fake-upstream' },
    { key: 'x-s420-custom', value: 'custom-value' },
  ],
};

function sseGet(res, endpointData) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
  res.write(`event: endpoint\ndata: ${endpointData}\n\n`);
}

test('SSE endpoint 同源：POST 保留全部 config 头（含自定义/上游凭据）', async () => {
  const A = await startRecorder('A', (req, res, hit) => {
    if (req.method === 'GET') return sseGet(res, '/messages');
    return serveMcp(res, hit);
  });
  const session = new SseSession(`${A.url}/sse`, SSE_CONFIG, 3000);
  try {
    const response = await session.request('tools/list', {}, { timeoutMs: 3000 });
    assert.deepEqual(
      response.result.tools.map((tool) => tool.name),
      ['echo'],
    );
    const post = A.hits.find((hit) => hit.method === 'POST');
    assert.ok(post, '应向同源 postUrl 发 POST');
    assert.equal(post.headers['x-s420-custom'], 'custom-value');
    assert.equal(post.headers.authorization, 'Bearer s420-fake-upstream');
    assert.equal(post.headers['content-type'], 'application/json');
  } finally {
    session.close();
    await A.close();
  }
});

test('SSE endpoint 跨源：POST 只带系统默认白名单头（值取系统默认，不含用户配置）', async () => {
  let B = null;
  const A = await startRecorder('A', (req, res) => sseGet(res, `${B.url}/messages`));
  B = await startRecorder('B', (req, res, hit) => serveMcp(res, hit));
  const session = new SseSession(`${A.url}/sse`, SSE_CONFIG, 3000);
  try {
    const response = await session.request('tools/list', {}, { timeoutMs: 3000 });
    assert.deepEqual(
      response.result.tools.map((tool) => tool.name),
      ['echo'],
    );
    const post = B.hits.find((hit) => hit.method === 'POST');
    assert.ok(post, '应向跨源 postUrl 发 POST');
    assert.equal(post.headers['content-type'], 'application/json');
    assert.equal(post.headers.accept, 'application/json, text/event-stream');
    assert.equal(post.headers['mcp-protocol-version'], MCP_PROTOCOL_VERSION);
    const leaked = CLIENT_CREDENTIAL_KEYS.concat([
      'x-s420-custom',
      'mcp-session-id',
      'last-event-id',
    ]).filter((key) => post.headers[key] !== undefined);
    assert.deepEqual(leaked, [], `跨源 POST 不应携带：${leaked.join(',')}`);
    const options = session.postOptions(`${B.url}/messages`);
    assert.equal(options.crossOrigin, true);
    assert.deepEqual(options.headers, {
      accept: 'application/json, text/event-stream',
      'content-type': 'application/json',
      'mcp-protocol-version': MCP_PROTOCOL_VERSION,
    });
  } finally {
    session.close();
    await A.close();
    await B.close();
  }
});

test('SSE 首跳 GET 带 accept: text/event-stream 且不带 last-event-id；重连 GET 带最后见到的 id', async () => {
  let firstStream = null;
  let pendingId = null;
  const A = await startRecorder('A', async (req, res, hit) => {
    if (req.method === 'GET') {
      if (!firstStream) {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
        res.write('event: endpoint\ndata: /messages\n\n');
        res.write('id: ev-1\nevent: message\ndata: {"jsonrpc":"2.0","method":"ping"}\n\n');
        firstStream = res;
        return;
      }
      // 重连：endpoint 之后按 Last-Event-ID 重放响应。
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      res.write('event: endpoint\ndata: /messages\n\n');
      if (pendingId !== null) {
        res.write(
          `id: ev-2\nevent: message\ndata: ${JSON.stringify({
            jsonrpc: '2.0',
            id: pendingId,
            result: { tools: TOOLS },
          })}\n\n`,
        );
      }
      return;
    }
    const message = rpcMessage(hit);
    if (message?.id !== undefined) pendingId = message.id;
    res.writeHead(202).end();
    setTimeout(() => firstStream?.end(), 10);
  });
  const session = new SseSession(`${A.url}/sse`, SSE_CONFIG, 3000);
  try {
    const responsePromise = session.request('tools/list', {}, { timeoutMs: 5000 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const firstGet = A.hits.find((hit) => hit.method === 'GET');
    assert.ok(firstGet, '应先发事件流 GET');
    assert.equal(firstGet.headers.accept, 'text/event-stream', '首跳 GET accept 必须是事件流');
    assert.equal(firstGet.headers['last-event-id'], undefined, '首跳不得带 last-event-id');
    const response = await responsePromise;
    assert.deepEqual(
      response.result.tools.map((tool) => tool.name),
      ['echo'],
    );
    const reconnects = A.hits.filter((hit) => hit.method === 'GET').slice(1);
    assert.ok(reconnects.length >= 1, '断流后应重连');
    assert.ok(
      reconnects.every((hit) => hit.headers['last-event-id'] === 'ev-1'),
      '重连 GET 必须带最后见到的 last-event-id',
    );
  } finally {
    session.close();
    await A.close();
  }
});

test('SSE endpoint 事件指向非法目标（file:）：不 POST、断流、错误透传', async () => {
  const A = await startRecorder('A', (req, res) => sseGet(res, 'file:///etc/passwd'));
  const session = new SseSession(`${A.url}/sse`, SSE_CONFIG, 3000);
  try {
    const outcome = await settle(session.request('tools/list', {}, { timeoutMs: 2000 }));
    assert.ok(outcome.error, '非法 endpoint 必须让调用失败');
    assert.equal(outcome.error.code, 'upstream_unavailable');
    assert.equal(outcome.error.message, '上游 URL 协议不支持');
    assert.equal(A.hits.filter((hit) => hit.method === 'POST').length, 0, '不得向非法目标 POST');
    assert.equal(session.postUrl, '', 'postUrl 必须保持空');
  } finally {
    session.close();
    await A.close();
  }
});

/** 在实例上建指向回环 recorder 的直连资源（带 config 头）并启用全部工具。 */
async function createProxyResource(instance, upstreamUrl, headers) {
  const created = await instance.request('/api/v1/mcp/servers', {
    method: 'POST',
    body: {
      name: 'S420 凭据隔离',
      transport: 'http',
      url: `${upstreamUrl}/mcp`,
      allowPrivate: true,
      directEnabled: true,
      timeout: 5,
      headers,
    },
  });
  assert.equal(created.status, 201, redactSecrets(created.text));
  const server = created.body.data.server;
  const config = await instance.request(`/api/v1/mcp/servers/${server.id}/tools`);
  assert.equal(config.status, 200, redactSecrets(config.text));
  const draft = Object.fromEntries(config.body.data.tools.map((tool) => [tool.name, true]));
  const saved = await instance.request(`/api/v1/mcp/servers/${server.id}/tools`, {
    method: 'PUT',
    body: { tools: draft },
  });
  assert.equal(saved.status, 200, redactSecrets(saved.text));
  return server;
}

async function createEndpointToken(instance, serverId) {
  const tokenInfo = await instance.request(`/api/v1/mcp/servers/${serverId}/tokens`, {
    method: 'POST',
    body: { name: 's420-cred-token', profile: 'full', rateLimit: 600 },
  });
  assert.equal(tokenInfo.status, 201, redactSecrets(tokenInfo.text));
  return tokenInfo.body.data.plaintext;
}

/** 上游只应收到系统默认头 + 资源 config 头，绝无客户端凭据头。 */
async function assertUpstreamHeadersOnly(recorder, upstreamAuth, upstreamCustom) {
  const upstreamCall = recorder.hits.find((hit) => rpcMessage(hit)?.method === 'tools/call');
  assert.ok(upstreamCall, '上游应收到 tools/call');
  const leaked = CLIENT_CREDENTIAL_KEYS.filter(
    (key) => key !== 'authorization' && upstreamCall.headers[key] !== undefined,
  );
  assert.deepEqual(leaked, [], `上游请求不应包含客户端头：${leaked.join(',')}`);
  assert.ok(
    upstreamCall.headers['x-s420-upstream'] === upstreamCustom,
    'config 自定义头必须进入上游请求',
  );
  assert.ok(
    upstreamCall.headers.authorization === `Bearer ${upstreamAuth}`,
    '上游 Authorization 必须来自资源配置（而非客户端 token）',
  );
  assert.equal(upstreamCall.headers['content-type'], 'application/json');
  assert.equal(upstreamCall.headers['mcp-protocol-version'], MCP_PROTOCOL_VERSION);
}

/* ---------------------- 客户端凭据绝不转发（synthetic 实例端到端） ---------------------- */

test('客户端 Authorization/Cookie/X-Forwarded-* 绝不进入上游请求；config 头照常进入', async () => {
  const upstreamAuth = secret('upstream-auth');
  const upstreamCustom = secret('upstream-custom');
  registerSecret(upstreamAuth, 'UPSTREAM_AUTH');
  registerSecret(upstreamCustom, 'UPSTREAM_CUSTOM');
  const A = await startRecorder('A', (req, res, hit) => serveMcp(res, hit));
  const instance = await startSyntheticInstance({ preload: false, dataDir: instanceDataDir() });
  try {
    await instance.login();
    const server = await createProxyResource(instance, A.url, [
      { key: 'Authorization', value: `Bearer ${upstreamAuth}` },
      { key: 'x-s420-upstream', value: upstreamCustom },
    ]);
    const token = await createEndpointToken(instance, server.id);
    const clientHeaders = {
      authorization: `Bearer ${token}`,
      cookie: 'sid=s420-client-cookie',
      'x-forwarded-for': '9.9.9.9',
      'x-forwarded-host': 'evil.example',
      'x-subdeck-proxy-token': 's420-client-proxy',
      'x-s420-client-custom': 'client-value',
    };
    const called = await fetch(`${instance.baseUrl}/mcp/s/${server.slug}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...clientHeaders },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'echo', arguments: {} },
      }),
    });
    const text = await called.text();
    assert.equal(called.status, 200, redactSecrets(text));
    await assertUpstreamHeadersOnly(A, upstreamAuth, upstreamCustom);
  } finally {
    await instance.dispose();
    await A.close();
  }
});
