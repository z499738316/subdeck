import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import test from 'node:test';
import { createPluginHostContext, type HostCtx } from './helpers/plugin-host-fixtures.ts';
import {
  ECHO_HTTP_ENTRY,
  assertFixedError,
  httpRequest,
  installEntryPlugin,
  jsonBody,
  listenTestServer,
} from './helpers/plugin-host-http-fixtures.ts';
import { startMockUpstream } from './helpers/plugin-mock-sse-upstream.ts';
import {
  DEFAULT_HTTP_STREAM_TIMINGS,
  DEFAULT_PUBLIC_HTTP_TIMINGS,
} from '../src/modules/plugin-host/plugin-http-limits.js';

function limitsContext(
  t: { after(fn: () => unknown): unknown },
  publicHttp: Record<string, number>,
  httpStream?: Record<string, number>,
) {
  return createPluginHostContext(t, {
    timings: { publicHttp, ...(httpStream ? { httpStream } : {}) },
  });
}

function publicStats(ctx: HostCtx): { active: number; plugins: number } {
  const services = (
    ctx.app as unknown as {
      services?: { pluginHost?: { publicHttpStats?: () => { active: number; plugins: number } } };
    }
  ).services;
  return services?.pluginHost?.publicHttpStats?.() || { active: -1, plugins: -1 };
}

function auditRows(ctx: HostCtx, action: string) {
  return ctx.audit(action).map((row) => ({
    ...row,
    detail: row.detail as Record<string, unknown>,
  }));
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function rawPartialBody(
  port: number,
  requestText: string,
  waitMs: number,
): Promise<{ text: string; elapsedMs: number; closed: boolean }> {
  return new Promise((resolve) => {
    const started = Date.now();
    const socket = net.connect(port, '127.0.0.1');
    const chunks: Buffer[] = [];
    let settled = false;
    const finish = (closed: boolean): void => {
      if (settled) return;
      settled = true;
      resolve({
        text: Buffer.concat(chunks).toString('utf8'),
        elapsedMs: Date.now() - started,
        closed,
      });
    };
    socket.on('connect', () => socket.write(requestText));
    socket.on('data', (chunk: Buffer) => chunks.push(chunk));
    const timer = setTimeout(() => {
      socket.destroy();
      finish(false);
    }, waitMs);
    socket.on('error', () => {
      clearTimeout(timer);
      finish(true);
    });
    socket.on('close', () => {
      clearTimeout(timer);
      finish(true);
    });
  });
}

interface TimedResult {
  status: number;
  text: string;
  firstDataMs: number;
  totalMs: number;
  aborted: boolean;
}

function timedGet(port: number, rawPath: string, method = 'GET'): Promise<TimedResult> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const chunks: Buffer[] = [];
    let firstDataMs = -1;
    let status = 0;
    let settled = false;
    const finish = (aborted: boolean): void => {
      if (settled) return;
      settled = true;
      resolve({
        status,
        text: Buffer.concat(chunks).toString('utf8'),
        firstDataMs,
        totalMs: Date.now() - started,
        aborted,
      });
    };
    const req = http.request({ hostname: '127.0.0.1', port, method, path: rawPath }, (res) => {
      status = res.statusCode || 0;
      res.on('data', (chunk: Buffer) => {
        if (firstDataMs < 0) firstDataMs = Date.now() - started;
        chunks.push(chunk);
      });
      res.on('end', () => finish(false));
      res.on('aborted', () => finish(true));
      res.on('error', () => finish(true));
    });
    req.on('error', reject);
    req.setTimeout(8000, () => req.destroy());
    req.end();
  });
}

function waitJsonFile(
  file: string,
  predicate: (value: Record<string, unknown>) => boolean,
  timeoutMs = 5000,
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const poll = (): void => {
      try {
        if (fs.existsSync(file)) {
          const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
          if (predicate(parsed)) return resolve(parsed);
        }
      } catch {
        /* 写入中 */
      }
      if (Date.now() > deadline) return reject(new Error(`timeout waiting for ${file}`));
      setTimeout(poll, 20);
    };
    poll();
  });
}

interface PausedResult {
  status: number;
  totalBytes: number;
  midResolved: number;
  midAwaiting: number;
  mid2Resolved: number;
  finalResolved: number;
}

interface ProbeSnapshot {
  resolved: number;
  awaiting: number;
}

function readProbe(file: string): ProbeSnapshot {
  try {
    const state = JSON.parse(fs.readFileSync(file, 'utf8')) as {
      resolved?: number;
      awaiting?: number;
    };
    return { resolved: Number(state.resolved || 0), awaiting: Number(state.awaiting || 0) };
  } catch {
    return { resolved: -1, awaiting: 0 };
  }
}

async function waitProbePending(file: string, timeoutMs = 3000): Promise<ProbeSnapshot> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const snapshot = readProbe(file);
    if (snapshot.resolved >= 0 && snapshot.awaiting > 0) return snapshot;
    if (Date.now() > deadline) return snapshot;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function finishPaused(res: http.IncomingMessage, probeFile: string): Promise<PausedResult> {
  await new Promise((resolve) => setTimeout(resolve, 300));
  const mid = await waitProbePending(probeFile);
  await new Promise((resolve) => setTimeout(resolve, 200));
  const later = readProbe(probeFile);
  let totalBytes = 0;
  res.on('data', (chunk: Buffer) => {
    totalBytes += chunk.length;
  });
  await new Promise<void>((resolve, reject) => {
    res.on('end', () => resolve());
    res.on('error', reject);
    res.resume();
  });
  return {
    status: res.statusCode || 0,
    totalBytes,
    midResolved: mid.resolved,
    midAwaiting: mid.awaiting,
    mid2Resolved: later.resolved,
    finalResolved: readProbe(probeFile).resolved,
  };
}

function pausedBackpressure(
  port: number,
  rawPath: string,
  probeFile: string,
): Promise<PausedResult> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: '127.0.0.1', port, method: 'GET', path: rawPath },
      (res) => {
        res.pause();
        void finishPaused(res, probeFile).then(resolve, reject);
      },
    );
    req.on('error', reject);
    req.setTimeout(15000, () => req.destroy(new Error('stream timeout')));
    req.end();
  });
}

test('AC-05 冻结默认常量：时长/字节/信用/限流/并发与公共路由/流式出站独立限额', () => {
  assert.equal(DEFAULT_PUBLIC_HTTP_TIMINGS.firstByteMs, 60_000);
  assert.equal(DEFAULT_PUBLIC_HTTP_TIMINGS.responseIdleMs, 120_000);
  assert.equal(DEFAULT_PUBLIC_HTTP_TIMINGS.totalMs, 1_800_000);
  assert.equal(DEFAULT_PUBLIC_HTTP_TIMINGS.connectCloseMs, 1_000);
  assert.equal(DEFAULT_PUBLIC_HTTP_TIMINGS.requestBodyIdleMs, 15_000);
  assert.equal(DEFAULT_PUBLIC_HTTP_TIMINGS.requestBodyTotalMs, 300_000);
  assert.equal(DEFAULT_PUBLIC_HTTP_TIMINGS.maxRequestBodyBytes, 32 * 1024 * 1024);
  assert.equal(DEFAULT_PUBLIC_HTTP_TIMINGS.maxResponseBytes, 64 * 1024 * 1024);
  assert.equal(DEFAULT_PUBLIC_HTTP_TIMINGS.rateGlobalIp, 300);
  assert.equal(DEFAULT_PUBLIC_HTTP_TIMINGS.ratePluginIp, 120);
  assert.equal(DEFAULT_PUBLIC_HTTP_TIMINGS.ratePlugin, 600);
  assert.equal(DEFAULT_PUBLIC_HTTP_TIMINGS.concurrencyPerPlugin, 8);
  assert.equal(DEFAULT_PUBLIC_HTTP_TIMINGS.concurrencyGlobal, 64);
  assert.equal(DEFAULT_HTTP_STREAM_TIMINGS.headTimeoutMs, 60_000);
  assert.equal(DEFAULT_HTTP_STREAM_TIMINGS.hostCallWaitMs, 65_000);
  assert.equal(DEFAULT_HTTP_STREAM_TIMINGS.idleMs, 120_000);
  assert.equal(DEFAULT_HTTP_STREAM_TIMINGS.stallMs, 120_000);
  assert.equal(DEFAULT_HTTP_STREAM_TIMINGS.totalMs, 1_800_000);
  assert.equal(DEFAULT_HTTP_STREAM_TIMINGS.requestBodyIdleMs, 15_000);
  assert.equal(DEFAULT_HTTP_STREAM_TIMINGS.requestBodyTotalMs, 300_000);
  assert.equal(DEFAULT_HTTP_STREAM_TIMINGS.maxRequestBodyBytes, 32 * 1024 * 1024);
  assert.equal(DEFAULT_HTTP_STREAM_TIMINGS.maxResponseBytes, 128 * 1024 * 1024);
  assert.equal(DEFAULT_HTTP_STREAM_TIMINGS.ratePerMinute, 120);
  assert.equal(DEFAULT_HTTP_STREAM_TIMINGS.concurrencyPerPlugin, 8);
  assert.equal(DEFAULT_HTTP_STREAM_TIMINGS.concurrencyGlobal, 32);
  assert.equal(DEFAULT_HTTP_STREAM_TIMINGS.maxRedirects, 3);
});

test('AC-05 三层限流（插件+IP/插件/全局 IP）、窗口恢复、OPTIONS 不计数与探测计数', async (t) => {
  const ctx = await limitsContext(t, { ratePluginIp: 3, ratePlugin: 100, rateGlobalIp: 100 });
  const port = await listenTestServer(ctx);
  await installEntryPlugin(ctx, 'zz-rl', ECHO_HTTP_ENTRY);
  for (let i = 0; i < 3; i += 1) {
    assert.equal((await httpRequest(port, 'GET', '/plugin-http/zz-rl/v1/ping')).status, 200);
  }
  const denied = await httpRequest(port, 'GET', '/plugin-http/zz-rl/v1/ping');
  assertFixedError(denied, 429, 'rate_limited');
  const retry = Number(denied.headers['retry-after']);
  assert.ok(retry >= 1 && retry <= 60, String(retry));
  for (let i = 0; i < 5; i += 1) {
    assert.equal((await httpRequest(port, 'OPTIONS', '/plugin-http/zz-rl/echo')).status, 204);
  }
  assert.ok(
    auditRows(ctx, 'plugin_host.api_denied').some((row) => row.detail.reason === 'rate_limited'),
  );
  ctx.clock.advance(60_001);
  assert.equal((await httpRequest(port, 'GET', '/plugin-http/zz-rl/v1/ping')).status, 200);
});

test('AC-05 插件维度限流、全局 IP 限流与未知插件不写插件审计', async (t) => {
  const ctx = await limitsContext(t, { ratePluginIp: 100, ratePlugin: 3, rateGlobalIp: 100 });
  const port = await listenTestServer(ctx);
  await installEntryPlugin(ctx, 'zz-rl2', ECHO_HTTP_ENTRY);
  for (let i = 0; i < 3; i += 1) {
    assert.equal((await httpRequest(port, 'GET', '/plugin-http/zz-rl2/v1/ping')).status, 200);
  }
  assertFixedError(
    await httpRequest(port, 'GET', '/plugin-http/zz-rl2/v1/ping'),
    429,
    'rate_limited',
  );
  const ctx2 = await limitsContext(t, { ratePluginIp: 100, ratePlugin: 100, rateGlobalIp: 2 });
  const port2 = await listenTestServer(ctx2);
  await installEntryPlugin(ctx2, 'zz-g1', ECHO_HTTP_ENTRY);
  await installEntryPlugin(ctx2, 'zz-g2', ECHO_HTTP_ENTRY);
  assert.equal((await httpRequest(port2, 'GET', '/plugin-http/zz-g1/v1/ping')).status, 200);
  assert.equal((await httpRequest(port2, 'GET', '/plugin-http/zz-g2/v1/ping')).status, 200);
  assertFixedError(
    await httpRequest(port2, 'GET', '/plugin-http/zz-g2/v1/ping'),
    429,
    'rate_limited',
  );
  ctx2.clock.advance(60_001);
  for (let i = 0; i < 2; i += 1) {
    assertFixedError(
      await httpRequest(port2, 'GET', '/plugin-http/zz-unknown/v1/ping'),
      404,
      'not_found',
    );
  }
  const unknownAudit = ctx2
    .audit()
    .filter((row) => String(row.target_name || '').includes('unknown'));
  assert.equal(unknownAudit.length, 0);
});

test('AC-05 并发上限：每插件 2：第 3 个 plugin_busy，完成后恢复；全局上限生效', async (t) => {
  const ctx = await limitsContext(t, { concurrencyPerPlugin: 2, concurrencyGlobal: 2 });
  const port = await listenTestServer(ctx);
  await installEntryPlugin(ctx, 'zz-conc', ECHO_HTTP_ENTRY);
  await installEntryPlugin(ctx, 'zz-conc2', ECHO_HTTP_ENTRY);
  const first = httpRequest(port, 'GET', '/plugin-http/zz-conc/hold?ms=180');
  const second = httpRequest(port, 'GET', '/plugin-http/zz-conc/hold?ms=180');
  await delay(30);
  const busy = await httpRequest(port, 'GET', '/plugin-http/zz-conc/v1/ping');
  assertFixedError(busy, 429, 'plugin_busy');
  assert.equal(busy.headers['retry-after'], '1');
  const globalBusy = await httpRequest(port, 'GET', '/plugin-http/zz-conc2/v1/ping');
  assertFixedError(globalBusy, 429, 'plugin_busy');
  assert.equal(publicStats(ctx).active, 2);
  const results = await Promise.all([first, second]);
  assert.deepEqual(
    results.map((item) => item.status),
    [200, 200],
  );
  assert.equal(publicStats(ctx).active, 0);
  assert.equal((await httpRequest(port, 'GET', '/plugin-http/zz-conc/v1/ping')).status, 200);
});

test('AC-05 请求体上限：声明与实际上限 413、正常请求与 api_denied/业务审计', async (t) => {
  const ctx = await limitsContext(t, {
    maxRequestBodyBytes: 1024,
    requestBodyIdleMs: 150,
    requestBodyTotalMs: 400,
    firstByteMs: 2000,
  });
  const port = await listenTestServer(ctx);
  await installEntryPlugin(ctx, 'zz-body', ECHO_HTTP_ENTRY);
  assertFixedError(
    await httpRequest(port, 'POST', '/plugin-http/zz-body/echo-body', {
      headers: { 'content-type': 'text/plain' },
      body: 'a'.repeat(1100),
    }),
    413,
    'payload_too_large',
  );
  const chunked =
    'POST /plugin-http/zz-body/echo-body HTTP/1.1\r\nHost: 127.0.0.1\r\n' +
    'Content-Type: application/octet-stream\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n' +
    '400\r\n' +
    'a'.repeat(1024) +
    '\r\n400\r\n' +
    'b'.repeat(1024) +
    '\r\n0\r\n\r\n';
  const raw = await rawPartialBody(port, chunked, 3000);
  assert.ok(raw.text.startsWith('HTTP/1.1 413'), raw.text.slice(0, 120));
  assert.ok(raw.text.includes('payload_too_large'));
  assert.equal(raw.closed, true);
  assert.ok(raw.elapsedMs < 1500, `413 close took ${raw.elapsedMs}ms`);
  const ok = await httpRequest(port, 'POST', '/plugin-http/zz-body/echo-body', {
    headers: { 'content-type': 'text/plain' },
    body: 'c'.repeat(900),
  });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(jsonBody(ok).total, 900);
  const denied = auditRows(ctx, 'plugin_host.api_denied');
  assert.ok(
    denied.some(
      (row) => row.detail.method === 'plugin-http' && row.detail.reason === 'payload_too_large',
    ),
  );
  const httpRows = auditRows(ctx, 'plugin_host.http_request');
  assert.ok(
    httpRows.some(
      (row) => row.detail.result === 'failed' && row.detail.errorCategory === 'payload_too_large',
    ),
  );
  assert.equal(publicStats(ctx).active, 0);
});

test('AC-05 请求体 idle 超时：408 固定体/连接回收、api_denied 与 request_timeout 业务审计', async (t) => {
  const ctx = await limitsContext(t, {
    maxRequestBodyBytes: 1024,
    requestBodyIdleMs: 150,
    requestBodyTotalMs: 400,
    firstByteMs: 2000,
  });
  const port = await listenTestServer(ctx);
  await installEntryPlugin(ctx, 'zz-body-idle', ECHO_HTTP_ENTRY);
  const head =
    'POST /plugin-http/zz-body-idle/echo-body HTTP/1.1\r\nHost: 127.0.0.1\r\n' +
    'Content-Type: text/plain\r\nContent-Length: 10\r\n\r\nx';
  const idle = await rawPartialBody(port, head, 3000);
  assert.ok(idle.text.startsWith('HTTP/1.1 408'), idle.text.slice(0, 120));
  assert.ok(idle.text.includes('request_timeout'));
  assert.equal(idle.closed, true);
  assert.ok(idle.elapsedMs < 1500, `408 close took ${idle.elapsedMs}ms`);
  const denied = auditRows(ctx, 'plugin_host.api_denied');
  assert.ok(
    denied.some(
      (row) => row.detail.method === 'plugin-http' && row.detail.reason === 'request_timeout',
    ),
  );
  const httpRows = auditRows(ctx, 'plugin_host.http_request');
  assert.ok(
    httpRows.some(
      (row) => row.detail.result === 'failed' && row.detail.errorCategory === 'request_timeout',
    ),
  );
  assert.equal(publicStats(ctx).active, 0);
});

test('AC-07 http-stream-body-cancel：插件提前停止读请求体后继续 SSE 不被 body idle 中止', async (t) => {
  const ctx = await limitsContext(t, {
    requestBodyIdleMs: 200,
    requestBodyTotalMs: 5000,
    firstByteMs: 5000,
    responseIdleMs: 5000,
    totalMs: 10_000,
  });
  const port = await listenTestServer(ctx);
  await installEntryPlugin(ctx, 'zz-bcancel', ECHO_HTTP_ENTRY);
  const res = await httpRequest(port, 'POST', '/plugin-http/zz-bcancel/body-cancel-sse', {
    headers: { 'content-type': 'application/octet-stream' },
    body: Buffer.alloc(200 * 1024, 0x61),
  });
  assert.equal(res.status, 200, res.text);
  assert.ok(
    res.text.includes('"n":1') && res.text.includes('"n":2') && res.text.includes('[DONE]'),
    res.text,
  );
  await delay(60);
  assert.equal(publicStats(ctx).active, 0);
  const rows = auditRows(ctx, 'plugin_host.http_request');
  assert.ok(rows.some((row) => row.detail.result === 'ok'));
  assert.equal(
    rows.some((row) => row.detail.errorCategory === 'request_timeout'),
    false,
  );
});

test('AC-05 响应首包 504、idle/总时长与字节超限中止连接且不重试/不影响后续请求', async (t) => {
  const ctx = await limitsContext(t, {
    firstByteMs: 120,
    responseIdleMs: 150,
    totalMs: 1200,
    maxResponseBytes: 1024,
  });
  const port = await listenTestServer(ctx);
  await installEntryPlugin(ctx, 'zz-timeout', ECHO_HTTP_ENTRY);
  const hang = await httpRequest(port, 'GET', '/plugin-http/zz-timeout/hang');
  assertFixedError(hang, 504, 'plugin_timeout');
  assert.equal((await httpRequest(port, 'GET', '/plugin-http/zz-timeout/v1/ping')).status, 200);
  const drip = await timedGet(port, '/plugin-http/zz-timeout/drip?ms=800');
  assert.equal(drip.status, 200);
  assert.equal(drip.aborted, true);
  assert.equal(drip.text.includes('second'), false);
  const large = await timedGet(port, '/plugin-http/zz-timeout/large?size=4096');
  assert.equal(large.status, 200);
  assert.ok(large.text.length < 4096);
  assert.equal((await httpRequest(port, 'GET', '/plugin-http/zz-timeout/v1/ping')).status, 200);
  const rows = auditRows(ctx, 'plugin_host.http_request');
  assert.ok(rows.some((row) => row.detail.result === 'failed'));
  assert.equal(publicStats(ctx).active, 0);
});

test('AC-05 响应总时长上限中止连接（firstByte/idle 较长时由 1800s 注入缩短触发）', async (t) => {
  const ctx = await limitsContext(t, {
    firstByteMs: 2000,
    responseIdleMs: 2000,
    totalMs: 150,
    maxResponseBytes: 1024 * 1024,
  });
  const port = await listenTestServer(ctx);
  await installEntryPlugin(ctx, 'zz-total', ECHO_HTTP_ENTRY);
  const drip = await timedGet(port, '/plugin-http/zz-total/drip?ms=800');
  assert.equal(drip.status, 200);
  assert.equal(drip.aborted, true);
  assert.equal(drip.text.includes('second'), false);
  assert.equal((await httpRequest(port, 'GET', '/plugin-http/zz-total/v1/ping')).status, 200);
});

test('AC-07 流式首帧早于 handler 结束、>1 MiB 响应/请求体、并发交错与不整段缓冲', async (t) => {
  const ctx = await createPluginHostContext(t);
  const port = await listenTestServer(ctx);
  await installEntryPlugin(ctx, 'zz-stream-ok', ECHO_HTTP_ENTRY);
  const sse = await timedGet(port, '/plugin-http/zz-stream-ok/sse?delay=300');
  assert.equal(sse.status, 200);
  assert.ok(sse.firstDataMs >= 0 && sse.firstDataMs < 200, `firstDataMs=${sse.firstDataMs}`);
  assert.ok(sse.totalMs >= 250, `totalMs=${sse.totalMs}`);
  assert.ok(
    sse.text.includes('"n":1') && sse.text.includes('"n":2') && sse.text.includes('[DONE]'),
  );
  const size = 2 * 1024 * 1024 + 123;
  const big = await httpRequest(port, 'GET', `/plugin-http/zz-stream-ok/large?size=${size}`);
  assert.equal(big.status, 200);
  assert.equal(big.body.length, size);
  const bodySize = 1200 * 1024;
  const bigReq = await httpRequest(port, 'POST', '/plugin-http/zz-stream-ok/echo-body-stream', {
    headers: { 'content-type': 'application/octet-stream' },
    body: Buffer.alloc(bodySize, 0x62),
  });
  assert.equal(bigReq.status, 200, bigReq.text);
  const bigReqBody = jsonBody(bigReq) as { total: number; chunks: number; maxChunk: number };
  assert.equal(bigReqBody.total, bodySize);
  assert.ok(bigReqBody.chunks >= 64, JSON.stringify(bigReqBody));
  assert.ok(bigReqBody.maxChunk > 0 && bigReqBody.maxChunk <= 16 * 1024);
  const [one, two] = await Promise.all([
    httpRequest(port, 'GET', '/plugin-http/zz-stream-ok/sse?delay=120'),
    httpRequest(port, 'GET', '/plugin-http/zz-stream-ok/large?size=1048576'),
  ]);
  assert.equal(one.status, 200);
  assert.equal(two.status, 200);
  assert.ok(one.text.includes('[DONE]'));
  assert.equal(two.body.length, 1048576);
  assert.equal(publicStats(ctx).active, 0);
});

test('AC-07 慢客户端背压：插件 write pending、信用窗口耗尽，恢复后完成且有界清理', async (t) => {
  const ctx = await createPluginHostContext(t);
  const port = await listenTestServer(ctx);
  await installEntryPlugin(ctx, 'zz-bp', ECHO_HTTP_ENTRY);
  const probeFile = path.join(ctx.dataDir, 'plugins-data', 'zz-bp', 'probe-stream.json');
  const chunks = 2048;
  const result = await pausedBackpressure(
    port,
    `/plugin-http/zz-bp/probe-stream?chunks=${chunks}`,
    probeFile,
  );
  assert.equal(result.status, 200);
  assert.ok(result.midResolved >= 0);
  assert.ok(result.midAwaiting > 0, 'plugin write pending while client paused');
  assert.ok(result.mid2Resolved < chunks / 2, JSON.stringify(result));
  assert.ok(result.midResolved < chunks / 2, JSON.stringify(result));
  assert.equal(result.totalBytes, chunks * 16 * 1024);
  assert.equal(result.finalResolved, chunks);
  assert.equal(publicStats(ctx).active, 0);
});

test('AC-08 客户端断开传播：公共路由取消 → 插件 signal → host.http.stream 中止 mock 上游且无重试', async (t) => {
  const mock = await startMockUpstream(t);
  const ctx = await createPluginHostContext(t);
  const port = await listenTestServer(ctx);
  await installEntryPlugin(ctx, 'zz-cancel', ECHO_HTTP_ENTRY, {
    permissions: {
      network: [`127.0.0.1:${mock.port}`],
      allowPrivateNetwork: true,
      hostApi: ['http.request', 'log.write'],
    },
  });
  const probeFile = path.join(ctx.dataDir, 'plugins-data', 'zz-cancel', 'probe-host-stream.json');
  await new Promise<void>((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        method: 'GET',
        path: `/plugin-http/zz-cancel/probe-host-stream?port=${mock.port}`,
      },
      (res) => {
        res.once('data', () => {
          req.destroy();
          res.destroy();
          resolve();
        });
      },
    );
    req.on('error', () => resolve());
    req.setTimeout(4000, () => {
      req.destroy();
      reject(new Error('cancel test timeout'));
    });
    req.end();
  });
  const probe = await waitJsonFile(probeFile, (value) => value.signalAborted === true);
  assert.equal(probe.signalAborted, true);
  const deadline = Date.now() + 3000;
  while (!mock.aborted.includes('/slow-sse') && Date.now() < deadline) await delay(20);
  assert.ok(mock.aborted.includes('/slow-sse'), JSON.stringify(mock.aborted));
  await delay(80);
  assert.equal(mock.hits.filter((hit) => hit.url === '/slow-sse').length, 1);
  assert.equal((await httpRequest(port, 'GET', '/plugin-http/zz-cancel/v1/ping')).status, 200);
  assert.equal(publicStats(ctx).active, 0);
  const rows = auditRows(ctx, 'plugin_host.http_request');
  assert.ok(rows.some((row) => row.detail.result === 'aborted'));
});

test('AC-08 插件崩溃（发头前/后）与停用中断活跃流：固定 503/中止连接并清理资源', async (t) => {
  const ctx = await createPluginHostContext(t);
  const port = await listenTestServer(ctx);
  await installEntryPlugin(ctx, 'zz-crash', ECHO_HTTP_ENTRY);
  const before = await httpRequest(port, 'GET', '/plugin-http/zz-crash/crash-before');
  assertFixedError(before, 503, 'plugin_unavailable');
  const startAgain = await ctx.request(
    'POST',
    '/api/v1/extensions/plugins/zz-crash/actions/start',
    { body: {} },
  );
  assert.equal(startAgain.statusCode, 200, startAgain.payload);
  const after = await timedGet(port, '/plugin-http/zz-crash/crash-after');
  assert.equal(after.status, 200);
  assert.equal(after.text.includes('plugin_http_error'), false);
  assert.ok(after.text === '' || after.text.startsWith('before-crash'));
  assert.equal(publicStats(ctx).active, 0);
  const restart = await ctx.request('POST', '/api/v1/extensions/plugins/zz-crash/actions/start', {
    body: {},
  });
  assert.equal(restart.statusCode, 200, restart.payload);
  const dripDone = new Promise<TimedResult>((resolve) => {
    void timedGet(port, '/plugin-http/zz-crash/drip?ms=1200').then(resolve);
  });
  await delay(120);
  await ctx.request('POST', '/api/v1/extensions/plugins/zz-crash/actions/disable', { body: {} });
  const drip = await dripDone;
  assert.equal(drip.text.includes('second'), false);
  assertFixedError(
    await httpRequest(port, 'GET', '/plugin-http/zz-crash/v1/ping'),
    404,
    'not_found',
  );
  await delay(50);
  assert.equal(publicStats(ctx).active, 0);
});
