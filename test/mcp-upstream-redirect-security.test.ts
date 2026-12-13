/*
 * B7 返工：MCP 上游重定向安全集成测试（06-decision-02「安全测试只改指不删除」）。
 *
 * 目标实现：src/modules/b5b/mcp/upstream/upstream-http.js#fetchUpstream / assertSafeTarget
 * 与 session-http.js 的 mcp-session-id 采纳口径。
 *
 * 只使用 127.0.0.1 随机端口真实 node:http 双服务（A=原上游，B=第三方源）与真实 fetch，
 * allowPrivate:true 仅用于回环集成；断言失败信息只输出头名/计数，不输出头值。
 * 覆盖：跨源凭据剥离且不回填、同源保留、每跳 manual、方法改写矩阵、跳数上限、
 * allowPrivate=false 拒绝私网/元数据/非法协议/userinfo、被拒跳不发出、跨源不采纳会话 ID。
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';

import type { McpConfig } from '../src/modules/b5b/mcp/config.js';
import {
  MCP_PROTOCOL_VERSION,
  MCP_REDIRECT_LIMIT,
} from '../src/modules/b5b/mcp/upstream/constants.js';
import { HttpSession } from '../src/modules/b5b/mcp/upstream/session-http.js';
import {
  UpstreamError,
  assertSafeTarget,
  fetchUpstream,
} from '../src/modules/b5b/mcp/upstream/upstream-http.js';

const CREDENTIAL_HEADERS = [
  'authorization',
  'cookie',
  'x-test-key',
  'mcp-session-id',
  'last-event-id',
];
const REQUEST_HEADERS: Record<string, string> = {
  authorization: 'Bearer b7-sec-fake',
  cookie: 'sid=b7-sec-fake',
  'x-test-key': 'b7-sec-key',
  'mcp-session-id': 'b7-sec-session',
  'last-event-id': 'b7-sec-event',
};

type HitEntry = {
  server: string;
  method: string | undefined;
  path: string | undefined;
  headers: IncomingHttpHeaders;
  body: string;
};
type FetchCall = {
  url: string;
  options: { redirect?: string };
};
type RequestHandler = (req: IncomingMessage, res: ServerResponse, entry: HitEntry) => unknown;
type TestDeps = {
  MCP_PROTOCOL_VERSION: string;
  MCP_UPSTREAM_BODY_LIMIT: number;
  MCP_SERVER_VERSION: string;
  fetchImpl: (url: unknown, options?: unknown) => Promise<Response>;
  dnsLookup?: (host: string) => Promise<{ address: string; family: number }[]>;
};
type TestServer = {
  port: number;
  url: string;
  hits: HitEntry[];
  close: () => Promise<void>;
};

function makeDeps(calls: FetchCall[]): TestDeps {
  return {
    MCP_PROTOCOL_VERSION,
    MCP_UPSTREAM_BODY_LIMIT: 4 * 1024 * 1024,
    MCP_SERVER_VERSION: '0.0.0-test',
    fetchImpl: async (url, options) => {
      // 边界：上游 seam 形参为 unknown；本文件只记录 redirect 并转交真实 fetch。
      calls.push({ url: String(url), options: options as { redirect?: string } });
      return fetch(url as string | URL, options as RequestInit | undefined);
    },
  };
}

async function startServer(name: string, handler: RequestHandler): Promise<TestServer> {
  const hits: HitEntry[] = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const entry = {
      server: name,
      method: req.method,
      path: req.url,
      headers: { ...req.headers },
      body: Buffer.concat(chunks).toString('utf8'),
    };
    hits.push(entry);
    try {
      await handler(req, res, entry);
    } catch {
      if (!res.headersSent) res.writeHead(500);
      if (!res.writableEnded) res.end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address() as AddressInfo;
  return {
    port,
    url: `http://127.0.0.1:${port}`,
    hits,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

function requireServer(server: TestServer | null): TestServer {
  assert.ok(server, '目标服务必须已启动');
  return server;
}

/** 按注册顺序关闭测试服务（与逐个 await 等价）。 */
async function closeServers(...servers: TestServer[]): Promise<void> {
  for (const server of servers) await server.close();
}

function httpSessionConfig(): McpConfig {
  // HttpSession 只读取 headers/allowPrivate；其余字段补齐配置形状，运行期不参与。
  return {
    command: '',
    args: [],
    url: '',
    env: [],
    headers: [],
    allowPrivate: true,
    cwd: '',
    timeout: 3000,
  };
}

function redirect(res: ServerResponse, status: number, location?: string) {
  res.writeHead(status, location === undefined ? {} : { location }).end();
}

function noCredentials(hit: HitEntry, label: string) {
  const leaked = CREDENTIAL_HEADERS.filter((key) => hit.headers[key] !== undefined);
  assert.deepEqual(leaked, [], `${label} 不应收到：${leaked.join(',')}`);
}

function responseJson(res: ServerResponse, value: unknown = {}) {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify(value));
}

/* --------------------------- 跨源剥离与不回填 --------------------------- */

test('跨源 A→B（307×2）：凭据全部剥离且后续同源/回源都不恢复', async (t) => {
  let b: TestServer | null = null;
  const calls: FetchCall[] = [];
  const a = await startServer('A', (req, res, entry) => {
    if (entry.path === '/start') return redirect(res, 307, `${requireServer(b).url}/step`);
    if (entry.path === '/to-b') return redirect(res, 307, `${requireServer(b).url}/back`);
    if (entry.path === '/home') return responseJson(res);
    return responseJson(res);
  });
  b = await startServer('B', (req, res, entry) => {
    if (entry.path === '/step') return redirect(res, 307, `${requireServer(b).url}/final`);
    if (entry.path === '/final') return responseJson(res);
    if (entry.path === '/back') return redirect(res, 307, `${a.url}/home`);
    return responseJson(res);
  });
  t.after(() => closeServers(a, requireServer(b)));

  const deps = makeDeps(calls);
  const { response } = await fetchUpstream(deps, `${a.url}/start`, {
    allowPrivate: true,
    method: 'POST',
    headers: { ...REQUEST_HEADERS },
    body: '{"jsonrpc":"2.0","method":"tools/list","id":1}',
  });
  assert.equal(response.status, 200);
  assert.equal(calls.length, 3, 'A→B→B 共三跳');
  assert.ok(
    calls.every((call) => call.options.redirect === 'manual'),
    '每跳 redirect 必须为 manual',
  );
  const first = a.hits.find((hit) => hit.path === '/start');
  assert.ok(first, 'A 必须收到 /start');
  assert.deepEqual(
    CREDENTIAL_HEADERS.filter((key) => first.headers[key] !== undefined).sort(),
    [...CREDENTIAL_HEADERS].sort(),
    '首跳带齐凭据',
  );
  const step = b.hits.find((hit) => hit.path === '/step');
  const final = b.hits.find((hit) => hit.path === '/final');
  assert.ok(step, 'B 必须收到 /step');
  assert.ok(final, 'B 必须收到 /final');
  noCredentials(step, 'B /step');
  noCredentials(final, 'B /final（同源后续跳）');
  assert.equal(step.method, 'POST', '307 保持方法');
  assert.equal(step.body, first.body, '307 保持 body');
  assert.equal(final.method, 'POST');
  assert.equal(final.body, first.body, '剥离后的头不得回填');

  // 跨源 B 再跳回 A：被剥离的头同样不得恢复。
  await fetchUpstream(deps, `${a.url}/to-b`, {
    allowPrivate: true,
    method: 'POST',
    headers: { ...REQUEST_HEADERS },
    body: '{"jsonrpc":"2.0","method":"initialize","id":2}',
  });
  const home = a.hits.find((hit) => hit.path === '/home');
  assert.ok(home, 'A 必须收到 /home');
  noCredentials(home, '回源 A /home');
});

test('同源 A/x→A/y：凭据保留且方法/body 保持', async (t) => {
  const calls: FetchCall[] = [];
  const a = await startServer('A', (req, res, entry) => {
    if (entry.path === '/x') return redirect(res, 307, '/y');
    return responseJson(res);
  });
  t.after(() => a.close());
  const body = '{"jsonrpc":"2.0","method":"tools/call","id":3}';
  await fetchUpstream(makeDeps(calls), `${a.url}/x`, {
    allowPrivate: true,
    method: 'POST',
    headers: { ...REQUEST_HEADERS },
    body,
  });
  const y = a.hits.find((hit) => hit.path === '/y');
  assert.ok(y, '同源跳转到 /y');
  assert.equal(y.method, 'POST');
  assert.equal(y.body, body);
  for (const key of ['authorization', 'cookie', 'x-test-key', 'mcp-session-id', 'last-event-id']) {
    assert.equal(y.headers[key], REQUEST_HEADERS[key], `同源保留 ${key}`);
  }
});

/* --------------------------- 方法改写矩阵 --------------------------- */

test('跨源 301/302/303 改 GET 丢 body，307/308 保持方法/body', async (t) => {
  const calls: FetchCall[] = [];
  const b = await startServer('B', (req, res) => responseJson(res));
  const a = await startServer('A', (req, res, entry) => {
    const status = Number(/^\/m-(\d{3})$/.exec(entry.path ?? '')?.[1]);
    return redirect(res, status, `${b.url}/hit-${status}`);
  });
  t.after(async () => {
    await a.close();
    await b.close();
  });
  const body = '{"jsonrpc":"2.0","method":"initialize","id":9}';
  for (const status of [301, 302, 303, 307, 308]) {
    b.hits.length = 0;
    await fetchUpstream(makeDeps(calls), `${a.url}/m-${status}`, {
      allowPrivate: true,
      method: 'POST',
      headers: { ...REQUEST_HEADERS },
      body,
    });
    const hit = b.hits.find((entry) => entry.path === `/hit-${status}`);
    assert.ok(hit, `${status} 应到达目标`);
    if ([301, 302, 303].includes(status)) {
      assert.equal(hit.method, 'GET', `${status} 改 GET`);
      assert.equal(hit.body, '', `${status} 丢弃 body`);
      assert.equal(hit.headers['content-type'], undefined, `${status} 无 content-type`);
    } else {
      assert.equal(hit.method, 'POST', `${status} 保持 POST`);
      assert.equal(hit.body, body, `${status} 保持 body`);
      assert.equal(hit.headers['content-type'], 'application/json');
    }
    noCredentials(hit, `${status} 跨源目标`);
  }
});

/* --------------------------- 跳数上限 --------------------------- */

test(`MCP_REDIRECT_LIMIT=${MCP_REDIRECT_LIMIT}：第 N 次重定向后的响应可成功，第 N+1 次不发请求`, async (t) => {
  const calls: FetchCall[] = [];
  const a = await startServer('A', (req, res, entry) => {
    const match = /^\/(ok|bad)-(\d+)$/.exec(entry.path ?? '');
    if (!match) return responseJson(res);
    const step = Number(match[2]);
    if (match[1] === 'ok' && step === MCP_REDIRECT_LIMIT) return responseJson(res);
    if (match[1] === 'bad' && step === MCP_REDIRECT_LIMIT + 1) return responseJson(res);
    return redirect(res, 307, `/${match[1]}-${step + 1}`);
  });
  t.after(() => a.close());
  const deps = makeDeps(calls);

  const ok = await fetchUpstream(deps, `${a.url}/ok-0`, {
    allowPrivate: true,
    method: 'POST',
    headers: {},
    body: '{}',
  });
  assert.equal(ok.response.status, 200, '第 N 次重定向后响应可成功');
  assert.equal(calls.length, MCP_REDIRECT_LIMIT + 1, '恰好 N+1 次请求');
  assert.ok(calls.every((call) => call.options.redirect === 'manual'));

  calls.length = 0;
  a.hits.length = 0;
  await assert.rejects(
    () =>
      fetchUpstream(deps, `${a.url}/bad-0`, {
        allowPrivate: true,
        method: 'POST',
        headers: {},
        body: '{}',
      }),
    (err) => {
      assert.ok(err instanceof UpstreamError);
      assert.equal(err.code, 'upstream_protocol_error');
      assert.equal(err.message, '上游重定向次数过多');
      return true;
    },
  );
  assert.equal(calls.length, MCP_REDIRECT_LIMIT + 1, '第 N+1 次重定向在发出前报错');
  assert.deepEqual(
    a.hits.map((hit) => hit.path),
    ['/bad-0', '/bad-1', '/bad-2', '/bad-3'],
    '第 N+1 个目标 0 请求',
  );
});

/* --------------------------- assertSafeTarget --------------------------- */

test('assertSafeTarget：allowPrivate=false 拒绝回环/元数据/非法协议/userinfo，错误固定文案', async () => {
  const cases = [
    ['http://127.0.0.1:9/x', '上游地址被安全策略拒绝'],
    ['http://169.254.169.254/latest/meta-data/', '上游地址被安全策略拒绝'],
    ['http://192.0.2.1/x', '上游地址被安全策略拒绝'],
    ['ftp://b7-sec.example/x', '上游 URL 协议不支持'],
    ['http://user:pass@b7-sec.example/x', '上游 URL 不允许包含账号密码'],
    ['not-a-url', '上游 URL 不合法'],
  ];
  for (const [url, message] of cases) {
    await assert.rejects(
      () => assertSafeTarget(url),
      (err) => {
        assert.ok(err instanceof UpstreamError, `${url} 抛 UpstreamError`);
        assert.equal(err.code, 'upstream_unavailable');
        assert.equal(err.message, message);
        assert.ok(!String(err.message).includes('127.0.0.1'));
        assert.ok(!String(err.message).includes('169.254'));
        return true;
      },
    );
  }
  await assert.doesNotReject(() =>
    assertSafeTarget('http://127.0.0.1:9/x', { allowPrivate: true }),
  );
  await assert.doesNotReject(() => assertSafeTarget('http://93.184.216.34/x'));
});

test('fetchUpstream：下一跳被安全策略拒绝时该跳不发出，错误不回显目标 host/IP', async (t) => {
  const calls: FetchCall[] = [];
  const a = await startServer('A', (req, res, entry) => {
    if (entry.path === '/private') {
      return redirect(res, 302, 'http://169.254.169.254/latest/meta-data/');
    }
    if (entry.path === '/loopback') {
      return redirect(res, 302, `http://127.0.0.1:${a.port}/secret`);
    }
    return responseJson(res);
  });
  t.after(() => a.close());
  // 首跳使用合成公网域名（注入解析结果）；连接桩把它路由到本机 A 服务，
  // 这样 allowPrivate=false 下仍能验证「被拒绝的下一跳 0 请求」。
  const publicHost = 'mcp-public.example.test';
  const deps: TestDeps = {
    ...makeDeps(calls),
    dnsLookup: async (host: string) =>
      host === publicHost ? [{ address: '93.184.216.34', family: 4 }] : [],
  };
  deps.fetchImpl = async (url, options) => {
    // 边界：上游 seam 形参为 unknown；本文件只记录 redirect 并转交真实 fetch。
    calls.push({ url: String(url), options: options as { redirect?: string } });
    const parsed = new URL(String(url));
    return fetch(`${a.url}${parsed.pathname}`, options as RequestInit | undefined);
  };
  const base = `http://${publicHost}:${a.port}`;
  for (const path of ['/private', '/loopback']) {
    calls.length = 0;
    a.hits.length = 0;
    await assert.rejects(
      () =>
        fetchUpstream(deps, `${base}${path}`, {
          allowPrivate: false,
          method: 'POST',
          headers: {},
          body: '{}',
        }),
      (err: UpstreamError) => {
        assert.equal(err.code, 'upstream_unavailable');
        assert.equal(err.message, '上游地址被安全策略拒绝');
        assert.ok(!JSON.stringify(err).includes('169.254'));
        assert.ok(!JSON.stringify(err).includes('127.0.0.1'));
        assert.ok(!JSON.stringify(err).includes('/secret'));
        return true;
      },
    );
    assert.equal(calls.length, 1, '被拒绝的下一跳 0 请求');
    assert.equal(a.hits.length, 1, '只有首跳到达服务端');
  }
});

/* --------------------------- session ID 采纳 --------------------------- */

function jsonRpcResult(id: unknown, result: unknown) {
  return { jsonrpc: '2.0', id, result };
}

async function sessionDeps(calls: FetchCall[]) {
  return { ...makeDeps(calls), MCP_INIT_TIMEOUT_MS: 3000 };
}

test('同源跳转后的 mcp-session-id 可采纳并用于后续请求', async (t) => {
  const calls: FetchCall[] = [];
  const a = await startServer('A', (req, res, entry) => {
    const message = JSON.parse(entry.body || '{}');
    if (message.method === 'initialize') {
      if (entry.path === '/mcp') return redirect(res, 307, '/next');
      res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'sess-same' });
      res.end(JSON.stringify(jsonRpcResult(message.id, { protocolVersion: MCP_PROTOCOL_VERSION })));
      return;
    }
    res.writeHead(202).end();
  });
  t.after(() => a.close());
  const session = new HttpSession(
    await sessionDeps(calls),
    `${a.url}/mcp`,
    httpSessionConfig(),
    3000,
  );
  await session.initialize(3000);
  assert.equal(session.sessionId, 'sess-same', '同源响应可采纳会话 ID');
  const notification = a.hits.find(
    (hit) => JSON.parse(hit.body || '{}').method === 'notifications/initialized',
  );
  assert.ok(notification, '必须收到 notifications/initialized');
  assert.equal(notification.headers['mcp-session-id'], 'sess-same', '后续请求带上会话 ID');
});

test('跨源跳转后的 mcp-session-id 不采纳也不回填', async (t) => {
  const calls: FetchCall[] = [];
  let b: TestServer | null = null;
  const a = await startServer('A', (req, res, entry) => {
    const message = JSON.parse(entry.body || '{}');
    if (message.method === 'initialize') return redirect(res, 307, `${requireServer(b).url}/next`);
    res.writeHead(202).end();
  });
  b = await startServer('B', (req, res, entry) => {
    const message = JSON.parse(entry.body || '{}');
    res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'sess-evil' });
    res.end(JSON.stringify(jsonRpcResult(message.id, { protocolVersion: MCP_PROTOCOL_VERSION })));
  });
  t.after(async () => {
    await a.close();
    await b.close();
  });
  const session = new HttpSession(
    await sessionDeps(calls),
    `${a.url}/mcp`,
    httpSessionConfig(),
    3000,
  );
  await session.initialize(3000);
  assert.equal(session.sessionId, '', '不采纳跨源响应下发的会话 ID');
  const notification = a.hits.find(
    (hit) => JSON.parse(hit.body || '{}').method === 'notifications/initialized',
  );
  assert.ok(notification, '必须收到 notifications/initialized');
  assert.equal(notification.headers['mcp-session-id'], undefined, '后续请求不得回填跨源会话 ID');
  const evil = b.hits[0];
  assert.equal(evil.headers['mcp-session-id'], undefined, '跨源首跳不带原会话 ID');
});
