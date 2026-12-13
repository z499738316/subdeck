/* B3c-AC-07：外呼 SSRF/重定向/大小/超时、0 真实外网/DNS/通知、错误脱敏。 */
import assert from 'node:assert/strict';
import type { Database } from 'node:sqlite';
import test from 'node:test';
import { closeB3c, createB3cApp, json, waitFor } from './helpers/b3c-app.ts';
import {
  createFetchStub,
  createNotificationStub,
  createSubstoreStub,
  dnsStub,
  responseText,
} from './helpers/b3c-stubs.ts';
import {
  bookSource,
  cryptoFor,
  seedAiKey,
  seedAiModel,
  seedBookSourceResource,
} from './helpers/b3c-seed.ts';
import { sha1Hex } from '../src/modules/b3c/hash.js';

const SENTINEL_HOST = 'secret-upstream.example.test';
const SENTINEL_URL = `https://${SENTINEL_HOST}/path?token=SENTINEL_TOKEN`;
const SENTINEL_KEY = 'sk-SENTINEL-KEY-1234567890';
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
type FetchHandler = (
  url: string,
  init: RequestInit,
  calls: unknown[],
) => Response | Promise<Response>;
type FetchStub = (handler?: FetchHandler) => ReturnType<typeof createFetchStub>;
type B3cContext = Omit<Awaited<ReturnType<typeof createB3cApp>>, 'request'> & {
  request: (method: string, url: string, options?: RequestOptions) => Promise<HttpResult>;
  crypto?: ReturnType<typeof cryptoFor>;
};
type NamedItem = { name?: string; [key: string]: unknown };

function bookSourceResource(db: Database) {
  seedBookSourceResource(db, {
    name: '安全合集',
    sources: [bookSource('安全源', SENTINEL_URL)],
  });
  return sha1Hex(SENTINEL_URL);
}

test('SSRF：私网 DNS/回环/非 http(s)/userinfo 被阻止，不触发 fetch，响应/审计无 URL', async (t) => {
  const fetch = createFetchStub(() => responseText('ok'));
  const dns = dnsStub({
    [SENTINEL_HOST]: ['192.0.2.8'],
    'public.example.test': ['93.184.216.34'],
  });
  const notification = createNotificationStub();
  const ctx: B3cContext = await createB3cApp({
    substoreClient: createSubstoreStub([
      { name: '私网订阅', source: 'remote', url: SENTINEL_URL },
      { name: '非法协议', source: 'remote', url: 'file:///etc/passwd' },
      { name: '带账号', source: 'remote', url: 'https://user:pass@public.example.test/x' },
      { name: '正常', source: 'remote', url: 'https://public.example.test/sub' },
    ]),
    fetchImpl: fetch.fetchImpl,
    dnsLookup: dns.lookup,
    notificationDelivery: notification,
  });
  t.after(() => closeB3c(ctx));
  const create = await ctx.request('POST', '/api/v1/check-runs', {
    body: { type: 'subscription', scope: { mode: 'all' } },
  });
  assert.equal(create.statusCode, 202, create.payload);
  const id = json(create).data.id;
  const view = await waitFor(async () => {
    const res = await ctx.request('GET', `/api/v1/check-runs/${id}`);
    const body = json(res).data;
    return body.status === 'finished' ? body : null;
  });
  assert.equal(fetch.calls.length, 1, '只有公网订阅允许外呼');
  assert.equal(fetch.calls[0].url.includes(SENTINEL_HOST), false);
  assert.equal(fetch.calls[0].url.includes('user:pass'), false);
  assert.equal(JSON.stringify(view).includes(SENTINEL_URL), false);
  assert.equal(JSON.stringify(view).includes(SENTINEL_HOST), false);
  const items = view.summary.items;
  const blocked = items.find((item: NamedItem) => item.name === '私网订阅');
  assert.equal(blocked.errorKind, 'blocked_private');
  assert.equal(items.find((item: NamedItem) => item.name === '非法协议').errorKind, 'invalid_url');
  assert.equal(items.find((item: NamedItem) => item.name === '带账号').errorKind, 'invalid_url');
  assert.equal(items.find((item: NamedItem) => item.name === '正常').status, 'ok');
  const audits = ctx.db.prepare('SELECT detail FROM audit_logs').all();
  for (const row of audits) {
    assert.equal(String(row.detail).includes(SENTINEL_HOST), false);
    assert.equal(String(row.detail).includes('token='), false);
  }
  assert.equal(notification.calls.length, 0);
  const deliveryRow = ctx.db.prepare('SELECT COUNT(*) AS n FROM notification_deliveries').get();
  assert.ok(deliveryRow);
  assert.equal(deliveryRow.n, 0);
});

async function singleCheckByName(ctx: B3cContext, byName: Map<string, string>, name: string) {
  return ctx.request('POST', `/api/v1/book-source-checks/${byName.get(name)}/actions/check`);
}

async function assertRedirectBlocked(ctx: B3cContext, byName: Map<string, string>) {
  const res = await singleCheckByName(ctx, byName, '重定向源');
  assert.equal(res.statusCode, 200, res.payload);
  assert.equal(json(res).data.check.status, 'unknown');
  assert.equal(json(res).data.check.reasonCode, 'blocked_private');
  assert.equal(res.payload.includes('127.0.0.1'), false);
}

async function assertBigTruncated(ctx: B3cContext, byName: Map<string, string>) {
  const res = await singleCheckByName(ctx, byName, '大响应源');
  assert.equal(res.statusCode, 200, res.payload);
  assert.equal(json(res).data.check.truncated, true);
  assert.ok(json(res).data.check.bodyBytes >= 2 * 1024 * 1024);
}

async function assertSlowTimeout(ctx: B3cContext, byName: Map<string, string>) {
  const res = await singleCheckByName(ctx, byName, '慢源');
  assert.equal(res.statusCode, 200, res.payload);
  assert.equal(json(res).data.check.status, 'unknown');
  assert.equal(json(res).data.check.reasonCode, 'incomplete');
  assert.equal(res.payload.includes('?token='), false);
  assert.equal(res.payload.includes('127.0.0.1'), false);
}

test('书源：重定向到内网被拒绝、2MB 截断、超时固定 incomplete、响应无 URL/正文', async (t) => {
  const big = 'x'.repeat(2 * 1024 * 1024 + 100);
  const pending = (init: RequestInit = {}): Promise<Response> =>
    new Promise((resolve, reject) => {
      if (init.signal?.aborted) {
        reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        return;
      }
      init.signal?.addEventListener(
        'abort',
        () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
        { once: true },
      );
    });
  const handler = (url: string, init: RequestInit) => {
    if (url.includes('/redirect')) {
      return new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/secret' } });
    }
    if (url.includes('/big')) return responseText(big);
    if (url.includes('/slow')) return pending(init);
    return responseText('ok');
  };
  const fetch = (createFetchStub as FetchStub)(handler);
  const ctx: B3cContext = await createB3cApp({
    substoreClient: createSubstoreStub([]),
    fetchImpl: fetch.fetchImpl,
    dnsLookup: dnsStub({ [SENTINEL_HOST]: ['93.184.216.34'] }).lookup,
    timing: {
      bookSource: {
        requestTimeoutMs: 100,
        sourceBudgetMs: 100,
        runBudgetMs: 2000,
        retryDelayMs: 0,
        hostIntervalMs: 0,
        manualCooldownMs: 0,
        singleCooldownMs: 0,
      },
    },
  });
  t.after(() => closeB3c(ctx));
  seedBookSourceResource(ctx.db, {
    name: '安全合集',
    sources: [
      bookSource('重定向源', `https://${SENTINEL_HOST}/redirect`),
      bookSource('大响应源', `https://${SENTINEL_HOST}/big`),
      bookSource('慢源', `https://${SENTINEL_HOST}/slow`),
    ],
  });
  const list = json(await ctx.request('GET', '/api/v1/book-source-checks'));
  const byName: Map<string, string> = new Map(
    list.data.map((item: { name: string; hash: string }): [string, string] => [
      item.name,
      item.hash,
    ]),
  );
  await assertRedirectBlocked(ctx, byName);
  await assertBigTruncated(ctx, byName);
  await assertSlowTimeout(ctx, byName);
});

test('AI：上游回显 key/URL/正文不进入响应，0 全局 fetch，0 DNS（allowPrivate）', async (t) => {
  const originalFetch = globalThis.fetch;
  const globalFetchTrails: string[] = [];
  globalThis.fetch = async (...args) => {
    globalFetchTrails.push(String(args[0]) + '\n' + new Error().stack);
    throw new Error('global fetch must not be used');
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  const echo = JSON.stringify({
    error: `bad key ${SENTINEL_KEY} url ${SENTINEL_URL} body fragment`,
  });
  const fetch = (createFetchStub as FetchStub)((url: string) => {
    if (url.includes('/v1/models')) return responseText(echo, 200);
    return responseText(echo, 500);
  });
  const dns = dnsStub({});
  const ctx: B3cContext = await createB3cApp({
    substoreClient: createSubstoreStub([]),
    fetchImpl: fetch.fetchImpl,
    dnsLookup: dns.lookup,
  });
  t.after(() => closeB3c(ctx));
  ctx.crypto = cryptoFor(ctx.dir);
  const modelId = seedAiModel(ctx.db, {
    name: '模型',
    baseUrl: 'http://127.0.0.1:9',
  });
  seedAiKey(ctx.db, ctx.crypto, modelId, SENTINEL_KEY);
  const testRes = await ctx.request('POST', '/api/v1/ai/models/actions/test', {
    body: { resourceId: modelId },
  });
  assert.equal(testRes.statusCode, 502, testRes.payload);
  assert.equal(json(testRes).error.message, '上游服务错误');
  assert.equal(testRes.payload.includes(SENTINEL_KEY), false);
  assert.equal(testRes.payload.includes('127.0.0.1'), false);
  assert.equal(testRes.payload.includes('body fragment'), false);

  const fetchRes = await ctx.request('POST', '/api/v1/ai/models/actions/fetch', {
    body: { baseUrl: 'http://127.0.0.1:9', auth: 'none' },
  });
  assert.equal(fetchRes.statusCode, 502, fetchRes.payload);
  assert.equal(json(fetchRes).error.details.reason, 'invalid_response');
  assert.equal(fetchRes.payload.includes(SENTINEL_KEY), false);
  assert.equal(fetchRes.payload.includes('body fragment'), false);
  assert.deepEqual(dns.calls, [], 'AI allowPrivate 不应解析 DNS');
  assert.deepEqual(globalFetchTrails, [], '不得使用全局 fetch');
  const usageRow = ctx.db.prepare('SELECT COUNT(*) AS n FROM ai_usage_counters').get();
  assert.ok(usageRow);
  assert.equal(usageRow.n, 0);
  const aiAuditRow = ctx.db
    .prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action LIKE 'ai.%'")
    .get();
  assert.ok(aiAuditRow);
  assert.equal(aiAuditRow.n, 0);
});

test('作业失败固定错误码：超时/中断不含主机或上游信息', async (t) => {
  const fetch = (createFetchStub as FetchStub)(
    (url: string, init: RequestInit): Promise<Response> =>
      new Promise((resolve, reject) => {
        if (init.signal?.aborted) {
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
          return;
        }
        init.signal?.addEventListener(
          'abort',
          () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
          { once: true },
        );
      }),
  );
  const ctx: B3cContext = await createB3cApp({
    substoreClient: createSubstoreStub([]),
    fetchImpl: fetch.fetchImpl,
    dnsLookup: dnsStub({ [SENTINEL_HOST]: ['93.184.216.34'] }).lookup,
    timing: {
      bookSource: {
        requestTimeoutMs: 50,
        sourceBudgetMs: 50,
        runBudgetMs: 100,
        retryDelayMs: 0,
        hostIntervalMs: 0,
        manualCooldownMs: 0,
        singleCooldownMs: 0,
      },
    },
  });
  t.after(() => closeB3c(ctx));
  bookSourceResource(ctx.db);
  const create = await ctx.request('POST', '/api/v1/check-runs', {
    body: { type: 'book-source', scope: { mode: 'all' } },
  });
  const id = json(create).data.id;
  const view = await waitFor(async () => {
    const body = json(await ctx.request('GET', `/api/v1/check-runs/${id}`)).data;
    return body.status === 'failed' || body.status === 'finished' ? body : null;
  });
  if (view.status === 'failed') {
    assert.ok(
      ['check_run_timeout', 'check_run_interrupted', 'internal_error'].includes(view.error.code),
    );
    assert.equal(JSON.stringify(view.error).includes(SENTINEL_HOST), false);
  }
  assert.equal(JSON.stringify(view).includes(SENTINEL_HOST), false);
});
