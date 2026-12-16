// A8：test_ai_model 多行/多端点、按行选择、正确上游模型名、总 deadline 与错误脱敏（全用本机回环桩）。
import assert from 'node:assert/strict';
import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { toolTestAiModel } from '../src/modules/ai-tools/tools/ai.js';
import { testAiUpstream } from '../src/modules/ai-gateway/test-upstream.js';
import { createB5aToolData } from '../src/modules/b5a/ai-chat/tool-data.js';
import { HttpError } from '../src/infra/errors.js';
import type { PlatformDatabase } from '../src/types/db.js';

type TestAiUpstreamInput = Parameters<typeof testAiUpstream>[0];
type EndpointOut = {
  name: string;
  type: string;
  ok: boolean;
  status: number;
  latencyMs: number;
  error?: string;
};
type RowOut = {
  rowIndex: number;
  model: string;
  mappings: string[];
  upstreamModel: string;
  type: string;
  enabled: boolean;
  supported: boolean;
  ok: boolean;
  error?: string;
  endpoints: EndpointOut[];
};
type FlatOut = {
  rowIndex: number;
  upstreamModel: string;
  model: string;
  endpointName: string;
  type: string;
  ok: boolean;
  status: number;
  latencyMs: number;
  error?: string;
};
type ToolOutput = {
  ok: boolean;
  error?: string;
  message?: string;
  baseUrlHost?: string;
  total?: number;
  succeeded?: number;
  failed?: number;
  rows?: RowOut[];
  results?: FlatOut[];
};
type AiRequestView = {
  model?: unknown;
  modelType?: unknown;
  endpoints?: Array<{ type?: unknown; path?: unknown }>;
};
type UpstreamRequest = {
  resource?: unknown;
  ai?: AiRequestView;
  signal?: unknown;
  deadlineAt?: unknown;
  endpointTimeoutMs?: unknown;
  now?: unknown;
};
type UpstreamCall = {
  path: string;
  method: string;
  model: string;
  authorization: string | undefined;
};
type Responder = (call: UpstreamCall, res: ServerResponse) => void;
type ToolResource = {
  id: number;
  name: string;
  slug: string;
  kind: string;
  enabled: boolean;
  ai: Record<string, unknown>;
};

const VIDEO_ERROR = '视频类型暂不支持连接测试；请用 /v1/videos 创建任务验证';
const nativeFetch = globalThis.fetch;

async function loopbackFetch(input: string | URL | Request, init?: RequestInit) {
  const parsed = new URL(String(input));
  assert.equal(parsed.hostname, '127.0.0.1');
  return nativeFetch(input, init);
}

function sendJson(res: ServerResponse, status: number, body: unknown) {
  const payload = Buffer.from(JSON.stringify(body));
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': payload.length });
  res.end(payload);
}

function successResponder(call: UpstreamCall, res: ServerResponse) {
  if (call.path.endsWith('/chat/completions')) {
    return sendJson(res, 200, { choices: [{ message: { role: 'assistant', content: 'ok' } }] });
  }
  if (call.path.endsWith('/responses'))
    return sendJson(res, 200, { object: 'response', output: [] });
  if (call.path.endsWith('/embeddings')) {
    return sendJson(res, 200, { data: [{ embedding: [0.1] }] });
  }
  return sendJson(res, 200, { ok: true });
}

function failingResponses(call: UpstreamCall, res: ServerResponse) {
  if (!call.path.endsWith('/responses')) return successResponder(call, res);
  return sendJson(res, 500, {
    error: {
      message: 'body-canary sk-upstream-secret-123 https://canary.internal.example/v1',
    },
  });
}

async function startUpstream(t: TestContext, responder: Responder) {
  const calls: UpstreamCall[] = [];
  const server = http.createServer((req: IncomingMessage, res: ServerResponse) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      let model: string;
      try {
        model = String((JSON.parse(raw || '{}') as { model?: unknown }).model ?? '');
      } catch {
        model = '';
      }
      const call: UpstreamCall = {
        path: req.url || '',
        method: req.method || '',
        model,
        authorization: req.headers.authorization,
      };
      calls.push(call);
      responder(call, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  );
  const port = (server.address() as AddressInfo).port;
  return { baseUrl: `http://127.0.0.1:${port}`, calls };
}

function multiRowModels() {
  return [
    {
      model: 'upstream-chat-a',
      mappings: ['alias-chat-a'],
      enabled: true,
      type: 'chat',
      endpoints: [
        { name: 'openai-main', type: 'openai', path: '/v1/chat/completions', method: 'POST' },
        { name: 'responses', type: 'openai-response', path: '/v1/responses', method: 'POST' },
      ],
    },
    {
      model: 'upstream-disabled',
      mappings: ['alias-disabled'],
      enabled: false,
      type: 'chat',
      endpoints: [
        { name: 'disabled-main', type: 'openai', path: '/v1/chat/completions', method: 'POST' },
      ],
    },
    {
      model: 'upstream-emb',
      mappings: ['alias-emb'],
      enabled: true,
      type: 'embedding',
      endpoints: [{ name: 'emb', type: 'embeddings', path: '/v1/embeddings', method: 'POST' }],
    },
    {
      model: 'upstream-video',
      mappings: ['alias-video'],
      enabled: true,
      type: 'video',
      endpoints: [{ name: 'video', type: 'openai-video', path: '/v1/videos', method: 'POST' }],
    },
  ];
}

function makeResource(baseUrl: string, models: unknown[], extra: Record<string, unknown> = {}) {
  const ai = {
    protocol: 'openai',
    baseUrl,
    model: 'mirror-alias',
    modelType: 'chat',
    models,
    auth: 'auto',
    hasKey: true,
    endpoints: [
      { name: 'resource-legacy', type: 'openai', path: '/v1/chat/completions', method: 'POST' },
    ],
    ...extra,
  };
  return { id: 7, name: 'AI 多行', slug: 'ai-multi', kind: 'ai_model', enabled: true, ai };
}

function createSeam(resource: ToolResource, key: string | null = 'sk-test-key') {
  const requests: UpstreamRequest[] = [];
  const data = {
    findResourceById: (id: unknown) => (Number(id) === resource.id ? resource : null),
    findResourceBySlug: (slug: unknown) => (slug === resource.slug ? resource : null),
    testAiUpstream: async (request: UpstreamRequest) => {
      requests.push(request);
      return testAiUpstream({
        ...request,
        resolveKey: () => (key ? { key } : null),
        fetchImpl: loopbackFetch,
      } as unknown as TestAiUpstreamInput);
    },
  };
  return { data, requests };
}

function createStubSeam(
  resource: ToolResource,
  handler: (request: UpstreamRequest, index: number) => unknown,
) {
  const requests: UpstreamRequest[] = [];
  const data = {
    findResourceById: (id: unknown) => (Number(id) === resource.id ? resource : null),
    findResourceBySlug: (slug: unknown) => (slug === resource.slug ? resource : null),
    testAiUpstream: async (request: UpstreamRequest) => {
      requests.push(request);
      return handler(request, requests.length - 1);
    },
  };
  return { data, requests };
}

async function invoke(
  args: Record<string, unknown>,
  resource: ToolResource,
  seam: unknown,
  clock?: () => number,
): Promise<ToolOutput> {
  const ctx: Record<string, unknown> = { data: seam, io: { signal: null } };
  if (clock) ctx.clock = clock;
  const result = await toolTestAiModel({ resource_id: resource.id, ...args }, ctx);
  return result as unknown as ToolOutput;
}

test('A8：默认遍历启用行与端点，按 row.model 测试并标注 video', async (t) => {
  const upstream = await startUpstream(t, successResponder);
  const resource = makeResource(upstream.baseUrl, multiRowModels());
  const seam = createSeam(resource);
  const output = await invoke({}, resource, seam.data);
  assert.deepEqual(
    upstream.calls.map((call) => [call.path, call.model]),
    [
      ['/v1/chat/completions', 'upstream-chat-a'],
      ['/v1/responses', 'upstream-chat-a'],
      ['/v1/embeddings', 'upstream-emb'],
    ],
  );
  assert.ok(upstream.calls.every((call) => call.authorization === 'Bearer sk-test-key'));
  assert.equal(output.ok, false);
  assert.equal(output.baseUrlHost, '127.0.0.1');
  assert.equal(output.rows?.length, 3);
  assert.deepEqual(
    output.rows?.map((row) => row.rowIndex),
    [0, 2, 3],
  );
  assert.equal(output.rows?.[0]?.ok, true);
  assert.equal(output.rows?.[0]?.model, 'alias-chat-a');
  assert.equal(output.rows?.[0]?.upstreamModel, 'upstream-chat-a');
  assert.equal(output.rows?.[0]?.endpoints?.length, 2);
  assert.equal(output.rows?.[1]?.ok, true);
  assert.equal(output.rows?.[2]?.supported, false);
  assert.equal(output.rows?.[2]?.error, VIDEO_ERROR);
  assert.equal(output.total, 4);
  assert.equal(output.succeeded, 3);
  assert.equal(output.failed, 1);
  assert.match(String(output.message), /部分测试失败/);
  assert.equal(seam.requests[0]?.ai?.model, 'upstream-chat-a');
  assert.equal(seam.requests[0]?.ai?.modelType, 'chat');
  assert.equal(typeof seam.requests[0]?.deadlineAt, 'number');
});

test('A8：按 row_index 只测唯一命中行，全部成功时整体 ok true', async (t) => {
  const upstream = await startUpstream(t, successResponder);
  const resource = makeResource(upstream.baseUrl, multiRowModels());
  const seam = createSeam(resource);
  const output = await invoke({ row_index: 0 }, resource, seam.data);
  assert.deepEqual(
    upstream.calls.map((call) => call.path),
    ['/v1/chat/completions', '/v1/responses'],
  );
  assert.equal(output.ok, true);
  assert.equal(output.message, '上游测试通过');
  assert.equal(output.error, undefined);
  assert.equal(output.rows?.length, 1);
  assert.equal(output.rows?.[0]?.rowIndex, 0);
  assert.equal(output.rows?.[0]?.enabled, true);
  assert.equal(output.total, 2);
  assert.equal(output.succeeded, 2);
  assert.equal(output.failed, 0);
  assert.ok(seam.requests.every((request) => request.ai?.model === 'upstream-chat-a'));
});

test('A8：按 model 匹配对外名与上游模型名，命中后使用 row.model 发请求', async (t) => {
  const upstream = await startUpstream(t, successResponder);
  const resource = makeResource(upstream.baseUrl, multiRowModels());
  const seam = createSeam(resource);
  const byMapping = await invoke({ model: 'alias-emb' }, resource, seam.data);
  assert.equal(byMapping.ok, true);
  assert.equal(byMapping.rows?.[0]?.model, 'alias-emb');
  assert.equal(byMapping.rows?.[0]?.upstreamModel, 'upstream-emb');
  assert.deepEqual(
    upstream.calls.map((call) => [call.path, call.model]),
    [['/v1/embeddings', 'upstream-emb']],
  );
  upstream.calls.length = 0;
  seam.requests.length = 0;
  const byUpstream = await invoke({ model: 'upstream-chat-a' }, resource, seam.data);
  assert.equal(byUpstream.ok, true);
  assert.equal(byUpstream.rows?.[0]?.model, 'alias-chat-a');
  assert.deepEqual(
    upstream.calls.map((call) => call.model),
    ['upstream-chat-a', 'upstream-chat-a'],
  );
  const both = await invoke({ row_index: 0, model: 'alias-chat-a' }, resource, seam.data);
  assert.equal(both.ok, true);
  assert.equal(both.rows?.[0]?.model, 'alias-chat-a');
});

test('A8：非法、停用、不存在与冲突选择器返回可读错误且 0 上游', async (t) => {
  const upstream = await startUpstream(t, successResponder);
  const resource = makeResource(upstream.baseUrl, multiRowModels());
  const seam = createSeam(resource);
  const cases: Array<[Record<string, unknown>, RegExp]> = [
    [{ row_index: -1 }, /row_index/],
    [{ row_index: 1.5 }, /row_index/],
    [{ row_index: '0' }, /row_index/],
    [{ row_index: 99 }, /找不到 row_index/],
    [{ row_index: 1 }, /已停用/],
    [{ model: '' }, /model 不能为空/],
    [{ model: 123 }, /model 必须是字符串/],
    [{ model: 'alias-disabled' }, /已停用/],
    [{ model: 'missing-model' }, /找不到匹配模型/],
    [{ row_index: 0, model: 'alias-emb' }, /不匹配/],
  ];
  for (const [args, pattern] of cases) {
    const output = await invoke(args, resource, seam.data);
    assert.equal(output.ok, false, JSON.stringify(args));
    assert.match(String(output.error), pattern, JSON.stringify(args));
    assert.equal(output.rows?.length, 0);
    assert.equal(output.results?.length, 0);
  }
  assert.equal(upstream.calls.length, 0);
  assert.equal(seam.requests.length, 0);
});

test('A8：model 命中多行返回歧义错误且 0 上游', async (t) => {
  const upstream = await startUpstream(t, successResponder);
  const row = {
    mappings: ['dup-alias'],
    enabled: true,
    type: 'chat',
    endpoints: [{ name: 'chat', type: 'openai', path: '/v1/chat/completions', method: 'POST' }],
  };
  const resource = makeResource(upstream.baseUrl, [
    { ...row, model: 'up-one' },
    { ...row, model: 'up-two' },
  ]);
  const seam = createSeam(resource);
  const output = await invoke({ model: 'dup-alias' }, resource, seam.data);
  assert.equal(output.ok, false);
  assert.match(String(output.error), /多行/);
  assert.equal(upstream.calls.length, 0);
  assert.equal(seam.requests.length, 0);
});

test('A8：无启用行、无可用密钥、缺接口地址均返回可读错误且 0 上游', async () => {
  const disabled = makeResource('http://127.0.0.1:9', [
    { model: 'm', mappings: ['m'], enabled: false, type: 'chat' },
  ]);
  const noKey = makeResource('http://127.0.0.1:9', multiRowModels(), { hasKey: false });
  const noUrl = makeResource('', multiRowModels());
  const cases: Array<[ToolResource, RegExp]> = [
    [disabled, /没有启用的模型行/],
    [noKey, /密钥/],
    [noUrl, /请先填写接口地址和模型名称/],
  ];
  let stubCalls = 0;
  for (const [resource, pattern] of cases) {
    const seam = createStubSeam(resource, () => {
      stubCalls += 1;
      return { ok: true, status: 200, results: [] };
    });
    const output = await invoke({}, resource, seam.data);
    assert.equal(output.ok, false);
    assert.match(String(output.error), pattern);
    assert.equal(output.rows?.length, 0);
    assert.equal(output.results?.length, 0);
  }
  assert.equal(stubCalls, 0);
});

test('A8：auth=none 不发鉴权头且不要求密钥', async (t) => {
  const upstream = await startUpstream(t, successResponder);
  const resource = makeResource(upstream.baseUrl, multiRowModels(), {
    auth: 'none',
    hasKey: false,
  });
  const seam = createSeam(resource, null);
  const output = await invoke({ row_index: 0 }, resource, seam.data);
  assert.equal(output.ok, true);
  assert.equal(upstream.calls.length, 2);
  assert.ok(upstream.calls.every((call) => call.authorization === undefined));
});

test('A8：部分失败保留成功项，整体 ok false 且错误不含 Key/URL/正文', async (t) => {
  const upstream = await startUpstream(t, failingResponses);
  const resource = makeResource(upstream.baseUrl, multiRowModels());
  const seam = createSeam(resource, 'sk-upstream-secret-123');
  const output = await invoke({ row_index: 0 }, resource, seam.data);
  assert.equal(output.ok, false);
  assert.equal(output.total, 2);
  assert.equal(output.succeeded, 1);
  assert.equal(output.failed, 1);
  assert.match(String(output.message), /部分测试失败/);
  assert.equal(output.rows?.[0]?.ok, false);
  assert.equal(output.results?.filter((item) => item.ok).length, 1);
  assert.equal(output.results?.filter((item) => !item.ok).length, 1);
  assert.equal(upstream.calls.length, 2);
  const serialized = JSON.stringify(output);
  assert.doesNotMatch(serialized, /sk-upstream-secret-123|body-canary|canary\.internal\.example/);
  assert.doesNotMatch(serialized, /https:\/\/canary/);
});

test('A8：桩抛未脱敏异常时只输出固定安全错误', async () => {
  const resource = makeResource('http://127.0.0.1:9', [
    {
      model: 'm',
      mappings: ['m'],
      enabled: true,
      type: 'chat',
      endpoints: [{ name: 'chat', type: 'openai', path: '/v1/chat/completions', method: 'POST' }],
    },
  ]);
  const seam = createStubSeam(resource, () => {
    throw new Error('sk-throw-canary https://throw.internal.example/v1 body-throw-canary');
  });
  const output = await invoke({ row_index: 0 }, resource, seam.data);
  assert.equal(output.ok, false);
  assert.equal(output.results?.[0]?.error, '上游测试失败');
  assert.doesNotMatch(JSON.stringify(output), /throw-canary|throw\.internal/);
  assert.doesNotMatch(JSON.stringify(output), /sk-/);
});

test('A8：总 deadline 60s 到期后不再发新请求并标注剩余项', async () => {
  const resource = makeResource('http://127.0.0.1:9', [
    {
      model: 'm-a',
      mappings: ['m-a'],
      enabled: true,
      type: 'chat',
      endpoints: [
        { name: 'a', type: 'openai', path: '/v1/chat/completions', method: 'POST' },
        { name: 'b', type: 'openai-response', path: '/v1/responses', method: 'POST' },
        {
          name: 'c',
          type: 'openai-response-compact',
          path: '/v1/responses/compact',
          method: 'POST',
        },
      ],
    },
  ]);
  let now = 1000;
  const clock = () => now;
  const seam = createStubSeam(resource, (request) => {
    now += 30_000;
    const type = String(request.ai?.endpoints?.[0]?.type || 'openai');
    return {
      ok: true,
      status: 200,
      latencyMs: 10,
      results: [{ type, ok: true, status: 200, latencyMs: 10 }],
    };
  });
  const output = await invoke({}, resource, seam.data, clock);
  assert.equal(seam.requests.length, 2);
  assert.equal(seam.requests[0]?.deadlineAt, 61_000);
  assert.equal(seam.requests[0]?.endpointTimeoutMs, 60_000);
  assert.equal(seam.requests[1]?.endpointTimeoutMs, 30_000);
  assert.equal(seam.requests[0]?.now, clock);
  assert.equal(output.ok, false);
  assert.equal(output.total, 3);
  assert.equal(output.succeeded, 2);
  assert.equal(output.failed, 1);
  assert.match(String(output.results?.[2]?.error), /预算已用尽/);
});

test('A8：tool-data 转发 deadlineAt/endpointTimeoutMs/now 给 testAiUpstream', async () => {
  let fetchCalls = 0;
  const toolData = createB5aToolData({
    db: {
      prepare: () => ({ get: () => undefined, all: () => [], run: () => ({}) }),
    } as unknown as PlatformDatabase,
    runtime: {
      lookupResource: () => null,
      firstEnabledKey: () => ({ key: 'sk-test-key' }),
      fetchImpl: async () => {
        fetchCalls += 1;
        return new Response('{}');
      },
      now: () => 1000,
    },
  });
  await assert.rejects(
    toolData.testAiUpstream({
      resource: { id: 1 },
      ai: {
        baseUrl: 'http://127.0.0.1:9',
        model: 'm',
        modelType: 'chat',
        endpoints: [{ name: 'c', type: 'openai', path: '/v1/chat/completions', method: 'POST' }],
      },
      signal: null,
      deadlineAt: 999,
      endpointTimeoutMs: 10,
      now: () => 1000,
    }),
    (err: unknown) => err instanceof HttpError && err.status === 504,
  );
  assert.equal(fetchCalls, 0);
});

function ttsProbeResource(baseUrl = 'http://127.0.0.1:9'): ToolResource {
  const endpoints = [
    { name: 'speech', type: 'audio-speech', path: '/v1/audio/speech', method: 'POST' },
  ];
  return {
    id: 9,
    name: 'AI TTS',
    slug: 'ai-tts',
    kind: 'ai_model',
    enabled: true,
    ai: {
      protocol: 'openai',
      baseUrl,
      model: 'tts-upstream',
      modelType: 'tts',
      auth: 'none',
      hasKey: false,
      endpoints,
      models: [
        {
          model: 'tts-upstream',
          mappings: ['tts-alias'],
          enabled: true,
          type: 'tts',
          endpoints,
        },
      ],
      typeConfig: { provider: 'openai', defaultVoice: 'alloy', format: 'mp3' },
    },
  };
}

function hangingAudioResponse() {
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('ID3-HALF-CANARY'));
        // 不 close：模拟响应头已返回但 body 持续挂起。
      },
    }),
    { status: 200, headers: { 'content-type': 'audio/mpeg' } },
  );
}

async function trackActiveTimers<T>(run: () => Promise<T>) {
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  const active = new Set<unknown>();
  globalThis.setTimeout = ((...args: unknown[]) => {
    const handle = (
      originalSetTimeout as unknown as (...inner: unknown[]) => ReturnType<typeof setTimeout>
    )(...args);
    active.add(handle);
    return handle;
  }) as unknown as typeof setTimeout;
  globalThis.clearTimeout = ((handle: unknown) => {
    active.delete(handle);
    return (originalClearTimeout as unknown as (inner: unknown) => void)(handle);
  }) as unknown as typeof clearTimeout;
  let result: T | undefined;
  let error: unknown;
  let failed = false;
  try {
    result = await run();
  } catch (err) {
    error = err;
    failed = true;
  } finally {
    globalThis.setTimeout = originalSetTimeout;
    globalThis.clearTimeout = originalClearTimeout;
  }
  return failed ? { error, activeCount: active.size } : { result, activeCount: active.size };
}

test('A8：TTS 管理端连接测试挂起 body 按剩余 deadline 归为 504 超时且不残留定时器', async () => {
  const resource = ttsProbeResource();
  const success = await trackActiveTimers(() =>
    testAiUpstream({
      resource: { id: resource.id },
      ai: resource.ai,
      signal: null,
      resolveKey: () => null,
      fetchImpl: async () =>
        new Response(new Uint8Array(Buffer.from('ID3-AUDIO')), {
          status: 200,
          headers: { 'content-type': 'audio/mpeg' },
        }),
    } as unknown as TestAiUpstreamInput),
  );
  assert.equal(success.error, undefined, String(success.error));
  assert.equal((success.result as { ok?: boolean }).ok, true);
  assert.equal(success.activeCount, 0, '成功路径不得残留 deadline/超时定时器');

  const timeout = await trackActiveTimers(() =>
    testAiUpstream({
      resource: { id: resource.id },
      ai: resource.ai,
      signal: null,
      resolveKey: () => null,
      endpointTimeoutMs: 120,
      fetchImpl: async () => hangingAudioResponse(),
    } as unknown as TestAiUpstreamInput),
  );
  assert.ok(timeout.error instanceof HttpError, String(timeout.error));
  assert.equal(timeout.error.status, 504);
  assert.match(timeout.error.message, /上游响应超时/);
  assert.doesNotMatch(timeout.error.message, /响应读取失败/);
  assert.equal(timeout.activeCount, 0, '超时路径不得残留 deadline/超时定时器');
});

test('A8：test_ai_model 的 TTS 挂起 body 超时归类 504 且端点文案保留安全原因', async () => {
  const resource = ttsProbeResource();
  const data = {
    findResourceById: (id: unknown) => (Number(id) === resource.id ? resource : null),
    findResourceBySlug: (slug: unknown) => (slug === resource.slug ? resource : null),
    testAiUpstream: async (request: UpstreamRequest) =>
      testAiUpstream({
        ...request,
        resolveKey: () => null,
        fetchImpl: async () => hangingAudioResponse(),
      } as unknown as TestAiUpstreamInput),
  };
  let calls = 0;
  const clock = () => {
    calls += 1;
    // 第 1 次用于计算 60s 总 deadline；其后把剩余端点预算压到 200ms，避免真实等待。
    return calls === 1 ? 0 : 59_800;
  };
  const output = await invoke({ row_index: 0 }, resource, data, clock);
  assert.equal(output.ok, false);
  assert.equal(output.rows?.[0]?.ok, false);
  const endpoint = output.rows?.[0]?.endpoints?.[0];
  assert.equal(endpoint?.status, 504);
  assert.equal(endpoint?.error, '端点「OpenAI Audio Speech」测试失败：上游响应超时');
  const serialized = JSON.stringify(output);
  assert.doesNotMatch(serialized, /响应读取失败|ID3-HALF-CANARY/);
  assert.equal(output.baseUrlHost, '127.0.0.1');
});
