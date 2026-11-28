import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-resource-test-'));
process.env.DATA_DIR = dataDir;

const { normalizeAiModelConfig, normalizeResourceInput } = await import('../src/resources.js');
const {
  db,
  findResourceById,
  insertResource,
  migrateAiEndpoints,
  rowToResource,
  updateResource,
} = await import('../src/db.js');
const { encryptSecret } = await import('../src/infra/crypto.js');

test.after(() => {
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const baseAi = {
  protocol: 'anthropic',
  baseUrl: 'https://api.anthropic.com',
  model: 'claude-sonnet-5-5',
  auth: 'auto',
  allowPrivate: false,
};

const baseResource = {
  name: 'Claude 上游',
  slug: 'claude-upstream',
  kind: 'ai_model',
};

test('创建 AI 模型必须提供 API Key，或显式选择不鉴权', () => {
  const missing = normalizeResourceInput({
    ...baseResource,
    ai: { ...baseAi },
  });
  assert.ok(missing.errors.some((message) => message.includes('API Key')));
  assert.equal(missing.value.ai.apiKey, undefined);

  const provided = normalizeResourceInput({
    ...baseResource,
    ai: { ...baseAi, apiKey: 'sk-test' },
  });
  assert.deepEqual(provided.errors, []);
  assert.equal(provided.value.ai.apiKey, 'sk-test');

  const noAuth = normalizeResourceInput({
    ...baseResource,
    ai: { ...baseAi, auth: 'none' },
  });
  assert.deepEqual(noAuth.errors, []);
  assert.equal(noAuth.value.ai.apiKey, undefined);
});

test('未提供鉴权方式时默认 auto，由端点协议自动选择鉴权头', () => {
  const result = normalizeAiModelConfig({
    protocol: 'anthropic',
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-chat',
    apiKey: 'sk-test',
  });
  assert.deepEqual(result.errors, []);
  assert.equal(result.value.auth, 'auto');
});

test('保存鉴权方式收敛：旧值 / 空值 / 未知值静默归一为 auto，none 保持', () => {
  for (const legacy of ['x-api-key', 'bearer', '', '   ', 'foo', 'None', 'NONE']) {
    const result = normalizeAiModelConfig({ ...baseAi, auth: legacy, apiKey: 'sk-test' });
    assert.deepEqual(result.errors, [], `auth=${JSON.stringify(legacy)} 不应报错`);
    assert.equal(result.value.auth, 'auto', `auth=${JSON.stringify(legacy)} 应归一为 auto`);
    assert.equal(
      result.errors.some((message) => message.includes('未知的鉴权方式')),
      false
    );
  }

  const none = normalizeAiModelConfig({ ...baseAi, auth: ' none ', apiKey: 'sk-test' });
  assert.deepEqual(none.errors, []);
  assert.equal(none.value.auth, 'none');

  const missing = normalizeAiModelConfig({ ...baseAi, auth: undefined, apiKey: 'sk-test' });
  assert.deepEqual(missing.errors, []);
  assert.equal(missing.value.auth, 'auto');
});

test('编辑未携带 auth 继承当前生效值，显式空值归一为 auto', () => {
  const existingNone = { ...baseAi, auth: 'none', hasKey: false };
  const keptNone = normalizeAiModelConfig({ ...baseAi, auth: undefined }, existingNone);
  assert.deepEqual(keptNone.errors, []);
  assert.equal(keptNone.value.auth, 'none');

  // 显式空值归一为 auto；当前没有 Key 时仍需按原有规则补 Key。
  const clearedNoKey = normalizeAiModelConfig({ ...baseAi, auth: '' }, existingNone);
  assert.ok(clearedNoKey.errors.some((message) => message.includes('API Key')));

  const clearedNone = normalizeAiModelConfig(
    { ...baseAi, auth: '', apiKey: 'sk-after-clear' },
    existingNone
  );
  assert.deepEqual(clearedNone.errors, []);
  assert.equal(clearedNone.value.auth, 'auto');
  assert.equal(clearedNone.value.apiKey, 'sk-after-clear');

  // 旧对象里的历史值按当前生效值 auto 继承，不会原样写回。
  const legacyExisting = { ...baseAi, auth: 'bearer', hasKey: true };
  const inherited = normalizeAiModelConfig({ ...baseAi, auth: undefined }, legacyExisting);
  assert.deepEqual(inherited.errors, []);
  assert.equal(inherited.value.auth, 'auto');
  assert.equal(inherited.value.apiKey, undefined);
});

test('鉴权方式归一不丢 Key，none 的 Key 语义保持不变', () => {
  const existing = { ...baseAi, auth: 'bearer', hasKey: true };
  const normalized = normalizeAiModelConfig({ ...baseAi, auth: 'x-api-key' }, existing);
  assert.deepEqual(normalized.errors, []);
  assert.equal(normalized.value.auth, 'auto');
  assert.equal(normalized.value.apiKey, undefined);
  assert.equal(normalized.value.clearKey, false);

  const noKey = normalizeAiModelConfig({
    ...baseAi,
    auth: 'bearer',
  });
  assert.ok(noKey.errors.some((message) => message.includes('API Key')));

  const noneWithKey = normalizeAiModelConfig({
    ...baseAi,
    auth: 'none',
    apiKey: 'sk-unused',
  });
  assert.deepEqual(noneWithKey.errors, []);
  assert.ok(noneWithKey.warnings.some((message) => message.includes('不会被使用')));

  const noneClear = normalizeAiModelConfig(
    { ...baseAi, auth: 'none', clearKey: true },
    { ...existing, auth: 'none' }
  );
  assert.deepEqual(noneClear.errors, []);
  assert.equal(noneClear.value.clearKey, true);

  const autoClear = normalizeAiModelConfig(
    { ...baseAi, auth: 'auto', clearKey: true },
    existing
  );
  assert.ok(autoClear.errors.some((message) => message.includes('上游不需要鉴权')));
});

test('更新 AI 模型时留空保留密钥，清除密钥必须先选择不需要鉴权', () => {
  const existing = {
    ...baseResource,
    ai: {
      ...baseAi,
      hasKey: true,
    },
  };

  const keep = normalizeResourceInput(
    { ...baseResource, ai: { ...baseAi } },
    existing
  );
  assert.deepEqual(keep.errors, []);
  assert.equal(keep.value.ai.apiKey, undefined);
  assert.equal(keep.value.ai.clearKey, false);

  const clearWithAuth = normalizeResourceInput(
    { ...baseResource, ai: { ...baseAi, clearKey: true } },
    existing
  );
  assert.ok(clearWithAuth.errors.some((message) => message.includes('上游不需要鉴权')));

  const clearWithoutAuth = normalizeResourceInput(
    { ...baseResource, ai: { ...baseAi, auth: 'none', clearKey: true } },
    existing
  );
  assert.deepEqual(clearWithoutAuth.errors, []);
  assert.equal(clearWithoutAuth.value.ai.clearKey, true);
});

test('AI 模型忽略文本内容、来源链接与访问密钥，私网地址不再告警且 allowPrivate 恒 true', () => {
  const normalized = normalizeResourceInput({
    ...baseResource,
    content: 'should be dropped',
    sourceUrl: 'https://example.com/source',
    accessToken: 'secret-token',
    ai: {
      ...baseAi,
      baseUrl: 'http://127.0.0.1:11434/v1',
      apiKey: 'local-key',
      allowPrivate: false,
    },
  });

  assert.deepEqual(normalized.errors, []);
  assert.equal(normalized.value.content, '');
  assert.equal(normalized.value.sourceUrl, '');
  assert.equal(normalized.value.accessToken, '');
  assert.equal(normalized.value.sourceAutoUpdate, false);
  assert.equal(normalized.value.ai.allowPrivate, true);
  assert.ok(
    !normalized.warnings.some((message) => message.includes('允许访问本机与局域网')),
    '不应再提示开启局域网访问',
  );
});

test('新建 AI 集群允许 0 模型：models 空数组通过，镜像 model 为空', () => {
  const normalized = normalizeResourceInput({
    name: '空模型集群',
    slug: 'empty-model-cluster',
    kind: 'ai_model',
    ai: {
      baseUrl: 'https://api.example.com/v1',
      auth: 'auto',
      apiKey: 'sk-test',
      models: [],
    },
  });

  assert.deepEqual(normalized.errors, []);
  assert.deepEqual(normalized.value.ai.models, []);
  assert.equal(normalized.value.ai.model, '');
  assert.deepEqual(normalized.value.ai.endpoints, []);
  assert.equal(normalized.value.ai.auth, 'auto');
  assert.equal(normalized.value.ai.baseUrl, 'https://api.example.com/v1');
});

test('非 AI 资源不返回 AI 上游配置', () => {
  const normalized = normalizeResourceInput({
    name: '通用文本',
    slug: 'plain-text',
    kind: 'raw',
    content: 'hello',
  });
  assert.deepEqual(normalized.errors, []);
  assert.equal(normalized.value.ai, null);
});

test('normalizeAiModelConfig 校验协议、模型名与 URL', () => {
  const invalid = normalizeAiModelConfig({
    protocol: 'gemini',
    baseUrl: 'ftp://example.com',
    model: '',
    auth: 'x-api-key',
    apiKey: 'key',
  });
  assert.ok(invalid.errors.some((message) => message.includes('协议')));
  assert.ok(invalid.errors.some((message) => message.includes('模型名称')));
  assert.ok(invalid.errors.some((message) => message.includes('接口地址')));
});

test('thinkingPolicy 白名单校验，非法值回落 auto 并报错，未提供时保留原值', () => {  // 默认值 auto。
  const fallback = normalizeAiModelConfig({ ...baseAi, apiKey: 'sk-test' });
  assert.deepEqual(fallback.errors, []);
  assert.equal(fallback.value.thinkingPolicy, 'auto');

  // 三个合法值原样通过。
  for (const thinkingPolicy of ['auto', 'always', 'never']) {
    const valid = normalizeAiModelConfig({ ...baseAi, apiKey: 'sk-test', thinkingPolicy });
    assert.deepEqual(valid.errors, []);
    assert.equal(valid.value.thinkingPolicy, thinkingPolicy);
  }

  // 非法值报中文错误并回落 auto。
  const invalid = normalizeAiModelConfig({ ...baseAi, apiKey: 'sk-test', thinkingPolicy: 'sometimes' });
  assert.ok(invalid.errors.some((message) => message.includes('thinking 策略')));
  assert.equal(invalid.value.thinkingPolicy, 'auto');

  // 编辑时未提供则保留已保存的值；显式提供则覆盖。
  const existing = { ...baseAi, hasKey: true, thinkingPolicy: 'never' };
  const kept = normalizeAiModelConfig({ ...baseAi }, existing);
  assert.deepEqual(kept.errors, []);
  assert.equal(kept.value.thinkingPolicy, 'never');
  const overridden = normalizeAiModelConfig({ ...baseAi, thinkingPolicy: 'always' }, existing);
  assert.deepEqual(overridden.errors, []);
  assert.equal(overridden.value.thinkingPolicy, 'always');

  // 归一化后经过 normalizeResourceInput 也要保留在 value.ai 上。
  const resource = normalizeResourceInput({
    ...baseResource,
    ai: { ...baseAi, apiKey: 'sk-test', thinkingPolicy: 'never' },
  });
  assert.deepEqual(resource.errors, []);
  assert.equal(resource.value.ai.thinkingPolicy, 'never');
});

test('端点配置自动填默认路径与方法，并按端点推导协议', () => {
  const result = normalizeAiModelConfig({
    ...baseAi,
    endpoints: [
      { type: 'anthropic', path: '/v1/messages' },
      { type: 'openai', method: 'get', path: '/v1/chat/completions' },
    ],
    apiKey: 'sk-test',
  });
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.value.endpoints, [
    { name: 'Anthropic', type: 'anthropic', path: '/v1/messages', method: 'POST' },
    { name: 'Chat', type: 'openai', path: '/v1/chat/completions', method: 'GET' },
  ]);
  assert.equal(result.value.protocol, 'anthropic');

  const openaiOnly = normalizeAiModelConfig({
    ...baseAi,
    protocol: undefined,
    auth: 'bearer',
    endpoints: [{ type: 'openai-response', path: '/v1/responses' }],
    apiKey: 'sk-test',
  });
  assert.deepEqual(openaiOnly.errors, []);
  assert.equal(openaiOnly.value.protocol, 'openai');
  assert.equal(openaiOnly.value.auth, 'auto');
});

test('未提供端点时按旧 protocol 派生默认端点', () => {
  const anthropic = normalizeAiModelConfig({ ...baseAi, apiKey: 'sk-test' });
  assert.deepEqual(anthropic.value.endpoints, [
    { name: 'Anthropic', type: 'anthropic', path: '/v1/messages', method: 'POST' },
  ]);

  const openai = normalizeAiModelConfig({
    ...baseAi,
    protocol: 'openai',
    auth: 'bearer',
    apiKey: 'sk-test',
  });
  assert.deepEqual(openai.value.endpoints, [
    { name: 'Chat', type: 'openai', path: '/v1/chat/completions', method: 'POST' },
  ]);
  assert.equal(openai.value.protocol, 'openai');
  assert.equal(openai.value.auth, 'auto');
});

test('更新时未提供 endpoints 保留已保存的端点配置', () => {
  const existing = {
    ...baseAi,
    hasKey: true,
    endpoints: [
      { name: 'Anthropic', type: 'anthropic', path: '/anthropic/v1/messages', method: 'POST' },
      { name: 'Chat', type: 'openai', path: '/v1/chat/completions', method: 'POST' },
    ],
  };
  const kept = normalizeAiModelConfig({ ...baseAi }, existing);
  assert.deepEqual(kept.errors, []);
  assert.deepEqual(kept.value.endpoints, existing.endpoints);
});

function assertEndpointBasicRules() {
  const empty = normalizeAiModelConfig({
    ...baseAi,
    endpoints: [],
    apiKey: 'sk-test',
  });
  // 端点可选（2026-11-26 用户按 new-api 印证）：空数组保存成功，镜像用类型默认端点。
  assert.deepEqual(empty.errors, []);
  assert.deepEqual(empty.value.models[0].endpoints, []);
  assert.deepEqual(empty.value.endpoints, [
    { name: 'Anthropic', type: 'anthropic', path: '/v1/messages', method: 'POST' },
  ]);

  const duplicated = normalizeAiModelConfig({
    ...baseAi,
    endpoints: [
      { type: 'anthropic', path: '/v1/messages' },
      { type: 'anthropic', path: '/v1/other' },
    ],
    apiKey: 'sk-test',
  });
  assert.ok(duplicated.errors.some((message) => message.includes('重复')));
  assert.equal(duplicated.value.endpoints.length, 1);

  // 1a：路径必须以 / 开头，相对路径拒绝。
  const relative = normalizeAiModelConfig({
    ...baseAi,
    endpoints: [{ type: 'anthropic', path: 'anthropic/v1/messages' }],
    apiKey: 'sk-test',
  });
  assert.ok(relative.errors.includes('端点路径必须以 / 开头'));

  // 自定义路径 + 显式自定义类型可保存（按类型语义走 Anthropic）。
  const custom = normalizeAiModelConfig({
    ...baseAi,
    endpoints: [{ type: 'deepseek', path: '/anthropic/v1/messages' }],
    apiKey: 'sk-test',
  });
  assert.deepEqual(custom.errors, []);
  assert.deepEqual(custom.value.endpoints[0], {
    name: 'deepseek',
    type: 'deepseek',
    path: '/anthropic/v1/messages',
    method: 'POST',
  });
  assert.equal(custom.value.protocol, 'anthropic');

  // 内置类型名大小写不敏感，统一保存为 new-api 的小写名称。
  const canonical = normalizeAiModelConfig({
    ...baseAi,
    endpoints: [{ type: 'OpenAI', path: '/v1/chat/completions' }],
    apiKey: 'sk-test',
  });
  assert.deepEqual(canonical.errors, []);
  assert.equal(canonical.value.endpoints[0].type, 'openai');
}

function assertEndpointRejectionRules() {
  const duplicateCustom = normalizeAiModelConfig({
    ...baseAi,
    endpoints: [
      { type: 'deepseek', path: '/v1/messages' },
      { type: 'DeepSeek', path: '/v1/chat/completions' },
    ],
    apiKey: 'sk-test',
  });
  assert.ok(duplicateCustom.errors.some((message) => message.includes('重复')));

  const invalidType = normalizeAiModelConfig({
    ...baseAi,
    endpoints: [{ type: 'my endpoint', path: '/v1/messages' }],
    apiKey: 'sk-test',
  });
  assert.ok(invalidType.errors.some((message) => message.includes('端点类型只能包含')));

  // 无法从类型名或路径判断协议的自定义端点不能保存。
  const unknown = normalizeAiModelConfig({
    ...baseAi,
    endpoints: [{ type: 'gemini', path: '/v1beta/models/gemini:generateContent' }],
    apiKey: 'sk-test',
  });
  assert.ok(unknown.errors.some((message) => message.includes('未知端点类型')))

  const absolute = normalizeAiModelConfig({
    ...baseAi,
    endpoints: [{ type: 'anthropic', path: 'https://api.deepseek.com/anthropic/v1/messages' }],
    apiKey: 'sk-test',
  });
  assert.ok(absolute.errors.some((message) => message.includes('路径必须以 / 开头')));

  const protocolRelative = normalizeAiModelConfig({
    ...baseAi,
    endpoints: [{ type: 'anthropic', path: '//api.deepseek.com/v1/messages' }],
    apiKey: 'sk-test',
  });
  assert.ok(protocolRelative.errors.some((message) => message.includes('// 开头')));

  const traversal = normalizeAiModelConfig({
    ...baseAi,
    endpoints: [{ type: 'anthropic', path: '/v1/../admin' }],
    apiKey: 'sk-test',
  });
  assert.ok(traversal.errors.some((message) => message.includes('..')));

  const query = normalizeAiModelConfig({
    ...baseAi,
    endpoints: [{ type: 'anthropic', path: '/v1/messages?x=1' }],
    apiKey: 'sk-test',
  });
  assert.ok(query.errors.some((message) => message.includes('查询串')));
}

test('端点配置接受相对路径、自定义类型与空数组，拒绝重复类型与非法路径', () => {
  assertEndpointBasicRules();
  assertEndpointRejectionRules();
});

test('端点请求方法只接受 POST / GET，非法值回落默认值', () => {
  const result = normalizeAiModelConfig({
    ...baseAi,
    endpoints: [{ type: 'anthropic', path: '/v1/messages', method: 'delete' }],
    apiKey: 'sk-test',
  });
  assert.ok(result.errors.some((message) => message.includes('POST / GET')));
  assert.equal(result.value.endpoints[0].method, 'POST');
});

function insertLegacyEndpointResources() {
  const legacy = insertResource({
    name: '旧 DeepSeek 上游',
    slug: 'legacy-deepseek-upstream',
    kind: 'ai_model',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    content: '',
    sourceInterval: 21600,
    enabled: true,
    ai: {
      protocol: 'anthropic',
      baseUrl: 'https://api.deepseek.com/anthropic',
      model: 'deepseek-chat',
      auth: 'x-api-key',
      endpoints: [],
    },
  });

  // 已经显式保存的新格式端点（含相对路径）不应被迁移改写。
  const explicit = insertResource({
    name: '新格式上游',
    slug: 'explicit-relative-upstream',
    kind: 'ai_model',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    content: '',
    sourceInterval: 21600,
    enabled: true,
    ai: {
      protocol: 'anthropic',
      baseUrl: 'https://api.deepseek.com',
      model: 'deepseek-chat',
      auth: 'auto',
      endpoints: [{ type: 'anthropic', path: 'anthropic/v1/messages', method: 'POST' }],
    },
  });
  const explicitBefore = db
    .prepare('SELECT ai_endpoints, ai_base_url FROM resources WHERE id = ?')
    .get(explicit.id);
  return { legacy, explicit, explicitBefore };
}

function assertLegacyEndpointMigration({ legacy, explicit, explicitBefore }) {
  migrateAiEndpoints();
  const row = db
    .prepare('SELECT ai_endpoints, ai_base_url FROM resources WHERE id = ?')
    .get(legacy.id);
  assert.equal(row.ai_base_url, 'https://api.deepseek.com');
  assert.deepEqual(JSON.parse(row.ai_endpoints), [
    { name: 'Anthropic', type: 'anthropic', path: '/anthropic/v1/messages', method: 'POST' },
  ]);
  // 显式端点保留 path/method；新的端点契约要求 name，迁移时按内置短名补齐一次。
  assert.deepEqual(
    JSON.parse(
      db.prepare('SELECT ai_endpoints FROM resources WHERE id = ?').get(explicit.id).ai_endpoints,
    ),
    [{ name: 'Anthropic', type: 'anthropic', path: 'anthropic/v1/messages', method: 'POST' }],
  );
  assert.equal(explicitBefore.ai_base_url, 'https://api.deepseek.com');

  // 幂等：第二次启动不得再改写 baseUrl 或剥离端点 name。
  migrateAiEndpoints();
  const again = db
    .prepare('SELECT ai_endpoints, ai_base_url FROM resources WHERE id = ?')
    .get(legacy.id);
  assert.equal(again.ai_base_url, row.ai_base_url);
  assert.deepEqual(JSON.parse(again.ai_endpoints), JSON.parse(row.ai_endpoints));
}

test('启动迁移把旧 base 路径折进端点，base 收敛为 origin', () => {
  assertLegacyEndpointMigration(insertLegacyEndpointResources());
});

test('启动迁移保留自定义端点类型', () => {
  const endpoints = [
    { name: 'deepseek', type: 'deepseek', path: 'anthropic/v1/messages', method: 'POST' },
    { name: 'openrouter', type: 'openrouter', path: '/v1/chat/completions', method: 'POST' },
  ];
  const custom = insertResource({
    name: '自定义端点上游',
    slug: 'custom-endpoint-upstream',
    kind: 'ai_model',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    content: '',
    sourceInterval: 21600,
    enabled: true,
    ai: {
      protocol: 'anthropic',
      baseUrl: 'https://api.deepseek.com',
      model: 'deepseek-chat',
      auth: 'auto',
      endpoints,
    },
  });

  // parseAiEndpoints 读取时不能把自定义类型当成非法值丢掉。
  assert.deepEqual(custom.ai.endpoints, endpoints);

  migrateAiEndpoints();
  const row = db
    .prepare('SELECT ai_endpoints, ai_base_url FROM resources WHERE id = ?')
    .get(custom.id);
  assert.equal(row.ai_base_url, 'https://api.deepseek.com');
  // 该迁移只折路径，name 由 migrateAiModels 在启动序列中补齐（见 ai-models-data 迁移用例）。
  assert.deepEqual(
    JSON.parse(row.ai_endpoints).map((item) => item.type),
    ['deepseek', 'openrouter']
  );
  assert.deepEqual(
    JSON.parse(row.ai_endpoints).map((item) => item.path),
    ['anthropic/v1/messages', '/v1/chat/completions']
  );
});

test('归一化后的端点会随资源一起写入 value.ai', () => {
  const resource = normalizeResourceInput({
    ...baseResource,
    ai: {
      ...baseAi,
      endpoints: [
        { type: 'anthropic', path: '/anthropic/v1/messages' },
        { type: 'openai', path: '/v1/chat/completions' },
      ],
      apiKey: 'sk-test',
    },
  });
  assert.deepEqual(resource.errors, []);
  assert.deepEqual(resource.value.ai.endpoints, [
    { name: 'Anthropic', type: 'anthropic', path: '/anthropic/v1/messages', method: 'POST' },
    { name: 'Chat', type: 'openai', path: '/v1/chat/completions', method: 'POST' },
  ]);
});

let aiAuthSeq = 0;
function insertAiWithAuth(auth, overrides = {}) {
  aiAuthSeq += 1;
  return insertResource({
    slug: `ai-auth-${aiAuthSeq}`,
    name: `AI 鉴权 ${aiAuthSeq}`,
    kind: 'ai_model',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    content: '',
    sourceInterval: 21600,
    enabled: true,
    aiKeyCipher: encryptSecret('sk-legacy-key'),
    ai: {
      protocol: 'anthropic',
      endpoints: [{ type: 'anthropic', path: '/v1/messages', method: 'POST' }],
      baseUrl: 'https://api.example.com',
      model: 'legacy-model',
      auth,
      allowPrivate: true,
      thinkingPolicy: 'never',
      pricing: {
        input: 1,
        output: 2,
        cacheWrite: 0,
        cacheRead: 0,
        request: 0.5,
        multiplier: 2,
        configured: true,
      },
      ...overrides,
    },
  });
}

function rawAiAuth(id) {
  return db.prepare('SELECT ai_auth FROM resources WHERE id = ?').get(id).ai_auth;
}

test('保存时数据库只落 auto / none（旧值 / 空值 / 未知值静默归一）', () => {
  for (const legacy of ['x-api-key', 'bearer', '', '   ', 'foo', 'None', 'NONE']) {
    const resource = insertAiWithAuth(legacy);
    assert.equal(rawAiAuth(resource.id), 'auto', `insert auth=${JSON.stringify(legacy)}`);
    assert.equal(resource.ai.auth, 'auto', `返回 auth=${JSON.stringify(legacy)}`);
  }

  const none = insertAiWithAuth('none');
  assert.equal(rawAiAuth(none.id), 'none');
  assert.equal(none.ai.auth, 'none');

  const updated = updateResource(none.id, {
    ...none,
    ai: { ...none.ai, auth: 'bearer' },
  });
  assert.equal(rawAiAuth(none.id), 'auto');
  assert.equal(updated.ai.auth, 'auto');

  // 非 AI 资源仍保持空字符串，不会被归一成 auto。
  const raw = insertResource({
    slug: 'plain-raw-auth',
    name: '普通文件',
    kind: 'raw',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    content: 'hello',
    enabled: true,
  });
  assert.equal(rawAiAuth(raw.id), '');
});

test('读取归一：库中旧值 / 空值 / NULL / 未知值返回 auto，none 保持', () => {
  const cases = [
    ['x-api-key', 'auto'],
    ['bearer', 'auto'],
    ['', 'auto'],
    ['foo', 'auto'],
    ['None', 'auto'],
    ['NONE', 'auto'],
    ['auto', 'auto'],
    ['none', 'none'],
    [null, 'auto'],
    [undefined, 'auto'],
  ];
  for (const [stored, expected] of cases) {
    const resource = insertAiWithAuth('auto', { model: `model-${String(stored)}` });
    if (stored === null) {
      // 真实 schema 为 NOT NULL；用行对象模拟旧库 / 外部导入的 NULL。
      const row = db.prepare('SELECT * FROM resources WHERE id = ?').get(resource.id);
      assert.equal(rowToResource({ ...row, ai_auth: null }).ai.auth, 'auto');
    } else if (stored === undefined) {
      const row = db.prepare('SELECT * FROM resources WHERE id = ?').get(resource.id);
      const rest = { ...row };
      delete rest.ai_auth;
      assert.equal(rowToResource(rest).ai.auth, 'auto');
    } else {
      db.prepare('UPDATE resources SET ai_auth = ? WHERE id = ?').run(stored, resource.id);
      assert.equal(findResourceById(resource.id).ai.auth, expected, `stored=${stored}`);
    }
  }

  // 读取归一不影响其他字段，也不回写数据库。
  const resource = insertAiWithAuth('auto');
  db.prepare('UPDATE resources SET ai_auth = ? WHERE id = ?').run('bearer', resource.id);
  const read = findResourceById(resource.id);
  assert.equal(read.ai.auth, 'auto');
  assert.equal(read.ai.protocol, 'anthropic');
  assert.equal(read.ai.baseUrl, 'https://api.example.com');
  assert.equal(read.ai.model, 'legacy-model');
  assert.equal(read.ai.allowPrivate, true);
  assert.equal(read.ai.thinkingPolicy, 'never');
  assert.equal(read.ai.hasKey, true);
  assert.equal(read.ai.pricing.request, 0.5);
  assert.equal(read.ai.pricing.multiplier, 2);
  assert.deepEqual(read.ai.endpoints, [
    { name: 'Anthropic', type: 'anthropic', path: '/v1/messages', method: 'POST' },
  ]);
  assert.equal(rawAiAuth(resource.id), 'bearer', '读取归一不应回写数据库');
});
