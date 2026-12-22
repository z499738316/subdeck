/*
 * AC-07/08/11：采样覆盖/排除、比例、每小时上限与并发、字段白名单零泄露、不影响请求。
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import type { TestContext } from 'node:test';
import {
  closeB5a,
  createB5aApp,
  seedAiAggregate,
  seedAiResource,
  seedUpstreamKey,
} from './helpers/b5a-app.ts';
import { flushAppAccessLogs } from './helpers/access-log-flush.ts';
import { createSampleCollector } from '../src/modules/ai-gateway/sampling/collector.js';
import { cleanName, truncateCodeUnits } from '../src/modules/ai-gateway/sampling/record.js';

const TOKEN = 'sampling-access-token';
const UPSTREAM_KEY = 'sk-sampling-upstream-secret';
const SLUG = 'sampling-agg';

type B5aContextBase = Awaited<ReturnType<typeof createB5aApp>>;
type Db = B5aContextBase['db'];
type HttpResult = { statusCode: number; payload: string };
type InjectOptions = {
  method: string;
  url: string;
  headers?: Record<string, string>;
  payload?: string;
};
type Context = Omit<B5aContextBase, 'app'> & {
  app: B5aContextBase['app'] & { inject: (options: InjectOptions) => Promise<HttpResult> };
};
type AppOptions = {
  b5aClock?: () => number;
  b5aSamplingRandom?: () => number;
  b5aSamplingSink?: () => unknown;
};
type SeedResourceOptions = Parameters<typeof seedAiResource>[1] & { slug: string };
type SeedAggregateOptions = Parameters<typeof seedAiAggregate>[1] & { slug: string };
type Canaries = {
  prompt: string;
  system: string;
  tool: string;
  response: string;
  userAgent: string;
  url: string;
};
type SampleRecord = { clientModel: string };
type CollectorOptions = Parameters<typeof createSampleCollector>[0] & {
  sink: (record: SampleRecord) => void;
  limits: { maxPerHour: number; maxTotal: number };
};

function chatCompletion(content = 'ok', finishReason = 'stop') {
  return {
    id: 'chatcmpl-sampling',
    object: 'chat.completion',
    model: 'up-model',
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: finishReason }],
    usage: { prompt_tokens: 12, completion_tokens: 7 },
  };
}

function sseBody() {
  return [
    'data: {"choices":[{"index":0,"delta":{"role":"assistant"}}]}',
    '',
    'data: {"choices":[{"index":0,"delta":{"content":"hi"},"finish_reason":"stop"}],"usage":{"prompt_tokens":5,"completion_tokens":3}}',
    '',
    'data: [DONE]',
    '',
    '',
  ].join('\n');
}

function seedSamplingFixture(db: Db, key: B5aContextBase['key'], port: number) {
  assert.ok(key);
  const resourceId = seedAiResource(db, {
    slug: 'sampling-res',
    name: '采样资源',
    model: 'up-model',
    mappings: ['up-model'],
    protocol: 'openai',
    baseUrl: `http://127.0.0.1:${port}`,
  } as SeedResourceOptions);
  seedUpstreamKey(db, key, resourceId, { key: UPSTREAM_KEY, name: '采样密钥' });
  seedAiAggregate(db, {
    slug: SLUG,
    name: '采样聚合',
    token: TOKEN,
    targets: [
      {
        resourceId,
        model: 'up-model',
        mapping: 'up-model',
        type: 'chat',
        priority: 10,
        weight: 10,
      },
    ],
  } as SeedAggregateOptions);
}

async function setup(
  t: TestContext,
  {
    handler,
    appOptions = {},
  }: {
    handler?: (req: http.IncomingMessage, res: http.ServerResponse) => void;
    appOptions?: AppOptions;
  } = {},
) {
  const upstream = http.createServer(
    handler ||
      ((req, res) => {
        req.resume();
        const payload = Buffer.from(JSON.stringify(chatCompletion()));
        res.writeHead(200, {
          'content-type': 'application/json',
          'content-length': payload.length,
        });
        res.end(payload);
      }),
  );
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const port = (upstream.address() as { port: number }).port;
  const context = (await createB5aApp({
    fetchImpl: globalThis.fetch,
    ...appOptions,
    seed: ({ db, key }) => seedSamplingFixture(db, key, port),
  })) as Context;
  t.after(async () => {
    upstream.closeAllConnections?.();
    await closeB5a(context);
    await new Promise((resolve) => upstream.close(resolve));
  });
  return { context, port };
}

function call(
  context: Context,
  path: string,
  {
    method = 'POST',
    body,
    headers = {},
  }: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
) {
  const finalHeaders: Record<string, string> = { 'x-api-key': TOKEN, ...headers };
  if (body !== undefined) finalHeaders['content-type'] = 'application/json';
  return context.app.inject({
    method,
    url: `/ai/${SLUG}${path}`,
    headers: finalHeaders,
    payload: body === undefined ? undefined : JSON.stringify(body),
  });
}

function servicesOf(context: Context): NonNullable<B5aContextBase['app']['services']> {
  const services = context.app.services;
  assert.ok(services);
  return services;
}

function enableSampling(context: Context, overrides: Record<string, unknown> = {}) {
  return servicesOf(context).b5a.sampling.updateConfig({
    enabled: true,
    ratioPercent: 100,
    maxPerHour: 1000,
    retentionHours: 24,
    ...overrides,
  });
}

function sampleRows(db: Db) {
  return db.prepare('SELECT * FROM ai_request_samples ORDER BY id ASC').all();
}

async function waitForSamples(db: Db, count: number, timeoutMs = 1500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const rows = sampleRows(db);
    if (rows.length >= count) return rows;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return sampleRows(db);
}

async function settle() {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
}

const CHAT_BODY = {
  model: 'up-model',
  messages: [{ role: 'user', content: 'hello' }],
};

test('默认关闭零采样；100% 采样成功请求的字段快照', async (t) => {
  const { context } = await setup(t);
  const before = await call(context, '/v1/chat/completions', { body: CHAT_BODY });
  assert.equal(before.statusCode, 200);
  await settle();
  assert.equal(sampleRows(context.db).length, 0, '默认关闭不写样本');

  enableSampling(context);
  const res = await call(context, '/v1/chat/completions', {
    body: { ...CHAT_BODY, system: 'sys', tools: [{ name: 't' }], max_tokens: 99 },
  });
  assert.equal(res.statusCode, 200, res.payload);
  const rows = await waitForSamples(context.db, 1);
  assert.equal(rows.length, 1);
  const row = rows[0];
  assert.equal(row.endpoint_type, 'chat');
  assert.equal(row.protocol, 'openai');
  assert.equal(row.client_status, 200);
  assert.equal(row.upstream_status, 200);
  assert.equal(row.attempts, 1);
  assert.equal(row.candidate_index, 1);
  assert.equal(row.is_stream, 0);
  assert.equal(row.response_type, 'json');
  assert.equal(row.usage_source, 'upstream');
  assert.equal(row.input_tokens, 12);
  assert.equal(row.output_tokens, 7);
  assert.equal(row.stop_reason, 'stop');
  assert.equal(row.error_category, 'none');
  assert.equal(row.message_count, 1);
  assert.equal(row.has_system, 1);
  assert.equal(row.tool_count, 1);
  assert.equal(row.max_tokens, 99);
  assert.equal(row.aggregate_name, '采样聚合');
  assert.equal(row.resource_name, '采样资源');
  flushAppAccessLogs(context.app);
  const access = context.db
    .prepare('SELECT request_id FROM access_logs ORDER BY id DESC LIMIT 1')
    .get();
  assert.ok(access);
  assert.equal(row.request_id, access.request_id);
});

test('比例 1%：随机源确定性决定采样；流式请求记录 sse 与 stop_reason', async (t) => {
  const sequence = [0, 0.5];
  let index = 0;
  const { context } = await setup(t, {
    handler: (req, res) => {
      req.resume();
      const text = sseBody();
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(text);
    },
    appOptions: { b5aSamplingRandom: () => sequence[index++] ?? 0 },
  });
  enableSampling(context, { ratioPercent: 1 });
  await call(context, '/v1/chat/completions', { body: CHAT_BODY });
  await call(context, '/v1/chat/completions', { body: CHAT_BODY });
  const firstRows = await waitForSamples(context.db, 1);
  assert.equal(firstRows.length, 1);
  await call(context, '/v1/chat/completions', { body: { ...CHAT_BODY, stream: true } });
  const streamRow = (await waitForSamples(context.db, 2))[1];
  assert.equal(streamRow.is_stream, 1);
  assert.equal(streamRow.response_type, 'sse');
  assert.equal(streamRow.stop_reason, 'stop');
  assert.equal(streamRow.input_tokens, 5);
  assert.equal(streamRow.output_tokens, 3);
});

test('每小时上限按北京时间自然小时；并发与超限都丢弃但不影响请求', async (t) => {
  let clock = Date.parse('2026-12-08T04:10:00.000Z'); // 北京 12:10
  const { context } = await setup(t, { appOptions: { b5aClock: () => clock } });
  enableSampling(context, { maxPerHour: 2 });
  for (let index = 0; index < 4; index += 1) {
    const res = await call(context, '/v1/chat/completions', { body: CHAT_BODY });
    assert.equal(res.statusCode, 200);
  }
  await settle();
  assert.equal(sampleRows(context.db).length, 2, '超过每小时上限直接丢弃');
  clock += 3_600_000; // 下一自然小时
  const next = await call(context, '/v1/chat/completions', { body: CHAT_BODY });
  assert.equal(next.statusCode, 200);
  assert.equal((await waitForSamples(context.db, 3)).length, 3, '整点重置后可继续采样');

  clock += 1_000;
  servicesOf(context).b5a.sampling.updateConfig({
    enabled: true,
    ratioPercent: 100,
    maxPerHour: 5,
    retentionHours: 24,
  });
  const responses = await Promise.all(
    Array.from({ length: 10 }, () => call(context, '/v1/chat/completions', { body: CHAT_BODY })),
  );
  assert.ok(responses.every((res) => res.statusCode === 200));
  await settle();
  const thisHourRow = context.db
    .prepare(
      "SELECT COUNT(*) AS n FROM ai_request_samples WHERE created_at >= '2026-12-08T05:00:00.000Z' AND created_at < '2026-12-08T06:00:00.000Z'",
    )
    .get();
  assert.ok(thisHourRow);
  const thisHour = thisHourRow.n;
  assert.ok(Number(thisHour) <= 5, `并发突破上限：${thisHour}`);
});

test('排除矩阵：探活/元数据/OPTIONS/鉴权失败/未知 slug/视频 GET 不采样', async (t) => {
  const { context } = await setup(t);
  enableSampling(context);
  const token = TOKEN;
  const cases: Array<{
    method: string;
    path: string;
    headers: Record<string, string>;
    body?: unknown;
  }> = [
    { method: 'GET', path: '/api/hello', headers: {} },
    { method: 'GET', path: '/v1/models', headers: { 'x-api-key': token } },
    { method: 'HEAD', path: '/api/hello', headers: {} },
    { method: 'OPTIONS', path: '/v1/chat/completions', headers: { origin: 'https://x.test' } },
    {
      method: 'POST',
      path: '/v1/chat/completions',
      headers: { 'x-api-key': 'wrong-token' },
      body: CHAT_BODY,
    },
    { method: 'GET', path: '/v1/videos/v-1', headers: { 'x-api-key': token } },
    { method: 'GET', path: '/v1/videos/v-1/content', headers: { 'x-api-key': token } },
  ];
  for (const item of cases) {
    await call(context, item.path, item);
  }
  const unknown = await context.app.inject({
    method: 'POST',
    url: '/ai/missing-slug/v1/chat/completions',
    headers: { 'x-api-key': token, 'content-type': 'application/json' },
    payload: JSON.stringify(CHAT_BODY),
  });
  assert.equal(unknown.statusCode, 404);
  await settle();
  assert.equal(sampleRows(context.db).length, 0);
});

function assertNoCanaries(context: Context, canaries: Canaries) {
  const dump = {
    samples: JSON.stringify(sampleRows(context.db)),
    audit: JSON.stringify(context.db.prepare('SELECT * FROM audit_logs').all()),
    notifications: JSON.stringify(
      context.db.prepare('SELECT * FROM notification_deliveries').all(),
    ),
    access: JSON.stringify(context.db.prepare('SELECT * FROM access_logs').all()),
  };
  for (const [name, text] of Object.entries(dump)) {
    for (const canary of Object.values(canaries)) {
      // 访问日志按既有口径保存 User-Agent；采样/审计/通知均不得出现任何 canary。
      if (name === 'access' && canary === canaries.userAgent) continue;
      assert.equal(text.includes(canary), false, `${name} 泄露 ${canary}`);
    }
    assert.equal(text.includes(TOKEN), false, `${name} 泄露访问密钥`);
    assert.equal(text.includes(UPSTREAM_KEY), false, `${name} 泄露上游密钥`);
  }
  assert.equal(dump.samples.includes('127.0.0.1'), false, '样本不得含上游地址');
  const columns = context.db
    .prepare('PRAGMA table_info(ai_request_samples)')
    .all()
    .map((row) => row.name);
  for (const forbidden of [
    'body',
    'detail',
    'prompt',
    'messages',
    'headers',
    'ip',
    'user_agent',
    'url',
    'path',
  ]) {
    assert.equal(columns.includes(forbidden), false, `样本表不允许列 ${forbidden}`);
  }
  const listText = JSON.stringify(servicesOf(context).b5a.sampling.list({}));
  for (const canary of Object.values(canaries)) assert.equal(listText.includes(canary), false);
}

test('隐私零泄露：正文/工具/密钥/UA/URL canary 不进入样本、审计、通知与导出', async (t) => {
  const canaries = {
    prompt: 'CANARY-PROMPT-4b7c',
    system: 'CANARY-SYSTEM-9d1e',
    tool: 'CANARY-TOOL-2f6a',
    response: 'CANARY-RESPONSE-8c3d',
    userAgent: 'CANARY-UA-5e0f',
    url: 'canary-upstream-host-77',
  };
  let seenAuth = '';
  const { context } = await setup(t, {
    handler: (req, res) => {
      seenAuth = String(req.headers.authorization || '');
      req.resume();
      const payload = Buffer.from(JSON.stringify(chatCompletion(canaries.response)));
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': payload.length });
      res.end(payload);
    },
  });
  enableSampling(context);
  const res = await call(context, '/v1/chat/completions', {
    body: {
      model: 'up-model',
      system: canaries.system,
      tools: [{ name: canaries.tool, description: canaries.tool }],
      messages: [{ role: 'user', content: canaries.prompt }],
      metadata: { note: canaries.url },
    },
    headers: { 'user-agent': canaries.userAgent },
  });
  assert.equal(res.statusCode, 200, res.payload);
  await waitForSamples(context.db, 1);
  assert.equal(seenAuth.includes(UPSTREAM_KEY), true, '上游确实收到密钥（证明链路真实）');
  assertNoCanaries(context, canaries);
});

test('写入失败只丢样本：响应、访问日志、用量计数不受影响', async (t) => {
  let calls = 0;
  const { context } = await setup(t, {
    appOptions: {
      b5aSamplingSink: () => {
        calls += 1;
        throw Object.assign(new Error('boom'), { code: 'SQLITE_BUSY' });
      },
    },
  });
  enableSampling(context);
  const res = await call(context, '/v1/chat/completions', { body: CHAT_BODY });
  assert.equal(res.statusCode, 200, res.payload);
  await settle();
  assert.equal(calls, 1);
  flushAppAccessLogs(context.app);
  const access = context.db.prepare('SELECT * FROM access_logs ORDER BY id DESC LIMIT 1').get();
  assert.ok(access);
  assert.equal(access.status, 200);
  const counter = context.db
    .prepare("SELECT * FROM ai_usage_counters WHERE scope_type = 'aggregate'")
    .get();
  assert.ok(counter);
  assert.equal(Number(counter.tokens_in), 12);
  assert.equal(sampleRows(context.db).length, 0);
});

test('异步写入拒绝也只丢样本，不产生未处理 rejection', async (t) => {
  let calls = 0;
  const { context } = await setup(t, {
    appOptions: {
      b5aSamplingSink: () => {
        calls += 1;
        return Promise.reject(new Error('async failure'));
      },
    },
  });
  enableSampling(context);
  const res = await call(context, '/v1/chat/completions', { body: CHAT_BODY });
  assert.equal(res.statusCode, 200, res.payload);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 1);
  assert.equal(sampleRows(context.db).length, 0);
  flushAppAccessLogs(context.app);
  const statusRow = context.db
    .prepare('SELECT status FROM access_logs ORDER BY id DESC LIMIT 1')
    .get();
  assert.ok(statusRow);
  assert.equal(statusRow.status, 200);
});

test('关闭采样零写入：注入 sink 不被调用', async (t) => {
  let calls = 0;
  const { context } = await setup(t, {
    appOptions: {
      b5aSamplingSink: () => {
        calls += 1;
      },
    },
  });
  const res = await call(context, '/v1/chat/completions', { body: CHAT_BODY });
  assert.equal(res.statusCode, 200);
  await settle();
  assert.equal(calls, 0);
  assert.equal(sampleRows(context.db).length, 0);
});

test('S-02 超大 model：cleanName 有界截断且不做全量 Array.from', () => {
  const originalFrom = Array.from;
  let hugeFromCalls = 0;
  Array.from = function patchedFrom(
    iterable: ArrayLike<unknown> | Iterable<unknown>,
    ...rest: unknown[]
  ) {
    if (typeof iterable === 'string' && iterable.length > 4096) hugeFromCalls += 1;
    const [mapFn, thisArg] = rest;
    if (typeof mapFn === 'function') {
      return Reflect.apply(originalFrom, this, [iterable, mapFn, thisArg]);
    }
    return Reflect.apply(originalFrom, this, [iterable]);
  };
  try {
    const huge = 'x'.repeat(4 * 1024 * 1024);
    const startedAt = Date.now();
    const name = cleanName(huge, 120);
    const elapsed = Date.now() - startedAt;
    assert.equal(name.length, 120);
    assert.equal(name, 'x'.repeat(120));
    assert.equal(hugeFromCalls, 0, '不得对超大字符串做全量 Array.from');
    assert.ok(elapsed < 200, `cleanName 处理超大 model 超时：${elapsed}ms`);
  } finally {
    Array.from = originalFrom;
  }
  // 按码点截断不切断代理对。
  assert.equal(truncateCodeUnits('abc😀', 4), 'abc');
  assert.equal(truncateCodeUnits('abc😀', 5), 'abc😀');
  assert.equal(truncateCodeUnits('😀😀', 3), '😀');
});

test('S-02 收集器入口截断超大 model：finalize 记录 ≤120 码点且不持有原串', () => {
  const records: SampleRecord[] = [];
  const collector = createSampleCollector({
    requestId: 'huge-model',
    endpointType: 'chat',
    protocol: 'openai',
    sink: (record) => records.push(record),
    limits: { maxPerHour: 10, maxTotal: 10 },
  } as CollectorOptions);
  const huge = 'm'.repeat(8 * 1024 * 1024);
  const startedAt = Date.now();
  collector.setRequestBody({ model: huge, messages: [{ role: 'user', content: 'hi' }] });
  collector.finalize({ statusCode: 400 }, false);
  const elapsed = Date.now() - startedAt;
  assert.equal(records.length, 1);
  assert.equal(records[0].clientModel, 'm'.repeat(120));
  assert.ok(elapsed < 200, `收集器处理超大 model 超时：${elapsed}ms`);
});

test('S-02 网关 400 路径：超大 model 不影响响应且样本 model 截断', async (t) => {
  const { context } = await setup(t);
  enableSampling(context);
  const huge = 'x'.repeat(4 * 1024 * 1024);
  const startedAt = Date.now();
  const res = await call(context, '/v1/chat/completions', {
    body: { model: huge, messages: [] },
  });
  const elapsed = Date.now() - startedAt;
  assert.equal(res.statusCode, 400, res.payload.slice(0, 200));
  assert.ok(elapsed < 2000, `超大 model 400 路径耗时过长：${elapsed}ms`);
  const rows = await waitForSamples(context.db, 1);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].client_status, 400);
  assert.equal(rows[0].client_model, 'x'.repeat(120));
});

test('S-02 上游 429 路径：超大 model 样本截断并记录 upstream_rate_limited', async (t) => {
  const { context } = await setup(t, {
    handler: (req, res) => {
      req.resume();
      const payload = Buffer.from(JSON.stringify({ error: { message: 'rate limited' } }));
      res.writeHead(429, {
        'content-type': 'application/json',
        'content-length': payload.length,
        'retry-after': '2',
      });
      res.end(payload);
    },
  });
  enableSampling(context);
  const huge = 'y'.repeat(4 * 1024 * 1024);
  const startedAt = Date.now();
  const res = await call(context, '/v1/chat/completions', {
    body: { model: huge, messages: [{ role: 'user', content: 'hi' }] },
  });
  const elapsed = Date.now() - startedAt;
  assert.equal(res.statusCode, 429, res.payload.slice(0, 200));
  assert.ok(elapsed < 2000, `超大 model 429 路径耗时过长：${elapsed}ms`);
  const rows = await waitForSamples(context.db, 1);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].client_status, 429);
  assert.equal(rows[0].upstream_status, 429);
  assert.equal(rows[0].error_category, 'upstream_rate_limited');
  assert.equal(rows[0].client_model, 'y'.repeat(120));
});
