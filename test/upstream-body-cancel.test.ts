/*
 * 4.12.0 H01：MCP HTTP/SSE 与 TVBox 早退/抛错路径取消响应正文。
 *
 * 只注入 fetchImpl 返回带 cancel 探针的 Response；不发真实网络请求、不读写 DB。
 * 断言：cancel 被调用且正文流关闭；错误类别、文案、sessionExpired 语义不变；
 * 成功路径的正文读取不受影响。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import type { McpConfig } from '../src/modules/b5b/mcp/config.js';
import { MCP_PROTOCOL_VERSION } from '../src/modules/b5b/mcp/upstream/constants.js';
import { HttpSession } from '../src/modules/b5b/mcp/upstream/session-http.js';
import { SseSession } from '../src/modules/b5b/mcp/upstream/session-sse.js';
import type { UpstreamDeps } from '../src/modules/b5b/mcp/upstream/upstream-http.js';
import { UpstreamError } from '../src/modules/b5b/mcp/upstream/upstream-http.js';
import type { HttpError } from '../src/infra/errors.js';
import { fetchRemoteText } from '../src/modules/tvbox/core/index.js';
import { waitFor } from './helpers/outbound-testkit.ts';

const TARGET = 'http://unit.example.test/mcp';

type ProbeState = { cancels: number; closed: boolean };
type Probe = { state: ProbeState; stream: ReadableStream };
type ProbeResponse = { response: Response; state: ProbeState };
type HttpSessionCtor = new (
  deps: UpstreamDeps,
  target: string,
  config: McpConfig,
  timeoutMs?: number,
) => HttpSession;
type SseSessionCtor = new (
  deps: UpstreamDeps,
  target: string,
  config: McpConfig,
  timeoutMs?: number,
) => SseSession;

function cancelProbe(): Probe {
  const state: ProbeState = { cancels: 0, closed: false };
  const stream = new ReadableStream({
    start() {},
    cancel() {
      state.cancels += 1;
      state.closed = true;
    },
  });
  return { state, stream };
}

function probeResponse(status: number, contentType = 'application/json'): ProbeResponse {
  const probe = cancelProbe();
  const headers: Record<string, string> = contentType ? { 'content-type': contentType } : {};
  return { response: new Response(probe.stream, { status, headers }), state: probe.state };
}

function mcpConfig(overrides: Partial<McpConfig> = {}): McpConfig {
  return {
    command: '',
    args: [],
    url: TARGET,
    env: [],
    headers: [],
    allowPrivate: false,
    cwd: '',
    timeout: 1000,
    ...overrides,
  };
}

function mcpDeps(fetchImpl: (url: unknown, init?: unknown) => Promise<unknown>): UpstreamDeps {
  return {
    MCP_PROTOCOL_VERSION,
    MCP_UPSTREAM_BODY_LIMIT: 4 * 1024 * 1024,
    MCP_SERVER_VERSION: '0.0.0-test',
    MCP_INIT_TIMEOUT_MS: 1000,
    MCP_SSE_ENDPOINT_WAIT_MS: 50,
    MCP_SSE_MAX_RECONNECTS: 0,
    MCP_SSE_RECONNECT_BACKOFF_MS: 1,
    fetchImpl,
  } as UpstreamDeps;
}

/* ------------------------------ MCP HTTP ------------------------------ */

test('H01 MCP HTTP 400/404/非 2xx：抛错前取消正文，错误语义不变', async () => {
  for (const status of [400, 404, 500, 503]) {
    const { response, state } = probeResponse(status);
    const session = new (HttpSession as HttpSessionCtor)(
      mcpDeps(async () => response),
      TARGET,
      mcpConfig({ allowPrivate: true }),
      1000,
    );
    const error = await session.sendRaw({ jsonrpc: '2.0', id: 1, method: 'initialize' }).then(
      (): null => null,
      (err): UpstreamError => err,
    );
    assert.ok(error instanceof UpstreamError, `${status} 必须抛 UpstreamError`);
    assert.equal(error.message, `上游返回 HTTP ${status}`);
    assert.equal(state.cancels, 1, `${status} 必须取消正文一次`);
    assert.equal(state.closed, true, `${status} 正文流必须关闭`);
    if (status === 400 || status === 404) {
      assert.equal(error.sessionExpired, true);
      assert.equal(error.code, 'upstream_protocol_error');
    } else {
      assert.equal(error.sessionExpired, undefined);
      assert.equal(error.code, 'upstream_unavailable');
    }
  }
});

test('H01 MCP HTTP 成功路径：正文仍正常读取，不被误取消', async () => {
  const response = new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { ok: true } }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
  const session = new (HttpSession as HttpSessionCtor)(
    mcpDeps(async () => response),
    TARGET,
    mcpConfig({ allowPrivate: true }),
  );
  const message = await session.sendRaw({ jsonrpc: '2.0', id: 1, method: 'initialize' });
  assert.ok(message);
  assert.deepEqual(message.result, { ok: true });
});

/* ------------------------------- MCP SSE ------------------------------- */

test('H01 MCP SSE POST 非 2xx：抛错前取消正文，错误文案不变', async () => {
  const { response, state } = probeResponse(503);
  const session = new (SseSession as SseSessionCtor)(
    mcpDeps(async () => response),
    TARGET,
    mcpConfig({ allowPrivate: true }),
  );
  session.postUrl = 'http://unit.example.test/messages';
  session.streamActive = true;
  const error = await session.request('tools/list', {}).then(
    (): null => null,
    (err): UpstreamError => err,
  );
  assert.ok(error instanceof UpstreamError);
  assert.equal(error.code, 'upstream_unavailable');
  assert.equal(error.message, '上游消息接口返回 HTTP 503');
  assert.equal(state.cancels, 1);
  assert.equal(state.closed, true);
  assert.equal(session.pending.size, 0, '失败请求不得留下 pending');
});

test('H01 MCP SSE POST 成功但非 JSON：取消正文后继续等事件流结果', async () => {
  const { response, state } = probeResponse(202, 'text/plain');
  const session = new (SseSession as SseSessionCtor)(
    mcpDeps(async () => response),
    TARGET,
    mcpConfig({ allowPrivate: true }),
  );
  session.postUrl = 'http://unit.example.test/messages';
  session.streamActive = true;
  const pending = session.request('tools/list', {}, { timeoutMs: 5000 });
  await waitFor(() => state.cancels === 1);
  assert.equal(state.closed, true);
  session.close();
  await assert.rejects(pending, (err: UpstreamError) => err.code === 'upstream_unavailable');
});

test('H01 MCP SSE 事件流非 2xx / 非事件流 / 无正文：抛错前取消正文', async () => {
  const cases: Array<[ProbeResponse, string, string]> = [
    [probeResponse(502), 'upstream_unavailable', '上游事件流返回 HTTP 502'],
    [probeResponse(200, 'text/plain'), 'upstream_protocol_error', '上游没有返回事件流'],
  ];
  for (const [probe, code, message] of cases) {
    const session = new (SseSession as SseSessionCtor)(
      mcpDeps(async () => probe.response),
      TARGET,
      mcpConfig({ allowPrivate: true }),
    );
    const error = await session.openStream(500).then(
      (): null => null,
      (err): UpstreamError => err,
    );
    assert.ok(error instanceof UpstreamError);
    assert.equal(error.code, code);
    assert.equal(error.message, message);
    assert.equal(probe.state.cancels, 1, `${message} 必须取消正文一次`);
  }

  // 事件流响应但拿不到 reader（正文对象存在）：同样先取消再报错。
  const state = { cancels: 0 };
  const response = {
    status: 200,
    headers: new Headers({ 'content-type': 'text/event-stream' }),
    body: {
      getReader: (): undefined => undefined,
      cancel: async () => {
        state.cancels += 1;
      },
    },
  };
  const session = new (SseSession as SseSessionCtor)(
    mcpDeps(async () => response),
    TARGET,
    mcpConfig({ allowPrivate: true }),
  );
  const error = await session.openStream(500).then(
    (): null => null,
    (err): UpstreamError => err,
  );
  assert.equal(error?.message, '上游事件流为空');
  assert.equal(state.cancels, 1);
});

/* -------------------------------- TVBox -------------------------------- */

test('H01 TVBox 声明 content-length 超限：抛错前取消正文，超限文案不变', async () => {
  const probe = cancelProbe();
  const response = new Response(probe.stream, {
    status: 200,
    headers: { 'content-length': '9999', 'content-type': 'text/plain' },
  });
  const error = await fetchRemoteText('http://93.184.216.34/unit.json', {
    fetchImpl: async () => response,
    maxBytes: 1024,
  }).then(
    (): null => null,
    (err): HttpError => err,
  );
  assert.equal(error?.status, 502);
  assert.equal(error?.message, '源内容超过 1 KB');
  assert.equal(probe.state.cancels, 1);
  assert.equal(probe.state.closed, true);
});

test('H01 TVBox 成功路径：正文仍按上限读取，不被误取消', async () => {
  const result = await fetchRemoteText('http://93.184.216.34/unit.json', {
    fetchImpl: async () =>
      new Response('{"ok":true}', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    maxBytes: 1024,
  });
  assert.equal(result.text, '{"ok":true}');
});
