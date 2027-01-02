// AI 密钥配额：RPM/TPM/并发、429 信封与 Retry-After、预算优先、滑窗/重启口径。
// 上游为本地回环假服务器；时钟注入 B5a，不等待真实 60 秒。
import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { buildApp } from '../src/composition/fastify-app.js';
import {
  closeB5a,
  createB5aApp,
  createLoopbackFetch,
  seedAiAggregate,
  seedAiResource,
  seedUpstreamKey,
} from './helpers/b5a-app.ts';

type B5aContext = Awaited<ReturnType<typeof createB5aApp>>;

type InjectResult = {
  statusCode: number;
  payload: string;
  headers: Record<string, string | string[] | undefined>;
};

type InjectOptions = {
  method: string;
  url: string;
  payload?: string;
  headers?: Record<string, string>;
};

type Context = Omit<B5aContext, 'app'> & {
  app: B5aContext['app'] & {
    inject: (options: InjectOptions) => Promise<InjectResult>;
  };
};

type BudgetSeed = {
  enabled: boolean;
  dailyTokens: number | null;
  monthlyTokens: number | null;
  dailyCost: number | null;
  monthlyCost: number | null;
  hardAction: string;
};

type AiResourceSeed = {
  slug: string;
  name: string;
  model: string;
  mappings: string[];
  protocol: string;
  endpoints: Array<{ type: string; path: string; method: string }>;
  baseUrl: string;
};

type AiAggregateSeed = {
  slug: string;
  token: string;
  budget: BudgetSeed | null;
  targets: Array<{
    resourceId: number;
    model: string;
    type: string;
    mapping: string;
    priority: number;
    weight: number;
  }>;
};

type AggregateKey = {
  id: number;
  name?: string;
  quota?: {
    enabled: boolean;
    rpm: number | null;
    tpm: number | null;
    concurrency: number | null;
  };
};

type Handler = (req: http.IncomingMessage, res: http.ServerResponse) => unknown;

type SetupOptions = {
  handler: Handler;
  clock: () => number;
  budget?: BudgetSeed | null;
};

type CallOptions = {
  token?: string;
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
};

const TOKEN_A = 'quota-token-alpha-0001';

function sendJson(
  res: http.ServerResponse,
  status: number,
  body: unknown,
  headers: http.OutgoingHttpHeaders = {},
) {
  const payload = Buffer.from(JSON.stringify(body));
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': payload.length,
    ...headers,
  });
  res.end(payload);
}

function listen(server: http.Server) {
  return new Promise<number>((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port));
  });
}

function chatBody(model: string = 'quota-model', extra: Record<string, unknown> = {}) {
  return {
    model,
    max_tokens: 32,
    messages: [{ role: 'user', content: 'hello' }],
    ...extra,
  };
}

function seedQuota({
  db,
  key,
  port,
  budget,
}: {
  db: B5aContext['db'];
  key: Buffer;
  port: number;
  budget: BudgetSeed | null;
}) {
  const resourceId = seedAiResource(db, {
    slug: 'quota-res',
    name: 'Quota 资源',
    model: 'quota-model',
    mappings: ['quota-model'],
    protocol: 'openai',
    endpoints: [{ type: 'openai', path: '/v1/chat/completions', method: 'POST' }],
    baseUrl: `http://127.0.0.1:${port}`,
  } as AiResourceSeed);
  seedUpstreamKey(db, key, resourceId, { key: 'sk-quota', name: 'k1' });
  return seedAiAggregate(db, {
    slug: 'quota-agg',
    token: TOKEN_A,
    budget,
    targets: [
      {
        resourceId,
        model: 'quota-model',
        mapping: 'quota-model',
        type: 'chat',
        priority: 10,
        weight: 10,
      },
    ],
  } as AiAggregateSeed);
}

function makeAdmin(context: Context) {
  return async (method: string, url: string, body?: unknown) => {
    const response = await context.app.inject({
      method,
      url,
      headers: {
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        cookie: context.cookie,
      },
      payload: body === undefined ? undefined : JSON.stringify(body),
    });
    return {
      response,
      payload: response.payload,
      json: response.payload ? JSON.parse(response.payload) : null,
    };
  };
}

function makeCall(base: string) {
  return async (
    pathname: string,
    { token = TOKEN_A, method = 'GET', body, headers = {} }: CallOptions = {},
  ) => {
    const finalHeaders = { ...headers };
    if (token) finalHeaders['x-api-key'] = token;
    if (body !== undefined) finalHeaders['content-type'] = 'application/json';
    const response = await fetch(`${base}/ai/quota-agg${pathname}`, {
      method,
      headers: finalHeaders,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* 非 JSON */
    }
    return { response, text, json };
  };
}

async function defaultKeyOf(admin: ReturnType<typeof makeAdmin>, aggregateId: number) {
  const list = await admin('GET', `/api/v1/aggregates/${aggregateId}/keys`);
  assert.equal(list.response.statusCode, 200, list.payload);
  return list.json.data.find((item: AggregateKey) => item.name === '默认密钥');
}

async function setQuotaOf(
  admin: ReturnType<typeof makeAdmin>,
  aggregateId: number,
  keyId: number,
  quota: unknown,
) {
  const response = await admin('PATCH', `/api/v1/aggregates/${aggregateId}/keys/${keyId}`, {
    quota,
  });
  assert.equal(response.response.statusCode, 200, response.payload);
  return response.json.data.key;
}

async function setup(t: TestContext, { handler, clock, budget = null }: SetupOptions) {
  const upstream = http.createServer(handler);
  const port = await listen(upstream);
  const loopback = createLoopbackFetch();
  let aggregateId = 0;
  const context = (await createB5aApp({
    withAdmin: true,
    b5aClock: () => clock(),
    fetchImpl: loopback.fetchImpl,
    seed: (env) => {
      assert.ok(env.key);
      aggregateId = seedQuota({ db: env.db, key: env.key, port, budget });
    },
  })) as Context;
  const base = await context.listen();
  t.after(async () => {
    upstream.closeAllConnections?.();
    await closeB5a(context);
    await new Promise((resolve) => upstream.close(resolve));
  });
  const admin = makeAdmin(context);
  const services = context.app.services;
  assert.ok(services);
  return {
    context,
    upstream,
    call: makeCall(base),
    admin,
    aggregateId: () => aggregateId,
    defaultKey: () => defaultKeyOf(admin, aggregateId),
    setQuota: (keyId: number, quota: unknown) => setQuotaOf(admin, aggregateId, keyId, quota),
    quotaState: () => services.b5a.quotaState,
    base,
  };
}

async function okHandler(req: http.IncomingMessage, res: http.ServerResponse) {
  req.resume();
  sendJson(res, 200, {
    id: 'chatcmpl-quota',
    object: 'chat.completion',
    model: 'quota-model',
    choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 600, completion_tokens: 500 },
  });
}

test('Q-01 默认关闭零行为变化；RPM=3 第 4 个 429 且不触达上游；窗口重置恢复', async (t) => {
  let clock = Date.parse('2026-01-01T00:00:00Z');
  let calls = 0;
  const h = await setup(t, {
    clock: () => clock,
    handler: (req, res) => {
      calls += 1;
      okHandler(req, res);
    },
  });
  const key = await h.defaultKey();
  assert.deepEqual(key.quota, { enabled: false, rpm: null, tpm: null, concurrency: null });
  for (let index = 0; index < 6; index += 1) {
    const response = await h.call('/v1/chat/completions', { method: 'POST', body: chatBody() });
    assert.equal(response.response.status, 200);
    assert.equal(response.response.headers.get('retry-after'), null);
  }
  assert.equal(calls, 6, '默认关闭不改变行为');

  await h.setQuota(key.id, { enabled: true, rpm: 3, tpm: null, concurrency: null });
  calls = 0;
  for (let index = 0; index < 3; index += 1) {
    const response = await h.call('/v1/chat/completions', { method: 'POST', body: chatBody() });
    assert.equal(response.response.status, 200);
  }
  const limited = await h.call('/v1/chat/completions', { method: 'POST', body: chatBody() });
  assert.equal(limited.response.status, 429, limited.text);
  assert.equal(limited.json.error.code, 'ai_rpm_exceeded');
  assert.equal(limited.json.error.type, 'rate_limit_error');
  const retryAfter = Number(limited.response.headers.get('retry-after'));
  assert.ok(retryAfter >= 1 && retryAfter <= 60, String(retryAfter));
  assert.equal(limited.json.error.retryAfter, retryAfter);
  assert.equal(limited.text.includes('quota-token'), false);
  assert.equal(limited.text.includes('默认密钥'), false);
  assert.equal(calls, 3, '被 RPM 拒绝的请求不触达上游');

  clock += 61_000;
  const afterWindow = await h.call('/v1/chat/completions', { method: 'POST', body: chatBody() });
  assert.equal(afterWindow.response.status, 200);
  assert.equal(calls, 4);
});

test('Q-02 并发=1：第二个 429；释放后恢复；客户端中断也释放槽位', async (t) => {
  const clock = () => Date.parse('2026-01-01T00:00:00Z');
  let gate: { promise: Promise<void> } | null = null;
  let calls = 0;
  const h = await setup(t, {
    clock,
    handler: (req, res) => {
      calls += 1;
      req.resume();
      if (gate) {
        gate.promise.then(() => okHandler(req, res));
        return;
      }
      okHandler(req, res);
    },
  });
  const key = await h.defaultKey();
  await h.setQuota(key.id, { enabled: true, rpm: null, tpm: null, concurrency: 1 });

  let release: () => void = () => {};
  gate = { promise: new Promise<void>((resolve) => (release = resolve)) };
  const slow = h.call('/v1/chat/completions', { method: 'POST', body: chatBody() });
  await new Promise((resolve) => setTimeout(resolve, 30));
  const second = await h.call('/v1/chat/completions', { method: 'POST', body: chatBody() });
  assert.equal(second.response.status, 429, second.text);
  assert.equal(second.json.error.code, 'ai_concurrency_exceeded');
  assert.equal(second.response.headers.get('retry-after'), '1');
  assert.equal(calls, 1, '并发拒绝不触达上游');
  release();
  const first = await slow;
  assert.equal(first.response.status, 200);

  gate = null;
  const next = await h.call('/v1/chat/completions', { method: 'POST', body: chatBody() });
  assert.equal(next.response.status, 200, '槽位释放后可继续');

  // 中断：上游延迟响应，客户端 abort；随后立即请求应可成功
  gate = { promise: new Promise<void>((resolve) => (release = resolve)) };
  const controller = new AbortController();
  const pending = fetch(`${h.base}/ai/quota-agg/v1/chat/completions`, {
    method: 'POST',
    headers: { 'x-api-key': TOKEN_A, 'content-type': 'application/json' },
    body: JSON.stringify(chatBody()),
    signal: controller.signal,
  }).catch((): null => null);
  await new Promise((resolve) => setTimeout(resolve, 30));
  controller.abort();
  await pending;
  gate = null;
  release();
  await new Promise((resolve) => setTimeout(resolve, 30));
  const afterAbort = await h.call('/v1/chat/completions', { method: 'POST', body: chatBody() });
  assert.equal(afterAbort.response.status, 200, '中断后槽位归零');
});

test('Q-03 TPM=1000：首请求 1100 完成、第二次 429；count_tokens 不受 TPM 限制', async (t) => {
  const clock = () => Date.parse('2026-01-01T00:00:00Z');
  let calls = 0;
  const h = await setup(t, {
    clock,
    handler: (req, res) => {
      calls += 1;
      assert.ok(req.url);
      if (req.url.includes('count_tokens')) {
        req.resume();
        sendJson(res, 200, { input_tokens: 3 });
        return;
      }
      okHandler(req, res);
    },
  });
  const key = await h.defaultKey();
  await h.setQuota(key.id, { enabled: true, rpm: 100, tpm: 1000, concurrency: 10 });

  const first = await h.call('/v1/chat/completions', { method: 'POST', body: chatBody() });
  assert.equal(first.response.status, 200, '单次自身超 TPM 也允许完成');
  const second = await h.call('/v1/chat/completions', { method: 'POST', body: chatBody() });
  assert.equal(second.response.status, 429, second.text);
  assert.equal(second.json.error.code, 'ai_tpm_exceeded');
  const retryAfter = Number(second.response.headers.get('retry-after'));
  assert.ok(retryAfter >= 1 && retryAfter <= 60);

  // count_tokens 不计 TPM，但仍受 RPM/并发；TPM 已超不应拦截它
  const countTokens = await h.call('/v1/messages/count_tokens', {
    method: 'POST',
    body: chatBody(),
  });
  assert.notEqual(countTokens.json?.error?.code, 'ai_tpm_exceeded');
  assert.equal(calls, 1, 'TPM 拒绝不触达上游；count_tokens 本地估算不触达');
});

test('Q-03b 上游未返回 usage 时按入站估算入账一次', async (t) => {
  const clock = () => Date.parse('2026-01-01T00:00:00Z');
  const h = await setup(t, {
    clock,
    handler: (req, res) => {
      req.resume();
      sendJson(res, 200, {
        id: 'chatcmpl-no-usage',
        object: 'chat.completion',
        model: 'quota-model',
        choices: [
          { index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' },
        ],
      });
    },
  });
  const key = await h.defaultKey();
  await h.setQuota(key.id, { enabled: true, rpm: 100, tpm: 10, concurrency: 10 });
  const first = await h.call('/v1/chat/completions', { method: 'POST', body: chatBody() });
  assert.equal(first.response.status, 200);
  const blocked = await h.call('/v1/chat/completions', { method: 'POST', body: chatBody() });
  assert.equal(blocked.response.status, 429, blocked.text);
  assert.equal(blocked.json.error.code, 'ai_tpm_exceeded');
});

test('Q-04 流式最终 usage 只入账一次，不按分块重复累计', async (t) => {
  const clock = () => Date.parse('2026-01-01T00:00:00Z');
  const h = await setup(t, {
    clock,
    handler: (req, res) => {
      req.resume();
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(
        `data: ${JSON.stringify({
          id: 'chatcmpl-stream',
          object: 'chat.completion.chunk',
          model: 'quota-model',
          choices: [{ index: 0, delta: { content: 'hi' }, finish_reason: null }],
        })}\n\n`,
      );
      res.write(
        `data: ${JSON.stringify({
          id: 'chatcmpl-stream',
          object: 'chat.completion.chunk',
          model: 'quota-model',
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          usage: { prompt_tokens: 600, completion_tokens: 500 },
        })}\n\n`,
      );
      res.end('data: [DONE]\n\n');
    },
  });
  const key = await h.defaultKey();
  await h.setQuota(key.id, { enabled: true, rpm: 100, tpm: 1000, concurrency: 10 });

  const streamed = await h.call('/v1/chat/completions', {
    method: 'POST',
    body: chatBody('quota-model', { stream: true }),
  });
  assert.equal(streamed.response.status, 200, streamed.text);
  assert.ok(streamed.text.includes('[DONE]'));
  const blocked = await h.call('/v1/chat/completions', { method: 'POST', body: chatBody() });
  assert.equal(blocked.response.status, 429);
  assert.equal(blocked.json.error.code, 'ai_tpm_exceeded');
});

test('Q-04b 上游 429 保留上游语义，不伪装成配额码', async (t) => {
  const clock = () => Date.parse('2026-01-01T00:00:00Z');
  const h = await setup(t, {
    clock,
    handler: (req, res) => {
      req.resume();
      sendJson(res, 429, { error: { message: 'upstream rate limited' } }, { 'retry-after': '9' });
    },
  });
  const key = await h.defaultKey();
  await h.setQuota(key.id, { enabled: true, rpm: 100, tpm: null, concurrency: 10 });
  const upstream429 = await h.call('/v1/chat/completions', {
    method: 'POST',
    body: chatBody(),
  });
  assert.equal(upstream429.response.status, 429, upstream429.text);
  for (const code of ['ai_rpm_exceeded', 'ai_tpm_exceeded', 'ai_concurrency_exceeded']) {
    assert.equal(upstream429.text.includes(code), false);
  }
  assert.equal(upstream429.response.headers.get('retry-after'), '9');
});

test('Q-05 轮换保留窗口、停用/启用保留；配额状态不写数据库', async (t) => {
  const clock = () => Date.parse('2026-01-01T00:00:00Z');
  const h = await setup(t, { clock, handler: (req, res) => okHandler(req, res) });
  const key = await h.defaultKey();
  await h.setQuota(key.id, { enabled: true, rpm: 1, tpm: null, concurrency: null });
  assert.equal(
    (await h.call('/v1/chat/completions', { method: 'POST', body: chatBody() })).response.status,
    200,
  );
  assert.equal(
    (await h.call('/v1/chat/completions', { method: 'POST', body: chatBody() })).response.status,
    429,
  );
  const rotated = (
    await h.admin('POST', `/api/v1/aggregates/${h.aggregateId()}/keys/${key.id}/rotate`, {})
  ).json.data;
  const afterRotate = await h.call('/v1/chat/completions', {
    method: 'POST',
    token: rotated.secret,
    body: chatBody(),
  });
  assert.equal(afterRotate.response.status, 429, '轮换不重置窗口');
  const url = `/api/v1/aggregates/${h.aggregateId()}/keys/${key.id}/enabled`;
  await h.admin('PATCH', url, { enabled: false });
  await h.admin('PATCH', url, { enabled: true });
  const afterToggle = await h.call('/v1/chat/completions', {
    method: 'POST',
    token: rotated.secret,
    body: chatBody(),
  });
  assert.equal(afterToggle.response.status, 429, '停用/启用保留窗口');
  const tables = h.context.db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE '%quota%'")
    .all();
  assert.deepEqual(tables, [], '配额状态不落库');
});

test('Q-05b 新建/删除后重建密钥从零开始', async (t) => {
  const clock = () => Date.parse('2026-01-01T00:00:00Z');
  const h = await setup(t, { clock, handler: (req, res) => okHandler(req, res) });
  const keysUrl = `/api/v1/aggregates/${h.aggregateId()}/keys`;
  const fresh = (await h.admin('POST', keysUrl, { name: '新键' })).json.data;
  await h.setQuota(fresh.key.id, { enabled: true, rpm: 1, tpm: null, concurrency: null });
  assert.equal(
    (
      await h.call('/v1/chat/completions', {
        method: 'POST',
        token: fresh.secret,
        body: chatBody(),
      })
    ).response.status,
    200,
    '新密钥从零开始',
  );
  assert.equal(
    (
      await h.call('/v1/chat/completions', {
        method: 'POST',
        token: fresh.secret,
        body: chatBody(),
      })
    ).response.status,
    429,
  );
  await h.admin('DELETE', `${keysUrl}/${fresh.key.id}`);
  assert.equal(h.quotaState().snapshot(fresh.key.id), null, '删除密钥即清理内存配额状态');
  const second = (await h.admin('POST', keysUrl, { name: '重建' })).json.data;
  await h.setQuota(second.key.id, { enabled: true, rpm: 1, tpm: null, concurrency: null });
  assert.equal(
    (
      await h.call('/v1/chat/completions', {
        method: 'POST',
        token: second.secret,
        body: chatBody(),
      })
    ).response.status,
    200,
    '删除后新建从零开始',
  );
});

test('Q-06 流式中断按已观测 usage 入账一次；超 TPM 不打断已在进行的流', async (t) => {
  const clock = () => Date.parse('2026-01-01T00:00:00Z');
  const h = await setup(t, {
    clock,
    handler: (req, res) => {
      req.resume();
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(
        `data: ${JSON.stringify({
          id: 'chatcmpl-abort',
          object: 'chat.completion.chunk',
          model: 'quota-model',
          choices: [{ index: 0, delta: { content: 'hi' }, finish_reason: null }],
          usage: { prompt_tokens: 600, completion_tokens: 500 },
        })}\n\n`,
      );
      // 保持流不结束，等待客户端断开或测试结束
      req.on('close', () => res.end());
    },
  });
  const key = await h.defaultKey();
  await h.setQuota(key.id, { enabled: true, rpm: 100, tpm: 1000, concurrency: 10 });

  await new Promise<void>((resolve) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: Number(new URL(h.base).port),
        method: 'POST',
        path: '/ai/quota-agg/v1/chat/completions',
        headers: {
          'x-api-key': TOKEN_A,
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(
            JSON.stringify(chatBody('quota-model', { stream: true })),
          ),
        },
        agent: false,
      },
      (res) => {
        res.once('data', () => {
          req.destroy();
          resolve();
        });
      },
    );
    req.on('error', () => resolve());
    req.end(JSON.stringify(chatBody('quota-model', { stream: true })));
  });
  // 等 finally 上报与槽位释放
  await new Promise((resolve) => setTimeout(resolve, 80));
  const blocked = await h.call('/v1/chat/completions', { method: 'POST', body: chatBody() });
  assert.equal(blocked.response.status, 429, blocked.text);
  assert.equal(blocked.json.error.code, 'ai_tpm_exceeded', '中断也按已观测 usage 入账');
});

test('Q-07 预算优先于密钥配额：同时超限返回 ai_budget_exceeded', async (t) => {
  const clock = () => Date.parse('2026-01-01T00:00:00Z');
  const h = await setup(t, {
    clock,
    budget: {
      enabled: true,
      dailyTokens: 1,
      monthlyTokens: null,
      dailyCost: null,
      monthlyCost: null,
      hardAction: 'reject',
    },
    handler: (req, res) => okHandler(req, res),
  });
  const key = await h.defaultKey();
  await h.setQuota(key.id, { enabled: true, rpm: 1, tpm: null, concurrency: null });
  const first = await h.call('/v1/chat/completions', { method: 'POST', body: chatBody() });
  assert.equal(first.response.status, 200, first.text);
  const blocked = await h.call('/v1/chat/completions', { method: 'POST', body: chatBody() });
  assert.equal(blocked.response.status, 429, blocked.text);
  assert.equal(blocked.json.error.code, 'ai_budget_exceeded');
  assert.equal(blocked.json.error.code === 'ai_rpm_exceeded', false);
});

test('Q-08 新进程/新实例配额计数清零，不产生误拦截；统计仍落库', async (t) => {
  const clock = () => Date.parse('2026-01-01T00:00:00Z');
  const h = await setup(t, { clock, handler: (req, res) => okHandler(req, res) });
  const key = await h.defaultKey();
  await h.setQuota(key.id, { enabled: true, rpm: 1, tpm: null, concurrency: null });
  assert.equal(
    (await h.call('/v1/chat/completions', { method: 'POST', body: chatBody() })).response.status,
    200,
  );
  assert.equal(
    (await h.call('/v1/chat/completions', { method: 'POST', body: chatBody() })).response.status,
    429,
  );
  const requestRow = h.context.db
    .prepare('SELECT request_count FROM aggregate_access_keys WHERE id = ?')
    .get(key.id);
  assert.ok(requestRow);
  const requestCount = Number(requestRow.request_count);
  assert.ok(requestCount >= 1, '密钥统计落库');

  const restarted = (await buildApp({
    db: h.context.db,
    dataDir: h.context.dir,
    fetchImpl: globalThis.fetch,
  })) as Context['app'];
  t.after(() => restarted.close?.());
  const response = await restarted.inject({
    method: 'POST',
    url: '/ai/quota-agg/v1/chat/completions',
    headers: { 'x-api-key': TOKEN_A, 'content-type': 'application/json' },
    payload: JSON.stringify(chatBody()),
  });
  assert.equal(response.statusCode, 200, response.payload);
});

test('Q-09 关闭配额立即丢弃窗口；关闭期间不受限；重开从零', async (t) => {
  const clock = () => Date.parse('2026-01-01T00:00:00Z');
  const h = await setup(t, { clock, handler: (req, res) => okHandler(req, res) });
  const key = await h.defaultKey();
  const post = () => h.call('/v1/chat/completions', { method: 'POST', body: chatBody() });

  // RPM 耗尽后关闭（期间零流量）→ 开启：下一请求必须 200。
  await h.setQuota(key.id, { enabled: true, rpm: 1, tpm: null, concurrency: null });
  assert.equal((await post()).response.status, 200);
  const exhausted = await post();
  assert.equal(exhausted.response.status, 429);
  assert.equal(exhausted.json.error.code, 'ai_rpm_exceeded');
  assert.ok(h.quotaState().snapshot(key.id), '窗口已存在');
  await h.setQuota(key.id, { enabled: false, rpm: 1, tpm: null, concurrency: null });
  assert.equal(h.quotaState().snapshot(key.id), null, '关闭配额立即丢弃窗口，不等下一次请求');
  await h.setQuota(key.id, { enabled: true, rpm: 1, tpm: null, concurrency: null });
  assert.equal((await post()).response.status, 200, '重开从开启时刻从零开始');

  // 关闭期间不检查、不计数：已耗尽的窗口也不拦截。
  assert.equal((await post()).response.status, 429);
  await h.setQuota(key.id, { enabled: false, rpm: 1, tpm: null, concurrency: null });
  assert.equal((await post()).response.status, 200, '关闭期间不受配额限制');
  assert.equal((await post()).response.status, 200, '关闭期间不计数');
  assert.equal(h.quotaState().snapshot(key.id), null, '关闭期间不保留窗口');
  await h.setQuota(key.id, { enabled: true, rpm: 1, tpm: null, concurrency: null });
  assert.equal((await post()).response.status, 200);
});

test('Q-09b 关闭配额立即清理并发计数；旧在途请求释放不影响新状态', async (t) => {
  const clock = () => Date.parse('2026-01-01T00:00:00Z');
  let gate: { promise: Promise<void> } | null = null;
  const h = await setup(t, {
    clock,
    handler: (req, res) => {
      req.resume();
      const current = gate;
      if (current) {
        current.promise.then(() => okHandler(req, res));
        return;
      }
      okHandler(req, res);
    },
  });
  const key = await h.defaultKey();
  const post = () => h.call('/v1/chat/completions', { method: 'POST', body: chatBody() });
  await h.setQuota(key.id, { enabled: true, rpm: null, tpm: null, concurrency: 1 });
  let releaseSlow1: () => void = () => {};
  gate = { promise: new Promise<void>((resolve) => (releaseSlow1 = resolve)) };
  const slow1 = post();
  await new Promise((resolve) => setTimeout(resolve, 30));
  const concurrent = await post();
  assert.equal(concurrent.response.status, 429);
  assert.equal(concurrent.json.error.code, 'ai_concurrency_exceeded');
  await h.setQuota(key.id, { enabled: false, rpm: null, tpm: null, concurrency: 1 });
  assert.equal(h.quotaState().snapshot(key.id), null, '关闭配额立即丢弃并发计数');
  await h.setQuota(key.id, { enabled: true, rpm: null, tpm: null, concurrency: 1 });
  let releaseSlow2: () => void = () => {};
  gate = { promise: new Promise<void>((resolve) => (releaseSlow2 = resolve)) };
  const slow2 = post();
  await new Promise((resolve) => setTimeout(resolve, 30));
  gate = null;
  releaseSlow1();
  assert.equal((await slow1).response.status, 200, '旧在途请求正常结束');
  await new Promise((resolve) => setTimeout(resolve, 20));
  const blocked = await post();
  assert.equal(blocked.response.status, 429, '旧请求结束不得释放新状态的槽位');
  assert.equal(blocked.json.error.code, 'ai_concurrency_exceeded');
  releaseSlow2();
  assert.equal((await slow2).response.status, 200);
  assert.equal((await post()).response.status, 200, '新状态槽位释放后可继续');
});
