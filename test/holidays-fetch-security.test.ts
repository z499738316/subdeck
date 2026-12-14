/*
 * B7 返工：节假日抓取 host/重定向/上限安全测试（06-decision-02「安全测试只改指不删除」）。
 *
 * 目标实现：src/modules/holidays/fetch/document.js#fetchHolidayDocument。
 * 官方源只允许 https 的 cdn.jsdelivr.net / raw.githubusercontent.com（主源）与
 * timor.tech（备用源），测试不访问真实外网：用注入的 deps.fetchImpl 返回真实
 * Response 对象，并在 t.after 恢复；assertSafeUrl 用真实 createSafeUrl + 假 DNS 表。
 * 覆盖：固定 host 拒绝、跨 source 混用、逐跳 manual/GET、白名单内跨 host 跟随、
 * 3 次重定向上限、payload_too_large（content-length/流式）与 not_published。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { createSafeUrl } from '../src/modules/b3c/safe-url.js';
import {
  HOLIDAY_BACKUP_HOST,
  HOLIDAY_BACKUP_SOURCE,
  HOLIDAY_FETCH_TIMEOUT_MS,
  HOLIDAY_MAX_REDIRECTS,
  HOLIDAY_PRIMARY_HOSTS,
  HOLIDAY_PRIMARY_SOURCE,
  HOLIDAY_UA,
} from '../src/modules/holidays/constants.js';
import { fetchHolidayDocument } from '../src/modules/holidays/fetch/document.js';
import type {
  HolidayDocumentOptions,
  HolidayFetchImpl,
} from '../src/modules/holidays/fetch/document.js';
import type { FetchedHolidayDocument } from '../src/modules/holidays/parse/index.js';

interface FetchCall {
  url: string;
  init: RequestInit;
}
type FetchHandler = (url: URL, init: RequestInit, count: number) => Response | Promise<Response>;
type ResponseMeta = { status?: number; headers?: Record<string, string> };

const forbiddenFetch = async () => {
  throw new Error('unexpected fetch');
};
let activeFetch: HolidayFetchImpl = forbiddenFetch;
const assertSafeUrl = createSafeUrl({
  lookup: async () => [{ address: '93.184.216.34', family: 4 }],
});

const BASE_DEPS = Object.freeze({
  HOLIDAY_PRIMARY_SOURCE,
  HOLIDAY_BACKUP_SOURCE,
  HOLIDAY_PRIMARY_HOSTS,
  HOLIDAY_BACKUP_HOST,
  HOLIDAY_MAX_BYTES: 8,
  HOLIDAY_MAX_REDIRECTS,
  HOLIDAY_FETCH_TIMEOUT_MS,
  HOLIDAY_UA,
  truncateText: (value: unknown, max = 200) => String(value ?? '').slice(0, max),
  assertSafeUrl,
  validateFetchedDocument: (): FetchedHolidayDocument => ({
    notPublished: false,
    records: [],
    papers: [],
  }),
});

function deps(overrides = {}) {
  return { ...BASE_DEPS, fetchImpl: activeFetch, ...overrides };
}

function options(): HolidayDocumentOptions {
  return { deadline: Date.now() + 5000, cacheRow: null };
}

test.after(() => {
  activeFetch = forbiddenFetch;
});

function installFetch(handler: FetchHandler): FetchCall[] {
  const calls: FetchCall[] = [];
  activeFetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    return handler(new URL(String(url)), init, calls.length);
  };
  return calls;
}

function jsonResponse(value: unknown, meta: ResponseMeta = {}) {
  return new Response(JSON.stringify(value), {
    status: meta.status || 200,
    headers: { 'content-type': 'application/json', ...(meta.headers || {}) },
  });
}

function redirectResponse(status: number, location?: string) {
  return new Response(null, {
    status,
    headers: location === undefined ? {} : { location },
  });
}

function pathOf(url: string) {
  return new URL(url).pathname;
}

function assertRequestShape(calls: FetchCall[]) {
  for (const call of calls) {
    assert.equal(call.init.method, 'GET', '每跳 GET');
    assert.equal(call.init.redirect, 'manual', '每跳 manual');
    assert.deepEqual(
      call.init.headers,
      { 'user-agent': HOLIDAY_UA, accept: 'application/json' },
      '请求头只有 UA/Accept，无凭据',
    );
  }
}

/* ------------------------------ 初始 SSRF 拒绝 ------------------------------ */

test('初始 URL 回环/元数据/非 http(s)/userinfo 由真实 assertSafeUrl 拒绝且 0 请求', async (t) => {
  let calls = 0;
  activeFetch = async () => {
    calls += 1;
    throw new Error('unexpected fetch');
  };
  t.after(() => {
    activeFetch = forbiddenFetch;
  });
  const cases = [
    ['http://127.0.0.1:9/2026.json', 'blocked_private'],
    ['http://169.254.169.254/latest/meta-data/', 'blocked_private'],
    ['ftp://cdn.jsdelivr.net/gh/NateScarlet/holiday-cn@master/2026.json', 'invalid_url'],
    [
      'https://user:pass@cdn.jsdelivr.net/gh/NateScarlet/holiday-cn@master/2026.json',
      'invalid_url',
    ],
    ['https://93.184.216.34/2026.json', 'blocked_host'],
    ['https://cdn.jsdelivr.net:8443/gh/NateScarlet/holiday-cn@master/2026.json', 'blocked_host'],
  ];
  for (const [url, code] of cases) {
    const result = await fetchHolidayDocument(HOLIDAY_PRIMARY_SOURCE, url, 2026, options(), deps());
    assert.equal(result.ok, false, `${url} 拒绝`);
    assert.equal(result.code, code, `${url} code`);
    assert.equal(result.httpStatus, 0);
  }
  assert.equal(calls, 0, '安全校验早于任何外呼');
});

/* ------------------------------ 重定向目标 host 拒绝 ------------------------------ */

test('302 指向非 https/带端口/userinfo/非白名单/跨 source host：blocked_redirect 且 0 请求', async (t) => {
  let location = '';
  const calls = installFetch(() => redirectResponse(302, location));
  t.after(() => {
    activeFetch = forbiddenFetch;
  });
  const initial = 'https://cdn.jsdelivr.net/gh/NateScarlet/holiday-cn@master/2026.json';
  const cases = [
    'http://cdn.jsdelivr.net/gh/NateScarlet/holiday-cn@master/2026.json',
    'https://cdn.jsdelivr.net:8443/gh/NateScarlet/holiday-cn@master/2026.json',
    'https://user:pass@cdn.jsdelivr.net/gh/NateScarlet/holiday-cn@master/2026.json',
    'https://evil.example/b7-sec-secret-token',
    'https://timor.tech/api/holiday/year/2026',
  ];
  for (const target of cases) {
    location = target;
    calls.length = 0;
    const result = await fetchHolidayDocument(
      HOLIDAY_PRIMARY_SOURCE,
      initial,
      2026,
      options(),
      deps(),
    );
    assert.equal(result.ok, false, `${target} 拒绝`);
    assert.equal(result.code, 'blocked_redirect', `${target} blocked_redirect`);
    assert.equal(result.httpStatus, 302);
    assert.equal(result.host, 'cdn.jsdelivr.net');
    assert.equal(calls.length, 1, '被拒绝的下一跳 0 请求');
    assertRequestShape(calls);
    const serialized = JSON.stringify(result);
    assert.ok(!serialized.includes('evil.example'), '不回显目标 host');
    assert.ok(!serialized.includes('b7-sec-secret-token'), '不回显目标路径/token');
  }
});

test('不允许跨 source 混用 host：备份源重定向到主源 host 也 blocked_redirect', async (t) => {
  const calls = installFetch(() =>
    redirectResponse(302, 'https://cdn.jsdelivr.net/gh/NateScarlet/holiday-cn@master/2026.json'),
  );
  t.after(() => {
    activeFetch = forbiddenFetch;
  });
  const result = await fetchHolidayDocument(
    HOLIDAY_BACKUP_SOURCE,
    'https://timor.tech/api/holiday/year/2026',
    2026,
    options(),
    deps(),
  );
  assert.equal(result.ok, false);
  assert.equal(result.code, 'blocked_redirect');
  assert.equal(calls.length, 1);
  assert.equal(result.host, 'timor.tech');
});

/* ------------------------------ 逐跳重定向 ------------------------------ */

test('每跳 GET/manual；302 到非白名单 host 为 blocked_redirect 且第二目标 0 请求', async (t) => {
  const calls = installFetch(() =>
    redirectResponse(302, 'https://evil.example/b7-sec-secret-token'),
  );
  t.after(() => {
    activeFetch = forbiddenFetch;
  });
  const result = await fetchHolidayDocument(
    HOLIDAY_PRIMARY_SOURCE,
    'https://cdn.jsdelivr.net/gh/NateScarlet/holiday-cn@master/2026.json',
    2026,
    options(),
    deps(),
  );
  assert.equal(result.ok, false);
  assert.equal(result.code, 'blocked_redirect');
  assert.equal(result.httpStatus, 302);
  assert.equal(result.host, 'cdn.jsdelivr.net');
  assert.equal(calls.length, 1, '被拒绝的下一跳 0 请求');
  assertRequestShape(calls);
  const serialized = JSON.stringify(result);
  assert.ok(!serialized.includes('evil.example'), '不回显目标 host');
  assert.ok(!serialized.includes('b7-sec-secret-token'), '不回显目标路径/token');
});

test('白名单内跨 host 跟随并逐跳 manual/GET，无凭据', async (t) => {
  const calls = installFetch((url, init, count) => {
    if (count === 1) {
      return redirectResponse(
        302,
        'https://raw.githubusercontent.com/NateScarlet/holiday-cn/master/2026.json',
      );
    }
    return jsonResponse({ year: 2026, days: [] });
  });
  t.after(() => {
    activeFetch = forbiddenFetch;
  });
  const result = await fetchHolidayDocument(
    HOLIDAY_PRIMARY_SOURCE,
    'https://cdn.jsdelivr.net/gh/NateScarlet/holiday-cn@master/2026.json',
    2026,
    options(),
    deps({ HOLIDAY_MAX_BYTES: 4096 }),
  );
  assert.equal(result.ok, true, result.code ?? '');
  assert.equal(result.host, 'raw.githubusercontent.com');
  assert.equal(calls.length, 2);
  assertRequestShape(calls);
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[1].init.method, 'GET');
});

/* ------------------------------ 3 次重定向上限 ------------------------------ */

test(`HOLIDAY_MAX_REDIRECTS=${HOLIDAY_MAX_REDIRECTS}：第 4 次 302 报 redirects 且不发第 5 请求`, async (t) => {
  const calls = installFetch((url) => {
    const match = /\/r(\d+)\.json$/.exec(pathOf(url.href));
    assert.ok(match, '重定向 URL 必须带编号');
    return redirectResponse(
      302,
      `https://cdn.jsdelivr.net/gh/NateScarlet/holiday-cn@master/r${Number(match[1]) + 1}.json`,
    );
  });
  t.after(() => {
    activeFetch = forbiddenFetch;
  });
  const result = await fetchHolidayDocument(
    HOLIDAY_PRIMARY_SOURCE,
    'https://cdn.jsdelivr.net/gh/NateScarlet/holiday-cn@master/r0.json',
    2026,
    options(),
    deps(),
  );
  assert.equal(result.ok, false);
  assert.equal(result.code, 'redirects');
  assert.equal(result.httpStatus, 302);
  assert.equal(calls.length, 4, '初始 + 3 次跟随');
  assert.deepEqual(
    calls.map((call) => pathOf(call.url)),
    [
      '/gh/NateScarlet/holiday-cn@master/r0.json',
      '/gh/NateScarlet/holiday-cn@master/r1.json',
      '/gh/NateScarlet/holiday-cn@master/r2.json',
      '/gh/NateScarlet/holiday-cn@master/r3.json',
    ],
    '第 5 个目标未请求',
  );
  assertRequestShape(calls);
});

/* ------------------------------ 响应大小上限 ------------------------------ */

test('content-length 超上限：payload_too_large、body 被 cancel、不返回半截', async (t) => {
  let cancelled = 0;
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array([120]));
    },
    cancel() {
      cancelled += 1;
    },
  });
  installFetch(() => new Response(body, { status: 200, headers: { 'content-length': '9' } }));
  t.after(() => {
    activeFetch = forbiddenFetch;
  });
  const result = await fetchHolidayDocument(
    HOLIDAY_PRIMARY_SOURCE,
    'https://cdn.jsdelivr.net/gh/NateScarlet/holiday-cn@master/2026.json',
    2026,
    options(),
    deps(),
  );
  assert.equal(result.ok, false);
  assert.equal(result.code, 'payload_too_large');
  assert.equal(result.bytes, 0);
  assert.equal(cancelled, 1, '声明超限时取消响应体');
});

test('流式累计超上限：payload_too_large、body 被 cancel、不返回半截', async (t) => {
  let cancelled = 0;
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(5).fill(49));
      controller.enqueue(new Uint8Array(5).fill(50));
    },
    cancel() {
      cancelled += 1;
    },
  });
  installFetch(() => new Response(body, { status: 200 }));
  t.after(() => {
    activeFetch = forbiddenFetch;
  });
  const result = await fetchHolidayDocument(
    HOLIDAY_PRIMARY_SOURCE,
    'https://cdn.jsdelivr.net/gh/NateScarlet/holiday-cn@master/2026.json',
    2026,
    options(),
    deps(),
  );
  assert.equal(result.ok, false);
  assert.equal(result.code, 'payload_too_large');
  assert.equal(result.bytes, 0);
  assert.equal(cancelled, 1, '流式超限时取消响应体');
});

test('404 视为未发布 not_published', async (t) => {
  installFetch(() => new Response('', { status: 404 }));
  t.after(() => {
    activeFetch = forbiddenFetch;
  });
  const result = await fetchHolidayDocument(
    HOLIDAY_PRIMARY_SOURCE,
    'https://cdn.jsdelivr.net/gh/NateScarlet/holiday-cn@master/2026.json',
    2026,
    options(),
    deps(),
  );
  assert.equal(result.ok, false);
  assert.equal(result.code, 'not_published');
  assert.equal(result.notPublished, true);
  assert.equal(result.httpStatus, 404);
});

test('失败结果只含 host 与固定 code，不含完整 URL/token', async (t) => {
  installFetch(() => redirectResponse(302, 'https://evil.example/b7-sec-token'));
  t.after(() => {
    activeFetch = forbiddenFetch;
  });
  const token = 'b7-sec-token';
  const result = await fetchHolidayDocument(
    HOLIDAY_PRIMARY_SOURCE,
    `https://cdn.jsdelivr.net/gh/NateScarlet/holiday-cn@master/2026.json?token=${token}`,
    2026,
    options(),
    deps(),
  );
  assert.equal(result.ok, false);
  assert.equal(result.code, 'blocked_redirect');
  assert.equal(result.host, 'cdn.jsdelivr.net');
  const serialized = JSON.stringify(result);
  assert.ok(!serialized.includes(token));
  assert.ok(!serialized.includes('https://'));
  assert.ok(!serialized.includes('evil.example'));
});
