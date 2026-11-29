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
const { db, findResourceById, insertResource, migrateAiModelTypes, rowToResource, updateResource } =
  await import('../src/db.js');
const { normalizeAggregateInput } = await import('../src/aggregates.js');
const { gatewayModelList, listAiAggregateModels, sendGatewayInfo } =
  await import('../src/modules/ai-gateway/service.js');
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
  const targets = models.flatMap((resource) => {
    const rows =
      Array.isArray(resource.ai?.models) && resource.ai.models.length
        ? resource.ai.models
        : [{ model: resource.ai?.model, type: resource.ai?.modelType }];
    return rows.map((row) => ({
      resourceId: resource.id,
      model: row.model,
      type: row.type || resource.ai?.modelType,
      priority: 10,
      weight: 10,
    }));
  });
  return {
    id: 1,
    name: 'AI 聚合',
    slug: 'ai-agg',
    kind: 'ai',
    enabled: true,
    config: { mode: 'primary_backup', targets, ...config },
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
    '端点语义应优先于模型名',
  );
  assert.equal(
    inferAiModelType({
      endpoints: [{ type: 'custom', path: '/v1/rerank', method: 'POST' }],
      model: 'bge-m3',
    }),
    'rerank',
  );
  // 1.32.2 旧资源常见形态：对话端点 + 带 embedding 关键词的模型名。
  // 对话端点语义必须优先，不能被 bge-m3 推断成 embedding（AC-08）。
  assert.equal(
    inferAiModelType({
      endpoints: [{ type: 'openai', path: '/v1/chat/completions', method: 'POST' }],
      model: 'bge-m3',
    }),
    'chat',
  );
  assert.equal(
    inferAiModelType({
      endpoints: [{ type: 'anthropic', path: '/v1/messages', method: 'POST' }],
      model: 'whisper-large-v3',
    }),
    'chat',
  );
  assert.equal(
    inferAiModelType({
      endpoints: [
        { type: 'embeddings', path: '/v1/embeddings', method: 'POST' },
        { type: 'openai', path: '/v1/chat/completions', method: 'POST' },
      ],
    }),
    'chat',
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
    { name: 'Chat', type: 'openai', path: '/v1/chat/completions', method: 'POST' },
  ]);
  assert.deepEqual(defaultAiEndpointsForModelType('embedding'), [
    { name: 'Embeddings', type: 'embeddings', path: '/v1/embeddings', method: 'POST' },
  ]);
  const first = defaultAiEndpointsForModelType('tts');
  first[0].path = '/changed';
  assert.equal(defaultAiEndpointsForModelType('tts')[0].path, '/v1/audio/speech');
  assert.deepEqual(defaultAiEndpointsForModelType('video'), [
    { name: 'Video', type: 'openai-video', path: '/v1/videos', method: 'POST' },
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
    true,
  );
});

test('normalizeAiModelConfig：旧调用默认 chat，新类型写入默认端点（含 name 与映射）', () => {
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
  assert.deepEqual(legacy.value.models[0].mappings, ['claude-sonnet-5']);
  assert.deepEqual(legacy.value.models[0].endpoints, [
    { name: 'Anthropic', type: 'anthropic', path: '/v1/messages', method: 'POST' },
  ]);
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
    { name: 'Embeddings', type: 'embeddings', path: '/v1/embeddings', method: 'POST' },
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
    JSON.stringify(invalid.errorDetails),
  );
});

test('非对话只能有 1 条端点，且端点必须匹配类型', () => {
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
  assert.ok(extra.errors.some((message) => message.includes('只能有 1 条端点')));
  assert.ok(extra.errorDetails.some((item) => item.field === 'ai.models.0.endpoints'));

  const wrong = normalizeAiModelConfig({
    modelType: 'tts',
    baseUrl: 'https://api.example.com',
    model: 'qwen3-tts-flash',
    apiKey: 'sk-test',
    endpoints: [{ type: 'anthropic', path: '/v1/messages', method: 'POST' }],
  });
  assert.ok(wrong.errors.some((message) => message.includes('不支持')));
  assert.ok(wrong.errorDetails.some((item) => item.field === 'ai.models.0.endpoints.0.type'));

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

test('资源级能力/typeConfig 冻结：提交值忽略，既有旧值原样保留', () => {
  const ignored = normalizeAiModelConfig({
    modelType: 'tts',
    baseUrl: 'https://api.example.com',
    model: 'qwen3-tts-flash',
    apiKey: 'sk-test',
    capabilities: ['text', 'nope'],
    typeConfig: { provider: 'openai', bogus: true },
  });
  assert.deepEqual(ignored.errors, []);
  assert.deepEqual(ignored.value.capabilities, [], '新保存不写资源级能力');
  assert.deepEqual(ignored.value.typeConfig, {}, '新保存不写资源级 typeConfig');

  const existing = {
    model: 'old-tts',
    baseUrl: 'https://api.example.com',
    modelType: 'tts',
    protocol: 'anthropic',
    auth: 'auto',
    capabilities: ['text', 'audio_out'],
    typeConfig: { provider: 'openai', voices: ['serena'] },
    limits: {},
    hasKey: true,
  };
  const preserved = normalizeAiModelConfig(
    {
      baseUrl: 'https://api.example.com',
      model: 'qwen3-tts-flash',
      capabilities: ['tool_call'],
      typeConfig: { provider: 'azure' },
    },
    existing,
  );
  assert.deepEqual(preserved.errors, []);
  assert.deepEqual(preserved.value.capabilities, ['text', 'audio_out']);
  assert.deepEqual(preserved.value.typeConfig, { provider: 'openai', voices: ['serena'] });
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
    { name: 'Speech', type: 'audio-speech', path: '/v1/audio/speech', method: 'POST' },
  ]);

  // 1.34.0 起旧 volc-tts 端点不做读取归一，保存/读取都直接拒绝。
  assert.match(normalizeAiEndpointType('volc-tts').error, /volc-tts 停用/);
  assert.equal(aiEndpointSemantic({ type: 'volc-tts' }), null);
  assert.equal(
    aiEndpointSemantic({ type: 'my-router', path: '/api/v3/tts/unidirectional' }),
    null,
    '火山 v3 路径必须配合 audio-speech 端点，不能再按路径猜语义',
  );
  assert.equal(aiEndpointSemantic({ type: 'my-router', path: '/proxy' }), null);
  assert.equal(aiEndpointSemantic({ type: 'custom', path: '/v1/audio/speech' }), 'audio-speech');

  assert.equal(
    aiEndpointCompatibleWithModelType('tts', {
      type: 'volc-tts',
      path: '/api/v3/tts/unidirectional',
    }),
    false,
  );
  assert.equal(
    aiEndpointCompatibleWithModelType('tts', { type: 'audio-speech', path: '/v1/audio/speech' }),
    true,
  );
  assert.equal(
    aiEndpointCompatibleWithModelType('tts', {
      type: 'audio-transcription',
      path: '/v1/audio/transcriptions',
    }),
    false,
  );
  assert.equal(
    inferAiModelType({
      endpoints: [{ type: 'volc-tts', path: '/api/v3/tts/unidirectional', method: 'POST' }],
    }),
    'chat',
  );
});

test('TTS 旧资源级 typeConfig：仅用于 baseUrl 默认回退，提交值忽略', () => {
  const existing = {
    model: 'old-tts',
    baseUrl: '',
    modelType: 'tts',
    protocol: 'anthropic',
    auth: 'auto',
    capabilities: ['text', 'audio_out'],
    typeConfig: { provider: 'openai', voices: ['serena'] },
    limits: {},
    hasKey: true,
  };
  const withDefaultBase = normalizeAiModelConfig({ model: 'qwen3-tts-flash' }, existing);
  assert.deepEqual(withDefaultBase.errors, []);
  assert.equal(withDefaultBase.value.baseUrl, 'https://api.openai.com/');
  assert.deepEqual(withDefaultBase.value.typeConfig, {
    provider: 'openai',
    voices: ['serena'],
  });

  const volcExisting = {
    ...existing,
    typeConfig: { provider: 'volcengine-v3', defaultVoice: 'zh_female_xiaohe_uranus_bigtts' },
  };
  const volc = normalizeAiModelConfig({ model: 'seed-tts-2.0' }, volcExisting);
  assert.deepEqual(volc.errors, []);
  assert.equal(volc.value.baseUrl, 'https://openspeech.bytedance.com/');

  // 新提交的 typeConfig 不落库、不参与默认 baseUrl；旧 volc-tts 端点仍拒绝。
  const rawIgnored = normalizeAiModelConfig({
    modelType: 'tts',
    baseUrl: 'https://api.example.com',
    model: 'seed-tts-2.0',
    apiKey: 'sk-test',
    typeConfig: { provider: 'openai' },
    endpoints: [{ type: 'volc-tts', path: '/api/v3/tts/unidirectional', method: 'POST' }],
  });
  assert.deepEqual(rawIgnored.value.typeConfig, {});
  assert.ok(rawIgnored.errors.some((message) => message.includes('volc-tts 停用')));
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
    { slug: 'mig-endpoint' },
  );
  const byName = addAiResource({ endpoints: [], model: 'whisper-large-v3' }, { slug: 'mig-name' });
  const chat = addAiResource({ endpoints: [], model: 'claude-sonnet-5' }, { slug: 'mig-chat' });
  const broken = addAiResource({ endpoints: [], model: 'x' }, { slug: 'mig-broken' });
  const rawSet = db.prepare(
    'UPDATE resources SET ai_model_type = ?, ai_endpoints = ? WHERE id = ?',
  );
  rawSet.run(
    '',
    JSON.stringify([{ type: 'embeddings', path: '/v1/embeddings', method: 'POST' }]),
    byEndpoint.id,
  );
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
    db
      .prepare('SELECT id, ai_model_type FROM resources ORDER BY id')
      .all()
      .map((row) => ({ ...row })),
    snapshot,
    '重复迁移不应改变任何行',
  );
});

test('rowToResource：类型空值兜底推断，损坏 JSON 回退为空值', () => {
  const resource = addAiResource(
    {
      modelType: 'tts',
      capabilities: ['text'],
      typeConfig: { strictVoices: true },
      limits: { contextWindow: 4096 },
    },
    { slug: 'read-fallback' },
  );
  db.prepare(
    'UPDATE resources SET ai_model_type = ?, ai_capabilities = ?, ai_type_config = ?, ai_limits = ? WHERE id = ?',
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
    ai: {
      ...created.ai,
      modelType: undefined,
      capabilities: undefined,
      typeConfig: undefined,
      limits: undefined,
    },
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

function createSceneFixtures() {
  return {
    chatModel: addAiResource({ modelType: 'chat' }),
    tts: addAiResource({
      modelType: 'tts',
      endpoints: [{ type: 'audio-speech', path: '/v1/audio/speech', method: 'POST' }],
    }),
    asr: addAiResource({
      modelType: 'asr',
      endpoints: [
        { type: 'audio-transcription', path: '/v1/audio/transcriptions', method: 'POST' },
      ],
    }),
  };
}

function assertSceneLegacyAndUnknown(chatModel) {
  const legacy = normalizeAggregateInput({
    name: '旧聚合',
    slug: 'agg-legacy',
    kind: 'ai',
    modelIds: [chatModel.id],
  });
  assert.deepEqual(legacy.errors, []);
  assert.equal(Object.hasOwn(legacy.value.config, 'scene'), false, '旧 scene 不写入新配置');
  // 旧配置 scene 缺失：目标池展开该资源全部模型行。
  assert.deepEqual(
    legacy.value.config.targets.map((target) => target.resourceId),
    [chatModel.id],
  );

  const unknown = normalizeAggregateInput({
    name: '未知场景',
    slug: 'agg-unknown',
    kind: 'ai',
    scene: 'unknown',
    modelIds: [chatModel.id],
  });
  assert.deepEqual(unknown.errors, []);
  assert.equal(Object.hasOwn(unknown.value.config, 'scene'), false, '任意旧 scene 均忽略');
}

function assertSceneSpeechTargets(chatModel, tts, asr) {
  const speechOnly = normalizeAggregateInput({
    name: '语音聚合',
    slug: 'agg-speech-bad',
    kind: 'ai',
    scene: 'speech',
    modelIds: [chatModel.id, tts.id],
  });
  assert.deepEqual(speechOnly.errors, []);
  // 旧 scene=speech 不再过滤目标类型：两个资源的全部模型行都展开。
  assert.deepEqual(
    speechOnly.value.config.targets.map((target) => [target.resourceId, target.type]),
    [
      [chatModel.id, 'chat'],
      [tts.id, 'tts'],
    ],
  );

  const speech = normalizeAggregateInput({
    name: '语音聚合',
    slug: 'agg-speech',
    kind: 'ai',
    scene: 'speech',
    modelIds: [tts.id, asr.id],
  });
  assert.deepEqual(speech.errors, []);
  assert.equal(Object.hasOwn(speech.value.config, 'scene'), false);
  assert.deepEqual(
    speech.value.config.targets.map((target) => target.type),
    ['tts', 'asr'],
  );
}

test('旧配置 scene 忽略：缺失/任意值等价 all，目标池展开全部模型行', () => {
  const { chatModel, tts, asr } = createSceneFixtures();
  assertSceneLegacyAndUnknown(chatModel);
  assertSceneSpeechTargets(chatModel, tts, asr);
});

let gwListSeq = 0;

const GW_CHAT_ENDPOINT = {
  name: 'Chat',
  type: 'openai',
  path: '/v1/chat/completions',
  method: 'POST',
};
const GW_ANTHROPIC_ENDPOINT = {
  name: 'Anthropic',
  type: 'anthropic',
  path: '/v1/messages',
  method: 'POST',
};
const GW_EMBEDDING_ENDPOINT = {
  name: 'Embeddings',
  type: 'embeddings',
  path: '/v1/embeddings',
  method: 'POST',
};

function gatewayRow(model, mappings, type, endpoints, enabled = true) {
  return { model, mappings, enabled, type, endpoints };
}

function createGatewayListResources() {
  gwListSeq += 1;
  const suffix = gwListSeq;
  const chatMulti = addAiResource(
    {
      modelType: 'chat',
      model: 'up-a',
      models: [gatewayRow('up-a', ['chat-alias-a', 'chat-alias-b'], 'chat', [GW_CHAT_ENDPOINT])],
    },
    { slug: `gw-chat-multi-${suffix}` },
  );
  const sharedAnthropic = addAiResource(
    {
      modelType: 'chat',
      model: 'up-b',
      models: [gatewayRow('up-b', ['shared'], 'chat', [GW_ANTHROPIC_ENDPOINT])],
    },
    { slug: `gw-chat-b-${suffix}` },
  );
  const sharedOpenAi = addAiResource(
    {
      modelType: 'chat',
      model: 'up-c',
      models: [
        gatewayRow('up-c', ['shared', 'off-alias'], 'chat', [GW_CHAT_ENDPOINT]),
        gatewayRow('up-disabled', ['disabled-alias'], 'chat', [GW_CHAT_ENDPOINT], false),
      ],
    },
    { slug: `gw-chat-c-${suffix}` },
  );
  const embedding = addAiResource(
    {
      modelType: 'embedding',
      model: 'up-e',
      models: [gatewayRow('up-e', ['embed-alias'], 'embedding', [GW_EMBEDDING_ENDPOINT])],
    },
    { slug: `gw-embedding-${suffix}` },
  );
  return { chatMulti, sharedAnthropic, sharedOpenAi, embedding };
}

test('聚合模型列表：每个映射一条、capabilities 恒空、上游名不外泄', () => {
  const resources = createGatewayListResources();
  const aggregate = aiAggregate(
    [resources.chatMulti, resources.sharedAnthropic, resources.sharedOpenAi, resources.embedding],
    { scene: 'chat' },
  );
  const listed = listAiAggregateModels(aggregate);
  const byModel = new Map(listed.map((item) => [item.model, item]));
  assert.deepEqual([...byModel.keys()].sort(), [
    'chat-alias-a',
    'chat-alias-b',
    'disabled-alias',
    'embed-alias',
    'off-alias',
    'shared',
  ]);
  assert.equal(
    listed.filter((item) => item.model === 'shared').length,
    2,
    '同一映射跨资源时每条资源各出一条',
  );
  assert.equal(byModel.get('chat-alias-a').modelType, 'chat');
  assert.deepEqual(byModel.get('chat-alias-a').capabilities, []);
  assert.equal(byModel.get('chat-alias-a').pricingUnit, 'tokens');
  assert.equal(
    listed.some((item) => item.model === 'up-a'),
    false,
    '上游名不得作为公开 id',
  );
});

test('网关模型列表：按映射去重、同名映射合并端点、停用过滤', () => {
  const resources = createGatewayListResources();
  const aggregate = aiAggregate(
    [resources.chatMulti, resources.sharedAnthropic, resources.sharedOpenAi, resources.embedding],
    { scene: 'chat' },
  );
  const models = gatewayModelList(aggregate);
  const ids = models.map((item) => item.id).sort();
  assert.deepEqual(ids, ['chat-alias-a', 'chat-alias-b', 'embed-alias', 'off-alias', 'shared']);
  assert.equal(
    models.some((item) => item.id === 'disabled-alias'),
    false,
    '停用行不出现',
  );
  assert.equal(
    models.some((item) => item.id === 'up-a'),
    false,
    '上游名不出现在 /v1/models',
  );
  const shared = models.find((item) => item.id === 'shared');
  assert.deepEqual([...shared.supported_endpoint_types].sort(), ['anthropic', 'openai']);
  for (const model of models) {
    assert.deepEqual(model.capabilities, []);
    assert.equal(model.owned_by, 'sub-deck');
  }

  // 旧 scene 只兼容读取，不参与 /v1/models 过滤。
  const embedModels = gatewayModelList(
    aiAggregate([resources.chatMulti, resources.embedding], { scene: 'embedding' }),
  );
  assert.deepEqual(embedModels.map((item) => item.id).sort(), [
    'chat-alias-a',
    'chat-alias-b',
    'embed-alias',
  ]);
  const chatOnly = gatewayModelList(aiAggregate([resources.chatMulti]));
  assert.deepEqual(chatOnly.map((item) => item.id).sort(), ['chat-alias-a', 'chat-alias-b']);
  assert.equal(chatOnly[0].model_type, 'chat');
});

test('sendGatewayInfo：chat 输出不变，非对话按目标类型给入口且不回显密钥', () => {
  const chatModel = addAiResource({ modelType: 'chat' });
  const chatRes = mockResponse();
  sendGatewayInfo(chatRes, aiAggregate([chatModel]));
  const chatInfo = JSON.parse(chatRes.body);
  assert.equal(Object.hasOwn(chatInfo, 'scene'), false, '公开 info 不输出旧 scene');
  assert.equal(chatInfo.mode, 'primary_backup');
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
  assert.equal(Object.hasOwn(speechInfo, 'scene'), false, '旧 scene 不出现在公开 info');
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
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 1, ?, ?)`,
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
      encryptSecret(JSON.stringify(payload)),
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
