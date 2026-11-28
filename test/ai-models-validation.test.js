/*
 * AI 多模型 P1a（2026-11-26 契约）：normalizeAiModelConfig 的模型/映射校验。
 * 覆盖输入优先级、模型名、映射（默认/唯一/长度/控制字符）、类型继承、
 * 端点 name/type/path/method 校验、镜像与旧字段忽略；全部使用合成模型名，不触网。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-models-validation-'));
process.env.DATA_DIR = dataDir;

const { normalizeAiModelConfig } = await import('../src/resources.js');

test.after(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const BASE = {
  protocol: 'anthropic',
  baseUrl: 'https://api.example.test',
  model: 'm1',
  apiKey: 'sk-test',
};

const CHAT_ENDPOINT = {
  name: 'Chat',
  type: 'openai',
  path: '/v1/chat/completions',
  method: 'POST',
};
const EMBEDDING_ENDPOINT = {
  name: 'Embeddings',
  type: 'embeddings',
  path: '/v1/embeddings',
  method: 'POST',
};

function normalize(extra = {}) {
  return normalizeAiModelConfig({ ...BASE, ...extra });
}

function fieldsOf(result, field) {
  return result.errorDetails.filter((item) => item.field === field).map((item) => item.message);
}

test('legacy ai.model 转单条：默认映射=模型名；显式空列表允许（0 模型集群）', () => {
  const legacy = normalize();
  assert.deepEqual(legacy.errors, []);
  assert.equal(legacy.value.model, 'm1');
  assert.deepEqual(legacy.value.models, [
    {
      model: 'm1',
      mappings: ['m1'],
      enabled: true,
      type: '',
      endpoints: [{ name: 'Anthropic', type: 'anthropic', path: '/v1/messages', method: 'POST' }],
    },
  ]);
  assert.deepEqual(Object.keys(legacy.value.models[0]), [
    'model',
    'mappings',
    'enabled',
    'type',
    'endpoints',
  ]);
  assert.equal(Object.hasOwn(legacy.value.models[0], 'upstream'), false);
  assert.equal(Object.hasOwn(legacy.value.models[0], 'capabilities'), false);
  assert.equal(Object.hasOwn(legacy.value.models[0], 'typeConfig'), false);
  // ai_endpoints 兼容镜像 = 首启用行端点
  assert.deepEqual(legacy.value.endpoints, legacy.value.models[0].endpoints);
  assert.equal(legacy.value.protocol, 'anthropic');

  const empty = normalize({ models: [] });
  assert.deepEqual(empty.errors, []);
  assert.deepEqual(empty.errorDetails, []);
  assert.deepEqual(empty.value.models, []);
  assert.equal(empty.value.model, '');
  assert.deepEqual(empty.value.endpoints, []);

  const invalid = normalize({ models: 'm1' });
  assert.equal(invalid.errors[0], '模型列表格式不正确');
});

test('模型名（上游名）：必填、≤200、控制字符，错误定位到行字段', () => {
  const emptyName = normalize({ models: [{ model: '' }] });
  assert.ok(emptyName.errors.includes('模型名称不能为空'));
  assert.deepEqual(fieldsOf(emptyName, 'ai.models.0.model'), ['模型名称不能为空']);

  const long = normalize({ models: [{ model: 'm'.repeat(201) }] });
  assert.ok(long.errors.includes('模型名称不能超过 200 个字符'));

  const control = normalize({ models: [{ model: 'a\nb' }] });
  assert.ok(control.errors.includes('模型名称不能包含换行或控制字符'));
  assert.deepEqual(fieldsOf(control, 'ai.models.0.model'), ['模型名称不能包含换行或控制字符']);
});

test('映射：默认 [model]、显式空数组拒绝、数组内去重', () => {
  const defaults = normalize({ models: [{ model: 'up-a' }] });
  assert.deepEqual(defaults.errors, []);
  assert.deepEqual(defaults.value.models[0].mappings, ['up-a']);

  const explicit = normalize({ models: [{ model: 'up-a', mappings: [' a ', 'a', 'b'] }] });
  assert.deepEqual(explicit.errors, []);
  assert.deepEqual(explicit.value.models[0].mappings, ['a', 'b']);

  const emptyMappings = normalize({ models: [{ model: 'up-a', mappings: [] }] });
  assert.ok(emptyMappings.errors.includes('每个模型至少保留 1 个对外名'));
  assert.deepEqual(fieldsOf(emptyMappings, 'ai.models.0.mappings'), [
    '每个模型至少保留 1 个对外名',
  ]);
});

test('映射逐项校验：空/超长/控制字符定位到 mappings.<j>', () => {
  const blank = normalize({ models: [{ model: 'up-a', mappings: ['ok', '  '] }] });
  assert.deepEqual(fieldsOf(blank, 'ai.models.0.mappings.1'), ['对外名不能为空']);

  const long = normalize({ models: [{ model: 'up-a', mappings: ['a'.repeat(201)] }] });
  assert.deepEqual(fieldsOf(long, 'ai.models.0.mappings.0'), ['对外名不能超过 200 个字符']);

  const control = normalize({ models: [{ model: 'up-a', mappings: ['a\tb'] }] });
  assert.deepEqual(fieldsOf(control, 'ai.models.0.mappings.0'), ['对外名不能包含换行或控制字符']);
});

test('映射资源内唯一：跨模型/同类型/跨类型重复拒绝，错误指向后一处', () => {
  const duplicate = normalize({
    models: [
      { model: 'up-a', mappings: ['alias-a'] },
      { model: 'up-b', mappings: ['alias-a'] },
    ],
  });
  assert.ok(duplicate.errors.includes('与模型 1 的对外名重复：alias-a'));
  assert.deepEqual(fieldsOf(duplicate, 'ai.models.1.mappings.0'), [
    '与模型 1 的对外名重复：alias-a',
  ]);

  const trimmedDuplicate = normalize({
    models: [
      { model: 'up-a', mappings: ['alias-a'] },
      { model: 'up-b', mappings: [' alias-a '] },
    ],
  });
  assert.ok(trimmedDuplicate.errors.some((message) => message.includes('对外名重复')));

  const caseSensitive = normalize({
    models: [
      { model: 'up-a', mappings: ['alias-a'] },
      { model: 'up-b', mappings: ['Alias-A'] },
    ],
  });
  assert.deepEqual(caseSensitive.errors, [], '映射区分大小写，大小写变体合法');

  // 同一上游模型多映射、不同模型映射互不冲突均合法。
  const sameUpstream = normalize({
    models: [
      { model: 'up-a', mappings: ['alias-a1', 'alias-a2'] },
      { model: 'up-a', mappings: ['alias-a3'] },
    ],
  });
  assert.deepEqual(sameUpstream.errors, []);
});

test('类型留空继承资源级；非法类型报 8 类之一', () => {
  const inherited = normalize({ models: [{ model: 'm1' }, { model: 'm2' }] });
  assert.deepEqual(inherited.errors, []);
  assert.deepEqual(
    inherited.value.models.map((entry) => entry.type),
    ['', ''],
  );

  const invalid = normalize({ models: [{ model: 'm1', type: 'imagex' }] });
  assert.ok(
    invalid.errors.includes(
      '模型类型必须是 chat / embedding / rerank / tts / asr / image / video / moderation 之一',
    ),
  );
  assert.ok(invalid.errorDetails.some((item) => item.field === 'ai.models.0.type'));
  assert.equal(invalid.value.models[0].type, '');
});

test('同类型多条上游模型同名允许（映射才是客户端可见名）', () => {
  const sameUpstream = normalize({
    models: [
      { model: 'same', mappings: ['alias-1'] },
      { model: 'same', mappings: ['alias-2'] },
    ],
  });
  assert.deepEqual(sameUpstream.errors, []);
  assert.deepEqual(
    sameUpstream.value.models.map((entry) => entry.model),
    ['same', 'same'],
  );

  const crossType = normalize({
    models: [
      { model: 'omni', mappings: ['omni-chat'], endpoints: [CHAT_ENDPOINT] },
      { model: 'omni', mappings: ['omni-emb'], type: 'embedding', endpoints: [EMBEDDING_ENDPOINT] },
    ],
  });
  assert.deepEqual(crossType.errors, []);
  assert.deepEqual(
    crossType.value.models.map((entry) => entry.type),
    ['', 'embedding'],
  );
});

test('单个资源最多 50 个模型；顺序保持提交顺序', () => {
  const models = Array.from({ length: 51 }, (_item, index) => ({ model: `m-${index}` }));
  const result = normalize({ models });
  assert.ok(result.errors.includes('单个资源最多 50 个模型'));
  assert.ok(result.errorDetails.some((item) => item.field === 'ai.models'));

  const fifty = normalize({
    models: Array.from({ length: 50 }, (_item, index) => ({ model: `m-${index}` })),
  });
  assert.deepEqual(fifty.errors, []);
  assert.equal(fifty.value.models.length, 50);
  assert.equal(fifty.value.models[49].model, 'm-49');
});

test('旧行字段 capabilities/typeConfig/upstream 忽略、不报错、不保存', () => {
  const result = normalize({
    models: [
      {
        model: 'up-a',
        upstream: 'legacy-upstream',
        capabilities: ['nope', 'vision'],
        typeConfig: { provider: 'openai' },
      },
    ],
  });
  assert.deepEqual(result.errors, []);
  const row = result.value.models[0];
  assert.equal(row.model, 'up-a');
  assert.deepEqual(row.mappings, ['up-a']);
  assert.equal(Object.hasOwn(row, 'upstream'), false);
  assert.equal(Object.hasOwn(row, 'capabilities'), false);
  assert.equal(Object.hasOwn(row, 'typeConfig'), false);
  // 资源级旧值仍原样保留供旧代码回退，不因新保存写新值
  assert.deepEqual(result.value.capabilities, []);
  assert.deepEqual(result.value.typeConfig, {});
});

test('端点归属：旧单模型/legacy 输入写入唯一行，提交 models 时顶层端点忽略', () => {
  const singleOk = normalize();
  assert.deepEqual(singleOk.errors, []);
  assert.deepEqual(singleOk.value.models[0].endpoints, [
    { name: 'Anthropic', type: 'anthropic', path: '/v1/messages', method: 'POST' },
  ]);
  assert.deepEqual(singleOk.value.endpoints, singleOk.value.models[0].endpoints);

  // 旧客户端只提交 model + 顶层 endpoints：写入唯一模型行，镜像同值。
  const legacyCustom = normalize({
    model: 'legacy',
    endpoints: [{ type: 'openai', path: '/custom/chat', method: 'GET' }],
  });
  assert.deepEqual(legacyCustom.errors, []);
  assert.deepEqual(legacyCustom.value.models[0].endpoints, [
    { name: 'Chat', type: 'openai', path: '/custom/chat', method: 'GET' },
  ]);
  assert.deepEqual(legacyCustom.value.endpoints, legacyCustom.value.models[0].endpoints);
  assert.equal(legacyCustom.value.protocol, 'openai');

  // 新编辑器提交 models 时，顶层 endpoints 被忽略、不作事实源。
  const ignoredTopLevel = normalize({
    models: [
      {
        model: 'chat-a',
        endpoints: [{ type: 'openai', path: '/v1/chat/completions', method: 'POST' }],
      },
    ],
    endpoints: [{ type: 'moderation', path: '/v1/moderations', method: 'POST' }],
  });
  assert.deepEqual(ignoredTopLevel.errors, []);
  assert.deepEqual(ignoredTopLevel.value.models[0].endpoints, [CHAT_ENDPOINT]);
  assert.deepEqual(ignoredTopLevel.value.endpoints, ignoredTopLevel.value.models[0].endpoints);
});

test('行缺端点物化：旧资源级兼容子集 → 类型默认，保存后行端点不改变行为', () => {
  const existing = {
    model: 'm0',
    baseUrl: 'https://api.example.test',
    modelType: 'chat',
    capabilities: [],
    typeConfig: {},
    protocol: 'anthropic',
    endpoints: [CHAT_ENDPOINT, EMBEDDING_ENDPOINT],
    hasKey: true,
  };
  const materialized = normalizeAiModelConfig(
    {
      models: [{ model: 'chat-a' }, { model: 'emb-a', type: 'embedding' }],
    },
    existing,
  );
  assert.deepEqual(materialized.errors, []);
  assert.deepEqual(materialized.value.models[0].endpoints, [CHAT_ENDPOINT]);
  assert.deepEqual(materialized.value.models[1].endpoints, [EMBEDDING_ENDPOINT]);

  const defaults = normalize({
    models: [{ model: 'chat-a' }, { model: 'emb-a', type: 'embedding' }],
  });
  assert.deepEqual(defaults.errors, []);
  assert.deepEqual(defaults.value.models[0].endpoints, [
    { name: 'Anthropic', type: 'anthropic', path: '/v1/messages', method: 'POST' },
  ]);
  assert.deepEqual(defaults.value.models[1].endpoints, [EMBEDDING_ENDPOINT]);
});

test('同类型多行可各自不同端点；chat 行可多条协议端点', () => {
  const sameTypeDifferentPaths = normalize({
    models: [
      {
        model: 'chat-a',
        endpoints: [{ type: 'openai', path: '/path-a', method: 'POST' }],
      },
      {
        model: 'chat-b',
        endpoints: [{ type: 'openai', path: '/path-b', method: 'POST' }],
      },
    ],
  });
  assert.deepEqual(sameTypeDifferentPaths.errors, []);
  assert.deepEqual(
    sameTypeDifferentPaths.value.models.map((item) => item.endpoints[0].path),
    ['/path-a', '/path-b'],
  );
  assert.deepEqual(
    sameTypeDifferentPaths.value.models.map((item) => item.endpoints[0].name),
    ['Chat', 'Chat'],
  );

  const chatMulti = normalize({
    models: [
      {
        model: 'chat-a',
        endpoints: [CHAT_ENDPOINT, { type: 'anthropic', path: '/v1/messages', method: 'POST' }],
      },
    ],
  });
  assert.deepEqual(chatMulti.errors, []);
  assert.equal(chatMulti.value.models[0].endpoints.length, 2);
  assert.deepEqual(
    chatMulti.value.models[0].endpoints.map((item) => item.name),
    ['Chat', 'Anthropic'],
  );
});

test('端点 name：缺失按内置短名预填，显式空/超长/控制字符/行内重复拒绝', () => {
  const filled = normalize({
    models: [{ model: 'chat-a', endpoints: [{ type: 'openai', path: '/v1/chat/completions' }] }],
  });
  assert.deepEqual(filled.errors, []);
  assert.equal(filled.value.models[0].endpoints[0].name, 'Chat');

  const blank = normalize({
    models: [
      { model: 'chat-a', endpoints: [{ name: ' ', type: 'openai', path: '/v1/chat/completions' }] },
    ],
  });
  assert.ok(blank.errors.includes('名称不能为空'));
  assert.deepEqual(fieldsOf(blank, 'ai.models.0.endpoints.0.name'), ['名称不能为空']);

  const long = normalize({
    models: [
      { model: 'chat-a', endpoints: [{ name: 'n'.repeat(201), type: 'openai', path: '/x' }] },
    ],
  });
  assert.ok(long.errors.includes('名称不能超过 200 个字符'));

  const control = normalize({
    models: [{ model: 'chat-a', endpoints: [{ name: 'a\nb', type: 'openai', path: '/x' }] }],
  });
  assert.ok(control.errors.includes('名称不能包含换行或控制字符'));

  const duplicateName = normalize({
    models: [
      {
        model: 'chat-a',
        endpoints: [
          { name: 'same', type: 'openai', path: '/v1/chat/completions' },
          { name: 'same', type: 'anthropic', path: '/v1/messages' },
        ],
      },
    ],
  });
  assert.ok(duplicateName.errors.includes('端点名称重复：same'));
  assert.deepEqual(fieldsOf(duplicateName, 'ai.models.0.endpoints.1.name'), ['端点名称重复：same']);
});

test('端点数量边界：chat 最多 16、非对话恰好 1、空数组合法', () => {
  const chatTooMany = normalize({
    models: [
      {
        model: 'chat-a',
        endpoints: [
          ...Array.from({ length: 16 }, (_item, index) => ({
            type: `custom-${index}`,
            path: '/custom',
            method: 'POST',
          })),
          { type: 'custom-16', path: '/custom', method: 'POST' },
        ],
      },
    ],
  });
  assert.ok(chatTooMany.errors.includes('对话模型最多 16 条端点'));

  const nonChatTwo = normalize({
    models: [
      {
        model: 'emb-a',
        type: 'embedding',
        endpoints: [EMBEDDING_ENDPOINT, { type: 'embeddings-v2', path: '/v1/embeddings' }],
      },
    ],
  });
  assert.ok(nonChatTwo.errors.includes('非对话模型只能有 1 条端点'));
  assert.ok(
    nonChatTwo.errorDetails.some((item) => item.field === 'ai.models.0.endpoints'),
    '非对话多条错误定位到行端点数组',
  );

  const emptyRowEndpoints = normalize({
    models: [{ model: 'chat-a', endpoints: [] }],
  });
  // 端点可选（new-api 常规渠道不强制）：空数组合法；镜像按有效类型默认端点。
  assert.deepEqual(emptyRowEndpoints.errors, []);
  assert.deepEqual(emptyRowEndpoints.value.models[0].endpoints, []);
  assert.deepEqual(emptyRowEndpoints.value.endpoints, [
    { name: 'Anthropic', type: 'anthropic', path: '/v1/messages', method: 'POST' },
  ]);
  const openaiEmpty = normalize({
    protocol: 'openai',
    models: [{ model: 'chat-b', endpoints: [] }],
  });
  assert.deepEqual(openaiEmpty.errors, []);
  assert.deepEqual(openaiEmpty.value.endpoints, [
    { name: 'Chat', type: 'openai', path: '/v1/chat/completions', method: 'POST' },
  ]);
});

test('端点逐条校验：不兼容/类型重复/名称重复定位到行端点字段', () => {
  const incompatible = normalize({
    models: [
      {
        model: 'emb-a',
        type: 'embedding',
        endpoints: [CHAT_ENDPOINT],
      },
    ],
  });
  assert.ok(
    incompatible.errors.some((message) =>
      message.includes('「向量」模型不支持「OpenAI Chat Completions」端点'),
    ),
  );
  assert.deepEqual(fieldsOf(incompatible, 'ai.models.0.endpoints.0.type'), [
    '「向量」模型不支持「OpenAI Chat Completions」端点；请改用 OpenAI Embeddings（/v1/embeddings）或兼容路径',
  ]);

  const duplicate = normalize({
    models: [
      {
        model: 'chat-a',
        endpoints: [CHAT_ENDPOINT, { type: 'OPENAI', path: '/dup', method: 'POST' }],
      },
    ],
  });
  assert.ok(duplicate.errors.includes('端点类型重复：openai'), JSON.stringify(duplicate.errors));
  assert.deepEqual(fieldsOf(duplicate, 'ai.models.0.endpoints.1.type'), ['端点类型重复：openai']);
});

test('端点逐条校验：路径/方法/volc-tts 错误与自定义相对路径', () => {
  const emptyPath = normalize({
    models: [
      {
        model: 'chat-a',
        endpoints: [{ type: 'openai', path: '', method: 'POST' }],
      },
    ],
  });
  assert.ok(emptyPath.errors.some((message) => message.includes('端点路径不能为空')));
  assert.ok(emptyPath.errorDetails.some((item) => item.field === 'ai.models.0.endpoints.0.path'));

  const badMethod = normalize({
    models: [
      {
        model: 'chat-a',
        endpoints: [{ type: 'openai', path: '/v1/chat/completions', method: 'PATCH' }],
      },
    ],
  });
  assert.ok(badMethod.errorDetails.some((item) => item.field === 'ai.models.0.endpoints.0.method'));

  const volc = normalize({
    models: [
      {
        model: 'chat-a',
        endpoints: [{ type: 'volc-tts', path: '/v1/chat/completions', method: 'POST' }],
      },
    ],
  });
  assert.ok(volc.errors.some((message) => message.includes('volc-tts 已停用')));
  assert.ok(volc.errorDetails.some((item) => item.field === 'ai.models.0.endpoints.0.type'));

  // 1a：路径必须以 / 开头，相对路径拒绝。
  const relative = normalize({
    models: [
      {
        model: 'chat-a',
        endpoints: [{ type: 'my-claude', path: 'anthropic/v1/messages', method: 'POST' }],
      },
    ],
  });
  assert.ok(relative.errors.includes('端点路径必须以 / 开头'));
  assert.ok(relative.errorDetails.some((item) => item.field === 'ai.models.0.endpoints.0.path'));

  // 自定义路径 + 显式合法兼容 type 可保存。
  const custom = normalize({
    models: [
      {
        model: 'chat-a',
        endpoints: [{ type: 'my-claude', path: '/custom/v1/messages', method: 'POST' }],
      },
    ],
  });
  assert.deepEqual(custom.errors, []);
  assert.deepEqual(custom.value.models[0].endpoints, [
    { name: 'my-claude', type: 'my-claude', path: '/custom/v1/messages', method: 'POST' },
  ]);
});

test('ai.endpoints 镜像：首个启用行端点，全部停用时取第 1 行', () => {
  const mixed = normalize({
    models: [
      {
        model: 'disabled-first',
        enabled: false,
        endpoints: [{ type: 'openai', path: '/disabled', method: 'POST' }],
      },
      {
        model: 'enabled-second',
        enabled: true,
        endpoints: [{ type: 'anthropic', path: '/enabled', method: 'POST' }],
      },
    ],
  });
  assert.deepEqual(mixed.value.endpoints, [
    { name: 'Anthropic', type: 'anthropic', path: '/enabled', method: 'POST' },
  ]);
  assert.equal(mixed.value.model, 'enabled-second');

  const allDisabled = normalize({
    models: [
      {
        model: 'first',
        enabled: false,
        endpoints: [{ type: 'openai', path: '/first', method: 'POST' }],
      },
      {
        model: 'second',
        enabled: false,
        endpoints: [{ type: 'openai', path: '/second', method: 'POST' }],
      },
    ],
  });
  assert.deepEqual(allDisabled.value.endpoints, [
    { name: 'Chat', type: 'openai', path: '/first', method: 'POST' },
  ]);
});

test('ai.model 镜像：首个启用条目的首个映射，全部停用时取第 1 条', () => {
  const mixed = normalize({
    models: [
      { model: 'up-disabled', mappings: ['disabled-first'], enabled: false },
      { model: 'up-enabled', mappings: ['enabled-a', 'enabled-b'], enabled: true },
    ],
  });
  assert.equal(mixed.value.model, 'enabled-a');
  assert.equal(mixed.value.models[0].enabled, false);

  const allDisabled = normalize({
    models: [
      { model: 'up-first', mappings: ['first'], enabled: false },
      { model: 'up-second', mappings: ['second'], enabled: false },
    ],
  });
  assert.equal(allDisabled.value.model, 'first');
});

function legacyExistingResource() {
  return {
    model: 'old-model',
    baseUrl: 'https://api.example.test',
    modelType: 'chat',
    capabilities: [],
    typeConfig: {},
    endpoints: [CHAT_ENDPOINT],
    hasKey: true,
    models: [
      {
        model: 'old-a-up',
        mappings: ['old-a'],
        enabled: true,
        type: '',
        endpoints: [CHAT_ENDPOINT],
      },
      { model: 'old-b-up', mappings: ['old-b'], enabled: false, type: '' },
    ],
    pricing: { mode: 'usage', configured: true, input: 1, output: 2, unit: 'tokens' },
  };
}

test('输入优先级：显式 models 优先；toggle 保留既有列表', () => {
  const existing = legacyExistingResource();
  const preserve = normalizeAiModelConfig({}, existing);
  assert.deepEqual(preserve.errors, []);
  assert.deepEqual(
    preserve.value.models.map((entry) => entry.model),
    ['old-a-up', 'old-b-up'],
    '未提交 models 且未提交 model 时保留既有列表',
  );
  assert.deepEqual(
    preserve.value.models.map((entry) => entry.mappings),
    [['old-a'], ['old-b']],
  );
  assert.equal(preserve.value.model, 'old-a');
  // 旧行无端点：保存时物化为读取时实际生效的资源级兼容端点，行为不变。
  assert.deepEqual(
    preserve.value.models.map((entry) => entry.endpoints),
    [[CHAT_ENDPOINT], [CHAT_ENDPOINT]],
  );
  assert.deepEqual(preserve.value.endpoints, [CHAT_ENDPOINT]);

  const submitted = normalizeAiModelConfig(
    { models: [{ model: 'up-new', mappings: ['new-a'] }] },
    existing,
  );
  assert.deepEqual(
    submitted.value.models.map((entry) => entry.model),
    ['up-new'],
  );
  assert.deepEqual(submitted.value.models[0].mappings, ['new-a']);
});

test('旧单模型保存：legacy model 转单条并复制资源级旧价', () => {
  const legacy = normalizeAiModelConfig({ model: 'legacy-next' }, legacyExistingResource());
  assert.deepEqual(legacy.errors, []);
  assert.deepEqual(
    legacy.value.models.map((entry) => entry.model),
    ['legacy-next'],
  );
  assert.deepEqual(legacy.value.models[0].mappings, ['legacy-next']);
  assert.deepEqual(legacy.value.models[0].endpoints, [CHAT_ENDPOINT]);
  assert.equal(legacy.value.model.trim(), 'legacy-next');
  // 旧单模型保存：资源级 configured=true 价格复制到行
  assert.equal(legacy.value.models[0].pricing.configured, true);
  assert.equal(legacy.value.models[0].pricing.input, 1);
});
