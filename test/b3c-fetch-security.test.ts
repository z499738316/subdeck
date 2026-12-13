/*
 * B7 返工：B3c 体检三套 HTTP 安全链集成测试（06-decision-02「安全测试只改指不删除」）。
 *
 * 目标实现：src/modules/b3c/book-source/fetch.js#createBookSourceFetch、
 * src/modules/b3c/tvbox/fetch.js#fetchTvboxWithRedirects、
 * src/modules/b3c/subscription/probe.js#createSubscriptionProbe。
 *
 * 安全判定使用真实 src/modules/b3c/safe-url.js#createSafeUrl（注入假 DNS 表）；
 * HTTP 用真实 fetch 的传输适配器：把允许的假公网 host 映射到本地 127.0.0.1 端口
 * 并保留 path，既走真实服务器又不断言真实外网。覆盖：初始/逐跳 SSRF 拒绝、
 * 五跳状态矩阵、每跳 GET/manual/仅 UA、5 跳上限、订阅 userinfo 仅 2xx、结果不含 URL/token。
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';

import { clampText } from '../src/modules/b3c/book-source/constants.js';
import { detectBookSourceChallenge } from '../src/modules/b3c/book-source/challenge.js';
import { createBookSourceFetch } from '../src/modules/b3c/book-source/fetch.js';
import { createSafeUrl } from '../src/modules/b3c/safe-url.js';
import { createSubscriptionProbe } from '../src/modules/b3c/subscription/probe.js';
import { DEFAULT_TVBOX_UA } from '../src/modules/b3c/tvbox/constants.js';
import { fetchTvboxWithRedirects } from '../src/modules/b3c/tvbox/fetch.js';
import type { TvboxTarget } from '../src/modules/b3c/tvbox/targets.js';
import { safeHost } from '../src/shared/net-guard.js';

type RequestEntry = {
  method?: string;
  url?: string;
  pathname: string;
  headers: Record<string, string | string[] | undefined>;
  body: string;
};
type TransportInit = {
  method?: string;
  redirect?: string;
  headers?: Record<string, string>;
  signal?: AbortSignal;
};
type TransportCall = {
  url: string;
  host: string;
  options: TransportInit;
};
type CommonOutcome = {
  kind?: string;
  status?: string;
  reasonCode?: string;
  httpStatus?: number;
  redirects?: number;
  host?: string;
};
type TvboxDepsSeam = {
  fetchImpl: (url: unknown, options?: object) => unknown;
  assertSafeUrl: (value: unknown, options?: { allowPrivate?: boolean }) => unknown;
  safeHost: (value: unknown) => string;
  detectBookSourceChallenge?: unknown;
  getTiming: () => unknown;
  parseTvboxLiveList?: unknown;
  clampText?: unknown;
  DEFAULT_TVBOX_UA?: unknown;
};
type TvboxFetchSeam = (
  target: TvboxTarget,
  options: unknown,
  deps: TvboxDepsSeam,
) => Promise<CommonOutcome>;

const PUBLIC_HOST = 'b3c-pub.example.test';
const PUBLIC_IP = '93.184.216.34';
const BOOK_UA = 'B3C-Book-UA/1.0';
const TVBOX_UA = 'B3C-TVBox-UA/1.0';
const SUB_DEFAULT_UA = 'clash.meta/v1.19.33';
const REDIRECT_STATUSES = [301, 302, 303, 307, 308];

const fakeLookup = async () => [{ address: PUBLIC_IP, family: 4 }];
const assertSafeUrl = createSafeUrl({ lookup: fakeLookup });
const timing = {
  requestTimeoutMs: 5000,
  sourceBudgetMs: 30_000,
  targetBudgetMs: 30_000,
  runBudgetMs: 300_000,
  retryDelayMs: 0,
  hostIntervalMs: 0,
  channelTimeoutMs: 5000,
};

async function startServer(handler: (entry: RequestEntry, res: ServerResponse) => unknown) {
  const requests: RequestEntry[] = [];
  const server = http.createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const requestUrl = req.url;
    assert.ok(requestUrl, '请求 URL 必须存在');
    const entry = {
      method: req.method,
      url: requestUrl,
      pathname: new URL(requestUrl, 'http://127.0.0.1').pathname,
      headers: { ...req.headers },
      body: Buffer.concat(chunks).toString('utf8'),
    };
    requests.push(entry);
    try {
      await handler(entry, res);
    } catch {
      if (!res.headersSent) res.writeHead(500);
      if (!res.writableEnded) res.end();
    }
  });
  await new Promise<void>((resolve: () => void, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address() as AddressInfo;
  return {
    port,
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () =>
      new Promise<void>((resolve: () => void) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

/** 真实 fetch 的传输适配器：假公网 https URL → 本地 http 端口，保留 path/query。 */
function makeTransport(serverPort: number, calls: TransportCall[]) {
  return async (url: unknown, options = {}) => {
    const parsed = new URL(String(url));
    const target = `http://127.0.0.1:${serverPort}${parsed.pathname}${parsed.search}`;
    calls.push({ url: String(url), host: parsed.hostname, options });
    return fetch(target, options);
  };
}

function sendRedirect(res: ServerResponse, status: number, location: string) {
  res.writeHead(status, { location }).end();
}

function sendFinal(res: ServerResponse, kind: string) {
  const body = kind === 'tvbox' ? JSON.stringify({ sites: [] }) : 'ok';
  res.writeHead(200, {
    'content-type': kind === 'tvbox' ? 'application/json' : 'text/plain; charset=utf-8',
  });
  res.end(body);
}

/**
 * 三类链共用的路由：
 * /<kind>-status-<301..308> → 302/307 等跳 /<kind>-final-<status>；
 * /<kind>-final-<status> → 终态；/<kind>-hop-{private,meta,ftp} → 危险跳；
 * /<kind>-r<n> → 连续重定向；/<kind>-pass → 直接 200。
 */
function route(entry: RequestEntry, res: ServerResponse) {
  const redirectMatch = /^\/(book|tvbox|sub)-status-(\d{3})$/.exec(entry.pathname);
  if (redirectMatch) {
    return sendRedirect(
      res,
      Number(redirectMatch[2]),
      `https://${PUBLIC_HOST}/${redirectMatch[1]}-final-${redirectMatch[2]}`,
    );
  }
  const finalMatch = /^\/(book|tvbox|sub)-final-\d{3}$/.exec(entry.pathname);
  if (finalMatch) return sendFinal(res, finalMatch[1]);
  const hopMatch = /^\/(book|tvbox|sub)-hop-(private|meta|ftp)$/.exec(entry.pathname);
  if (hopMatch) {
    const location = (
      {
        private: 'http://192.0.2.1/b3c-secret-path',
        meta: 'http://169.254.169.254/latest/meta-data/',
        ftp: 'ftp://b3c-pub.example.test/file',
      } as Record<string, string>
    )[hopMatch[2]];
    return sendRedirect(res, 302, location);
  }
  const chainMatch = /^\/(book|tvbox|sub)-r(\d+)$/.exec(entry.pathname);
  if (chainMatch) {
    return sendRedirect(res, 302, `/${chainMatch[1]}-r${Number(chainMatch[2]) + 1}`);
  }
  const passMatch = /^\/(book|tvbox|sub)-pass$/.exec(entry.pathname);
  if (passMatch) return sendFinal(res, passMatch[1]);
  const userinfoMatch = /^\/sub-userinfo-(ok|error)$/.exec(entry.pathname);
  if (userinfoMatch) {
    const status = userinfoMatch[1] === 'ok' ? 200 : 500;
    res.writeHead(status, {
      'content-type': 'application/json',
      'subscription-userinfo': 'upload=1;download=2;total=3;expire=1893456000',
    });
    res.end('');
    return;
  }
  res.writeHead(404).end();
}

function makeBookFetch(serverPort: number, calls: TransportCall[]) {
  const { fetchWithRedirects } = createBookSourceFetch({
    fetchImpl: makeTransport(serverPort, calls),
    assertSafeUrl,
    safeHost,
    detectBookSourceChallenge,
    getTiming: () => timing,
  });
  return (url: string, overrides = {}) =>
    fetchWithRedirects(url, {
      userAgent: BOOK_UA,
      deadlineAt: Date.now() + 10_000,
      signal: null,
      state: null,
      pacing: new Map(),
      isCancelled: () => false,
      isRunTimedOut: () => false,
      isSourceTimedOut: () => false,
      ...overrides,
    });
}

function makeTvboxFetch(serverPort: number, calls: TransportCall[]) {
  const deps = {
    fetchImpl: makeTransport(serverPort, calls),
    assertSafeUrl,
    safeHost,
    detectBookSourceChallenge,
    getTiming: () => timing,
    clampText,
    DEFAULT_TVBOX_UA,
  };
  return (url: string) =>
    (fetchTvboxWithRedirects as TvboxFetchSeam)(
      { type: 'json', url } as TvboxTarget,
      {
        userAgent: TVBOX_UA,
        deadlineAt: Date.now() + 10_000,
        signal: null,
        state: null,
        isCancelled: () => false,
        isRunTimedOut: () => false,
        isTargetTimedOut: () => false,
      },
      deps,
    );
}

function makeSubscriptionProbe(serverPort: number, calls: TransportCall[]) {
  return createSubscriptionProbe({
    fetchImpl: makeTransport(serverPort, calls),
    assertSafeUrl,
    timeoutMs: 5000,
  });
}

function assertRequestShape(calls: TransportCall[], expectedUa: string) {
  for (const call of calls) {
    assert.equal(call.options.method, 'GET', '每跳 GET');
    assert.equal(call.options.redirect, 'manual', '每跳 manual');
    assert.deepEqual(call.options.headers, { 'user-agent': expectedUa }, '每跳只发 user-agent');
    assert.equal('body' in call.options, false, '无请求体');
  }
}

/* ------------------------------ 初始 SSRF 拒绝 ------------------------------ */

test('三套链初始私网/回环/元数据/userinfo/非 http(s) 均拒绝且 0 次 fetch', async (t) => {
  const server = await startServer(route);
  t.after(() => server.close());
  const cases = [
    ['http://127.0.0.1:9/x', 'blocked_private'],
    ['http://169.254.169.254/latest/meta-data/', 'blocked_private'],
    ['https://user:pass@b3c-pub.example.test/x', 'invalid_url'],
    ['ftp://b3c-pub.example.test/x', 'invalid_url'],
  ];
  for (const [url, reasonCode] of cases) {
    const bookCalls: TransportCall[] = [];
    const book = await makeBookFetch(server.port, bookCalls)(url);
    assert.equal(book.reasonCode, reasonCode, `book ${url} reasonCode`);
    assert.equal(book.httpStatus, 0);
    assert.equal(book.redirects, 0);
    assert.equal(bookCalls.length, 0, `book ${url} 0 fetch`);

    const tvboxCalls: TransportCall[] = [];
    const tvbox = await makeTvboxFetch(server.port, tvboxCalls)(url);
    assert.equal(tvbox.reasonCode, reasonCode, `tvbox ${url} reasonCode`);
    assert.equal(tvbox.httpStatus, 0);
    assert.equal(tvbox.redirects, 0);
    assert.equal(tvboxCalls.length, 0, `tvbox ${url} 0 fetch`);

    const subCalls: TransportCall[] = [];
    const sub = await makeSubscriptionProbe(server.port, subCalls)(url);
    assert.equal(sub.kind, reasonCode, `subscription ${url} kind`);
    assert.equal(sub.httpStatus, 0);
    assert.equal(sub.redirects, 0);
    assert.equal(subCalls.length, 0, `subscription ${url} 0 fetch`);
  }
});

/* ------------------------------ 逐跳 Location 拒绝 ------------------------------ */

test('三套链逐跳 Location 指向私网/元数据/非法协议：拒绝且该跳 0 请求', async (t) => {
  const server = await startServer(route);
  t.after(() => server.close());
  const cases = [
    ['private', 'blocked_private'],
    ['meta', 'blocked_private'],
    ['ftp', 'invalid_url'],
  ];
  for (const [kind, reasonCode] of cases) {
    const bookCalls: TransportCall[] = [];
    const book = await makeBookFetch(
      server.port,
      bookCalls,
    )(`https://${PUBLIC_HOST}/book-hop-${kind}`);
    assert.equal(book.kind, 'unknown', `book hop-${kind} kind`);
    assert.equal(book.reasonCode, reasonCode, `book hop-${kind} reasonCode`);
    assert.equal(book.httpStatus, 302);
    assert.equal(book.redirects, 0);
    assert.equal(book.host, PUBLIC_HOST);
    assert.equal(bookCalls.length, 1, `book hop-${kind} 只发生首跳`);
    assert.ok(!JSON.stringify(book).includes('secret-path'));
    assert.ok(!JSON.stringify(book).includes('meta-data'));
    assert.ok(!JSON.stringify(book).includes('ftp:'));

    const tvboxCalls: TransportCall[] = [];
    const tvbox = await makeTvboxFetch(
      server.port,
      tvboxCalls,
    )(`https://${PUBLIC_HOST}/tvbox-hop-${kind}`);
    assert.equal(tvbox.status, 'unknown', `tvbox hop-${kind} status`);
    assert.equal(tvbox.reasonCode, reasonCode, `tvbox hop-${kind} reasonCode`);
    assert.equal(tvbox.httpStatus, 302);
    assert.equal(tvbox.redirects, 0);
    assert.equal(tvbox.host, PUBLIC_HOST);
    assert.equal(tvboxCalls.length, 1, `tvbox hop-${kind} 只发生首跳`);

    const subCalls: TransportCall[] = [];
    const sub = await makeSubscriptionProbe(
      server.port,
      subCalls,
    )(`https://${PUBLIC_HOST}/sub-hop-${kind}`);
    assert.equal(sub.status, 'failed', `subscription hop-${kind} status`);
    assert.equal(sub.kind, reasonCode, `subscription hop-${kind} kind`);
    assert.equal(sub.httpStatus, 302);
    assert.equal(sub.redirects, 0);
    assert.equal(sub.host, PUBLIC_HOST);
    assert.equal(subCalls.length, 1, `subscription hop-${kind} 只发生首跳`);
  }
});

/* ------------------------------ 状态码矩阵 ------------------------------ */

test('三套链 301/302/303/307/308 均逐跳 GET + manual，且只带固定 UA', async (t) => {
  const server = await startServer(route);
  t.after(() => server.close());
  for (const status of REDIRECT_STATUSES) {
    const bookCalls: TransportCall[] = [];
    const book = await makeBookFetch(
      server.port,
      bookCalls,
    )(`https://${PUBLIC_HOST}/book-status-${status}`);
    assert.equal(book.kind, 'pass', `book ${status}`);
    assert.equal(book.redirects, 1);
    assert.equal(book.host, PUBLIC_HOST);
    assert.equal(bookCalls.length, 2);
    assertRequestShape(bookCalls, BOOK_UA);

    const tvboxCalls: TransportCall[] = [];
    const tvbox = await makeTvboxFetch(
      server.port,
      tvboxCalls,
    )(`https://${PUBLIC_HOST}/tvbox-status-${status}`);
    assert.equal(tvbox.status, 'pass', `tvbox ${status}`);
    assert.equal(tvbox.redirects, 1);
    assert.equal(tvbox.host, PUBLIC_HOST);
    assert.equal(tvboxCalls.length, 2);
    assertRequestShape(tvboxCalls, TVBOX_UA);

    const subCalls: TransportCall[] = [];
    const sub = await makeSubscriptionProbe(
      server.port,
      subCalls,
    )(`https://${PUBLIC_HOST}/sub-status-${status}`);
    assert.equal(sub.status, 'ok', `subscription ${status}`);
    assert.equal(sub.redirects, 1);
    assert.equal(sub.host, PUBLIC_HOST);
    assert.equal(subCalls.length, 2);
    assertRequestShape(subCalls, SUB_DEFAULT_UA);
  }
});

/* ------------------------------ 5 跳上限 ------------------------------ */

test('三套链 MAX_REDIRECTS=5：第 6 次 3xx 后停止且不重试、不发第 7 跳', async (t) => {
  const server = await startServer(route);
  t.after(() => server.close());
  for (const kind of ['book', 'tvbox', 'sub']) {
    const calls: TransportCall[] = [];
    const url = `https://${PUBLIC_HOST}/${kind}-r0`;
    const result: CommonOutcome =
      kind === 'book'
        ? await makeBookFetch(server.port, calls)(url)
        : kind === 'tvbox'
          ? await makeTvboxFetch(server.port, calls)(url)
          : await makeSubscriptionProbe(server.port, calls)(url);
    const reasonCode = kind === 'sub' ? result.kind : result.reasonCode;
    assert.equal(reasonCode, 'redirects', `${kind} 上限 reasonCode`);
    assert.equal(result.httpStatus, 302, `${kind} 上限 httpStatus`);
    assert.equal(result.redirects, 5, `${kind} redirects=5`);
    assert.equal(calls.length, 6, `${kind} 恰好 6 次请求，不重试`);
    assert.deepEqual(
      server.requests
        .filter((entry) => entry.pathname.startsWith(`/${kind}-r`))
        .map((entry) => entry.pathname),
      ['/book-r0', '/book-r1', '/book-r2', '/book-r3', '/book-r4', '/book-r5'].map((path) =>
        path.replace('book', kind === 'sub' ? 'sub' : kind),
      ),
      `${kind} 第 7 跳未发出`,
    );
  }
});

/* ------------------------------ 订阅 userinfo 仅 2xx ------------------------------ */

test('订阅 probe 只在 2xx 读取 subscription-userinfo，非 2xx 不读取', async (t) => {
  const server = await startServer(route);
  t.after(() => server.close());
  const okCalls: TransportCall[] = [];
  const ok = await makeSubscriptionProbe(
    server.port,
    okCalls,
  )(`https://${PUBLIC_HOST}/sub-userinfo-ok`);
  assert.equal(ok.status, 'ok');
  assert.deepEqual(ok.userinfo, {
    upload: 1,
    download: 2,
    total: 3,
    expire: 1893456000000,
    userinfoPresent: true,
  });

  const errorCalls: TransportCall[] = [];
  const failed = await makeSubscriptionProbe(
    server.port,
    errorCalls,
  )(`https://${PUBLIC_HOST}/sub-userinfo-error`);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.kind, 'http_5xx');
  assert.deepEqual(failed.userinfo, {
    upload: null,
    download: null,
    total: null,
    expire: null,
    userinfoPresent: false,
  });
});

/* ------------------------------ 结果不含 URL/token ------------------------------ */

test('三套链结果只含 host/固定 reasonCode，不含完整 URL 与 query token', async (t) => {
  const server = await startServer(route);
  t.after(() => server.close());
  const token = 'b7-sec-query-token';
  const bookCalls: TransportCall[] = [];
  const book = await makeBookFetch(
    server.port,
    bookCalls,
  )(`https://${PUBLIC_HOST}/book-pass?token=${token}`);
  assert.equal(book.kind, 'pass');
  assert.equal(book.host, PUBLIC_HOST);
  assert.ok(!JSON.stringify(book).includes(token));
  assert.ok(!JSON.stringify(book).includes('/book-pass'));

  const tvboxCalls: TransportCall[] = [];
  const tvbox = await makeTvboxFetch(
    server.port,
    tvboxCalls,
  )(`https://${PUBLIC_HOST}/tvbox-pass?token=${token}`);
  assert.equal(tvbox.status, 'pass');
  assert.equal(tvbox.host, PUBLIC_HOST);
  assert.ok(!JSON.stringify(tvbox).includes(token));
  assert.ok(!JSON.stringify(tvbox).includes('/tvbox-pass'));

  const subCalls: TransportCall[] = [];
  const sub = await makeSubscriptionProbe(
    server.port,
    subCalls,
  )(`https://${PUBLIC_HOST}/sub-pass?token=${token}`);
  assert.equal(sub.status, 'ok');
  assert.equal(sub.host, PUBLIC_HOST);
  assert.ok(!JSON.stringify(sub).includes(token));
  assert.ok(!JSON.stringify(sub).includes('/sub-pass'));
});
