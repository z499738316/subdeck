/* S4-22 C1：只经既有根入口观察行为；网络 / DNS / 通知全部为合成 stub。 */
import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

export const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-s422-'), { mode: 0o700 });
process.env.DATA_DIR = dataDir;
process.env.SUB_DECK_HOLIDAY_SCHEDULER = '0';

export const checks = await import('../../src/tvbox-checks.js');
export const { db, insertResource } = await import('../../src/db.js');
export const { createLogger } = await import('../../src/infra/logger.js');
export const { createChannel, waitForNotificationsIdle } =
  await import('../../src/notifications.js');

export const PUBLIC_IP = '93.184.216.34';
const originalFetch = globalThis.fetch;
const originalDnsLookup = dns.lookup;
const originalDateNow = Date.now;
let resourceSeq = 0;

export const world = {
  probeHandler: null,
  fetchLog: [],
  dnsLog: [],
  events: [],
  inFlight: 0,
  peakInFlight: 0,
};

export function record(kind, detail = {}) {
  world.events.push({ kind, ...detail });
}

export function textResponse(body = 'ok', { status = 200, headers = {} } = {}) {
  return new Response(body, {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8', ...headers },
  });
}

export function jsonResponse(body = '{}', { status = 200, headers = {} } = {}) {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

export function redirectResponse(location, { status = 302 } = {}) {
  return new Response('redirect', { status, headers: { location } });
}

/**
 * 流式响应：记录 reader.cancel 与读取次数，供 2MB 截断与 3xx body 取消断言。
 * 304 等 null-body 状态不允许带流式 body，由调用方改用 textResponse(null)。
 */
export function streamResponse(
  chunks,
  { status = 200, headers = {}, url = '', close = true } = {},
) {
  const observed = { reads: 0, cancelled: false };
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      if (close) controller.close();
    },
    pull() {
      observed.reads += 1;
    },
    cancel() {
      observed.cancelled = true;
      record('body-cancel', { url });
    },
  });
  return { response: new Response(stream, { status, headers }), observed };
}

/** 永不自然返回的 handler：只在 signal abort 时以 AbortError 拒绝。 */
export function hangingHandler(filter = () => true, fallback = () => textResponse('ok')) {
  return async (url, options = {}) => {
    if (!filter(url)) return fallback(url, options);
    if (!options?.signal) return new Promise(() => {});
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        const err = new Error('This operation was aborted');
        err.name = 'AbortError';
        reject(err);
      };
      if (options.signal.aborted) onAbort();
      else options.signal.addEventListener('abort', onAbort, { once: true });
    });
  };
}

/** 挂起直到 gate resolve 才返回响应：用于并发峰值观测后放行。 */
export function gatedHandler(gate, respond = () => jsonResponse({ sites: [{ key: 'k' }] })) {
  return async (url, options = {}) => {
    await gate.promise;
    return respond(url, options);
  };
}

globalThis.fetch = async (input, options = {}) => {
  const url = String(input);
  world.inFlight += 1;
  world.peakInFlight = Math.max(world.peakInFlight, world.inFlight);
  world.fetchLog.push({ url, options, at: Date.now(), seq: world.fetchLog.length + 1 });
  record('fetch', { url, seq: world.fetchLog.length });
  try {
    if (world.probeHandler) return await world.probeHandler(url, options, world.fetchLog.length);
    return textResponse('ok');
  } finally {
    world.inFlight -= 1;
  }
};

const dnsMap = new Map();
dns.lookup = async (host, options) => {
  const key = String(host).toLowerCase();
  world.dnsLog.push({ host: key, options });
  record('dns', { host: key });
  const selected = dnsMap.has(key) ? dnsMap.get(key) : PUBLIC_IP;
  if (selected === 'throw') {
    const err = new Error(`getaddrinfo ENOTFOUND ${key}`);
    err.code = 'ENOTFOUND';
    throw err;
  }
  const addresses = Array.isArray(selected) ? selected : [selected];
  return addresses.map((address) => ({ address, family: net.isIP(address) }));
};

export function setDns(host, addresses) {
  dnsMap.set(String(host).toLowerCase(), addresses);
}

export function resetWorld() {
  checks.stopTvboxChecks();
  db.exec('DELETE FROM tvbox_checks');
  db.exec('DELETE FROM tvbox_check_runs');
  db.exec('DELETE FROM tvbox_live_channels');
  db.exec('DELETE FROM resources');
  db.exec('DELETE FROM notification_deliveries');
  db.exec('DELETE FROM notification_event_state');
  db.exec('DELETE FROM notification_channels');
  checks.resetTvboxCheckTimingForTest();
  world.probeHandler = null;
  world.fetchLog = [];
  world.dnsLog = [];
  world.events = [];
  world.inFlight = 0;
  world.peakInFlight = 0;
  dnsMap.clear();
}

/** 统一注入短计时；默认值便于超时 / 预算用例，个别用例按需覆盖。 */
export function setTiming(overrides = {}) {
  checks.setTvboxCheckTimingForTest({
    requestTimeoutMs: 120,
    targetBudgetMs: 1000,
    runBudgetMs: 4000,
    previewBudgetMs: 1000,
    retryDelayMs: 5,
    hostIntervalMs: 0,
    channelTimeoutMs: 120,
    ...overrides,
  });
}

export function restoreWorld() {
  checks.stopTvboxChecks();
  globalThis.fetch = originalFetch;
  dns.lookup = originalDnsLookup;
  Date.now = originalDateNow;
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
  delete process.env.DATA_DIR;
  delete process.env.SUB_DECK_HOLIDAY_SCHEDULER;
}

export function addTvbox(content, overrides = {}) {
  resourceSeq += 1;
  return insertResource({
    slug: `s422-tvbox-${resourceSeq}`,
    name: overrides.name || `S422 TVBox ${resourceSeq}`,
    kind: 'tvbox_json',
    behavior: 'classical',
    format: 'json',
    interval: 86400,
    description: '',
    content: typeof content === 'string' ? content : JSON.stringify(content),
    sourceUrl: '',
    accessToken: '',
    enabled: true,
    ...overrides,
  });
}

/** 直呼公共探测入口用的最小目标对象（不落库）。 */
export function target(url, type = 'site') {
  return {
    type,
    url,
    name: `S422 ${type}`,
    targetName: `S422 ${type}`,
    hash: `s422-${url}`,
    host: '',
  };
}

export function freshState(overrides = {}) {
  return {
    requestCount: 0,
    requestLimit: 1200,
    hostNext: new Map(),
    timedOut: false,
    ...overrides,
  };
}

export function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

export async function flush(turns = 8) {
  for (let index = 0; index < turns; index += 1) await Promise.resolve();
}

export async function waitFor(predicate, message = 'S4-22 条件未满足', tries = 500) {
  for (let index = 0; index < tries; index += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  throw new Error(message);
}

export async function waitRun(runId, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const run = checks.getTvboxCheckRun(runId);
    if (run.finished) return run;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`S4-22 批次 ${runId} 未在 ${timeoutMs}ms 内完成`);
}

export async function expectHttp(promise, status, message, extraKeys = null) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.status, status);
    if (message) assert.equal(error.message, message);
    if (extraKeys) assert.deepEqual(Object.keys(error.extra || {}), extraKeys);
    return true;
  });
}

export function captureLogger() {
  const lines = [];
  return { lines, logger: createLogger({ sink: (line) => lines.push(line) }) };
}

export function logRecords(captured) {
  return captured.lines.map((line) => JSON.parse(line));
}

/** 建一个监听 tvbox_check_failed 的合成 webhook 渠道（fetch 已被 stub，无真实外呼）。 */
export function addTvboxNotifyChannel(name = 's422-hook') {
  return createChannel({
    name,
    type: 'webhook',
    enabled: true,
    events: ['tvbox_check_failed'],
    allowPrivate: false,
    url: 'http://hook.s422.example.test/hook',
  });
}

export function tvboxDeliveries() {
  return db
    .prepare("SELECT * FROM notification_deliveries WHERE event_type = 'tvbox_check_failed'")
    .all();
}

export function runRow(runId) {
  return db.prepare('SELECT * FROM tvbox_check_runs WHERE run_id = ?').get(String(runId));
}

export function checkRows(runId) {
  return db
    .prepare('SELECT * FROM tvbox_checks WHERE run_id = ? ORDER BY id ASC')
    .all(String(runId));
}
