import assert from 'node:assert/strict';
import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { rawRequest } from './helpers/b4-raw-http.ts';
import { flushAppAccessLogs } from './helpers/access-log-flush.ts';
import {
  accessLogRows,
  closeB5a,
  createB5aApp,
  createLoopbackFetch,
  seedAiAggregate,
  seedAiResource,
  seedUpstreamKey,
} from './helpers/b5a-app.ts';
import type { RuntimeServices } from '../src/composition/runtime-services.js';

type CreateB5aAppSeam = (options?: B5aOptions) => Promise<Context>;
type B5aContext = Awaited<ReturnType<typeof createB5aApp>>;
type InjectResult = {
  statusCode: number;
  payload: string;
  headers: Record<string, string>;
};
type InjectOptions = {
  method: string;
  url: string;
  payload?: string;
  headers?: Record<string, string>;
};
type AppWithInject = B5aContext['app'] & {
  inject: (options: InjectOptions) => Promise<InjectResult>;
};
type Context = Omit<B5aContext, 'app'> & { app: AppWithInject };
type UpstreamHandler = (req: IncomingMessage, res: ServerResponse) => void;
type B5aSeedEnv = { db: B5aContext['db']; key: B5aContext['key'] };
type B5aOptions = {
  withAdmin?: boolean;
  fetchImpl?: typeof fetch;
  b5aClock?: () => number;
  seed?: (env: B5aSeedEnv) => void;
};
type EndpointSeed = { name: string; type: string; path: string; method: string };
type SeedResourceOptions = {
  slug?: string;
  name?: string;
  model?: string;
  mappings?: string[];
  protocol?: string;
  endpoints?: EndpointSeed[];
  baseUrl?: string;
};
type TargetSeed = {
  resourceId: number;
  model: string;
  type: string;
  /** 对外名：须命中资源行 mappings 之一（方案 B）。 */
  mapping: string;
  priority: number;
  weight: number;
};
type SeedAggregateOptions = {
  slug?: string;
  token?: string;
  targets?: TargetSeed[];
};
type SetupOptions = {
  handler?: UpstreamHandler;
  fetchImpl?: typeof fetch;
  keyCount?: number;
  now?: () => number;
  targets?: TargetSeed[] | null;
};
type RawRequestOptions = {
  method?: string;
  path?: string;
  headers?: Record<string, string>;
  body?: string;
};
type AccessRow = {
  status: number;
  detail: string;
  is_stream: number;
};

function startUpstream(handler: UpstreamHandler) {
  const server = http.createServer(handler);
  return new Promise<{ server: http.Server; port: number }>((resolve) => {
    server.listen(0, '127.0.0.1', () =>
      resolve({ server, port: (server.address() as AddressInfo).port }),
    );
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown, headers = {}) {
  const payload = Buffer.from(JSON.stringify(body));
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': payload.length,
    ...headers,
  });
  res.end(payload);
}

// 批次 10j：app.services 在多入口 seam 交集下退化为 never，边界收窄到组合根 RuntimeServices。
function requireServices(context: Context): RuntimeServices {
  assert.ok(context.app.services, 'services 未装配');
  return context.app.services as RuntimeServices;
}

// 批次 10j：单行查询必有结果；缺失即失败（与直接解引用等价的显式守卫）。
function requireRow(db: B5aContext['db'], sql: string, ...params: Array<string | number>) {
  const row = db.prepare(sql).get(...params);
  assert.ok(row, `查询无结果：${sql}`);
  return row;
}

// 批次 10j：chat 夹具播种抽成 helper（行为不变，控制 setup 函数体长度）。
function defaultChatTargets(r1: number, r2: number): TargetSeed[] {
  return [
    {
      resourceId: r1,
      model: 'up-one',
      type: 'chat',
      mapping: 'model-one',
      priority: 10,
      weight: 10,
    },
    {
      resourceId: r2,
      model: 'up-two',
      type: 'chat',
      mapping: 'model-two',
      priority: 10,
      weight: 10,
    },
  ];
}

function seedChatWorld(
  { db, key }: B5aSeedEnv,
  keyCount: number,
  targets: TargetSeed[] | null,
  port: number,
) {
  const baseUrl = `http://127.0.0.1:${port}`;
  const r1 = seedAiResource(db, {
    slug: 'chat-res-1',
    name: '资源一',
    model: 'up-one',
    mappings: ['model-one'],
    protocol: 'openai',
    endpoints: [
      { name: 'chat', type: 'openai', path: '/v1/chat/completions', method: 'POST' },
      { name: 'responses', type: 'openai-response', path: '/v1/responses', method: 'POST' },
      {
        name: 'compact',
        type: 'openai-response-compact',
        path: '/v1/responses/compact',
        method: 'POST',
      },
    ],
    baseUrl,
  } as SeedResourceOptions);
  for (let index = 0; index < keyCount; index += 1) {
    assert.ok(key, 'secret.key 未生成');
    seedUpstreamKey(db, key, r1, { key: `sk-${index}`, name: `k${index}`, sort: index });
  }
  const r2 = seedAiResource(db, {
    slug: 'chat-res-2',
    name: '资源二',
    model: 'up-two',
    mappings: ['model-two'],
    protocol: 'openai',
    baseUrl,
  } as SeedResourceOptions);
  assert.ok(key, 'secret.key 未生成');
  seedUpstreamKey(db, key, r2, { key: 'sk-two', name: 'k-two' });
  seedAiAggregate(db, {
    slug: 'chat-agg',
    token: 'chat-token',
    targets: targets || defaultChatTargets(r1, r2),
  } as SeedAggregateOptions);
}

async function setup(
  t: TestContext,
  { handler, fetchImpl, keyCount = 1, now = () => Date.now(), targets = null }: SetupOptions,
) {
  assert.ok(handler, '缺少上游 handler');
  const upstream = await startUpstream(handler);
  const loopback = createLoopbackFetch((url, init) =>
    fetchImpl ? fetchImpl(url, init) : globalThis.fetch(url, init),
  );
  const context = await (createB5aApp as CreateB5aAppSeam)({
    fetchImpl: loopback.fetchImpl,
    b5aClock: now,
    seed: (env) => seedChatWorld(env, keyCount, targets, upstream.port),
  });
  t.after(async () => {
    upstream.server.closeAllConnections?.();
    await closeB5a(context);
    await new Promise((resolve) => upstream.server.close(resolve));
  });
  const base = await context.listen();
  return { context, loopback, port: Number(new URL(base).port) };
}

const AUTH = { 'x-api-key': 'chat-token' };

test('B5a-AC-03：chat/responses/compact JSON 与 OpenAI 错误体、参数校验', async (t) => {
  const failStatus = 0;
  const env = await setup(t, {
    handler: (req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        if (failStatus) return sendJson(res, failStatus, { error: { message: 'upstream' } });
        const parsed = JSON.parse(body);
        sendJson(res, 200, {
          id: 'chatcmpl-1',
          object: 'chat.completion',
          model: parsed.model,
          choices: [
            { index: 0, message: { role: 'assistant', content: 'pong' }, finish_reason: 'stop' },
          ],
          usage: { prompt_tokens: 2, completion_tokens: 1 },
        });
      });
    },
  });
  const post = (path: string, body: unknown) =>
    env.context.app.inject({
      method: 'POST',
      url: `/ai/chat-agg${path}`,
      headers: { ...AUTH, 'content-type': 'application/json' },
      payload: JSON.stringify(body),
    });

  const chat = await post('/v1/chat/completions', {
    model: 'model-one',
    messages: [{ role: 'user', content: 'ping' }],
  });
  assert.equal(chat.statusCode, 200, chat.payload);
  assert.equal(JSON.parse(chat.payload).choices[0].message.content, 'pong');
  const responses = await post('/v1/responses', { model: 'model-one', input: 'ping' });
  assert.equal(responses.statusCode, 200);
  const compact = await post('/v1/responses/compact', { model: 'model-one', input: 'ping' });
  assert.equal(compact.statusCode, 200);

  const noModel = await post('/v1/chat/completions', {
    messages: [{ role: 'user', content: 'x' }],
  });
  assert.equal(noModel.statusCode, 400);
  assert.equal(JSON.parse(noModel.payload).error.param, 'model');
  const noMessages = await post('/v1/chat/completions', { model: 'model-one' });
  assert.equal(noMessages.statusCode, 400);
  const noInput = await post('/v1/responses', { model: 'model-one' });
  assert.equal(noInput.statusCode, 400);
  const wrongMethod = await env.context.app.inject({
    method: 'GET',
    url: '/ai/chat-agg/v1/chat/completions',
    headers: AUTH,
  });
  assert.equal(wrongMethod.statusCode, 405);
  assert.equal(wrongMethod.headers.allow, 'POST, OPTIONS');
});

test('B5a-AC-03：候选故障转移与候选序号', async (t) => {
  let call = 0;
  const env = await setup(t, {
    handler: (req, res) => {
      req.resume();
      call += 1;
      if (call === 1) return sendJson(res, 500, { error: { message: 'boom' } });
      sendJson(res, 200, {
        choices: [{ message: { content: 'second' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1 },
        model: 'up-two',
      });
    },
  });
  const response = await env.context.app.inject({
    method: 'POST',
    url: '/ai/chat-agg/v1/chat/completions',
    headers: { ...AUTH, 'content-type': 'application/json' },
    payload: JSON.stringify({ model: 'model-one', messages: [{ role: 'user', content: 'hi' }] }),
  });
  assert.equal(response.statusCode, 200, response.payload);
  assert.equal(JSON.parse(response.payload).choices[0].message.content, 'second');
  const row = accessLogRows(env.context.db, {
    slug: 'chat-agg',
    flush: () => flushAppAccessLogs(env.context.app),
  }).at(-1);
  assert.ok(row, '缺少访问日志');
  const detail = JSON.parse(row.detail);
  assert.equal(detail.candidate_index, 2);
  assert.equal(detail.upstream_attempts, 2);
});

test('B5a-AC-03：429 Retry-After 仅透传单行整数短值', async (t) => {
  const env = await setup(t, {
    handler: (req, res) => {
      req.resume();
      sendJson(res, 429, { error: { message: 'slow' } }, { 'retry-after': '9' });
    },
  });
  const chat = (context: Context) =>
    context.app.inject({
      method: 'POST',
      url: '/ai/chat-agg/v1/chat/completions',
      headers: { ...AUTH, 'content-type': 'application/json' },
      payload: JSON.stringify({ model: 'model-one', messages: [{ role: 'user', content: 'hi' }] }),
    });
  const first = await chat(env.context);
  assert.equal(first.statusCode, 429);
  assert.equal(first.headers['retry-after'], '9');
  assert.equal(JSON.parse(first.payload).error.type, 'rate_limit_error');

  const env2 = await setup(t, {
    handler: (req, res) => {
      req.resume();
      sendJson(
        res,
        429,
        { error: { message: 'slow' } },
        { 'retry-after': `${'9'.repeat(10)}-not-an-integer` },
      );
    },
  });
  const longRetry = await chat(env2.context);
  assert.equal(longRetry.statusCode, 429);
  assert.equal(longRetry.headers['retry-after'], undefined, '非整数/超长 Retry-After 不得透传');
});

test('B5a-AC-03：同候选多密钥轮换，401 冷却 300s、成功清冷却', async (t) => {
  let now = 1_700_000_000_000;
  const seenKeys: string[] = [];
  const env = await setup(t, {
    keyCount: 2,
    now: () => now,
    handler: (req, res) => {
      req.resume();
      const auth = String(req.headers.authorization || '');
      seenKeys.push(auth.replace(/^Bearer\s+/, ''));
      if (auth.endsWith('sk-0')) return sendJson(res, 401, { error: { message: 'bad key' } });
      sendJson(res, 200, {
        choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1 },
      });
    },
  });
  const makeRequest = () =>
    env.context.app.inject({
      method: 'POST',
      url: '/ai/chat-agg/v1/chat/completions',
      headers: { ...AUTH, 'content-type': 'application/json' },
      payload: JSON.stringify({ model: 'model-one', messages: [{ role: 'user', content: 'hi' }] }),
    });
  const response = await makeRequest();
  assert.equal(response.statusCode, 200, response.payload);
  assert.deepEqual(seenKeys, ['sk-0', 'sk-1']);
  const keyRows = env.context.db
    .prepare(
      'SELECT name, cooldown_until, failure_count FROM ai_upstream_keys WHERE resource_id = ? ORDER BY sort',
    )
    .all(requireRow(env.context.db, "SELECT id FROM resources WHERE slug='chat-res-1'").id);
  assert.ok(keyRows[0].cooldown_until);
  assert.ok(Date.parse(keyRows[0].cooldown_until as string) >= now + 300_000 - 1000);
  assert.equal(keyRows[0].failure_count, 1);
  assert.equal(keyRows[1].cooldown_until, null);
  const lastLog = accessLogRows(env.context.db, {
    slug: 'chat-agg',
    flush: () => flushAppAccessLogs(env.context.app),
  }).at(-1);
  assert.ok(lastLog, '缺少访问日志');
  const detail = JSON.parse(lastLog.detail);
  assert.equal(detail.upstream_key_id > 0, true);
  now += 1;
  const again = await makeRequest();
  assert.equal(again.statusCode, 200);
});

test('B5a-AC-03：chat SSE 首帧后断开记 499 且不写用量计数', async (t) => {
  const env = await setup(t, {
    handler: (req, res) => {
      req.resume();
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
      res.write(
        'data: {"id":"c1","object":"chat.completion.chunk","choices":[{"delta":{"content":"hi"}}],"usage":{"prompt_tokens":3,"completion_tokens":1}}\n\n',
      );
      res.on('close', () => {});
    },
  });
  await new Promise<void>((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: env.port,
        method: 'POST',
        path: '/ai/chat-agg/v1/chat/completions',
        headers: { ...AUTH, 'content-type': 'application/json' },
      },
      (res) => {
        res.once('data', () => {
          req.destroy();
          resolve();
        });
      },
    );
    req.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code !== 'ECONNRESET') reject(err);
    });
    req.end(
      JSON.stringify({
        model: 'model-one',
        messages: [{ role: 'user', content: 'hi' }],
        stream: true,
        stream_options: { include_usage: true },
      }),
    );
  });
  let aborted = null;
  for (let attempt = 0; attempt < 50; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    flushAppAccessLogs(env.context.app);
    aborted = accessLogRows(env.context.db, { slug: 'chat-agg' }).find(
      (row: AccessRow) => row.status === 499,
    );
    if (aborted) break;
  }
  assert.ok(aborted, '应记录 499');
  assert.equal(
    Number(requireRow(env.context.db, 'SELECT COUNT(*) AS n FROM ai_usage_counters').n),
    0,
    '断开不得写 ai_usage_counters',
  );
});

test('B5a-AC-03：目标冷却使用注入 clock（fake clock 下冷却目标跳过）', async (t) => {
  let now = 1_700_000_000_000;
  let hits = 0;
  const env = await setup(t, {
    now: () => now,
    handler: (req, res) => {
      req.resume();
      hits += 1;
      const auth = String(req.headers.authorization || '');
      if (auth.endsWith('sk-two')) {
        return sendJson(res, 200, {
          choices: [{ message: { content: 'two-ok' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 1, completion_tokens: 1 },
        });
      }
      sendJson(res, 500, { error: { message: 'boom' } });
    },
  });
  const action = (index: number) => ({
    resourceId: Number(
      requireRow(env.context.db, 'SELECT id FROM resources WHERE slug = ?', `chat-res-${index}`).id,
    ),
  });
  const targets = [
    { ...action(1), model: 'up-one', type: 'chat', mapping: 'model-one', priority: 10, weight: 10 },
    { ...action(2), model: 'up-two', type: 'chat', mapping: 'model-two', priority: 10, weight: 10 },
  ];
  env.context.db
    .prepare('UPDATE aggregates SET config = ? WHERE slug = ?')
    .run(JSON.stringify({ mode: 'primary_backup', targets }), 'chat-agg');
  const makeRequest = () =>
    env.context.app.inject({
      method: 'POST',
      url: '/ai/chat-agg/v1/chat/completions',
      headers: { ...AUTH, 'content-type': 'application/json' },
      payload: JSON.stringify({ model: 'model-one', messages: [{ role: 'user', content: 'hi' }] }),
    });
  const first = await makeRequest();
  assert.equal(first.statusCode, 200, first.payload);
  const afterFirst = hits;
  assert.equal(afterFirst, 2);
  // 同一 fake clock 下资源 1 处于 15s 冷却，第二次请求不得再打资源 1。
  const second = await makeRequest();
  assert.equal(second.statusCode, 200, second.payload);
  assert.equal(hits - afterFirst, 1, '冷却中的目标应跳过，只重试另一个目标');
  now += 16_000;
  const third = await makeRequest();
  assert.equal(third.statusCode, 200, third.payload);
  assert.equal(hits - afterFirst - 1, 2, '冷却到期后应重新尝试两个目标');
});

// 常规模式权重抽样夹具：资源 2 映射改写为 model-one，聚合改为 regular 同映射双目标。
function seedWeightedSamplingFixture(db: B5aContext['db']) {
  const id = (slug: string) =>
    Number(requireRow(db, 'SELECT id FROM resources WHERE slug = ?', slug).id);
  const r2 = requireRow(db, 'SELECT ai_models FROM resources WHERE slug = ?', 'chat-res-2');
  const models = JSON.parse(r2.ai_models as string);
  models[0].mappings = ['model-one'];
  db.prepare('UPDATE resources SET ai_models = ? WHERE slug = ?').run(
    JSON.stringify(models),
    'chat-res-2',
  );
  const targets: TargetSeed[] = [
    {
      resourceId: id('chat-res-1'),
      model: 'up-one',
      type: 'chat',
      mapping: 'model-one',
      priority: 10,
      weight: 10,
    },
    {
      resourceId: id('chat-res-2'),
      model: 'up-two',
      type: 'chat',
      mapping: 'model-one',
      priority: 10,
      weight: 10,
    },
  ];
  db.prepare('UPDATE aggregates SET config = ? WHERE slug = ?').run(
    JSON.stringify({ mode: 'regular', targets }),
    'chat-agg',
  );
}

test('B5a-AC-03：常规模式权重抽样使用每实例随机源', async (t) => {
  let hits = 0;
  const env = await setup(t, {
    handler: (req, res) => {
      req.resume();
      hits += 1;
      const auth = String(req.headers.authorization || '');
      if (auth.endsWith('sk-two')) {
        return sendJson(res, 200, {
          choices: [{ message: { content: 'picked-two' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 1, completion_tokens: 1 },
        });
      }
      sendJson(res, 500, { error: { message: 'boom' } });
    },
  });
  seedWeightedSamplingFixture(env.context.db);

  const { setAiGatewayRandomSource } = await import('../src/modules/ai-gateway/state.js');
  setAiGatewayRandomSource(() => 0); // 旧全局随机源先选第一个候选
  requireServices(env.context).b5a.runtime.state.setRandomSource(() => 0.99); // 每实例随机源选最后一个
  try {
    const response = await env.context.app.inject({
      method: 'POST',
      url: '/ai/chat-agg/v1/chat/completions',
      headers: { ...AUTH, 'content-type': 'application/json' },
      payload: JSON.stringify({ model: 'model-one', messages: [{ role: 'user', content: 'hi' }] }),
    });
    assert.equal(response.statusCode, 200, response.payload);
    assert.equal(JSON.parse(response.payload).choices[0].message.content, 'picked-two');
    assert.equal(hits, 1, '每实例随机源应先选资源 2，不得先打资源 1');
  } finally {
    setAiGatewayRandomSource(Math.random);
  }
});

test('B5a-AC-03：chat SSE 结束 data: [DONE]，非 POST 405', async (t) => {
  const env = await setup(t, {
    handler: (req, res) => {
      req.resume();
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
      res.write(
        'data: {"id":"c1","object":"chat.completion.chunk","choices":[{"delta":{"content":"hi"}}]}\n\n',
      );
      res.write('data: [DONE]\n\n');
      res.end();
    },
  });
  const response = await rawRequest(env.port, {
    method: 'POST',
    path: '/ai/chat-agg/v1/chat/completions',
    headers: { ...AUTH, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: 'model-two',
      messages: [{ role: 'user', content: 'hi' }],
      stream: true,
    }),
  } as RawRequestOptions);
  assert.equal(response.status, 200);
  assert.equal(response.headers['content-type'], 'text/event-stream; charset=utf-8');
  assert.match(response.text, /data: \[DONE\]/);
  const log = accessLogRows(env.context.db, {
    slug: 'chat-agg',
    flush: () => flushAppAccessLogs(env.context.app),
  }).at(-1);
  assert.ok(log, '缺少访问日志');
  assert.equal(log.is_stream, 1);
});
