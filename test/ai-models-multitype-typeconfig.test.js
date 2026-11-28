/*
 * 多类型资源的行级类型（2026-11-26 契约）：
 * - 行 type 为空继承资源级；行 type 覆盖资源级且决定端点兼容；
 * - 行 capabilities/typeConfig 已冻结移除：提交值忽略、不报错、不保存；
 * - 资源级旧 typeConfig 只在编辑既有资源时原样保留（TTS provider baseUrl 回退），
 *   新提交不再校验/覆盖。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-models-multitype-'));
process.env.DATA_DIR = dataDir;

const { normalizeAiModelConfig } =
  await import('../src/modules/resources/ai-config/model-config.js');

test.after(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const CHAT_ENDPOINT = {
  name: 'Chat',
  type: 'openai',
  path: '/v1/chat/completions',
  method: 'POST',
};
const SPEECH_ENDPOINT = {
  name: 'Speech',
  type: 'audio-speech',
  path: '/v1/audio/speech',
  method: 'POST',
};
const EMBEDDING_ENDPOINT = {
  name: 'Embeddings',
  type: 'embeddings',
  path: '/v1/embeddings',
  method: 'POST',
};

const BASE = {
  protocol: 'openai',
  baseUrl: 'https://api.example.com',
  auth: 'none',
  allowPrivate: false,
  modelType: 'chat',
  model: 'chat-x',
  models: [
    {
      model: 'up-chat',
      mappings: ['chat-alias'],
      enabled: true,
      type: 'chat',
      endpoints: [CHAT_ENDPOINT],
    },
    {
      model: 'up-tts',
      mappings: ['tts-alias'],
      enabled: true,
      type: 'tts',
      endpoints: [SPEECH_ENDPOINT],
    },
  ],
};

function normalize(ai) {
  return normalizeAiModelConfig({ ...BASE, ...ai }, null, { requireKey: false });
}

test('chat + tts：行 type 决定端点兼容，保存不要求 provider/typeConfig', () => {
  const result = normalize({});
  assert.deepEqual(result.errors, []);
  assert.deepEqual(
    result.value.models.map((row) => row.type),
    ['chat', 'tts'],
  );
  assert.deepEqual(
    result.value.models.map((row) => row.endpoints.map((item) => item.type)),
    [['openai'], ['audio-speech']],
  );
  // 行不再有 typeConfig/capabilities（旧字段即使提交也不保存）。
  for (const row of result.value.models) {
    assert.equal(Object.hasOwn(row, 'typeConfig'), false);
    assert.equal(Object.hasOwn(row, 'capabilities'), false);
  }
  assert.deepEqual(result.value.typeConfig, {}, '新保存不写资源级 typeConfig');
});

test('行 type 留空继承资源级类型；显式 type 覆盖', () => {
  const result = normalize({
    modelType: 'embedding',
    models: [
      { model: 'up-blank', mappings: ['blank-alias'], endpoints: [EMBEDDING_ENDPOINT] },
      {
        model: 'up-chat',
        mappings: ['chat-alias'],
        type: 'chat',
        endpoints: [CHAT_ENDPOINT],
      },
    ],
  });
  assert.deepEqual(result.errors, []);
  assert.deepEqual(
    result.value.models.map((row) => row.type),
    ['', 'chat'],
  );
});

test('行 capabilities/typeConfig 提交忽略：不报错、不保存、不覆盖资源级旧值', () => {
  const result = normalize({
    models: [
      {
        model: 'up-chat',
        mappings: ['chat-alias'],
        type: 'chat',
        endpoints: [CHAT_ENDPOINT],
        capabilities: ['nope'],
        typeConfig: { provider: 'bogus' },
      },
      {
        model: 'up-tts',
        mappings: ['tts-alias'],
        type: 'tts',
        endpoints: [SPEECH_ENDPOINT],
        capabilities: ['tool_call'],
        typeConfig: {},
      },
    ],
  });
  assert.deepEqual(result.errors, []);
  assert.equal(Object.hasOwn(result.value.models[0], 'capabilities'), false);
  assert.equal(Object.hasOwn(result.value.models[0], 'typeConfig'), false);
  assert.deepEqual(result.value.capabilities, []);
  assert.deepEqual(result.value.typeConfig, {});
});

test('既有资源级旧 typeConfig：编辑时原样保留，提交新值不生效', () => {
  const existing = {
    model: 'legacy-tts',
    baseUrl: 'https://api.example.com',
    modelType: 'chat',
    protocol: 'openai',
    auth: 'auto',
    capabilities: ['text'],
    typeConfig: { provider: 'openai', voices: ['serena'] },
    limits: {},
    hasKey: true,
  };
  const result = normalizeAiModelConfig(
    {
      models: [
        { model: 'up-chat', mappings: ['chat-alias'], type: 'chat', endpoints: [CHAT_ENDPOINT] },
        { model: 'up-tts', mappings: ['tts-alias'], type: 'tts', endpoints: [SPEECH_ENDPOINT] },
      ],
      capabilities: ['tool_call'],
      typeConfig: { provider: 'minimax' },
    },
    existing,
    { requireKey: false },
  );
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.value.typeConfig, { provider: 'openai', voices: ['serena'] });
  assert.deepEqual(result.value.capabilities, ['text']);
});

test('行类型覆盖与不兼容端点拒绝', () => {
  const kept = normalize({
    models: [
      { model: 'up-chat', mappings: ['chat-alias'], type: 'chat', endpoints: [CHAT_ENDPOINT] },
    ],
  });
  assert.deepEqual(kept.errors, []);
  assert.equal(kept.value.models[0].type, 'chat');

  const incompatible = normalize({
    models: [
      {
        model: 'up-emb',
        mappings: ['emb-alias'],
        type: 'embedding',
        endpoints: [CHAT_ENDPOINT],
      },
    ],
  });
  assert.ok(incompatible.errors.some((message) => message.includes('不支持')));
  assert.ok(
    incompatible.errorDetails.some((item) => item.field === 'ai.models.0.endpoints.0.type'),
  );
});
