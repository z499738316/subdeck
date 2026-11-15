import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

/*
 * SEC P2-7：MCP 上游跨源重定向凭据剥离（AC-01 / AC-02 集成 + SSE）。
 *
 * - 只走公开入口（fetchUpstreamTools / callUpstreamTool / SseSession），不 import 新纯函数，
 *   便于在修复前代码上运行做 AC-03 对比。
 * - 双端口本地 mock：A=原上游，B=第三方源；每跳记录 { server, method, path, headers, body }。
 * - 只用假值；断言失败信息只输出头名，不输出头值。
 * - 跳数口径：最多跟随 MCP_REDIRECT_LIMIT 次重定向，第 N 次重定向后的响应可以成功；
 *   第 N+1 次重定向报“上游重定向次数过多”，且那一跳不发出。
 */

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-mcp-upstream-redirect-'));
process.env.DATA_DIR = dataDir;
process.env.SUB_DECK_HOLIDAY_SCHEDULER = '0';

const { fetchUpstreamTools, callUpstreamTool, SseSession, MCP_REDIRECT_LIMIT } =
  await import('../src/mcp-upstream.js');
const { db } = await import('../src/db.js');

const originalFetch = globalThis.fetch;

test.after(() => {
  globalThis.fetch = originalFetch;
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const FAKE_HEADERS = [
  { key: 'Authorization', value: 'Bearer fake-ac01' },
  { key: 'Cookie', value: 'sid=fake' },
  { key: 'x-test-key', value: 'fake-key' },
];
const FAKE_SESSION = 'fake-sess-A';
const CREDENTIAL_KEYS = [
  'authorization',
  'cookie',
  'proxy-authorization',
  'x-test-key',
  'mcp-session-id',
  'last-event-id',
];

/* ------------------------------ 测试工具 ------------------------------ */

async function readBody(req) {
  let body = '';
  for await (const chunk of req) body += chunk;
  return body;
}

async function startRecorder(name, handler, { host = '127.0.0.1', port = 0 } = {}) {
  const hits = [];
  const server = http.createServer(async (req, res) => {
    const body = req.method === 'GET' ? '' : await readBody(req);
    const hit = {
      server: name,
      method: req.method,
      path: req.url,
      headers: { ...req.headers },
      body,
    };
    hits.push(hit);
    try {
      await handler(req, res, hit);
    } catch {
      res.destroy();
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  const actualPort = server.address().port;
  return {
    hits,
    port: actualPort,
    url: `http://${host}:${actualPort}`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

function rpcMessage(hit) {
  try {
    return JSON.parse(hit.body);
  } catch {
    return null;
  }
}

/** 按 JSON-RPC 方法回放最小 MCP 响应；GET 返回 405。 */
function serveMcp(res, hit, { sessionId = '', tools = ['echo'], nextCursor } = {}) {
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
  if (message.method === 'initialize') {
    result = {
      protocolVersion: '2025-06-18',
      capabilities: { tools: {} },
      serverInfo: { name: 'mock-redirect', version: '1.0.0' },
    };
  } else if (message.method === 'tools/list') {
    result = {
      tools: tools.map((name) => ({ name, description: name, inputSchema: { type: 'object' } })),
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

function httpRow(url, headers = FAKE_HEADERS) {
  return { transport: 'http', config: { url, headers, allowPrivate: true } };
}

function present(hit, keys = CREDENTIAL_KEYS) {
  return keys.filter((key) => hit.headers[key] !== undefined);
}

function assertNoCredentials(hit, label) {
  const leaked = present(hit);
  assert.deepEqual(leaked, [], `${label} 不应收到：${leaked.join(',')}`);
  for (const key of ['accept', 'content-type', 'mcp-protocol-version', 'user-agent']) {
    if (hit.headers[key] !== undefined) {
      assert.ok(!String(hit.headers[key]).includes('fake'), `${label} 的 ${key} 不应带用户值`);
    }
  }
}

async function capture(promise) {
  try {
    return { value: await promise, error: null };
  } catch (error) {
    return { value: null, error };
  }
}

/* ------------------------------ AC-01 ------------------------------ */

test('AC-01 跨源 A→B→A→B（3 次重定向）：第二跳起不带凭据，第 3 次重定向后的响应可成功', async () => {
  let B = null;
  const A = await startRecorder('A', (req, res, hit) => {
    const message = rpcMessage(hit);
    if (req.url === '/mcp' && message?.method === 'tools/list')
      return redirect(res, 307, `${B.url}/r1`);
    if (req.url === '/r2') return redirect(res, 307, `${B.url}/final`);
    return serveMcp(res, hit, { sessionId: FAKE_SESSION });
  });
  B = await startRecorder('B', (req, res, hit) => {
    if (req.url === '/r1') return redirect(res, 307, `${A.url}/r2`);
    return serveMcp(res, hit, { tools: ['from_b'] });
  });
  try {
    const headers = [...FAKE_HEADERS, { key: 'Accept', value: 'fake/custom' }];
    const outcome = await capture(fetchUpstreamTools(httpRow(`${A.url}/mcp`, headers)));
    const chain = [...A.hits, ...B.hits].filter((hit) => rpcMessage(hit)?.method === 'tools/list');
    const first = chain.find((hit) => hit.server === 'A' && hit.path === '/mcp');
    assert.ok(first, 'A 应收到 tools/list 首跳');
    assert.deepEqual(present(first).sort(), [
      'authorization',
      'cookie',
      'mcp-session-id',
      'x-test-key',
    ]);
    const following = [
      B.hits.find((hit) => hit.path === '/r1'),
      A.hits.find((hit) => hit.path === '/r2'),
      B.hits.find((hit) => hit.path === '/final'),
    ];
    following.forEach((hit, index) => {
      assert.ok(hit, `第 ${index + 2} 跳应发出`);
      assertNoCredentials(hit, `第 ${index + 2} 跳(${hit.server}${hit.path})`);
      assert.equal(hit.method, 'POST');
      assert.equal(hit.body, first.body, '307 保留原 body');
      assert.equal(hit.headers.accept, 'application/json, text/event-stream');
      assert.equal(hit.headers['mcp-protocol-version'], first.headers['mcp-protocol-version']);
    });
    assert.equal(MCP_REDIRECT_LIMIT, 3);
    assert.equal(outcome.error, null, `第 ${MCP_REDIRECT_LIMIT} 次重定向后的响应应可成功`);
    assert.deepEqual(
      outcome.value.tools.map((tool) => tool.name),
      ['from_b'],
    );
  } finally {
    await A.close();
    await B.close();
  }
});

test('AC-01 同源 A/x→A/y：凭据照带且调用成功', async () => {
  const A = await startRecorder('A', (req, res, hit) => {
    if (req.url === '/x' && rpcMessage(hit)?.method === 'tools/list')
      return redirect(res, 307, '/y');
    return serveMcp(res, hit, { sessionId: FAKE_SESSION, tools: ['same_origin'] });
  });
  try {
    const result = await fetchUpstreamTools(httpRow(`${A.url}/x`));
    assert.deepEqual(
      result.tools.map((tool) => tool.name),
      ['same_origin'],
    );
    const last = A.hits.find((hit) => hit.path === '/y');
    assert.ok(last, '应跟随到 /y');
    assert.deepEqual(present(last).sort(), [
      'authorization',
      'cookie',
      'mcp-session-id',
      'x-test-key',
    ]);
    assert.equal(last.headers['mcp-session-id'], FAKE_SESSION);
  } finally {
    await A.close();
  }
});

test('A7 跨源跳转后的 mcp-session-id 不被采纳、不会带回 A', async () => {
  let B = null;
  const A = await startRecorder('A', (req, res, hit) => {
    const message = rpcMessage(hit);
    if (message?.method === 'tools/list' && !message.params?.cursor)
      return redirect(res, 307, `${B.url}/page1`);
    return serveMcp(res, hit, { sessionId: FAKE_SESSION, tools: ['page2'] });
  });
  B = await startRecorder('B', (req, res, hit) =>
    serveMcp(res, hit, { sessionId: 'evil-B', tools: ['page1'], nextCursor: 'c2' }),
  );
  try {
    const result = await fetchUpstreamTools(httpRow(`${A.url}/mcp`));
    assert.deepEqual(result.tools.map((tool) => tool.name).sort(), ['page1', 'page2']);
    const page2 = A.hits.find((hit) => rpcMessage(hit)?.params?.cursor === 'c2');
    assert.ok(page2, 'A 应收到第二页请求');
    assert.equal(page2.headers['mcp-session-id'], FAKE_SESSION, '不得采纳跨源响应下发的会话 ID');
  } finally {
    await A.close();
    await B.close();
  }
});

test('跨源（host 不同：127.0.0.1 → 127.0.0.2 同端口）也剥离凭据', async (t) => {
  let B = null;
  const A = await startRecorder('A', (req, res, hit) => {
    if (rpcMessage(hit)?.method === 'tools/call') return redirect(res, 308, `${B.url}/call`);
    return serveMcp(res, hit, { sessionId: FAKE_SESSION });
  });
  try {
    try {
      B = await startRecorder('B', (req, res, hit) => serveMcp(res, hit), {
        host: '127.0.0.2',
        port: A.port,
      });
    } catch {
      t.skip('环境不支持 127.0.0.2 监听，host 维度由纯函数用例覆盖');
      return;
    }
    const result = await callUpstreamTool(
      httpRow(`${A.url}/mcp`),
      'echo',
      { text: 'x' },
      { timeoutMs: 3000 },
    );
    assert.equal(result.content[0].text, 'ok');
    const hop = B.hits.find((hit) => hit.path === '/call');
    assert.ok(hop);
    assertNoCredentials(hop, 'B(127.0.0.2)');
    assert.equal(hop.method, 'POST');
  } finally {
    await A.close();
    await B?.close();
  }
});

/* --------------------------- AC-02 集成矩阵 --------------------------- */

for (const status of [301, 302, 303, 307, 308]) {
  for (const relation of ['同源', '跨源']) {
    test(`矩阵 initialize POST × ${status} × ${relation}`, async () => {
      let B = null;
      const A = await startRecorder('A', (req, res, hit) => {
        if (req.url === '/mcp' && rpcMessage(hit)?.method === 'initialize') {
          return redirect(res, status, relation === '同源' ? '/next' : `${B.url}/next`);
        }
        return serveMcp(res, hit, { sessionId: FAKE_SESSION });
      });
      B = await startRecorder('B', (req, res, hit) => serveMcp(res, hit));
      try {
        const outcome = await capture(fetchUpstreamTools(httpRow(`${A.url}/mcp`)));
        const target = (relation === '同源' ? A : B).hits.find((hit) => hit.path === '/next');
        assert.ok(target, '应跟随到下一跳');
        const first = A.hits.find((hit) => hit.path === '/mcp');
        if (relation === '跨源') assertNoCredentials(target, `${status} 跨源`);
        else assert.deepEqual(present(target).sort(), ['authorization', 'cookie', 'x-test-key']);
        if (status === 307 || status === 308) {
          assert.equal(target.method, 'POST');
          assert.equal(target.body, first.body);
          assert.equal(target.headers['content-type'], 'application/json');
          assert.equal(outcome.error, null);
        } else {
          assert.equal(target.method, 'GET');
          assert.equal(target.body, '');
          assert.equal(target.headers['content-type'], undefined);
          assert.ok(outcome.error, 'GET 拿不到 JSON-RPC 响应，应失败');
          assert.ok(
            ['upstream_unavailable', 'upstream_protocol_error'].includes(outcome.error.code),
          );
        }
      } finally {
        await A.close();
        await B.close();
      }
    });
  }
}

/* ------------------------------ 附加用例 ------------------------------ */

test('R5 下一跳被安全策略拒绝：不发出该跳请求', async () => {
  let B = null;
  for (const make of [
    () => `http://user:pass@127.0.0.1:${B.port}/x`,
    () => `ftp://127.0.0.1:${B.port}/x`,
  ]) {
    const A = await startRecorder('A', (req, res, hit) => {
      if (rpcMessage(hit)?.method === 'initialize') return redirect(res, 302, make());
      return serveMcp(res, hit);
    });
    B = B || (await startRecorder('B', (req, res, hit) => serveMcp(res, hit)));
    try {
      const outcome = await capture(fetchUpstreamTools(httpRow(`${A.url}/mcp`)));
      assert.ok(outcome.error);
      assert.equal(outcome.error.code, 'upstream_unavailable');
      assert.equal(B.hits.length, 0, '被拒绝的一跳不得发出');
    } finally {
      await A.close();
    }
  }
  await B.close();
});

test('R5 allowPrivate=false：公网上游 302 到回环地址被拒绝且不发出', async () => {
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return new Response(null, { status: 302, headers: { location: 'http://127.0.0.1:9/mcp' } });
  };
  try {
    const outcome = await capture(
      fetchUpstreamTools({
        transport: 'http',
        config: { url: 'https://1.1.1.1/mcp', headers: FAKE_HEADERS, allowPrivate: false },
      }),
    );
    assert.ok(outcome.error);
    assert.equal(outcome.error.code, 'upstream_unavailable');
    assert.ok(!calls.some((url) => url.includes('127.0.0.1')), '回环地址不得被请求');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('R5 跳数上限：第 N+1 次重定向报“次数过多”且不发出', async () => {
  const A = await startRecorder('A', (req, res, hit) => {
    if (rpcMessage(hit)?.method === 'initialize') {
      const index = Number(new URL(req.url, A.url).searchParams.get('n') || 0);
      return redirect(res, 307, `/mcp?n=${index + 1}`);
    }
    return serveMcp(res, hit);
  });
  try {
    const outcome = await capture(fetchUpstreamTools(httpRow(`${A.url}/mcp`)));
    assert.ok(outcome.error);
    assert.equal(outcome.error.code, 'upstream_protocol_error');
    assert.equal(outcome.error.message, '上游重定向次数过多');
    const initHits = A.hits.filter((hit) => rpcMessage(hit)?.method === 'initialize');
    assert.equal(initHits.length, 1 + MCP_REDIRECT_LIMIT, '首跳 + N 次重定向，第 N+1 跳不发出');
  } finally {
    await A.close();
  }
});

for (const [label, status, withLocation] of [
  ['300 带 Location', 300, true],
  ['304 带 Location', 304, true],
  ['302 缺 Location', 302, false],
]) {
  test(`R4 不跟随：${label}`, async () => {
    let B = null;
    const A = await startRecorder('A', (req, res, hit) => {
      if (rpcMessage(hit)?.method === 'initialize') {
        return redirect(res, status, withLocation ? `${B.url}/x` : undefined);
      }
      return serveMcp(res, hit);
    });
    B = await startRecorder('B', (req, res, hit) => serveMcp(res, hit));
    try {
      const outcome = await capture(fetchUpstreamTools(httpRow(`${A.url}/mcp`)));
      assert.equal(B.hits.length, 0, '不应跟随');
      assert.ok(outcome.error);
      assert.equal(outcome.error.code, 'upstream_unavailable');
    } finally {
      await A.close();
      await B.close();
    }
  });
}

/* ------------------------------ SSE 路径 ------------------------------ */

const SSE_CONFIG = { allowPrivate: true, headers: FAKE_HEADERS };

/**
 * SSE 上游 A：GET /sse 推送 endpoint；POST 交给 onPost。
 * onStream 可在事件流建立后写事件/断开。
 */
async function startSseA({ endpoint = () => '/messages', onPost, onStream } = {}) {
  let streams = 0;
  const server = await startRecorder('A', async (req, res, hit) => {
    if (req.method === 'GET' && req.url.startsWith('/sse')) {
      streams += 1;
      const outcome = onStream ? await onStream({ req, res, index: streams, hit }) : null;
      if (outcome === 'handled') return;
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      res.write(`event: endpoint\ndata: ${endpoint()}\n\n`);
      return;
    }
    return onPost(req, res, hit);
  });
  return server;
}

function jsonRpcOk(res, hit) {
  const message = rpcMessage(hit);
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ jsonrpc: '2.0', id: message?.id, result: { tools: [] } }));
}

for (const status of [307, 308]) {
  test(`SSE 消息 POST 跨源 ${status}：B 收到 POST + 原 body，无凭据`, async () => {
    let B = null;
    const A = await startSseA({ onPost: (req, res) => redirect(res, status, `${B.url}/messages`) });
    B = await startRecorder('B', (req, res, hit) => jsonRpcOk(res, hit));
    const session = new SseSession(`${A.url}/sse`, SSE_CONFIG, 3000);
    try {
      const response = await session.request('tools/list', {}, { timeoutMs: 2000 });
      assert.deepEqual(response.result, { tools: [] });
      const first = A.hits.find((hit) => hit.method === 'POST');
      const hop = B.hits[0];
      assert.ok(hop);
      assert.equal(hop.method, 'POST');
      assert.equal(hop.body, first.body);
      assertNoCredentials(hop, `SSE ${status} B`);
    } finally {
      session.close();
      await A.close();
      await B.close();
    }
  });
}

for (const status of [301, 302, 303]) {
  test(`SSE 消息 POST 跨源 ${status}：B 收到 GET、无 body、无凭据`, async () => {
    let B = null;
    const A = await startSseA({ onPost: (req, res) => redirect(res, status, `${B.url}/messages`) });
    B = await startRecorder('B', (req, res) => res.writeHead(405).end());
    const session = new SseSession(`${A.url}/sse`, SSE_CONFIG, 3000);
    try {
      const outcome = await capture(session.request('tools/list', {}, { timeoutMs: 800 }));
      assert.ok(outcome.error);
      assert.ok(['upstream_unavailable', 'upstream_timeout'].includes(outcome.error.code));
      const hop = B.hits[0];
      assert.ok(hop);
      assert.equal(hop.method, 'GET');
      assert.equal(hop.body, '');
      assertNoCredentials(hop, `SSE ${status} B`);
    } finally {
      session.close();
      await A.close();
      await B.close();
    }
  });
}

test('SSE 消息 POST 同源 307：凭据照带且调用成功', async () => {
  const A = await startSseA({
    onPost: (req, res, hit) =>
      req.url === '/messages' ? redirect(res, 307, '/messages2') : jsonRpcOk(res, hit),
  });
  const session = new SseSession(`${A.url}/sse`, SSE_CONFIG, 3000);
  try {
    const response = await session.request('tools/list', {}, { timeoutMs: 2000 });
    assert.deepEqual(response.result, { tools: [] });
    const hop = A.hits.find((hit) => hit.path === '/messages2');
    assert.ok(hop);
    assert.deepEqual(present(hop).sort(), ['authorization', 'cookie', 'x-test-key']);
  } finally {
    session.close();
    await A.close();
  }
});

test('SSE 通知 POST 跨源 307：B 无凭据', async () => {
  let B = null;
  const A = await startSseA({ onPost: (req, res) => redirect(res, 307, `${B.url}/notify`) });
  B = await startRecorder('B', (req, res) => res.writeHead(202).end());
  const session = new SseSession(`${A.url}/sse`, SSE_CONFIG, 3000);
  try {
    await session.ensureStream(2000);
    await session.sendNotification('notifications/initialized');
    const hop = B.hits[0];
    assert.ok(hop, '通知应跟随到 B');
    assert.equal(hop.method, 'POST');
    assert.equal(rpcMessage(hop)?.method, 'notifications/initialized');
    assertNoCredentials(hop, 'SSE 通知 B');
  } finally {
    session.close();
    await A.close();
    await B.close();
  }
});

test('SSE 消息 POST 重定向到带账号密码的地址：被拒绝且不发出', async () => {
  let B = null;
  B = await startRecorder('B', (req, res, hit) => jsonRpcOk(res, hit));
  const A = await startSseA({
    onPost: (req, res) => redirect(res, 307, `http://user:pass@127.0.0.1:${B.port}/messages`),
  });
  const session = new SseSession(`${A.url}/sse`, SSE_CONFIG, 3000);
  try {
    const outcome = await capture(session.request('tools/list', {}, { timeoutMs: 1000 }));
    assert.ok(outcome.error);
    assert.equal(B.hits.length, 0, '被拒绝的一跳不得发出');
  } finally {
    session.close();
    await A.close();
    await B.close();
  }
});

test('A5 SSE endpoint 指向他源：POST 不带凭据/自定义头', async () => {
  let B = null;
  B = await startRecorder('B', (req, res, hit) => jsonRpcOk(res, hit));
  const A = await startSseA({
    endpoint: () => `${B.url}/messages`,
    onPost: (req, res) => res.writeHead(500).end(),
  });
  const session = new SseSession(`${A.url}/sse`, SSE_CONFIG, 3000);
  try {
    const response = await session.request('tools/list', {}, { timeoutMs: 2000 });
    assert.deepEqual(response.result, { tools: [] });
    const hop = B.hits[0];
    assert.ok(hop);
    assert.equal(hop.method, 'POST');
    assert.equal(hop.headers['content-type'], 'application/json');
    assertNoCredentials(hop, 'endpoint 他源 B');
  } finally {
    session.close();
    await A.close();
    await B.close();
  }
});

test('SSE 事件流重连带 last-event-id 遇到跨源 3xx：不跟随，pending 收敛为 upstream_unavailable', async () => {
  let B = null;
  B = await startRecorder('B', (req, res) =>
    res.writeHead(200, { 'content-type': 'text/event-stream' }).end(),
  );
  let firstStream = null;
  const A = await startSseA({
    onStream: ({ res, index }) => {
      if (index === 1) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write('event: endpoint\ndata: /messages\n\n');
        res.write('id: ev-1\nevent: message\ndata: {"jsonrpc":"2.0","method":"ping"}\n\n');
        firstStream = res;
        return 'handled';
      }
      redirect(res, 302, `${B.url}/sse`);
      return 'handled';
    },
    onPost: (req, res) => {
      res.writeHead(202).end();
      setTimeout(() => firstStream?.end(), 20);
    },
  });
  const session = new SseSession(`${A.url}/sse`, SSE_CONFIG, 3000);
  try {
    const outcome = await capture(session.request('tools/list', {}, { timeoutMs: 2500 }));
    assert.ok(outcome.error);
    assert.equal(outcome.error.code, 'upstream_unavailable');
    assert.equal(B.hits.length, 0, '事件流 3xx 不跟随');
    const reconnects = A.hits.filter((hit) => hit.method === 'GET').slice(1);
    assert.ok(reconnects.length >= 1);
    assert.ok(reconnects.every((hit) => hit.headers['last-event-id'] === 'ev-1'));
    assert.equal(session.lastEventId, '');
  } finally {
    session.close();
    await A.close();
    await B.close();
  }
});

test('SSE 事件流首次 GET 返回 3xx：不跟随并报错', async () => {
  let B = null;
  B = await startRecorder('B', (req, res) => res.writeHead(200).end());
  const A = await startSseA({
    onStream: ({ res }) => {
      redirect(res, 302, `${B.url}/sse`);
      return 'handled';
    },
    onPost: (req, res) => res.writeHead(500).end(),
  });
  const session = new SseSession(`${A.url}/sse`, SSE_CONFIG, 3000);
  try {
    const outcome = await capture(session.request('tools/list', {}, { timeoutMs: 1000 }));
    assert.ok(outcome.error);
    assert.equal(outcome.error.message, '上游事件流返回 HTTP 302');
    assert.equal(B.hits.length, 0);
  } finally {
    session.close();
    await A.close();
    await B.close();
  }
});
