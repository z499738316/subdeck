/*
 * 3.0-B4 B4-AC-02：公开主机上报外部契约（P0，真实回环端口）。
 *
 * 断言旧实现的逐字节语义：执行顺序、401 全同体、405/409/413/415/429/503
 * 固定文案与头、32KiB、“校验前不读 body”（只发请求头）、15 秒去重、时间戳
 * 窗口、升级对象、写库/入队与失败不写。全部使用临时 DATA_DIR、合成 token 与
 * 临时资产目录；不联网、不碰仓库 data/、不写生产数据。
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { createB4App, closeB4, makeTempDir, tableCount } from './helpers/b4-app.ts';
import {
  seedAgentAssets,
  seedAgentVersionDir,
  seedHost,
  setSetting,
} from './helpers/b4-fixtures.ts';
import { headersOnlyRequest, rawRequest } from './helpers/b4-raw-http.ts';
import { hashHostToken } from '../src/shared/host-token.js';
import { AGENT_VERSION } from '../src/shared/agent-version.js';

const CLOCK = 1_800_000_000_000; // 固定时钟：报告/限流/ISO 时间全部可复现
const BODY_LIMIT = 32 * 1024;
const TOKEN = `hk_${'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6'.slice(0, 32)}`;
const DECK_TOKEN = `hk_${'Z9y8X7w6V5u4T3s2R1q0P9o8N7m6L5k4'.slice(0, 32)}`;
const HOST_SECRET_MESSAGE =
  '本地密钥 secret.key 缺失或不可用，无法解密主机凭据；请恢复 secret.key 备份后重试';
const VOLATILE_HEADERS = new Set(['date', 'connection', 'keep-alive', 'x-request-id']);
const OLD_ERRORS = {
  unauthorized: '主机凭据无效',
  tooFrequent: '上报过于频繁，请按 60 秒周期上报',
  rateLimited: '请求过于频繁，请稍后重试',
  payloadTooLarge: '请求体过大',
  unsupportedType: '内容类型必须是 application/json',
  timestampOrder: '采样时间戳重复或乱序',
  bodyLimit: '请求体过大',
};
type HttpResult = {
  statusCode: number;
  payload: string;
  headers: Record<string, string | string[] | undefined>;
};
type RequestOptions = {
  body?: unknown;
  headers?: Record<string, string>;
  contentType?: string;
};
type B4Context = Omit<Awaited<ReturnType<typeof createB4App>>, 'request'> & {
  request: (method: string, url: string, options?: RequestOptions) => Promise<HttpResult>;
};
type SeededHost = ReturnType<typeof seedHost>;
type EnqueueTarget = { id: number; name: string; group_name: string };
type EnqueuePayload = { ts: number | string };
type EnqueueCall = [EnqueueTarget, EnqueuePayload];
type B4AppOptions = {
  b4Clock?: () => number;
  b4ReportEnqueue?: (target: EnqueueTarget, payload: EnqueuePayload) => unknown;
  agentAssetRoots?: string[];
  b4Env?: Record<string, string>;
  b4Crypto?: unknown;
  withSecretKey?: boolean;
};
type PostReportOptions = {
  token?: string | null;
  path?: string;
  method?: string;
  body?: unknown;
  rawBody?: string;
  contentType?: string | null;
  headers?: Record<string, string>;
};
type RawHttpResult = {
  status: number;
  headers: http.IncomingHttpHeaders;
  raw: Buffer;
  text: string;
};
type RawRequestOptions = {
  method?: string;
  path?: string;
  headers?: Record<string, string>;
  body?: string | Buffer;
  timeoutMs?: number;
};
type RawRequest = (port: number, options?: RawRequestOptions) => Promise<RawHttpResult>;
type ChunkedOptions = {
  path: string;
  headers: Record<string, string>;
  chunks: string[];
  timeoutMs?: number;
};
type ReportPayload = { ts?: unknown; [key: string]: unknown };

function ts(clock: number = CLOCK) {
  return Math.floor(clock / 1000);
}

function validPayload(
  timestamp: number | string = ts(),
  overrides: ReportPayload = {},
): ReportPayload {
  return {
    ts: timestamp,
    cpu_pct: 12.5,
    load1: 0.5,
    load5: 0.4,
    load15: 0.3,
    mem_total_bytes: 8_000_000_000,
    mem_used_bytes: 3_000_000_000,
    disk_total_bytes: 100_000_000_000,
    disk_used_bytes: 25_000_000_000,
    net_rx_total_bytes: 100_000,
    net_tx_total_bytes: 200_000,
    uptime_seconds: 3600,
    os: 'Debian',
    os_version: '13',
    arch: 'amd64',
    ip: '203.0.113.10',
    agent_version: '2.9.0',
    cpu_cores: 4,
    virt: 'kvm',
    latency_ms: 12,
    packet_loss_pct: 0.5,
    ...overrides,
  };
}

async function startApp(
  t: TestContext,
  options: B4AppOptions = {},
): Promise<{ ctx: B4Context; port: number }> {
  const ctx: B4Context = await createB4App(options);
  const baseUrl = await ctx.listen();
  t.after(() => closeB4(ctx));
  return { ctx, port: Number(new URL(baseUrl).port) };
}

async function postReport(port: number, options: PostReportOptions = {}) {
  const {
    token = null,
    path: requestPath = '/api/v1/host/report',
    method = 'POST',
    body,
    rawBody,
    contentType = 'application/json',
    headers = {},
  } = options;
  const finalHeaders = { ...headers };
  if (contentType !== null) finalHeaders['content-type'] = contentType;
  if (token !== null) finalHeaders.authorization = `Bearer ${token}`;
  const payload =
    rawBody !== undefined ? rawBody : body === undefined ? undefined : JSON.stringify(body);
  return (rawRequest as RawRequest)(port, {
    method,
    path: requestPath,
    headers: finalHeaders,
    body: payload,
  });
}

/** 重置去重/时序状态后上报，供互不干扰的矩阵用例使用。 */
async function sendFresh(
  ctx: B4Context,
  port: number,
  host: SeededHost,
  payload: string | ReportPayload,
  token: string = TOKEN,
) {
  ctx.db.prepare('UPDATE hosts SET last_seen_ms = 0, last_ts = 0 WHERE id = ?').run(host.id);
  const options: PostReportOptions = { token };
  if (typeof payload === 'string') options.rawBody = payload;
  else options.body = payload;
  return postReport(port, options);
}

async function sendFreshWithHeaders(
  ctx: B4Context,
  port: number,
  host: SeededHost,
  payload: string | ReportPayload,
  headers: Record<string, string>,
  token: string = TOKEN,
) {
  ctx.db.prepare('UPDATE hosts SET last_seen_ms = 0, last_ts = 0 WHERE id = ?').run(host.id);
  return postReport(port, { token, headers, body: payload });
}

function normalizedHeaders(headers: http.IncomingHttpHeaders) {
  return Object.fromEntries(
    Object.entries(headers)
      .filter(([name]) => !VOLATILE_HEADERS.has(name))
      .sort(([left], [right]) => left.localeCompare(right)),
  );
}

function assertCommonJson(response: RawHttpResult) {
  assert.equal(response.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.equal(response.headers['x-content-type-options'], 'nosniff');
  assert.equal(response.headers['content-length'], String(Buffer.byteLength(response.text)));
  assert.equal(response.headers['access-control-allow-origin'], undefined);
  assert.equal(response.headers['content-disposition'], undefined);
  assert.equal(response.headers['location'], undefined);
  assert.ok(response.headers['x-request-id']);
}

function assertError(response: RawHttpResult, status: number, message: string) {
  assert.equal(response.status, status);
  assertCommonJson(response);
  assert.equal(response.text, JSON.stringify({ error: { message } }));
}

function assertBareOk(response: RawHttpResult) {
  assert.equal(response.status, 200);
  assertCommonJson(response);
  assert.equal(response.text, '{"ok":true}');
  assert.equal(Object.hasOwn(JSON.parse(response.text), 'upgrade'), false);
}

function assertRetryAfter(value: unknown) {
  assert.match(String(value), /^\d+$/);
  const seconds = Number(value);
  assert.ok(Number.isInteger(seconds) && seconds >= 1 && seconds <= 60);
}

function hostSnapshot(ctx: B4Context, hostId: number) {
  return {
    ...ctx.db
      .prepare(
        'SELECT last_seen_ms, last_ts, last_sample_json, last_agent_version FROM hosts WHERE id = ?',
      )
      .get(hostId),
  };
}

// 批次 10j：B4 上下文默认生成 secret.key；缺失即失败（与直接解引用等价的显式守卫）。
function requireKey(ctx: B4Context): Buffer {
  assert.ok(ctx.key, 'secret.key 未生成');
  return ctx.key;
}

// 批次 10j：单行查询必有结果；缺失即失败（与直接解引用等价的显式守卫）。
function requireRow(ctx: B4Context, sql: string, ...params: Array<string | number>) {
  const row = ctx.db.prepare(sql).get(...params);
  assert.ok(row, `查询无结果：${sql}`);
  return row;
}

function assertHostUnchanged(ctx: B4Context, hostId: number, snapshot: unknown) {
  assert.deepEqual(hostSnapshot(ctx, hostId), snapshot);
}

function assertHostRow(ctx: B4Context, hostId: number) {
  const row = requireRow(
    ctx,
    'SELECT last_seen_ms, last_ts, last_seen_at, last_sample_json, last_agent_version FROM hosts WHERE id = ?',
    hostId,
  );
  assert.equal(row.last_seen_ms, CLOCK);
  assert.equal(row.last_ts, ts());
  assert.equal(row.last_seen_at, new Date(CLOCK).toISOString());
  assert.equal(row.last_agent_version, '2.9.0');
  const sample = JSON.parse(row.last_sample_json as string);
  assert.equal(sample.cpuPct, 12.5);
  assert.equal(sample.cpuCores, 4);
  assert.equal(sample.virt, 'kvm');
  assert.equal(sample.latencyMs, 12);
  assert.equal(sample.packetLossPct, 0.5);
  assert.equal(sample.ip, '203.0.113.10');
}

function assertEnqueue(calls: EnqueueCall[], host: SeededHost) {
  assert.equal(calls.length, 1);
  const [target, payload] = calls[0];
  assert.deepEqual(Object.keys(target).sort(), ['group_name', 'id', 'name']);
  assert.equal(target.id, host.id);
  assert.equal(target.name, 'b4-report-main');
  assert.equal(target.group_name, 'lab');
  assert.equal(JSON.stringify(target).includes('token'), false);
  assert.equal(payload.ts, ts());
}

function withoutTimestamp(payload: ReportPayload) {
  const copy = { ...payload };
  delete copy.ts;
  return copy;
}

function paddedPayload(payload: ReportPayload, size: number) {
  const text = JSON.stringify(payload);
  const padding = size - Buffer.byteLength(text);
  assert.ok(padding >= 0, `载荷 ${Buffer.byteLength(text)} 已超过 ${size}`);
  return text + ' '.repeat(padding);
}

// 批次 10j：chunked 响应收尾与连接重置判定抽成小函数（行为不变，控制函数体长度）。
function rawHttpResult(
  statusCode: number | undefined,
  headers: http.IncomingHttpHeaders,
  raw: Buffer,
): RawHttpResult {
  return { status: statusCode ?? 0, headers, raw, text: raw.toString('utf8') };
}

function isConnectionReset(error: NodeJS.ErrnoException): boolean {
  return (
    error.code !== undefined && ['EPIPE', 'ECONNRESET', 'ERR_STREAM_DESTROYED'].includes(error.code)
  );
}

function chunkedRequest(
  port: number,
  { path: requestPath, headers, chunks, timeoutMs = 10_000 }: ChunkedOptions,
): Promise<RawHttpResult> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => reject(new Error('chunked 请求超时')), timeoutMs);
    const finish = (value: RawHttpResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method: 'POST',
        path: requestPath,
        headers: { ...headers, 'transfer-encoding': 'chunked' },
        agent: false,
      },
      (res) => {
        const out: Buffer[] = [];
        res.on('data', (chunk) => out.push(chunk));
        res.on('end', () => {
          const raw = Buffer.concat(out);
          finish(rawHttpResult(res.statusCode, res.headers, raw));
        });
      },
    );
    req.on('error', (error: NodeJS.ErrnoException) => {
      if (settled) return;
      if (isConnectionReset(error)) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    let index = 0;
    const writeNext = () => {
      if (settled) return;
      if (index >= chunks.length) {
        req.end();
        return;
      }
      if (req.write(chunks[index])) {
        index += 1;
        writeNext();
      } else {
        index += 1;
        req.once('drain', writeNext);
      }
    };
    writeNext();
  });
}

function makeAssetRoot(t: TestContext, prefix = 'subdeck-b4-report-assets-') {
  const root = makeTempDir(prefix);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function expectedUpgrade(root: string, arch: string) {
  const binary = fs.readFileSync(path.join(root, AGENT_VERSION, arch));
  return {
    version: AGENT_VERSION,
    url: `https://example.test/api/v1/host/agent/${AGENT_VERSION}/${arch}`,
    sha256: crypto.createHash('sha256').update(binary).digest('hex'),
    arch,
    signature: fs.readFileSync(path.join(root, AGENT_VERSION, `${arch}.sig`), 'utf8').trim(),
  };
}

function assertNoRootLeak(response: RawHttpResult, roots: string[]): void {
  const headers = JSON.stringify(response.headers);
  for (const root of roots) {
    assert.equal(response.text.includes(root), false, '响应正文不得含绝对根路径');
    assert.equal(headers.includes(root), false, '响应头不得含绝对根路径');
  }
}

function assertUpgrade(response: RawHttpResult, expected: ReturnType<typeof expectedUpgrade>) {
  assert.equal(response.status, 200);
  assertCommonJson(response);
  assert.match(expected.sha256, /^[0-9a-f]{64}$/);
  assert.equal(Buffer.from(expected.signature, 'base64').length, 64);
  assert.equal(response.text, JSON.stringify({ ok: true, upgrade: expected }));
}

function readDatabaseBuffers(dir: string): Buffer[] {
  return ['subdeck.db', 'subdeck.db-wal', 'subdeck.db-shm'].flatMap((name) => {
    try {
      return [fs.readFileSync(path.join(dir, name))];
    } catch {
      return [];
    }
  });
}

test('合法上报：200 原始体逐字节、响应头、写采样与 last_*、入队只带 id/name/group', async (t) => {
  const calls: EnqueueCall[] = [];
  const { ctx, port } = await startApp(t, {
    b4Clock: () => CLOCK,
    b4ReportEnqueue: (...args) => calls.push(args),
  });
  const host = seedHost(ctx.db, requireKey(ctx), {
    name: 'b4-report-main',
    group: 'lab',
    token: TOKEN,
  });
  const response = await postReport(port, { token: TOKEN, body: validPayload() });
  assert.equal(response.status, 200, response.text);
  assertBareOk(response);
  assert.equal(response.raw.length, 11);
  assert.equal(tableCount(ctx.db, 'host_samples'), 1);
  assertHostRow(ctx, host.id);
  assertEnqueue(calls, host);
});

test('指标入队抛错不影响上报：仍 200 且采样已提交', async (t) => {
  const { ctx, port } = await startApp(t, {
    b4Clock: () => CLOCK,
    b4ReportEnqueue: () => {
      throw new Error('enqueue down');
    },
  });
  seedHost(ctx.db, requireKey(ctx), { token: TOKEN });
  const response = await postReport(port, { token: TOKEN, body: validPayload() });
  assert.equal(response.status, 200, response.text);
  assertBareOk(response);
  assert.equal(tableCount(ctx.db, 'host_samples'), 1);
});

test('根路径唯一：旧 /api/host/report 与 /deck/api/v1/host/report 一律 404，不写采样', async (t) => {
  const { ctx, port } = await startApp(t, { b4Clock: () => CLOCK });
  seedHost(ctx.db, requireKey(ctx), { token: TOKEN });
  for (const legacyPath of ['/api/host/report', '/deck/api/v1/host/report']) {
    const legacy = await postReport(port, {
      token: TOKEN,
      path: legacyPath,
      body: validPayload(),
    });
    assert.equal(legacy.status, 404, legacyPath);
    assert.equal(legacy.headers.location, undefined, legacyPath);
  }
  // 旧路径没有触达业务：没有采样、没有 last_* 更新。
  assert.equal(tableCount(ctx.db, 'host_samples'), 0);
  const rootResponse = await postReport(port, { token: TOKEN, body: validPayload() });
  assert.equal(rootResponse.status, 200);
  assertBareOk(rootResponse);
  assert.equal(tableCount(ctx.db, 'host_samples'), 1);
});

test('401 矩阵：无头/格式错/随机/轮换后/删除后/Basic/query/x-api-key 逐字节同体同头', async (t) => {
  const { ctx, port } = await startApp(t, { b4Clock: () => CLOCK });
  const rotatedToken = `hk_${'R'.repeat(32)}`;
  const deletedToken = `hk_${'D'.repeat(32)}`;
  seedHost(ctx.db, requireKey(ctx), { token: TOKEN });
  const rotatedHost = seedHost(ctx.db, requireKey(ctx), {
    name: 'b4-rotated',
    token: rotatedToken,
  });
  const deletedHost = seedHost(ctx.db, requireKey(ctx), {
    name: 'b4-deleted',
    token: deletedToken,
  });
  ctx.db
    .prepare('UPDATE hosts SET token_hash = ? WHERE id = ?')
    .run(hashHostToken(`hk_${'N'.repeat(32)}`), rotatedHost.id);
  ctx.db.prepare('DELETE FROM hosts WHERE id = ?').run(deletedHost.id);
  const body = validPayload();
  const baseline = await postReport(port, { body });
  assertError(baseline, 401, OLD_ERRORS.unauthorized);
  const attempts = [
    await postReport(port, { body }),
    await postReport(port, { token: 'not-a-bearer', body }),
    await postReport(port, { token: `hk_${'b'.repeat(32)}`, body }),
    await postReport(port, { token: rotatedToken, body }),
    await postReport(port, { token: deletedToken, body }),
    await postReport(port, { token: `hk_${'b'.repeat(33)}`, body }),
    await postReport(port, { headers: { authorization: `Basic ${TOKEN}` }, body }),
    await postReport(port, { path: `/api/v1/host/report?token=${TOKEN}`, body }),
    await postReport(port, { headers: { 'x-api-key': TOKEN }, body }),
    await postReport(port, { token: `sk-${'c'.repeat(48)}`, body }),
  ];
  for (const attempt of attempts) {
    assert.equal(attempt.status, 401);
    assert.equal(Buffer.compare(attempt.raw, baseline.raw), 0);
    assert.deepEqual(normalizedHeaders(attempt.headers), normalizedHeaders(baseline.headers));
    assert.equal(attempt.headers['www-authenticate'], undefined);
    assert.equal(attempt.headers['set-cookie'], undefined);
    assert.equal(attempt.text.includes(TOKEN), false);
  }
});

test('401/405/415 只发请求头即返回：校验前不读取 body', async (t) => {
  const { ctx, port } = await startApp(t, { b4Clock: () => CLOCK });
  seedHost(ctx.db, requireKey(ctx), { token: TOKEN });
  const unauthorized = await headersOnlyRequest(port, {
    path: '/api/v1/host/report',
    headers: { 'content-type': 'application/json' },
    declaredLength: 5000,
  });
  assertError(unauthorized, 401, OLD_ERRORS.unauthorized);
  assert.ok(unauthorized.elapsedMs < 2000, `401 耗时 ${unauthorized.elapsedMs}ms`);
  const wrongMethod = await headersOnlyRequest(port, {
    method: 'PUT',
    path: '/api/v1/host/report',
    headers: { 'content-type': 'text/plain' },
    declaredLength: 5000,
  });
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.allow, 'POST');
  assert.equal(wrongMethod.text, JSON.stringify({ error: { message: '仅支持 POST' } }));
  assert.ok(wrongMethod.elapsedMs < 2000, `405 耗时 ${wrongMethod.elapsedMs}ms`);
  const wrongType = await headersOnlyRequest(port, {
    path: '/api/v1/host/report',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'text/plain' },
    declaredLength: 5000,
  });
  assertError(wrongType, 415, OLD_ERRORS.unsupportedType);
  assert.ok(wrongType.elapsedMs < 2000, `415 耗时 ${wrongType.elapsedMs}ms`);
});

test('非 POST 六方法 405 + Allow: POST + 旧体；不消耗 per-IP 限流', async (t) => {
  const { ctx, port } = await startApp(t, { b4Clock: () => CLOCK });
  seedHost(ctx.db, requireKey(ctx), { token: TOKEN });
  const methods = ['GET', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD'];
  for (const method of methods) {
    const response = await (rawRequest as RawRequest)(port, {
      method,
      path: '/api/v1/host/report',
      headers: { 'content-type': 'text/plain' },
      body: method === 'HEAD' ? undefined : 'not-json',
    });
    assert.equal(response.status, 405);
    assert.equal(response.headers.allow, 'POST');
    assert.equal(response.headers['cache-control'], 'no-store');
    if (method === 'HEAD') assert.equal(response.raw.length, 0);
    else assert.equal(response.text, JSON.stringify({ error: { message: '仅支持 POST' } }));
  }
  // 旧路径抽样：不再有 405/200，统一 404。
  for (const legacyPath of ['/api/host/report', '/deck/api/v1/host/report']) {
    const response = await rawRequest(port, { method: 'PUT', path: legacyPath });
    assert.equal(response.status, 404, legacyPath);
  }
  for (let index = 0; index < 125; index += 1) {
    const response = await rawRequest(port, { method: 'PUT', path: '/api/v1/host/report' });
    assert.equal(response.status, 405);
  }
  const accepted = await postReport(port, { token: TOKEN, body: validPayload() });
  assertBareOk(accepted);
});

test('非 POST 六方法只发请求头也立即 405：声明 body 但从未读取', async (t) => {
  const { port } = await startApp(t, { b4Clock: () => CLOCK });
  for (const method of ['GET', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD']) {
    const response = await headersOnlyRequest(port, {
      method,
      path: '/api/v1/host/report',
      headers: { 'content-type': 'text/plain' },
      declaredLength: 5000,
    });
    assert.equal(response.status, 405);
    assert.equal(response.headers.allow, 'POST');
    assert.ok(response.elapsedMs < 2000, `${method} 405 耗时 ${response.elapsedMs}ms`);
    if (method !== 'HEAD') {
      assert.equal(response.text, JSON.stringify({ error: { message: '仅支持 POST' } }));
    }
  }
});

test('per-IP 限流：120 次未鉴权 401 后第 121 次 429；XFF 不改桶；旧路径不进桶', async (t) => {
  const { ctx, port } = await startApp(t, { b4Clock: () => CLOCK });
  seedHost(ctx.db, requireKey(ctx), { token: TOKEN });
  for (let index = 0; index < 120; index += 1) {
    const response = await postReport(port, { rawBody: '{}' });
    assert.equal(response.status, 401);
  }
  const limited = await headersOnlyRequest(port, {
    path: '/api/v1/host/report',
    headers: { 'content-type': 'application/json' },
    declaredLength: 100,
  });
  assertError(limited, 429, OLD_ERRORS.rateLimited);
  assertRetryAfter(limited.headers['retry-after']);
  assert.ok(limited.elapsedMs < 2000, `429 耗时 ${limited.elapsedMs}ms`);
  const spoofed = await postReport(port, {
    headers: { 'x-forwarded-for': '203.0.113.99' },
    body: validPayload(),
  });
  assert.equal(spoofed.status, 429);
  assertRetryAfter(spoofed.headers['retry-after']);
  // 旧路径不在外部面里，直接 404，不共享也不放大限流桶。
  for (const legacyPath of ['/api/host/report', '/deck/api/v1/host/report']) {
    const legacy = await postReport(port, {
      token: TOKEN,
      path: legacyPath,
      body: validPayload(),
    });
    assert.equal(legacy.status, 404, legacyPath);
    assert.equal(legacy.headers['retry-after'], undefined, legacyPath);
  }
});

test('同 token 15 秒去重：429 真实整数 Retry-After；15 秒后接受；不同 host 独立', async (t) => {
  let clock = CLOCK;
  const { ctx, port } = await startApp(t, { b4Clock: () => clock });
  const hostA = seedHost(ctx.db, requireKey(ctx), {
    token: TOKEN,
    lastSeenMs: clock - 5000,
    lastTs: 0,
  });
  seedHost(ctx.db, requireKey(ctx), { name: 'b4-dedup-b', token: DECK_TOKEN });
  const tooFast = await postReport(port, { token: TOKEN, body: validPayload() });
  assertError(tooFast, 429, OLD_ERRORS.tooFrequent);
  assert.equal(tooFast.headers['retry-after'], '10');
  assert.equal(tableCount(ctx.db, 'host_samples'), 0);
  assertHostUnchanged(ctx, hostA.id, {
    last_seen_ms: clock - 5000,
    last_ts: 0,
    last_sample_json: '',
    last_agent_version: '',
  });
  const otherHost = await postReport(port, { token: DECK_TOKEN, body: validPayload() });
  assertBareOk(otherHost);
  clock += 15_000;
  const recovered = await postReport(port, { token: TOKEN, body: validPayload(ts(clock)) });
  assertBareOk(recovered);
  assert.equal(tableCount(ctx.db, 'host_samples'), 2);
});

test('时间戳窗口 -600s/+60s 边界接受；超窗/缺失/非整数 400；ts<=last_ts 409 先于 429', async (t) => {
  const { ctx, port } = await startApp(t, { b4Clock: () => CLOCK });
  const host = seedHost(ctx.db, requireKey(ctx), { token: TOKEN });
  const nowSec = ts();
  const cases = [
    { payload: validPayload(nowSec - 600), status: 200 },
    { payload: validPayload(nowSec + 60), status: 200 },
    { payload: validPayload(nowSec - 601), status: 400, message: '采样时间戳超出允许窗口' },
    { payload: validPayload(nowSec + 61), status: 400, message: '采样时间戳超出允许窗口' },
    {
      payload: withoutTimestamp(validPayload(nowSec)),
      status: 400,
      message: '请求体缺少必填字段：ts',
    },
    { payload: validPayload(`${nowSec}`), status: 400, message: 'ts必须是整数' },
    { payload: validPayload(nowSec + 0.5), status: 400, message: 'ts必须是整数' },
  ];
  for (const item of cases) {
    const response = await sendFresh(ctx, port, host, item.payload);
    if (item.status === 200) assertBareOk(response);
    else {
      assert.ok(item.message, '400 用例缺少期望文案');
      assertError(response, item.status, item.message);
    }
  }
  const acceptedSamples = tableCount(ctx.db, 'host_samples');
  ctx.db
    .prepare('UPDATE hosts SET last_seen_ms = ?, last_ts = ? WHERE id = ?')
    .run(CLOCK - 5000, nowSec, host.id);
  const replay = await postReport(port, { token: TOKEN, body: validPayload(nowSec) });
  assertError(replay, 409, OLD_ERRORS.timestampOrder);
  assert.equal(replay.headers['retry-after'], undefined);
  const older = await postReport(port, { token: TOKEN, body: validPayload(nowSec - 1) });
  assertError(older, 409, OLD_ERRORS.timestampOrder);
  assert.equal(older.headers['retry-after'], undefined);
  assert.equal(tableCount(ctx.db, 'host_samples'), acceptedSamples);
});

test('请求体白名单/语法：非法 JSON、未知字段、缺失、数组、字符串数字、NaN 一律 400', async (t) => {
  const { ctx, port } = await startApp(t, { b4Clock: () => CLOCK });
  const host = seedHost(ctx.db, requireKey(ctx), { token: TOKEN });
  const cases = [
    { raw: '{not json', message: '请求体不是合法 JSON' },
    { raw: '[]', message: '请求体必须是 JSON 对象' },
    { raw: '"text"', message: '请求体必须是 JSON 对象' },
    { raw: JSON.stringify({ ...validPayload(), host_id: 1 }), message: '请求体包含未知字段' },
    { raw: JSON.stringify({ ...validPayload(), name: 'other' }), message: '请求体包含未知字段' },
    { raw: JSON.stringify({ ...validPayload(), token: 'x' }), message: '请求体包含未知字段' },
    {
      raw: JSON.stringify(withoutTimestamp(validPayload())),
      message: '请求体缺少必填字段：ts',
    },
    { raw: JSON.stringify(validPayload(ts(), { cpu_pct: '10' })), message: 'cpu_pct必须是数值' },
    { raw: JSON.stringify(validPayload(ts(), { cpu_pct: null })), message: 'cpu_pct必须是数值' },
    {
      raw: `{"ts":${ts()},"cpu_pct":NaN}`,
      message: '请求体不是合法 JSON',
    },
  ];
  for (const item of cases) {
    const before = tableCount(ctx.db, 'host_samples');
    const response = await sendFresh(ctx, port, host, item.raw);
    assertError(response, 400, item.message);
    assert.equal(tableCount(ctx.db, 'host_samples'), before);
  }
});

test('请求体边界：used>total、回环 ip、virt/packet_loss/agent_version 非法 400 且不写采样', async (t) => {
  const { ctx, port } = await startApp(t, { b4Clock: () => CLOCK });
  const host = seedHost(ctx.db, requireKey(ctx), { token: TOKEN });
  const cases = [
    { mem_used_bytes: 9_000_000_000 },
    { disk_used_bytes: 200_000_000_000 },
    { ip: '127.0.0.1' },
    { virt: 'bogus' },
    { virt: 3 },
    { packet_loss_pct: 33.33 },
    { agent_version: 'x'.repeat(33) },
    { cpu_cores: 0 },
    { cpu_cores: 1.5 },
    { cpu_cores: '4' },
    { latency_ms: -1 },
    { latency_ms: 60001 },
    { packet_loss_pct: -1 },
    { packet_loss_pct: 101 },
  ];
  for (const overrides of cases) {
    const before = tableCount(ctx.db, 'host_samples');
    const response = await sendFresh(ctx, port, host, validPayload(ts(), overrides));
    assert.equal(response.status, 400, `${JSON.stringify(overrides)} -> ${response.text}`);
    assertCommonJson(response);
    assert.equal(response.text.includes(TOKEN), false);
    assert.equal(tableCount(ctx.db, 'host_samples'), before);
  }
});

test('upgrade_result 非法：整条忽略但上报仍 200，不写 last_upgrade_*', async (t) => {
  const { ctx, port } = await startApp(t, { b4Clock: () => CLOCK });
  const host = seedHost(ctx.db, requireKey(ctx), { token: TOKEN });
  const invalid = { from: '2.8', to: AGENT_VERSION, status: 'success' };
  const response = await sendFresh(
    ctx,
    port,
    host,
    validPayload(ts(), { upgrade_result: invalid }),
  );
  assertBareOk(response);
  const row = ctx.db
    .prepare(
      'SELECT last_upgrade_status, last_upgrade_from, last_upgrade_to FROM hosts WHERE id = ?',
    )
    .get(host.id);
  assert.deepEqual(
    { ...row },
    {
      last_upgrade_status: '',
      last_upgrade_from: '',
      last_upgrade_to: '',
    },
  );
});

test('请求体上限：声明 32769 不读 body 即 413；chunked 超限 413；恰好 32768 接受', async (t) => {
  const { ctx, port } = await startApp(t, { b4Clock: () => CLOCK });
  const host = seedHost(ctx.db, requireKey(ctx), { token: TOKEN });
  const declared = await headersOnlyRequest(port, {
    path: '/api/v1/host/report',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    declaredLength: BODY_LIMIT + 1,
  });
  assertError(declared, 413, OLD_ERRORS.payloadTooLarge);
  assert.ok(declared.elapsedMs < 2000, `声明 413 耗时 ${declared.elapsedMs}ms`);
  const oversized = JSON.stringify({ ...validPayload(), pad: 'x'.repeat(40_000) });
  const chunked = await chunkedRequest(port, {
    path: '/api/v1/host/report',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    chunks: [oversized.slice(0, 10_000), oversized.slice(10_000, 30_000), oversized.slice(30_000)],
  });
  assertError(chunked, 413, OLD_ERRORS.payloadTooLarge);
  const exact = paddedPayload(validPayload(), BODY_LIMIT);
  assert.equal(Buffer.byteLength(exact), BODY_LIMIT);
  const accepted = await sendFresh(ctx, port, host, exact);
  assertBareOk(accepted);
});

test('Content-Type 必须 application/json：text/plain/ld+json/缺失 415；参数与大小写变体接受', async (t) => {
  const { ctx, port } = await startApp(t, { b4Clock: () => CLOCK });
  const host = seedHost(ctx.db, requireKey(ctx), { token: TOKEN });
  const body = JSON.stringify(validPayload());
  for (const contentType of [
    'text/plain',
    'application/ld+json',
    'text/json',
    'application/vnd.api+json',
    null,
  ]) {
    ctx.db.prepare('UPDATE hosts SET last_seen_ms = 0, last_ts = 0 WHERE id = ?').run(host.id);
    const response = await postReport(port, {
      token: TOKEN,
      rawBody: body,
      contentType,
    });
    assertError(response, 415, OLD_ERRORS.unsupportedType);
  }
  const acceptedTypes = [
    'application/json; charset=utf-8',
    'Application/JSON; Charset=UTF-8',
    'application/json;charset=utf-8',
  ];
  for (const contentType of acceptedTypes) {
    ctx.db.prepare('UPDATE hosts SET last_seen_ms = 0, last_ts = 0 WHERE id = ?').run(host.id);
    const response = await postReport(port, { token: TOKEN, rawBody: body, contentType });
    assertBareOk(response);
  }
});

test('升级对象：资产齐全 + auto_update=1 + HTTPS 根基地址时逐字节返回', async (t) => {
  const root = makeAssetRoot(t);
  seedAgentAssets(root, AGENT_VERSION);
  const { ctx, port } = await startApp(t, {
    agentAssetRoots: [root],
    b4Clock: () => CLOCK,
  });
  setSetting(ctx.db, 'public_base_url', 'https://example.test');
  seedHost(ctx.db, requireKey(ctx), { name: 'b4-upgrade-root', token: TOKEN, autoUpdate: true });
  const expected = expectedUpgrade(root, 'linux-amd64');
  const rootResponse = await postReport(port, {
    token: TOKEN,
    body: validPayload(ts(), { agent_version: '2.9.0', arch: 'amd64' }),
  });
  assertUpgrade(rootResponse, expected);
  assert.equal(rootResponse.text.includes(TOKEN), false);
});

test('多根资产一致：高优先部分根整版本跳过，下载与升级同来自低优先完整根且不泄漏路径', async (t) => {
  const high = makeAssetRoot(t);
  const low = makeAssetRoot(t);
  seedAgentVersionDir(high, AGENT_VERSION, {
    'install.sh': '#!/bin/sh\necho HIGH-PARTIAL\n',
    'linux-amd64': Buffer.from('HIGH-PARTIAL-AMD64'),
  });
  seedAgentAssets(low, AGENT_VERSION, {
    installScript: '#!/bin/sh\necho LOW-COMPLETE\n',
    binaries: {
      'linux-amd64': Buffer.from('LOW-COMPLETE-AMD64'),
      'linux-arm64': Buffer.from('LOW-COMPLETE-ARM64'),
    },
  });
  const { ctx, port } = await startApp(t, {
    agentAssetRoots: [high, low],
    b4Clock: () => CLOCK,
  });
  setSetting(ctx.db, 'public_base_url', 'https://example.test');
  seedHost(ctx.db, requireKey(ctx), { name: 'b4-multiroot', token: TOKEN, autoUpdate: true });
  const response = await postReport(port, {
    token: TOKEN,
    body: validPayload(ts(), { agent_version: '2.9.0', arch: 'amd64' }),
  });
  assertUpgrade(response, expectedUpgrade(low, 'linux-amd64'));
  assert.equal(response.text.includes('HIGH-PARTIAL'), false);
  assertNoRootLeak(response, [high, low]);
  for (const file of ['install.sh', 'SHA256SUMS', 'linux-amd64', 'linux-arm64']) {
    const download = await rawRequest(port, {
      path: `/api/v1/host/agent/${AGENT_VERSION}/${file}`,
    });
    assert.equal(download.status, 200);
    assert.deepEqual(download.raw, fs.readFileSync(path.join(low, AGENT_VERSION, file)));
    assertNoRootLeak(download, [high, low]);
  }
});

test('多根资产一致：高优先根完整缺 .sig 不借低根升级，公开下载来自高根', async (t) => {
  const high = makeAssetRoot(t);
  const low = makeAssetRoot(t);
  seedAgentAssets(high, AGENT_VERSION, {
    installScript: '#!/bin/sh\necho HIGH-NOSIG\n',
    binaries: {
      'linux-amd64': Buffer.from('HIGH-NOSIG-AMD64'),
      'linux-arm64': Buffer.from('HIGH-NOSIG-ARM64'),
    },
    withSignature: false,
  });
  seedAgentAssets(low, AGENT_VERSION, {
    installScript: '#!/bin/sh\necho LOW-SIG\n',
    binaries: {
      'linux-amd64': Buffer.from('LOW-SIG-AMD64'),
      'linux-arm64': Buffer.from('LOW-SIG-ARM64'),
    },
  });
  const { ctx, port } = await startApp(t, {
    agentAssetRoots: [high, low],
    b4Clock: () => CLOCK,
  });
  setSetting(ctx.db, 'public_base_url', 'https://example.test');
  seedHost(ctx.db, requireKey(ctx), { name: 'b4-multiroot-nosig', token: TOKEN, autoUpdate: true });
  const response = await postReport(port, {
    token: TOKEN,
    body: validPayload(ts(), { agent_version: '2.9.0', arch: 'amd64' }),
  });
  assertBareOk(response);
  assertNoRootLeak(response, [high, low]);
  for (const file of ['install.sh', 'SHA256SUMS', 'linux-amd64', 'linux-arm64']) {
    const download = await rawRequest(port, {
      path: `/api/v1/host/agent/${AGENT_VERSION}/${file}`,
    });
    assert.equal(download.status, 200);
    assert.deepEqual(download.raw, fs.readFileSync(path.join(high, AGENT_VERSION, file)));
    assert.equal(download.text.includes('LOW-SIG'), false);
  }
});

test('升级 fail closed：public_base_url 带 /deck 前缀时 200 且无 upgrade 键', async (t) => {
  const root = makeAssetRoot(t);
  seedAgentAssets(root, AGENT_VERSION);
  const { ctx, port } = await startApp(t, { agentAssetRoots: [root], b4Clock: () => CLOCK });
  setSetting(ctx.db, 'public_base_url', 'https://example.test/deck');
  seedHost(ctx.db, requireKey(ctx), { token: TOKEN, autoUpdate: true });
  const response = await postReport(port, {
    token: TOKEN,
    body: validPayload(ts(), { agent_version: '2.9.0', arch: 'aarch64' }),
  });
  assertBareOk(response);
  assert.equal(Object.hasOwn(JSON.parse(response.text), 'upgrade'), false);
});

test('升级 URL 信任边界：未配置时可信代理 + HTTPS 生成，直连不生成（C5）', async (t) => {
  const root = makeAssetRoot(t);
  seedAgentAssets(root, AGENT_VERSION);
  const trusted = await startApp(t, {
    agentAssetRoots: [root],
    b4Clock: () => CLOCK,
    b4Env: { TRUST_PROXY: '127.0.0.1', PROXY_SECRET: '' },
  });
  const forwardHeaders = {
    'x-forwarded-proto': 'https',
    'x-forwarded-host': 'proxy.example.test',
  };
  const rootHost = seedHost(trusted.ctx.db, requireKey(trusted.ctx), {
    name: 'b4-upgrade-proxy',
    token: TOKEN,
    autoUpdate: true,
  });
  const expectedRoot = expectedUpgrade(root, 'linux-amd64');
  expectedRoot.url = `https://proxy.example.test/api/v1/host/agent/${AGENT_VERSION}/linux-amd64`;
  assertUpgrade(
    await postReport(trusted.port, {
      token: TOKEN,
      headers: forwardHeaders,
      body: validPayload(ts(), { agent_version: '2.9.0', arch: 'amd64' }),
    }),
    expectedRoot,
  );

  // 直连（无代理头）落到 http://127.0.0.1 → 非 HTTPS，不生成升级。
  assertBareOk(
    await sendFresh(
      trusted.ctx,
      trusted.port,
      rootHost,
      validPayload(ts(), { agent_version: '2.9.0', arch: 'amd64' }),
    ),
  );
});

test('升级 URL 信任边界：不可信代理的 X-Forwarded-* 与伪造 Host 被忽略（C5）', async (t) => {
  const root = makeAssetRoot(t);
  seedAgentAssets(root, AGENT_VERSION);
  const untrusted = await startApp(t, {
    agentAssetRoots: [root],
    b4Clock: () => CLOCK,
    b4Env: { TRUST_PROXY: '', PROXY_SECRET: '' },
  });
  const host = seedHost(untrusted.ctx.db, requireKey(untrusted.ctx), {
    name: 'b4-upgrade-untrusted',
    token: TOKEN,
    autoUpdate: true,
  });
  const forwardHeaders = {
    'x-forwarded-proto': 'https',
    'x-forwarded-host': 'proxy.example.test',
  };
  for (const headers of [
    { ...forwardHeaders },
    { ...forwardHeaders, host: 'spoof.example.test' },
  ]) {
    assertBareOk(
      await sendFreshWithHeaders(
        untrusted.ctx,
        untrusted.port,
        host,
        validPayload(ts(), { agent_version: '2.9.0', arch: 'amd64' }),
        headers,
      ),
    );
  }
});

test('升级省略：auto_update=0、HTTP 基地址、缺 .sig、清单不匹配、版本/架构不满足 → 200 无 upgrade 键', async (t) => {
  const root = makeAssetRoot(t);
  seedAgentAssets(root, AGENT_VERSION);
  const { ctx, port } = await startApp(t, { agentAssetRoots: [root], b4Clock: () => CLOCK });
  const host = seedHost(ctx.db, requireKey(ctx), { token: TOKEN, autoUpdate: false });
  const upgradePayload = validPayload(ts(), { agent_version: '2.9.0', arch: 'amd64' });
  const expectBare = async (payload: ReportPayload) =>
    assertBareOk(await sendFresh(ctx, port, host, payload));
  await expectBare(upgradePayload);
  ctx.db.prepare('UPDATE hosts SET auto_update = 1 WHERE id = ?').run(host.id);
  setSetting(ctx.db, 'public_base_url', 'http://example.test');
  await expectBare(upgradePayload);
  setSetting(ctx.db, 'public_base_url', 'https://example.test/other');
  await expectBare(upgradePayload);
  setSetting(ctx.db, 'public_base_url', 'https://example.test');
  fs.rmSync(path.join(root, AGENT_VERSION, 'linux-amd64.sig'));
  await expectBare(upgradePayload);
  seedAgentAssets(root, AGENT_VERSION);
  const manifest = path.join(root, AGENT_VERSION, 'SHA256SUMS');
  const original = fs.readFileSync(manifest, 'utf8');
  fs.writeFileSync(
    manifest,
    original.replace(/^[0-9a-f]{64} {2}linux-amd64$/m, `${'0'.repeat(64)}  linux-amd64`),
  );
  await expectBare(upgradePayload);
  fs.writeFileSync(manifest, original);
  await expectBare(validPayload(ts(), { agent_version: AGENT_VERSION, arch: 'amd64' }));
  await expectBare(validPayload(ts(), { agent_version: '2.9.0', arch: 'riscv64' }));
});

test('503：secret.key 不可用 → 旧安全文案，不读 body、不写库且不含 token', async (t) => {
  const stubCrypto = {
    keyPresent: false,
    decrypt: (): null => null,
    encrypt: () => {
      throw new Error('no key');
    },
  };
  const { ctx, port } = await startApp(t, { b4Crypto: stubCrypto, b4Clock: () => CLOCK });
  const host = seedHost(ctx.db, requireKey(ctx), { token: TOKEN });
  const response = await headersOnlyRequest(port, {
    path: '/api/v1/host/report',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    declaredLength: 5000,
  });
  assert.equal(response.status, 503);
  assertCommonJson(response);
  assert.equal(response.text, JSON.stringify({ error: { message: HOST_SECRET_MESSAGE } }));
  assert.ok(response.elapsedMs < 2000, `503 耗时 ${response.elapsedMs}ms`);
  assert.equal(response.text.includes(TOKEN), false);
  assert.equal(tableCount(ctx.db, 'host_samples'), 0);
  assertHostUnchanged(ctx, host.id, {
    last_seen_ms: 0,
    last_ts: 0,
    last_sample_json: '',
    last_agent_version: '',
  });
});

test('失败不写采样：401/409/429/413/415 后 host_samples 与 last_* 不变', async (t) => {
  const { ctx, port } = await startApp(t, { b4Clock: () => CLOCK });
  const host = seedHost(ctx.db, requireKey(ctx), {
    token: TOKEN,
    lastSeenMs: CLOCK - 30_000,
    lastTs: 100,
  });
  const initial = hostSnapshot(ctx, host.id);
  const unauthorized = await postReport(port, {
    token: `hk_${'Q'.repeat(32)}`,
    body: validPayload(),
  });
  assertError(unauthorized, 401, OLD_ERRORS.unauthorized);
  assertHostUnchanged(ctx, host.id, initial);
  ctx.db.prepare('UPDATE hosts SET last_ts = ? WHERE id = ?').run(ts(), host.id);
  const staleBaseline = hostSnapshot(ctx, host.id);
  const stale = await postReport(port, { token: TOKEN, body: validPayload(ts()) });
  assertError(stale, 409, OLD_ERRORS.timestampOrder);
  assertHostUnchanged(ctx, host.id, staleBaseline);
  ctx.db
    .prepare('UPDATE hosts SET last_seen_ms = ?, last_ts = 0 WHERE id = ?')
    .run(CLOCK - 5000, host.id);
  const dedupeBaseline = hostSnapshot(ctx, host.id);
  const frequent = await postReport(port, { token: TOKEN, body: validPayload() });
  assertError(frequent, 429, OLD_ERRORS.tooFrequent);
  assertHostUnchanged(ctx, host.id, dedupeBaseline);
  const tooLarge = await headersOnlyRequest(port, {
    path: '/api/v1/host/report',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    declaredLength: BODY_LIMIT + 1,
  });
  assertError(tooLarge, 413, OLD_ERRORS.payloadTooLarge);
  assertHostUnchanged(ctx, host.id, dedupeBaseline);
  const wrongType = await postReport(port, {
    token: TOKEN,
    rawBody: JSON.stringify(validPayload()),
    contentType: 'text/plain',
  });
  assertError(wrongType, 415, OLD_ERRORS.unsupportedType);
  assertHostUnchanged(ctx, host.id, dedupeBaseline);
  assert.equal(tableCount(ctx.db, 'host_samples'), 0);
});

test('响应与数据库文件不含完整 token 明文', async (t) => {
  const { ctx, port } = await startApp(t, { b4Clock: () => CLOCK });
  seedHost(ctx.db, requireKey(ctx), { token: TOKEN });
  const response = await postReport(port, { token: TOKEN, body: validPayload() });
  assertBareOk(response);
  assert.equal(response.text.includes(TOKEN), false);
  const needle = Buffer.from(TOKEN, 'utf8');
  for (const buffer of readDatabaseBuffers(ctx.dir)) {
    assert.equal(buffer.includes(needle), false);
  }
  assert.equal(tableCount(ctx.db, 'host_samples'), 1);
});
