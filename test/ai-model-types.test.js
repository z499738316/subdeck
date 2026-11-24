import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-model-types-test-'));
process.env.DATA_DIR = dataDir;

const {
  AI_AGGREGATE_SCENES,
  AI_ENDPOINT_INFO,
  AI_ENDPOINT_TYPES,
  AI_MODEL_CAPABILITIES,
  AI_MODEL_TYPE_INFO,
  AI_MODEL_TYPES,
  AI_SCENE_INFO,
  aiEndpointCompatibleWithModelType,
  aiSceneAcceptsModelType,
  defaultAiEndpointsForModelType,
  inferAiModelType,
  normalizeAiEndpointType,
  normalizeAiModelType,
  normalizeAiScene,
} = await import('../src/shared/ai/protocol/index.js');
const { aiEndpointSemantic } = await import('../src/shared/ai/protocol/index.js');
const { normalizeAiModelConfig } = await import('../src/resources.js');
const {
  db,
  findResourceById,
  insertResource,
  migrateAiModelTypes,
  rowToResource,
  updateResource,
} = await import('../src/db.js');
const { normalizeAggregateInput } = await import('../src/aggregates.js');
const {
  gatewayModelList,
  listAiAggregateModels,
  sendGatewayInfo,
} = await import('../src/modules/ai-gateway/service.js');
const {
  buildVersionPayload,
  recordResourceVersion,
  restoreResourceVersion,
  versionContentBytes,
  versionPayloadHash,
  aiFlagsForPayload,
} = await import('../src/versions.js');
const { resourceUpdateAudit } = await import('../src/audit-detail.js');
const { decryptSecret, encryptSecret } = await import('../src/infra/crypto.js');

test.after(() => {
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

let counter = 0;

function addAiResource(aiOverrides = {}, overrides = {}) {
  counter += 1;
  return insertResource({
    slug: `ai-type-${counter}`,
    name: `AI 类型 ${counter}`,
    kind: 'ai_model',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    content: '',
    accessToken: '',
    enabled: true,
    aiKeyCipher: 'v1.test.encrypted',
    ai: {
      protocol: 'anthropic',
      endpoints: [{ type: 'anthropic', path: '/v1/messages', method: 'POST' }],
      baseUrl: 'https://api.example.com',
      model: `model-${counter}`,
      auth: 'auto',
      allowPrivate: false,
      ...aiOverrides,
    },
    ...overrides,
  });
}

function aiAggregate(models, config = {}) {
  return {
    id: 1,
    name: 'AI 聚合',
    slug: 'ai-agg',
    kind: 'ai',
    enabled: true,
    config: {
      modelIds: models.map((item) => item.id),
      strategy: 'weighted',
      failover: true,
      ...config,
    },
  };
}

function mockResponse() {
  return {
    statusCode: 0,
    headers: null,
    body: '',
    writeHead(status, headers) {
      this.statusCode = status;
      this.headers = headers;
    },
    end(body) {
      this.body = String(body ?? '');
    },
  };
}

test('类型与能力常量：8 类模型、13 项能力、7 个场景与 11 个端点类型', () => {
  assert.deepEqual(AI_MODEL_TYPES, [
    'chat',
    'embedding',
    'rerank',
    'tts',
    'asr',
    'image',
    'video',
    'moderation',
  ]);
  assert.equal(AI_MODEL_CAPABILITIES.length, 13);
  assert.equal(new Set(AI_MODEL_CAPABILITIES).size, 13);
  assert.deepEqual(AI_AGGREGATE_SCENES, [
    'chat',
    'embedding',
    'rerank',
    'speech',
    'image',
    'video',
    'moderation',
  ]);
  for (const type of [
    'embeddings',
    'jina-rerank',
    'audio-speech',
    'audio-transcription',
    'image-generation',
    'openai-video',
    'moderation',
  ]) {
    assert.ok(AI_ENDPOINT_TYPES.includes(type), `缺少端点类型 ${type}`);
  }
  for (const type of AI_MODEL_TYPES) {
    const info = AI_MODEL_TYPE_INFO[type];
    assert.ok(info, `缺少 ${type} 元数据`);
    assert.ok(AI_SCENE_INFO[info.scene], `${type} 的场景不存在`);
    assert.ok(info.allowedEndpointTypes.length >= 1, `${type} 缺少允许端点`);
    assert.ok(AI_MODEL_CAPABILITIES.includes(info.allowedCapabilities[0]));
  }
  assert.equal(AI_SCENE_INFO.speech.modelTypes.join(','), 'tts,asr');
  assert.equal(normalizeAiModelType(' TTS '), 'tts');
  assert.equal(normalizeAiModelType('unknown'), 'chat');
  assert.equal(normalizeAiScene('unknown'), 'chat');
  assert.equal(aiSceneAcceptsModelType('speech', 'tts'), true);
  assert.equal(aiSceneAcceptsModelType('speech', 'asr'), true);
  assert.equal(aiSceneAcceptsModelType('speech', 'chat'), false);
});

test('旧资源类型推断：端点语义优先，其次模型名关键词，最后 chat', () => {
  assert.equal(
    inferAiModelType({
      endpoints: [{ type: 'embeddings', path: '/v1/embeddings', method: 'POST' }],
      model: 'whisper-1',
    }),
    'embedding',
    '端点语义应优先于模型名'
  );
  assert.equal(
    inferAiModelType({
      endpoints: [{ type: 'custom', path: '/v1/rerank', method: 'POST' }],
      model: 'bge-m3',
    }),
    'rerank'
  );
  // 1.32.2 旧资源常见形态：对话端点 + 带 embedding 关键词的模型名。
  // 对话端点语义必须优先，不能被 bge-m3 推断成 embedding（AC-08）。
  assert.equal(
    inferAiModelType({
      endpoints: [{ type: 'openai', path: '/v1/chat/completions', method: 'POST' }],
      model: 'bge-m3',
    }),
    'chat'
  );
  assert.equal(
    inferAiModelType({
      endpoints: [{ type: 'anthropic', path: '/v1/messages', method: 'POST' }],
      model: 'whisper-large-v3',
    }),
    'chat'
  );
  assert.equal(
    inferAiModelType({
      endpoints: [
        { type: 'embeddings', path: '/v1/embeddings', method: 'POST' },
        { type: 'openai', path: '/v1/chat/completions', method: 'POST' },
      ],
    }),
    'chat'
  );
  assert.equal(inferAiModelType({ endpoints: [], model: 'bge-reranker-v2-m3' }), 'rerank');
  assert.equal(inferAiModelType({ endpoints: [], model: 'bge-m3' }), 'embedding');
  assert.equal(inferAiModelType({ endpoints: [], model: 'whisper-large-v3' }), 'asr');
  assert.equal(inferAiModelType({ endpoints: [], model: 'qwen3-tts-flash' }), 'tts');
  assert.equal(inferAiModelType({ endpoints: [], model: 'gpt-image-1' }), 'image');
  assert.equal(inferAiModelType({ endpoints: [], model: 'sora-2' }), 'video');
  assert.equal(inferAiModelType({ endpoints: [], model: 'omni-moderation-latest' }), 'moderation');
  assert.equal(inferAiModelType({ endpoints: [], model: 'claude-sonnet-5' }), 'chat');
  assert.equal(inferAiModelType({ endpoints: [{ type: 'unknown', path: '/x' }] }), 'chat');
});

test('默认端点：chat 沿用协议，非对话固定单端点且返回新数组', () => {
  assert.deepEqual(defaultAiEndpointsForModelType('chat', 'openai'), [
    { type: 'openai', path: '/v1/chat/completions', method: 'POST' },
  ]);
  assert.deepEqual(defaultAiEndpointsForModelType('embedding'), [
    { type: 'embeddings', path: '/v1/embeddings', method: 'POST' },
  ]);
  const first = defaultAiEndpointsForModelType('tts');
  first[0].path = '/changed';
  assert.equal(defaultAiEndpointsForModelType('tts')[0].path, '/v1/audio/speech');
  assert.deepEqual(defaultAiEndpointsForModelType('video'), [
    { type: 'openai-video', path: '/v1/videos', method: 'POST' },
  ]);
});

test('端点兼容矩阵：非对话只接受对应语义，chat 接受四种对话端点', () => {
  assert.equal(aiEndpointCompatibleWithModelType('embedding', 'embeddings'), true);
  assert.equal(aiEndpointCompatibleWithModelType('embedding', 'openai'), false);
  assert.equal(aiEndpointCompatibleWithModelType('rerank', 'jina-rerank'), true);
  assert.equal(aiEndpointCompatibleWithModelType('tts', 'audio-speech'), true);
  assert.equal(aiEndpointCompatibleWithModelType('tts', 'audio-transcription'), false);
  assert.equal(aiEndpointCompatibleWithModelType('asr', 'audio-transcription'), true);
  assert.equal(aiEndpointCompatibleWithModelType('image', 'image-generation'), true);
  assert.equal(aiEndpointCompatibleWithModelType('video', 'openai-video'), true);
  assert.equal(aiEndpointCompatibleWithModelType('moderation', 'moderation'), true);
  for (const type of ['openai', 'openai-response', 'openai-response-compact', 'anthropic']) {
    assert.equal(aiEndpointCompatibleWithModelType('chat', type), true);
  }
  assert.equal(aiEndpointCompatibleWithModelType('chat', 'embeddings'), false);
  // 自定义类型名按路径语义判断。
  assert.equal(
    aiEndpointCompatibleWithModelType('embedding', {
      type: 'custom',
      path: '/v1/embeddings',
      method: 'POST',
    }),
    true
  );
});

test('normalizeAiModelConfig：旧调用默认 chat，新类型写入默认端点', () => {
  const legacy = normalizeAiModelConfig({
    protocol: 'anthropic',
    baseUrl: 'https://api.example.com',
    model: 'claude-sonnet-5',
    apiKey: 'sk-test',
  });
  assert.deepEqual(legacy.errors, []);
  assert.equal(legacy.value.modelType, 'chat');
  assert.deepEqual(legacy.value.capabilities, []);
  assert.deepEqual(legacy.value.typeConfig, {});
  assert.deepEqual(legacy.value.limits, {});
  assert.equal(legacy.value.endpoints[0].path, '/v1/messages');

  const embedding = normalizeAiModelConfig({
    modelType: 'embedding',
    baseUrl: 'https://api.example.com',
    model: 'bge-m3',
    apiKey: 'sk-test',
    endpoints: undefined,
  });
  assert.deepEqual(embedding.errors, []);
  assert.equal(embedding.value.modelType, 'embedding');
  assert.deepEqual(embedding.value.endpoints, [
    { type: 'embeddings', path: '/v1/embeddings', method: 'POST' },
  ]);

  const invalid = normalizeAiModelConfig({
    modelType: 'image-gen',
    baseUrl: 'https://api.example.com',
    model: 'x',
    apiKey: 'sk-test',
  });
  assert.ok(invalid.errors.some((message) => message.includes('模型类型')));
  assert.ok(
    invalid.errorDetails.some((item) => item.field === 'ai.modelType'),
    JSON.stringify(invalid.errorDetails)
  );
});

test('非对话只允许 1 个端点，且端点必须匹配类型', () => {
  const extra = normalizeAiModelConfig({
    modelType: 'embedding',
    baseUrl: 'https://api.example.com',
    model: 'bge-m3',
    apiKey: 'sk-test',
    endpoints: [
      { type: 'embeddings', path: '/v1/embeddings', method: 'POST' },
      { type: 'my-embed', path: '/v1/embeddings', method: 'POST' },
    ],
  });
  assert.ok(extra.errors.some((message) => message.includes('只允许 1 个端点')));
  assert.ok(extra.errorDetails.some((item) => item.field === 'ai.endpoints'));

  const wrong = normalizeAiModelConfig({
    modelType: 'tts',
    baseUrl: 'https://api.example.com',
    model: 'qwen3-tts-flash',
    apiKey: 'sk-test',
    endpoints: [{ type: 'anthropic', path: '/v1/messages', method: 'POST' }],
  });
  assert.ok(wrong.errors.some((message) => message.includes('不允许端点')));
  assert.ok(wrong.errorDetails.some((item) => item.field === 'ai.endpoints.0'));

  const chat = normalizeAiModelConfig({
    modelType: 'chat',
    baseUrl: 'https://api.example.com',
    model: 'claude-sonnet-5',
    apiKey: 'sk-test',
    endpoints: [
      { type: 'anthropic', path: '/v1/messages', method: 'POST' },
      { type: 'openai', path: '/v1/chat/completions', method: 'POST' },
    ],
  });
  assert.deepEqual(chat.errors, []);
  assert.equal(chat.value.endpoints.length, 2);
});

test('能力白名单：非法能力拒绝保存并返回字段级错误，重复能力去重', () => {
  const ok = normalizeAiModelConfig({
    modelType: 'tts',
    baseUrl: 'https://api.example.com',
    model: 'qwen3-tts-flash',
    apiKey: 'sk-test',
    capabilities: ['text', 'audio_out', 'text', 'voice_clone'],
  });
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(ok.value.capabilities, ['text', 'audio_out', 'voice_clone']);

  const bad = normalizeAiModelConfig({
    modelType: 'embedding',
    baseUrl: 'https://api.example.com',
    model: 'bge-m3',
    apiKey: 'sk-test',
    capabilities: ['text', 'tool_call', 'json'],
  });
  assert.ok(bad.errors.some((message) => message.includes('不支持能力')));
  assert.ok(bad.errorDetails.some((item) => item.field === 'ai.capabilities'));
  assert.deepEqual(bad.value.capabilities, ['text', 'tool_call', 'json'], 'Q2：不得静默过滤');
});

test('TTS 端点契约：统一 audio-speech，旧 volc-tts 不再归一而是拒绝', () => {
  assert.equal(AI_ENDPOINT_TYPES.length, 11);
  assert.ok(!AI_ENDPOINT_TYPES.includes('volc-tts'), '不得再新增 TTS 专用端点类型');
  assert.deepEqual(AI_ENDPOINT_INFO['audio-speech'], {
    label: 'OpenAI Audio Speech',
    short: 'Speech',
    protocol: 'openai',
    modelType: 'tts',
    defaultPath: '/v1/audio/speech',
    defaultMethod: 'POST',
  });
  assert.deepEqual(AI_MODEL_TYPE_INFO.tts.allowedEndpointTypes, ['audio-speech']);
  assert.deepEqual(defaultAiEndpointsForModelType('tts'), [
    { type: 'audio-speech', path: '/v1/audio/speech', method: 'POST' },
  ]);

  // 1.34.0 起旧 volc-tts 端点不做读取归一，保存/读取都直接拒绝。
  assert.match(normalizeAiEndpointType('volc-tts').error, /已停用/);
  assert.equal(aiEndpointSemantic({ type: 'volc-tts' }), null);
  assert.equal(
    aiEndpointSemantic({ type: 'my-router', path: '/api/v3/tts/unidirectional' }),
    null,
    '火山 v3 路径必须配合 audio-speech 端点，不能再按路径猜语义'
  );
  assert.equal(aiEndpointSemantic({ type: 'my-router', path: '/proxy' }), null);
  assert.equal(aiEndpointSemantic({ type: 'custom', path: '/v1/audio/speech' }), 'audio-speech');

  assert.equal(
    aiEndpointCompatibleWithModelType('tts', { type: 'volc-tts', path: '/api/v3/tts/unidirectional' }),
    false
  );
  assert.equal(
    aiEndpointCompatibleWithModelType('tts', { type: 'audio-speech', path: '/v1/audio/speech' }),
    true
  );
  assert.equal(
    aiEndpointCompatibleWithModelType('tts', {
      type: 'audio-transcription',
      path: '/v1/audio/transcriptions',
    }),
    false
  );
  assert.equal(
    inferAiModelType({
      endpoints: [{ type: 'volc-tts', path: '/api/v3/tts/unidirectional', method: 'POST' }],
    }),
    'chat'
  );
});

test('typeConfig 范围校验、去重与旧 TTS 字段拒绝', () => {
  // 旧 TTS 字段不再静默丢弃：保存请求必须字段级 400，避免“保存成功但没生效”。
  const legacy = normalizeAiModelConfig({
    modelType: 'tts',
    baseUrl: 'https://api.example.com',
    model: 'qwen3-tts-flash',
    apiKey: 'sk-test',
    typeConfig: {
      provider: 'openai',
      voices: ['serena'],
      formats: ['mp3'],
      sampleRates: [16000],
      strictVoices: true,
      speaker: 'zh_male_custom_bigtts',
    },
  });
  assert.ok(legacy.errors.length >= 5);
  for (const key of ['voices', 'formats', 'sampleRates', 'strictVoices', 'speaker']) {
    assert.ok(
      legacy.errorDetails.some((item) => item.field === `ai.typeConfig.${key}`),
      `缺少旧字段错误 ${key}`
    );
  }

  const bad = normalizeAiModelConfig({
    modelType: 'embedding',
    baseUrl: 'https://api.example.com',
    model: 'bge-m3',
    apiKey: 'sk-test',
    typeConfig: { dimensions: 70000, maxInputTokens: 1.5 },
  });
  assert.ok(bad.errors.some((message) => message.includes('向量维度必须在 1–65536 之间')));
  assert.ok(bad.errors.some((message) => message.includes('最大输入 tokens必须是整数')));
  assert.ok(bad.errorDetails.some((item) => item.field === 'ai.typeConfig.dimensions'));

  const asr = normalizeAiModelConfig({
    modelType: 'asr',
    baseUrl: 'https://api.example.com',
    model: 'fun-asr',
    apiKey: 'sk-test',
    typeConfig: { formats: ['mp3', 'exe'] },
  });
  assert.ok(asr.errors.some((message) => message.includes('音频格式「exe」不支持')));

  // provider 是唯一事实来源：缺省不再默认 openai，必须显式选择。
  const missingProvider = normalizeAiModelConfig({
    modelType: 'tts',
    baseUrl: 'https://api.example.com',
    model: 'qwen3-tts-flash',
    apiKey: 'sk-test',
    typeConfig: {},
  });
  assert.ok(missingProvider.errors.some((message) => message.includes('请选择上游供应商')));
});

function createTtsConfigNormalizer() {
  const speechEndpoints = [
    { type: 'audio-speech', path: '/v1/audio/speech', method: 'POST' },
  ];
  const normalizeTts = (typeConfig, endpoints = speechEndpoints) =>
    normalizeAiModelConfig({
      modelType: 'tts',
      baseUrl: 'https://openspeech.bytedance.com',
      model: 'seed-tts-2.0',
      apiKey: 'sk-test',
      endpoints,
      typeConfig,
    });
  return normalizeTts;
}

function assertTtsProviderDefaults(normalizeTts) {
  // 每个 provider 只补自己的默认值；不再注入 strictVoices。
  const expectedDefaults = {
    openai: { provider: 'openai', format: 'mp3' },
    azure: {
      provider: 'azure',
      format: 'mp3',
      apiVersion: '2024-02-15-preview',
    },
    'volcengine-v1': {
      provider: 'volcengine-v1',
      format: 'mp3',
      sampleRate: 24000,
      cluster: 'volcano_tts',
    },
    'volcengine-v3': {
      provider: 'volcengine-v3',
      defaultVoice: 'zh_female_xiaohe_uranus_bigtts',
      format: 'mp3',
      sampleRate: 24000,
      authMode: 'new-console',
      resourceId: 'seed-tts-2.0',
      protocol: 'http-chunked',
    },
    minimax: {
      provider: 'minimax',
      format: 'mp3',
      sampleRate: 24000,
    },
  };
  for (const [provider, expected] of Object.entries(expectedDefaults)) {
    const result = normalizeTts({ provider });
    assert.deepEqual(result.errors, [], `${provider} 不应有校验错误`);
    assert.deepEqual(result.value.typeConfig, expected, `${provider} 默认值不正确`);
  }
}

function assertTtsCustomAndUnknown(normalizeTts) {
  const custom = normalizeTts({
    provider: 'volcengine-v3',
    defaultVoice: 'zh_male_custom_bigtts',
    resourceId: 'seed-tts-custom',
    format: 'ogg_opus',
    sampleRate: 16000,
    authMode: 'legacy',
    protocol: 'sse',
    unknownField: 'ignored',
  });
  assert.deepEqual(custom.errors, []);
  assert.deepEqual(custom.value.typeConfig, {
    provider: 'volcengine-v3',
    defaultVoice: 'zh_male_custom_bigtts',
    format: 'ogg_opus',
    sampleRate: 16000,
    authMode: 'legacy',
    resourceId: 'seed-tts-custom',
    protocol: 'sse',
  });

  const bad = normalizeTts({
    provider: 'volcengine-v3',
    defaultVoice: 'x'.repeat(129),
    resourceId: 'bad id',
    format: 'wav',
    sampleRate: 12345,
    authMode: 'bad',
  });
  const fields = bad.errorDetails.map((item) => item.field);
  for (const field of [
    'ai.typeConfig.defaultVoice',
    'ai.typeConfig.resourceId',
    'ai.typeConfig.format',
    'ai.typeConfig.sampleRate',
    'ai.typeConfig.authMode',
  ]) {
    assert.ok(fields.includes(field), `缺少字段级错误 ${field}`);
  }
  assert.ok(bad.errors.some((message) => message.includes('不受当前上游供应商支持')));

  const unknown = normalizeTts({ provider: 'unknown-vendor' });
  assert.ok(unknown.errors.some((message) => message.includes('不受支持')));
  assert.deepEqual(unknown.value.typeConfig, {});
}

function assertTtsLegacyRejected(normalizeTts) {
  // 旧单厂商 volc-tts/speaker 资源不做保存归一：必须由启动迁移处理，
  // 未迁移时保存请求同时报旧字段 + 旧端点错误，不能悄悄转成 v3。
  const legacy = normalizeTts(
    {
      speaker: 'zh_male_custom_bigtts',
      resourceId: 'seed-tts-custom',
      format: 'ogg_opus',
      sampleRate: 16000,
    },
    [{ type: 'volc-tts', path: '/api/v3/tts/unidirectional', method: 'POST' }]
  );
  assert.ok(legacy.errors.some((message) => message.includes('已停用')));
  assert.ok(legacy.errors.some((message) => message.includes('已废弃')));
  assert.ok(!legacy.value.typeConfig.provider);
}

test('typeConfig 多 provider TTS：默认值、字段级校验与旧资源拒绝', () => {
  const normalizeTts = createTtsConfigNormalizer();
  assertTtsProviderDefaults(normalizeTts);
  assertTtsCustomAndUnknown(normalizeTts);
  assertTtsLegacyRejected(normalizeTts);
});

test('limits 只接受非负整数并返回字段级错误', () => {
  const ok = normalizeAiModelConfig({
    baseUrl: 'https://api.example.com',
    model: 'claude-sonnet-5',
    apiKey: 'sk-test',
    limits: { contextWindow: 200000, maxOutputTokens: 8192, empty: '' },
  });
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(ok.value.limits, { contextWindow: 200000, maxOutputTokens: 8192 });

  const bad = normalizeAiModelConfig({
    baseUrl: 'https://api.example.com',
    model: 'claude-sonnet-5',
    apiKey: 'sk-test',
    limits: { contextWindow: -1, 'bad key': 10 },
  });
  assert.ok(bad.errors.some((message) => message.includes('必须是非负整数')));
  assert.ok(bad.errors.some((message) => message.includes('字段名')));
  assert.ok(bad.errorDetails.some((item) => item.field === 'ai.limits.contextWindow'));
});

test('数据库迁移：端点语义 → 模型名 → chat，重复执行幂等且损坏 JSON 不阻塞', () => {
  const byEndpoint = addAiResource(
    { endpoints: [{ type: 'embeddings', path: '/v1/embeddings', method: 'POST' }], model: 'm1' },
    { slug: 'mig-endpoint' }
  );
  const byName = addAiResource({ endpoints: [], model: 'whisper-large-v3' }, { slug: 'mig-name' });
  const chat = addAiResource({ endpoints: [], model: 'claude-sonnet-5' }, { slug: 'mig-chat' });
  const broken = addAiResource({ endpoints: [], model: 'x' }, { slug: 'mig-broken' });
  const rawSet = db.prepare(
    'UPDATE resources SET ai_model_type = ?, ai_endpoints = ? WHERE id = ?'
  );
  rawSet.run('', JSON.stringify([{ type: 'embeddings', path: '/v1/embeddings', method: 'POST' }]), byEndpoint.id);
  rawSet.run('', '[]', byName.id);
  rawSet.run('', '[]', chat.id);
  rawSet.run('', '{not-json', broken.id);

  migrateAiModelTypes();
  const typeOf = (id) =>
    db.prepare('SELECT ai_model_type FROM resources WHERE id = ?').get(id).ai_model_type;
  assert.equal(typeOf(byEndpoint.id), 'embedding');
  assert.equal(typeOf(byName.id), 'asr');
  assert.equal(typeOf(chat.id), 'chat');
  assert.equal(typeOf(broken.id), 'chat');

  const snapshot = db
    .prepare('SELECT id, ai_model_type FROM resources ORDER BY id')
    .all()
    .map((row) => ({ ...row }));
  migrateAiModelTypes();
  assert.deepEqual(
    db.prepare('SELECT id, ai_model_type FROM resources ORDER BY id').all().map((row) => ({ ...row })),
    snapshot,
    '重复迁移不应改变任何行'
  );
});

test('rowToResource：类型空值兜底推断，损坏 JSON 回退为空值', () => {
  const resource = addAiResource(
    { modelType: 'tts', capabilities: ['text'], typeConfig: { strictVoices: true }, limits: { contextWindow: 4096 } },
    { slug: 'read-fallback' }
  );
  db.prepare(
    'UPDATE resources SET ai_model_type = ?, ai_capabilities = ?, ai_type_config = ?, ai_limits = ? WHERE id = ?'
  ).run('', '{bad-json', '[]', 'oops', resource.id);
  const row = db.prepare('SELECT * FROM resources WHERE id = ?').get(resource.id);
  const parsed = rowToResource(row);
  assert.equal(parsed.ai.modelType, 'chat');
  assert.deepEqual(parsed.ai.capabilities, []);
  assert.deepEqual(parsed.ai.typeConfig, {});
  assert.deepEqual(parsed.ai.limits, {});
});

test('插入与更新：4 个新字段可写入、可局部保留、可显式清空', () => {
  const created = addAiResource({
    modelType: 'embedding',
    capabilities: ['text'],
    typeConfig: { dimensions: 1024 },
    limits: { contextWindow: 8192 },
  });
  assert.equal(created.ai.modelType, 'embedding');
  assert.deepEqual(created.ai.capabilities, ['text']);
  assert.deepEqual(created.ai.typeConfig, { dimensions: 1024 });
  assert.deepEqual(created.ai.limits, { contextWindow: 8192 });

  // 未提交新字段时保留（toggle 等旧调用路径）。
  const toggled = updateResource(created.id, {
    ...created,
    name: '改名',
    ai: { ...created.ai, modelType: undefined, capabilities: undefined, typeConfig: undefined, limits: undefined },
  });
  assert.equal(toggled.name, '改名');
  assert.equal(toggled.ai.modelType, 'embedding');
  assert.deepEqual(toggled.ai.capabilities, ['text']);

  // 显式提交空值清空。
  const cleared = updateResource(created.id, {
    ...toggled,
    ai: { ...toggled.ai, capabilities: [], typeConfig: {}, limits: {} },
  });
  assert.deepEqual(cleared.ai.capabilities, []);
  assert.deepEqual(cleared.ai.typeConfig, {});
  assert.deepEqual(cleared.ai.limits, {});
});

test('聚合场景：默认 chat，非法场景与不兼容模型被服务端拒绝，语音接受 TTS/ASR', () => {
  const chatModel = addAiResource({ modelType: 'chat' });
  const tts = addAiResource({
    modelType: 'tts',
    endpoints: [{ type: 'audio-speech', path: '/v1/audio/speech', method: 'POST' }],
  });
  const asr = addAiResource({
    modelType: 'asr',
    endpoints: [{ type: 'audio-transcription', path: '/v1/audio/transcriptions', method: 'POST' }],
  });

  const legacy = normalizeAggregateInput({
    name: '旧聚合',
    slug: 'agg-legacy',
    kind: 'ai',
    modelIds: [chatModel.id],
  });
  assert.deepEqual(legacy.errors, []);
  assert.equal(legacy.value.config.scene, 'chat');

  const unknown = normalizeAggregateInput({
    name: '未知场景',
    slug: 'agg-unknown',
    kind: 'ai',
    scene: 'unknown',
    modelIds: [chatModel.id],
  });
  assert.ok(unknown.errors.some((message) => message.includes('网关场景必须是')));

  const mismatch = normalizeAggregateInput({
    name: '语音聚合',
    slug: 'agg-speech-bad',
    kind: 'ai',
    scene: 'speech',
    modelIds: [chatModel.id, tts.id],
  });
  assert.ok(
    mismatch.errors.some((message) => message.includes('不能加入语音网关')),
    JSON.stringify(mismatch.errors)
  );

  const speech = normalizeAggregateInput({
    name: '语音聚合',
    slug: 'agg-speech',
    kind: 'ai',
    scene: 'speech',
    modelIds: [tts.id, asr.id],
  });
  assert.deepEqual(speech.errors, []);
  assert.equal(speech.value.config.scene, 'speech');
});

test('网关模型列表：新增类型/能力/计费单位，按场景过滤，同名模型能力取并集', () => {
  const embeddingA = addAiResource({
    modelType: 'embedding',
    model: 'bge-m3',
    capabilities: ['text'],
    endpoints: [{ type: 'embeddings', path: '/v1/embeddings', method: 'POST' }],
  });
  const embeddingB = addAiResource({
    modelType: 'embedding',
    model: 'bge-m3',
    capabilities: ['text'],
    endpoints: [{ type: 'embeddings', path: '/v1/embeddings', method: 'POST' }],
  });
  const chat = addAiResource({ modelType: 'chat', model: 'claude-sonnet-5' });
  const aggregate = aiAggregate([embeddingA, embeddingB, chat], { scene: 'embedding' });

  const listed = listAiAggregateModels(aggregate);
  const byId = new Map(listed.map((item) => [item.id, item]));
  assert.equal(byId.get(embeddingA.id).modelType, 'embedding');
  assert.deepEqual(byId.get(embeddingA.id).capabilities, ['text']);
  assert.equal(byId.get(embeddingA.id).pricingUnit, 'tokens');

  const models = gatewayModelList(aggregate);
  assert.equal(models.length, 1, '场景外模型不应出现在 /v1/models');
  assert.equal(models[0].id, 'bge-m3');
  assert.equal(models[0].model_type, 'embedding');
  assert.deepEqual(models[0].capabilities, ['text']);
  assert.deepEqual(models[0].supported_endpoint_types, ['embeddings']);
  assert.ok(models[0].owned_by === 'sub-deck');

  // 旧聚合没有 scene 时保持 chat 行为，新字段是增量。
  const chatOnly = aiAggregate([chat]);
  const chatModels = gatewayModelList(chatOnly);
  assert.equal(chatModels.length, 1);
  assert.equal(chatModels[0].model_type, 'chat');
  assert.deepEqual(chatModels[0].capabilities, []);
});

test('sendGatewayInfo：chat 输出不变，非对话按场景给入口且不回显密钥', () => {
  const chatModel = addAiResource({ modelType: 'chat' });
  const chatRes = mockResponse();
  sendGatewayInfo(chatRes, aiAggregate([chatModel]));
  const chatInfo = JSON.parse(chatRes.body);
  assert.equal(chatInfo.scene, 'chat');
  assert.deepEqual(chatInfo.inbound_protocols, ['anthropic', 'openai', 'openai-responses']);
  assert.equal(chatInfo.endpoints.chat_completions, '/cc/ai-agg/v1/chat/completions');
  assert.equal(chatInfo.endpoints.responses, '/cc/ai-agg/v1/responses');
  assert.equal(chatInfo.endpoints.responses_compact, '/cc/ai-agg/v1/responses/compact');
  assert.equal(chatInfo.endpoints.count_tokens, '/cc/ai-agg/v1/messages/count_tokens');
  assert.equal(chatInfo.endpoints.models, '/cc/ai-agg/v1/models');
  assert.doesNotMatch(chatRes.body, /sk-|test-key/);

  const tts = addAiResource({
    modelType: 'tts',
    endpoints: [{ type: 'audio-speech', path: '/v1/audio/speech', method: 'POST' }],
  });
  const asr = addAiResource({
    modelType: 'asr',
    endpoints: [{ type: 'audio-transcription', path: '/v1/audio/transcriptions', method: 'POST' }],
  });
  const speechRes = mockResponse();
  sendGatewayInfo(speechRes, aiAggregate([tts, asr], { scene: 'speech' }));
  const speechInfo = JSON.parse(speechRes.body);
  assert.equal(speechInfo.scene, 'speech');
  assert.deepEqual(speechInfo.inbound_protocols, ['openai']);
  assert.deepEqual(Object.keys(speechInfo.endpoints).sort(), [
    'audio_speech',
    'audio_transcriptions',
    'models',
  ]);
  assert.equal(speechInfo.endpoints.audio_speech, '/cc/ai-agg/v1/audio/speech');
  assert.equal(speechInfo.endpoints.audio_transcriptions, '/cc/ai-agg/v1/audio/transcriptions');
  assert.doesNotMatch(speechRes.body, /sk-|test-key/);

  const video = addAiResource({
    modelType: 'video',
    endpoints: [{ type: 'openai-video', path: '/v1/videos', method: 'POST' }],
  });
  const videoRes = mockResponse();
  sendGatewayInfo(videoRes, aiAggregate([video], { scene: 'video' }));
  const videoInfo = JSON.parse(videoRes.body);
  assert.equal(videoInfo.endpoints.videos, '/cc/ai-agg/v1/videos');
  assert.equal(videoInfo.endpoints.models, '/cc/ai-agg/v1/models');
  assert.doesNotMatch(videoRes.body, /sk-|test-key/);
});

test('版本快照包含 4 个新字段与既有计费单位，且不写 Key', () => {
  const resource = addAiResource({
    modelType: 'tts',
    capabilities: ['text', 'audio_out', 'voice_clone'],
    typeConfig: { voices: ['serena'], formats: ['mp3'], sampleRates: [16000], strictVoices: true },
    limits: { contextWindow: 4096, maxOutputTokens: 1024 },
  });
  const payload = buildVersionPayload({
    ...resource,
    ai: {
      ...resource.ai,
      pricing: {
        ...resource.ai.pricing,
        unit: 'characters',
        unitSize: 10000,
        unitPrice: 0.015,
      },
    },
  });
  assert.equal(payload.ai.modelType, 'tts');
  assert.deepEqual(payload.ai.capabilities, ['text', 'audio_out', 'voice_clone']);
  assert.deepEqual(payload.ai.typeConfig, {
    voices: ['serena'],
    formats: ['mp3'],
    sampleRates: [16000],
    strictVoices: true,
  });
  assert.deepEqual(payload.ai.limits, { contextWindow: 4096, maxOutputTokens: 1024 });
  assert.equal(payload.ai.pricing.unit, 'characters');
  assert.equal(payload.ai.pricing.unitSize, 10000);
  assert.equal(payload.ai.pricing.unitPrice, 0.015);
  assert.equal(JSON.stringify(payload).includes('encrypted'), false);
  assert.equal(Object.hasOwn(payload.ai, 'apiKey'), false);

  const stored = recordResourceVersion(resource, { source: 'manual', actor: '管理员' });
  assert.equal(stored.created, true);
  const row = db
    .prepare('SELECT payload_encrypted FROM resource_versions WHERE resource_id = ?')
    .get(resource.id);
  const plain = decryptSecret(row.payload_encrypted);
  assert.ok(plain.includes('"modelType":"tts"'));
  assert.equal(plain.includes('apiKey'), false);
});

function insertLegacyAiVersion(resourceId, aiOverrides = {}) {
  const ai = {
    protocol: 'anthropic',
    endpoints: [{ type: 'anthropic', path: '/v1/messages', method: 'POST' }],
    baseUrl: 'https://api.example.com',
    model: 'legacy-model',
    auth: 'auto',
    thinkingPolicy: 'auto',
    allowPrivate: false,
    pricing: {
      input: 0,
      output: 0,
      cacheWrite: 0,
      cacheRead: 0,
      request: 0,
      multiplier: 1,
      configured: false,
    },
    ...aiOverrides,
  };
  const payload = { v: 1, kind: 'ai_model', ai };
  const latest = db
    .prepare('SELECT MAX(version_no) AS n FROM resource_versions WHERE resource_id = ?')
    .get(Number(resourceId));
  const versionNo = (Number(latest?.n) || 0) + 1;
  const result = db
    .prepare(
      `INSERT INTO resource_versions
        (resource_id, version_no, created_at, actor, source, content_bytes, content_hash,
         summary, restored_from_version_no, payload_version, ai_flags, payload_encrypted)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 1, ?, ?)`
    )
    .run(
      Number(resourceId),
      versionNo,
      new Date().toISOString(),
      '历史脚本',
      'manual',
      versionContentBytes(payload),
      versionPayloadHash(payload),
      JSON.stringify({ mode: 'initial' }),
      JSON.stringify(aiFlagsForPayload(payload)),
      encryptSecret(JSON.stringify(payload))
    );
  return { id: Number(result.lastInsertRowid), payload };
}

test('恢复旧快照：新字段回退 chat/空值，计费与端点保持', () => {
  const resource = addAiResource({ modelType: 'chat', model: 'legacy-model' });
  const legacy = insertLegacyAiVersion(resource.id);
  const before = findResourceById(resource.id);
  const restored = restoreResourceVersion(resource.id, legacy.id, {
    revision: before.revision,
    actor: '管理员',
  });
  assert.equal(restored.version.source, 'restore');
  const after = findResourceById(resource.id);
  assert.equal(after.ai.modelType, 'chat');
  assert.deepEqual(after.ai.capabilities, []);
  assert.deepEqual(after.ai.typeConfig, {});
  assert.deepEqual(after.ai.limits, {});
  assert.deepEqual(after.ai.pricing, before.ai.pricing);
  assert.equal(after.ai.model, 'legacy-model');
});

test('审计：4 个新字段使用中文标签，类型配置/限制转中文键值，不出现 Key', () => {
  const base = {
    id: 1,
    name: 'TTS 上游',
    slug: 'tts-upstream',
    kind: 'ai_model',
    enabled: true,
    ai: {
      protocol: 'anthropic',
      baseUrl: 'https://api.example.com',
      model: 'qwen3-tts-flash',
      modelType: 'chat',
      capabilities: [],
      typeConfig: {},
      limits: {},
      auth: 'auto',
      thinkingPolicy: 'auto',
      allowPrivate: false,
      endpoints: ['anthropic'],
      pricing: { input: 0, output: 0, cacheWrite: 0, cacheRead: 0, request: 0, multiplier: 1 },
      hasKey: true,
    },
  };
  const after = {
    ...base,
    ai: {
      ...base.ai,
      modelType: 'tts',
      capabilities: ['text', 'audio_out'],
      typeConfig: { voices: ['serena'], strictVoices: true },
      limits: { contextWindow: 4096 },
    },
  };
  const detail = resourceUpdateAudit(base, after, { aiKeyStatus: 'set' });
  const byField = new Map(detail.changes.map((item) => [item.field, item]));
  assert.equal(byField.get('ai.modelType').label, '模型类型');
  assert.equal(byField.get('ai.modelType').from, '对话 / LLM');
  assert.equal(byField.get('ai.modelType').to, '语音合成 / TTS');
  assert.deepEqual(byField.get('ai.capabilities').to, ['文本', '音频输出']);
  assert.match(byField.get('ai.typeConfig').to, /音色：serena/);
  assert.match(byField.get('ai.typeConfig').to, /严格音色：是/);
  assert.match(byField.get('ai.limits').to, /上下文窗口：4096/);
  const text = JSON.stringify(detail);
  // 字段名 ai.apiKey 是既有“密钥状态”审计行，不得携带密钥值。
  assert.equal(text.includes('sk-'), false);
  assert.equal(text.includes('encrypted'), false);
});
