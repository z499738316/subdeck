/*
 * C1 AI 网关与助手健壮性：协议级超时/流式/预算/密钥/计费/采样回归。
 * 全部使用临时 DATA_DIR + 127.0.0.1 上游桩，不真实外联。
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { TestContext } from 'node:test';
import {
  closeB5a,
  createB5aApp,
  createLoopbackFetch,
  seedAiAggregate,
  seedAiResource,
  seedUpstreamKey,
} from './helpers/b5a-app.ts';
import { flushAppAccessLogs } from './helpers/access-log-flush.ts';
import type { RuntimeServices } from '../src/composition/runtime-services.js';
import { createAiToolContext, executeAiTool } from '../src/modules/ai-tools/core.js';
import { createB5aToolData } from '../src/modules/b5a/ai-chat/tool-data.js';
import { estimateRequestCost } from '../src/modules/ai-gateway/usage/estimate.js';
import { nonChatCostUnknown } from '../src/modules/ai-gateway/providers/nonchat-io.js';
import { AiUpstreamError } from '../src/modules/ai-gateway/errors.js';
import { registerUpstreamDeadline } from '../src/modules/ai-gateway/internal/http-primitives.js';
import {
  streamOpenAiPassthrough,
  streamAnthropicToOpenAi,
} from '../src/modules/ai-gateway/stream/openai.js';
import { streamResponsesPassthrough } from '../src/modules/ai-gateway/stream/responses.js';
import { streamOpenAiUpstream } from '../src/modules/ai-gateway/stream/anthropic.js';
import { aiModelRows } from '../src/shared/ai/models.js';
import { budgetPeriodRange } from '../src/shared/ai/budget-config.js';
import {
  AI_BILLABLE_REQUESTS_EXPR,
  AI_UNIT_REQUESTS_EXPR,
} from '../src/modules/logs/traffic-stats/sql.js';

type B5aContext = Awaited<ReturnType<typeof createB5aApp>>;
type AppInject = (options: {
  method: string;
  url: string;
  headers?: Record<string, string>;
  payload?: string | Buffer;
}) => Promise<{
  statusCode: number;
  payload: string;
  rawPayload: Buffer;
  headers: Record<string, string | string[] | undefined>;
}>;
type Context = Omit<B5aContext, 'app'> & { app: B5aContext['app'] & { inject: AppInject } };
type SeedEnv = { db: B5aContext['db']; key: B5aContext['key'] };
type UpstreamHandler = (req: IncomingMessage, res: ServerResponse, body: Buffer) => void;
type SetupOptions = {
  handler: UpstreamHandler;
  seed: (env: SeedEnv & { port: number }) => void;
  timeouts?: Record<string, number>;
  clock?: () => number;
};
type AccessRow = {
  status: number;
  detail: string;
  request_id: string;
  variant: string;
  method: string;
};
type SampleRow = {
  response_type: string;
  stream_error: number;
  error_category: string;
  client_status: number;
  is_stream: number;
};
type KeyRow = {
  name: string;
  cooldown_until: string | null;
  failure_count: number;
  last_error_code: string;
};

function requireServices(context: Context): RuntimeServices {
  assert.ok(context.app.services, 'services 未装配');
  return context.app.services as RuntimeServices;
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

function startUpstream(handler: UpstreamHandler) {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    req.on('end', () => handler(req, res, Buffer.concat(chunks)));
  });
  return new Promise<{ server: http.Server; port: number }>((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({ server, port: (server.address() as AddressInfo).port }),
    ),
  );
}

async function setupGateway(t: TestContext, options: SetupOptions) {
  const upstream = await startUpstream(options.handler);
  const loopback = createLoopbackFetch((url, init) => globalThis.fetch(url, init));
  const context = (await createB5aApp({
    fetchImpl: loopback.fetchImpl,
    b5aTimeouts: options.timeouts || {},
    ...(options.clock ? { b5aClock: options.clock } : {}),
    seed: ({ db, key }) => options.seed({ db, key, port: upstream.port }),
  })) as Context;
  t.after(async () => {
    upstream.server.closeAllConnections?.();
    await closeB5a(context);
    await new Promise((resolve) => upstream.server.close(resolve));
  });
  return { context, loopback, port: upstream.port };
}

function enableSampling(context: Context) {
  requireServices(context).b5a.sampling.updateConfig({
    enabled: true,
    ratioPercent: 100,
    maxPerHour: 1000,
    retentionHours: 24,
  });
}

function headerOf(headers: Record<string, string | string[] | undefined>, name: string): string {
  const value = headers[name];
  return Array.isArray(value) ? String(value[0] ?? '') : String(value ?? '');
}

function latestAccessRow(context: B5aContext, requestId: string): AccessRow {
  // 有界队列（W1-2）：查库断言前显式 flush。
  flushAppAccessLogs(context.app);
  const row = context.db
    .prepare('SELECT * FROM access_logs WHERE request_id = ? ORDER BY id DESC LIMIT 1')
    .get(requestId) as AccessRow | undefined;
  assert.ok(row, `缺少访问日志 ${requestId}`);
  return row;
}

async function waitForAccessRow(context: B5aContext, requestId: string) {
  flushAppAccessLogs(context.app);
  for (let attempt = 0; attempt < 80; attempt += 1) {
    const row = context.db
      .prepare('SELECT * FROM access_logs WHERE request_id = ? ORDER BY id DESC LIMIT 1')
      .get(requestId) as AccessRow | undefined;
    if (row) return row;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`访问日志未写入：${requestId}`);
}

function requestIdOf(response: Response) {
  return response.headers.get('x-request-id') || '';
}

async function waitForSample(db: B5aContext['db'], requestId: string) {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    const row = db
      .prepare('SELECT * FROM ai_request_samples WHERE request_id = ?')
      .get(requestId) as SampleRow | undefined;
    if (row) return row;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`采样未写入：${requestId}`);
}

function parseDetail(row: AccessRow) {
  return JSON.parse(row.detail) as Record<string, unknown>;
}

function seedChatResource(db: SeedEnv['db'], key: SeedEnv['key'], port: number) {
  const id = seedAiResource(db, {
    slug: 'c1-chat-res',
    model: 'c1-chat-up',
    mappings: ['c1-chat'],
    protocol: 'openai',
    endpoints: [{ name: 'chat', type: 'openai', path: '/v1/chat/completions', method: 'POST' }],
    baseUrl: `http://127.0.0.1:${port}`,
  } as Parameters<typeof seedAiResource>[1]);
  assert.ok(key);
  seedUpstreamKey(db, key, id, { key: 'sk-c1-chat-secret' });
  seedAiAggregate(db, {
    slug: 'c1-chat-agg',
    token: 'c1-chat-token',
    targets: [
      {
        resourceId: id,
        model: 'c1-chat-up',
        mapping: 'c1-chat',
        type: 'chat',
        priority: 10,
        weight: 10,
      },
    ],
  } as Parameters<typeof seedAiAggregate>[1]);
  return id;
}

function seedEmbedResource(db: SeedEnv['db'], key: SeedEnv['key'], port: number) {
  const id = seedAiResource(db, {
    slug: 'c1-embed-res',
    model: 'c1-embed-up',
    mappings: ['c1-embed'],
    type: 'embedding',
    protocol: 'openai',
    endpoints: [{ name: 'embed', type: 'embeddings', path: '/v1/embeddings', method: 'POST' }],
    baseUrl: `http://127.0.0.1:${port}`,
  } as Parameters<typeof seedAiResource>[1]);
  assert.ok(key);
  seedUpstreamKey(db, key, id, { key: 'sk-c1-embed-secret' });
  seedAiAggregate(db, {
    slug: 'c1-embed-agg',
    token: 'c1-embed-token',
    targets: [
      {
        resourceId: id,
        model: 'c1-embed-up',
        mapping: 'c1-embed',
        type: 'embedding',
        priority: 10,
        weight: 10,
      },
    ],
  } as Parameters<typeof seedAiAggregate>[1]);
  return id;
}

test('C1-A5：非流式响应头后挂起 body 受剩余 deadline 约束，504 固定脱敏且不计费', async (t) => {
  const held: ServerResponse[] = [];
  const env = await setupGateway(t, {
    timeouts: { chat: 120, nonChat: 120 },
    handler: (req, res) => {
      held.push(res);
      if (req.url === '/v1/chat/completions') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.write('{"choices":[{"message":{"content":"HALF-CANARY"');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.write('{"data":[{"embedding":[0.1');
    },
    seed: (seedEnv) => {
      seedChatResource(seedEnv.db, seedEnv.key, seedEnv.port);
      seedEmbedResource(seedEnv.db, seedEnv.key, seedEnv.port);
    },
  });
  const chat = await env.context.app.inject({
    method: 'POST',
    url: '/ai/c1-chat-agg/v1/chat/completions',
    headers: { 'x-api-key': 'c1-chat-token', 'content-type': 'application/json' },
    payload: JSON.stringify({ model: 'c1-chat', messages: [{ role: 'user', content: 'hi' }] }),
  });
  assert.equal(chat.statusCode, 504, chat.payload);
  const chatBody = JSON.parse(chat.payload);
  assert.equal(chatBody.error.message, '上游响应读取超时');
  for (const forbidden of ['127.0.0.1', 'sk-c1-chat-secret', 'HALF-CANARY']) {
    assert.equal(chat.payload.includes(forbidden), false, `chat 泄漏 ${forbidden}`);
  }
  const chatLog = latestAccessRow(env.context, headerOf(chat.headers, 'x-request-id'));
  assert.equal(chatLog.status, 504);
  const chatDetail = parseDetail(chatLog);
  assert.equal((chatDetail.error as { status_code?: number })?.status_code, 504);
  for (const key of ['cost', 'cost_mode', 'cost_unknown', 'cost_unbilled']) {
    assert.equal(Object.hasOwn(chatDetail, key), false, `失败请求不得写 ${key}`);
  }

  const embed = await env.context.app.inject({
    method: 'POST',
    url: '/ai/c1-embed-agg/v1/embeddings',
    headers: { 'x-api-key': 'c1-embed-token', 'content-type': 'application/json' },
    payload: JSON.stringify({ model: 'c1-embed', input: 'hi' }),
  });
  assert.equal(embed.statusCode, 504, embed.payload);
  assert.equal(JSON.parse(embed.payload).error.message, '上游响应读取超时');
  assert.equal(embed.payload.includes('127.0.0.1'), false);
  const counter = env.context.db.prepare('SELECT COUNT(*) AS n FROM ai_usage_counters').get() as {
    n: number;
  };
  assert.equal(Number(counter.n), 0, '超时失败不得写用量/计费计数');
  for (const res of held) res.destroy();
});

test('C1-A5：TTS 响应体挂起受剩余 deadline 约束（不翻倍），504 固定脱敏且 0 计费', async (t) => {
  const env = await setupGateway(t, {
    timeouts: { nonChat: 120 },
    handler: (_req, res) => {
      res.writeHead(200, { 'content-type': 'audio/mpeg' });
      res.write(Buffer.from('ID3-HALF-CANARY'));
    },
    seed: (seedEnv) => {
      assert.ok(seedEnv.key);
      const id = seedAiResource(seedEnv.db, {
        slug: 'c1-tts-hang-res',
        model: 'c1-tts-up',
        mappings: ['c1-tts'],
        type: 'tts',
        protocol: 'openai',
        endpoints: [
          { name: 'tts', type: 'audio-speech', path: '/v1/audio/speech', method: 'POST' },
        ],
        typeConfig: { provider: 'openai' },
        baseUrl: `http://127.0.0.1:${seedEnv.port}`,
      } as Parameters<typeof seedAiResource>[1]);
      seedUpstreamKey(seedEnv.db, seedEnv.key, id, { key: 'sk-c1-tts-secret' });
      seedAiAggregate(seedEnv.db, {
        slug: 'c1-tts-hang-agg',
        token: 'c1-tts-hang-token',
        targets: [
          {
            resourceId: id,
            model: 'c1-tts-up',
            mapping: 'c1-tts',
            type: 'tts',
            priority: 10,
            weight: 10,
          },
        ],
      } as Parameters<typeof seedAiAggregate>[1]);
    },
  });
  const started = Date.now();
  const response = await env.context.app.inject({
    method: 'POST',
    url: '/ai/c1-tts-hang-agg/v1/audio/speech',
    headers: { 'x-api-key': 'c1-tts-hang-token', 'content-type': 'application/json' },
    payload: JSON.stringify({ model: 'c1-tts', input: 'hi', voice: 'alloy' }),
  });
  const elapsed = Date.now() - started;
  assert.equal(response.statusCode, 504, response.payload);
  assert.ok(elapsed < 1000, `TTS 超时不应翻倍：${elapsed}ms`);
  assert.equal(response.payload.includes('127.0.0.1'), false);
  assert.equal(response.payload.includes('sk-c1-tts-secret'), false);
  assert.equal(response.payload.includes('HALF-CANARY'), false);
  const counters = env.context.db.prepare('SELECT COUNT(*) AS n FROM ai_usage_counters').get() as {
    n: number;
  };
  assert.equal(Number(counters.n), 0);
});

function seedCountTokensFixture(seedEnv: SeedEnv & { port: number }) {
  assert.ok(seedEnv.key);
  const resourceId = seedAiResource(seedEnv.db, {
    slug: 'c1-ct-res',
    model: 'claude-ct',
    mappings: ['claude-ct'],
    protocol: 'anthropic',
    endpoints: [{ name: 'messages', type: 'anthropic', path: '/v1/messages', method: 'POST' }],
    baseUrl: `http://127.0.0.1:${seedEnv.port}`,
  } as Parameters<typeof seedAiResource>[1]);
  seedUpstreamKey(seedEnv.db, seedEnv.key, resourceId, {
    key: 'sk-c1-ct-secret',
    name: 'ct-key',
  });
  seedAiAggregate(seedEnv.db, {
    slug: 'c1-ct-agg',
    token: 'c1-ct-token',
    targets: [
      {
        resourceId,
        model: 'claude-ct',
        mapping: 'claude-ct',
        type: 'chat',
        priority: 10,
        weight: 10,
      },
    ],
  } as Parameters<typeof seedAiAggregate>[1]);
}

test('C1-A5：count_tokens 头+body 共享总 deadline，超时回退 200 本地估算并冷却/负缓存', async (t) => {
  const now = Date.parse('2026-12-16T00:00:00.000Z');
  let calls = 0;
  const env = await setupGateway(t, {
    timeouts: { countTokens: 90 },
    clock: () => now,
    handler: (_req, res) => {
      calls += 1;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.write('{"input_tokens":');
    },
    seed: seedCountTokensFixture,
  });
  const request = () =>
    env.context.app.inject({
      method: 'POST',
      url: '/ai/c1-ct-agg/v1/messages/count_tokens',
      headers: { 'x-api-key': 'c1-ct-token', 'content-type': 'application/json' },
      payload: JSON.stringify({ model: 'claude-ct', messages: [{ role: 'user', content: 'hi' }] }),
    });
  const first = await request();
  assert.equal(first.statusCode, 200, first.payload);
  assert.equal(headerOf(first.headers, 'x-subdeck-token-estimate'), '1');
  assert.ok(Number(JSON.parse(first.payload).input_tokens) > 0);
  assert.equal(calls, 1);
  const keyRow = env.context.db
    .prepare('SELECT cooldown_until, failure_count FROM ai_upstream_keys')
    .get() as { cooldown_until: string; failure_count: number };
  assert.equal(Date.parse(keyRow.cooldown_until), now + 15_000);
  assert.equal(Number(keyRow.failure_count), 1);
  const second = await request();
  assert.equal(second.statusCode, 200, second.payload);
  assert.equal(headerOf(second.headers, 'x-subdeck-token-estimate'), '1');
  assert.equal(calls, 1, '负缓存后不再等待超时上游');
  assert.equal(first.payload.includes('sk-c1-ct-secret'), false);
  assert.equal(first.payload.includes('127.0.0.1'), false);
});

type StreamEndpoint = { name: string; type: string; path: string; method: string };

function seedStreamEntry(
  env: SeedEnv,
  port: number,
  slug: string,
  endpoints: StreamEndpoint[],
): number {
  assert.ok(env.key);
  const id = seedAiResource(env.db, {
    slug,
    model: `${slug}-up`,
    mappings: [slug],
    protocol: slug === 'c1-s-msg' ? 'anthropic' : 'openai',
    endpoints,
    baseUrl: `http://127.0.0.1:${port}`,
  } as Parameters<typeof seedAiResource>[1]);
  seedUpstreamKey(env.db, env.key, id, { key: `sk-${slug}` });
  return id;
}

function seedStreamAggregate(db: B5aContext['db'], slug: string, resourceId: number) {
  seedAiAggregate(db, {
    slug: `${slug}-agg`,
    token: `${slug}-token`,
    targets: [
      { resourceId, model: `${slug}-up`, mapping: slug, type: 'chat', priority: 10, weight: 10 },
    ],
  } as Parameters<typeof seedAiAggregate>[1]);
}

async function seedStreamResources(env: SeedEnv, port: number) {
  const chatId = seedStreamEntry(env, port, 'c1-s-chat', [
    { name: 'chat', type: 'openai', path: '/v1/chat/completions', method: 'POST' },
  ]);
  const msgId = seedStreamEntry(env, port, 'c1-s-msg', [
    { name: 'messages', type: 'anthropic', path: '/v1/messages', method: 'POST' },
  ]);
  const respId = seedStreamEntry(env, port, 'c1-s-resp', [
    { name: 'responses', type: 'openai-response', path: '/v1/responses', method: 'POST' },
    {
      name: 'compact',
      type: 'openai-response-compact',
      path: '/v1/responses/compact',
      method: 'POST',
    },
  ]);
  seedStreamAggregate(env.db, 'c1-s-chat', chatId);
  seedStreamAggregate(env.db, 'c1-s-msg', msgId);
  seedStreamAggregate(env.db, 'c1-s-resp', respId);
}

type GatewayEnv = Awaited<ReturnType<typeof setupGateway>>;
type SseIdleCase = {
  path: string;
  token: string;
  model: string;
  body: Record<string, unknown>;
  expect: RegExp;
};

const SSE_IDLE_CASES: SseIdleCase[] = [
  {
    path: '/ai/c1-s-msg-agg/v1/messages',
    token: 'c1-s-msg-token',
    model: 'c1-s-msg',
    body: {
      model: 'c1-s-msg',
      max_tokens: 10,
      stream: true,
      messages: [{ role: 'user', content: 'hi' }],
    },
    expect: /event: error/,
  },
  {
    path: '/ai/c1-s-chat-agg/v1/chat/completions',
    token: 'c1-s-chat-token',
    model: 'c1-s-chat',
    body: { model: 'c1-s-chat', stream: true, messages: [{ role: 'user', content: 'hi' }] },
    expect: /"error":\{"message":"上游流式响应中断"/,
  },
  {
    path: '/ai/c1-s-resp-agg/v1/responses',
    token: 'c1-s-resp-token',
    model: 'c1-s-resp',
    body: { model: 'c1-s-resp', input: 'hi', stream: true },
    expect: /event: error/,
  },
];

function sseIdleHandler(increment: () => void): UpstreamHandler {
  return (req, res) => {
    increment();
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    if (req.url === '/v1/messages') {
      res.write(
        'event: message_start\ndata: {"type":"message_start","message":{"model":"c1-s-msg-up","usage":{"input_tokens":1}}}\n\n',
      );
      return;
    }
    if (req.url === '/v1/chat/completions') {
      res.write('data: {"choices":[{"delta":{"content":"part"},"finish_reason":null}]}\n\n');
      return;
    }
    res.write(
      'event: response.created\ndata: {"type":"response.created","response":{"id":"r1"}}\n\n',
    );
  };
}

async function assertSseIdleCase(env: GatewayEnv, base: string, item: SseIdleCase) {
  const response = await fetch(`${base}${item.path}`, {
    method: 'POST',
    headers: { 'x-api-key': item.token, 'content-type': 'application/json' },
    body: JSON.stringify(item.body),
  });
  const text = await response.text();
  assert.equal(response.status, 200, `${item.path}: ${text}`);
  assert.match(text, item.expect, item.path);
  assert.match(text, /上游流式响应中断/, item.path);
  assert.equal(text.includes('127.0.0.1'), false, '错误帧不得泄漏上游地址');
  assert.equal(text.includes('sk-c1-s'), false, '错误帧不得泄漏上游密钥');
  const requestId = requestIdOf(response);
  assert.ok(requestId, '缺少响应 request-id');
  const log = await waitForAccessRow(env.context, requestId);
  const detail = parseDetail(log);
  assert.equal(detail.stream_error, true, `${item.path} detail.stream_error`);
  for (const key of ['cost', 'cost_mode', 'cost_unknown', 'cost_unbilled']) {
    assert.equal(Object.hasOwn(detail, key), false, `${item.path} 不得写 ${key}`);
  }
  const sample = await waitForSample(env.context.db, requestId);
  assert.equal(sample.stream_error, 1, `${item.path} sample.stream_error`);
  assert.equal(sample.error_category, 'stream_mid_error', `${item.path} sample.error_category`);
}

test('C1-A5：SSE 流 idle 超时输出协议脱敏错误帧、stream_error/采样标记，且不故障转移', async (t) => {
  let calls = 0;
  const env = await setupGateway(t, {
    timeouts: { streamIdle: 70, chat: 2000 },
    handler: sseIdleHandler(() => {
      calls += 1;
    }),
    seed: (seedEnv) => seedStreamResources(seedEnv, seedEnv.port),
  });
  enableSampling(env.context);
  const base = await env.context.listen();
  for (const item of SSE_IDLE_CASES) {
    await assertSseIdleCase(env, base, item);
  }
  assert.equal(calls, 3, '流开始后不得故障转移或重试上游');
  const counters = env.context.db.prepare('SELECT COUNT(*) AS n FROM ai_usage_counters').get() as {
    n: number;
  };
  assert.equal(Number(counters.n), 0, '流式错误不得写计费/用量计数');
});

test('C1-A5：持续流动的长流（总时长超过请求超时）成功，不误判 stream_error', async (t) => {
  const env = await setupGateway(t, {
    timeouts: { streamIdle: 120, chat: 60 },
    handler: (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      let index = 0;
      const timer = setInterval(() => {
        index += 1;
        res.write(`data: {"choices":[{"delta":{"content":"c${index}"},"finish_reason":null}]}\n\n`);
        if (index >= 8) {
          clearInterval(timer);
          res.write('data: [DONE]\n\n');
          res.end();
        }
      }, 25);
      res.on('close', () => clearInterval(timer));
    },
    seed: (seedEnv) => seedStreamResources(seedEnv, seedEnv.port),
  });
  const base = await env.context.listen();
  const started = Date.now();
  const response = await fetch(`${base}/ai/c1-s-chat-agg/v1/chat/completions`, {
    method: 'POST',
    headers: { 'x-api-key': 'c1-s-chat-token', 'content-type': 'application/json' },
    body: JSON.stringify({
      model: 'c1-s-chat',
      stream: true,
      messages: [{ role: 'user', content: 'hi' }],
    }),
  });
  const text = await response.text();
  assert.equal(response.status, 200, text);
  assert.ok(Date.now() - started >= 150, '总时长应超过 chat 超时阈值');
  assert.match(text, /c8/);
  assert.match(text, /\[DONE\]/);
  const log = await waitForAccessRow(env.context, requestIdOf(response));
  assert.equal(parseDetail(log).stream_error, undefined);
});

function seedVideoResource(env: SeedEnv, port: number) {
  assert.ok(env.key);
  const id = seedAiResource(env.db, {
    slug: 'c1-video-res',
    model: 'c1-video-up',
    mappings: ['c1-video'],
    type: 'video',
    protocol: 'openai',
    endpoints: [{ name: 'video', type: 'openai-video', path: '/v1/videos', method: 'POST' }],
    baseUrl: `http://127.0.0.1:${port}`,
  } as Parameters<typeof seedAiResource>[1]);
  seedUpstreamKey(env.db, env.key, id, { key: 'sk-c1-video' });
  seedAiAggregate(env.db, {
    slug: 'c1-video-agg',
    token: 'c1-video-token',
    targets: [
      {
        resourceId: id,
        model: 'c1-video-up',
        mapping: 'c1-video',
        type: 'video',
        priority: 10,
        weight: 10,
      },
    ],
  } as Parameters<typeof seedAiAggregate>[1]);
}

function videoContentOutcome(port: number, videoToken: string) {
  return new Promise<string>((resolve) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: `/ai/c1-video-agg/v1/videos/${encodeURIComponent(videoToken)}/content`,
        method: 'GET',
        headers: { 'x-api-key': 'c1-video-token' },
      },
      (res) => {
        res.on('data', () => {});
        res.on('end', () => resolve(res.complete ? 'ended' : 'aborted'));
        res.on('aborted', () => resolve('aborted'));
        res.on('error', () => resolve('error'));
      },
    );
    req.on('error', () => resolve('error'));
    req.end();
  });
}

test('C1-A5：二进制视频内容流 idle 超时关闭连接并记 stream_error，不作为成功完成', async (t) => {
  const env = await setupGateway(t, {
    timeouts: { streamIdle: 70, nonChat: 5000 },
    handler: (req, res) => {
      if (req.url === '/v1/videos') {
        sendJson(res, 200, { id: 'up-video-b', status: 'succeeded', seconds: 2 });
        return;
      }
      res.writeHead(200, { 'content-type': 'video/mp4' });
      res.write(Buffer.from('PARTIAL-VIDEO-CANARY'));
    },
    seed: (seedEnv) => seedVideoResource(seedEnv, seedEnv.port),
  });
  const created = await env.context.app.inject({
    method: 'POST',
    url: '/ai/c1-video-agg/v1/videos',
    headers: { 'x-api-key': 'c1-video-token', 'content-type': 'application/json' },
    payload: JSON.stringify({ model: 'c1-video', prompt: 'x', seconds: 2 }),
  });
  assert.equal(created.statusCode, 200, created.payload);
  const videoToken = JSON.parse(created.payload).id as string;
  const base = await env.context.listen();
  const outcome = await videoContentOutcome(Number(new URL(base).port), videoToken);
  assert.notEqual(outcome, 'ended', 'idle 超时不得正常结束');
  await new Promise((resolve) => setTimeout(resolve, 80));
  flushAppAccessLogs(env.context.app);
  const row = env.context.db
    .prepare("SELECT * FROM access_logs WHERE slug = 'c1-video-agg' ORDER BY id DESC LIMIT 1")
    .get() as AccessRow | undefined;
  assert.ok(row);
  assert.equal(parseDetail(row).stream_error, true);
  assert.notEqual(row.status, 200);
});

async function seedResponsesResource(
  env: { db: B5aContext['db']; key: B5aContext['key'] },
  port: number,
) {
  assert.ok(env.key);
  const id = seedAiResource(env.db, {
    slug: 'c1-r-res',
    model: 'c1-r-up',
    mappings: ['c1-r-model'],
    protocol: 'openai',
    endpoints: [
      { name: 'responses', type: 'openai-response', path: '/v1/responses', method: 'POST' },
      {
        name: 'compact',
        type: 'openai-response-compact',
        path: '/v1/responses/compact',
        method: 'POST',
      },
    ],
    baseUrl: `http://127.0.0.1:${port}`,
  } as Parameters<typeof seedAiResource>[1]);
  seedUpstreamKey(env.db, env.key, id, { key: 'sk-c1-r-secret' });
  seedAiAggregate(env.db, {
    slug: 'c1-r-agg',
    token: 'c1-r-token',
    targets: [
      {
        resourceId: id,
        model: 'c1-r-up',
        mapping: 'c1-r-model',
        type: 'chat',
        priority: 10,
        weight: 10,
      },
    ],
  } as Parameters<typeof seedAiAggregate>[1]);
  return id;
}

const RESPONSES_SSE_CASES: Array<[string, string]> = [
  [
    'error-event',
    'event: error\ndata: {"type":"error","error":{"message":"CANARY sk-c1-r-secret http://127.0.0.1/x"}}\n\n',
  ],
  [
    'response-failed',
    'event: response.failed\ndata: {"type":"response.failed","response":{"id":"r1","status":"failed","error":{"message":"CANARY-BODY"}}}\n\n',
  ],
  [
    'response-incomplete',
    'event: response.incomplete\ndata: {"type":"response.incomplete","response":{"id":"r1","status":"incomplete"}}\n\n',
  ],
  [
    'early-eof',
    'event: response.created\ndata: {"type":"response.created","response":{"id":"r1","status":"in_progress"}}\n\n',
  ],
];

type ResponsesResult = { response: Response; text: string };

async function postResponses(base: string, path: string, stream: boolean) {
  const response = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'x-api-key': 'c1-r-token', 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'c1-r-model', input: 'hi', stream }),
  });
  return { response, text: await response.text() };
}

async function assertResponsesNormal(env: GatewayEnv, result: ResponsesResult) {
  assert.equal(result.response.status, 200, result.text);
  assert.match(result.text, /response\.completed/);
  const requestId = requestIdOf(result.response);
  const log = await waitForAccessRow(env.context, requestId);
  assert.equal(parseDetail(log).stream_error, undefined);
  const sample = await waitForSample(env.context.db, requestId);
  assert.equal(Number(sample.stream_error), 0);
  assert.equal(sample.error_category, 'none');
  assert.equal(sample.response_type, 'sse');
}

async function assertResponsesFailure(env: GatewayEnv, result: ResponsesResult, name: string) {
  assert.equal(result.response.status, 200, `${name}: ${result.text}`);
  assert.match(result.text, /event: error/, name);
  assert.match(result.text, /上游流式响应中断/, name);
  for (const canary of ['CANARY', 'sk-c1-r-secret', '127.0.0.1']) {
    assert.equal(result.text.includes(canary), false, `${name} 泄漏 ${canary}`);
  }
  const requestId = requestIdOf(result.response);
  assert.ok(requestId, `${name} 缺少 request-id`);
  const log = await waitForAccessRow(env.context, requestId);
  const detail = parseDetail(log);
  assert.equal(detail.stream_error, true, `${name} stream_error`);
  assert.equal(log.status, 200);
  for (const key of ['cost', 'cost_mode', 'cost_unknown', 'cost_unbilled']) {
    assert.equal(Object.hasOwn(detail, key), false, `${name} 不得写 ${key}`);
  }
  const sample = await waitForSample(env.context.db, requestId);
  assert.equal(Number(sample.stream_error), 1, `${name} sample.stream_error`);
  assert.equal(sample.error_category, 'stream_mid_error', `${name} sample.error_category`);
}

test('C1-A10：Responses/Compact 流式 error/response.failed/incomplete/提前断流标 stream_error 并失败统计', async (t) => {
  let mode = 'normal';
  const env = await setupGateway(t, {
    timeouts: { streamIdle: 2000 },
    handler: (req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      if (mode === 'normal') {
        res.end(
          [
            'event: response.created',
            'data: {"type":"response.created","response":{"id":"r1","model":"c1-r-up"}}',
            '',
            'event: response.completed',
            'data: {"type":"response.completed","response":{"id":"r1","status":"completed","model":"c1-r-up","usage":{"input_tokens":7,"output_tokens":2}}}',
            '',
          ].join('\n'),
        );
        return;
      }
      const text = RESPONSES_SSE_CASES.find(([name]) => name === mode)?.[1] ?? '';
      res.end(text);
      void req;
    },
    seed: (seedEnv) => {
      seedResponsesResource(seedEnv, seedEnv.port);
    },
  });
  enableSampling(env.context);
  const base = await env.context.listen();
  await assertResponsesNormal(env, await postResponses(base, '/ai/c1-r-agg/v1/responses', true));
  env.context.db.exec('DELETE FROM ai_usage_counters');
  for (const [name] of RESPONSES_SSE_CASES) {
    mode = name;
    const path =
      name === 'early-eof' ? '/ai/c1-r-agg/v1/responses/compact' : '/ai/c1-r-agg/v1/responses';
    await assertResponsesFailure(env, await postResponses(base, path, true), name);
  }
  const counters = env.context.db.prepare('SELECT COUNT(*) AS n FROM ai_usage_counters').get() as {
    n: number;
  };
  assert.equal(Number(counters.n), 0, 'stream_error 不得计入计费/单位用量');
  const billable = env.context.db
    .prepare(`SELECT ${AI_BILLABLE_REQUESTS_EXPR} AS n FROM access_logs`)
    .get() as { n: number };
  const unitRequests = env.context.db
    .prepare(`SELECT ${AI_UNIT_REQUESTS_EXPR} AS n FROM access_logs`)
    .get() as { n: number };
  assert.equal(Number(billable.n), 1, '仅正常流计入计费请求数');
  assert.equal(Number(unitRequests.n), 0);
});

function seedCountTokensWorld(
  db: SeedEnv['db'],
  key: SeedEnv['key'],
  port: number,
  options: {
    budget?: Record<string, unknown> | null;
    keys?: Array<{
      key: string;
      name: string;
      sort: number;
      enabled?: boolean;
      cooldownUntil?: string | null;
    }>;
    auth?: string;
  } = {},
) {
  assert.ok(key);
  const resourceId = seedAiResource(db, {
    slug: 'c1-ct-world-res',
    model: 'claude-ct',
    mappings: ['claude-ct'],
    protocol: 'anthropic',
    endpoints: [{ name: 'messages', type: 'anthropic', path: '/v1/messages', method: 'POST' }],
    baseUrl: `http://127.0.0.1:${port}`,
  } as Parameters<typeof seedAiResource>[1]);
  if (options.auth === 'none') {
    db.prepare('UPDATE resources SET ai_auth = ? WHERE id = ?').run('none', resourceId);
  } else {
    for (const item of options.keys || [{ key: 'sk-ct-1', name: 'k1', sort: 0 }]) {
      seedUpstreamKey(db, key, resourceId, item);
    }
  }
  const aggregateId = seedAiAggregate(db, {
    slug: 'c1-ct-world-agg',
    token: 'c1-ct-world-token',
    budget: options.budget ?? null,
    targets: [
      {
        resourceId,
        model: 'claude-ct',
        mapping: 'claude-ct',
        type: 'chat',
        priority: 10,
        weight: 10,
      },
    ],
  } as Parameters<typeof seedAiAggregate>[1]);
  return { resourceId, aggregateId };
}

function postCountTokens(env: GatewayEnv, slug: string, token: string, model: string) {
  return env.context.app.inject({
    method: 'POST',
    url: `/ai/${slug}/v1/messages/count_tokens`,
    headers: { 'x-api-key': token, 'content-type': 'application/json' },
    payload: JSON.stringify({ model, messages: [{ role: 'user', content: 'hello' }] }),
  });
}

function aggregateConfigOf(env: GatewayEnv, slug: string) {
  const row = env.context.db
    .prepare('SELECT id, config FROM aggregates WHERE slug = ?')
    .get(slug) as { id: number; config: string } | undefined;
  assert.ok(row, `缺少聚合 ${slug}`);
  return {
    id: row.id,
    config: JSON.parse(row.config) as { mode: string; targets: unknown[]; budget?: unknown },
  };
}

const BUDGET_PRESET = {
  enabled: true,
  dailyTokens: 1,
  monthlyTokens: null,
  dailyCost: null,
  monthlyCost: null,
  softPercent: 80,
  hardAction: 'reject',
};

async function setupBudgetGateway(t: TestContext, budget: Record<string, unknown>) {
  const now = Date.parse('2026-12-16T00:00:00.000Z');
  let calls = 0;
  const env = await setupGateway(t, {
    clock: () => now,
    handler: (_req, res) => {
      calls += 1;
      sendJson(res, 200, { input_tokens: 42 });
    },
    seed: (seedEnv) => {
      const { aggregateId } = seedCountTokensWorld(seedEnv.db, seedEnv.key, seedEnv.port, {
        budget,
      });
      const periodKey = budgetPeriodRange('day', now).key;
      seedEnv.db
        .prepare(
          `INSERT INTO ai_usage_counters
             (scope_type, scope_id, period_type, period_key, tokens_in, tokens_out,
              requests, billable_requests, cost, cost_unknown, updated_at)
           VALUES ('aggregate', ?, 'day', ?, 10, 0, 1, 1, 0, 0, ?)`,
        )
        .run(aggregateId, periodKey, new Date(now).toISOString());
    },
  });
  const request = () => postCountTokens(env, 'c1-ct-world-agg', 'c1-ct-world-token', 'claude-ct');
  return { env, request, calls: () => calls };
}

function assertBudgetBlocked(
  payload: string,
  headers: Record<string, string | string[] | undefined>,
) {
  const body = JSON.parse(payload);
  assert.equal(body.type, 'error');
  assert.equal(body.error.code, 'ai_budget_exceeded');
  assert.equal(body.error.type, 'rate_limit_error');
  assert.ok(Number(headerOf(headers, 'retry-after')) >= 1);
  assert.equal(headerOf(headers, 'x-subdeck-token-estimate'), '');
}

test('C1-A9：count_tokens 统一预算预检 reject 429 且不触达上游/不写计数', async (t) => {
  const { env, request, calls } = await setupBudgetGateway(t, BUDGET_PRESET);
  const blocked = await request();
  assert.equal(blocked.statusCode, 429, blocked.payload);
  assertBudgetBlocked(blocked.payload, blocked.headers);
  assert.equal(calls(), 0, '硬限额不得触达上游');
  const counter = env.context.db
    .prepare("SELECT tokens_in, requests FROM ai_usage_counters WHERE scope_type = 'aggregate'")
    .get() as { tokens_in: number; requests: number };
  assert.equal(Number(counter.tokens_in), 10);
  assert.equal(Number(counter.requests), 1);
});

test('C1-A9：count_tokens 预算 warn 与关闭开关放行', async (t) => {
  const { env, request, calls } = await setupBudgetGateway(t, BUDGET_PRESET);
  const { id, config } = aggregateConfigOf(env, 'c1-ct-world-agg');
  env.context.db
    .prepare('UPDATE aggregates SET config = ? WHERE id = ?')
    .run(JSON.stringify({ ...config, budget: { ...BUDGET_PRESET, hardAction: 'warn' } }), id);
  const warned = await request();
  assert.equal(warned.statusCode, 200, warned.payload);
  assert.deepEqual(JSON.parse(warned.payload), { input_tokens: 42 });
  assert.equal(calls(), 1);

  env.context.db
    .prepare('UPDATE aggregates SET config = ? WHERE id = ?')
    .run(JSON.stringify({ ...config, budget: BUDGET_PRESET }), id);
  env.context.db
    .prepare('INSERT INTO settings (key, value) VALUES (?, ?)')
    .run('ai_budget_enforcement', '0');
  const disabled = await request();
  assert.equal(disabled.statusCode, 200, disabled.payload);
  assert.deepEqual(JSON.parse(disabled.payload), { input_tokens: 42 });
  assert.equal(calls(), 2);
});

test('C1-A9：count_tokens 多密钥顺序切换/冷却共享/最多 3 把/全失败回退估算', async (t) => {
  const now = Date.parse('2026-12-16T00:00:00.000Z');
  const seen: string[] = [];
  let failMode = true;
  const env = await setupGateway(t, {
    clock: () => now,
    handler: (req, res) => {
      const apiKey = String(req.headers['x-api-key'] ?? '');
      seen.push(apiKey);
      const index = Number(apiKey.replace('sk-ct-', ''));
      if (!failMode) return sendJson(res, 200, { input_tokens: 9 });
      if (index === 0) return sendJson(res, 401, { error: { message: 'CANARY bad key' } });
      if (index === 1) return sendJson(res, 429, { error: { message: 'rate' } });
      if (index === 2) return sendJson(res, 503, { error: { message: 'down' } });
      return sendJson(res, 200, { input_tokens: 99 });
    },
    seed: (seedEnv) => {
      seedCountTokensWorld(seedEnv.db, seedEnv.key, seedEnv.port, {
        keys: [
          { key: 'sk-ct-0', name: 'k0', sort: 0 },
          { key: 'sk-ct-1', name: 'k1', sort: 1 },
          { key: 'sk-ct-2', name: 'k2', sort: 2 },
          { key: 'sk-ct-3', name: 'k3', sort: 3 },
        ],
      });
    },
  });
  const request = () => postCountTokens(env, 'c1-ct-world-agg', 'c1-ct-world-token', 'claude-ct');
  const failed = await request();
  assert.equal(failed.statusCode, 200, failed.payload);
  assert.equal(headerOf(failed.headers, 'x-subdeck-token-estimate'), '1');
  assert.ok(Number(JSON.parse(failed.payload).input_tokens) > 0);
  assert.deepEqual(seen, ['sk-ct-0', 'sk-ct-1', 'sk-ct-2'], '按顺序最多尝试 3 把，不碰第 4 把');
  assert.equal(failed.payload.includes('sk-ct-'), false);
  assert.equal(failed.payload.includes('CANARY'), false);
  const keys = env.context.db
    .prepare(
      'SELECT name, cooldown_until, failure_count, last_error_code FROM ai_upstream_keys ORDER BY sort',
    )
    .all() as KeyRow[];
  assert.equal(Date.parse(keys[0].cooldown_until || ''), now + 300_000);
  assert.equal(keys[0].failure_count, 1);
  assert.equal(keys[0].last_error_code, '401');
  assert.equal(Date.parse(keys[1].cooldown_until || ''), now + 30_000);
  assert.equal(Date.parse(keys[2].cooldown_until || ''), now + 15_000);
  assert.equal(keys[3].cooldown_until, null);

  failMode = false;
  seen.length = 0;
  const recovered = await request();
  assert.equal(recovered.statusCode, 200, recovered.payload);
  assert.deepEqual(JSON.parse(recovered.payload), { input_tokens: 9 });
  assert.deepEqual(seen, ['sk-ct-3'], '冷却中的前 3 把被跳过');
});

function seedTimeoutCountTokensWorld(env: SeedEnv & { port: number }, now: number) {
  const { resourceId } = seedCountTokensWorld(env.db, env.key, env.port, {
    keys: [
      { key: 'sk-ct-0', name: 'k0', sort: 0 },
      {
        key: 'sk-ct-1',
        name: 'k1',
        sort: 1,
        cooldownUntil: new Date(now + 60_000).toISOString(),
      },
      { key: 'sk-ct-2', name: 'k2', sort: 2, enabled: false },
      { key: 'sk-ct-3', name: 'k3', sort: 3 },
    ],
  });
  void resourceId;
  const noneId = seedAiResource(env.db, {
    slug: 'c1-ct-none-res',
    model: 'claude-none',
    mappings: ['claude-none'],
    protocol: 'anthropic',
    endpoints: [{ name: 'messages', type: 'anthropic', path: '/v1/messages', method: 'POST' }],
    baseUrl: `http://127.0.0.1:${env.port}`,
  } as Parameters<typeof seedAiResource>[1]);
  env.db.prepare('UPDATE resources SET ai_auth = ? WHERE id = ?').run('none', noneId);
  seedAiAggregate(env.db, {
    slug: 'c1-ct-none-agg',
    token: 'c1-ct-none-token',
    targets: [
      {
        resourceId: noneId,
        model: 'claude-none',
        mapping: 'claude-none',
        type: 'chat',
        priority: 10,
        weight: 10,
      },
    ],
  } as Parameters<typeof seedAiAggregate>[1]);
}

test('C1-A9：count_tokens 超时冷却 15s 并切换下一把；停用/冷却密钥跳过；auth=none 不发鉴权头', async (t) => {
  const now = Date.parse('2026-12-16T00:00:00.000Z');
  const seen: string[] = [];
  let mode = 'timeout';
  const env = await setupGateway(t, {
    clock: () => now,
    timeouts: { countTokens: 90 },
    handler: (req, res) => {
      const apiKey = String(req.headers['x-api-key'] ?? '');
      seen.push(apiKey);
      if (mode === 'none') {
        assert.equal(req.headers.authorization, undefined);
        assert.equal(req.headers['x-api-key'], undefined);
        return sendJson(res, 200, { input_tokens: 5 });
      }
      if (apiKey === 'sk-ct-0') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.write('{"input_tokens":');
        return;
      }
      sendJson(res, 200, { input_tokens: 8 });
    },
    seed: (seedEnv) => seedTimeoutCountTokensWorld(seedEnv, now),
  });
  const response = await postCountTokens(env, 'c1-ct-world-agg', 'c1-ct-world-token', 'claude-ct');
  assert.equal(response.statusCode, 200, response.payload);
  assert.deepEqual(JSON.parse(response.payload), { input_tokens: 8 });
  assert.deepEqual(seen, ['sk-ct-0', 'sk-ct-3'], '超时切换下一可用密钥，跳过冷却与停用');
  const keys = env.context.db
    .prepare(
      'SELECT name, cooldown_until, failure_count FROM ai_upstream_keys WHERE resource_id = 1 ORDER BY sort',
    )
    .all() as Array<{ name: string; cooldown_until: string | null; failure_count: number }>;
  assert.equal(Date.parse(keys[0].cooldown_until || ''), now + 15_000);
  assert.equal(keys[3].cooldown_until, null);
  mode = 'none';
  seen.length = 0;
  const none = await postCountTokens(env, 'c1-ct-none-agg', 'c1-ct-none-token', 'claude-none');
  assert.equal(none.statusCode, 200, none.payload);
  assert.deepEqual(JSON.parse(none.payload), { input_tokens: 5 });
  assert.deepEqual(seen, [''], 'auth=none 不携带密钥头');
});

function expressionRow(
  models: Array<Record<string, unknown>>,
): ReturnType<typeof aiModelRows>[number] {
  const ai = { modelType: 'chat', models } as Parameters<typeof aiModelRows>[0];
  const rows = aiModelRows(ai);
  assert.ok(rows[0]);
  return rows[0];
}

function pricingExpression(expression: string, unit: string, unitSize = 1) {
  return {
    configured: true,
    mode: 'expression',
    expression,
    unit,
    unitSize,
    unitPrice: 0,
    input: 0,
    output: 0,
    cacheWrite: 0,
    cacheRead: 0,
    request: 0,
    multiplier: 1,
  };
}

const EXPRESSION_CASES = [
  {
    type: 'tts',
    unit: 'characters',
    expression: 'units * 0.01',
    usage: { units: { characters: 120, requests: 1 } },
    expected: 1.2,
  },
  {
    type: 'asr',
    unit: 'audio_seconds',
    expression: 'units * 0.5',
    usage: { units: { audio_seconds: 12.5, requests: 1 } },
    expected: 6.25,
  },
  {
    type: 'image',
    unit: 'images',
    expression: 'units * 0.2',
    usage: { units: { images: 3, requests: 1 } },
    expected: 0.6,
  },
  {
    type: 'video',
    unit: 'video_seconds',
    expression: 'units * 0.1',
    usage: { units: { video_seconds: 4, requests: 1 } },
    expected: 0.4,
  },
  {
    type: 'embedding',
    unit: 'tokens',
    expression: 'units * 0.000001',
    usage: { units: { tokens: 500, requests: 1 } },
    expected: 0.0005,
  },
  {
    type: 'rerank',
    unit: 'requests',
    expression: 'units * 0.05 + requests * 0.02',
    usage: { units: { requests: 1 } },
    expected: 0.07,
  },
];

function estimateExpression(
  type: string,
  unit: string,
  expression: string,
  usage: Record<string, unknown>,
  protocol = 'openai',
  path = '/v1/test',
) {
  const row = expressionRow([
    {
      model: `m-${type}`,
      mappings: [`m-${type}`],
      type,
      enabled: true,
      endpoints: [],
      pricing: pricingExpression(expression, unit),
    },
  ]);
  const estimate = estimateRequestCost({
    resource: { ai: { modelType: type } },
    row,
    usage,
    createdAt: '2026-12-16T00:00:00.000Z',
    protocol,
    path,
  });
  return { row, estimate };
}

test('C1-A20：非对话表达式计费 units 取命中行换算前用量', () => {
  for (const item of EXPRESSION_CASES) {
    const { row, estimate } = estimateExpression(item.type, item.unit, item.expression, item.usage);
    assert.equal(row.effectivePricing.configured, true);
    assert.equal(estimate.mode, 'expression', item.type);
    assert.equal(estimate.cost, item.expected, item.type);
    assert.equal(estimate.costUnknown, false, item.type);
  }
});

test('C1-A20：表达式 tokens 缺失回退输入+输出，对话模型新变量保持 0', () => {
  const tokenFallback = estimateExpression(
    'embedding',
    'tokens',
    'units * 0.000001',
    { inputTokens: 200, outputTokens: 50, units: { requests: 1 } },
    'opensearch',
    '/v1/embeddings',
  ).estimate;
  assert.equal(tokenFallback.cost, 0.00025, 'tokens 缺失时回退计费输入+输出');

  const chat = estimateExpression(
    'chat',
    'tokens',
    'units * 100 + requests * 5 + p * 1',
    {
      inputTokens: 1_000_000,
      outputTokens: 0,
      units: { characters: 99, audio_seconds: 9, images: 9, video_seconds: 9, requests: 9 },
    },
    'anthropic',
    '/v1/messages',
  ).estimate;
  assert.equal(chat.cost, 1, '对话模型新变量保持 0，仅旧变量 p 生效');
});

test('C1-A20：表达式 TTS 计费与单位预算未知判断', () => {
  const tts = estimateExpression(
    'tts',
    'characters',
    'units * 0.01',
    { units: { characters: 1, requests: 1 } },
    'openai',
    '/v1/audio/speech',
  );
  assert.equal(tts.estimate.cost, 0.01);
  assert.equal(nonChatCostUnknown({ ai: { modelType: 'tts' } }, 'characters', 0, tts.row), true);
  assert.equal(nonChatCostUnknown({ ai: { modelType: 'tts' } }, 'characters', 2, tts.row), false);
  const requestRow = estimateExpression('video', 'requests', 'units * 0.1', {
    units: { requests: 1 },
  }).row;
  assert.equal(
    nonChatCostUnknown({ ai: { modelType: 'video' } }, 'video_seconds', 0, requestRow),
    false,
  );
});

function seedCostTtsFixture(seedEnv: SeedEnv & { port: number }) {
  assert.ok(seedEnv.key);
  const id = seedAiResource(seedEnv.db, {
    slug: 'c1-cost-tts',
    model: 'c1-cost-tts-up',
    mappings: ['c1-cost-tts'],
    type: 'tts',
    protocol: 'openai',
    endpoints: [{ name: 'tts', type: 'audio-speech', path: '/v1/audio/speech', method: 'POST' }],
    typeConfig: { provider: 'openai' },
    pricing: pricingExpression('units * 0.01 + requests * 0.5', 'characters', 1),
    baseUrl: `http://127.0.0.1:${seedEnv.port}`,
  } as Parameters<typeof seedAiResource>[1]);
  seedUpstreamKey(seedEnv.db, seedEnv.key, id, { key: 'sk-c1-cost' });
  seedAiAggregate(seedEnv.db, {
    slug: 'c1-cost-agg',
    token: 'c1-cost-token',
    targets: [
      {
        resourceId: id,
        model: 'c1-cost-tts-up',
        mapping: 'c1-cost-tts',
        type: 'tts',
        priority: 10,
        weight: 10,
      },
    ],
  } as Parameters<typeof seedAiAggregate>[1]);
}

test('C1-A20：回环 HTTP TTS 表达式计费 units 定格到访问日志与计数表', async (t) => {
  const audio = Buffer.from('ID3-C1-A20-AUDIO');
  const env = await setupGateway(t, {
    handler: (_req, res) => {
      res.writeHead(200, { 'content-type': 'audio/mpeg', 'content-length': audio.length });
      res.end(audio);
    },
    seed: seedCostTtsFixture,
  });
  const response = await env.context.app.inject({
    method: 'POST',
    url: '/ai/c1-cost-agg/v1/audio/speech',
    headers: { 'x-api-key': 'c1-cost-token', 'content-type': 'application/json' },
    payload: JSON.stringify({ model: 'c1-cost-tts', input: 'hello', voice: 'alloy' }),
  });
  assert.equal(response.statusCode, 200, response.payload);
  assert.deepEqual(response.rawPayload, audio);
  const log = latestAccessRow(env.context, headerOf(response.headers, 'x-request-id'));
  const detail = parseDetail(log);
  assert.equal(detail.cost_mode, 'expression');
  const units = detail.units as { characters?: number; requests?: number };
  const characters = Number(units?.characters ?? 0);
  assert.ok(characters > 0);
  assert.equal(detail.cost, Math.round((characters * 0.01 + 0.5) * 1_000_000) / 1_000_000);
  const counter = env.context.db
    .prepare(
      "SELECT characters, cost FROM ai_usage_counters WHERE scope_type = 'aggregate' AND period_type = 'day'",
    )
    .get() as { characters: number; cost: number };
  assert.equal(Number(counter.characters), characters);
  assert.equal(counter.cost, detail.cost);
});

type SamplingResourceSpec = {
  slug: string;
  model: string;
  mapping: string;
  key: string;
  type: string;
  endpoint: { name: string; type: string; path: string; method: string };
  typeConfig?: Record<string, unknown>;
};

const SAMPLING_RESOURCES: SamplingResourceSpec[] = [
  {
    slug: 'c1-26-chat-res',
    model: 'c1-26-chat-up',
    mapping: 'c1-26-chat',
    key: 'sk-26-chat',
    type: 'chat',
    endpoint: { name: 'chat', type: 'openai', path: '/v1/chat/completions', method: 'POST' },
  },
  {
    slug: 'c1-26-resp-res',
    model: 'c1-26-resp-up',
    mapping: 'c1-26-resp',
    key: 'sk-26-resp',
    type: 'chat',
    endpoint: { name: 'responses', type: 'openai-response', path: '/v1/responses', method: 'POST' },
  },
  {
    slug: 'c1-26-asr-res',
    model: 'c1-26-asr-up',
    mapping: 'c1-26-asr',
    key: 'sk-26-asr',
    type: 'asr',
    endpoint: {
      name: 'asr',
      type: 'audio-transcription',
      path: '/v1/audio/transcriptions',
      method: 'POST',
    },
  },
  {
    slug: 'c1-26-image-res',
    model: 'c1-26-image-up',
    mapping: 'c1-26-image',
    key: 'sk-26-image',
    type: 'image',
    endpoint: {
      name: 'image',
      type: 'image-generation',
      path: '/v1/images/generations',
      method: 'POST',
    },
  },
  {
    slug: 'c1-26-video-res',
    model: 'c1-26-video-up',
    mapping: 'c1-26-video',
    key: 'sk-26-video',
    type: 'video',
    endpoint: { name: 'video', type: 'openai-video', path: '/v1/videos', method: 'POST' },
  },
  {
    slug: 'c1-26-tts-res',
    model: 'c1-26-tts-up',
    mapping: 'c1-26-tts',
    key: 'sk-26-tts',
    type: 'tts',
    endpoint: { name: 'tts', type: 'audio-speech', path: '/v1/audio/speech', method: 'POST' },
    typeConfig: { provider: 'openai' },
  },
];

function seedSamplingResource(env: SeedEnv, port: number, spec: SamplingResourceSpec) {
  assert.ok(env.key);
  const id = seedAiResource(env.db, {
    slug: spec.slug,
    model: spec.model,
    mappings: [spec.mapping],
    type: spec.type,
    protocol: 'openai',
    endpoints: [spec.endpoint],
    ...(spec.typeConfig ? { typeConfig: spec.typeConfig } : {}),
    baseUrl: `http://127.0.0.1:${port}`,
  } as Parameters<typeof seedAiResource>[1]);
  seedUpstreamKey(env.db, env.key, id, { key: spec.key });
  return id;
}

function seedSamplingResources(env: SeedEnv, port: number) {
  assert.ok(env.key);
  const targets = SAMPLING_RESOURCES.map((spec) => ({
    resourceId: seedSamplingResource(env, port, spec),
    model: spec.model,
    type: spec.type,
    priority: 10,
    weight: 10,
  }));
  seedAiAggregate(env.db, {
    slug: 'c1-26-agg',
    token: 'c1-26-token',
    targets,
  } as Parameters<typeof seedAiAggregate>[1]);
}

function samplingMultipart(boundary: string) {
  return Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="model"\r\n\r\nc1-26-asr\r\n` +
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.wav"\r\nContent-Type: audio/wav\r\n\r\n`,
    ),
    Buffer.from('RIFF-26'),
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
}

type SamplingModes = { tts: 'audio' | 'error'; chat: 'json' | 'sse' };

function samplingUpstreamHandler(modes: SamplingModes): UpstreamHandler {
  return (req, res) => {
    if (req.url === '/v1/chat/completions') {
      if (modes.chat === 'sse') {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(
          'data: {"choices":[{"delta":{"content":"hi"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
        );
        return;
      }
      sendJson(res, 200, {
        id: 'chat',
        object: 'chat.completion',
        choices: [
          { index: 0, message: { role: 'assistant', content: 'hi' }, finish_reason: 'stop' },
        ],
        usage: { prompt_tokens: 1, completion_tokens: 1 },
      });
      return;
    }
    if (req.url === '/v1/responses') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(
        'event: response.completed\ndata: {"type":"response.completed","response":{"id":"r1","status":"completed"}}\n\n',
      );
      return;
    }
    if (req.url === '/v1/audio/transcriptions') {
      sendJson(res, 200, { text: 'hi', usage: { seconds: 1 } });
      return;
    }
    if (req.url === '/v1/images/generations') {
      sendJson(res, 200, { created: 1, data: [{ url: 'https://img.example/1.png' }] });
      return;
    }
    if (req.url === '/v1/videos') {
      sendJson(res, 200, { id: 'up-v', status: 'succeeded', seconds: 2 });
      return;
    }
    if (req.url === '/v1/audio/speech') {
      if (modes.tts === 'error') return sendJson(res, 500, { error: { message: 'down' } });
      res.writeHead(200, { 'content-type': 'audio/mpeg', 'content-length': 4 });
      res.end(Buffer.from('ID3!'));
    }
  };
}

function postSamplingJson(env: GatewayEnv, url: string, body: unknown) {
  return env.context.app.inject({
    method: 'POST',
    url,
    headers: { 'x-api-key': 'c1-26-token', 'content-type': 'application/json' },
    payload: JSON.stringify(body),
  });
}

async function expectSampleType(
  env: GatewayEnv,
  response: { headers: Record<string, string | string[] | undefined> },
  expected: string,
  label: string,
) {
  const row = await waitForSample(env.context.db, headerOf(response.headers, 'x-request-id'));
  assert.equal(row.response_type, expected, label);
  return row;
}

async function setupSamplingGateway(t: TestContext, modes: SamplingModes) {
  const env = await setupGateway(t, {
    handler: samplingUpstreamHandler(modes),
    seed: (seedEnv) => seedSamplingResources(seedEnv, seedEnv.port),
  });
  enableSampling(env.context);
  return env;
}

test('C1-A26：采样 responseType 按真实写出载荷记录（json/sse）', async (t) => {
  const modes: SamplingModes = { tts: 'audio', chat: 'json' };
  const env = await setupSamplingGateway(t, modes);
  const chatJson = await postSamplingJson(env, '/ai/c1-26-agg/v1/chat/completions', {
    model: 'c1-26-chat',
    messages: [{ role: 'user', content: 'hi' }],
  });
  await expectSampleType(env, chatJson, 'json', '非流式 chat');
  modes.chat = 'sse';
  const chatSse = await postSamplingJson(env, '/ai/c1-26-agg/v1/chat/completions', {
    model: 'c1-26-chat',
    stream: true,
    messages: [{ role: 'user', content: 'hi' }],
  });
  await expectSampleType(env, chatSse, 'sse', '流式 chat');
  modes.chat = 'json';
  const synthetic = await postSamplingJson(env, '/ai/c1-26-agg/v1/chat/completions', {
    model: 'c1-26-chat',
    stream: true,
    messages: [{ role: 'user', content: 'hi' }],
  });
  await expectSampleType(env, synthetic, 'sse', '上游 JSON 合成 SSE');
  const resp = await postSamplingJson(env, '/ai/c1-26-agg/v1/responses', {
    model: 'c1-26-resp',
    input: 'hi',
    stream: true,
  });
  await expectSampleType(env, resp, 'sse', 'Responses 流式');
});

test('C1-A26：采样 responseType 记录 binary/错误 JSON 与未写出响应为空串', async (t) => {
  const modes: SamplingModes = { tts: 'audio', chat: 'json' };
  const env = await setupSamplingGateway(t, modes);
  const asr = await env.context.app.inject({
    method: 'POST',
    url: '/ai/c1-26-agg/v1/audio/transcriptions',
    headers: { 'x-api-key': 'c1-26-token', 'content-type': 'multipart/form-data; boundary=b26' },
    payload: samplingMultipart('b26'),
  });
  await expectSampleType(env, asr, 'json', 'ASR JSON');
  const image = await postSamplingJson(env, '/ai/c1-26-agg/v1/images/generations', {
    model: 'c1-26-image',
    prompt: 'x',
  });
  await expectSampleType(env, image, 'json', 'Image JSON');
  const video = await postSamplingJson(env, '/ai/c1-26-agg/v1/videos', {
    model: 'c1-26-video',
    prompt: 'x',
    seconds: 2,
  });
  await expectSampleType(env, video, 'json', 'Video JSON');
  const tts = await postSamplingJson(env, '/ai/c1-26-agg/v1/audio/speech', {
    model: 'c1-26-tts',
    input: 'hi',
    voice: 'alloy',
  });
  await expectSampleType(env, tts, 'binary', 'TTS 原始音频');
  modes.tts = 'error';
  const ttsError = await postSamplingJson(env, '/ai/c1-26-agg/v1/audio/speech', {
    model: 'c1-26-tts',
    input: 'hi',
    voice: 'alloy',
  });
  await expectSampleType(env, ttsError, 'json', 'TTS 错误 JSON');
  const records: Array<Record<string, string | number>> = [];
  const { createSampleCollector } = await import('../src/modules/ai-gateway/sampling/collector.js');
  const collector = createSampleCollector({
    requestId: 'abort-before-header',
    endpointType: 'chat',
    protocol: 'openai',
    sink: (record: Record<string, string | number>) => records.push(record),
    limits: { maxPerHour: 10, maxTotal: 10 },
  } as Parameters<typeof createSampleCollector>[0]);
  collector.setRequestBody({ stream: true, model: 'x' });
  collector.finalize(
    { headersSent: false, statusCode: 0, once: () => {}, writeHead: () => {} },
    true,
  );
  assert.equal(records[0]?.responseType, '', '未写出响应即断开为空串');
  assert.equal(records[0]?.errorCategory, 'client_abort');
});

const THINKING_BASE_AI = {
  protocol: 'anthropic',
  baseUrl: 'https://example.test',
  modelType: 'chat',
  model: 'm1',
  auth: 'none',
  models: [
    {
      model: 'm1',
      mappings: ['m1'],
      type: 'chat',
      endpoints: [{ type: 'anthropic', path: '/v1/messages', method: 'POST' }],
    },
  ],
};

test('C1-A28 后端：thinkingPolicy 三值读写、默认 auto、非法 422 指向字段', async (t) => {
  const { createB3bApp, closeB3b, json } = await import('./helpers/b3b-app.ts');
  const b3b = await createB3bApp();
  t.after(() => closeB3b(b3b));
  const request = (method: string, url: string, body?: unknown, ifMatch?: string) =>
    b3b.request(method, url, {
      ...(body !== undefined ? { body } : {}),
      ...(ifMatch ? { ifMatch } : {}),
    });
  const created = await request('POST', '/api/v1/resources', {
    name: 'Thinking C1',
    slug: 'thinking-c1',
    kind: 'ai_model',
    enabled: true,
    ai: THINKING_BASE_AI,
  });
  assert.equal(created.statusCode, 201, created.payload);
  const id = json(created).data.resource.id as number;
  assert.equal(json(created).data.resource.ai.thinkingPolicy, 'auto', '缺省默认 auto');
  for (const value of ['always', 'never', 'auto']) {
    const detail = await request('GET', `/api/v1/resources/${id}`);
    const updated = await request(
      'PUT',
      `/api/v1/resources/${id}`,
      { name: `Thinking ${value}`, ai: { thinkingPolicy: value } },
      String(detail.headers.etag || ''),
    );
    assert.equal(updated.statusCode, 200, `${value}: ${updated.payload}`);
    assert.equal(json(updated).data.resource.ai.thinkingPolicy, value);
  }
  const detail = await request('GET', `/api/v1/resources/${id}`);
  const savedOther = await request(
    'PUT',
    `/api/v1/resources/${id}`,
    { name: 'Only Rename' },
    String(detail.headers.etag || ''),
  );
  assert.equal(savedOther.statusCode, 200, savedOther.payload);
  assert.equal(json(savedOther).data.resource.ai.thinkingPolicy, 'auto', '保存其他字段不丢策略');
  const bad = await request(
    'PUT',
    `/api/v1/resources/${id}`,
    { name: 'Bad Thinking', ai: { thinkingPolicy: 'sometimes' } },
    String(savedOther.headers.etag || ''),
  );
  assert.equal(bad.statusCode, 422, bad.payload);
  const errors = json(bad).error.fieldErrors as Array<{ path: string; message: string }>;
  assert.ok(
    errors.some((item) => item.path.includes('ai.thinkingPolicy')),
    bad.payload,
  );
});

test('C1-A28 契约：输入 schema 无 default，部分 ai 更新保留 always/never', async (t) => {
  const { createB3bApp, closeB3b, json } = await import('./helpers/b3b-app.ts');
  const b3b = await createB3bApp();
  t.after(() => closeB3b(b3b));
  const request = (method: string, url: string, body?: unknown, ifMatch?: string) =>
    b3b.request(method, url, {
      ...(body !== undefined ? { body } : {}),
      ...(ifMatch ? { ifMatch } : {}),
    });
  const { RESOURCE_AI_INPUT } = await import('../src/http/fastify/contracts/resources-schemas.js');
  assert.equal(
    Object.hasOwn(RESOURCE_AI_INPUT.properties.thinkingPolicy, 'default'),
    false,
    'input schema 不携带 default',
  );
  const created = await request('POST', '/api/v1/resources', {
    name: 'Thinking Partial',
    slug: 'thinking-partial',
    kind: 'ai_model',
    enabled: true,
    ai: THINKING_BASE_AI,
  });
  assert.equal(created.statusCode, 201, created.payload);
  const id = json(created).data.resource.id as number;
  const put = (body: unknown, etag: string) =>
    request('PUT', `/api/v1/resources/${id}`, body, etag);
  for (const value of ['always', 'never'] as const) {
    const before = await request('GET', `/api/v1/resources/${id}`);
    const setPolicy = await put(
      { name: `Set ${value}`, ai: { thinkingPolicy: value } },
      String(before.headers.etag || ''),
    );
    assert.equal(setPolicy.statusCode, 200, setPolicy.payload);
    assert.equal(json(setPolicy).data.resource.ai.thinkingPolicy, value);
    const partialBaseUrl = await put(
      { name: 'Partial BaseUrl', ai: { baseUrl: `https://partial-${value}.example.test` } },
      String(setPolicy.headers.etag || ''),
    );
    assert.equal(partialBaseUrl.statusCode, 200, partialBaseUrl.payload);
    assert.equal(
      json(partialBaseUrl).data.resource.ai.thinkingPolicy,
      value,
      `仅改 ai.baseUrl 不得重置 ${value}`,
    );
    const partialModels = await put(
      { name: 'Partial Models', ai: { models: THINKING_BASE_AI.models } },
      String(partialBaseUrl.headers.etag || ''),
    );
    assert.equal(partialModels.statusCode, 200, partialModels.payload);
    assert.equal(
      json(partialModels).data.resource.ai.thinkingPolicy,
      value,
      `仅改 ai.models 不得重置 ${value}`,
    );
  }
});

function trackTestDeadline(response: object) {
  let releases = 0;
  const controller = new AbortController();
  registerUpstreamDeadline(response, {
    deadlineAt: Date.now() + 60_000,
    controller,
    state: { timedOut: false },
    release: () => {
      releases += 1;
    },
  });
  return () => releases;
}

function makeStreamWriter() {
  const chunks: string[] = [];
  const writer = {
    writableEnded: false,
    destroyed: false,
    headersSent: false,
    writeHead() {
      return writer;
    },
    flushHeaders() {},
    write(chunk: string | Uint8Array) {
      chunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
      return true;
    },
    end(chunk?: string) {
      if (chunk !== undefined) chunks.push(chunk);
      writer.writableEnded = true;
      return writer;
    },
    on() {},
    off() {},
    once() {},
    destroy() {
      writer.destroyed = true;
    },
  };
  return { writer, chunks };
}

test('C1-A5：流式无 body / 空 body 抛错与结束路径都释放 deadline', async () => {
  const sseHeaders = { 'content-type': 'text/event-stream' };
  const cases: Array<{
    name: string;
    run: (response: Response, writer: unknown) => Promise<void>;
  }> = [
    {
      name: 'streamOpenAiPassthrough',
      run: (response, writer) =>
        streamOpenAiPassthrough(response, writer as Parameters<typeof streamOpenAiPassthrough>[1]),
    },
    {
      name: 'streamAnthropicToOpenAi',
      run: (response, writer) =>
        streamAnthropicToOpenAi(response, writer as Parameters<typeof streamAnthropicToOpenAi>[1]),
    },
    {
      name: 'streamResponsesPassthrough',
      run: (response, writer) =>
        streamResponsesPassthrough(
          response,
          writer as Parameters<typeof streamResponsesPassthrough>[1],
        ),
    },
    {
      name: 'streamOpenAiUpstream',
      run: (response, writer) =>
        streamOpenAiUpstream(response, writer as Parameters<typeof streamOpenAiUpstream>[1]),
    },
  ];
  for (const item of cases) {
    const noBody = {
      status: 200,
      headers: new Headers(sseHeaders),
      body: null,
    } as unknown as Response;
    const noBodyReleases = trackTestDeadline(noBody);
    await assert.rejects(
      item.run(noBody, makeStreamWriter().writer),
      (err: unknown) => err instanceof AiUpstreamError && err.status === 502,
      item.name,
    );
    assert.equal(noBodyReleases(), 1, `${item.name} 无 body 应释放 deadline`);

    const empty = {
      status: 200,
      headers: new Headers(sseHeaders),
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.close();
        },
      }),
    } as unknown as Response;
    const emptyReleases = trackTestDeadline(empty);
    const { writer } = makeStreamWriter();
    await item.run(empty, writer);
    assert.equal(emptyReleases(), 1, `${item.name} 空 body 应释放 deadline`);
    assert.equal(writer.writableEnded, true, `${item.name} 空 body 应结束响应`);
  }
});

test('C1-A21：流量/AI 统计只排除 /api/hello，/v1/models 计入；最近问题排除信息接口', async (t) => {
  const context = (await createB5aApp({
    withAdmin: true,
    seed: (env) => {
      seedChatResource(env.db, env.key, 1);
    },
  })) as Context;
  t.after(() => closeB5a(context));
  const auth = { 'x-api-key': 'c1-chat-token' };
  const requests: Array<[string, string, Record<string, string>]> = [
    ['GET', '/ai/c1-chat-agg/api/hello', {}],
    ['HEAD', '/ai/c1-chat-agg/api/hello', {}],
    ['GET', '/ai/c1-chat-agg', auth],
    ['HEAD', '/ai/c1-chat-agg', auth],
    ['GET', '/ai/c1-chat-agg/v1/models', auth],
    ['GET', '/ai/c1-chat-agg/v1/models/c1-chat', auth],
  ];
  for (const [method, url, headers] of requests) {
    const response = await context.app.inject({ method, url, headers });
    assert.ok(response.statusCode < 500, `${method} ${url} -> ${response.statusCode}`);
  }
  flushAppAccessLogs(context.app);
  const statsRes = await context.app.inject({
    method: 'GET',
    url: '/api/v1/stats/traffic?range=24h',
    headers: { cookie: context.cookie },
  });
  assert.equal(statsRes.statusCode, 200, statsRes.payload);
  const stats = JSON.parse(statsRes.payload).data;
  assert.equal(stats.totals.requests, 4, '两条 /api/hello 排除，网关信息与 /v1/models 四行计入');
  assert.equal(stats.ai.requests, 4, 'AI 消耗统计同样只排除 /api/hello');
  const toolData = createB5aToolData({
    db: context.db,
    runtime: { lookupResource: () => null, firstEnabledKey: () => null },
  });
  const issues = await executeAiTool(
    'get_recent_issues',
    { range: '24h' },
    createAiToolContext({ data: toolData }),
  );
  assert.equal(issues.ok, true);
  assert.equal(issues.total, 0, '最近问题摘要排除 /api/hello 与信息接口 GET/HEAD');
});
