// C1：A11 助手固定安全文案 / A24 Legacy 与工具 kind 白名单统一 / A25 Legacy 任务预算 deadline。
import assert from 'node:assert/strict';
import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { encryptCiphertext } from '../src/platform/crypto.js';
import { HttpError } from '../src/infra/errors.js';
import {
  AGENT_REQUEST_TIMEOUT_MS,
  getAiTaskBudget,
  runAiChat,
  runLegacyAiChat,
} from '../src/modules/ai-assistant/core.js';
import {
  finalizeAgentResult,
  normalizeNewResource,
  toLegacyResult,
} from '../src/modules/ai-assistant/result.js';
import { buildSystemPrompt } from '../src/modules/ai-assistant/prompt.js';
import {
  toolProposeCreateResource,
  toolProposeUpdateResource,
} from '../src/modules/ai-tools/tools/admin.js';
import { AI_TOOL_SPEC_DEFINITIONS } from '../src/modules/ai-tools/definitions/index.js';
import { closeB5a, createB5aApp, setupAdmin } from './helpers/b5a-app.ts';

type AgentError = Error & { status?: number; code?: string };
type ChatCall = {
  messages: unknown[];
  tools?: unknown;
  toolChoice?: unknown;
  timeoutMs?: number;
  signal?: AbortSignal | null;
};
type ChatReply = {
  content: string;
  toolCalls?: Array<{ id: string; name: string; arguments: string }>;
  usage?: unknown;
  model?: string;
};
type BudgetOut = {
  task?: string;
  stopReason?: string;
  rounds?: number;
  toolCalls?: number;
  elapsedMs?: number;
};
type ChatResult = {
  reply?: string;
  actions?: unknown[];
  steps?: Array<{ name?: string }>;
  newResource?: { kind?: string; slug?: string } | null;
  proposal?: unknown;
  budget?: BudgetOut;
  model?: unknown;
  usage?: unknown;
};
type LegacyCall = { messages: unknown[]; timeoutMs?: number; signal?: AbortSignal | null };
type LegacyOut = ChatResult & {
  steps?: unknown[];
  budget?: BudgetOut;
};
type CreateResult = {
  ok: boolean;
  error?: string;
  errors?: unknown[];
  actions?: unknown[];
  actionId?: string;
  resource?: { kind?: string; slug?: string; ruleType?: string };
};
type ActionRecord = Record<string, unknown>;
type SlugSeam = {
  resourceSlugTaken: (slug: string) => boolean;
  assertSubmittedResourceSlug: (value: unknown) => string;
  findResourceById?: (id: unknown) => unknown;
  findResourceBySlug?: (slug: unknown) => unknown;
};
type InjectResult = { statusCode: number; payload: string; headers: Record<string, string> };
type InjectOptions = {
  method: string;
  url: string;
  headers?: Record<string, string>;
  payload?: string;
};
type AppWithInject = { inject: (options: InjectOptions) => Promise<InjectResult> };
type SqlStatement = {
  get: (...params: unknown[]) => Record<string, unknown> | undefined;
  all: (...params: unknown[]) => Array<Record<string, unknown>>;
  run: (...params: unknown[]) => unknown;
};
type AppDb = { prepare: (sql: string) => SqlStatement };
type HttpEnv = {
  app: AppWithInject;
  db: AppDb;
  cookie: string;
  accessLogs: unknown[];
};

const FIXED_REPLY = '工具执行完成，但最终回复生成失败，请稍后重试。';
const CREATOR_ERROR = 'AI 助手不能创建 AI 模型资源';
const KIND_ERROR = 'kind 必须是 rules、tvbox_json、legado_book_source、opml 或 raw';
const TIMEOUT_REPLY = '任务时间预算已用尽，未能生成回复，请稍后重试。';
const KIND_CONTENTS: Record<string, string> = {
  rules: 'DOMAIN-SUFFIX,example.com,PROXY',
  tvbox_json: JSON.stringify({
    sites: [{ key: 'demo', name: 'Demo', type: 1, api: 'https://93.184.216.34/api' }],
  }),
  legado_book_source: JSON.stringify([
    { bookSourceName: '源', bookSourceUrl: 'https://93.184.216.34', bookSourceType: 0 },
  ]),
  opml: JSON.stringify({
    version: 1,
    title: '清单',
    feeds: [{ title: 'Feed', xmlUrl: 'https://93.184.216.34/feed.xml' }],
  }),
  raw: 'hello',
};
const KIND_PREFIX: Record<string, string> = {
  rules: 'rules-',
  tvbox_json: 'tvbox-',
  legado_book_source: 'booksrc-',
  opml: 'opml-',
  raw: 'raw-',
};

function createChatStub(steps: Array<ChatReply | Error | ((call: ChatCall) => ChatReply)>) {
  const calls: ChatCall[] = [];
  const client = {
    callChatCompletions: async (call: ChatCall) => {
      calls.push(call);
      const step = steps[Math.min(calls.length - 1, steps.length - 1)];
      if (typeof step === 'function') return step(call);
      if (step instanceof Error) throw step;
      if (!step) throw new Error('missing scripted response');
      return step;
    },
  };
  return { calls, client };
}

function createSlugSeam(overrides: Partial<SlugSeam> = {}): SlugSeam {
  return {
    resourceSlugTaken: () => false,
    assertSubmittedResourceSlug: (value) => (typeof value === 'string' ? value.trim() : ''),
    ...overrides,
  };
}

function createWith(args: Record<string, unknown>, seam: SlugSeam = createSlugSeam()) {
  const actions: ActionRecord[] = [];
  const result = toolProposeCreateResource(args, {
    data: seam,
    actions,
  }) as unknown as CreateResult;
  return { result, actions };
}

function sendJson(res: ServerResponse, status: number, body: unknown) {
  const payload = Buffer.from(JSON.stringify(body));
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': payload.length });
  res.end(payload);
}

function completion(content: string) {
  return {
    choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 2, completion_tokens: 2 },
    model: 'mock-model',
  };
}

function toolCallResponse(name: string, args: Record<string, unknown>) {
  return {
    choices: [
      {
        message: {
          role: 'assistant',
          content: '',
          tool_calls: [
            { id: 'call_1', type: 'function', function: { name, arguments: JSON.stringify(args) } },
          ],
        },
        finish_reason: 'tool_calls',
      },
    ],
    usage: { prompt_tokens: 2, completion_tokens: 2 },
    model: 'mock-model',
  };
}

async function setupHttpChat(
  t: TestContext,
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<HttpEnv> {
  const upstream = http.createServer(handler);
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const port = (upstream.address() as AddressInfo).port;
  const accessLogs: unknown[] = [];
  const createApp = createB5aApp as unknown as (options: Record<string, unknown>) => Promise<{
    app: AppWithInject;
    db: AppDb;
    dir: string;
    key: Buffer | null;
  }>;
  const context = await createApp({
    withAdmin: false,
    accessLogSink: (record: unknown) => accessLogs.push(record),
    seed: ({ db, key }: { db: AppDb; key: Buffer | null }) => {
      assert.ok(key, 'secret.key 未生成');
      const set = (name: string, value: string) =>
        db.prepare('INSERT INTO settings (key,value) VALUES (?,?)').run(name, value);
      set('ai_base_url', `http://127.0.0.1:${port}/v1`);
      set('ai_model', 'mock-model');
      set('ai_api_key', encryptCiphertext(key, 'sk-assistant'));
    },
  });
  const { cookie } = await (setupAdmin as unknown as (app: unknown) => Promise<{ cookie: string }>)(
    context.app,
  );
  t.after(async () => {
    upstream.closeAllConnections?.();
    await (closeB5a as unknown as (value: unknown) => Promise<unknown>)(context);
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  });
  return { app: context.app, db: context.db, cookie, accessLogs };
}

function postChat(env: HttpEnv) {
  return env.app.inject({
    method: 'POST',
    url: '/api/v1/ai/chat',
    headers: { 'content-type': 'application/json', cookie: env.cookie },
    payload: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }),
  });
}

test('A11：工具后最终请求失败返回固定安全文案并保留提案/steps', async () => {
  const scripted = createChatStub([
    {
      content: '',
      toolCalls: [
        {
          id: 'call_1',
          name: 'propose_create_resource',
          arguments: JSON.stringify({
            kind: 'rules',
            name: '规则A',
            content: 'DOMAIN-SUFFIX,example.com,PROXY',
          }),
        },
      ],
      usage: { prompt_tokens: 1, completion_tokens: 1 },
    },
    new HttpError(
      502,
      'AI 接口返回 502：https://canary.upstream.example/v1 sk-canary-123 body-canary',
    ),
    new Error('fallback-canary https://fallback.example body-fallback-canary'),
  ]);
  const result = (await runAiChat({
    messages: [{ role: 'user', content: '建个规则' }],
    client: scripted.client,
    data: createSlugSeam(),
    clock: () => 1000,
  })) as unknown as ChatResult;
  assert.equal(result.reply, FIXED_REPLY);
  assert.equal(result.actions?.length, 1);
  assert.equal(result.newResource?.kind, 'rules');
  assert.equal(result.steps?.[0]?.name, 'propose_create_resource');
  assert.equal(result.budget?.stopReason, 'error');
  const serialized = JSON.stringify(result);
  assert.doesNotMatch(serialized, /sk-canary|fallback-canary|body-canary|canary\.upstream/);
  assert.doesNotMatch(serialized, /fallback\.example/);
});

test('A11：4xx/5xx/网络/超时失败均返回固定安全文案', async () => {
  const errors: Error[] = [
    new HttpError(502, 'AI 接口返回 401：sk-a https://a.example body-a'),
    new HttpError(504, 'AI 接口请求超时，请检查接口地址或网络'),
    new Error('network canary https://net.example body-net'),
    Object.assign(new Error('timeout canary'), { name: 'TimeoutError' }),
  ];
  for (const error of errors) {
    const scripted = createChatStub([
      {
        content: '',
        toolCalls: [{ id: 'c1', name: 'get_app_help', arguments: '{}' }],
      },
      error,
      error,
    ]);
    const result = (await runAiChat({
      messages: [{ role: 'user', content: 'hi' }],
      client: scripted.client,
      clock: () => 1000,
    })) as unknown as ChatResult;
    assert.equal(result.reply, FIXED_REPLY);
    assert.doesNotMatch(JSON.stringify(result), /canary|sk-a|a\.example|net\.example/);
  }
});

test('A11：二次补答成功时使用补答内容，不替换为固定失败文案', async () => {
  const scripted = createChatStub([
    { content: '', toolCalls: [{ id: 'c1', name: 'get_app_help', arguments: '{}' }] },
    new HttpError(502, 'canary sk-a https://a.example body-a'),
    { content: '这是补答内容' },
  ]);
  const result = (await runAiChat({
    messages: [{ role: 'user', content: 'hi' }],
    client: scripted.client,
    clock: () => 1000,
  })) as unknown as ChatResult;
  assert.equal(result.reply, '这是补答内容');
  assert.equal(result.budget?.stopReason, 'error');
  assert.doesNotMatch(JSON.stringify(result), /canary|sk-a|a\.example/);
});

test('A11：未调用工具的普通失败与客户端中断不回归', async () => {
  const failure = new HttpError(502, 'upstream canary sk-x https://x.example body-x');
  const ordinary = createChatStub([failure]);
  await assert.rejects(
    runAiChat({
      messages: [{ role: 'user', content: 'hi' }],
      client: ordinary.client,
      clock: () => 1000,
    }),
    (err: unknown) => err === failure,
  );
  const controller = new AbortController();
  controller.abort();
  const aborted = createChatStub([]);
  await assert.rejects(
    runAiChat({
      messages: [{ role: 'user', content: 'hi' }],
      client: aborted.client,
      signal: controller.signal,
      clock: () => 1000,
    }),
    (err: unknown) => (err as AgentError).code === 'CLIENT_ABORTED',
  );
});

test('A11：工具后请求失败但客户端已断开仍按 CLIENT_ABORTED 处理', async () => {
  const controller = new AbortController();
  let calls = 0;
  const client = {
    callChatCompletions: async () => {
      calls += 1;
      if (calls === 1) {
        return { content: '', toolCalls: [{ id: 'c1', name: 'get_app_help', arguments: '{}' }] };
      }
      controller.abort();
      throw new Error('abort-canary');
    },
  };
  await assert.rejects(
    runAiChat({
      messages: [{ role: 'user', content: 'hi' }],
      client,
      signal: controller.signal,
      clock: () => 1000,
    }),
    (err: unknown) => (err as AgentError).code === 'CLIENT_ABORTED',
  );
});

test('A11：HTTP 工具后最终请求失败返回固定文案且审计/日志无上游信息', async (t) => {
  let calls = 0;
  const env = await setupHttpChat(t, (req, res) => {
    req.resume();
    req.on('end', () => {
      calls += 1;
      if (calls === 1) {
        return sendJson(
          res,
          200,
          toolCallResponse('propose_create_resource', {
            kind: 'rules',
            name: 'HTTP 规则',
            content: 'DOMAIN-SUFFIX,example.com,PROXY',
          }),
        );
      }
      sendJson(res, 500, {
        error: {
          message: 'sk-http-canary-123 https://canary.http.example/v1 body-http-canary',
        },
      });
    });
  });
  const response = await postChat(env);
  assert.equal(response.statusCode, 200, response.payload);
  const result = JSON.parse(response.payload) as {
    reply: string;
    actions: Array<{ kind: string }>;
    newResource: { kind: string; slug: string } | null;
    steps: Array<{ name: string }>;
    budget: { stopReason: string };
  };
  assert.equal(result.reply, FIXED_REPLY);
  assert.equal(result.actions.length, 1);
  assert.equal(result.actions[0]?.kind, 'rules');
  assert.equal(result.newResource?.kind, 'rules');
  assert.equal(Boolean(result.newResource?.slug.startsWith('rules-')), true);
  assert.equal(result.steps[0]?.name, 'propose_create_resource');
  assert.equal(result.budget.stopReason, 'error');
  assert.doesNotMatch(response.payload, /sk-http-canary|canary\.http|body-http-canary/);
  const audits = env.db.prepare("SELECT detail FROM audit_logs WHERE action = 'ai.chat'").all();
  assert.equal(audits.length, 1);
  assert.doesNotMatch(JSON.stringify(audits), /sk-http-canary|canary\.http|body-http-canary/);
  assert.doesNotMatch(JSON.stringify(env.accessLogs), /sk-http-canary|canary\.http/);
});

test('A11：HTTP 二次补答成功使用补答内容，不泄漏上游信息', async (t) => {
  let calls = 0;
  const env = await setupHttpChat(t, (req, res) => {
    req.resume();
    req.on('end', () => {
      calls += 1;
      if (calls === 1) return sendJson(res, 200, toolCallResponse('get_app_help', {}));
      if (calls === 2) {
        return sendJson(res, 500, {
          error: { message: 'sk-fallback-canary https://fallback.http.example body' },
        });
      }
      sendJson(res, 200, completion('这是补答内容'));
    });
  });
  const response = await postChat(env);
  assert.equal(response.statusCode, 200, response.payload);
  const result = JSON.parse(response.payload) as { reply: string; budget: { stopReason: string } };
  assert.equal(result.reply, '这是补答内容');
  assert.equal(result.budget.stopReason, 'error');
  assert.doesNotMatch(response.payload, /sk-fallback-canary|fallback\.http/);
});

test('A11：HTTP 未调用工具的普通失败仍返回既有安全错误映射', async (t) => {
  const env = await setupHttpChat(t, (req, res) => {
    req.resume();
    sendJson(res, 500, {
      error: { message: 'sk-plain-canary https://plain.http.example body-plain' },
    });
  });
  const response = await postChat(env);
  assert.equal(response.statusCode, 502);
  assert.equal(JSON.parse(response.payload).error.code, 'upstream_error');
  assert.doesNotMatch(response.payload, /sk-plain-canary|plain\.http|body-plain/);
});

test('A24：工具路径 5 类白名单（含 opml）均生成提案', () => {
  for (const [kind, content] of Object.entries(KIND_CONTENTS)) {
    const { result, actions } = createWith({
      kind,
      name: `测试${kind}`,
      content,
      rule_type: kind === 'rules' ? 'proxy' : undefined,
    });
    assert.equal(result.ok, true, `${kind}: ${JSON.stringify(result)}`);
    assert.equal(actions.length, 1, kind);
    assert.equal(actions[0]?.kind, kind);
    assert.equal(actions[0]?.type, 'create');
    assert.equal(String(actions[0]?.slug).startsWith(KIND_PREFIX[kind]), true);
    if (kind === 'rules') assert.equal(actions[0]?.ruleType, 'proxy');
  }
});

test('A24：工具路径拒绝 ai_model/未知/空 kind 且不降级 raw、无副作用', () => {
  let seamCalls = 0;
  const seam = {
    resourceSlugTaken: () => {
      seamCalls += 1;
      return false;
    },
    assertSubmittedResourceSlug: () => {
      seamCalls += 1;
      return '';
    },
  };
  const cases: Array<[Record<string, unknown>, string]> = [
    [{ kind: 'ai_model', content: 'x' }, CREATOR_ERROR],
    [{ kind: 'evil', content: 'x' }, KIND_ERROR],
    [{ kind: '', content: 'x' }, KIND_ERROR],
    [{ content: 'x' }, KIND_ERROR],
    [{ kind: 123, content: 'x' }, KIND_ERROR],
  ];
  for (const [args, error] of cases) {
    const actions: unknown[] = [];
    const result = toolProposeCreateResource(args, {
      data: seam,
      actions,
    }) as unknown as CreateResult;
    assert.equal(result.ok, false, JSON.stringify(args));
    assert.equal(result.error, error);
    assert.equal(actions.length, 0);
  }
  assert.equal(seamCalls, 0);
});

test('A24：propose_update_resource 继续拒绝 ai_model', () => {
  const actions: unknown[] = [];
  const target = { id: 3, name: 'AI', slug: 'ai-x', kind: 'ai_model', revision: 1 };
  const seam = createSlugSeam({
    findResourceById: () => target,
    findResourceBySlug: () => null,
  });
  const result = toolProposeUpdateResource(
    { resource_id: 3, content: 'x' },
    { data: seam, actions },
  ) as unknown as CreateResult;
  assert.equal(result.ok, false);
  assert.equal(result.error, 'AI 模型资源涉及密钥，AI 助手不能修改');
  assert.equal(actions.length, 0);
});

test('A24：工具 schema、描述与 Legacy/新建提示统一 5 类且不含 ai_model', () => {
  const spec = AI_TOOL_SPEC_DEFINITIONS.find(
    (item) => item.function.name === 'propose_create_resource',
  );
  assert.ok(spec);
  const params = spec.function.parameters as unknown as {
    properties: { kind: { enum: string[]; description?: string } };
  };
  assert.deepEqual(params.properties.kind.enum, [
    'rules',
    'tvbox_json',
    'legado_book_source',
    'opml',
    'raw',
  ]);
  assert.match(String(spec.function.description), /OPML 订阅清单/);
  assert.match(String(spec.function.description), /白名单 5 类/);
  assert.doesNotMatch(JSON.stringify(params.properties.kind.enum), /ai_model/);
  const legacyPrompt = buildSystemPrompt({ agent: false, resource: null });
  assert.match(legacyPrompt, /### opml（OPML 订阅清单）/);
  assert.match(legacyPrompt, /rules、tvbox_json、legado_book_source、opml、raw/);
  assert.doesNotMatch(legacyPrompt, /ai_model/);
  const agentPrompt = buildSystemPrompt({ agent: true, resource: null });
  assert.match(agentPrompt, /legado_book_source \/ opml \/ raw/);
});

test('A24：Legacy normalizeNewResource 支持 5 类（含 opml）并归一 rules', () => {
  const seam = createSlugSeam();
  for (const [kind, content] of Object.entries(KIND_CONTENTS)) {
    const resource = normalizeNewResource({ kind, name: `N-${kind}`, content }, seam);
    assert.ok(resource, kind);
    assert.equal(resource.kind, kind);
    assert.equal(resource.slug.startsWith(KIND_PREFIX[kind]), true);
    if (kind === 'rules') assert.equal(resource.ruleType, 'proxy');
    if (kind === 'opml') assert.match(resource.slug, /^opml-/);
  }
});

test('A24：Legacy normalizeNewResource 拒绝 ai_model/未知/空 kind', () => {
  const seam = createSlugSeam();
  assert.throws(
    () => normalizeNewResource({ kind: 'ai_model', content: 'x' }, seam),
    (err: AgentError) => err.message === CREATOR_ERROR && err.status === 400,
  );
  for (const kind of ['evil', '', undefined, 123]) {
    assert.throws(
      () => normalizeNewResource({ kind, content: 'x' }, seam),
      (err: AgentError) => err.message === KIND_ERROR,
    );
  }
});

test('A24：toLegacyResult 处理非法 kind 不 500 且 newResource 为空', () => {
  const seam = createSlugSeam();
  const aiParsed = { reply: '已创建', new_resource: { kind: 'ai_model', content: '{}' } };
  const ai = toLegacyResult(aiParsed, JSON.stringify(aiParsed), {
    resource: null,
    data: seam,
  }) as unknown as ChatResult;
  assert.equal(ai.newResource, null);
  assert.equal(ai.reply, CREATOR_ERROR);
  assert.deepEqual(ai.actions, []);
  const unknownParsed = { reply: '已创建', new_resource: { kind: 'evil', content: 'c' } };
  const unknown = toLegacyResult(unknownParsed, JSON.stringify(unknownParsed), {
    resource: null,
    data: seam,
  }) as unknown as ChatResult;
  assert.equal(unknown.newResource, null);
  assert.equal(unknown.reply, KIND_ERROR);
  const emptyParsed = { reply: 'x', new_resource: { kind: '', content: 'c' } };
  const empty = toLegacyResult(emptyParsed, JSON.stringify(emptyParsed), {
    resource: null,
    data: seam,
  }) as unknown as ChatResult;
  assert.equal(empty.newResource, null);
  assert.equal(empty.reply, KIND_ERROR);
});

test('A24：finalizeAgentResult 5 类合法与非法 kind 处理', () => {
  const seam = createSlugSeam();
  const okParsed = {
    reply: '生成清单',
    new_resource: { kind: 'opml', name: '清单', content: KIND_CONTENTS.opml },
  };
  const ok = finalizeAgentResult({
    finalText: JSON.stringify(okParsed),
    ctx: { actions: [] },
    resource: null,
    data: seam,
  }) as unknown as ChatResult;
  assert.equal(ok.reply, '生成清单');
  assert.equal(ok.newResource?.kind, 'opml');
  assert.match(String(ok.newResource?.slug), /^opml-/);
  const aiParsed = { reply: '已创建', new_resource: { kind: 'ai_model', content: '{}' } };
  const ai = finalizeAgentResult({
    finalText: JSON.stringify(aiParsed),
    ctx: { actions: [] },
    resource: null,
    data: seam,
  }) as unknown as ChatResult;
  assert.equal(ai.newResource, null);
  assert.equal(ai.reply, CREATOR_ERROR);
  const unknownParsed = { reply: '已创建', new_resource: { kind: 'evil', content: 'x' } };
  const unknown = finalizeAgentResult({
    finalText: JSON.stringify(unknownParsed),
    ctx: { actions: [] },
    resource: null,
    data: seam,
  }) as unknown as ChatResult;
  assert.equal(unknown.newResource, null);
  assert.equal(unknown.reply, KIND_ERROR);
});

test('A24：工具路径与 Legacy 路径非法 kind 错误文案一致', () => {
  const seam = createSlugSeam();
  for (const kind of ['ai_model', 'evil', '']) {
    const { result, actions } = createWith({ kind, content: 'x' }, seam);
    const parsed = { reply: 'x', new_resource: { kind, content: 'x' } };
    const legacy = toLegacyResult(parsed, JSON.stringify(parsed), {
      resource: null,
      data: seam,
    }) as unknown as ChatResult;
    assert.equal(result.ok, false);
    assert.equal(actions.length, 0);
    assert.equal(result.error, legacy.reply);
    assert.equal(legacy.newResource, null);
  }
});

function createLegacyClient(
  handler: (call: LegacyCall) => ChatReply | Promise<ChatReply | { content?: string }>,
) {
  const calls: LegacyCall[] = [];
  const client = {
    callChatCompletions: async (call: LegacyCall) => {
      calls.push(call);
      return handler(call);
    },
  };
  return { calls, client };
}

test('A25：Legacy 请求 timeoutMs = min(120000, 任务剩余预算)', async () => {
  const now = 1000;
  const budget = getAiTaskBudget('chat');
  const first = createLegacyClient(() => ({
    content: JSON.stringify({ reply: '旧版回答', proposal: null, new_resource: null }),
    usage: { total_tokens: 1 },
    model: 'legacy-model',
  }));
  const result = (await runLegacyAiChat({
    cleanMessages: [{ role: 'user', content: 'hi' }],
    task: 'chat',
    budget,
    client: first.client,
    deadline: now + 30_000,
    clock: () => now,
  })) as unknown as LegacyOut;
  assert.equal(first.calls[0]?.timeoutMs, 30_000);
  assert.ok((first.calls[0]?.timeoutMs ?? 0) <= 30_000);
  assert.equal(result.reply, '旧版回答');
  assert.equal(result.budget?.stopReason, 'legacy_fallback');
  assert.equal(result.budget?.rounds, 1);
  assert.equal(result.budget?.toolCalls, 0);
  const second = createLegacyClient(() => ({ content: JSON.stringify({ reply: 'ok' }) }));
  await runLegacyAiChat({
    cleanMessages: [{ role: 'user', content: 'hi' }],
    task: 'chat',
    budget,
    client: second.client,
    deadline: now + 500_000,
    clock: () => now,
  });
  assert.equal(second.calls[0]?.timeoutMs, AGENT_REQUEST_TIMEOUT_MS);
  const third = createLegacyClient(() => ({ content: JSON.stringify({ reply: 'ok' }) }));
  await runLegacyAiChat({
    cleanMessages: [{ role: 'user', content: 'hi' }],
    task: 'chat',
    budget,
    client: third.client,
    clock: () => now,
  });
  assert.equal(third.calls[0]?.timeoutMs, AGENT_REQUEST_TIMEOUT_MS);
});

test('A25：剩余预算不足/非有限时不发请求并按 time 收尾', async () => {
  const budget = getAiTaskBudget('chat');
  const deadlines = [999, 1000 + 4999, 1000, Number.NaN, Number.POSITIVE_INFINITY, -5000];
  for (const deadline of deadlines) {
    const stub = createLegacyClient(() => ({ content: JSON.stringify({ reply: 'should-not' }) }));
    const result = (await runLegacyAiChat({
      cleanMessages: [{ role: 'user', content: 'hi' }],
      task: 'chat',
      budget,
      client: stub.client,
      deadline,
      clock: () => 1000,
    })) as unknown as LegacyOut;
    assert.equal(stub.calls.length, 0, `deadline=${String(deadline)}`);
    assert.equal(result.budget?.stopReason, 'time');
    assert.equal(result.budget?.rounds, 0);
    assert.equal(result.budget?.toolCalls, 0);
    assert.equal(result.proposal, null);
    assert.equal(result.newResource, null);
    assert.deepEqual(result.actions, []);
    assert.equal(result.reply, TIMEOUT_REPLY);
    assert.doesNotMatch(JSON.stringify(result), /should-not|upstream|sk-/);
  }
});

test('A25：Legacy 预算耗尽 elapsedMs 从函数开始计时', async () => {
  const ticks = [1000, 1000, 1600];
  const clock = () => ticks.shift() ?? 1600;
  const budget = getAiTaskBudget('chat');
  const stub = createLegacyClient(() => ({ content: '{}' }));
  const result = (await runLegacyAiChat({
    cleanMessages: [{ role: 'user', content: 'hi' }],
    task: 'chat',
    budget,
    client: stub.client,
    deadline: 1000 + 4999,
    clock,
  })) as unknown as LegacyOut;
  assert.equal(stub.calls.length, 0);
  assert.equal(result.budget?.elapsedMs, 600);
});

test('A25：客户端断开 signal 生效且优先于预算耗尽收尾', async () => {
  const budget = getAiTaskBudget('chat');
  const preAborted = new AbortController();
  preAborted.abort();
  const stub = createLegacyClient(() => ({ content: '{}' }));
  await assert.rejects(
    runLegacyAiChat({
      cleanMessages: [{ role: 'user', content: 'hi' }],
      task: 'chat',
      budget,
      client: stub.client,
      signal: preAborted.signal,
      deadline: 999,
      clock: () => 1000,
    }),
    (err: unknown) => (err as AgentError).code === 'CLIENT_ABORTED',
  );
  assert.equal(stub.calls.length, 0);
  const controller = new AbortController();
  let seen: AbortSignal | null | undefined;
  const inflight = createLegacyClient(
    (call) =>
      new Promise((_, reject) => {
        seen = call.signal;
        call.signal?.addEventListener('abort', () => reject(new Error('abort-canary')));
      }),
  );
  const pending = runLegacyAiChat({
    cleanMessages: [{ role: 'user', content: 'hi' }],
    task: 'chat',
    budget,
    client: inflight.client,
    signal: controller.signal,
    clock: () => 1000,
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  controller.abort();
  await assert.rejects(pending, (err: unknown) => {
    const view = err as AgentError;
    assert.equal(view.code, 'CLIENT_ABORTED');
    assert.doesNotMatch(String(view.message), /abort-canary/);
    return true;
  });
  assert.equal(seen, controller.signal);
});

test('A25：runAiChat 触发 Legacy 回退时传入任务剩余预算并保留 legacy_fallback', async () => {
  let now = 1000;
  const calls: ChatCall[] = [];
  const client = {
    callChatCompletions: async (call: ChatCall) => {
      calls.push(call);
      if (calls.length === 1) {
        now = 160_000;
        throw new HttpError(400, '400 tools unsupported');
      }
      return {
        content: JSON.stringify({ reply: '旧版回答', proposal: null, new_resource: null }),
        usage: { total_tokens: 2 },
        model: 'legacy',
      };
    },
  };
  const result = (await runAiChat({
    messages: [{ role: 'user', content: 'hi' }],
    client,
    clock: () => now,
  })) as unknown as ChatResult;
  assert.equal(calls.length, 2);
  assert.equal(calls[0]?.timeoutMs, 120_000);
  assert.equal(calls[1]?.timeoutMs, 11_000);
  assert.equal(result.reply, '旧版回答');
  assert.equal(result.budget?.stopReason, 'legacy_fallback');
});

test('A25：runAiChat 中任务剩余预算不足时 Legacy 不发请求并按 time 收尾', async () => {
  let now = 1000;
  let calls = 0;
  const client = {
    callChatCompletions: async () => {
      calls += 1;
      now = 168_000;
      throw new HttpError(400, '400 tools unsupported');
    },
  };
  const result = (await runAiChat({
    messages: [{ role: 'user', content: 'hi' }],
    client,
    clock: () => now,
  })) as unknown as ChatResult;
  assert.equal(calls, 1);
  assert.equal(result.reply, TIMEOUT_REPLY);
  assert.equal(result.budget?.stopReason, 'time');
  assert.equal(result.budget?.rounds, 0);
});

test('A25：HTTP Legacy 回退正常成功保留旧版回答', async (t) => {
  const env = await setupHttpChat(t, (req, res) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      const body = JSON.parse(raw || '{}') as { tools?: unknown };
      if (Array.isArray(body.tools) && body.tools.length) {
        return sendJson(res, 400, { error: { message: 'tools unsupported' } });
      }
      sendJson(
        res,
        200,
        completion(JSON.stringify({ reply: '旧版回答', proposal: null, new_resource: null })),
      );
    });
  });
  const response = await postChat(env);
  assert.equal(response.statusCode, 200, response.payload);
  assert.equal(JSON.parse(response.payload).reply, '旧版回答');
});

test('A25：HTTP Legacy 失败走既有安全映射且不泄漏上游信息', async (t) => {
  const env = await setupHttpChat(t, (req, res) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      const body = JSON.parse(raw || '{}') as { tools?: unknown };
      if (Array.isArray(body.tools) && body.tools.length) {
        return sendJson(res, 400, { error: { message: 'tools unsupported' } });
      }
      sendJson(res, 500, {
        error: {
          message: 'sk-legacy-canary https://legacy.upstream.example/v1 body-legacy-canary',
        },
      });
    });
  });
  const response = await postChat(env);
  assert.equal(response.statusCode, 502, response.payload);
  assert.equal(JSON.parse(response.payload).error.code, 'upstream_error');
  assert.doesNotMatch(response.payload, /sk-legacy-canary|legacy\.upstream|body-legacy-canary/);
});
