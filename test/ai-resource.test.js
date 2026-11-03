import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-resource-test-'));
process.env.DATA_DIR = dataDir;

const { normalizeAiModelConfig, normalizeResourceInput } = await import('../src/resources.js');
const { db } = await import('../src/db.js');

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

test('更新 AI 模型时留空保留密钥，清除密钥必须先切换到不鉴权', () => {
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
  assert.ok(clearWithAuth.errors.some((message) => message.includes('不鉴权')));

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

test('thinkingPolicy 白名单校验，非法值回落 auto 并报错，未提供时保留原值', () => {
  // 默认值 auto。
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
