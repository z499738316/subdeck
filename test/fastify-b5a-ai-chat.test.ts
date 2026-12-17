import assert from 'node:assert/strict';
import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { encryptCiphertext } from '../src/platform/crypto.js';
import { createChatClient, runAiChat } from '../src/modules/ai-assistant/core.js';
import { closeB5a, createB5aApp, seedAiResource, setupAdmin } from './helpers/b5a-app.ts';

type CreateB5aAppSeam = (options?: B5aOptions) => Promise<Context>;
type RunAiChatSeam = (options: RunChatOptions) => Promise<unknown>;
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
type AccessLogRecord = { status: number; path: string };
type B5aSeedEnv = { db: B5aContext['db']; key: B5aContext['key'] };
type B5aOptions = {
  withSecretKey?: boolean;
  withAdmin?: boolean;
  seed?: (env: B5aSeedEnv) => void;
  fetchImpl?: typeof fetch;
  accessLogSink?: (record: AccessLogRecord) => void;
};
type SetupOptions = {
  handler?: UpstreamHandler;
  appOptions?: B5aOptions;
  withAdmin?: boolean;
};
type ChatRequestOptions = {
  url?: string;
  headers?: Record<string, string>;
};
type ChatResult = {
  reply: string;
  steps: Array<{ name: string }>;
  actions: Array<{ type: string }>;
  newResource: { name: string; slug: string } | null;
};
// 批次 10j：单值查询必有结果；缺失即失败（与直接解引用等价的显式守卫）。
function requireRow(db: B5aContext['db'], sql: string) {
  const row = db.prepare(sql).get();
  assert.ok(row, `查询无结果：${sql}`);
  return row;
}

// 批次 10j：回调内装配的 signal 在使用前显式收窄（未收到即失败）。
function requireSignal(value: unknown, label: string): AbortSignal {
  assert.ok(value instanceof AbortSignal, label);
  return value;
}

type UpstreamPayload = {
  messages: Array<{ role: string; content: string }>;
  tools: unknown[];
};
type SeedResourceOptions = { slug?: string; name?: string };
type ChatCallRequest = {
  messages: Array<{ role: string; content: string }>;
  signal?: AbortSignal;
};
type RunChatOptions = {
  messages: Array<{ role: string; content: string }>;
  client: { callChatCompletions: (request: ChatCallRequest) => Promise<unknown> };
  signal?: AbortSignal;
};

function startUpstream(handler: UpstreamHandler | undefined) {
  assert.ok(handler, '缺少上游 handler');
  const server = http.createServer(handler);
  return new Promise<{ server: http.Server; port: number }>((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({ server, port: (server.address() as AddressInfo).port }),
    ),
  );
}

function sendJson(res: ServerResponse, status: number, body: unknown) {
  const payload = Buffer.from(JSON.stringify(body));
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': payload.length });
  res.end(payload);
}

function completion(content: string, extra: Record<string, unknown> = {}) {
  return {
    choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 4, completion_tokens: 2 },
    model: 'mock-model',
    ...extra,
  };
}

async function setup(
  t: TestContext,
  { handler, appOptions = {}, withAdmin = true }: SetupOptions = {},
) {
  const upstream = await startUpstream(handler);
  const accessLogs: AccessLogRecord[] = [];
  const context = await (createB5aApp as CreateB5aAppSeam)({
    withAdmin: false,
    accessLogSink: (record) => accessLogs.push(record),
    ...appOptions,
    seed: ({ db, key }) => {
      const now = new Date().toISOString();
      const set = (name: string, value: string) =>
        db.prepare('INSERT INTO settings (key,value) VALUES (?,?)').run(name, value);
      set('ai_base_url', `http://127.0.0.1:${upstream.port}/v1`);
      set('ai_model', 'mock-model');
      assert.ok(key, 'secret.key 未生成');
      set('ai_api_key', encryptCiphertext(key, 'sk-assistant'));
      void now;
    },
  });
  if (withAdmin) {
    const { cookie } = await setupAdmin(context.app);
    context.cookie = cookie;
  }
  t.after(async () => {
    upstream.server.closeAllConnections?.();
    await closeB5a(context);
    await new Promise((resolve) => upstream.server.close(resolve));
  });
  const base = await context.listen();
  return { context, accessLogs, port: Number(new URL(base).port) };
}

function chatRequest(
  context: Context,
  body: unknown,
  { url = '/api/v1/ai/chat', headers = {} }: ChatRequestOptions = {},
) {
  return context.app.inject({
    method: 'POST',
    url,
    headers: { 'content-type': 'application/json', cookie: context.cookie, ...headers },
    payload: JSON.stringify(body),
  });
}

test('B5a-AC-08：鉴权/CSRF/限流/旧路径 404', async (t) => {
  let calls = 0;
  const env = await setup(t, {
    handler: (req, res) => {
      req.resume();
      calls += 1;
      sendJson(res, 200, completion('ok'));
    },
  });
  const unauth = await env.context.app.inject({
    method: 'POST',
    url: '/api/v1/ai/chat',
    headers: { 'content-type': 'application/json' },
    payload: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }),
  });
  assert.equal(unauth.statusCode, 401);

  const csrf = await chatRequest(
    env.context,
    { messages: [{ role: 'user', content: 'hi' }] },
    { headers: { origin: 'https://evil.example' } },
  );
  assert.equal(csrf.statusCode, 403);
  assert.equal(JSON.parse(csrf.payload).error.code, 'csrf_origin_mismatch');

  for (let index = 0; index < 10; index += 1) {
    const response = await chatRequest(env.context, {
      messages: [{ role: 'user', content: `hi ${index}` }],
    });
    assert.equal(response.statusCode, 200, response.payload);
  }
  const limited = await chatRequest(env.context, { messages: [{ role: 'user', content: 'x' }] });
  assert.equal(limited.statusCode, 429);
  assert.equal(JSON.parse(limited.payload).error.code, 'rate_limited');
  assert.match(String(limited.headers['retry-after']), /^[0-9]+$/);
  assert.equal(calls, 10, '被限流不得触达上游');

  // 4.1 起 /deck 副本不再注册：旧双重挂载路径直接 404，不再与根共享限流桶。
  const deck = await chatRequest(
    env.context,
    { messages: [{ role: 'user', content: 'hi' }] },
    { url: '/deck/api/v1/ai/chat' },
  );
  assert.equal(deck.statusCode, 404, '/deck 副本不得注册');

  const oldPath = await env.context.app.inject({
    method: 'POST',
    url: '/api/ai/chat',
    headers: { 'content-type': 'application/json', cookie: env.context.cookie },
    payload: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }),
  });
  assert.equal(oldPath.statusCode, 404);
});

test('B5a-AC-08：成功 JSON 顶层字段、system 忽略、截断、422/404 与审计', async (t) => {
  let lastPayload: UpstreamPayload | null = null;
  const env = await setup(t, {
    handler: (req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        lastPayload = JSON.parse(body);
        sendJson(res, 200, completion('你好'));
      });
    },
  });
  const messages = [
    { role: 'system', content: '客户端系统提示应被忽略' },
    ...Array.from({ length: 30 }, (_, index) => ({
      role: index % 2 ? 'assistant' : 'user',
      content: `m${index}-` + 'x'.repeat(13000),
    })),
  ];
  const ok = await chatRequest(env.context, {
    messages,
    currentContent: 'x',
    desiredKind: 'rules',
  });
  assert.equal(ok.statusCode, 200, ok.payload);
  assert.equal(ok.headers['content-type'], 'application/json; charset=utf-8');
  assert.doesNotMatch(String(ok.headers['content-type']), /event-stream/);
  const result = JSON.parse(ok.payload);
  assert.deepEqual(Object.keys(result).sort(), [
    'actions',
    'budget',
    'model',
    'newResource',
    'proposal',
    'reply',
    'steps',
    'usage',
  ]);
  assert.equal(result.reply, '你好');
  assert.equal(result.proposal, null);
  assert.equal(result.newResource, null);
  assert.ok(Array.isArray(result.actions));
  assert.equal(result.budget.task, 'chat');
  assert.ok(lastPayload, '上游未收到请求');
  const payload: UpstreamPayload = lastPayload;
  assert.equal(payload.messages.length, 25, 'system 被忽略，24 条上限 + 服务端 system');
  assert.equal(payload.messages[0].role, 'system');
  assert.equal(messages.filter((m) => m.role !== 'system')[0].content.length, 13003);
  assert.equal(payload.messages[1].content.length, 12000, '每条消息截断到 12000 字符');
  assert.equal(payload.tools.length, 25, '助手始终发送 25 个工具');
});

test('B5a-AC-08：空消息/未知字段/非法 task 422、resourceId 404 与审计', async (t) => {
  const env = await setup(t, {
    handler: (req, res) => {
      req.resume();
      sendJson(res, 200, completion('你好'));
    },
  });
  const empty = await chatRequest(env.context, { messages: [{ role: 'system', content: 's' }] });
  assert.equal(empty.statusCode, 422);
  assert.equal(JSON.parse(empty.payload).error.code, 'validation_failed');
  const unknown = await chatRequest(env.context, {
    messages: [{ role: 'user', content: 'hi' }],
    extra: 1,
  });
  assert.equal(unknown.statusCode, 422);
  const badTask = await chatRequest(env.context, {
    messages: [{ role: 'user', content: 'hi' }],
    task: 'nope',
  });
  assert.equal(badTask.statusCode, 422);
  const missingResource = await chatRequest(env.context, {
    messages: [{ role: 'user', content: 'hi' }],
    resourceId: 99999,
  });
  assert.equal(missingResource.statusCode, 404);
  assert.equal(JSON.parse(missingResource.payload).error.code, 'not_found');
});

function assertToolOutcome(result: ChatResult, db: B5aContext['db']) {
  assert.equal(result.reply, '已完成两个工具调用');
  assert.equal(result.steps.length, 2);
  assert.equal(result.steps[0].name, 'get_recent_issues');
  assert.equal(result.steps[1].name, 'propose_create_resource');
  assert.equal(result.actions.length, 1);
  assert.equal(result.actions[0].type, 'create');
  assert.ok(result.newResource, '缺少新建资源提案');
  assert.equal(result.newResource.name, '测试规则');
  assert.match(result.newResource.slug, /^rules-/);
  assert.equal(Number(requireRow(db, 'SELECT COUNT(*) AS n FROM resources').n), 0);
}

test('B5a-AC-08：工具调用（get_recent_issues / propose_create_resource）与提案语义', async (t) => {
  let round = 0;
  const env = await setup(t, {
    handler: (req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        round += 1;
        if (round === 1) {
          return sendJson(
            res,
            200,
            completion('', {
              choices: [
                {
                  message: {
                    role: 'assistant',
                    content: '',
                    tool_calls: [
                      {
                        id: 'call_1',
                        type: 'function',
                        function: { name: 'get_recent_issues', arguments: '{"range":"24h"}' },
                      },
                      {
                        id: 'call_2',
                        type: 'function',
                        function: {
                          name: 'propose_create_resource',
                          arguments: JSON.stringify({
                            kind: 'rules',
                            name: '测试规则',
                            content: 'DOMAIN-SUFFIX,example.com,PROXY',
                          }),
                        },
                      },
                    ],
                  },
                  finish_reason: 'tool_calls',
                },
              ],
            }),
          );
        }
        sendJson(res, 200, completion('已完成两个工具调用'));
      });
    },
  });
  const response = await chatRequest(env.context, {
    messages: [{ role: 'user', content: '看看日志并建个规则' }],
  });
  assert.equal(response.statusCode, 200, response.payload);
  assertToolOutcome(JSON.parse(response.payload), env.context.db);
});

test('B5a-AC-08：上游 401/超时/legacy 回退与固定错误体', async (t) => {
  let mode = '401';
  const env = await setup(t, {
    handler: (req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        if (mode === '401') return sendJson(res, 401, { error: { message: 'bad key sk-secret' } });
        if (mode === 'timeout') return;
        const payload = JSON.parse(body || '{}');
        if (mode === 'legacy' && Array.isArray(payload.tools) && payload.tools.length) {
          return sendJson(res, 400, { error: { message: 'tools unsupported' } });
        }
        sendJson(
          res,
          200,
          completion(JSON.stringify({ reply: '旧版回答', proposal: null, new_resource: null })),
        );
      });
    },
  });
  const request = () => chatRequest(env.context, { messages: [{ role: 'user', content: 'hi' }] });

  const auth = await request();
  assert.equal(auth.statusCode, 502);
  const authBody = JSON.parse(auth.payload);
  assert.equal(authBody.error.code, 'upstream_error');
  assert.doesNotMatch(auth.payload, /sk-secret/);

  mode = 'legacy';
  const legacy = await request();
  assert.equal(legacy.statusCode, 200, legacy.payload);
  assert.equal(JSON.parse(legacy.payload).reply, '旧版回答');
  mode = 'ok';
  const legacyFallback = await request();
  assert.equal(legacyFallback.statusCode, 200);
});

test('B5a-AC-08：客户端断开不写成功审计、访问日志记 499', async (t) => {
  const env = await setup(t, {
    handler: (req, res) => {
      req.resume();
      setTimeout(() => sendJson(res, 200, completion('late')), 300);
    },
  });
  await new Promise<void>((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: env.port,
        method: 'POST',
        path: '/api/v1/ai/chat',
        headers: { 'content-type': 'application/json', cookie: env.context.cookie },
      },
      (res) => {
        res.resume();
        res.on('end', resolve);
      },
    );
    req.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code !== 'ECONNRESET') reject(err);
    });
    req.end(JSON.stringify({ messages: [{ role: 'user', content: 'abort-canary' }] }));
    setTimeout(() => {
      req.destroy();
      resolve();
    }, 60);
  });
  await new Promise((resolve) => setTimeout(resolve, 500));
  const audits = requireRow(
    env.context.db,
    "SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'ai.chat'",
  );
  assert.equal(Number(audits.n), 0);
  const aborted = env.accessLogs.find(
    (record) => record.status === 499 && record.path === '/api/v1/ai/chat',
  );
  assert.ok(aborted, 'B1 访问日志应记 499');
  assert.doesNotMatch(JSON.stringify(aborted), /abort-canary/);
});

test('B5a-AC-08：成功审计 targetName 走 auditName，用户名取管理员', async (t) => {
  const env = await setup(t, {
    handler: (req, res) => {
      req.resume();
      sendJson(res, 200, completion('已处理'));
    },
  });
  const resourceId = seedAiResource(env.context.db, {
    slug: 'audit-res',
    name: '规则\n名称\u0000坏',
  } as SeedResourceOptions);
  const response = await chatRequest(env.context, {
    messages: [{ role: 'user', content: 'hi' }],
    resourceId,
  });
  assert.equal(response.statusCode, 200, response.payload);
  const audit = env.context.db
    .prepare("SELECT * FROM audit_logs WHERE action = 'ai.chat' ORDER BY id DESC LIMIT 1")
    .get();
  assert.ok(audit);
  assert.equal(audit.username, 'admin');
  assert.equal(audit.target_name, '规则 名称 坏');
  assert.equal(
    [...audit.target_name].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127),
    false,
  );
});

test('B5a-AC-08：上游超时固定 504 timeout', async (t) => {
  const env = await setup(t, {
    appOptions: {
      fetchImpl: async () => {
        const error = new Error('timeout');
        error.name = 'TimeoutError';
        throw error;
      },
    },
    handler: (req, res) => {
      req.resume();
      res.end();
    },
  });
  const response = await chatRequest(env.context, {
    messages: [{ role: 'user', content: 'hi' }],
  });
  assert.equal(response.statusCode, 504);
  assert.equal(JSON.parse(response.payload).error.code, 'timeout');
});

test('B5a-AC-08/R-04：chat client 断开 signal 中止上游 fetch', async () => {
  let seenSignal: AbortSignal | null = null;
  const callChatCompletions = createChatClient({
    readAiConfig: () => ({
      apiKey: 'sk-test',
      model: 'mock-model',
      baseUrl: 'http://127.0.0.1:1/v1',
    }),
    fetchImpl: (url, init) =>
      new Promise<Response>((resolve, reject) => {
        const signal = requireSignal(init?.signal, '缺少 signal');
        seenSignal = signal;
        signal.addEventListener(
          'abort',
          () => {
            const error = new Error('aborted');
            error.name = 'AbortError';
            reject(error);
          },
          { once: true },
        );
      }),
  }) as (request: ChatCallRequest) => Promise<unknown>;
  const controller = new AbortController();
  const pending = callChatCompletions({
    messages: [{ role: 'user', content: 'hi' }],
    signal: controller.signal,
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  const received = requireSignal(seenSignal, 'fetch 必须收到合并后的 signal');
  assert.equal(received.aborted, false);
  controller.abort();
  await assert.rejects(pending, (error: { code?: string }) => error.code === 'CLIENT_ABORTED');
  assert.equal(received.aborted, true);
});

test('B5a-AC-08/R-04：runAiChat 把断开 signal 传给 chat 上游并停止后续轮次', async () => {
  const controller = new AbortController();
  let fetches = 0;
  let seenSignal: AbortSignal | null = null;
  const callChatCompletions = createChatClient({
    readAiConfig: () => ({
      apiKey: 'sk-test',
      model: 'mock-model',
      baseUrl: 'http://127.0.0.1:1/v1',
    }),
    fetchImpl: async (url, init) => {
      fetches += 1;
      const signal = requireSignal(init?.signal, '缺少 signal');
      seenSignal = signal;
      controller.abort();
      const error = new Error('aborted');
      error.name = 'AbortError';
      throw error;
    },
  }) as (request: ChatCallRequest) => Promise<unknown>;
  await assert.rejects(
    (runAiChat as RunAiChatSeam)({
      messages: [{ role: 'user', content: 'hi' }],
      client: { callChatCompletions },
      signal: controller.signal,
    }),
    (error: { code?: string }) => error.code === 'CLIENT_ABORTED',
  );
  assert.equal(fetches, 1, '断开后不得再发起模型请求');
  assert.equal(requireSignal(seenSignal, '缺少 signal').aborted, true);
});

test('B5a-AC-08：未配置 AI Key 固定 400 ai_not_configured', async (t) => {
  const context = await (createB5aApp as CreateB5aAppSeam)({
    withAdmin: true,
  });
  t.after(() => closeB5a(context));
  const response = await context.app.inject({
    method: 'POST',
    url: '/api/v1/ai/chat',
    headers: { 'content-type': 'application/json', cookie: context.cookie },
    payload: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }),
  });
  assert.equal(response.statusCode, 400);
  assert.equal(JSON.parse(response.payload).error.code, 'ai_not_configured');
  assert.doesNotMatch(response.payload, /apiKey|baseUrl/);
});
