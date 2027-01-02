/*
 * P0-5：TTS 资源级 typeConfig 保存/校验/旧资源兼容 + 测试连接/公开 speech 端到端。
 * 真实管理 API + 临时 DATA_DIR + 本地上游桩（127.0.0.1，0 真实外网）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { closeB3b, createB3bApp, json } from './helpers/b3b-app.ts';
import { createLoopbackFetch } from './helpers/b5a-app.ts';
import { startFakeServer } from './helpers/b3b-stubs.ts';
import { normalizeTtsTypeConfig } from '../src/modules/b3b/resources/ai-config/tts-config.js';

type B3bContext = Awaited<ReturnType<typeof createB3bApp>>;
type HttpResult = {
  statusCode: number;
  payload: string;
  headers: Record<string, string | string[] | undefined>;
};
type RequestOptions = {
  body?: unknown;
  headers?: Record<string, string>;
  ifMatch?: string;
};
type Request = (method: string, url: string, options?: RequestOptions) => Promise<HttpResult>;
type Context = Omit<B3bContext, 'request'> & { request: Request };
type Stub = Awaited<ReturnType<typeof startFakeServer>>;
type FieldError = { path: string; message: string };

const OPENAI_SPEECH_PATH = '/v1/audio/speech';
const V3_SPEECH_PATH = '/api/v3/tts/unidirectional';
const AUDIO_BYTES = 'ID3-TTS-AUDIO-BYTES';
const V3_AUDIO_BYTES = 'V3-TTS-AUDIO-BYTES';

async function setupBase(
  t: TestContext,
): Promise<{ ctx: Context; loopback: ReturnType<typeof createLoopbackFetch> }> {
  const loopback = createLoopbackFetch((url, init) => globalThis.fetch(url, init));
  const ctx = (await createB3bApp({ fetchImpl: loopback.fetchImpl })) as Context;
  t.after(() => closeB3b(ctx));
  return { ctx, loopback };
}

function ttsRow(model = 'tts-model', path = OPENAI_SPEECH_PATH) {
  return {
    model,
    mappings: [model],
    type: 'tts',
    endpoints: [{ type: 'audio-speech', path, method: 'POST' }],
  };
}

function ttsAi(overrides: Record<string, unknown> = {}) {
  return {
    protocol: 'openai',
    baseUrl: 'https://tts.example.test',
    modelType: 'tts',
    model: 'tts-model',
    auth: 'bearer',
    apiKey: 'sk-fixture-tts-key-1234',
    models: [ttsRow()],
    ...overrides,
  };
}

function chatRow() {
  return {
    model: 'chat-model',
    mappings: ['chat-model'],
    type: 'chat',
    endpoints: [{ type: 'openai', path: '/v1/chat/completions', method: 'POST' }],
  };
}

function chatAi(overrides: Record<string, unknown> = {}) {
  return {
    protocol: 'openai',
    baseUrl: 'https://chat.example.test',
    modelType: 'chat',
    model: 'chat-model',
    auth: 'bearer',
    apiKey: 'sk-fixture-chat-key-1234',
    models: [chatRow()],
    ...overrides,
  };
}

async function createResource(
  ctx: Context,
  slug: string,
  ai: unknown,
  extra: Record<string, unknown> = {},
) {
  const res = await ctx.request('POST', '/api/v1/resources', {
    body: { name: slug, slug, kind: 'ai_model', enabled: true, ai, ...extra },
  });
  assert.equal(res.statusCode, 201, res.payload);
  return { id: json(res).data.resource.id as number, resource: json(res).data.resource };
}

async function getResource(ctx: Context, id: number) {
  const res = await ctx.request('GET', `/api/v1/resources/${id}`);
  assert.equal(res.statusCode, 200, res.payload);
  return { resource: json(res).data, etag: String(res.headers.etag || '') };
}

async function putResource(ctx: Context, id: number, patch: Record<string, unknown>) {
  const current = await getResource(ctx, id);
  return ctx.request('PUT', `/api/v1/resources/${id}`, {
    body: { name: current.resource.name, ...patch },
    ifMatch: current.etag,
  });
}

async function expectReject(
  ctx: Context,
  id: number,
  typeConfig: unknown,
  fieldPath: string,
  messagePart?: string,
) {
  const before = await getResource(ctx, id);
  const res = await putResource(ctx, id, { ai: { typeConfig } });
  assert.equal(res.statusCode, 422, res.payload);
  const fieldErrors = json(res).error.fieldErrors as FieldError[];
  assert.ok(
    fieldErrors.some((item) => item.path === fieldPath || item.path.endsWith(fieldPath)),
    JSON.stringify(fieldErrors),
  );
  if (messagePart) {
    assert.ok(
      fieldErrors.some((item) => item.message.includes(messagePart)),
      res.payload,
    );
  }
  const after = await getResource(ctx, id);
  assert.equal(after.resource.revision, before.resource.revision, '失败不得写库');
  assert.deepEqual(after.resource.ai.typeConfig, before.resource.ai.typeConfig);
}

const PROVIDER_CASES: Array<{
  provider: string;
  baseUrl: string;
  typeConfig: Record<string, unknown>;
  expectedBaseUrl: string;
  expectedConfig: Record<string, unknown>;
}> = [
  {
    provider: 'openai',
    baseUrl: '',
    typeConfig: { provider: 'openai', defaultVoice: 'alloy', format: 'opus' },
    expectedBaseUrl: 'https://api.openai.com',
    expectedConfig: { provider: 'openai', defaultVoice: 'alloy', format: 'opus' },
  },
  {
    provider: 'azure',
    baseUrl: 'https://azure.example.test',
    typeConfig: {
      provider: 'azure',
      defaultVoice: 'alloy',
      format: 'wav',
      apiVersion: '2024-02-15-preview',
    },
    expectedBaseUrl: 'https://azure.example.test/',
    expectedConfig: {
      provider: 'azure',
      defaultVoice: 'alloy',
      format: 'wav',
      apiVersion: '2024-02-15-preview',
    },
  },
  {
    provider: 'volcengine-v1',
    baseUrl: '',
    typeConfig: {
      provider: 'volcengine-v1',
      defaultVoice: 'zh_male_custom_bigtts',
      format: 'aac',
      sampleRate: '16000',
      cluster: 'volcano_tts',
    },
    expectedBaseUrl: 'https://openspeech.bytedance.com',
    expectedConfig: {
      provider: 'volcengine-v1',
      defaultVoice: 'zh_male_custom_bigtts',
      format: 'aac',
      sampleRate: 16000,
      cluster: 'volcano_tts',
    },
  },
  {
    provider: 'volcengine-v3',
    baseUrl: '',
    typeConfig: {
      provider: 'volcengine-v3',
      defaultVoice: 'zh_female_xiaohe_uranus_bigtts',
      format: 'ogg_opus',
      sampleRate: 24000,
      authMode: 'legacy',
      resourceId: 'seed-icl-2.0',
      protocol: 'http-chunked',
    },
    expectedBaseUrl: 'https://openspeech.bytedance.com',
    expectedConfig: {
      provider: 'volcengine-v3',
      defaultVoice: 'zh_female_xiaohe_uranus_bigtts',
      format: 'ogg_opus',
      sampleRate: 24000,
      authMode: 'legacy',
      resourceId: 'seed-icl-2.0',
      protocol: 'http-chunked',
    },
  },
  {
    provider: 'minimax',
    baseUrl: '',
    typeConfig: {
      provider: 'minimax',
      defaultVoice: 'female-shaonv',
      format: 'wav',
      sampleRate: 32000,
    },
    expectedBaseUrl: 'https://api.minimax.chat',
    expectedConfig: {
      provider: 'minimax',
      defaultVoice: 'female-shaonv',
      format: 'wav',
      sampleRate: 32000,
    },
  },
];

async function runProviderCases(ctx: Context, id: number) {
  for (const item of PROVIDER_CASES) {
    const res = await putResource(ctx, id, {
      ai: { baseUrl: item.baseUrl, modelType: 'tts', typeConfig: item.typeConfig },
    });
    assert.equal(res.statusCode, 200, `${item.provider}: ${res.payload}`);
    const resource = json(res).data.resource;
    assert.equal(resource.ai.baseUrl, item.expectedBaseUrl, item.provider);
    assert.deepEqual(resource.ai.typeConfig, item.expectedConfig, item.provider);
    const reloaded = await getResource(ctx, id);
    assert.deepEqual(reloaded.resource.ai.typeConfig, item.expectedConfig, item.provider);
    assert.equal(reloaded.resource.ai.baseUrl, item.expectedBaseUrl, item.provider);
  }
}

test('P0-5 保存/回读：0 模型加 TTS 行与五 provider 合法配置、默认 baseUrl、清理不兼容字段', async (t) => {
  const { ctx } = await setupBase(t);
  const zero = await createResource(ctx, 'tts-zero-model', {
    protocol: 'openai',
    baseUrl: 'https://chat.example.test',
    modelType: 'chat',
    model: 'chat-model',
    auth: 'bearer',
    apiKey: 'sk-zero-model-key',
    models: [],
  });
  const added = await putResource(ctx, zero.id, {
    ai: {
      baseUrl: '',
      modelType: 'tts',
      models: [ttsRow()],
      typeConfig: { provider: 'openai', defaultVoice: 'alloy', format: 'mp3' },
    },
  });
  assert.equal(added.statusCode, 200, added.payload);
  assert.equal(json(added).data.resource.ai.baseUrl, 'https://api.openai.com');
  await runProviderCases(ctx, zero.id);
  const direct = await createResource(
    ctx,
    'tts-direct',
    ttsAi({
      baseUrl: '',
      typeConfig: { provider: 'minimax', format: 'flac', sampleRate: '44100' },
    }),
  );
  assert.equal(direct.resource.ai.baseUrl, 'https://api.minimax.chat');
  assert.deepEqual(direct.resource.ai.typeConfig, {
    provider: 'minimax',
    format: 'flac',
    sampleRate: 44100,
  });
});

const REJECT_CASES: Array<[unknown, string, string]> = [
  [{ provider: '' }, 'ai.typeConfig.provider', '请选择上游供应商'],
  [{ provider: null }, 'ai.typeConfig.provider', '请选择上游供应商'],
  [{ provider: 123 }, 'ai.typeConfig.provider', '上游供应商不受支持'],
  [{ provider: 'unknown' }, 'ai.typeConfig.provider', '上游供应商不受支持'],
  [{ provider: 'minimax', format: 'opus' }, 'ai.typeConfig.format', '默认格式不受当前供应商支持'],
  [
    { provider: 'volcengine-v3', format: 'aac' },
    'ai.typeConfig.format',
    '默认格式不受当前供应商支持',
  ],
  [{ provider: 'volcengine-v3', sampleRate: 12345 }, 'ai.typeConfig.sampleRate', '采样率不受支持'],
  [{ provider: 'volcengine-v3', authMode: 'oauth' }, 'ai.typeConfig.authMode', '鉴权模式不受支持'],
  [{ provider: 'volcengine-v3', resourceId: 'bad id' }, 'ai.typeConfig.resourceId', 'Resource ID'],
  [{ provider: 'volcengine-v1', cluster: 'bad id' }, 'ai.typeConfig.cluster', 'Cluster'],
  [{ provider: 'azure', apiVersion: 'bad version' }, 'ai.typeConfig.apiVersion', 'api-version'],
  [
    { provider: 'openai', defaultVoice: 'x'.repeat(129) },
    'ai.typeConfig.defaultVoice',
    '默认音色不能超过 128 个字符',
  ],
  [
    { provider: 'openai', defaultVoice: 'bad\u0000voice' },
    'ai.typeConfig.defaultVoice',
    '默认音色不能包含控制字符',
  ],
  [{ provider: 'volcengine-v3', protocol: 'sse' }, 'ai.typeConfig.protocol', '当前协议 sse'],
  [
    {
      provider: 'volcengine-v3',
      defaultVoice: 'zh_male_M392_conversation_wvae_bigtts',
      resourceId: 'seed-tts-2.0',
    },
    'ai.typeConfig.defaultVoice',
    '1.0 音色',
  ],
  [[], 'ai.typeConfig', '类型配置必须是 JSON 对象'],
  ['not-object', 'ai.typeConfig', '类型配置必须是 JSON 对象'],
  [null, 'ai.typeConfig', '类型配置必须是 JSON 对象'],
];

test('P0-5 保存拒绝：provider/字段/容器/协议 sse 均 422 字段定位且不落库', async (t) => {
  const { ctx } = await setupBase(t);
  const missing = await ctx.request('POST', '/api/v1/resources', {
    body: {
      name: 'tts-new-missing-provider',
      slug: 'tts-new-missing-provider',
      kind: 'ai_model',
      enabled: true,
      ai: ttsAi({ typeConfig: {} }),
    },
  });
  assert.equal(missing.statusCode, 422, missing.payload);
  const missingErrors = json(missing).error.fieldErrors as FieldError[];
  assert.ok(
    missingErrors.some(
      (item) =>
        item.path === 'body.ai.typeConfig.provider' && item.message.includes('请选择上游供应商'),
    ),
    missing.payload,
  );
  const created = await createResource(
    ctx,
    'tts-reject',
    ttsAi({
      typeConfig: { provider: 'openai', defaultVoice: 'alloy' },
    }),
  );
  for (const [typeConfig, path, message] of REJECT_CASES) {
    await expectReject(ctx, created.id, typeConfig, `body.${path}`, message);
  }
});

test('P0-5 baseUrl 规则与非 TTS 旧 typeConfig 保留', async (t) => {
  const { ctx } = await setupBase(t);
  const tts = await createResource(
    ctx,
    'tts-base-url',
    ttsAi({
      typeConfig: { provider: 'openai' },
    }),
  );
  const azureMissing = await putResource(ctx, tts.id, {
    ai: { baseUrl: '', typeConfig: { provider: 'azure' } },
  });
  assert.equal(azureMissing.statusCode, 422, azureMissing.payload);
  const azureErrors = json(azureMissing).error.fieldErrors as FieldError[];
  assert.ok(
    azureErrors.some(
      (item) => item.path === 'body.ai.baseUrl' && item.message.includes('接口地址不能为空'),
    ),
    azureMissing.payload,
  );
  const mixed = await createResource(
    ctx,
    'tts-mixed-base-url',
    ttsAi({
      modelType: 'chat',
      models: [ttsRow(), chatRow()],
      baseUrl: 'https://mixed.example.test',
      typeConfig: { provider: 'openai' },
    }),
  );
  const mixedMissing = await putResource(ctx, mixed.id, { ai: { baseUrl: '' } });
  assert.equal(mixedMissing.statusCode, 422, mixedMissing.payload);
  assert.ok(
    (json(mixedMissing).error.fieldErrors as FieldError[]).some(
      (item) => item.path === 'body.ai.baseUrl',
    ),
  );
  const chat = await createResource(
    ctx,
    'chat-keep-config',
    chatAi({
      typeConfig: { provider: 'minimax', format: 'mp3' },
    }),
  );
  assert.deepEqual(chat.resource.ai.typeConfig, {}, '非 TTS 忽略请求 typeConfig');
  const legacy = JSON.stringify({ legacyChat: true, speaker: 'keep-for-non-tts' });
  ctx.db.prepare('UPDATE resources SET ai_type_config = ? WHERE id = ?').run(legacy, chat.id);
  const saved = await putResource(ctx, chat.id, {
    description: 'changed',
    ai: { typeConfig: { provider: 'openai' } },
  });
  assert.equal(saved.statusCode, 200, saved.payload);
  assert.deepEqual(json(saved).data.resource.ai.typeConfig, {
    legacyChat: true,
    speaker: 'keep-for-non-tts',
  });
});

test('P0-5 整对象替换：省略/废弃/未知键清除与原型安全', async (t) => {
  const { ctx } = await setupBase(t);
  const created = await createResource(
    ctx,
    'tts-merge-keys',
    ttsAi({
      typeConfig: { provider: 'openai', defaultVoice: 'alloy', format: 'mp3' },
    }),
  );
  ctx.db.prepare('UPDATE resources SET ai_type_config = ? WHERE id = ?').run(
    JSON.stringify({
      provider: 'openai',
      defaultVoice: 'alloy',
      format: 'mp3',
      unknownOld: { keep: true },
      voices: ['old'],
      formats: ['mp3'],
      sampleRates: [24000],
      strictVoices: true,
      speaker: 'old',
    }),
    created.id,
  );
  const polluted = JSON.parse(
    '{"provider":"openai","format":"opus","apiKey":"sk-request-leak","voices":["v"],' +
      '"custom":{"ignored":true}}',
  );
  const res = await putResource(ctx, created.id, { ai: { typeConfig: polluted } });
  assert.equal(res.statusCode, 200, res.payload);
  assert.equal(res.payload.includes('sk-request-leak'), false);
  const config = json(res).data.resource.ai.typeConfig as Record<string, unknown>;
  assert.deepEqual(config, {
    provider: 'openai',
    format: 'opus',
  });
  // HTTP JSON 解析层已拒原型键；直接校验归一化函数对危险自有键的跳过与不污染。
  const dangerousSubmitted = JSON.parse(
    '{"provider":"openai","format":"mp3","__proto__":{"polluted":true},' +
      '"constructor":{"x":1},"prototype":{"y":2}}',
  );
  const dangerousExisting = JSON.parse(
    '{"provider":"openai","__proto__":{"old":true},"prototype":"drop","keep":"yes"}',
  );
  const normalized = normalizeTtsTypeConfig(dangerousExisting, dangerousSubmitted);
  assert.equal(normalized.issues.length, 0);
  assert.deepEqual(normalized.value, { provider: 'openai', format: 'mp3' });
  assert.equal(Object.hasOwn(normalized.value, '__proto__'), false);
  assert.equal(Object.hasOwn(normalized.value, 'constructor'), false);
  assert.equal(Object.hasOwn(normalized.value, 'prototype'), false);
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
});

test('P0-5 旧资源兼容：合法 provider 改名/启停无需重填，废弃键不复活，旧 sse 拒绝保存', async (t) => {
  const { ctx } = await setupBase(t);
  const legacy = await createResource(
    ctx,
    'tts-legacy-valid',
    ttsAi({
      typeConfig: { provider: 'openai', defaultVoice: 'alloy' },
    }),
  );
  ctx.db.prepare('UPDATE resources SET ai_type_config = ? WHERE id = ?').run(
    JSON.stringify({
      provider: 'openai',
      defaultVoice: 'alloy',
      unknownOld: 'still-here',
      voices: ['v'],
      speaker: 's',
    }),
    legacy.id,
  );
  const renamed = await putResource(ctx, legacy.id, {
    name: 'TTS Legacy Renamed',
    enabled: false,
  });
  assert.equal(renamed.statusCode, 200, renamed.payload);
  const saved = json(renamed).data.resource;
  assert.equal(saved.name, 'TTS Legacy Renamed');
  assert.equal(saved.enabled, false);
  assert.deepEqual(saved.ai.typeConfig, {
    provider: 'openai',
    defaultVoice: 'alloy',
  });

  const sse = await createResource(
    ctx,
    'tts-legacy-sse',
    ttsAi({
      typeConfig: { provider: 'volcengine-v3', protocol: 'http-chunked' },
    }),
  );
  ctx.db
    .prepare('UPDATE resources SET ai_type_config = ? WHERE id = ?')
    .run(JSON.stringify({ provider: 'volcengine-v3', protocol: 'sse' }), sse.id);
  const rejected = await putResource(ctx, sse.id, { description: 'rename only' });
  assert.equal(rejected.statusCode, 422, rejected.payload);
  assert.ok(
    (json(rejected).error.fieldErrors as FieldError[]).some(
      (item) =>
        item.path === 'body.ai.typeConfig.protocol' && item.message.includes('当前协议 sse'),
    ),
    rejected.payload,
  );
  const row = ctx.db.prepare('SELECT ai_type_config FROM resources WHERE id = ?').get(sse.id) as {
    ai_type_config: string;
  };
  assert.equal(JSON.parse(row.ai_type_config).protocol, 'sse', '失败保存不得改写旧列');
});

async function startTtsStub(): Promise<Stub> {
  return startFakeServer((_req, { url }) => {
    if (url.pathname === V3_SPEECH_PATH) {
      const data = Buffer.from(V3_AUDIO_BYTES).toString('base64');
      return {
        body: `${JSON.stringify({ code: 20000000, data })}\n`,
        contentType: 'application/json',
      };
    }
    if (url.pathname === OPENAI_SPEECH_PATH) {
      return { body: AUDIO_BYTES, contentType: 'audio/mpeg' };
    }
    return { status: 404, body: 'not found', contentType: 'text/plain' };
  });
}

async function createAiAggregate(
  ctx: Context,
  slug: string,
  resourceId: number,
  token: string,
  model = 'tts-model',
) {
  const res = await ctx.request('POST', '/api/v1/aggregates', {
    body: {
      name: slug,
      slug,
      kind: 'ai',
      enabled: true,
      accessToken: token,
      config: {
        mode: 'primary_backup',
        targets: [
          {
            resourceId,
            model,
            type: 'tts',
            mapping: model,
            priority: 10,
            weight: 10,
          },
        ],
      },
    },
  });
  assert.equal(res.statusCode, 201, res.payload);
}

async function callSpeech(ctx: Context, slug: string, token: string, model: string) {
  return ctx.app.inject({
    method: 'POST',
    url: `/ai/${slug}/v1/audio/speech`,
    headers: { 'x-api-key': token, 'content-type': 'application/json' },
    payload: JSON.stringify({ model, input: '你好' }),
  });
}

async function runTtsTestConnection(ctx: Context, id: number) {
  const res = await ctx.request('POST', '/api/v1/ai/models/actions/test', {
    body: { resourceId: id },
  });
  assert.equal(res.statusCode, 200, res.payload);
  assert.equal(json(res).data.result.ok, true);
}

async function runOpenAiSpeechFlow(
  ctx: Context,
  stub: Stub,
  loopback: ReturnType<typeof createLoopbackFetch>,
) {
  const created = await createResource(
    ctx,
    'tts-e2e-openai',
    ttsAi({
      baseUrl: stub.url,
      apiKey: 'sk-e2e-openai-tts',
      typeConfig: { provider: 'openai', defaultVoice: 'alloy', format: 'mp3' },
    }),
  );
  await runTtsTestConnection(ctx, created.id);
  const testReq = stub.requests.at(-1);
  assert.ok(testReq);
  assert.equal(testReq.path, OPENAI_SPEECH_PATH);
  assert.equal(testReq.headers.authorization, 'Bearer sk-e2e-openai-tts');
  await createAiAggregate(ctx, 'tts-speech-openai', created.id, 'tts-speech-token-openai');
  const baseline = stub.requests.length;
  const speech = await callSpeech(ctx, 'tts-speech-openai', 'tts-speech-token-openai', 'tts-model');
  assert.equal(speech.statusCode, 200, speech.payload);
  assert.equal(speech.headers['content-type'], 'audio/mpeg');
  assert.equal(speech.payload, AUDIO_BYTES);
  assert.equal(stub.requests.length, baseline + 1);
  assert.ok(loopback.calls.every((item) => item.startsWith('http://127.0.0.1:')));
}

async function runV3SpeechFlow(ctx: Context, stub: Stub) {
  const created = await createResource(
    ctx,
    'tts-e2e-v3',
    ttsAi({
      baseUrl: stub.url,
      model: 'v3-model',
      apiKey: 'v3-new-console-key',
      models: [ttsRow('v3-model', V3_SPEECH_PATH)],
      typeConfig: {
        provider: 'volcengine-v3',
        defaultVoice: 'zh_female_xiaohe_uranus_bigtts',
        format: 'mp3',
        sampleRate: 24000,
        authMode: 'new-console',
        resourceId: 'seed-tts-2.0',
        protocol: 'http-chunked',
      },
    }),
  );
  await runTtsTestConnection(ctx, created.id);
  const testReq = stub.requests.at(-1);
  assert.ok(testReq);
  assert.equal(testReq.path, V3_SPEECH_PATH);
  assert.equal(testReq.headers['x-api-key'], 'v3-new-console-key');
  assert.equal(testReq.headers['x-api-resource-id'], 'seed-tts-2.0');
  assert.equal(JSON.parse(testReq.body).req_params.speaker, 'zh_female_xiaohe_uranus_bigtts');
  await createAiAggregate(ctx, 'tts-speech-v3', created.id, 'tts-speech-token-v3', 'v3-model');
  const speech = await callSpeech(ctx, 'tts-speech-v3', 'tts-speech-token-v3', 'v3-model');
  assert.equal(speech.statusCode, 200, speech.payload);
  assert.equal(speech.headers['content-type'], 'audio/mpeg');
  assert.equal(speech.payload, V3_AUDIO_BYTES);
}

async function runMissingProviderFlow(ctx: Context, stub: Stub) {
  const created = await createResource(
    ctx,
    'tts-e2e-missing',
    ttsAi({
      baseUrl: stub.url,
      apiKey: 'sk-e2e-missing-key',
      typeConfig: { provider: 'openai', defaultVoice: 'alloy' },
    }),
  );
  ctx.db
    .prepare('UPDATE resources SET ai_type_config = ? WHERE id = ?')
    .run(JSON.stringify({ defaultVoice: 'alloy', oldKey: 'keep-me' }), created.id);
  const resave = await putResource(ctx, created.id, { description: 'rename only' });
  assert.equal(resave.statusCode, 422, resave.payload);
  const test = await ctx.request('POST', '/api/v1/ai/models/actions/test', {
    body: { resourceId: created.id },
  });
  assert.equal(test.statusCode, 422, test.payload);
  await createAiAggregate(ctx, 'tts-speech-missing', created.id, 'tts-speech-token-missing');
  const baseline = stub.requests.length;
  const speech = await callSpeech(
    ctx,
    'tts-speech-missing',
    'tts-speech-token-missing',
    'tts-model',
  );
  assert.equal(speech.statusCode, 502, speech.payload);
  assert.equal(speech.payload.includes('tts_resource_needs_resave'), false);
  assert.equal(stub.requests.length, baseline, '配置非法时 0 次上游调用');
  const fixed = await putResource(ctx, created.id, {
    ai: { typeConfig: { provider: 'openai', defaultVoice: 'alloy' } },
  });
  assert.equal(fixed.statusCode, 200, fixed.payload);
  assert.deepEqual(json(fixed).data.resource.ai.typeConfig, {
    provider: 'openai',
    defaultVoice: 'alloy',
  });
  const recovered = await callSpeech(
    ctx,
    'tts-speech-missing',
    'tts-speech-token-missing',
    'tts-model',
  );
  assert.equal(recovered.statusCode, 200, recovered.payload);
  assert.equal(stub.requests.length, baseline + 1);
}

test('P0-5 端到端：保存后测试连接与 /v1/audio/speech（openai/v3/旧缺 provider）', async (t) => {
  const stub = await startTtsStub();
  const { ctx, loopback } = await setupBase(t);
  t.after(() => stub.close());
  await runOpenAiSpeechFlow(ctx, stub, loopback);
  await runV3SpeechFlow(ctx, stub);
  await runMissingProviderFlow(ctx, stub);
});

test('C1-A28 TTS：遗留 protocol=sse 资源运行拒绝且不触达上游', async (t) => {
  const stub = await startTtsStub();
  const { ctx } = await setupBase(t);
  t.after(() => stub.close());
  const created = await createResource(
    ctx,
    'tts-legacy-sse-run',
    ttsAi({
      baseUrl: stub.url,
      model: 'sse-model',
      apiKey: 'sk-sse-key-1234',
      models: [ttsRow('sse-model', V3_SPEECH_PATH)],
      typeConfig: { provider: 'volcengine-v3', protocol: 'http-chunked' },
    }),
  );
  ctx.db
    .prepare('UPDATE resources SET ai_type_config = ? WHERE id = ?')
    .run(JSON.stringify({ provider: 'volcengine-v3', protocol: 'sse' }), created.id);
  await createAiAggregate(
    ctx,
    'tts-speech-legacy-sse',
    created.id,
    'tts-legacy-sse-token',
    'sse-model',
  );
  const baseline = stub.requests.length;
  const speech = await callSpeech(
    ctx,
    'tts-speech-legacy-sse',
    'tts-legacy-sse-token',
    'sse-model',
  );
  assert.equal(speech.statusCode, 502, speech.payload);
  assert.equal(speech.payload.includes('tts_resource_needs_resave'), false);
  assert.match(speech.payload, /TTS 资源配置错误/);
  assert.equal(stub.requests.length, baseline, '遗留 sse 资源不得触达上游');
});
