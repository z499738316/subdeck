import assert from 'node:assert/strict';
import test from 'node:test';
import { cleanupTempDir, createTempDir } from './helpers/temp-dir.js';

const DATA_PREFIX = 'subdeck-ai-models-gateway-';
const dataDir = createTempDir(DATA_PREFIX);
process.env.DATA_DIR = dataDir;
delete process.env.AI_THINKING_MODE;

const { HttpError } = await import('../src/errors.js');
const { normalCandidates, resourceEndpointTypes, selectUpstreamEndpoint } =
  await import('../src/modules/ai-gateway/routing/candidates.js');
const { findEndpointByTypes } =
  await import('../src/modules/ai-gateway/internal/nonchat-candidates.js');
const { aiModelRows, aiWithRowOverrides } = await import('../src/shared/ai/models.js');

// 路由候选模块会间接打开 DATA_DIR 下的 DB；先关闭再删临时目录。
test.after(async () => {
  try {
    const { db } = await import('../src/db.js');
    db.close();
  } catch {
    /* 已关闭或本文件未加载 DB */
  }
  cleanupTempDir(dataDir, { prefix: DATA_PREFIX });
});

function resourceOf(models, overrides = {}) {
  return {
    id: 1,
    slug: 'multi-ai',
    name: 'Multi AI',
    kind: 'ai_model',
    enabled: true,
    ai: {
      protocol: 'openai',
      model: models[0]?.model || '',
      models,
      modelType: 'chat',
      capabilities: ['text'],
      typeConfig: {},
      hasKey: true,
      auth: 'auto',
      endpoints: [
        { name: 'Chat', type: 'openai', path: '/v1/chat/completions', method: 'POST' },
        { name: 'Embeddings', type: 'embeddings', path: '/v1/embeddings', method: 'POST' },
        { name: 'Speech', type: 'audio-speech', path: '/v1/audio/speech', method: 'POST' },
      ],
      ...overrides,
    },
  };
}

const aggregate = { config: { strategy: 'normal', modelIds: [1] } };

test('候选：按映射命中启用条目，上游名不参与匹配，跨类型/未命中 404', () => {
  const resource = resourceOf([
    { model: 'chat-up', mappings: ['chat-a', 'chat-alias'], type: 'chat' },
    { model: 'emb-up', mappings: ['emb-a'], type: 'embedding' },
    { model: 'off-up', mappings: ['off-a'], type: 'chat', enabled: false },
  ]);
  const hit = normalCandidates(aggregate, [resource], ' chat-alias ');
  assert.deepEqual(
    hit.map((item) => item.id),
    [1],
  );
  // 旧配置 scene 缺失按 chat 展开：embedding 目标不在聚合内，跨类型不回退。
  assert.throws(
    () => normalCandidates(aggregate, [resource], 'emb-a'),
    (err) => err instanceof HttpError && err.status === 404,
  );
  // 同名行存在但停用：有目标但不可用 → 503。
  assert.throws(
    () => normalCandidates(aggregate, [resource], 'off-a'),
    (err) => err instanceof HttpError && err.status === 503,
  );
  assert.throws(
    () => normalCandidates(aggregate, [resource], 'chat-up'),
    (err) => err instanceof HttpError && err.status === 404,
    '上游模型名不是客户端可见名',
  );
  assert.throws(
    () => normalCandidates(aggregate, [resource], 'missing'),
    (err) => err instanceof HttpError && err.status === 404,
  );
});

test('端点选择按命中条目的有效类型过滤', () => {
  const resource = resourceOf([{ model: 'chat-up', mappings: ['chat-a'], type: 'chat' }]);
  const chat = selectUpstreamEndpoint(resource.ai, 'openai', 'chat');
  assert.equal(chat.endpoint.type, 'openai');
  // embedding 条目不会命中对话端点
  assert.equal(selectUpstreamEndpoint(resource.ai, 'openai', 'embedding'), null);
  assert.equal(selectUpstreamEndpoint(resource.ai, 'anthropic', 'embedding'), null);
  // chat 仍可回退到 Anthropic 端点做协议转换
  const anthropicOnly = resourceOf([{ model: 'chat-up', mappings: ['chat-a'], type: 'chat' }], {
    endpoints: [{ name: 'Anthropic', type: 'anthropic', path: '/v1/messages', method: 'POST' }],
  });
  const converted = selectUpstreamEndpoint(anthropicOnly.ai, 'openai', 'chat');
  assert.equal(converted.endpoint.type, 'anthropic');
  assert.equal(converted.wire, 'anthropic');
  // 缺省 modelType 保持旧行为（全量端点）
  assert.equal(selectUpstreamEndpoint(resource.ai, 'openai').endpoint.type, 'openai');
});

test('resourceEndpointTypes 按行端点返回，缺省为所有行并集', () => {
  const resource = resourceOf([
    { model: 'chat-up', mappings: ['chat-a'], type: 'chat' },
    { model: 'emb-up', mappings: ['emb-a'], type: 'embedding' },
  ]);
  // 字符串类型 → 该类型首个行的有效端点（旧数据回退资源级兼容子集）
  assert.deepEqual(resourceEndpointTypes(resource.ai, 'chat'), ['openai']);
  assert.deepEqual(resourceEndpointTypes(resource.ai, 'embedding'), ['embeddings']);
  // 缺省 → 所有行端点并集；没有行使用的资源级 audio-speech 不再出现
  assert.deepEqual(resourceEndpointTypes(resource.ai), ['openai', 'embeddings']);
  // 行对象 → 只用该行有效端点
  const [chatRow, embRow] = aiModelRows(resource.ai);
  assert.deepEqual(resourceEndpointTypes(resource.ai, chatRow), ['openai']);
  assert.deepEqual(resourceEndpointTypes(resource.ai, embRow), ['embeddings']);
});

test('同类型两个 chat 行各自端点：selectUpstreamEndpoint 不串用', () => {
  const resource = resourceOf([
    {
      model: 'up-a',
      mappings: ['chat-a'],
      type: 'chat',
      endpoints: [{ name: 'Chat', type: 'openai', path: '/a/chat', method: 'POST' }],
    },
    {
      model: 'up-b',
      mappings: ['chat-b'],
      type: 'chat',
      endpoints: [{ name: 'Chat', type: 'openai', path: '/b/chat', method: 'GET' }],
    },
  ]);
  const [rowA, rowB] = aiModelRows(resource.ai);
  const a = selectUpstreamEndpoint(resource.ai, 'openai', rowA);
  assert.deepEqual(a.endpoint, { name: 'Chat', type: 'openai', path: '/a/chat', method: 'POST' });
  const b = selectUpstreamEndpoint(resource.ai, 'openai', rowB);
  assert.deepEqual(b.endpoint, { name: 'Chat', type: 'openai', path: '/b/chat', method: 'GET' });
  assert.equal(b.wire, 'openai');
  // 字符串类型保持旧语义：取该类型首个行
  assert.equal(selectUpstreamEndpoint(resource.ai, 'openai', 'chat').endpoint.path, '/a/chat');
});

test('行无端点（旧数据）：行视图回退资源级兼容子集，selectUpstreamEndpoint 用回退端点', () => {
  const resource = resourceOf([{ model: 'chat-up', mappings: ['chat-a'], type: 'chat' }], {
    endpoints: [
      { name: 'Anthropic', type: 'anthropic', path: '/legacy/messages', method: 'POST' },
      { name: 'Embeddings', type: 'embeddings', path: '/legacy/embeddings', method: 'POST' },
    ],
  });
  const [row] = aiModelRows(resource.ai);
  assert.equal(row.endpointsInherited, true);
  assert.deepEqual(row.effectiveEndpoints, [
    { name: 'Anthropic', type: 'anthropic', path: '/legacy/messages', method: 'POST' },
  ]);
  const selection = selectUpstreamEndpoint(resource.ai, 'anthropic', row);
  assert.deepEqual(selection.endpoint, {
    name: 'Anthropic',
    type: 'anthropic',
    path: '/legacy/messages',
    method: 'POST',
  });
  // aiWithRowOverrides 的端点视图就是该行有效端点，供 TTS/视频复用
  assert.deepEqual(aiWithRowOverrides(resource.ai, row).endpoints, row.effectiveEndpoints);
});

test('findEndpointByTypes：行存在时只查该行端点', () => {
  const resource = resourceOf([
    {
      model: 'emb-a-up',
      mappings: ['emb-a'],
      type: 'embedding',
      endpoints: [
        { name: 'Embeddings', type: 'embeddings', path: '/a/embeddings', method: 'POST' },
      ],
    },
    {
      model: 'emb-b-up',
      mappings: ['emb-b'],
      type: 'embedding',
      endpoints: [
        { name: 'Embeddings', type: 'embeddings', path: '/b/embeddings', method: 'POST' },
      ],
    },
  ]);
  const [rowA, rowB] = aiModelRows(resource.ai);
  assert.equal(findEndpointByTypes(resource.ai, ['embeddings'], rowA).path, '/a/embeddings');
  assert.equal(findEndpointByTypes(resource.ai, ['embeddings'], rowB).path, '/b/embeddings');
  // 缺省行时保持资源全量端点旧行为（资源级端点）
  assert.equal(findEndpointByTypes(resource.ai, ['embeddings']).path, '/v1/embeddings');
});

test('单模型资源（无 models 列）端点与候选行为等价', () => {
  const legacy = {
    id: 2,
    slug: 'legacy-ai',
    name: 'Legacy',
    kind: 'ai_model',
    enabled: true,
    ai: {
      protocol: 'anthropic',
      model: 'claude-x',
      modelType: 'chat',
      capabilities: [],
      typeConfig: {},
      hasKey: true,
      auth: 'auto',
      endpoints: [{ name: 'Anthropic', type: 'anthropic', path: '/v1/messages', method: 'POST' }],
    },
  };
  const hit = normalCandidates(
    { config: { strategy: 'normal', modelIds: [2] } },
    [legacy],
    'claude-x',
  );
  assert.equal(hit.length, 1);
  const selection = selectUpstreamEndpoint(legacy.ai, 'anthropic', 'chat');
  assert.equal(selection.endpoint.type, 'anthropic');
  assert.deepEqual(resourceEndpointTypes(legacy.ai, 'chat'), ['anthropic']);
});
