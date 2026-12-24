/*
 * A27：MCP HTTP 上游 SSE 响应流式增量匹配——事件跨 chunk/CRLF 边界、无关事件在前时
 * 命中即返回并中止读取、流正常结束但无匹配响应按协议错误、匹配前累计超上限截断。
 * 全部内存 ReadableStream 假上游，无真实网络；非 SSE JSON 路径回归见 upstream-body-cancel.test.ts。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { HttpSession } from '../src/modules/b5b/mcp/upstream/session-http.js';
import type { HttpSessionDeps } from '../src/modules/b5b/mcp/upstream/session-http.js';
import type { McpConfig } from '../src/modules/b5b/mcp/config.js';
import { MCP_PROTOCOL_VERSION } from '../src/modules/b5b/mcp/upstream/constants.js';
import { UpstreamError } from '../src/modules/b5b/mcp/upstream/upstream-http.js';
import type { UpstreamDeps } from '../src/modules/b5b/mcp/upstream/upstream-http.js';

const TARGET = 'http://unit.example.test/mcp';
const encoder = new TextEncoder();

function mcpConfig(): McpConfig {
  return {
    command: '',
    args: [],
    url: TARGET,
    env: [],
    headers: [],
    allowPrivate: true,
    cwd: '',
    timeout: 5,
  };
}

function deps(
  fetchImpl: (url: unknown, init?: unknown) => Promise<unknown>,
  overrides: Partial<UpstreamDeps> = {},
): HttpSessionDeps {
  return {
    MCP_PROTOCOL_VERSION,
    MCP_UPSTREAM_BODY_LIMIT: 4 * 1024 * 1024,
    MCP_UPSTREAM_SSE_EVENT_LIMIT: 1024 * 1024,
    MCP_SERVER_VERSION: '0.0.0-test',
    MCP_INIT_TIMEOUT_MS: 1000,
    MCP_SSE_ENDPOINT_WAIT_MS: 50,
    MCP_SSE_MAX_RECONNECTS: 0,
    MCP_SSE_RECONNECT_BACKOFF_MS: 1,
    fetchImpl,
    ...overrides,
  } as unknown as HttpSessionDeps;
}

interface ProbeStream {
  stream: ReadableStream<Uint8Array>;
  state: { cancels: number };
}

/** 可观测 cancel 的内存 SSE 流：chunks 依次入队，closed=true 后关闭。 */
function sseProbeStream(): {
  probe: ProbeStream;
  enqueue: (text: string) => void;
  close: () => void;
} {
  const state = { cancels: 0 };
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  const stream = new ReadableStream<Uint8Array>({
    start(ctrl) {
      controller = ctrl;
    },
    cancel() {
      state.cancels += 1;
    },
  });
  return {
    probe: { stream, state },
    // 命中匹配后实现会立即取消底层流；后续写入撞上已取消状态时静默忽略。
    enqueue: (text: string) => {
      try {
        controller?.enqueue(encoder.encode(text));
      } catch {
        /* stream already cancelled/closed */
      }
    },
    close: () => {
      try {
        controller?.close();
      } catch {
        /* already closed */
      }
    },
  };
}

function sseResponse(probe: ProbeStream): Response {
  return new Response(probe.stream as unknown as ReadableStream, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

function sseEventText(id: number, result: unknown, lines = '\n', sep = '\n') {
  const json = JSON.stringify({ jsonrpc: '2.0', id, result });
  return `event: message${lines}data: ${json}${lines}${sep}`;
}

test('A27 HTTP 上游 SSE：无关事件在前、流保持打开时命中即返回并取消读取', async () => {
  const { probe, enqueue } = sseProbeStream();
  let fetches = 0;
  const session = new HttpSession(
    deps(async () => {
      fetches += 1;
      return sseResponse(probe);
    }),
    TARGET,
    mcpConfig(),
    5000,
  );
  enqueue(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', method: 'x/other' })}\n\n`);
  enqueue(sseEventText(999, { ignored: true }));
  const pending = session.sendRaw({ jsonrpc: '2.0', id: 7, method: 'tools/call' });
  // 匹配响应稍后到达，流不关闭：命中即返回（旧实现会等整个 body）。
  await new Promise((resolve) => setTimeout(resolve, 30));
  enqueue(sseEventText(7, { ok: true }));
  const reply = await pending;
  assert.equal(fetches, 1);
  assert.ok(reply);
  assert.equal(reply.id, 7);
  assert.deepEqual(reply.result, { ok: true });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(probe.state.cancels, 1, '命中后必须取消底层读取');
});

test('A27 HTTP 上游 SSE：事件跨 chunk/CRLF 边界仍正确匹配', async () => {
  const json = JSON.stringify({ jsonrpc: '2.0', id: 3, result: { ok: 'split' } });
  // 断点落在 data: 行中间与 CRLF 分隔符中间（字节级切块）。
  const chunks = [
    `event: message\r\nda`,
    `ta: ${json.slice(0, 20)}`,
    `${json.slice(20)}\r`,
    `\n\r`,
    `\n`,
  ];
  const { probe, enqueue, close } = sseProbeStream();
  const session = new HttpSession(
    deps(async () => sseResponse(probe)),
    TARGET,
    mcpConfig(),
    5000,
  );
  const pending = session.sendRaw({ jsonrpc: '2.0', id: 3, method: 'tools/list' });
  // 等 fetch→getReader 建立后再分块写入（Response 构造期的入队会被丢弃）。
  await new Promise((resolve) => setTimeout(resolve, 30));
  for (const chunk of chunks) {
    enqueue(chunk);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  close();
  const reply = await pending;
  assert.ok(reply);
  assert.equal(reply.id, 3);
  assert.deepEqual(reply.result, { ok: 'split' });
});

test('A27 流正常结束但无匹配响应：upstream_protocol_error', async () => {
  const { probe, enqueue, close } = sseProbeStream();
  const session = new HttpSession(
    deps(async () => sseResponse(probe)),
    TARGET,
    mcpConfig(),
    5000,
  );
  enqueue(sseEventText(42, { other: true }));
  close();
  const error = await session.sendRaw({ jsonrpc: '2.0', id: 1, method: 'tools/list' }).then(
    (): null => null,
    (err: unknown): UpstreamError => err as UpstreamError,
  );
  assert.ok(error instanceof UpstreamError);
  assert.equal(error.code, 'upstream_protocol_error');
  assert.equal(error.message, '上游事件流没有返回 JSON-RPC 响应');
});

test('A27 SSE 匹配前累计超上限：upstream_response_too_large 且读取被取消', async () => {
  const { probe, enqueue } = sseProbeStream();
  const session = new HttpSession(
    deps(async () => sseResponse(probe), { MCP_UPSTREAM_SSE_EVENT_LIMIT: 64 }),
    TARGET,
    mcpConfig(),
    5000,
  );
  enqueue(sseEventText(999, { ignored: true }));
  const pending = session.sendRaw({ jsonrpc: '2.0', id: 1, method: 'tools/list' }).then(
    (): null => null,
    (err: unknown): UpstreamError => err as UpstreamError,
  );
  await new Promise((resolve) => setTimeout(resolve, 20));
  enqueue(`event: message\ndata: ${'x'.repeat(200)}\n\n`);
  const error = await pending;
  assert.ok(error instanceof UpstreamError);
  assert.equal(error.code, 'upstream_response_too_large');
  assert.equal(probe.state.cancels, 1, '超限后必须取消底层读取');
});

test('A27 持续有数据的 SSE 流仍按预算超时（upstream_timeout）', async () => {
  const { probe, enqueue } = sseProbeStream();
  let lastSignal: AbortSignal | undefined;
  const session = new HttpSession(
    deps(async (_url, init) => {
      lastSignal = (init as { signal?: AbortSignal })?.signal;
      return sseResponse(probe);
    }),
    TARGET,
    mcpConfig(),
    300,
  );
  enqueue(sseEventText(999, { noise: true }));
  const pending = session.sendRaw({ jsonrpc: '2.0', id: 1, method: 'tools/list' }).then(
    (): null => null,
    (err: unknown): UpstreamError => err as UpstreamError,
  );
  // 上游持续发无关事件、永不发匹配响应：必须在预算内超时而非等待流结束。
  const timer = setInterval(() => enqueue(sseEventText(999, { noise: true })), 50);
  const started = Date.now();
  const error = await pending;
  clearInterval(timer);
  const elapsed = Date.now() - started;
  assert.ok(error instanceof UpstreamError);
  assert.equal(error.code, 'upstream_timeout');
  assert.ok(elapsed < 1500, `耗时 ${elapsed}ms 应接近 300ms 预算`);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(lastSignal?.aborted, true, '超时后底层请求 signal 必须中止');
  assert.equal(probe.state.cancels >= 1, true, '超时后必须取消底层读取');
});
