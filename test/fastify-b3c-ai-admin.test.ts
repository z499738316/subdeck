/* B3c-AC-06：AI 用量只读、模型测试/拉取、固定错误与无写库。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import {
  assertNoStore,
  auditRows,
  closeB3c,
  createB3cApp,
  json,
  tableCount,
} from './helpers/b3c-app.ts';
import {
  createClock,
  createFetchStub,
  createSubstoreStub,
  hangingFetch,
  responseJson,
  responseText,
} from './helpers/b3c-stubs.ts';
import {
  cryptoFor,
  seedAggregate,
  seedAiKey,
  seedAiModel,
  seedUsageCounter,
  insertResource,
} from './helpers/b3c-seed.ts';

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
type FetchStub = ReturnType<typeof createFetchStub>;
type FetchHandler = (
  url: string,
  init: RequestInit,
  calls: unknown[],
) => Response | Promise<Response>;
type FetchStubFactory = (handler?: FetchHandler) => FetchStub;
type B3cContext = Omit<Awaited<ReturnType<typeof createB3cApp>>, 'request'> & {
  request: (method: string, url: string, options?: RequestOptions) => Promise<HttpResult>;
  crypto?: ReturnType<typeof cryptoFor>;
};
type UsageItem = {
  scope?: unknown;
  name?: unknown;
  limits?: Record<string, unknown>;
  cost?: unknown;
  [key: string]: unknown;
};
type UsageBody = {
  meta: Record<string, unknown>;
  data: UsageItem[];
  pagination: Record<string, unknown>;
};

function requireCrypto(ctx: B3cContext): NonNullable<B3cContext['crypto']> {
  const crypto = ctx.crypto;
  if (crypto === undefined) throw new Error('B3c 实例缺少 crypto');
  return crypto;
}

async function makeApp(t: TestContext, fetchImpl?: FetchStub['fetchImpl']): Promise<B3cContext> {
  const stub = fetchImpl || createFetchStub(() => responseJson({ data: [] })).fetchImpl;
  const ctx: B3cContext = await createB3cApp({
    substoreClient: createSubstoreStub([]),
    fetchImpl: stub,
  });
  ctx.crypto = cryptoFor(ctx.dir);
  t.after(() => closeB3c(ctx));
  return ctx;
}

function usageCounterSnapshot(ctx: B3cContext) {
  return ctx.db
    .prepare(
      'SELECT * FROM ai_usage_counters ORDER BY scope_type, scope_id, period_type, period_key',
    )
    .all();
}

function seedUsageWorld(ctx: B3cContext) {
  const aggregateId = seedAggregate(ctx.db, {
    name: 'AI 聚合',
    config: { budget: { enabled: true, dailyCost: 10, softPercent: 80, hardAction: 'warn' } },
  });
  const modelId = seedAiModel(ctx.db, {
    name: '模型一',
    budget: { enabled: true, dailyCost: 5, softPercent: 80, hardAction: 'reject' },
  });
  const periodKey = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  seedUsageCounter(ctx.db, {
    scopeId: aggregateId,
    periodKey,
    values: { tokensIn: 10, tokensOut: 5, requests: 1, cost: 9 },
  });
  seedUsageCounter(ctx.db, {
    scopeType: 'model',
    scopeId: modelId,
    periodKey,
    values: { tokensIn: 1, tokensOut: 1, requests: 1, cost: 4 },
  });
  seedUsageCounter(ctx.db, { scopeId: aggregateId, periodKey: '2024-01-01', values: { cost: 99 } });
}

const USAGE_ITEM_KEYS = [
  'scope',
  'scopeId',
  'name',
  'period',
  'periodKey',
  'resetAt',
  'enabled',
  'active',
  'hardAction',
  'softPercent',
  'limits',
  'tokenBudgetApplicable',
  'tokensIn',
  'tokensOut',
  'tokens',
  'requests',
  'billableRequests',
  'characters',
  'audioSeconds',
  'images',
  'videoSeconds',
  'estimatedRequests',
  'cost',
  'costUnknown',
  'percent',
  'status',
  'lastAlertAt',
  'prediction',
];

function assertUsageShape(body: UsageBody) {
  assert.deepEqual(Object.keys(body.meta).sort(), [
    'enforcement',
    'period',
    'periodKey',
    'resetAt',
    'scope',
    'workbenchTokens',
  ]);
  assert.equal(body.data.length, 1);
  assert.equal(body.data[0].scope, 'aggregate');
  assert.equal(body.data[0].name, 'AI 聚合');
  const limits = body.data[0].limits;
  assert.ok(limits);
  assert.equal(limits.cost, 10);
  assert.equal(body.data[0].cost, 9);
  assert.equal(body.pagination.totalPages, 1);
  for (const key of USAGE_ITEM_KEYS) assert.ok(Object.hasOwn(body.data[0], key), `缺少 ${key}`);
}

async function assertUsageParams(ctx: B3cContext) {
  for (const url of [
    '/api/v1/ai/usage?scope=nope',
    '/api/v1/ai/usage?period=week',
    '/api/v1/ai/usage?page=0',
    '/api/v1/ai/usage?pageSize=201',
    '/api/v1/ai/usage?limit=10',
  ]) {
    const bad = await ctx.request('GET', url);
    assert.equal(bad.statusCode, 422, `${url} → ${bad.payload}`);
  }
}

async function assertUsageReadOnly(ctx: B3cContext, before: unknown) {
  // 旧资源级预算停止读回后，model 作用域报表不再返回旧 ai_budget 配置。
  const model = await ctx.request('GET', '/api/v1/ai/usage?scope=model&period=day');
  assert.equal(model.statusCode, 200, model.payload);
  assert.deepEqual(json(model).data, [], '资源级旧预算不再读回');
  ctx.db.prepare("UPDATE resources SET ai_budget = ''").run();
  ctx.db.prepare("UPDATE aggregates SET config = '{}'").run();
  const empty = await ctx.request('GET', '/api/v1/ai/usage?scope=model&period=month');
  assert.equal(empty.statusCode, 200);
  assert.deepEqual(json(empty).data, []);
  assert.equal(json(empty).pagination.totalPages, 1);
  await assertUsageParams(ctx);
  assert.deepEqual(usageCounterSnapshot(ctx), before, 'GET 不得清理/更新计数');
}

test('AI 用量：分页/meta/排序/严格参数/GET 不写计数', async (t) => {
  const ctx = await makeApp(t);
  seedUsageWorld(ctx);
  const before = usageCounterSnapshot(ctx);
  const res = await ctx.request('GET', '/api/v1/ai/usage?scope=aggregate&period=day');
  assert.equal(res.statusCode, 200, res.payload);
  assertNoStore(assert, res);
  assertUsageShape(json(res));
  await assertUsageReadOnly(ctx, before);
});

type KeyDb = {
  prepare(sql: string): { run(...params: unknown[]): { lastInsertRowid: number | bigint } };
};

function insertTestAccessKey(
  db: KeyDb,
  input: {
    aggregateId: number;
    name: string;
    enabled?: number;
    keyHint?: string;
    budget?: Record<string, unknown> | null;
  },
): number {
  const now = new Date().toISOString();
  const info = db
    .prepare(
      `INSERT INTO aggregate_access_keys
         (aggregate_id, name, remark, key_cipher, key_hint, key_digest, enabled, is_legacy,
          budget_json, created_at, updated_at)
       VALUES (?, ?, '', 'cipher', ?, ?, ?, 0, ?, ?, ?)`,
    )
    .run(
      input.aggregateId,
      input.name,
      input.keyHint || '',
      `digest-${input.name}-${Math.random().toString(36).slice(2)}`,
      input.enabled === undefined ? 1 : input.enabled,
      input.budget ? JSON.stringify(input.budget) : null,
      now,
      now,
    );
  return Number(info.lastInsertRowid);
}

function seedScopeKeyAggregates(ctx: B3cContext) {
  const aggId = seedAggregate(ctx.db, {
    name: 'AI 密钥聚合',
    config: { budget: { enabled: true, dailyCost: 10 } },
  });
  seedAiModel(ctx.db, { name: '密钥模型', budget: { enabled: true, dailyCost: 5 } });
  const nonAi = seedAggregate(ctx.db, { name: '非 AI 聚合', kind: 'rules' });
  return { aggId, nonAi };
}

function seedScopeKeyKeys(ctx: B3cContext, aggId: number, nonAi: number) {
  const keyA = insertTestAccessKey(ctx.db, {
    aggregateId: aggId,
    name: '密钥一',
    enabled: 1,
    keyHint: 'abcd****wxyz',
    budget: {
      enabled: true,
      dailyTokens: 1000,
      dailyCost: 10,
      softPercent: 80,
      hardAction: 'reject',
    },
  });
  const keyB = insertTestAccessKey(ctx.db, {
    aggregateId: aggId,
    name: '停用密钥',
    enabled: 0,
    keyHint: '****',
    budget: { enabled: true, dailyCost: 5, softPercent: 50, hardAction: 'warn' },
  });
  const keyF = insertTestAccessKey(ctx.db, {
    aggregateId: aggId,
    name: '预算停用密钥',
    enabled: 1,
    keyHint: '9999****8888',
    budget: { enabled: false, dailyCost: 7 },
  });
  insertTestAccessKey(ctx.db, { aggregateId: aggId, name: '无预算密钥', enabled: 1 });
  insertTestAccessKey(ctx.db, { aggregateId: aggId, name: '空预算密钥', enabled: 1, budget: {} });
  insertTestAccessKey(ctx.db, {
    aggregateId: nonAi,
    name: '非 AI 密钥',
    enabled: 1,
    budget: { enabled: true, dailyCost: 5 },
  });
  return { keyA, keyB, keyF };
}

function seedScopeKeyCounters(ctx: B3cContext, keyA: number, keyB: number, periodKey: string) {
  seedUsageCounter(ctx.db, {
    scopeType: 'key',
    scopeId: keyA,
    periodKey,
    values: { tokensIn: 100, tokensOut: 50, requests: 3, billableRequests: 2, cost: 0.5 },
  });
  seedUsageCounter(ctx.db, {
    scopeType: 'key',
    scopeId: keyB,
    periodKey,
    values: { cost: 4, costUnknown: 1, requests: 1 },
  });
}

function assertScopeKeyMainRow(body: UsageBody, aggId: number, keyA: number, periodKey: string) {
  assert.equal(body.meta.scope, 'key');
  assert.equal(body.meta.period, 'day');
  assert.equal(body.data.length, 3);
  const rowA = body.data.find((row: UsageItem) => row.keyId === keyA);
  assert.ok(rowA);
  assert.equal(rowA.scope, 'key');
  assert.equal(rowA.scopeId, keyA);
  assert.equal(rowA.name, '密钥一');
  assert.equal(rowA.keyName, '密钥一');
  assert.equal(rowA.aggregateId, aggId);
  assert.equal(rowA.aggregateName, 'AI 密钥聚合');
  assert.equal(rowA.keyMask, '****wxyz');
  assert.equal(rowA.keyEnabled, true);
  assert.equal(rowA.enabled, true);
  assert.equal(rowA.active, true);
  assert.equal(rowA.hardAction, 'reject');
  assert.equal(rowA.softPercent, 80);
  assert.deepEqual(rowA.limits, { tokens: 1000, cost: 10 });
  assert.equal(rowA.tokenBudgetApplicable, true);
  assert.equal(rowA.tokensIn, 100);
  assert.equal(rowA.tokensOut, 50);
  assert.equal(rowA.tokens, 150);
  assert.equal(rowA.requests, 3);
  assert.equal(rowA.billableRequests, 2);
  assert.equal(rowA.cost, 0.5);
  assert.equal(rowA.costUnknown, 0);
  assert.equal(typeof rowA.percent, 'number');
  assert.ok(rowA.prediction);
  assert.equal(rowA.periodKey, periodKey);
}

function assertScopeKeyOtherRows(body: UsageBody, keyB: number, keyF: number) {
  const rowB = body.data.find((row: UsageItem) => row.keyId === keyB);
  assert.ok(rowB);
  assert.equal(rowB.keyEnabled, false);
  assert.deepEqual(rowB.limits, { tokens: null, cost: 5 });
  assert.equal(rowB.cost, 4);
  assert.equal(rowB.costUnknown, 1);
  const rowF = body.data.find((row: UsageItem) => row.keyId === keyF);
  assert.ok(rowF);
  assert.equal(rowF.keyEnabled, true);
  assert.equal(rowF.enabled, false);
  assert.deepEqual(rowF.limits, { tokens: null, cost: 7 });
}

async function assertScopeKeyMonth(ctx: B3cContext, keyA: number) {
  const month = json(await ctx.request('GET', '/api/v1/ai/usage?scope=key&period=month'));
  assert.equal(month.meta.period, 'month');
  const monthA = month.data.find((row: UsageItem) => row.keyId === keyA);
  assert.ok(monthA);
  assert.deepEqual(monthA.limits, { tokens: null, cost: null });
}

async function assertAggregateModelShapes(ctx: B3cContext, aggId: number) {
  const aggregate = json(await ctx.request('GET', '/api/v1/ai/usage?scope=aggregate&period=day'));
  assert.equal(aggregate.meta.scope, 'aggregate');
  const aggregateRow = aggregate.data.find((row: UsageItem) => row.scopeId === aggId);
  assert.ok(aggregateRow);
  assert.deepEqual(Object.keys(aggregateRow).sort(), [...USAGE_ITEM_KEYS].sort());
  for (const key of ['aggregateId', 'aggregateName', 'keyId', 'keyName', 'keyMask', 'keyEnabled']) {
    assert.equal(Object.hasOwn(aggregateRow, key), false, '聚合行不得含 ' + key);
  }
  const model = json(await ctx.request('GET', '/api/v1/ai/usage?scope=model&period=day'));
  assert.ok(Array.isArray(model.data));
  for (const row of model.data as UsageItem[]) {
    assert.deepEqual(Object.keys(row).sort(), [...USAGE_ITEM_KEYS].sort());
    for (const key of [
      'aggregateId',
      'aggregateName',
      'keyId',
      'keyName',
      'keyMask',
      'keyEnabled',
    ]) {
      assert.equal(Object.hasOwn(row, key), false, '模型行不得含 ' + key);
    }
  }
}

test('AI 用量 scope=key：只返回已配置限额密钥行，aggregate/model 行不增加 key 字段', async (t) => {
  const ctx = await makeApp(t);
  const { aggId, nonAi } = seedScopeKeyAggregates(ctx);
  const { keyA, keyB, keyF } = seedScopeKeyKeys(ctx, aggId, nonAi);
  const periodKey = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  seedScopeKeyCounters(ctx, keyA, keyB, periodKey);
  const res = await ctx.request('GET', '/api/v1/ai/usage?scope=key&period=day');
  assert.equal(res.statusCode, 200, res.payload);
  assertNoStore(assert, res);
  const body = json(res);
  assertScopeKeyMainRow(body, aggId, keyA, periodKey);
  assertScopeKeyOtherRows(body, keyB, keyF);
  await assertScopeKeyMonth(ctx, keyA);
  await assertAggregateModelShapes(ctx, aggId);
});

test('AI 模型测试：成功、密钥缺失 422、资源不存在 404、非 AI 422、上游 502、无写库', async (t) => {
  const fetch = (createFetchStub as FetchStubFactory)((url) => {
    if (url.includes('/v1/models')) return responseJson({ data: [] });
    return responseJson({ choices: [{ message: { content: 'pong' } }] });
  });
  const ctx = await makeApp(t, fetch.fetchImpl);
  const modelId = seedAiModel(ctx.db, { name: '模型一' });
  seedAiKey(ctx.db, requireCrypto(ctx), modelId, 'sk-test-secret');
  const before = tableCount(ctx.db, 'ai_usage_counters');
  const auditBefore = tableCount(ctx.db, 'audit_logs');
  const ok = await ctx.request('POST', '/api/v1/ai/models/actions/test', {
    body: { resourceId: modelId },
  });
  assert.equal(ok.statusCode, 200, ok.payload);
  assert.equal(json(ok).data.result.ok, true);
  assert.ok(Array.isArray(json(ok).data.result.results));
  assert.ok(Array.isArray(json(ok).data.warnings));
  assert.equal(ok.payload.includes('sk-test-secret'), false);
  assert.equal(tableCount(ctx.db, 'ai_usage_counters'), before);
  assert.equal(tableCount(ctx.db, 'audit_logs'), auditBefore);

  const noKey = await ctx.request('POST', '/api/v1/ai/models/actions/test', {
    body: { ai: { baseUrl: 'http://127.0.0.1:9', model: 'm', protocol: 'openai' } },
  });
  assert.equal(noKey.statusCode, 422, noKey.payload);
  assert.equal(json(noKey).error.code, 'validation_failed');
  assert.ok(json(noKey).error.fieldErrors.length);

  assert.equal(
    (await ctx.request('POST', '/api/v1/ai/models/actions/test', { body: { resourceId: 99999 } }))
      .statusCode,
    404,
  );
  const nonAi = insertResource(ctx.db, { name: '规则', kind: 'rules', content: 'x' });
  const nonAiRes = await ctx.request('POST', '/api/v1/ai/models/actions/test', {
    body: { resourceId: nonAi },
  });
  assert.equal(nonAiRes.statusCode, 422, nonAiRes.payload);

  const authFetch = createFetchStub(() => responseJson({ error: 'no' }, 401));
  const authCtx = await makeApp(t, authFetch.fetchImpl);
  const errModel = seedAiModel(authCtx.db, { name: '模型二' });
  seedAiKey(authCtx.db, requireCrypto(authCtx), errModel, 'sk-secret-two');
  const fail = await authCtx.request('POST', '/api/v1/ai/models/actions/test', {
    body: { resourceId: errModel },
  });
  assert.equal(fail.statusCode, 502, fail.payload);
  assert.equal(json(fail).error.code, 'upstream_error');
  assert.equal(json(fail).error.message, '上游服务错误');
  assert.equal(fail.payload.includes('sk-secret-two'), false);
  assert.equal(fail.payload.includes('127.0.0.1'), false);
});

test('AI test 总 deadline：注入 clock 到期固定 504，不发上游请求/无 key/URL', async (t) => {
  const fetch = createFetchStub(() =>
    responseJson({ choices: [{ message: { content: 'pong' } }] }),
  );
  const clock = createClock(Date.parse('2026-01-01T00:00:00.000Z'));
  const ctx: B3cContext = await createB3cApp({
    substoreClient: createSubstoreStub([]),
    fetchImpl: fetch.fetchImpl,
    b3cClock: clock.now,
    timing: { aiTestDeadlineMs: 0 },
  });
  t.after(() => closeB3c(ctx));
  ctx.crypto = cryptoFor(ctx.dir);
  const modelId = seedAiModel(ctx.db, {
    name: 'deadline 模型',
    baseUrl: 'http://models.example.test',
  });
  const key = seedAiKey(ctx.db, ctx.crypto, modelId, 'sk-DEADLINE-SENTINEL');
  const auditBefore = tableCount(ctx.db, 'audit_logs');
  const res = await ctx.request('POST', '/api/v1/ai/models/actions/test', {
    body: { resourceId: modelId },
  });
  assert.equal(res.statusCode, 504, res.payload);
  assert.equal(json(res).error.code, 'timeout');
  assert.equal(json(res).error.message, '上游服务超时');
  assert.equal(fetch.calls.length, 0, '总 deadline 到期后不得发起上游请求');
  for (const leak of [key, 'models.example.test', 'sk-DEADLINE-SENTINEL']) {
    assert.equal(res.payload.includes(leak), false, `响应泄漏 ${leak}`);
  }
  assert.equal(tableCount(ctx.db, 'audit_logs'), auditBefore);
});

test('AI test 总 deadline：在途请求被 abort，固定 504；端点 60s 上限随调用传入', async (t) => {
  const hanging = hangingFetch();
  const ctx: B3cContext = await createB3cApp({
    substoreClient: createSubstoreStub([]),
    fetchImpl: hanging.fetchImpl,
    timing: { aiTestDeadlineMs: 120, aiTestEndpointTimeoutMs: 60_000 },
  });
  t.after(() => closeB3c(ctx));
  ctx.crypto = cryptoFor(ctx.dir);
  const modelId = seedAiModel(ctx.db, { name: '挂起模型', baseUrl: 'http://models.example.test' });
  const key = seedAiKey(ctx.db, ctx.crypto, modelId, 'sk-HANG-SENTINEL');
  const auditBefore = tableCount(ctx.db, 'audit_logs');
  const started = Date.now();
  const res = await ctx.request('POST', '/api/v1/ai/models/actions/test', {
    body: { resourceId: modelId },
  });
  const elapsed = Date.now() - started;
  assert.equal(res.statusCode, 504, res.payload);
  assert.equal(json(res).error.code, 'timeout');
  assert.equal(json(res).error.message, '上游服务超时');
  assert.ok(elapsed < 2000, `总 deadline 未生效：${elapsed}ms`);
  assert.equal(hanging.calls.length, 1);
  assert.equal(res.payload.includes(key), false);
  assert.equal(res.payload.includes('models.example.test'), false);
  assert.equal(tableCount(ctx.db, 'audit_logs'), auditBefore);
});

test('AI 密钥解密失败：test/fetch 统一固定 500 internal_error，无 key/URL/密文', async (t) => {
  const fetch = createFetchStub(() => responseJson({ data: [] }));
  const ctx: B3cContext = await createB3cApp({
    substoreClient: createSubstoreStub([]),
    fetchImpl: fetch.fetchImpl,
  });
  t.after(() => closeB3c(ctx));
  ctx.crypto = cryptoFor(ctx.dir);
  const modelId = seedAiModel(ctx.db, {
    name: '坏密钥模型',
    baseUrl: 'http://broken-upstream.example.test',
  });
  const brokenCipher = 'v1.bad.bad.bad';
  ctx.db
    .prepare(
      `INSERT INTO ai_upstream_keys
        (resource_id, name, key_cipher, key_prefix, enabled, weight, sort, created_at)
       VALUES (?, '坏密钥', ?, 'v1.bad', 1, 10, 0, ?)`,
    )
    .run(modelId, brokenCipher, new Date().toISOString());
  const before = {
    keys: tableCount(ctx.db, 'ai_upstream_keys'),
    resources: tableCount(ctx.db, 'resources'),
    usage: tableCount(ctx.db, 'ai_usage_counters'),
  };
  const testRes = await ctx.request('POST', '/api/v1/ai/models/actions/test', {
    body: { resourceId: modelId },
  });
  assert.equal(testRes.statusCode, 500, testRes.payload);
  assert.equal(json(testRes).error.code, 'internal_error');
  assert.equal(json(testRes).error.message, '服务器内部错误');
  for (const leak of [brokenCipher, 'v1.bad', 'broken-upstream.example.test']) {
    assert.equal(testRes.payload.includes(leak), false, `test 响应泄漏 ${leak}`);
  }

  const fetchRes = await ctx.request('POST', '/api/v1/ai/models/actions/fetch', {
    body: { resourceId: modelId, baseUrl: 'http://broken-upstream.example.test' },
  });
  assert.equal(fetchRes.statusCode, 500, fetchRes.payload);
  assert.equal(json(fetchRes).error.code, 'internal_error');
  assert.equal(json(fetchRes).error.message, '服务器内部错误');
  assert.equal(fetchRes.payload.includes(brokenCipher), false);
  assert.equal(fetchRes.payload.includes('broken-upstream.example.test'), false);

  assert.equal(fetch.calls.length, 0, '解密失败不得发起上游请求');
  assert.equal(tableCount(ctx.db, 'ai_upstream_keys'), before.keys);
  assert.equal(tableCount(ctx.db, 'resources'), before.resources);
  assert.equal(tableCount(ctx.db, 'ai_usage_counters'), before.usage);
  assert.equal(auditRows(ctx.db, 'book_source.export').length, 0);
});

async function assertFetchErrors(ctx: B3cContext) {
  for (const [url, reason] of [
    ['http://auth.example.test', 'auth'],
    ['http://bad.example.test', 'invalid_response'],
  ]) {
    const res = await ctx.request('POST', '/api/v1/ai/models/actions/fetch', {
      body: { baseUrl: url, auth: 'none' },
    });
    assert.equal(res.statusCode, 502, `${url} → ${res.payload}`);
    assert.equal(json(res).error.code, 'upstream_error');
    assert.equal(json(res).error.details.reason, reason);
    assert.equal(res.payload.includes(url), false);
  }
}

async function assertFetchValidation(ctx: B3cContext) {
  for (const baseUrl of [
    'ftp://x.test',
    'http://user:pass@x.test',
    'http://x.test/path?token=1',
    'http://x.test/path#hash',
    'x.test',
  ]) {
    const res = await ctx.request('POST', '/api/v1/ai/models/actions/fetch', {
      body: { baseUrl, auth: 'none' },
    });
    assert.equal(res.statusCode, 422, `${baseUrl} → ${res.payload}`);
  }
  const noKey = await ctx.request('POST', '/api/v1/ai/models/actions/fetch', {
    body: { baseUrl: 'http://models.example.test' },
  });
  assert.equal(noKey.statusCode, 422, noKey.payload);
  assert.equal(json(noKey).error.code, 'validation_failed');
}

test('AI 模型拉取：成功/去重/空列表/截断、baseUrl 校验、上游错误固定', async (t) => {
  const models1005 = Array.from({ length: 1005 }, (_, index) => ({ id: `m${index}` }));
  const handler = (url: string) => {
    if (url.includes('empty.example.test')) return responseJson({ data: [] });
    if (url.includes('many.example.test')) return responseJson({ data: models1005 });
    if (url.includes('auth.example.test')) return responseJson({ error: 'no' }, 401);
    if (url.includes('bad.example.test')) return responseText('not json');
    return responseJson({ data: [{ id: 'm1' }, { id: ' m1 ' }, { id: 'm2' }, { id: '' }] });
  };
  const ctx = await makeApp(t, (createFetchStub as FetchStubFactory)(handler).fetchImpl);
  const ok = await ctx.request('POST', '/api/v1/ai/models/actions/fetch', {
    body: { baseUrl: 'http://models.example.test', auth: 'none' },
  });
  assert.equal(ok.statusCode, 200, ok.payload);
  assert.deepEqual(json(ok).data.models, [{ id: 'm1' }, { id: 'm2' }]);
  assert.equal(json(ok).data.count, 2);
  assert.equal(json(ok).data.truncated, false);
  assert.equal(json(ok).data.emptyMessage, '');

  const empty = await ctx.request('POST', '/api/v1/ai/models/actions/fetch', {
    body: { baseUrl: 'http://empty.example.test', auth: 'none' },
  });
  assert.equal(empty.statusCode, 200, empty.payload);
  assert.equal(json(empty).data.models.length, 0);
  assert.ok(json(empty).data.emptyMessage.length > 0);

  const many = await ctx.request('POST', '/api/v1/ai/models/actions/fetch', {
    body: { baseUrl: 'http://many.example.test', auth: 'none' },
  });
  assert.equal(many.statusCode, 200, many.payload);
  assert.equal(json(many).data.models.length, 1000);
  assert.equal(json(many).data.truncated, true);

  await assertFetchErrors(ctx);
  await assertFetchValidation(ctx);
});
