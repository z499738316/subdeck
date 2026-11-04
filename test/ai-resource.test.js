import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-resource-test-'));
process.env.DATA_DIR = dataDir;

const { normalizeAiModelConfig, normalizeResourceInput } = await import('../src/resources.js');
const { db, insertResource, migrateAiEndpoints } = await import('../src/db.js');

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
  auth: 'x-api-key',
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

  // 旧资源显式保存的 x-api-key / bearer 仍保留，作为覆盖值。
  const legacy = normalizeAiModelConfig({ ...baseAi, apiKey: 'sk-test' });
  assert.deepEqual(legacy.errors, []);
  assert.equal(legacy.value.auth, 'x-api-key');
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

test('AI 模型忽略文本内容、来源链接与访问密钥，并警告私网地址', () => {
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
  assert.ok(normalized.warnings.some((message) => message.includes('允许访问本机与局域网')));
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
    endpoints: [{ type: 'anthropic' }, { type: 'openai', method: 'get' }],
    apiKey: 'sk-test',
  });
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.value.endpoints, [
    { type: 'anthropic', path: '/v1/messages', method: 'POST' },
    { type: 'openai', path: '/v1/chat/completions', method: 'GET' },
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
  assert.equal(openaiOnly.value.auth, 'bearer');
});

test('未提供端点时按旧 protocol 派生默认端点', () => {
  const anthropic = normalizeAiModelConfig({ ...baseAi, apiKey: 'sk-test' });
  assert.deepEqual(anthropic.value.endpoints, [
    { type: 'anthropic', path: '/v1/messages', method: 'POST' },
  ]);

  const openai = normalizeAiModelConfig({
    ...baseAi,
    protocol: 'openai',
    auth: 'bearer',
    apiKey: 'sk-test',
  });
  assert.deepEqual(openai.value.endpoints, [
    { type: 'openai', path: '/v1/chat/completions', method: 'POST' },
  ]);
  assert.equal(openai.value.protocol, 'openai');
});

test('更新时未提供 endpoints 保留已保存的端点配置', () => {
  const existing = {
    ...baseAi,
    hasKey: true,
    endpoints: [
      { type: 'anthropic', path: '/anthropic/v1/messages', method: 'POST' },
      { type: 'openai', path: '/v1/chat/completions', method: 'POST' },
    ],
  };
  const kept = normalizeAiModelConfig({ ...baseAi }, existing);
  assert.deepEqual(kept.errors, []);
  assert.deepEqual(kept.value.endpoints, existing.endpoints);
});

test('端点配置接受相对路径与自定义类型，拒绝空数组、重复类型与非法路径', () => {
  const empty = normalizeAiModelConfig({
    ...baseAi,
    endpoints: [],
    apiKey: 'sk-test',
  });
  assert.ok(empty.errors.some((message) => message.includes('至少添加一个端点')));

  const duplicated = normalizeAiModelConfig({
    ...baseAi,
    endpoints: [{ type: 'anthropic' }, { type: 'anthropic', path: '/v1/other' }],
    apiKey: 'sk-test',
  });
  assert.ok(duplicated.errors.some((message) => message.includes('重复')));
  assert.equal(duplicated.value.endpoints.length, 1);

  // 与 new-api 一致：path 可以写成 anthropic/v1/messages 这样的相对路径。
  const relative = normalizeAiModelConfig({
    ...baseAi,
    endpoints: [{ type: 'anthropic', path: 'anthropic/v1/messages' }],
    apiKey: 'sk-test',
  });
  assert.deepEqual(relative.errors, []);
  assert.equal(relative.value.endpoints[0].path, 'anthropic/v1/messages');

  // 自定义类型按路径推导协议：deepseek + anthropic/v1/messages 走 Anthropic。
  const custom = normalizeAiModelConfig({
    ...baseAi,
    endpoints: [{ type: 'deepseek', path: 'anthropic/v1/messages' }],
    apiKey: 'sk-test',
  });
  assert.deepEqual(custom.errors, []);
  assert.deepEqual(custom.value.endpoints[0], {
    type: 'deepseek',
    path: 'anthropic/v1/messages',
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
  assert.ok(unknown.errors.some((message) => message.includes('无法判断协议')));

  const absolute = normalizeAiModelConfig({
    ...baseAi,
    endpoints: [{ type: 'anthropic', path: 'https://api.deepseek.com/anthropic/v1/messages' }],
    apiKey: 'sk-test',
  });
  assert.ok(absolute.errors.some((message) => message.includes('协议')));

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
});

test('端点请求方法只接受 POST / GET，非法值回落默认值', () => {
  const result = normalizeAiModelConfig({
    ...baseAi,
    endpoints: [{ type: 'anthropic', method: 'delete' }],
    apiKey: 'sk-test',
  });
  assert.ok(result.errors.some((message) => message.includes('POST / GET')));
  assert.equal(result.value.endpoints[0].method, 'POST');
});

test('启动迁移把旧 base 路径折进端点，base 收敛为 origin', () => {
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

  migrateAiEndpoints();
  const row = db
    .prepare('SELECT ai_endpoints, ai_base_url FROM resources WHERE id = ?')
    .get(legacy.id);
  assert.equal(row.ai_base_url, 'https://api.deepseek.com');
  assert.deepEqual(JSON.parse(row.ai_endpoints), [
    { type: 'anthropic', path: '/anthropic/v1/messages', method: 'POST' },
  ]);
  assert.deepEqual(
    db.prepare('SELECT ai_endpoints, ai_base_url FROM resources WHERE id = ?').get(explicit.id),
    explicitBefore
  );

  // 幂等：路径已完整时再次执行不改变结果。
  migrateAiEndpoints();
  const again = db
    .prepare('SELECT ai_endpoints, ai_base_url FROM resources WHERE id = ?')
    .get(legacy.id);
  assert.deepEqual(again, row);
});

test('启动迁移保留自定义端点类型', () => {
  const endpoints = [
    { type: 'deepseek', path: 'anthropic/v1/messages', method: 'POST' },
    { type: 'openrouter', path: '/v1/chat/completions', method: 'POST' },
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
  assert.deepEqual(JSON.parse(row.ai_endpoints), endpoints);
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
    { type: 'anthropic', path: '/anthropic/v1/messages', method: 'POST' },
    { type: 'openai', path: '/v1/chat/completions', method: 'POST' },
  ]);
});
