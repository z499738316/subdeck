/*
 * AI 行级 pricing（2026-11-26 契约）计费派生：有效 pricing（只按行，无集群默认）、
 * 四模式 estimate、计费单位按行类型默认、token 预算适用性、命中行费用与集群级计数、
 * 统计费用回算、旧单模型等价。全部使用临时 DATA_DIR，不联网、不触碰仓库 data/。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-row-pricing-billing-'));
process.env.DATA_DIR = dataDir;
process.env.SUB_DECK_HOLIDAY_SCHEDULER = '0';

const { db, findResourceById, insertResource, listResourceRows } = await import('../src/db.js');
const { encryptSecret } = await import('../src/infra/crypto.js');
const { aiBillingScopeForRow, aiEffectivePricingForModel, aiEffectivePricingForRow, aiModelRows } =
  await import('../src/shared/ai/models.js');
const { estimateRequestCost, recordAiUsage, tokenBudgetAppliesToModel } =
  await import('../src/modules/ai-gateway/usage/index.js');
const { buildAiChannelRows, buildResourceMaps } =
  await import('../src/modules/logs/traffic-stats/ai-channels.js');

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
let seq = 0;

function createAi(aiInput = {}) {
  seq += 1;
  return insertResource({
    slug: `row-pricing-billing-${seq}`,
    name: `行价计费 ${seq}`,
    kind: 'ai_model',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    content: '',
    enabled: true,
    aiKeyCipher: encryptSecret('sk-row-pricing-billing'),
    ai: {
      protocol: 'openai',
      endpoints: [CHAT_ENDPOINT],
      baseUrl: 'https://api.example.test',
      model: 'legacy-model',
      modelType: 'chat',
      capabilities: [],
      typeConfig: {},
      limits: {},
      auth: 'none',
      thinkingPolicy: 'auto',
      pricing: { mode: 'usage', input: 1, output: 2, multiplier: 1, configured: true },
      ...aiInput,
    },
  });
}

function rowsOf(ai) {
  return aiModelRows(ai);
}

const NOW = new Date('2026-11-05T12:00:00.000Z').toISOString();

test('有效 pricing：行价/未配置两种来源，行价 12 键形状', () => {
  const ai = {
    modelType: 'chat',
    pricing: { mode: 'usage', input: 1, output: 2, configured: true },
    models: [
      { model: 'no-price' },
      { model: 'row', pricing: { configured: true, mode: 'per_request', request: 0.01 } },
      { model: 'off', pricing: { configured: false, mode: 'per_request', request: 9 } },
    ],
  };
  const rows = rowsOf(ai);
  assert.equal(rows[0].pricingSource, 'none');
  assert.equal(rows[0].effectivePricing.configured, false);
  assert.equal(rows[0].effectivePricing.input, 0);
  assert.deepEqual(rows[0].pricing, {});

  assert.equal(rows[1].pricingSource, 'row');
  assert.equal(rows[1].effectivePricing.mode, 'per_request');
  assert.equal(rows[1].effectivePricing.request, 0.01);
  assert.equal(rows[1].effectivePricing.multiplier, 1);

  assert.equal(rows[2].pricingSource, 'none');
  assert.equal(rows[2].effectivePricing.request, 0);
  assert.equal(rows[2].effectivePricing.input, 0);

  const none = rowsOf({ modelType: 'chat', models: [{ model: 'x' }] });
  assert.equal(none[0].pricingSource, 'none');
  assert.equal(none[0].effectivePricing.configured, false);
  assert.equal(
    aiEffectivePricingForModel({ modelType: 'chat', models: [] }, 'x').configured,
    false,
  );
});

function estimateFor(resource, rows, name, usage) {
  return estimateRequestCost({
    resource,
    row: rows.find((item) => item.model === name),
    usage,
    createdAt: NOW,
  });
}

test('estimate：命中行四模式费用与未配置计费', () => {
  const resource = {
    ai: {
      modelType: 'chat',
      pricing: { mode: 'usage', input: 1, output: 2, configured: true },
      models: [
        { model: 'inherit-a' },
        { model: 'usage-b', pricing: { configured: true, mode: 'usage', input: 2, output: 8 } },
        { model: 'request-c', pricing: { configured: true, mode: 'per_request', request: 0.01 } },
        {
          model: 'tts-d',
          type: 'tts',
          pricing: {
            configured: true,
            mode: 'per_unit',
            unit: 'characters',
            unitSize: 10_000,
            unitPrice: 0.015,
            multiplier: 2,
          },
        },
        {
          model: 'expr-e',
          pricing: { configured: true, mode: 'expression', expression: 'p * 3 + c * 4' },
        },
        { model: 'off-f', pricing: { configured: false, mode: 'per_request', request: 5 } },
      ],
    },
  };
  const rows = rowsOf(resource.ai);
  const usage = { inputTokens: 1000, outputTokens: 500 };

  // 无行价（资源级旧价 configured=true 也不再继承）：未计费。
  assert.deepEqual(estimateFor(resource, rows, 'inherit-a', usage), {
    cost: null,
    billable: false,
    costUnknown: true,
  });
  assert.equal(estimateFor(resource, rows, 'usage-b', usage).cost, 0.006);
  assert.equal(estimateFor(resource, rows, 'request-c', {}).cost, 0.01);

  const perUnit = estimateFor(resource, rows, 'tts-d', { units: { characters: 15_000 } });
  assert.equal(perUnit.cost, 0.045);
  assert.equal(perUnit.unit, 'characters');
  assert.equal(perUnit.unitsQuantity, 15_000);

  assert.equal(estimateFor(resource, rows, 'expr-e', usage).cost, 0.005);
  // 行 configured=false → 未计费（无集群默认可继承）。
  assert.deepEqual(estimateFor(resource, rows, 'off-f', { inputTokens: 1000 }), {
    cost: null,
    billable: false,
    costUnknown: true,
  });

  // 未配置计费：cost=null/billable=false/costUnknown=true。
  const none = estimateRequestCost({ resource: { ai: { models: [{ model: 'x' }] } }, row: null });
  assert.deepEqual(none, { cost: null, billable: false, costUnknown: true });
});

test('计费单位：只按行有效类型默认，无资源级单位继承', () => {
  const ai = {
    modelType: 'chat',
    pricing: {
      mode: 'per_unit',
      unit: 'tokens',
      unitSize: 500_000,
      unitPrice: 1,
      configured: true,
    },
    models: [
      { model: 'chat-no-price' },
      { model: 'tts-no-price', type: 'tts' },
      {
        model: 'tts-row',
        type: 'tts',
        pricing: { configured: true, mode: 'per_unit', unitPrice: 2 },
      },
    ],
  };
  const rows = rowsOf(ai);
  const chatScope = aiBillingScopeForRow(ai, rows[0]);
  assert.equal(chatScope.unit, 'tokens');
  assert.equal(chatScope.unitSize, 1_000_000);
  assert.equal(chatScope.usesResourceUnit, false);
  assert.equal(chatScope.usesRowUnit, false);

  const ttsNoPrice = aiBillingScopeForRow(ai, rows[1]);
  assert.equal(ttsNoPrice.unit, 'characters');
  assert.equal(ttsNoPrice.unitSize, 10_000);
  assert.equal(ttsNoPrice.usesResourceUnit, false);

  const ttsRow = aiBillingScopeForRow(ai, rows[2]);
  assert.equal(ttsRow.unit, 'characters');
  assert.equal(ttsRow.unitSize, 10_000);
  assert.equal(ttsRow.usesRowUnit, true);

  assert.equal(aiEffectivePricingForRow(ai, null).unitSize, 1_000_000);
});

test('token 预算适用性：chat 恒适用，非 chat 按命中行有效类型/有效 pricing', () => {
  const resource = {
    ai: {
      modelType: 'chat',
      pricing: { mode: 'usage', input: 1, configured: true },
      models: [
        { model: 'chat-row' },
        { model: 'embedding-row', type: 'embedding' },
        { model: 'tts-inherit', type: 'tts' },
        {
          model: 'tts-characters',
          type: 'tts',
          pricing: { configured: true, mode: 'per_unit', unit: 'characters', unitPrice: 1 },
        },
        {
          model: 'tts-tokens',
          type: 'tts',
          pricing: { configured: true, mode: 'per_unit', unit: 'tokens', unitPrice: 1 },
        },
        {
          model: 'tts-per-request',
          type: 'tts',
          pricing: { configured: true, mode: 'per_request', request: 1 },
        },
        {
          model: 'tts-expression',
          type: 'tts',
          pricing: { configured: true, mode: 'expression', expression: 'fixed(1)' },
        },
      ],
    },
  };
  const rows = rowsOf(resource.ai);
  const byName = (name) => rows.find((row) => row.model === name);
  assert.equal(tokenBudgetAppliesToModel(resource, 'chat-row', byName('chat-row')), true);
  assert.equal(tokenBudgetAppliesToModel(resource, 'embedding-row'), true);
  assert.equal(tokenBudgetAppliesToModel(resource, 'tts-inherit'), false);
  assert.equal(tokenBudgetAppliesToModel(resource, 'tts-characters'), false);
  // tts 的类型兼容单位不含 tokens：行内 tokens 视为不兼容 → 回退 characters。
  assert.equal(tokenBudgetAppliesToModel(resource, 'tts-tokens'), false);
  assert.equal(tokenBudgetAppliesToModel(resource, 'tts-per-request'), false);
  assert.equal(tokenBudgetAppliesToModel(resource, 'tts-expression'), false);
  // 未知/空模型名回退资源级：资源级 chat 恒适用。
  assert.equal(tokenBudgetAppliesToModel(resource), true);
  assert.equal(tokenBudgetAppliesToModel(resource, 'missing-model'), true);
});

test('旧单模型等价：无 ai.models 时行视图/estimate 与资源级口径一致（未计费）', () => {
  const resource = {
    ai: {
      model: 'legacy-model',
      modelType: 'chat',
      pricing: { mode: 'usage', input: 1, output: 2, configured: true },
    },
  };
  const rows = rowsOf(resource.ai);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].mappings, ['legacy-model']);
  assert.equal(rows[0].pricingSource, 'none');
  const withRow = estimateRequestCost({
    resource,
    row: rows[0],
    usage: { inputTokens: 1000, outputTokens: 500 },
  });
  const withoutRow = estimateRequestCost({
    resource,
    usage: { inputTokens: 1000, outputTokens: 500 },
  });
  assert.deepEqual(withRow, withoutRow);
  assert.deepEqual(withRow, { cost: null, billable: false, costUnknown: true });
  assert.deepEqual(aiBillingScopeForRow(resource.ai, rows[0]), {
    type: 'chat',
    unit: 'tokens',
    unitSize: 1_000_000,
    usesResourceUnit: false,
    usesRowUnit: false,
  });
});

function channelGroup({ resourceId, channel, model }) {
  return {
    channelKey: `id:${resourceId}`,
    channel,
    resourceId,
    model,
    requests: 1,
    inputTokens: 1000,
    billableInputTokens: 1000,
    outputTokens: 500,
    cacheWriteTokens: 0,
    cacheReadTokens: 0,
    errors: 0,
    streamRequests: 0,
    billableRequests: 1,
    latencySamples: 0,
    latencyTotal: 0,
    units: { characters: 0, audio_seconds: 0, images: 0, video_seconds: 0 },
    unitTokens: 0,
    unitRequests: 0,
    estimatedRequests: 0,
    costUnknownRequests: 0,
  };
}

test('统计费用读取定格值：按渠道行快照求和，无键行不回算', () => {
  const created = createAi({
    pricing: { mode: 'usage', input: 1, output: 2, configured: true },
    models: [
      { model: 'stat-usage', pricing: { configured: true, mode: 'usage', input: 2, output: 8 } },
      {
        model: 'stat-tts',
        type: 'tts',
        pricing: {
          configured: true,
          mode: 'per_unit',
          unit: 'characters',
          unitSize: 10_000,
          unitPrice: 0.015,
          multiplier: 2,
        },
      },
      { model: 'stat-inherit' },
    ],
  });
  const maps = buildResourceMaps(listResourceRows({ withContent: false }));
  const usage = channelGroup({
    resourceId: created.id,
    channel: created.name,
    model: 'stat-usage',
  });
  usage.snapshotKnownRequests = 1;
  usage.snapshotCost = 0.006;
  const tts = channelGroup({ resourceId: created.id, channel: created.name, model: 'stat-tts' });
  tts.snapshotKnownRequests = 1;
  tts.snapshotCost = 0.045;
  const inherit = channelGroup({
    resourceId: created.id,
    channel: created.name,
    model: 'stat-inherit',
  });
  inherit.snapshotNoKeyRequests = 2;
  const channelGroups = new Map([
    ['usage', usage],
    ['tts', tts],
    ['inherit', inherit],
  ]);
  const rows = buildAiChannelRows(channelGroups, maps.pricingById);
  const byModel = Object.fromEntries(rows.map((row) => [row.model, row]));
  // 渠道行只读 SQL 聚合的定格金额；当前价格不参与计算。
  assert.equal(byModel['stat-usage'].estimatedCost, 0.006);
  assert.equal(byModel['stat-usage'].costEvaluatedRequests, 1);
  assert.equal(byModel['stat-usage'].costTotalRequests, 1);
  assert.equal(byModel['stat-tts'].estimatedCost, 0.045);
  assert.equal(byModel['stat-tts'].costStatus, 'configured');
  // 无行价且无定格：未计费；无键行按定格未知，不回算。
  assert.equal(byModel['stat-inherit'].pricingConfigured, false);
  assert.equal(byModel['stat-inherit'].estimatedCost, null);
  assert.equal(byModel['stat-inherit'].costStatus, 'error');
  assert.equal(byModel['stat-inherit'].costUnknownRequests, 2);
  assert.equal(byModel['stat-inherit'].costTotalRequests, 2);
});

test('用量计数：仍按 scope+period 汇总，不新增 model 维度；费用为命中行费用累加', () => {
  const created = createAi({
    models: [
      { model: 'count-a', pricing: { configured: true, mode: 'per_request', request: 0.01 } },
      {
        model: 'count-b',
        type: 'tts',
        pricing: {
          configured: true,
          mode: 'per_unit',
          unit: 'characters',
          unitSize: 10_000,
          unitPrice: 0.015,
        },
      },
    ],
  });
  const resource = findResourceById(created.id);
  recordAiUsage({
    resource,
    model: 'count-a',
    usage: { inputTokens: 100, outputTokens: 50 },
    now: Date.parse(NOW),
  });
  recordAiUsage({
    resource,
    model: 'count-b',
    usage: { units: { characters: 15_000 } },
    now: Date.parse(NOW),
  });
  const columns = db
    .prepare('PRAGMA table_info(ai_usage_counters)')
    .all()
    .map((column) => column.name);
  assert.equal(columns.includes('model'), false);
  const rows = db
    .prepare(
      'SELECT * FROM ai_usage_counters WHERE scope_type = ? AND scope_id = ? ORDER BY period_type',
    )
    .all('model', created.id);
  assert.equal(rows.length, 2);
  const month = rows.find((row) => row.period_type === 'month');
  assert.equal(month.requests, 2);
  assert.equal(month.billable_requests, 2);
  assert.equal(month.tokens_in, 100);
  assert.equal(month.tokens_out, 50);
  assert.equal(Number(month.cost.toFixed(6)), 0.0325);
});
