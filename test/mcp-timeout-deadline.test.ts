/*
 * A13：MCP 聚合成员 timeout 生效、连接/初始化/调用共享统一 deadline、多成员隔离与超时清理。
 * 全部内存 fake 上游 + 短超时；不真实网络。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createMcpUpstream } from '../src/modules/b5b/mcp/upstream/index.js';
import { createApi } from '../src/modules/b5b/mcp/upstream/api.js';
import { endpointTimeoutSeconds } from '../src/modules/b5b/mcp/gateway/handler.js';
import {
  abortableHang,
  createFakeMcpFetch,
  delayed,
  mcpRow,
  rpcOk,
} from './helpers/mcp-fake-upstream.ts';
import type { McpUpstreamRow } from '../src/modules/b5b/mcp/config.js';

function row(url: string, timeout: number): McpUpstreamRow {
  return mcpRow('http', url, timeout) as unknown as McpUpstreamRow;
}

function initResult() {
  return {
    protocolVersion: '2025-06-18',
    capabilities: { tools: {} },
    serverInfo: { name: 'fake', version: '1' },
  };
}

function makeUpstream(fetchImpl: unknown, initTimeout = 10_000) {
  return createMcpUpstream({
    fetchImpl: fetchImpl as never,
    MCP_INIT_TIMEOUT_MS: initTimeout,
    MCP_CALL_TIMEOUT_DEFAULT_MS: 60_000,
    MCP_CALL_TIMEOUT_MAX_MS: 300_000,
  });
}

function isNotify(method: string) {
  return method.startsWith('notifications/');
}

test('成员 timeout 生效：initialize 挂起按 upstream_timeout 结束，不沿用 10s 默认', async () => {
  let lastSignal: AbortSignal | undefined;
  const fetchImpl = createFakeMcpFetch((request) => {
    lastSignal = request.signal;
    if (isNotify(request.method)) return { status: 202 };
    if (request.method === 'initialize') return abortableHang(request.signal);
    return rpcOk(request.id, {});
  });
  const upstream = makeUpstream(fetchImpl);
  const started = Date.now();
  const outcome = await upstream.checkUpstream(row('http://member-a.example/mcp', 1));
  const elapsed = Date.now() - started;
  assert.notEqual(outcome.status, 'on');
  assert.equal(outcome.errorCode, 'upstream_timeout');
  assert.ok(elapsed >= 800 && elapsed < 1700, `耗时 ${elapsed}ms 应在成员 1s 预算内`);
  await delayed(50);
  assert.equal(lastSignal?.aborted, true, '超时后底层请求 signal 必须中止');
  assert.equal(JSON.stringify(outcome).includes('member-a.example'), false);
});

test('成员 timeout 生效：tools/list 挂起时工具列表刷新按预算超时', async () => {
  let listSignal: AbortSignal | undefined;
  const fetchImpl = createFakeMcpFetch((request) => {
    if (isNotify(request.method)) return { status: 202 };
    if (request.method === 'initialize') return rpcOk(request.id, initResult());
    if (request.method === 'tools/list') {
      listSignal = request.signal;
      return abortableHang(request.signal);
    }
    return rpcOk(request.id, {});
  });
  const upstream = makeUpstream(fetchImpl);
  const started = Date.now();
  await assert.rejects(
    upstream.fetchUpstreamTools(row('http://member-b.example/mcp', 1)),
    (err: { code?: string }) => err.code === 'upstream_timeout',
  );
  const elapsed = Date.now() - started;
  assert.ok(elapsed >= 800 && elapsed < 1700, `耗时 ${elapsed}ms`);
  await delayed(50);
  assert.equal(listSignal?.aborted, true);
});

test('成员 timeout 生效：tools/call 与端点 timeout 取更小值并清理连接', async () => {
  let callSignal: AbortSignal | undefined;
  const fetchImpl = createFakeMcpFetch((request) => {
    if (isNotify(request.method)) return { status: 202 };
    if (request.method === 'initialize') return rpcOk(request.id, initResult());
    if (request.method === 'tools/call') {
      callSignal = request.signal;
      return abortableHang(request.signal);
    }
    return rpcOk(request.id, {});
  });
  const upstream = makeUpstream(fetchImpl);
  // 成员 timeout 1s，调用 timeout 60s：取更小 1s。
  let started = Date.now();
  await assert.rejects(
    upstream.callUpstreamTool(
      row('http://member-c.example/mcp', 1),
      'echo',
      {},
      { timeoutMs: 60_000 },
    ),
    (err: { code?: string }) => err.code === 'upstream_timeout',
  );
  let elapsed = Date.now() - started;
  assert.ok(elapsed >= 800 && elapsed < 1700, `成员<端点 耗时 ${elapsed}ms`);
  await delayed(50);
  assert.equal(callSignal?.aborted, true);

  // 成员 timeout 5s，调用 timeout 1s：取更小 1s。
  started = Date.now();
  await assert.rejects(
    upstream.callUpstreamTool(
      row('http://member-c.example/mcp', 5),
      'echo',
      {},
      { timeoutMs: 1000 },
    ),
    (err: { code?: string }) => err.code === 'upstream_timeout',
  );
  elapsed = Date.now() - started;
  assert.ok(elapsed >= 800 && elapsed < 1700, `端点<成员 耗时 ${elapsed}ms`);
});

test('统一 deadline：初始化耗时计入预算，不叠加固定初始化超时', async () => {
  let listRequests = 0;
  const fetchImpl = createFakeMcpFetch(async (request) => {
    if (isNotify(request.method)) return { status: 202 };
    if (request.method === 'initialize') {
      await delayed(650, request.signal);
      return rpcOk(request.id, initResult());
    }
    if (request.method === 'tools/list') {
      listRequests += 1;
      return abortableHang(request.signal);
    }
    return rpcOk(request.id, {});
  });
  const upstream = makeUpstream(fetchImpl);
  const started = Date.now();
  await assert.rejects(
    upstream.fetchUpstreamTools(row('http://member-d.example/mcp', 5), { budgetMs: 1000 }),
    (err: { code?: string }) => err.code === 'upstream_timeout',
  );
  const elapsed = Date.now() - started;
  assert.ok(elapsed >= 850 && elapsed < 1500, `总耗时应受 1s 总预算约束：${elapsed}ms`);
  assert.equal(listRequests, 1, '初始化后剩余预算内发起 tools/list');
});

test('统一 deadline：初始化挂起时预算不被固定 10s 初始化超时覆盖', async () => {
  const fetchImpl = createFakeMcpFetch((request) => {
    if (isNotify(request.method)) return { status: 202 };
    if (request.method === 'initialize') return abortableHang(request.signal);
    return rpcOk(request.id, {});
  });
  const upstream = makeUpstream(fetchImpl, 10_000);
  const started = Date.now();
  const outcome = await upstream.checkUpstream(row('http://member-e.example/mcp', 5), {
    budgetMs: 300,
  });
  const elapsed = Date.now() - started;
  assert.equal(outcome.errorCode, 'upstream_timeout');
  assert.ok(elapsed >= 220 && elapsed < 900, `短预算立即生效：${elapsed}ms`);
});

test('多成员隔离：成员 A 超时不阻塞/影响成员 B 正常结果', async () => {
  const fetchImpl = createFakeMcpFetch(async (request) => {
    if (isNotify(request.method)) return { status: 202 };
    if (request.url.includes('slow-a.example')) {
      if (request.method === 'initialize') return abortableHang(request.signal);
      return rpcOk(request.id, {});
    }
    if (request.method === 'initialize') return rpcOk(request.id, initResult());
    if (request.method === 'tools/list') {
      return rpcOk(request.id, {
        tools: [{ name: 'b-tool', inputSchema: { type: 'object', properties: {} } }],
      });
    }
    return rpcOk(request.id, {});
  });
  const upstream = makeUpstream(fetchImpl);
  const slow = upstream.checkUpstream(row('http://slow-a.example/mcp', 1));
  const bStarted = Date.now();
  const fast = await upstream.checkUpstream(row('http://fast-b.example/mcp', 1));
  const bElapsed = Date.now() - bStarted;
  assert.equal(fast.status, 'on');
  assert.equal(fast.toolCount, 1);
  assert.ok(bElapsed < 400, `成员 B 不应等待成员 A：${bElapsed}ms`);
  const slowOutcome = await slow;
  assert.equal(slowOutcome.errorCode, 'upstream_timeout');
});

function stdioRow(timeout: number): McpUpstreamRow {
  const base = mcpRow('stdio', '', timeout);
  return {
    transport: 'stdio',
    config: { ...base.config, command: 'fake-mcp', args: ['--shared'] },
  } as unknown as McpUpstreamRow;
}

function makeFakeStdioSpawn() {
  const children: Array<{ writes: string[]; killed: boolean }> = [];
  const spawnImpl = () => {
    const record = { writes: [] as string[], killed: false };
    children.push(record);
    const child = {
      exitCode: null as number | null,
      stdin: {
        write(chunk: string) {
          record.writes.push(chunk);
          return true;
        },
        on: () => child,
      },
      stdout: { on: () => child },
      stderr: { on: () => child },
      on: () => child,
      once: () => child,
      kill() {
        record.killed = true;
        child.exitCode = 0;
        return true;
      },
    };
    return child;
  };
  return { spawnImpl, children };
}

function makeFakeWs(openDelayMs: number) {
  const states: FakeWs[] = [];
  class FakeWs {
    url: string;
    readyState = 0;
    sent: string[] = [];
    closed = false;
    private listeners = new Map<string, Array<(event: { data?: unknown }) => void>>();
    private timer: ReturnType<typeof setTimeout> | undefined;
    constructor(url: string) {
      this.url = String(url);
      states.push(this);
      this.timer = setTimeout(() => {
        if (this.closed) return;
        this.readyState = 1;
        this.emit('open');
      }, openDelayMs);
      if (typeof this.timer.unref === 'function') this.timer.unref();
    }
    addEventListener(event: string, listener: (event: { data?: unknown }) => void) {
      const list = this.listeners.get(event) || [];
      list.push(listener);
      this.listeners.set(event, list);
    }
    emit(event: string, data: { data?: unknown } = {}) {
      for (const listener of [...(this.listeners.get(event) || [])]) listener(data);
    }
    send(data: string) {
      this.sent.push(data);
    }
    close() {
      if (this.closed) return;
      this.closed = true;
      this.readyState = 3;
      if (this.timer) clearTimeout(this.timer);
      this.emit('close');
    }
  }
  return { FakeWs, states };
}

function makeWsUpstream(FakeWs: unknown) {
  return createMcpUpstream({
    fetchImpl: async () => {
      throw new Error('ws 测试不应调用 fetch');
    },
    WebSocketImpl: FakeWs as never,
    MCP_INIT_TIMEOUT_MS: 10_000,
    MCP_CALL_TIMEOUT_DEFAULT_MS: 60_000,
    MCP_CALL_TIMEOUT_MAX_MS: 300_000,
  });
}

function wsRow(): McpUpstreamRow {
  const base = mcpRow('ws', 'ws://127.0.0.1:9/ws', 1);
  return {
    transport: 'ws',
    config: { ...base.config, allowPrivate: true },
  } as unknown as McpUpstreamRow;
}

test('stdio 串行锁等待受统一 deadline 约束：后序超时返回且不进入执行', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-mcp-lock-'));
  try {
    const { spawnImpl, children } = makeFakeStdioSpawn();
    const upstream = createMcpUpstream({
      fetchImpl: async () => {
        throw new Error('stdio 测试不应调用 fetch');
      },
      spawnImpl: spawnImpl as never,
      dataDir: dir,
      MCP_INIT_TIMEOUT_MS: 10_000,
      MCP_CALL_TIMEOUT_DEFAULT_MS: 60_000,
      MCP_CALL_TIMEOUT_MAX_MS: 300_000,
    });
    const first = upstream.checkUpstream(stdioRow(2));
    const waitDeadline = Date.now() + 1000;
    while (children.length === 0 && Date.now() < waitDeadline) await delayed(5);
    assert.equal(children.length, 1, '首个调用应已启动并持有串行锁');
    const started = Date.now();
    const second = await upstream.checkUpstream(stdioRow(1));
    const elapsed = Date.now() - started;
    assert.equal(second.errorCode, 'upstream_timeout');
    assert.ok(elapsed >= 850 && elapsed < 1500, `锁等待应在约 1s 超时：${elapsed}ms`);
    assert.equal(children.length, 1, '等待锁超时不得启动新进程');
    assert.equal(children[0].writes.length, 1, '后序调用不得写入前序进程');
    const firstOutcome = await first;
    assert.equal(firstOutcome.errorCode, 'upstream_timeout');
    assert.equal(children[0].killed, true, '首项超时后应回收进程');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('HTTP 404 重试共享剩余预算：重试初始化耗尽预算后不再外呼', async () => {
  const calls: Array<{ method: string; signal?: AbortSignal }> = [];
  let initCount = 0;
  let callCount = 0;
  const fetchImpl = createFakeMcpFetch(async (request) => {
    calls.push({ method: request.method, signal: request.signal });
    if (isNotify(request.method)) return { status: 202 };
    if (request.method === 'initialize') {
      initCount += 1;
      if (initCount === 1) return rpcOk(request.id, initResult());
      return abortableHang(request.signal);
    }
    if (request.method === 'tools/call') {
      callCount += 1;
      await delayed(700, request.signal);
      return { status: 404, bodyText: '' };
    }
    return rpcOk(request.id, {});
  });
  const upstream = makeUpstream(fetchImpl);
  const started = Date.now();
  await assert.rejects(
    upstream.callUpstreamTool(row('http://retry.example/mcp', 1), 'echo', {}),
    (err: { code?: string }) => err.code === 'upstream_timeout',
  );
  const elapsed = Date.now() - started;
  assert.ok(elapsed >= 850 && elapsed < 1450, `404 重试受 1s 预算约束：${elapsed}ms`);
  assert.equal(initCount, 2, '应在剩余预算内发起一次重试初始化');
  assert.equal(callCount, 1, '重试初始化耗尽预算后不得重发 tools/call');
  const totalCalls = calls.length;
  await delayed(120);
  assert.equal(calls.length, totalCalls, '超时后不再发起新请求');
  assert.equal(calls.at(-1)?.signal?.aborted, true, '重试初始化请求被中止');
});

test('openSession 初始化超时：迟到响应被丢弃、会话关闭且不再发 tools/list', async () => {
  let fetchCalls = 0;
  let initCalls = 0;
  let listCalls = 0;
  let initSignal: AbortSignal | undefined;
  const fetchImpl = createFakeMcpFetch(async (request) => {
    fetchCalls += 1;
    if (isNotify(request.method)) return { status: 202 };
    if (request.method === 'initialize') {
      initCalls += 1;
      initSignal = request.signal;
      await new Promise((resolve) => setTimeout(resolve, 800));
      return rpcOk(request.id, initResult());
    }
    if (request.method === 'tools/list') {
      listCalls += 1;
      return rpcOk(request.id, { tools: [] });
    }
    return rpcOk(request.id, {});
  });
  const upstream = makeUpstream(fetchImpl);
  const started = Date.now();
  await assert.rejects(
    upstream.fetchUpstreamTools(row('http://late-init.example/mcp', 5), { budgetMs: 300 }),
    (err: { code?: string }) => err.code === 'upstream_timeout',
  );
  const elapsed = Date.now() - started;
  assert.ok(elapsed >= 220 && elapsed < 800, `应按 300ms 预算超时：${elapsed}ms`);
  await delayed(20);
  assert.equal(initSignal?.aborted, true, '初始化请求应被中止');
  await delayed(700);
  assert.equal(listCalls, 0, '超时后迟到初始化不得继续 tools/list');
  assert.equal(fetchCalls, initCalls, '仅发生初始化外呼');
});

test('WS 慢连接 + 初始化挂起共享统一 deadline，超时后关闭连接且不继续请求', async () => {
  const { FakeWs, states } = makeFakeWs(600);
  const upstream = makeWsUpstream(FakeWs);
  const started = Date.now();
  await assert.rejects(
    upstream.fetchUpstreamTools(wsRow()),
    (err: { code?: string }) => err.code === 'upstream_timeout',
  );
  const elapsed = Date.now() - started;
  assert.ok(elapsed >= 850 && elapsed < 1400, `连接+初始化不叠加：${elapsed}ms`);
  assert.equal(states.length, 1);
  assert.equal(states[0].closed, true, '超时后关闭 WebSocket');
  const methods = states[0].sent.map((raw) => JSON.parse(raw).method);
  assert.deepEqual(methods, ['initialize']);
  await delayed(120);
  assert.deepEqual(
    states[0].sent.map((raw) => JSON.parse(raw).method),
    ['initialize'],
  );
});

test('WS 连接阶段 openSession 超时：立即关闭 socket 且不建立连接', async () => {
  const { FakeWs, states } = makeFakeWs(5000);
  const upstream = makeWsUpstream(FakeWs);
  const started = Date.now();
  await assert.rejects(
    upstream.fetchUpstreamTools(wsRow()),
    (err: { code?: string }) => err.code === 'upstream_timeout',
  );
  const elapsed = Date.now() - started;
  assert.ok(elapsed >= 850 && elapsed < 1400, `连接超时约 1s：${elapsed}ms`);
  assert.equal(states.length, 1);
  assert.equal(states[0].closed, true, '连接超时关闭 socket');
  assert.equal(states[0].sent.length, 0);
});

type SseFetchCall = { method: string; signal?: AbortSignal; bodyMethod?: string };

function makeSlowSseFetch(encoder: TextEncoder, calls: SseFetchCall[]) {
  return async (_url: unknown, init: unknown) => {
    const options = init as { method?: string; signal?: AbortSignal; body?: string };
    const method = String(options?.method || 'GET').toUpperCase();
    let bodyMethod = '';
    if (options?.body) {
      try {
        bodyMethod = String(JSON.parse(String(options.body)).method || '');
      } catch {
        bodyMethod = '';
      }
    }
    calls.push({ method, signal: options?.signal, bodyMethod });
    if (method === 'GET') {
      await delayed(600, options?.signal);
      return {
        status: 200,
        headers: {
          get: (name: string) =>
            name.toLowerCase() === 'content-type' ? 'text/event-stream' : null,
        },
        body: new ReadableStream<Uint8Array>({
          start(ctrl) {
            ctrl.enqueue(encoder.encode('event: endpoint\ndata: /messages\n\n'));
          },
        }),
      };
    }
    return { status: 202, headers: { get: () => 'text/plain' }, body: null };
  };
}

test('SSE 慢连接 + 初始化挂起共享统一 deadline，超时中止事件流与请求', async () => {
  const encoder = new TextEncoder();
  const calls: SseFetchCall[] = [];
  const upstream = createMcpUpstream({
    fetchImpl: makeSlowSseFetch(encoder, calls) as never,
    MCP_INIT_TIMEOUT_MS: 10_000,
    MCP_SSE_ENDPOINT_WAIT_MS: 1000,
    MCP_CALL_TIMEOUT_DEFAULT_MS: 60_000,
    MCP_CALL_TIMEOUT_MAX_MS: 300_000,
  });
  const base = mcpRow('sse', 'http://127.0.0.1:9/sse', 1);
  const sseRow = {
    transport: 'sse',
    config: { ...base.config, allowPrivate: true },
  } as unknown as McpUpstreamRow;
  const started = Date.now();
  await assert.rejects(
    upstream.fetchUpstreamTools(sseRow),
    (err: { code?: string }) => err.code === 'upstream_timeout',
  );
  const elapsed = Date.now() - started;
  assert.ok(elapsed >= 850 && elapsed < 1400, `SSE 连接+初始化不叠加：${elapsed}ms`);
  const getCall = calls.find((call) => call.method === 'GET');
  const postInit = calls.find((call) => call.method === 'POST' && call.bodyMethod === 'initialize');
  assert.ok(getCall && postInit, '应建流并发出 initialize');
  await delayed(50);
  assert.equal(getCall.signal?.aborted, true, '超时后事件流被中止');
  assert.equal(postInit.signal?.aborted, true, '超时后 initialize 请求被中止');
  const totalCalls = calls.length;
  assert.equal(
    calls.some((call) => call.bodyMethod === 'tools/list'),
    false,
  );
  await delayed(120);
  assert.equal(calls.length, totalCalls, '超时后不再发起新请求');
});

test('成员 timeout >60s 不被聚合端点默认超时截断（成员 120s 预算生效）', async () => {
  let seenTimeout: unknown;
  const fakeSession = {
    request: async (_method: string, _params: unknown, options?: { timeoutMs?: unknown }) => {
      seenTimeout = options?.timeoutMs;
      return { result: { ok: true } };
    },
  };
  const deps = {
    now: Date.now,
    MCP_INIT_TIMEOUT_MS: 10_000,
    MCP_CALL_TIMEOUT_DEFAULT_MS: 60_000,
    MCP_CALL_TIMEOUT_MAX_MS: 300_000,
  };
  const tools = {
    openSession: async () => fakeSession,
    closeSessionAsync: async () => {},
    withStdioSerialization: async (_row: unknown, task: () => Promise<unknown>) => task(),
  };
  const api = createApi(deps as never, tools as never);
  await api.callUpstreamTool(
    row('http://member-h.example/mcp', 120),
    'echo',
    {},
    { timeoutMs: 300_000 },
  );
  assert.ok(
    Number(seenTimeout) > 60_000 && Number(seenTimeout) <= 120_000,
    `成员 120s 预算应生效：${String(seenTimeout)}`,
  );
  const admin = { crypto: { decryptSecret: () => JSON.stringify({ timeout: 120 }) } } as never;
  const base = {
    id: 1,
    slug: 's',
    name: 'n',
    path: '/mcp/s/s',
    builtin: false,
    enabled: true,
    directEnabled: true,
  };
  const resource = { ...base, type: 'resource', row: { config_cipher: 'cipher' } } as never;
  const aggregation = {
    ...base,
    type: 'aggregation',
    slug: 'g',
    path: '/mcp/g/g',
    row: { id: 1 },
  } as never;
  const builtin = { ...base, type: 'resource', builtin: true, row: null } as never;
  assert.equal(endpointTimeoutSeconds(admin, resource), 120);
  assert.equal(endpointTimeoutSeconds(admin, aggregation), 300, '聚合端点不再回退 60s 截断成员');
  assert.equal(endpointTimeoutSeconds(admin, builtin), 60);
});

test('外部 AbortSignal：中止 HTTP 工具列表/调用，底层请求 signal 立即中止', async () => {
  let listSignal: AbortSignal | undefined;
  const fetchImpl = createFakeMcpFetch(async (request) => {
    if (isNotify(request.method)) return { status: 202 };
    if (request.method === 'initialize') return rpcOk(request.id, initResult());
    if (request.method === 'tools/list') {
      listSignal = request.signal;
      return abortableHang(request.signal);
    }
    return rpcOk(request.id, {});
  });
  const upstream = makeUpstream(fetchImpl);
  const controller = new AbortController();
  const started = Date.now();
  const pending = upstream.fetchUpstreamTools(row('http://abort.example/mcp', 5), {
    signal: controller.signal,
  });
  setTimeout(() => controller.abort(), 30);
  await assert.rejects(pending, (err: { code?: string }) => err.code === 'upstream_timeout');
  assert.ok(Date.now() - started < 500, '取消不得等待成员预算');
  assert.equal(listSignal?.aborted, true);
  const callController = new AbortController();
  const callUpstream = makeUpstream(
    createFakeMcpFetch(async (request) => {
      if (isNotify(request.method)) return { status: 202 };
      if (request.method === 'initialize') return rpcOk(request.id, initResult());
      if (request.method === 'tools/call') return abortableHang(request.signal);
      return rpcOk(request.id, {});
    }),
  );
  const callPending = callUpstream.callUpstreamTool(
    row('http://abort.example/mcp', 5),
    'echo',
    {},
    { signal: callController.signal },
  );
  setTimeout(() => callController.abort(), 30);
  await assert.rejects(callPending, (err: { code?: string }) => err.code === 'upstream_timeout');
});

test('服务关闭 shutdownSignal：中止在途 HTTP/WS 上游并关闭连接', async () => {
  const shutdown = new AbortController();
  let httpSignal: AbortSignal | undefined;
  const upstream = createMcpUpstream({
    fetchImpl: createFakeMcpFetch((request) => {
      if (isNotify(request.method)) return { status: 202 };
      if (request.method === 'initialize') {
        httpSignal = request.signal;
        return abortableHang(request.signal);
      }
      return rpcOk(request.id, {});
    }) as never,
    MCP_INIT_TIMEOUT_MS: 10_000,
    shutdownSignal: shutdown.signal,
  });
  const pending = upstream.fetchUpstreamTools(row('http://down.example/mcp', 5));
  setTimeout(() => shutdown.abort(), 30);
  await assert.rejects(pending, (err: { code?: string }) => err.code === 'upstream_timeout');
  assert.equal(httpSignal?.aborted, true);

  const { FakeWs, states } = makeFakeWs(600);
  const wsShutdown = new AbortController();
  const wsUpstream = createMcpUpstream({
    fetchImpl: async () => {
      throw new Error('ws 测试不应调用 fetch');
    },
    WebSocketImpl: FakeWs as never,
    MCP_INIT_TIMEOUT_MS: 10_000,
    shutdownSignal: wsShutdown.signal,
  });
  const wsPending = wsUpstream.fetchUpstreamTools(wsRow());
  setTimeout(() => wsShutdown.abort(), 30);
  await assert.rejects(wsPending, (err: { code?: string }) => err.code === 'upstream_timeout');
  await delayed(30);
  assert.equal(states[0]?.closed, true, '关闭服务后 WS 连接被关闭');
});

test('服务关闭 shutdownSignal：中止在途 stdio 上游并回收子进程', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-mcp-abort-'));
  try {
    const { spawnImpl, children } = makeFakeStdioSpawn();
    const stdioShutdown = new AbortController();
    const stdioUpstream = createMcpUpstream({
      fetchImpl: async () => {
        throw new Error('stdio 测试不应调用 fetch');
      },
      spawnImpl: spawnImpl as never,
      dataDir: dir,
      MCP_INIT_TIMEOUT_MS: 10_000,
      shutdownSignal: stdioShutdown.signal,
    });
    const stdioPending = stdioUpstream.checkUpstream(stdioRow(5));
    const deadline = Date.now() + 1000;
    while (children.length === 0 && Date.now() < deadline) await delayed(5);
    stdioShutdown.abort();
    const outcome = await stdioPending;
    assert.notEqual(outcome.status, 'on');
    assert.equal(children[0]?.killed, true, '关闭服务后终止 stdio 子进程');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
