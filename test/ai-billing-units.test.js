/*
 * AI 多模型 P1a（2026-11-26 契约）：计费只按模型行 pricing，无集群默认/继承。
 * 覆盖行价归一、单位默认/兼容、per_unit/expression 估算、用量入账、预算适用性、
 * 版本快照行价恢复与非法值防御；全部使用临时 DATA_DIR 与合成模型名。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-billing-units-'));
process.env.DATA_DIR = dataDir;

const { db, findResourceById, insertResource } = await import('../src/db.js');
const {
  checkBudgetScope,
  estimateRequestCost,
  getAiUsageReport,
  getBudgetUsage,
  recordAiUsage,
  tokenBudgetAppliesToAggregate,
  tokenBudgetAppliesToModel,
} = await import('../src/modules/ai-gateway/usage/index.js');
const { normalizeAiBudget } = await import('../src/shared/ai/budget-config.js');
const { buildRequestVariables, perUnitModeCost, previewPricingExpression } =
  await import('../src/shared/ai/pricing/index.js');
const { aiModelRows } = await import('../src/shared/ai/models.js');
const { normalizeAiModelConfig } = await import('../src/resources.js');
const { migrateAiModels } = await import('../src/db/migrations/ai-models.js');
const { buildVersionPayload, recordResourceVersion, restoreResourceVersion } =
  await import('../src/versions.js');
const { encryptSecret } = await import('../src/infra/crypto.js');

const MODEL_KEY = 'sk-billing-units-test-key-0001';
const NOW = Date.parse('2026-11-05T12:00:00.000Z');

test.after(() => {
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const ENDPOINTS = {
  chat: [{ name: 'Chat', type: 'openai', path: '/v1/chat/completions', method: 'POST' }],
  embedding: [{ name: 'Embeddings', type: 'embeddings', path: '/v1/embeddings', method: 'POST' }],
  rerank: [{ name: 'Rerank', type: 'jina-rerank', path: '/v1/rerank', method: 'POST' }],
  tts: [{ name: 'Speech', type: 'audio-speech', path: '/v1/audio/speech', method: 'POST' }],
  asr: [
    {
      name: 'Transcriptions',
      type: 'audio-transcription',
      path: '/v1/audio/transcriptions',
      method: 'POST',
    },
  ],
  image: [
    { name: 'Images', type: 'image-generation', path: '/v1/images/generations', method: 'POST' },
  ],
  video: [{ name: 'Video', type: 'openai-video', path: '/v1/videos', method: 'POST' }],
  moderation: [{ name: 'Moderation', type: 'moderation', path: '/v1/moderations', method: 'POST' }],
};

let sequence = 0;

function rowPricing(overrides = {}) {
  return {
    mode: 'per_unit',
    expression: '',
    input: 0,
    output: 0,
    cacheWrite: 0,
    cacheRead: 0,
    request: 0,
    multiplier: 1,
    unit: 'characters',
    unitSize: 10_000,
    unitPrice: 0.015,
    configured: true,
    ...overrides,
  };
}

function addModel({
  modelType = 'tts',
  pricing: pricingValue = null,
  budget = null,
  name = '计量模型',
  mappings = null,
} = {}) {
  sequence += 1;
  const model = `up-${modelType}-${sequence}`;
  const mapping = `model-${modelType}-${sequence}`;
  return insertResource({
    slug: `billing-unit-${sequence}`,
    name,
    kind: 'ai_model',
    behavior: '',
    format: '',
    interval: 0,
    description: '',
    content: '',
    ai: {
      protocol: 'openai',
      modelType,
      endpoints: ENDPOINTS[modelType],
      baseUrl: 'https://api.example.com',
      model: mapping,
      auth: 'bearer',
      allowPrivate: false,
      capabilities: [],
      typeConfig: {},
      limits: {},
      keyStrategy: 'rotate',
      budget,
      models: [
        {
          model,
          mappings: mappings || [mapping],
          enabled: true,
          type: modelType,
          endpoints: ENDPOINTS[modelType],
          ...(pricingValue === null ? {} : { pricing: pricingValue }),
        },
      ],
    },
    aiKeyCipher: encryptSecret(MODEL_KEY),
    enabled: true,
  });
}

function rowOf(resource) {
  return aiModelRows(resource.ai)[0];
}

function mappingOf(resource) {
  return rowOf(resource).mappings[0];
}

function configFor(modelType, pricingInput, extra = {}) {
  return normalizeAiModelConfig(
    {
      modelType,
      baseUrl: 'https://api.example.com',
      auth: 'none',
      models: [
        {
          model: `up-${modelType}`,
          mappings: [`model-${modelType}`],
          type: modelType,
          endpoints: ENDPOINTS[modelType],
          pricing: { enabled: true, mode: 'per_unit', ...pricingInput },
        },
      ],
      ...extra,
    },
    null,
    { requireKey: false },
  );
}

test('配置归一：行价按类型给默认单位与 unitSize', () => {
  const ok = configFor('tts', { unit: 'characters', unitPrice: '0.015' });
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(ok.warnings, []);
  const pricing = ok.value.models[0].pricing;
  assert.equal(pricing.mode, 'per_unit');
  assert.equal(pricing.unit, 'characters');
  assert.equal(pricing.unitSize, 10_000);
  assert.equal(pricing.unitPrice, 0.015);
  assert.equal(pricing.multiplier, 1);
  assert.equal(pricing.configured, true);

  // requests 是全部非对话类型的兜底单位。
  for (const type of ['embedding', 'rerank', 'tts', 'asr', 'image', 'video', 'moderation']) {
    const requests = configFor(type, { unit: 'requests', unitSize: '1', unitPrice: '0.5' });
    assert.deepEqual(requests.errors, [], `${type} 应允许 requests 单位`);
    assert.equal(requests.value.models[0].pricing.unit, 'requests');
    assert.equal(requests.value.models[0].pricing.unitSize, 1);
  }

  // 不传 unit 时用行类型的默认单位与推荐 unitSize。
  const defaults = {
    embedding: ['tokens', 1_000_000],
    tts: ['characters', 10_000],
    asr: ['audio_seconds', 60],
    image: ['images', 1],
    video: ['video_seconds', 1],
    moderation: ['tokens', 1_000_000],
  };
  for (const [type, [unit, size]] of Object.entries(defaults)) {
    const result = configFor(type, { unitPrice: '1' });
    assert.deepEqual(result.errors, [], `${type} 默认单位不应报错`);
    assert.equal(result.value.models[0].pricing.unit, unit, `${type} 默认单位`);
    assert.equal(result.value.models[0].pricing.unitSize, size, `${type} 默认 unitSize`);
  }
});

test('单位兼容与边界：chat 拒绝按单位，非法单位/数量/单价/倍率给出行字段错误', () => {
  const chat = configFor('chat', { unit: 'tokens', unitPrice: '1' });
  assert.ok(chat.errors.includes('对话模型不支持按单位计费，请使用按量、按次或表达式'));
  assert.ok(chat.errorDetails.some((item) => item.field === 'ai.models.0.pricing.mode'));

  for (const [type, unit] of [
    ['tts', 'images'],
    ['asr', 'characters'],
    ['embedding', 'characters'],
    ['image', 'audio_seconds'],
    ['video', 'images'],
    ['moderation', 'video_seconds'],
  ]) {
    const result = configFor(type, { unit, unitPrice: '1' });
    assert.ok(result.errors.includes('计费单位与模型类型不兼容'), `${type}+${unit} 应拒绝`);
    assert.ok(result.errorDetails.some((item) => item.field === 'ai.models.0.pricing.unit'));
  }

  for (const [raw, message] of [
    ['0', '单位数量必须是大于 0 的整数'],
    ['-1', '单位数量不能为负数'],
    ['1.5', '单位数量最多 0 位小数'],
    ['abc', '单位数量请输入半角数字，例如 2 或 0.5'],
  ]) {
    const result = configFor('tts', { unit: 'characters', unitSize: raw, unitPrice: '1' });
    assert.ok(result.errors.includes(message), `unitSize=${raw} 应提示「${message}」`);
    assert.ok(result.errorDetails.some((item) => item.field === 'ai.models.0.pricing.unitSize'));
  }

  const negativePrice = configFor('tts', { unitPrice: '-0.1' });
  assert.ok(negativePrice.errors.includes('单位价格不能为负数'));
  assert.ok(
    negativePrice.errorDetails.some((item) => item.field === 'ai.models.0.pricing.unitPrice'),
  );
  const hugePrice = configFor('tts', { unitPrice: '1000001' });
  assert.ok(hugePrice.errors.includes('单位价格不能超过 1,000,000'));
  const hugeMultiplier = configFor('tts', { unitPrice: '1', multiplier: '101' });
  assert.ok(hugeMultiplier.errors.includes('倍率不能超过 100'));

  const zeroPrice = configFor('tts', { unitPrice: '0' });
  assert.deepEqual(zeroPrice.errors, []);
  assert.equal(zeroPrice.value.models[0].pricing.unitPrice, 0);
  assert.equal(zeroPrice.value.models[0].pricing.configured, true);

  const invalidMode = configFor('tts', { mode: 'unknown' });
  assert.ok(
    invalidMode.errors.includes('计费方式必须是 usage / per_request / per_unit / expression 之一'),
  );
});

test('数据库列与读取：行 pricing 原样回读，资源级旧列不参与', () => {
  const resourceColumns = db
    .prepare('PRAGMA table_info(resources)')
    .all()
    .map((row) => row.name);
  for (const column of ['ai_billing_unit', 'ai_billing_unit_size', 'ai_billing_unit_price']) {
    assert.ok(resourceColumns.includes(column), `resources 缺少 ${column}`);
  }
  const counterColumns = db
    .prepare('PRAGMA table_info(ai_usage_counters)')
    .all()
    .map((row) => row.name);
  for (const column of [
    'characters',
    'audio_seconds',
    'images',
    'video_seconds',
    'estimated_requests',
  ]) {
    assert.ok(counterColumns.includes(column), `ai_usage_counters 缺少 ${column}`);
  }

  const tts = addModel({
    pricing: rowPricing({ unit: 'characters', unitSize: 10_000, unitPrice: 0.015 }),
  });
  const read = findResourceById(tts.id);
  assert.deepEqual(read.ai.models[0].pricing, {
    mode: 'per_unit',
    expression: '',
    input: 0,
    output: 0,
    cacheWrite: 0,
    cacheRead: 0,
    request: 0,
    multiplier: 1,
    unit: 'characters',
    unitSize: 10_000,
    unitPrice: 0.015,
    configured: true,
  });
  assert.equal(read.ai.pricing.configured, false, '资源级旧列不因行价变化');
});

test('per_unit 费用公式：单位除法、倍率与 6 位小数', () => {
  const tts = assertPerUnitCostFormula();
  assertEstimateRequestUnits(tts);
});

function assertPerUnitCostFormula() {
  const pricingValue = { unitSize: 10_000, unitPrice: 0.015, multiplier: 1 };
  assert.equal(perUnitModeCost(pricingValue, 10_000), 0.015);
  assert.equal(perUnitModeCost(pricingValue, 15_000), 0.0225);
  assert.equal(perUnitModeCost({ ...pricingValue, multiplier: 2 }, 15_000), 0.045);
  // 1 / 10,000 × 0.015 = 0.0000015 → 0.000002
  assert.equal(perUnitModeCost(pricingValue, 1), 0.000002);
  assert.equal(perUnitModeCost({ unitSize: 0, unitPrice: 2, multiplier: 1 }, 3), 6);
  assert.equal(perUnitModeCost({ unitSize: 1, unitPrice: 2, multiplier: 0 }, 3), 0);

  const tts = addModel({ pricing: rowPricing({ unitPrice: 0.015 }) });
  const handled = estimateRequestCost({
    resource: tts,
    row: rowOf(tts),
    usage: { units: { characters: 15_000 } },
    createdAt: new Date(NOW).toISOString(),
  });
  assert.deepEqual(handled, {
    cost: 0.0225,
    billable: true,
    costUnknown: false,
    estimated: false,
    unit: 'characters',
    unitsQuantity: 15_000,
    mode: 'per_unit',
  });
  return tts;
}

function assertEstimateRequestUnits(tts) {
  // 字符缺失：费用未知，不能当成 0。
  const unknown = estimateRequestCost({ resource: tts, row: rowOf(tts), usage: {} });
  assert.deepEqual(unknown, { cost: null, billable: true, costUnknown: true });

  // requests 兜底：没有用量也按 1 次可算。
  const videoRequests = addModel({
    modelType: 'video',
    pricing: rowPricing({ unit: 'requests', unitSize: 1, unitPrice: 0.5 }),
  });
  assert.deepEqual(
    estimateRequestCost({ resource: videoRequests, row: rowOf(videoRequests), usage: {} }),
    {
      cost: 0.5,
      billable: true,
      costUnknown: false,
      estimated: false,
      unit: 'requests',
      unitsQuantity: 1,
      mode: 'per_unit',
    },
  );

  // tokens 单位沿用计费输入 token。
  const embedding = addModel({
    modelType: 'embedding',
    pricing: rowPricing({ unit: 'tokens', unitSize: 1_000_000, unitPrice: 0.02 }),
  });
  const tokenCost = estimateRequestCost({
    resource: embedding,
    row: rowOf(embedding),
    usage: { inputTokens: 1_000, outputTokens: 500 },
  });
  assert.equal(tokenCost.cost, 0.00003);
  assert.equal(tokenCost.costUnknown, false);
  assert.equal(tokenCost.unit, 'tokens');
  assert.equal(tokenCost.unitsQuantity, 1_500);

  // 非对话 token 缺 usage 时也未知；不能按 0 费用入账。
  assert.deepEqual(estimateRequestCost({ resource: embedding, row: rowOf(embedding), usage: {} }), {
    cost: null,
    billable: true,
    costUnknown: true,
  });
}

test('表达式变量：chars/audioSeconds/images/videoSeconds/units/requests', () => {
  assertBillingExpressionVariables();
  assertBillingExpressionLegacyAndForced();
});

function assertBillingExpressionVariables() {
  const createdAt = '2026-01-05T01:00:00.000Z';
  const built = buildRequestVariables(
    {
      units: {
        characters: 6,
        audio_seconds: 3.5,
        images: 2,
        video_seconds: 4,
        requests: 1,
      },
      billingUnit: 'characters',
      billingUnits: 6,
    },
    createdAt,
  );
  assert.equal(built.variables.chars, 6);
  assert.equal(built.variables.audioSeconds, 3.5);
  assert.equal(built.variables.images, 2);
  assert.equal(built.variables.videoSeconds, 4);
  assert.equal(built.variables.units, 6);
  assert.equal(built.variables.requests, 1);
  // 旧变量逐字不变。
  assert.equal(built.variables.p, 0);
  assert.equal(built.variables.len, 0);

  const preview = previewPricingExpression({
    expression: 'chars * 0.01 + audioSeconds + images + videoSeconds + units + requests',
    usage: {
      characters: 10,
      audioSeconds: 2,
      images: 3,
      videoSeconds: 4,
      units: 5,
      requests: 1,
    },
    time: '2026-01-05 09:00',
  });
  assert.equal(preview.cost, 15.1);
  assert.equal(preview.variables.chars, 10);
  assert.equal(preview.variables.audioSeconds, 2);
  assert.equal(preview.variables.images, 3);
  assert.equal(preview.variables.videoSeconds, 4);
  assert.equal(preview.variables.units, 5);
  assert.equal(preview.variables.requests, 1);
}

function assertBillingExpressionLegacyAndForced() {
  // 未提交单位样例时，旧试算响应变量形状保持不变。
  const legacy = previewPricingExpression({
    expression: 'p * 2 + c',
    usage: { input: 1000, output: 500 },
    time: '2026-01-05 09:00',
  });
  assert.deepEqual(Object.keys(legacy.variables), [
    'p',
    'c',
    'cr',
    'cc',
    'len',
    'hour',
    'minute',
    'weekday',
    'month',
    'day',
    'date',
  ]);

  const asrExpression = addModel({
    modelType: 'asr',
    pricing: rowPricing({
      mode: 'expression',
      expression: 'chars * 0.01 + audioSeconds',
      unit: 'audio_seconds',
      unitSize: 60,
      unitPrice: 0,
    }),
  });
  const cost = estimateRequestCost({
    resource: asrExpression,
    row: rowOf(asrExpression),
    usage: { units: { characters: 100, audio_seconds: 2 } },
    createdAt: new Date(NOW).toISOString(),
  });
  assert.equal(cost.cost, 3);
  assert.equal(cost.costUnknown, false);

  // 明确未知的费用不能按表达式算成 0。
  const forced = estimateRequestCost({
    resource: asrExpression,
    row: rowOf(asrExpression),
    usage: { units: { characters: 100 }, costUnknown: true },
  });
  assert.deepEqual(forced, { cost: null, billable: true, costUnknown: true });
}

test('计量入账：五种单位、估算与未知计数（按命中映射找行）', () => {
  assertUsageAccountingCases();
  assertUsageAccountingUnknownAndFree();
});

function assertUsageAccountingCases() {
  const cases = [
    {
      modelType: 'tts',
      pricing: rowPricing({ unit: 'characters', unitSize: 10_000, unitPrice: 0.015 }),
      usage: { units: { characters: 15_000 } },
      expected: { characters: 15_000, cost: 0.0225, estimated: 0 },
    },
    {
      modelType: 'asr',
      pricing: rowPricing({ unit: 'audio_seconds', unitSize: 60, unitPrice: 0.006 }),
      usage: { units: { audio_seconds: 30 }, estimated: true },
      expected: { audioSeconds: 30, cost: 0.003, estimated: 1 },
    },
    {
      modelType: 'image',
      pricing: rowPricing({ unit: 'images', unitSize: 1, unitPrice: 0.04 }),
      usage: { units: { images: 2 } },
      expected: { images: 2, cost: 0.08, estimated: 0 },
    },
    {
      modelType: 'video',
      pricing: rowPricing({ unit: 'video_seconds', unitSize: 1, unitPrice: 0.2 }),
      usage: { units: { video_seconds: 4 } },
      expected: { videoSeconds: 4, cost: 0.8, estimated: 0 },
    },
    {
      modelType: 'moderation',
      pricing: rowPricing({ unit: 'tokens', unitSize: 1_000_000, unitPrice: 0.02 }),
      usage: { units: { tokens: 5_000 } },
      expected: { cost: 0.0001, estimated: 0 },
    },
  ];
  for (const item of cases) {
    const resource = addModel({ modelType: item.modelType, pricing: item.pricing });
    recordAiUsage({ resource, model: mappingOf(resource), usage: item.usage, now: NOW });
    const usage = getBudgetUsage('model', resource.id, 'day', NOW);
    for (const [key, value] of Object.entries(item.expected)) {
      if (key === 'estimated') assert.equal(usage.estimatedRequests, value);
      else assert.equal(usage[key], value, `${item.modelType} ${key}`);
    }
    assert.equal(usage.billableRequests, 1);
  }
}

function assertUsageAccountingUnknownAndFree() {
  // 未知用量：requests 仍 +1、估算 +1、cost_unknown +1，费用保持 0。
  const asr = addModel({
    modelType: 'asr',
    pricing: rowPricing({ unit: 'audio_seconds', unitSize: 60, unitPrice: 0.006 }),
  });
  recordAiUsage({
    resource: asr,
    model: mappingOf(asr),
    usage: { estimated: true, costUnknown: true },
    now: NOW,
  });
  const unknown = getBudgetUsage('model', asr.id, 'day', NOW);
  assert.equal(unknown.requests, 1);
  assert.equal(unknown.billableRequests, 1);
  assert.equal(unknown.estimatedRequests, 1);
  assert.equal(unknown.costUnknown, 1);
  assert.equal(unknown.cost, 0);
  assert.equal(unknown.audioSeconds, 0);

  // 未配置计费的行：仍记录请求数与单位，但不计费。
  const plain = addModel({ modelType: 'tts' });
  recordAiUsage({
    resource: plain,
    model: mappingOf(plain),
    usage: { units: { characters: 10 } },
    now: NOW,
  });
  const free = getBudgetUsage('model', plain.id, 'day', NOW);
  assert.equal(free.characters, 10);
  assert.equal(free.billableRequests, 0);
  assert.equal(free.cost, 0);
  assert.equal(free.costUnknown, 1, '未配置计费沿用旧口径：费用未知但不可计费');
  assert.equal(
    estimateRequestCost({ resource: plain, row: rowOf(plain), usage: {} }).billable,
    false,
  );
}

test('预算：token 预算按命中行类型/单位判断，费用预算含估算、未知不计入', () => {
  assertTokenBudgetApplicability();
  const tts = assertTokenBudgetScopeChecks();
  assertUsageReportTokenLimits(tts);
  assertEstimatedCostBudgetBlock();
  assertUnknownCostBudget();
});

function assertTokenBudgetApplicability() {
  assert.equal(tokenBudgetAppliesToModel({ ai: { modelType: 'chat' } }), true);
  for (const modelType of ['embedding', 'rerank', 'moderation']) {
    assert.equal(tokenBudgetAppliesToModel({ ai: { modelType } }), true, modelType);
  }
  for (const modelType of ['tts', 'asr', 'image', 'video']) {
    assert.equal(tokenBudgetAppliesToModel({ ai: { modelType } }), false, modelType);
    const perRequest = addModel({
      modelType,
      pricing: rowPricing({ mode: 'per_request', request: 0.1, unit: 'requests', unitSize: 1 }),
    });
    assert.equal(
      tokenBudgetAppliesToModel(perRequest, mappingOf(perRequest), rowOf(perRequest)),
      false,
      `${modelType} per_request`,
    );
    const requests = addModel({
      modelType,
      pricing: rowPricing({ mode: 'per_unit', unit: 'requests', unitSize: 1, unitPrice: 0.1 }),
    });
    assert.equal(
      tokenBudgetAppliesToModel(requests, mappingOf(requests), rowOf(requests)),
      false,
      `${modelType} requests`,
    );
  }
  const embeddingTokens = addModel({
    modelType: 'embedding',
    pricing: rowPricing({ mode: 'per_unit', unit: 'tokens', unitSize: 1_000_000, unitPrice: 0.02 }),
  });
  assert.equal(
    tokenBudgetAppliesToModel(embeddingTokens, mappingOf(embeddingTokens), rowOf(embeddingTokens)),
    true,
  );
}

function assertTokenBudgetScopeChecks() {
  // scene 已从 AI 聚合移除：无论旧配置 scene 为什么值，聚合 token 预算都参与判定。
  for (const scene of ['chat', 'embedding', 'speech', 'image', 'video', 'bogus']) {
    assert.equal(tokenBudgetAppliesToAggregate({ config: { scene } }), true, scene);
  }
  assert.equal(tokenBudgetAppliesToAggregate({ config: {} }), true);

  const budget = normalizeAiBudget({
    enabled: true,
    dailyTokens: 1,
    dailyCost: 1,
    hardAction: 'block',
    softPercent: 80,
  }).value;
  const tts = addModel({
    budget,
    pricing: rowPricing({ unit: 'characters', unitSize: 10_000, unitPrice: 0.015 }),
  });
  recordAiUsage({
    resource: tts,
    model: mappingOf(tts),
    usage: { inputTokens: 1_000_000, outputTokens: 1_000_000, units: { characters: 1 } },
    now: NOW,
  });
  // token 限额 1 已被 2,000,000 tokens 超过，但 tts 不适用 token 预算。
  assert.equal(
    checkBudgetScope({
      scopeType: 'model',
      scopeId: tts.id,
      name: tts.name,
      budget,
      now: NOW,
      tokenBudget: false,
    }),
    null,
  );
  const blocked = checkBudgetScope({
    scopeType: 'model',
    scopeId: tts.id,
    name: tts.name,
    budget,
    now: NOW,
    tokenBudget: true,
  });
  assert.equal(blocked.metric, 'tokens');
  return tts;
}

function assertUsageReportTokenLimits(tts) {
  const report = getAiUsageReport({ scope: 'model', period: 'day', now: NOW });
  const item = report.items.find((entry) => entry.scopeId === tts.id);
  assert.ok(item);
  assert.equal(item.tokenBudgetApplicable, false);
  assert.equal(item.limits.tokens, null);
  assert.equal(item.limits.cost, 1);
  assert.equal(item.characters, 1);
  assert.equal(item.tokens, 2_000_000);
  assert.equal(item.status, 'ok');
}

function assertEstimatedCostBudgetBlock() {
  // 估算费用计入费用预算；费用达到硬限额后阻断指标是 cost。
  const asrBudget = normalizeAiBudget({
    enabled: true,
    dailyCost: 0.002,
    hardAction: 'block',
    softPercent: 80,
  }).value;
  const asr = addModel({
    modelType: 'asr',
    budget: asrBudget,
    pricing: rowPricing({ unit: 'audio_seconds', unitSize: 60, unitPrice: 0.006 }),
  });
  recordAiUsage({
    resource: asr,
    model: mappingOf(asr),
    usage: { units: { audio_seconds: 30 }, estimated: true },
    now: NOW,
  });
  const asrReport = getAiUsageReport({ scope: 'model', period: 'day', now: NOW }).items.find(
    (entry) => entry.scopeId === asr.id,
  );
  assert.equal(asrReport.cost, 0.003);
  assert.equal(asrReport.estimatedRequests, 1);
  assert.equal(asrReport.status, 'limit');
  const costBlock = checkBudgetScope({
    scopeType: 'model',
    scopeId: asr.id,
    name: asr.name,
    budget: asrBudget,
    now: NOW,
    tokenBudget: false,
  });
  assert.equal(costBlock.metric, 'cost');
}

function assertUnknownCostBudget() {
  // 未知费用不计入：cost 0，不触发费用硬限额，但计数已记录。
  const unknownAsr = addModel({
    modelType: 'asr',
    budget: normalizeAiBudget({ enabled: true, dailyCost: 0.001, hardAction: 'block' }).value,
    pricing: rowPricing({ unit: 'audio_seconds', unitSize: 60, unitPrice: 0.006 }),
  });
  recordAiUsage({
    resource: unknownAsr,
    model: mappingOf(unknownAsr),
    usage: { estimated: true, costUnknown: true },
    now: NOW,
  });
  const unknownUsage = getBudgetUsage('model', unknownAsr.id, 'day', NOW);
  assert.equal(unknownUsage.cost, 0);
  assert.equal(unknownUsage.costUnknown, 1);
  assert.equal(unknownUsage.estimatedRequests, 1);
  assert.equal(
    checkBudgetScope({
      scopeType: 'model',
      scopeId: unknownAsr.id,
      name: unknownAsr.name,
      budget: normalizeAiBudget({ enabled: true, dailyCost: 0.001, hardAction: 'block' }).value,
      now: NOW,
      tokenBudget: false,
    }),
    null,
  );
  const unknownReport = getAiUsageReport({ scope: 'model', period: 'day', now: NOW }).items.find(
    (entry) => entry.scopeId === unknownAsr.id,
  );
  assert.equal(unknownReport.cost, 0);
  assert.equal(unknownReport.costUnknown, 1);
  assert.equal(unknownReport.estimatedRequests, 1);
}

test('旧单模型迁移：资源级 configured=true 价格复制到行，费用与升级前等价', () => {
  sequence += 1;
  const legacy = insertResource({
    slug: `billing-legacy-${sequence}`,
    name: '旧单模型计费',
    kind: 'ai_model',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    content: '',
    enabled: true,
    aiKeyCipher: encryptSecret(MODEL_KEY),
    ai: {
      protocol: 'openai',
      baseUrl: 'https://api.example.com',
      model: 'legacy-model',
      modelType: 'chat',
      endpoints: ENDPOINTS.chat,
      auth: 'auto',
      pricing: { mode: 'per_request', request: 0.02, multiplier: 1.5, configured: true },
    },
  });
  // 模拟升级前只有 ai_model、没有模型行。
  db.prepare('UPDATE resources SET ai_models = ? WHERE id = ?').run('[]', legacy.id);
  migrateAiModels();
  const migrated = findResourceById(legacy.id);
  const row = rowOf(migrated);
  assert.deepEqual(row.mappings, ['legacy-model']);
  assert.equal(row.pricing.configured, true);
  assert.equal(row.pricing.mode, 'per_request');
  assert.equal(row.pricing.request, 0.02);
  assert.equal(row.pricing.multiplier, 1.5);
  assert.deepEqual(
    estimateRequestCost({ resource: migrated, row, usage: { inputTokens: 100, outputTokens: 50 } }),
    { cost: 0.02, billable: true, costUnknown: false, mode: 'per_request' },
  );
});

test('版本快照包含行 pricing，恢复写回行价；资源级旧价不复活', () => {
  const tts = addModel({
    pricing: rowPricing({ unit: 'characters', unitSize: 10_000, unitPrice: 0.015, multiplier: 2 }),
  });
  const payload = buildVersionPayload(tts);
  assert.equal(payload.ai.models[0].pricing.mode, 'per_unit');
  assert.equal(payload.ai.models[0].pricing.unit, 'characters');
  assert.equal(payload.ai.models[0].pricing.unitSize, 10_000);
  assert.equal(payload.ai.models[0].pricing.unitPrice, 0.015);
  assert.equal(payload.ai.models[0].pricing.multiplier, 2);
  assert.equal('pricing' in payload.ai.pricing, false, '资源级 pricing 只是旧列，不含行价');

  const snapshot = recordResourceVersion(tts, {
    source: 'manual',
    now: new Date(NOW).toISOString(),
  });
  assert.equal(snapshot.created, true);

  db.prepare('UPDATE resources SET ai_models = ? WHERE id = ?').run(
    JSON.stringify([
      {
        model: 'up-replaced',
        mappings: ['replaced'],
        enabled: true,
        type: 'tts',
        endpoints: ENDPOINTS.tts,
        pricing: {
          configured: true,
          mode: 'per_unit',
          unit: 'requests',
          unitSize: 1,
          unitPrice: 0.5,
        },
      },
    ]),
    tts.id,
  );
  const current = findResourceById(tts.id);
  assert.equal(current.ai.models[0].pricing.unit, 'requests');

  restoreResourceVersion(tts.id, snapshot.version.id, { revision: current.revision });
  const restored = findResourceById(tts.id);
  assert.equal(restored.ai.models[0].pricing.mode, 'per_unit');
  assert.equal(restored.ai.models[0].pricing.unit, 'characters');
  assert.equal(restored.ai.models[0].pricing.unitSize, 10_000);
  assert.equal(restored.ai.models[0].pricing.unitPrice, 0.015);
  assert.equal(restored.ai.models[0].pricing.multiplier, 2);
});

test('per_unit 费用与计数拒绝 NaN/Infinity/负数/超上限，预算计数保持有限值', () => {
  const pricingValue = { unitSize: 10_000, unitPrice: 0.015, multiplier: 1 };
  assert.equal(perUnitModeCost(pricingValue, Number.NaN), null);
  assert.equal(perUnitModeCost(pricingValue, Number.POSITIVE_INFINITY), null);
  assert.equal(perUnitModeCost(pricingValue, -1), null);
  assert.equal(
    perUnitModeCost({ unitSize: 1, unitPrice: 1_000_000, multiplier: 100 }, 1_000_000_000),
    null,
    '超过单次可信费用上限必须降级为未知',
  );

  const tts = addModel({ pricing: rowPricing({ unitPrice: 0.015 }) });
  for (const value of [Number.NaN, Number.POSITIVE_INFINITY, -5]) {
    assert.deepEqual(
      estimateRequestCost({
        resource: tts,
        row: rowOf(tts),
        usage: { units: { characters: value } },
        createdAt: new Date(NOW).toISOString(),
      }),
      { cost: null, billable: true, costUnknown: true },
    );
  }

  const capped = addModel({
    pricing: rowPricing({ unitSize: 1, unitPrice: 1_000_000, multiplier: 100 }),
  });
  const cappedCost = estimateRequestCost({
    resource: capped,
    row: rowOf(capped),
    usage: { units: { characters: 1_000_000_000 } },
    createdAt: new Date(NOW).toISOString(),
  });
  assert.equal(cappedCost.cost, null);
  assert.equal(cappedCost.costUnknown, true);

  recordAiUsage({
    resource: tts,
    model: mappingOf(tts),
    usage: {
      units: {
        characters: Number.POSITIVE_INFINITY,
        audio_seconds: -1,
        images: Number.NaN,
        video_seconds: Number.POSITIVE_INFINITY,
      },
    },
    now: NOW,
  });
  const usage = getBudgetUsage('model', tts.id, 'day', NOW);
  for (const key of ['characters', 'audioSeconds', 'images', 'videoSeconds', 'cost']) {
    assert.ok(Number.isFinite(usage[key]), `${key} 必须是有限值`);
    assert.equal(usage[key], 0, `${key} 的非法值必须归零`);
  }
  assert.equal(usage.requests, 1);
  assert.equal(usage.costUnknown, 1);
});
