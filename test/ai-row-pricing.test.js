/*
 * AI 行级 pricing（2026-11-26 契约）数据/校验/版本/公开响应：
 * 归一 12 键、未知键丢弃、无集群默认/继承、undefined 保留既有行价格、
 * configured=false 带值保存但不生效、错误定位 ai.models.<i>.pricing.<field>、
 * 版本快照含行 pricing 与恢复、公开响应不暴露 pricing。
 * 全部使用临时 DATA_DIR，不触碰仓库 data/、不联网。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-row-pricing-data-'));
process.env.DATA_DIR = dataDir;
process.env.SUB_DECK_HOLIDAY_SCHEDULER = '0';

const { db, findResourceById, insertResource, updateResource } = await import('../src/db.js');
const { decryptSecret, encryptSecret } = await import('../src/infra/crypto.js');
const { normalizeAiModelConfig, normalizeResourceInput } = await import('../src/resources.js');
const { aiModelRows } = await import('../src/shared/ai/models.js');
const { recordResourceVersion, restoreResourceVersion, versionPayloadHash } =
  await import('../src/versions.js');
const { sendModels } = await import('../src/modules/ai-gateway/models.js');

test.after(() => {
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const CHAT_ENDPOINT = {
  name: 'Chat',
  type: 'openai',
  path: '/v1/chat/completions',
  method: 'POST',
};
const TTS_ENDPOINT = {
  name: 'Speech',
  type: 'audio-speech',
  path: '/v1/audio/speech',
  method: 'POST',
};
const PRICING_KEYS = [
  'mode',
  'unit',
  'unitSize',
  'unitPrice',
  'input',
  'output',
  'cacheWrite',
  'cacheRead',
  'request',
  'multiplier',
  'configured',
  'expression',
];

let seq = 0;

function nextSlug() {
  seq += 1;
  return `row-pricing-${seq}-${Date.now().toString(36)}`;
}

function createAi(aiInput = {}) {
  const result = normalizeResourceInput(
    {
      kind: 'ai_model',
      name: `行价模型 ${seq + 1}`,
      slug: nextSlug(),
      ai: {
        protocol: 'anthropic',
        baseUrl: 'https://api.example.test',
        apiKey: 'sk-row-pricing-test',
        ...aiInput,
      },
    },
    null,
  );
  assert.deepEqual(result.errors, [], `创建归一化失败：${result.errors.join('；')}`);
  return insertResource({
    ...result.value,
    aiKeyCipher: encryptSecret('sk-row-pricing-test'),
  });
}

function aiModelsColumn(id) {
  return db.prepare('SELECT ai_models FROM resources WHERE id = ?').get(Number(id)).ai_models;
}

function storedRows(id) {
  return JSON.parse(aiModelsColumn(id));
}

function config(aiInput = {}, existingAi = null, options = {}) {
  return normalizeAiModelConfig(
    {
      modelType: 'chat',
      endpoints: [CHAT_ENDPOINT],
      baseUrl: 'https://api.example.test',
      model: 'row-model',
      auth: 'none',
      ...aiInput,
    },
    existingAi,
    { requireKey: false, ...options },
  );
}

test('保存：行 configured=true 归一 12 键、未知键丢弃、缺省默认值按行有效类型', () => {
  const created = createAi({
    models: [
      {
        model: 'row-a',
        pricing: { configured: true, mode: 'usage', input: 2, output: '8', bogus: 'drop-me' },
      },
    ],
  });
  const [row] = storedRows(created.id);
  assert.deepEqual(Object.keys(row.pricing).sort(), [...PRICING_KEYS].sort());
  assert.equal(row.pricing.configured, true);
  assert.equal(row.pricing.mode, 'usage');
  assert.equal(row.pricing.input, 2);
  assert.equal(row.pricing.output, 8);
  assert.equal(row.pricing.unit, 'tokens');
  assert.equal(row.pricing.unitSize, 1_000_000);
  assert.equal(row.pricing.multiplier, 1);
  assert.equal(row.pricing.expression, '');
  assert.equal(Object.hasOwn(row.pricing, 'bogus'), false);

  const read = findResourceById(created.id);
  assert.deepEqual(read.ai.models[0].pricing, row.pricing);
  // 继承字段不写回行；集群默认 pricing 列不受行价格影响。
  assert.equal(read.ai.pricing.configured, false);
});

test('保存：行 configured=false 带值原样保存但不生效（无集群默认可继承）', () => {
  const created = createAi({
    pricing: { mode: 'usage', input: 1, output: 2, configured: true },
    models: [
      {
        model: 'row-off',
        pricing: { configured: false, mode: 'per_request', request: 0.01, input: 7 },
      },
    ],
  });
  const [row] = storedRows(created.id);
  assert.equal(row.pricing.configured, false);
  assert.equal(row.pricing.mode, 'per_request');
  assert.equal(row.pricing.request, 0.01);
  assert.equal(row.pricing.input, 7);

  const view = aiModelRows(findResourceById(created.id).ai)[0];
  assert.equal(view.pricingSource, 'none');
  assert.equal(view.effectivePricing.configured, false);
  assert.equal(view.effectivePricing.input, 0);
  // 资源级旧价只保留在 ai.pricing 读取回退，不参与新模型计价。
  assert.equal(findResourceById(created.id).ai.pricing.configured, true);
});

test('保存：行 pricing 为 null / {} 删除（继承）；非对象报对象级错误', () => {
  const created = createAi({
    models: [
      { model: 'row-null', pricing: { configured: true, mode: 'usage', input: 3 } },
      { model: 'row-empty', pricing: { configured: true, mode: 'usage', input: 4 } },
    ],
  });
  assert.ok(storedRows(created.id)[0].pricing);
  const update = normalizeResourceInput(
    {
      ai: {
        models: [
          { model: 'row-null', pricing: null },
          { model: 'row-empty', pricing: {} },
        ],
      },
    },
    findResourceById(created.id),
  );
  assert.deepEqual(update.errors, []);
  updateResource(created.id, update.value);
  const rows = JSON.parse(
    db.prepare('SELECT ai_models FROM resources WHERE id = ?').get(created.id).ai_models,
  );
  assert.equal(Object.hasOwn(rows[0], 'pricing'), false);
  assert.equal(Object.hasOwn(rows[1], 'pricing'), false);

  const invalid = config({ models: [{ model: 'bad', pricing: 'nope' }] });
  assert.ok(invalid.errors.length > 0);
  assert.ok(invalid.errorDetails.some((item) => item.field === 'ai.models.0.pricing'));
});

test('保存：行 pricing 缺省时按同一序号保留既有价格（旧客户端不丢行价格）', () => {
  const created = createAi({
    models: [
      { model: 'keep-a' },
      { model: 'keep-b', pricing: { configured: true, mode: 'per_request', request: 0.02 } },
    ],
  });
  const before = findResourceById(created.id);
  assert.equal(Object.hasOwn(storedRows(created.id)[1], 'pricing'), true);

  // 旧编辑器/旧客户端不提交 pricing：同一序号的行价格原样保留。
  const update = normalizeResourceInput(
    { ai: { models: [{ model: 'keep-a' }, { model: 'keep-b' }] } },
    before,
  );
  assert.deepEqual(update.errors, []);
  updateResource(created.id, update.value);
  const rows = JSON.parse(
    db.prepare('SELECT ai_models FROM resources WHERE id = ?').get(created.id).ai_models,
  );
  assert.equal(Object.hasOwn(rows[0], 'pricing'), false);
  assert.deepEqual(rows[1].pricing, before.ai.models[1].pricing);

  // 显式提交新值覆盖；显式 null 删除。
  const changed = normalizeResourceInput(
    {
      ai: {
        models: [
          { model: 'keep-a', pricing: { configured: true, mode: 'usage', input: 5 } },
          { model: 'keep-b', pricing: null },
        ],
      },
    },
    findResourceById(created.id),
  );
  assert.deepEqual(changed.errors, []);
  updateResource(created.id, changed.value);
  const after = JSON.parse(
    db.prepare('SELECT ai_models FROM resources WHERE id = ?').get(created.id).ai_models,
  );
  assert.equal(after[0].pricing.input, 5);
  assert.equal(Object.hasOwn(after[1], 'pricing'), false);
});

function ttsConfig(pricing) {
  return config({
    modelType: 'tts',
    endpoints: [TTS_ENDPOINT],
    models: [{ model: 'tts-row', pricing }],
  });
}

function expectPricingField(result, field) {
  assert.ok(
    result.errorDetails.some((item) => item.field === field),
    `${field} 缺失：${JSON.stringify(result.errorDetails)}`,
  );
}

test('校验：chat 禁 per_unit、单位兼容、unitSize、表达式、价格范围均定位到行价格字段', () => {
  const chatPerUnit = config({
    models: [
      {
        model: 'chat-per-unit',
        pricing: { configured: true, mode: 'per_unit', unit: 'tokens', unitSize: 1000 },
      },
    ],
  });
  expectPricingField(chatPerUnit, 'ai.models.0.pricing.mode');

  expectPricingField(
    ttsConfig({ configured: true, mode: 'per_unit', unit: 'tokens', unitPrice: 1 }),
    'ai.models.0.pricing.unit',
  );
  expectPricingField(
    ttsConfig({ configured: true, mode: 'per_unit', unit: 'characters', unitSize: 1.5 }),
    'ai.models.0.pricing.unitSize',
  );

  const missingExpression = config({
    models: [
      { model: 'expr-empty', pricing: { configured: true, mode: 'expression', expression: '' } },
    ],
  });
  expectPricingField(missingExpression, 'ai.models.0.pricing.expression');

  const badExpression = config({
    models: [
      {
        model: 'expr-bad',
        pricing: { configured: true, mode: 'expression', expression: 'fixed(' },
      },
    ],
  });
  expectPricingField(badExpression, 'ai.models.0.pricing.expression');

  const badNumber = config({
    models: [
      {
        model: 'bad-number',
        pricing: { configured: true, mode: 'usage', input: -1, output: '1.1234567' },
      },
    ],
  });
  expectPricingField(badNumber, 'ai.models.0.pricing.input');
  expectPricingField(badNumber, 'ai.models.0.pricing.output');
});

test('旧客户端只提交资源级 pricing：不写行价、不参与新模型计价', () => {
  const created = createAi({
    models: [{ model: 'legacy-a' }, { model: 'legacy-b' }],
    pricing: {
      mode: 'usage',
      input: 0.5,
      output: 1.5,
      request: 0.01,
      configured: true,
    },
  });
  const rows = storedRows(created.id);
  assert.equal(
    rows.every((row) => !Object.hasOwn(row, 'pricing')),
    true,
  );
  // 资源级旧列保留供回滚读取，但行视图未配置计费。
  const read = findResourceById(created.id);
  assert.equal(read.ai.pricing.input, 0.5);
  const views = aiModelRows(read.ai);
  assert.equal(views[0].pricingSource, 'none');
  assert.equal(views[0].effectivePricing.configured, false);
  assert.equal(views[0].effectivePricing.input, 0);
});

function versionPayload(versionId) {
  const row = db
    .prepare('SELECT payload_encrypted FROM resource_versions WHERE id = ?')
    .get(Number(versionId));
  return JSON.parse(decryptSecret(row.payload_encrypted));
}

function insertLegacyVersion(resourceId, payload) {
  return Number(
    db
      .prepare(
        `INSERT INTO resource_versions
        (resource_id, version_no, created_at, actor, source, content_bytes, content_hash,
         summary, restored_from_version_no, payload_version, ai_flags, payload_encrypted)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        resourceId,
        77,
        new Date().toISOString(),
        'tester',
        'manual',
        1,
        versionPayloadHash(payload),
        '{}',
        null,
        1,
        null,
        encryptSecret(JSON.stringify(payload)),
      ).lastInsertRowid,
  );
}

/* 旧快照（多模型上线前）：没有 models，只有单模型 model + 资源级计费。 */
function legacyPricingSnapshot(model = 'legacy-snap') {
  return {
    v: 1,
    kind: 'ai_model',
    ai: {
      protocol: 'anthropic',
      endpoints: [CHAT_ENDPOINT],
      modelType: 'chat',
      capabilities: [],
      typeConfig: {},
      limits: {},
      baseUrl: 'https://api.example.test',
      model,
      auth: 'auto',
      thinkingPolicy: 'auto',
      allowPrivate: false,
      pricing: {
        mode: 'usage',
        expression: '',
        input: 0,
        output: 0,
        cacheWrite: 0,
        cacheRead: 0,
        request: 0,
        multiplier: 1,
        configured: false,
      },
    },
  };
}

function clearSnapshotRowsPricing(resourceId) {
  const input = normalizeResourceInput(
    { ai: { models: [{ model: 'snap-a', pricing: null }, { model: 'snap-b' }] } },
    findResourceById(resourceId),
  );
  assert.deepEqual(input.errors, []);
  updateResource(resourceId, input.value);
  return findResourceById(resourceId);
}

function expectSnapshotRowPricing(payload, model, expected) {
  const row = payload.ai.models.find((item) => item.model === model);
  assert.ok(row, `${model} 不在快照模型列表`);
  assert.equal(row.pricing.mode, expected.mode);
  assert.equal(row.pricing.request, expected.request);
  assert.deepEqual(Object.keys(row.pricing).sort(), [...PRICING_KEYS].sort());
}

test('版本：快照含行 pricing，恢复新快照不丢；旧快照无 pricing 按继承', () => {
  const created = createAi({
    models: [
      { model: 'snap-a', pricing: { configured: true, mode: 'per_request', request: 0.03 } },
      { model: 'snap-b' },
    ],
  });
  const v1 = recordResourceVersion(created, { source: 'manual', actor: 'tester' });
  const payload = versionPayload(v1.version.id);
  expectSnapshotRowPricing(payload, 'snap-a', { mode: 'per_request', request: 0.03 });
  assert.equal(Object.hasOwn(payload.ai.models[1], 'pricing'), false);

  // 清掉行价格后恢复新快照：行 pricing 回来。
  const cleared = clearSnapshotRowsPricing(created.id);
  restoreResourceVersion(created.id, v1.version.id, {
    revision: cleared.revision,
    actor: 'tester',
  });
  const restored = findResourceById(created.id);
  const restoredA = restored.ai.models.find((row) => row.model === 'snap-a');
  assert.equal(restoredA.pricing.mode, 'per_request');
  assert.equal(restoredA.pricing.request, 0.03);

  // 旧快照（无 models、资源级未配置）：恢复后单行未计费。
  const legacy = insertLegacyVersion(created.id, legacyPricingSnapshot());
  const current = findResourceById(created.id);
  restoreResourceVersion(created.id, legacy, { revision: current.revision, actor: 'tester' });
  const oldRestored = findResourceById(created.id);
  assert.equal(oldRestored.ai.models.length, 1);
  assert.equal(Object.hasOwn(oldRestored.ai.models[0], 'pricing'), false);
  assert.equal(aiModelRows(oldRestored.ai)[0].pricingSource, 'none');
});

test('公开响应：/v1/models 与聚合模型列表不包含 pricing', () => {
  const created = createAi({
    models: [
      {
        model: 'public-a',
        pricing: { configured: true, mode: 'usage', input: 2, output: 3 },
      },
    ],
  });
  const aggregate = {
    slug: 'row-pricing-public',
    name: '公开聚合',
    config: { scene: 'chat', strategy: 'normal', modelIds: [created.id] },
  };
  let body = '';
  const res = {
    writeHead() {},
    end(text) {
      body = String(text);
    },
  };
  sendModels(res, aggregate);
  const parsed = JSON.parse(body);
  assert.ok(parsed.data.some((item) => item.id === 'public-a'));
  assert.equal(body.includes('pricing'), false);
  assert.equal(body.includes('"input"'), false);
});
