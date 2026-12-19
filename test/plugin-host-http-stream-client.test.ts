import assert from 'node:assert/strict';
import test from 'node:test';
import { createPluginHostContext, type HostCtx } from './helpers/plugin-host-fixtures.ts';
import {
  httpRequest,
  installEntryPlugin,
  jsonBody,
  listenTestServer,
} from './helpers/plugin-host-http-fixtures.ts';
import { startMockUpstream } from './helpers/plugin-mock-sse-upstream.ts';
import { hostStreamEntry } from './helpers/plugin-host-stream-fixtures.ts';
import { createPluginHostAuditLogger } from '../src/modules/plugin-host/audit.js';
import { dispatchHostApi } from '../src/modules/plugin-host/host-api.js';
import type { HostApiContext, HostApiPluginIdentity } from '../src/modules/plugin-host/host-api.js';

async function waitUntil(fn: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!fn()) {
    if (Date.now() > deadline) throw new Error('waitUntil timeout');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function streamPermissions(port: number): Record<string, unknown> {
  return {
    network: [`127.0.0.1:${port}`],
    allowPrivateNetwork: true,
    hostApi: ['http.request', 'log.write'],
  };
}

async function setupStream(ctx: HostCtx, mockPort: number, id = 'zz-hs') {
  await installEntryPlugin(ctx, id, hostStreamEntry(mockPort), {
    permissions: streamPermissions(mockPort),
  });
  return listenTestServer(ctx);
}

function auditDetails(ctx: HostCtx, action: string) {
  return ctx.audit(action).map((row) => ({
    ...row,
    detail: row.detail as Record<string, unknown>,
  }));
}

async function checkStreamBasics(port: number): Promise<void> {
  const got = await httpRequest(port, 'GET', '/plugin-http/zz-hs/get');
  assert.equal(got.status, 200, got.text);
  const gotBody = jsonBody(got) as {
    status: number;
    headers: Record<string, string>;
    keys: string[];
    text: string;
  };
  assert.equal(gotBody.status, 200);
  assert.deepEqual(gotBody.keys, ['abort', 'body', 'headers', 'status']);
  assert.equal(gotBody.headers['content-type'], 'application/json');
  assert.ok(gotBody.text.includes('"from":"mock"'));
  const head = jsonBody(await httpRequest(port, 'GET', '/plugin-http/zz-hs/head')) as {
    status: number;
    total: number;
  };
  assert.equal(head.status, 200);
  assert.equal(head.total, 0);
  const empty = jsonBody(await httpRequest(port, 'GET', '/plugin-http/zz-hs/empty')) as {
    status: number;
    total: number;
  };
  assert.equal(empty.status, 204);
  assert.equal(empty.total, 0);
  const nm = jsonBody(await httpRequest(port, 'GET', '/plugin-http/zz-hs/not-modified')) as {
    status: number;
    total: number;
  };
  assert.equal(nm.status, 304);
  assert.equal(nm.total, 0);
  const binary = jsonBody(await httpRequest(port, 'GET', '/plugin-http/zz-hs/binary')) as {
    status: number;
    bytes: number[];
  };
  assert.equal(binary.status, 200);
  assert.deepEqual(binary.bytes, [0, 1, 2, 3, 255, 254]);
  const sse = await httpRequest(port, 'GET', '/plugin-http/zz-hs/sse');
  assert.equal(sse.status, 200);
  assert.ok(String(sse.headers['content-type']).includes('text/event-stream'));
  assert.ok(sse.text.includes('data: {"n":1}') && sse.text.includes('[DONE]'));
  const big = jsonBody(await httpRequest(port, 'GET', '/plugin-http/zz-hs/big')) as {
    status: number;
    total: number;
    chunks: number;
    maxChunk: number;
  };
  assert.equal(big.status, 200);
  assert.equal(big.total, 6 * 1024 * 1024);
  assert.ok(big.chunks >= 384, String(big.chunks));
  assert.ok(big.maxChunk > 0 && big.maxChunk <= 16 * 1024);
  const both = jsonBody(await httpRequest(port, 'GET', '/plugin-http/zz-hs/both')) as {
    requestStatus: number;
    streamStatus: number;
  };
  assert.equal(both.requestStatus, 200);
  assert.equal(both.streamStatus, 200);
}

test('AC-09 host.http.stream：返回契约、GET/HEAD/204/304、SSE/二进制/大响应与状态透传', async (t) => {
  const mock = await startMockUpstream(t);
  const ctx = await createPluginHostContext(t);
  const port = await setupStream(ctx, mock.port);
  await checkStreamBasics(port);
});

test('AC-09 host.http.stream：字符串/Uint8Array/AsyncIterable 流式请求体 >1 MiB 无死锁', async (t) => {
  const mock = await startMockUpstream(t);
  const ctx = await createPluginHostContext(t);
  const port = await setupStream(ctx, mock.port, 'zz-hs-body');
  const str = jsonBody(await httpRequest(port, 'GET', '/plugin-http/zz-hs-body/post-string')) as {
    status: number;
    text: string;
  };
  assert.equal(str.status, 200);
  assert.equal((JSON.parse(str.text) as { length: number }).length, 1_100_000);
  const bytes = jsonBody(await httpRequest(port, 'GET', '/plugin-http/zz-hs-body/post-bytes')) as {
    status: number;
    text: string;
  };
  assert.equal(bytes.status, 200);
  assert.equal((JSON.parse(bytes.text) as { length: number }).length, 1_200_000);
  const iterable = jsonBody(
    await httpRequest(port, 'GET', '/plugin-http/zz-hs-body/post-iterable'),
  ) as {
    status: number;
    text: string;
  };
  assert.equal(iterable.status, 200);
  assert.equal((JSON.parse(iterable.text) as { length: number }).length, 70 * 16384);
  const echoHits = mock.hits.filter((hit) => hit.url === '/echo-body');
  assert.equal(echoHits.length, 3);
  assert.deepEqual(
    echoHits.map((hit) => hit.bodyLength).sort((a, b) => a - b),
    [1_100_000, 1_146_880, 1_200_000],
  );
  const headers = jsonBody(await httpRequest(port, 'GET', '/plugin-http/zz-hs-body/headers')) as {
    serverSeen: Record<string, string>;
  };
  assert.equal(headers.serverSeen.authorization, 'Bearer up-secret');
  assert.equal(headers.serverSeen['x-trace'], 'keep');
});

test('AC-09 host.http.stream 入参拒绝与错误分类：invalid_params/network_denied', async (t) => {
  const mock = await startMockUpstream(t);
  const ctx = await createPluginHostContext(t);
  const port = await setupStream(ctx, mock.port, 'zz-hs-bad');
  for (const [route, expected] of [
    ['/invalid', 'invalid_params'],
    ['/invalid-url', 'network_denied'],
    ['/invalid-method', 'invalid_params'],
    ['/get-body', 'invalid_params'],
    ['/unknown-field', 'invalid_params'],
    ['/bad-header', 'invalid_params'],
    ['/internal-field', 'invalid_params'],
  ] as Array<[string, string]>) {
    const res = await httpRequest(port, 'GET', `/plugin-http/zz-hs-bad${route}`);
    assert.equal(res.status, 200, res.text);
    const body = jsonBody(res) as { errorCode?: string; errorMessage?: string };
    assert.equal(body.errorCode, expected, `${route} ${res.text}`);
    assert.equal(String(body.errorMessage).includes('127.0.0.1'), false);
    assert.equal(String(body.errorMessage).includes('up-secret'), false);
  }
  assert.equal(mock.hits.length, 0);
  const denied = auditDetails(ctx, 'plugin_host.api_denied');
  assert.ok(
    denied.some(
      (row) => row.detail.method === 'http.stream' && row.detail.reason === 'invalid_params',
    ),
  );
  assert.ok(
    denied.some(
      (row) => row.detail.method === 'http.stream' && row.detail.reason === 'network_denied',
    ),
  );
});

test('AC-09 host.http.stream 审计：http_stream 字段白名单/节流，且 http_request 仍适用', async (t) => {
  const mock = await startMockUpstream(t);
  const ctx = await createPluginHostContext(t);
  const port = await setupStream(ctx, mock.port, 'zz-hs-audit');
  await httpRequest(port, 'GET', '/plugin-http/zz-hs-audit/get');
  await httpRequest(port, 'GET', '/plugin-http/zz-hs-audit/get');
  const rows = auditDetails(ctx, 'plugin_host.http_stream');
  assert.equal(rows.length, 1, 'same plugin/result/category throttled 60s');
  const detail = rows[0].detail;
  assert.deepEqual(Object.keys(detail).sort(), [
    'durationMs',
    'errorCategory',
    'method',
    'pluginId',
    'requestBytes',
    'responseBytes',
    'result',
    'status',
    'streamed',
    'version',
  ]);
  assert.equal(detail.method, 'http.stream');
  assert.equal(detail.result, 'ok');
  assert.equal(detail.errorCategory, 'none');
  assert.equal(detail.status, 200);
  assert.equal(detail.streamed, true);
  assert.equal(JSON.stringify(rows[0]).includes('/json'), false);
  assert.equal(JSON.stringify(rows[0]).includes('127.0.0.1'), false);
  ctx.clock.advance(60_001);
  await httpRequest(port, 'GET', '/plugin-http/zz-hs-audit/get');
  assert.equal(auditDetails(ctx, 'plugin_host.http_stream').length, 2);
  assert.ok(auditDetails(ctx, 'plugin_host.http_request').length >= 1);
});

test('AC-09/AC-08 host.http.stream abort()/break/signal 中止上游并释放，无重试', async (t) => {
  const mock = await startMockUpstream(t);
  const ctx = await createPluginHostContext(t);
  const port = await setupStream(ctx, mock.port, 'zz-hs-abort');
  const method = await httpRequest(port, 'GET', '/plugin-http/zz-hs-abort/abort-method');
  assert.equal(method.status, 200, method.text);
  const methodBody = jsonBody(method) as { first: boolean; after: string };
  assert.equal(methodBody.first, true);
  assert.equal(methodBody.after, 'done');
  const broken = jsonBody(
    await httpRequest(port, 'GET', '/plugin-http/zz-hs-abort/abort-break'),
  ) as {
    count: number;
  };
  assert.equal(broken.count, 1);
  const signaled = jsonBody(
    await httpRequest(port, 'GET', '/plugin-http/zz-hs-abort/abort-signal'),
  ) as {
    first: boolean;
    aborted: boolean;
    done: boolean;
  };
  assert.equal(signaled.first, true);
  assert.equal(signaled.aborted, true);
  assert.equal(signaled.done, true);
  await waitUntil(() => mock.aborted.filter((path) => path === '/slow-sse').length >= 3);
  assert.equal(mock.hits.filter((hit) => hit.url === '/slow-sse').length, 3);
  const abortedRows = auditDetails(ctx, 'plugin_host.http_stream').filter(
    (row) => row.detail.result === 'aborted',
  );
  assert.ok(abortedRows.length >= 1);
  assert.equal(abortedRows[0].detail.errorCategory, 'client_aborted');
  assert.equal((await httpRequest(port, 'GET', '/plugin-http/zz-hs-abort/get')).status, 200);
});

test('AC-09 host.http.stream 首包超时与请求体 idle 超时（注入短时限）后清理且可继续', async (t) => {
  const mock = await startMockUpstream(t);
  const ctx = await createPluginHostContext(t, {
    timings: {
      httpStream: {
        headTimeoutMs: 120,
        requestBodyIdleMs: 150,
        requestBodyTotalMs: 400,
        idleMs: 5000,
        stallMs: 5000,
        totalMs: 5000,
      },
    },
  });
  const port = await setupStream(ctx, mock.port, 'zz-hs-timeout');
  const started = Date.now();
  const hang = jsonBody(await httpRequest(port, 'GET', '/plugin-http/zz-hs-timeout/hang-head')) as {
    errorCode?: string;
  };
  assert.equal(hang.errorCode, 'network_denied');
  assert.ok(Date.now() - started < 1500);
  const bodyTimeout = jsonBody(
    await httpRequest(port, 'GET', '/plugin-http/zz-hs-timeout/timeout-body'),
  ) as { errorCode?: string };
  assert.equal(bodyTimeout.errorCode, 'network_denied');
  await waitUntil(() => mock.aborted.includes('/hang-head'));
  const rows = auditDetails(ctx, 'plugin_host.http_stream');
  assert.ok(
    rows.some(
      (row) => row.detail.result === 'failed' && row.detail.errorCategory === 'network_denied',
    ),
  );
  assert.equal((await httpRequest(port, 'GET', '/plugin-http/zz-hs-timeout/get')).status, 200);
});

test('AC-09 hostCallWaitMs 可注入：调用等待下限取代硬编码 65 秒并清理流会话', async (t) => {
  const mock = await startMockUpstream(t);
  const ctx = await createPluginHostContext(t, {
    timings: {
      httpStream: {
        headTimeoutMs: 5000,
        hostCallWaitMs: 120,
        idleMs: 5000,
        stallMs: 5000,
        totalMs: 10_000,
      },
    },
  });
  const port = await setupStream(ctx, mock.port, 'zz-hs-callwait');
  const started = Date.now();
  const hang = jsonBody(
    await httpRequest(port, 'GET', '/plugin-http/zz-hs-callwait/hang-head'),
  ) as {
    errorCode?: string;
  };
  assert.equal(hang.errorCode, 'internal');
  assert.ok(Date.now() - started < 1500, `hostCallWaitMs not applied: ${Date.now() - started}ms`);
  await waitUntil(() =>
    auditDetails(ctx, 'plugin_host.http_stream').some(
      (row) => row.detail.result === 'aborted' && row.detail.errorCategory === 'plugin_timeout',
    ),
  );
  assert.equal((await httpRequest(port, 'GET', '/plugin-http/zz-hs-callwait/get')).status, 200);
});

interface HostApiHarness {
  apiCtx: HostApiContext;
  audits: Array<Record<string, unknown>>;
  httpCalls: Array<Record<string, unknown>>;
  streamCalls: () => number;
}

function buildHostApiHarness(ctx: HostCtx): HostApiHarness {
  const audits: Array<Record<string, unknown>> = [];
  const httpCalls: Array<Record<string, unknown>> = [];
  let streamCalls = 0;
  const audit = createPluginHostAuditLogger({
    auditWriter: { write: (entry) => audits.push(entry as Record<string, unknown>) },
    clock: ctx.clock.now,
  });
  const httpStream = {
    timings: () => ({ ratePerMinute: 2 }),
    stats: () => ({ active: 0, plugins: 0 }),
    dispatch: async () => {
      streamCalls += 1;
      return { status: 200, headers: {} };
    },
  };
  const apiCtx = {
    db: ctx.db,
    dataDir: ctx.dataDir,
    clock: ctx.clock.now,
    audit,
    logManager: { write: () => undefined },
    getStoredConfig: () => ({ values: {}, secrets: {} }),
    httpClient: {
      request: async (_permissions: unknown, params: Record<string, unknown>) => {
        httpCalls.push(params);
        return { status: 201, headers: {}, body: '' };
      },
    },
    rateBuckets: new Map(),
    auditThrottle: new Map(),
    httpInflight: new Map(),
    httpStream,
    httpStreamRate: 2,
  } as unknown as HostApiContext;
  return { apiCtx, audits, httpCalls, streamCalls: () => streamCalls };
}

function apiIdentity(permissions: Record<string, unknown>): HostApiPluginIdentity {
  return { id: 'zz-hs-api', version: '1.0.0', permissions } as unknown as HostApiPluginIdentity;
}

const CHANNEL = {
  register: () => true,
  unregister: () => undefined,
  send: () => true,
  isAlive: () => true,
};

test('AC-09 host API 权限/限流：http.stream 沿用 http.request + network，独立 120/分钟桶', async (t) => {
  const ctx = await createPluginHostContext(t);
  const { apiCtx, audits, httpCalls, streamCalls } = buildHostApiHarness(ctx);
  const noNetwork = apiIdentity({
    network: [],
    allowPrivateNetwork: false,
    hostApi: ['http.request'],
    publicHttp: false,
  });
  await assert.rejects(
    () => dispatchHostApi(apiCtx, noNetwork, 'http.stream', { url: 'https://example.com/' }),
    (err: { extra?: { code?: string } }) => err?.extra?.code === 'permission_denied',
  );
  const noToken = apiIdentity({
    network: ['example.com'],
    allowPrivateNetwork: false,
    hostApi: [],
    publicHttp: false,
  });
  await assert.rejects(
    () => dispatchHostApi(apiCtx, noToken, 'http.stream', { url: 'https://example.com/' }),
    (err: { extra?: { code?: string } }) => err?.extra?.code === 'permission_denied',
  );
  const ok = apiIdentity({
    network: ['example.com'],
    allowPrivateNetwork: false,
    hostApi: ['http.request'],
    publicHttp: false,
  });
  const streamMeta = { channel: CHANNEL, streamId: 'b'.repeat(32) };
  await dispatchHostApi(apiCtx, ok, 'http.stream', { url: 'https://example.com/' }, undefined, {
    stream: streamMeta,
  });
  await dispatchHostApi(apiCtx, ok, 'http.stream', { url: 'https://example.com/' }, undefined, {
    stream: streamMeta,
  });
  assert.equal(streamCalls(), 2);
  await assert.rejects(
    () =>
      dispatchHostApi(apiCtx, ok, 'http.stream', { url: 'https://example.com/' }, undefined, {
        stream: streamMeta,
      }),
    (err: { extra?: { code?: string } }) => err?.extra?.code === 'rate_limited',
  );
  const direct = await dispatchHostApi(apiCtx, ok, 'http.request', { url: 'https://example.com/' });
  assert.deepEqual(direct, { status: 201, headers: {}, body: '' });
  assert.equal(httpCalls.length, 1);
  const denied = audits.filter((row) => row.action === 'plugin_host.api_denied');
  assert.ok(
    denied.some((row) => (row.detail as Record<string, unknown>).reason === 'permission_denied'),
  );
  assert.ok(
    denied.some((row) => (row.detail as Record<string, unknown>).reason === 'rate_limited'),
  );
  for (const row of denied)
    assert.equal((row.detail as Record<string, unknown>).method, 'http.stream');
});
