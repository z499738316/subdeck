import assert from 'node:assert/strict';
import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { headersOnlyRequest, rawRequest } from './helpers/b4-raw-http.ts';
import {
  accessLogRows,
  closeB5a,
  createB5aApp,
  createLoopbackFetch,
  seedAiAggregate,
  seedAiResource,
  seedUpstreamKey,
} from './helpers/b5a-app.ts';
import { flushAppAccessLogs } from './helpers/access-log-flush.ts';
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

// 批次 10j：app.services 在多入口 seam 交集下退化为 never，边界收窄到组合根 RuntimeServices。
function requireServices(context: Context): RuntimeServices {
  assert.ok(context.app.services, 'services 未装配');
  return context.app.services as RuntimeServices;
}

// 批次 10j：单值查询必有结果；缺失即失败（与直接解引用等价的显式守卫）。
function requireRow(db: B5aContext['db'], sql: string) {
  const row = db.prepare(sql).get();
  assert.ok(row, `查询无结果：${sql}`);
  return row;
}
type UpstreamHandler = (req: IncomingMessage, res: ServerResponse) => void;
type B5aSeedEnv = { db: B5aContext['db']; key: B5aContext['key'] };
type B5aOptions = {
  withAdmin?: boolean;
  fetchImpl?: typeof fetch;
  seed?: (env: B5aSeedEnv) => void;
};
type SeedResourceOptions = {
  slug?: string;
  model?: string;
  mappings?: string[];
  baseUrl?: string;
};
type SeedUpstreamKeyOptions = { key?: string };
type TargetSeed = {
  resourceId: number;
  model: string;
  type: string;
  mapping: string;
  priority: number;
  weight: number;
};
type SeedAggregateOptions = {
  slug?: string;
  token?: string;
  targets?: TargetSeed[];
};
type RawRequestOptions = {
  method?: string;
  path?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
};
type HitRecord = { url: string; headers: unknown };
type AccessRow = {
  status: number;
  variant: string;
  detail: string;
  is_stream: number;
  first_byte_ms: number;
};

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers':
    'Content-Type, x-api-key, authorization, anthropic-version, anthropic-beta, x-access-token',
  'access-control-expose-headers': 'request-id, x-request-id',
  'access-control-max-age': '86400',
};

function assertCors(response: InjectResult) {
  for (const [key, value] of Object.entries(CORS)) assert.equal(response.headers[key], value);
}

function startUpstream(handler: UpstreamHandler) {
  const server = http.createServer(handler);
  return new Promise<{ server: http.Server; port: number }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: (server.address() as AddressInfo).port });
    });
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

async function setup(t: TestContext, handler: UpstreamHandler) {
  const upstream = await startUpstream(handler);
  const hits: HitRecord[] = [];
  const loopback = createLoopbackFetch((url, init) => {
    hits.push({ url: String(url), headers: init?.headers || {} });
    return globalThis.fetch(url, init);
  });
  const context = await (createB5aApp as CreateB5aAppSeam)({
    fetchImpl: loopback.fetchImpl,
    seed: ({ db, key }) => {
      const resourceId = seedAiResource(db, {
        slug: 'msg-res',
        model: 'claude-up',
        mappings: ['claude-test'],
        baseUrl: `http://127.0.0.1:${upstream.port}`,
      } as SeedResourceOptions);
      assert.ok(key, 'secret.key 未生成');
      seedUpstreamKey(db, key, resourceId, { key: 'sk-up' } as SeedUpstreamKeyOptions);
      seedAiAggregate(db, {
        slug: 'msg-agg',
        token: 'msg-token',
        targets: [
          {
            resourceId,
            model: 'claude-up',
            mapping: 'claude-test',
            type: 'chat',
            priority: 10,
            weight: 10,
          },
        ],
      } as SeedAggregateOptions);
    },
  });
  t.after(async () => {
    upstream.server.closeAllConnections?.();
    await closeB5a(context);
    await new Promise((resolve) => upstream.server.close(resolve));
  });
  const base = await context.listen();
  return { context, hits, port: Number(new URL(base).port), base };
}

const AUTH = { 'x-api-key': 'msg-token' };

test('B5a-AC-02：messages 非流式 JSON、上游协议头与错误映射', async (t) => {
  const mode: string = 'ok';
  const env = await setup(t, (req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      if (mode === '400') return sendJson(res, 400, { error: { message: 'bad' } });
      if (mode === '401') return sendJson(res, 401, { error: { message: 'auth' } });
      if (mode === '429')
        return sendJson(res, 429, { error: { message: 'slow' } }, { 'retry-after': '7' });
      if (mode === '504') return sendJson(res, 504, { error: { message: 'timeout' } });
      sendJson(res, 200, {
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        content: [{ type: 'text', text: `echo:${JSON.parse(body).model}` }],
        usage: { input_tokens: 3, output_tokens: 2 },
      });
    });
  });
  const request = (body: unknown) =>
    env.context.app.inject({
      method: 'POST',
      url: '/ai/msg-agg/v1/messages',
      headers: { ...AUTH, 'content-type': 'application/json' },
      payload: JSON.stringify(body),
    });

  const ok = await request({
    model: 'claude-test',
    max_tokens: 10,
    messages: [{ role: 'user', content: 'hi' }],
  });
  assert.equal(ok.statusCode, 200, ok.payload);
  assertCors(ok);
  assert.equal(JSON.parse(ok.payload).content[0].text, 'echo:claude-up');
  assert.equal(env.hits.length, 1);
  assert.match(env.hits[0].url, /\/v1\/messages$/);
});

test('B5a-AC-02：messages 上游状态映射、校验与 32MB 上限', async (t) => {
  let mode = '400';
  const env = await setup(t, (req, res) => {
    req.resume();
    if (mode === '400') return sendJson(res, 400, { error: { message: 'bad' } });
    if (mode === '401') return sendJson(res, 401, { error: { message: 'auth' } });
    if (mode === '429')
      return sendJson(res, 429, { error: { message: 'slow' } }, { 'retry-after': '7' });
    return sendJson(res, 504, { error: { message: 'timeout' } });
  });
  const resetCooldowns = () => {
    env.context.db.prepare('UPDATE ai_upstream_keys SET cooldown_until = NULL').run();
    requireServices(env.context).b5a.runtime.state.reset();
  };
  const request = (body: unknown) =>
    env.context.app.inject({
      method: 'POST',
      url: '/ai/msg-agg/v1/messages',
      headers: { ...AUTH, 'content-type': 'application/json' },
      payload: JSON.stringify(body),
    });

  resetCooldowns();
  const bad = await request({
    model: 'claude-test',
    max_tokens: 10,
    messages: [{ role: 'user', content: 'hi' }],
  });
  assert.equal(bad.statusCode, 400);
  assert.equal(JSON.parse(bad.payload).error.type, 'invalid_request_error');
  resetCooldowns();
  mode = '401';
  const auth = await request({
    model: 'claude-test',
    max_tokens: 10,
    messages: [{ role: 'user', content: 'hi' }],
  });
  assert.equal(auth.statusCode, 502);
  resetCooldowns();
  mode = '429';
  const limited = await request({
    model: 'claude-test',
    max_tokens: 10,
    messages: [{ role: 'user', content: 'hi' }],
  });
  assert.equal(limited.statusCode, 429);
  assert.equal(limited.headers['retry-after'], '7');
  resetCooldowns();
  mode = '504';
  const timeout = await request({
    model: 'claude-test',
    max_tokens: 10,
    messages: [{ role: 'user', content: 'hi' }],
  });
  assert.equal(timeout.statusCode, 504);
});

test('B5a-AC-02：messages 版本/JSON/空 body/方法/32MB 校验', async (t) => {
  const env = await setup(t, (req, res) => {
    req.resume();
    sendJson(res, 200, {
      id: 'msg_1',
      type: 'message',
      role: 'assistant',
      content: [{ type: 'text', text: 'ok' }],
      usage: { input_tokens: 1, output_tokens: 1 },
    });
  });
  const badVersion = await env.context.app.inject({
    method: 'POST',
    url: '/ai/msg-agg/v1/messages',
    headers: { ...AUTH, 'content-type': 'application/json', 'anthropic-version': 'nope' },
    payload: JSON.stringify({
      model: 'claude-test',
      max_tokens: 10,
      messages: [{ role: 'user', content: 'hi' }],
    }),
  });
  assert.equal(badVersion.statusCode, 400);
  const invalid = await env.context.app.inject({
    method: 'POST',
    url: '/ai/msg-agg/v1/messages',
    headers: { ...AUTH, 'content-type': 'application/json' },
    payload: '{',
  });
  assert.equal(invalid.statusCode, 400);
  const empty = await env.context.app.inject({
    method: 'POST',
    url: '/ai/msg-agg/v1/messages',
    headers: AUTH,
  });
  assert.equal(empty.statusCode, 400);
  const wrongMethod = await env.context.app.inject({
    method: 'GET',
    url: '/ai/msg-agg/v1/messages',
    headers: AUTH,
  });
  assert.equal(wrongMethod.statusCode, 405);
  assert.equal(wrongMethod.headers.allow, 'POST, OPTIONS');

  const tooLarge = await headersOnlyRequest(env.port, {
    path: '/ai/msg-agg/v1/messages',
    headers: { ...AUTH, 'content-type': 'application/json' },
    declaredLength: 32 * 1024 * 1024 + 1,
  });
  assert.equal(tooLarge.status, 413);
});

test('B5a-AC-02：messages SSE 帧、结束事件与 flush', async (t) => {
  const env = await setup(t, (req, res) => {
    req.resume();
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
    res.write(
      'event: message_start\ndata: {"type":"message_start","message":{"model":"claude-up","usage":{"input_tokens":2}}}\n\n',
    );
    setTimeout(() => {
      res.write(
        'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"hi"}}\n\n',
      );
      res.write('event: message_stop\ndata: {"type":"message_stop"}\n\n');
      res.end();
    }, 40);
  });
  const response = await rawRequest(env.port, {
    method: 'POST',
    path: '/ai/msg-agg/v1/messages',
    headers: { ...AUTH, 'content-type': 'application/json', accept: 'text/event-stream' },
    body: JSON.stringify({
      model: 'claude-test',
      max_tokens: 10,
      stream: true,
      messages: [{ role: 'user', content: 'hi' }],
    }),
    timeoutMs: 10_000,
  } as RawRequestOptions);
  assert.equal(response.status, 200);
  assert.equal(response.headers['content-type'], 'text/event-stream; charset=utf-8');
  assert.equal(response.headers['cache-control'], 'no-cache, no-transform');
  assert.equal(response.headers.connection, 'keep-alive');
  assert.equal(response.headers['x-accel-buffering'], 'no');
  assert.match(response.text, /event: message_start/);
  assert.match(response.text, /event: content_block_delta/);
  assert.match(response.text, /event: message_stop/);
});

test('B5a-AC-02：count_tokens 上游成功与本地估算回退、不计费', async (t) => {
  let status = 200;
  const env = await setup(t, (req, res) => {
    req.resume();
    if (status === 200) return sendJson(res, 200, { input_tokens: 42 });
    sendJson(res, status, { error: { message: 'unsupported' } });
  });
  const request = () =>
    env.context.app.inject({
      method: 'POST',
      url: '/ai/msg-agg/v1/messages/count_tokens',
      headers: { ...AUTH, 'content-type': 'application/json' },
      payload: JSON.stringify({
        model: 'claude-test',
        messages: [{ role: 'user', content: 'hello' }],
      }),
    });
  const exact = await request();
  assert.equal(exact.statusCode, 200);
  assert.deepEqual(JSON.parse(exact.payload), { input_tokens: 42 });
  assert.equal(exact.headers['x-subdeck-token-estimate'], undefined);

  status = 404;
  const fallback = await request();
  assert.equal(fallback.statusCode, 200);
  assert.equal(fallback.headers['x-subdeck-token-estimate'], '1');
  assert.ok(Number(JSON.parse(fallback.payload).input_tokens) > 0);
  assert.equal(
    Number(requireRow(env.context.db, 'SELECT COUNT(*) AS n FROM ai_usage_counters').n),
    0,
  );
  const logs = accessLogRows(env.context.db, {
    slug: 'msg-agg',
    flush: () => flushAppAccessLogs(env.context.app),
  });
  assert.ok(logs.some((row: AccessRow) => row.variant === '/v1/messages/count_tokens'));
});

function abortMessagesStream(env: Awaited<ReturnType<typeof setup>>) {
  return new Promise<void>((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: env.port,
        method: 'POST',
        path: '/ai/msg-agg/v1/messages',
        headers: { ...AUTH, 'content-type': 'application/json', accept: 'text/event-stream' },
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
        model: 'claude-test',
        max_tokens: 10,
        stream: true,
        messages: [{ role: 'user', content: 'SECRET-BODY' }],
      }),
    );
  });
}

async function waitFor499(db: B5aContext['db'], app?: unknown) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    if (app) flushAppAccessLogs(app);
    const row = accessLogRows(db, { slug: 'msg-agg' }).find(
      (item: AccessRow) => item.status === 499,
    );
    if (row) return row;
  }
  return null;
}

test('B5a-AC-02：客户端首帧后断开记 499，取消上游且日志不写请求体', async (t) => {
  const env = await setup(t, (req, res) => {
    req.resume();
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
    res.write(
      'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":1}}}\n\n',
    );
    // 保持连接不结束，等待客户端断开。
    res.on('close', () => {});
  });
  await abortMessagesStream(env);
  const row = await waitFor499(env.context.db, env.context.app);
  assert.ok(row, '应记录 499');
  assert.equal(row.is_stream, 1);
  const detail = JSON.parse(row.detail);
  assert.ok(
    [
      'pre_upstream',
      'awaiting_upstream_headers',
      'upstream_responded',
      'streaming',
      'writing_response',
      'unknown',
    ].includes(detail.abort_stage),
  );
  assert.equal(detail.abort_stage, 'streaming');
  assert.ok(Number.isInteger(row.first_byte_ms) && row.first_byte_ms >= 0);
  assert.equal(Object.hasOwn(detail, 'candidate_index'), false);
  assert.equal(Object.hasOwn(detail, 'upstream_attempts'), false);
  assert.doesNotMatch(row.detail, /SECRET-BODY/);
  assert.equal(
    Number(requireRow(env.context.db, 'SELECT COUNT(*) AS n FROM ai_usage_counters').n),
    0,
    '客户端断开不得写 ai_usage_counters',
  );
});

test('B5a-AC-02：SSE 单事件超过 8MiB 不整段缓冲，按流中断结束', async (t) => {
  const env = await setup(t, (req, res) => {
    req.resume();
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
    res.write(Buffer.alloc(8 * 1024 * 1024 + 2, 0x61));
    res.end();
  });
  const response = await rawRequest(env.port, {
    method: 'POST',
    path: '/ai/msg-agg/v1/messages',
    headers: { ...AUTH, 'content-type': 'application/json', accept: 'text/event-stream' },
    body: JSON.stringify({
      model: 'claude-test',
      max_tokens: 10,
      stream: true,
      messages: [{ role: 'user', content: 'hi' }],
    }),
    timeoutMs: 15_000,
  } as RawRequestOptions);
  assert.equal(response.status, 200);
  assert.match(response.text, /event: error/);
  assert.ok(response.raw.length < 1024 * 1024, '不得回显超大事件');
});
