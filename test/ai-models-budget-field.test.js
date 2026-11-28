/*
 * P1a 1a 模型级预算字段（01 §3.7 / AC-1a-07）：只保存/回读/版本/审计，不执行。
 * 全部使用临时 DATA_DIR 与合成模型名，不联网。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-model-budget-'));
process.env.DATA_DIR = dataDir;

const { db, findResourceById, insertResource } = await import('../src/db.js');
const { normalizeAiModelConfig } = await import('../src/resources.js');
const { buildVersionPayload } = await import('../src/versions.js');
const { resourceState } = await import('../src/modules/audit-detail/resources/state.js');
const { encryptSecret } = await import('../src/infra/crypto.js');

const endpoint = {
  name: 'Chat',
  type: 'openai',
  path: '/v1/chat/completions',
  method: 'POST',
};
const budget = {
  enabled: true,
  dailyTokens: 1000,
  monthlyTokens: 20000,
  dailyCost: 1.5,
  monthlyCost: 30,
  softPercent: 85,
  hardAction: 'warn',
};

function baseInput(models) {
  return {
    protocol: 'anthropic',
    baseUrl: 'https://budget.example.test',
    model: 'budget-model',
    auth: 'auto',
    apiKey: 'sk-budget-test-0001',
    models,
  };
}

test.after(() => {
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('保存/回读：budget 完整保留且不出现 effective/执行字段', () => {
  const result = normalizeAiModelConfig(
    baseInput([
      { model: 'budget-up', mappings: ['budget-map'], type: 'chat', endpoints: [endpoint], budget },
    ]),
  );
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.value.models[0].budget, budget);
  const resource = insertResource({
    slug: 'model-budget-resource',
    name: '模型预算',
    kind: 'ai_model',
    behavior: '',
    format: '',
    interval: 0,
    description: '',
    content: '',
    enabled: true,
    aiKeyCipher: encryptSecret('sk-budget-test-0001'),
    ai: result.value,
  });
  const read = findResourceById(resource.id);
  assert.deepEqual(read.ai.models[0].budget, budget);
  const payload = buildVersionPayload(read);
  assert.deepEqual(payload.ai.models[0].budget, budget);
  const audit = resourceState(read, {
    auditPlainObject: (value) => value || {},
    normalizeAiModelType: (value) => value,
  });
  assert.equal(audit.ai.models[0].budget.enabled, true);
  assert.equal(audit.ai.models[0].budget.configured, true);
});

test('空/缺省 budget = 未配置；显式空对象不落库', () => {
  const result = normalizeAiModelConfig(
    baseInput([
      { model: 'no-budget', mappings: ['no-budget'], type: 'chat', endpoints: [endpoint] },
    ]),
  );
  assert.deepEqual(result.errors, []);
  assert.equal(Object.hasOwn(result.value.models[0], 'budget'), false);
  const empty = normalizeAiModelConfig(
    baseInput([
      {
        model: 'empty-budget',
        mappings: ['empty-budget'],
        type: 'chat',
        endpoints: [endpoint],
        budget: {},
      },
    ]),
  );
  assert.deepEqual(empty.errors, []);
  assert.equal(Object.hasOwn(empty.value.models[0], 'budget'), false);
});

test('非法预算定位到模型预算字段；不执行（无资源预算字段写入）', () => {
  const invalid = normalizeAiModelConfig(
    baseInput([
      {
        model: 'bad-budget',
        mappings: ['bad-budget'],
        type: 'chat',
        endpoints: [endpoint],
        budget: { enabled: true, dailyTokens: -1, softPercent: 10 },
      },
    ]),
  );
  assert.ok(invalid.errors.some((message) => message.includes('Token 限额')));
  assert.ok(
    invalid.errorDetails.some((item) => item.field === 'ai.models.0.budget.dailyTokens'),
    JSON.stringify(invalid.errorDetails),
  );
  assert.ok(invalid.errorDetails.some((item) => item.field === 'ai.models.0.budget.softPercent'));
  assert.equal(Object.hasOwn(invalid.value, 'budget'), false, '资源级预算不再由保存写入');
  assert.equal(Object.hasOwn(invalid.value, 'keyStrategy'), false);
});
