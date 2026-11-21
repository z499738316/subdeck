/*
 * S4-17 C1 共享测试工具：只经 base 公共入口 src/book-source-checks.js 观察行为。
 * 全部本机 stub（globalThis.fetch + dns.lookup）、临时 DATA_DIR、合成书源，零真实外呼；
 * 期望值内联为安全投影（不含完整 URL/token），C2 搬移后同一份文件必须零改动通过。
 */
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

export const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-s417-book-checks-'), {
  mode: 0o700,
});
process.env.DATA_DIR = dataDir;
process.env.SUB_DECK_HOLIDAY_SCHEDULER = '0';

export const bsc = await import('../../src/book-source-checks.js');
export const { db, insertResource, setSetting } = await import('../../src/db.js');
export const { stringifyBookSources } = await import('../../src/legado.js');
export const { HttpError } = await import('../../src/errors.js');
export const { createLogger } = await import('../../src/infra/logger.js');

const originalFetch = globalThis.fetch;
const originalDnsLookup = dns.lookup;

/* fetch stub：记录每次 url/options；通知 webhook 目标固定回 200 并捕获请求体。 */
export const fetchStub = {
  log: [],
  webhookBodies: [],
  handler: async () => textResponse('ok'),
  clearLog() {
    fetchStub.log = [];
    fetchStub.webhookBodies = [];
  },
  reset() {
    fetchStub.clearLog();
    fetchStub.handler = async () => textResponse('ok');
  },
};

globalThis.fetch = async (input, options = {}) => {
  const url = String(input);
  fetchStub.log.push({ url, options, at: Date.now() });
  if (url === 'https://12.12.12.12/hook') {
    fetchStub.webhookBodies.push(String(options.body ?? ''));
    return new Response('{"ok":true}', {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }
  return fetchStub.handler(url, options, fetchStub.log.length);
};

/* dns stub：默认公网解析；字面量 IP 原样返回；测试可按 host 覆盖（地址数组 / [] / 'throw'）。 */
const dnsMap = new Map();
export const dnsStub = {
  set(host, value) {
    dnsMap.set(String(host).toLowerCase(), value);
  },
  clear() {
    dnsMap.clear();
  },
};

dns.lookup = async (host) => {
  const key = String(host).toLowerCase();
  const override = dnsMap.get(key);
  if (override === 'throw') {
    const err = new Error(`getaddrinfo ENOTFOUND ${key}`);
    err.code = 'ENOTFOUND';
    throw err;
  }
  if (override) return override;
  const family = net.isIP(key);
  if (family > 0) return [{ address: key, family }];
  return [{ address: '93.184.216.34', family: 4 }];
};

export function teardownStubs() {
  globalThis.fetch = originalFetch;
  dns.lookup = originalDnsLookup;
  bsc.resetBookSourceCheckTimingForTest();
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
  delete process.env.DATA_DIR;
  delete process.env.SUB_DECK_HOLIDAY_SCHEDULER;
}

/* 每例前的世界复位：清库表、还原设置、压缩时序、还原 stub。 */
export function resetWorld() {
  db.exec('DELETE FROM book_source_checks');
  db.exec('DELETE FROM book_source_check_runs');
  db.exec('DELETE FROM resources');
  db.exec('DELETE FROM notification_channels');
  db.exec('DELETE FROM notification_deliveries');
  db.exec('DELETE FROM notification_event_state');
  setSetting('book_source_check_auto', '0');
  setSetting('book_source_check_interval_hours', '24');
  dnsStub.clear();
  setProbeTiming();
  fetchStub.reset();
}

export function setProbeTiming(overrides = {}) {
  bsc.resetBookSourceCheckTimingForTest();
  bsc.setBookSourceCheckTimingForTest({
    requestTimeoutMs: 500,
    sourceBudgetMs: 2000,
    runBudgetMs: 10_000,
    retryDelayMs: 5,
    hostIntervalMs: 0,
    manualCooldownMs: 0,
    singleCooldownMs: 0,
    ...overrides,
  });
}

export function textResponse(body = 'ok', { status = 200, headers = {} } = {}) {
  return new Response(body, {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8', ...headers },
  });
}

/* 重定向响应：可选 onBodyCancel 记录“跟随前取消响应体”是否发生。 */
export function redirectResponse(location, { status = 302, onBodyCancel = null } = {}) {
  const body = onBodyCancel
    ? new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array([115, 52, 49, 55]));
        },
        cancel() {
          onBodyCancel();
        },
      })
    : null;
  return new Response(body, { status, headers: { location } });
}

export function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      return;
    }
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => {
      cleanup();
      reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    };
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/* 分块响应体：chunks 为 Uint8Array 或字符串；chunkDelayMs 模拟慢流；onCancel 记录截断取消。 */
export function bodyResponse(chunks, { chunkDelayMs = 0, onCancel = null } = {}) {
  const stream = new ReadableStream({
    start(controller) {
      let index = 0;
      const push = () => {
        if (index >= chunks.length) {
          controller.close();
          return;
        }
        const chunk = chunks[index];
        controller.enqueue(typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk);
        index += 1;
        if (chunkDelayMs > 0) setTimeout(push, chunkDelayMs);
        else push();
      };
      push();
    },
    cancel() {
      if (onCancel) onCancel();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
}

let sourceCounter = 0;
export function bookSource(url, overrides = {}) {
  sourceCounter += 1;
  return {
    bookSourceUrl: url,
    bookSourceName: `S417 书源 ${sourceCounter}`,
    bookSourceGroup: 'S417 测试组',
    enabled: true,
    searchUrl: '',
    ...overrides,
  };
}

let collectionCounter = 0;
export function addCollection(sources, overrides = {}) {
  collectionCounter += 1;
  return insertResource({
    slug: `s417-collection-${collectionCounter}`,
    name: overrides.name || `S417 合集 ${collectionCounter}`,
    kind: 'legado_book_source',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    content: stringifyBookSources(sources),
    accessToken: '',
    enabled: true,
    ...overrides,
  });
}

export async function waitRun(runId, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const run = bsc.getBookSourceCheckRun(runId);
    if (run.finished) return run;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`批次 ${runId} 未在 ${timeoutMs}ms 内完成`);
}
