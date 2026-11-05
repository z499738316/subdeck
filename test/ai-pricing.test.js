import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-pricing-test-'));
process.env.DATA_DIR = dataDir;

const {
  db,
  findResourceById,
  insertResource,
  listResourceRows,
  rowToResource,
  updateResource,
} = await import('../src/db.js');
const { normalizeAiModelConfig, normalizeResourceInput } = await import('../src/resources.js');
const { flushAccessLogs, getTrafficStats, recordAccessLog } = await import('../src/logs.js');

test.after(() => {
  try {
    flushAccessLogs();
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const NOW = Date.parse('2026-11-05T12:00:00.000Z');

function reset() {
  flushAccessLogs();
  db.exec('DELETE FROM access_logs; DELETE FROM resources;');
}

function aiInput(pricing, extra = {}) {
  return {
    endpoints: [{ type: 'openai', path: '/v1/chat/completions', method: 'POST' }],
    baseUrl: 'https://api.example.com',
    model: 'gpt-test',
    auth: 'none',
    ...extra,
    ...(pricing === undefined ? {} : { pricing }),
  };
}

function resourceInput(slug, pricing, extraAi = {}) {
  return {
    name: slug,
    slug,
    kind: 'ai_model',
    ai: aiInput(pricing, extraAi),
  };
}

function createAiResource(slug, name, pricing) {
  const normalized = normalizeResourceInput({
    ...resourceInput(slug, pricing),
    name,
  });
  assert.deepEqual(normalized.errors, []);
  return insertResource(normalized.value);
}

function aiRow({
  index = 0,
  resourceId,
  model = 'shared-model',
  path: rowPath = '/v1/chat/completions',
  inputTokens = 0,
  outputTokens = 0,
  detailExtra = {},
} = {}) {
  recordAccessLog({
    createdAt: new Date(NOW - 60_000 - index * 1000).toISOString(),
    kind: 'ai',
    targetType: 'ai',
    targetName: '',
    path: rowPath,
    status: 200,
    bytes: 100,
    durationMs: 150,
    model,
    inputTokens,
    outputTokens,
    firstByteMs: 100,
    isStream: false,
    detail: {
      ...(resourceId ? { resource_id: resourceId } : {}),
      ...detailExtra,
    },
  });
}

function statsNow() {
  flushAccessLogs();
  return getTrafficStats({ range: '24h', now: NOW, tzMinutes: 0 });
}

function near(actual, expected, epsilon = 1e-9) {
  assert.ok(
    Math.abs(Number(actual) - expected) <= epsilon,
    `expected ${actual} ≈ ${expected}`
  );
}

test('计费字段默认未配置，合法值归一化为数字，开关显式控制 configured', () => {
  reset();

  const defaults = normalizeResourceInput({
    name: '默认模型',
    slug: 'pricing-default',
    kind: 'ai_model',
    ai: aiInput(),
  });
  assert.deepEqual(defaults.errors, []);
  assert.deepEqual(defaults.value.ai.pricing, {
    input: 0,
    output: 0,
    cacheWrite: 0,
    cacheRead: 0,
    multiplier: 1,
    configured: false,
  });

  const valid = normalizeResourceInput({
    name: '合法模型',
    slug: 'pricing-valid',
    kind: 'ai_model',
    ai: aiInput({
      enabled: true,
      inputPrice: ' 2.5000000 ',
      outputPrice: '8',
      cacheWritePrice: '',
      cacheReadPrice: '0.000001',
      multiplier: '1.2000',
    }),
  });
  assert.deepEqual(valid.errors, []);
  assert.deepEqual(valid.value.ai.pricing, {
    input: 2.5,
    output: 8,
    cacheWrite: 0,
    cacheRead: 0.000001,
    multiplier: 1.2,
    configured: true,
  });

  const maximum = normalizeAiModelConfig(
    aiInput({
      enabled: true,
      inputPrice: '1000000',
      outputPrice: 0,
      cacheWritePrice: 0,
      cacheReadPrice: 0,
      multiplier: '100',
    })
  );
  assert.deepEqual(maximum.errors, []);
  assert.equal(maximum.value.pricing.input, 1_000_000);
  assert.equal(maximum.value.pricing.multiplier, 100);

  const disabled = normalizeAiModelConfig(
    aiInput({
      enabled: false,
      inputPrice: '3',
      outputPrice: '4',
      cacheWritePrice: '5',
      cacheReadPrice: '6',
      multiplier: '7',
    })
  );
  assert.deepEqual(disabled.errors, []);
  assert.equal(disabled.value.pricing.configured, false);
  assert.deepEqual(
    { ...disabled.value.pricing, configured: true },
    {
      input: 3,
      output: 4,
      cacheWrite: 5,
      cacheRead: 6,
      multiplier: 7,
      configured: true,
    }
  );

  const blank = normalizeAiModelConfig(
    aiInput({
      enabled: true,
      inputPrice: '   ',
      outputPrice: '',
      cacheWritePrice: '',
      cacheReadPrice: '',
      multiplier: ' ',
    })
  );
  assert.deepEqual(blank.errors, []);
  assert.deepEqual(blank.value.pricing, {
    input: 0,
    output: 0,
    cacheWrite: 0,
    cacheRead: 0,
    multiplier: 1,
    configured: true,
  });
});

test('非法计费输入被拒绝，错误可读且不依赖前端', () => {
  reset();

  const cases = [
    ['inputPrice', '-1', '不能为负数'],
    ['outputPrice', 'abc', '半角数字'],
    ['cacheWritePrice', '1e3', '科学计数法'],
    ['cacheReadPrice', '1.1234567', '6 位小数'],
    ['inputPrice', '1000000.000001', '不能超过 1,000,000'],
    ['inputPrice', '１', '半角数字'],
    ['outputPrice', '1.2.3', '半角数字'],
    ['multiplier', '1.12345', '4 位小数'],
    ['multiplier', '101', '不能超过 100'],
    ['multiplier', '-0.5', '不能为负数'],
  ];
  for (const [field, value, expected] of cases) {
    const result = normalizeAiModelConfig(
      aiInput({ enabled: true, [field]: value })
    );
    assert.ok(
      result.errors.some((message) => message.includes(expected)),
      `${field}=${value} 应报包含「${expected}」的错误，实际：${result.errors.join(' | ')}`
    );
  }
});

test('未提交计费时保留旧值，测试连接不校验计费', () => {
  reset();

  const existing = normalizeAiModelConfig(
    aiInput({
      enabled: true,
      inputPrice: '5',
      outputPrice: '6',
      cacheWritePrice: '7',
      cacheReadPrice: '8',
      multiplier: '9',
    })
  ).value;
  existing.hasKey = false;

  const kept = normalizeAiModelConfig({ ...aiInput(), model: 'gpt-next' }, existing);
  assert.deepEqual(kept.errors, []);
  assert.equal(kept.value.pricing.input, 5);
  assert.equal(kept.value.pricing.cacheRead, 8);
  assert.equal(kept.value.pricing.configured, true);

  const partial = normalizeAiModelConfig(
    aiInput({ outputPrice: '9' }),
    existing
  );
  assert.deepEqual(partial.errors, []);
  assert.equal(partial.value.pricing.input, 5);
  assert.equal(partial.value.pricing.output, 9);
  assert.equal(partial.value.pricing.multiplier, 9);
  assert.equal(partial.value.pricing.configured, true);

  const testOnly = normalizeAiModelConfig(
    aiInput({ enabled: true, inputPrice: 'not-a-number', multiplier: '1e3' }),
    existing,
    { validatePricing: false }
  );
  assert.deepEqual(testOnly.errors, []);
  assert.equal(testOnly.value.pricing.input, 5);
});

test('新建、读取、列表、更新与复制都会保存计费字段', () => {
  reset();

  const created = createAiResource('pricing-persist', '持久化模型', {
    enabled: true,
    inputPrice: '1.25',
    outputPrice: '2.5',
    cacheWritePrice: '0.125',
    cacheReadPrice: '0.0625',
    multiplier: '3',
  });
  const read = findResourceById(created.id);
  assert.deepEqual(read.ai.pricing, {
    input: 1.25,
    output: 2.5,
    cacheWrite: 0.125,
    cacheRead: 0.0625,
    multiplier: 3,
    configured: true,
  });

  const listed = listResourceRows({ withContent: false })
    .map(rowToResource)
    .find((item) => item.id === created.id);
  assert.deepEqual(listed.ai.pricing, read.ai.pricing, '列表接口不能丢计费字段');

  const updateNormalized = normalizeResourceInput(
    {
      name: '持久化模型改名',
      slug: 'pricing-persist',
      kind: 'ai_model',
      ai: { model: 'gpt-next' },
    },
    read
  );
  assert.deepEqual(updateNormalized.errors, []);
  const updated = updateResource(created.id, updateNormalized.value);
  assert.deepEqual(updated.ai.pricing, read.ai.pricing, '更新未提交计费时应保留旧值');

  const changed = normalizeResourceInput(
    {
      name: '持久化模型改名',
      slug: 'pricing-persist',
      kind: 'ai_model',
      ai: {
        pricing: {
          enabled: false,
          inputPrice: '10',
          outputPrice: '20',
          cacheWritePrice: '30',
          cacheReadPrice: '40',
          multiplier: '2.5',
        },
      },
    },
    updated
  );
  assert.deepEqual(changed.errors, []);
  const changedRow = updateResource(created.id, changed.value);
  assert.deepEqual(changedRow.ai.pricing, {
    input: 10,
    output: 20,
    cacheWrite: 30,
    cacheRead: 40,
    multiplier: 2.5,
    configured: false,
  });

  const copy = insertResource({ ...changedRow, slug: 'pricing-persist-copy', name: '副本' });
  assert.deepEqual(copy.ai.pricing, changedRow.ai.pricing, '复制资源应复制计费配置');

  const now = new Date(NOW).toISOString();
  const legacyId = Number(
    db
      .prepare(
        `INSERT INTO resources (slug, name, kind, created_at, updated_at)
         VALUES ('pricing-legacy', '旧模型', 'ai_model', ?, ?)`
      )
      .run(now, now).lastInsertRowid
  );
  const legacy = findResourceById(legacyId);
  assert.deepEqual(legacy.ai.pricing, {
    input: 0,
    output: 0,
    cacheWrite: 0,
    cacheRead: 0,
    multiplier: 1,
    configured: false,
  });
});

test('按渠道与模型回算预估费用：四项价格、倍率、缓存、count_tokens 与未归属', () => {
  reset();

  const a = createAiResource('pricing-a', 'A 渠道', {
    enabled: true,
    inputPrice: '1',
    outputPrice: '2',
    cacheWritePrice: '0.5',
    cacheReadPrice: '0.1',
    multiplier: '2',
  });
  const b = createAiResource('pricing-b', 'B 渠道', {
    enabled: false,
    inputPrice: '100',
    outputPrice: '100',
    cacheWritePrice: '100',
    cacheReadPrice: '100',
    multiplier: '10',
  });
  const c = createAiResource('pricing-c', 'C 渠道', {
    enabled: true,
    inputPrice: '0',
    outputPrice: '0',
    cacheWritePrice: '0',
    cacheReadPrice: '0',
    multiplier: '1',
  });

  aiRow({
    index: 0,
    resourceId: a.id,
    inputTokens: 1_000_000,
    outputTokens: 500_000,
    detailExtra: { cache: { creation_tokens: 200_000, read_tokens: 300_000 } },
  });
  aiRow({
    index: 1,
    resourceId: a.id,
    inputTokens: 100_000,
    outputTokens: 50_000,
  });
  aiRow({ index: 2, resourceId: b.id, inputTokens: 10, outputTokens: 20 });
  aiRow({ index: 3, resourceId: c.id, inputTokens: 5, outputTokens: 5 });
  // count_tokens 仍计请求，但不计 token / 费用。
  aiRow({
    index: 4,
    resourceId: a.id,
    path: '/v1/messages/count_tokens',
    inputTokens: 999,
    outputTokens: 999,
  });
  // 未归属请求不进入 channels，但调用数与 token 总量仍包含。
  aiRow({ index: 5, inputTokens: 50, outputTokens: 60, model: 'unattributed-model' });

  const stats = statsNow();
  const ai = stats.ai;
  assert.equal(ai.requests, 6);
  assert.equal(ai.tokens.input, 1_000_000 + 100_000 + 10 + 5 + 50);
  assert.equal(ai.tokens.output, 500_000 + 50_000 + 20 + 5 + 60);
  assert.equal(ai.countRequests, 1);

  const rowsByChannel = new Map(ai.channels.map((item) => [item.channel, item]));
  const rowA = rowsByChannel.get('A 渠道');
  const rowB = rowsByChannel.get('B 渠道');
  const rowC = rowsByChannel.get('C 渠道');
  assert.ok(rowA && rowB && rowC);
  assert.equal(rowA.requests, 3);
  assert.equal(rowA.inputTokens, 1_100_000);
  assert.equal(rowA.outputTokens, 550_000);
  assert.equal(rowA.pricingConfigured, true);
  near(rowA.estimatedCost, 4.26 + 0.4);
  assert.equal(rowB.pricingConfigured, false);
  assert.equal(rowB.estimatedCost, null);
  assert.equal(rowC.pricingConfigured, true);
  assert.equal(rowC.estimatedCost, 0);
  near(ai.estimatedCost, 4.66);

  assert.equal(ai.unattributedRequests, 1);
  assert.ok(!ai.channels.some((item) => item.channelKey === ''));
  const accessUnattributed = ai.accessChannels.find((item) => item.channelKey === '');
  assert.ok(accessUnattributed, '访问日志渠道来源仍应包含未归属分组');
  assert.equal(accessUnattributed.channel, '未记录渠道');
  assert.equal(accessUnattributed.model, 'unattributed-model');
  assert.equal(accessUnattributed.requests, 1);
  assert.ok(!('estimatedCost' in accessUnattributed));
  assert.ok(!('pricingConfigured' in accessUnattributed));

  // 改价后历史窗口立即按当前价格重算，不做价格快照。
  db.prepare('UPDATE resources SET ai_price_input = 2 WHERE id = ?').run(a.id);
  const repriced = statsNow();
  const repricedA = repriced.ai.channels.find((item) => item.channel === 'A 渠道');
  near(repricedA.estimatedCost, 6.26 + 0.6);
  near(repriced.ai.estimatedCost, 6.86);
});

test('删除资源后历史行保留渠道名但费用未配置，total 只汇总已配置分组', () => {
  reset();

  const gone = createAiResource('pricing-gone', '已删除计费渠道', {
    enabled: true,
    inputPrice: '3',
    outputPrice: '3',
    cacheWritePrice: '3',
    cacheReadPrice: '3',
    multiplier: '2',
  });
  const free = createAiResource('pricing-free', '免费渠道', {
    enabled: true,
    inputPrice: '0',
    outputPrice: '0',
    cacheWritePrice: '0',
    cacheReadPrice: '0',
    multiplier: '1',
  });
  aiRow({
    index: 0,
    resourceId: gone.id,
    inputTokens: 1_000_000,
    detailExtra: { upstream_resource: '历史计费渠道' },
  });
  aiRow({ index: 1, resourceId: free.id, inputTokens: 1000 });

  near(statsNow().ai.estimatedCost, 6);
  db.prepare('DELETE FROM resources WHERE id = ?').run(gone.id);

  const ai = statsNow().ai;
  const historical = ai.channels.find((item) => item.channel === '历史计费渠道');
  assert.ok(historical, '删除资源后历史行仍应保留渠道名');
  assert.equal(historical.pricingConfigured, false);
  assert.equal(historical.estimatedCost, null);
  assert.equal(ai.estimatedCost, 0, '剩余免费分组让总费用为 0，而不是未配置');
  assert.equal(ai.unattributedRequests, 0);
});

test('极小金额保留原始精度，倍率 0 与全 0 免费都算已配置', () => {
  reset();

  const tiny = createAiResource('pricing-tiny', '极小金额', {
    enabled: true,
    inputPrice: '0.01',
    outputPrice: '0',
    cacheWritePrice: '0',
    cacheReadPrice: '0',
    multiplier: '1',
  });
  const zeroMultiplier = createAiResource('pricing-zero-multiplier', '倍率 0', {
    enabled: true,
    inputPrice: '1',
    outputPrice: '2',
    cacheWritePrice: '3',
    cacheReadPrice: '4',
    multiplier: '0',
  });
  aiRow({ index: 0, resourceId: tiny.id, inputTokens: 1 });
  aiRow({ index: 1, resourceId: zeroMultiplier.id, inputTokens: 1_000_000, outputTokens: 1_000_000 });

  const ai = statsNow().ai;
  const tinyRow = ai.channels.find((item) => item.channel === '极小金额');
  const zeroRow = ai.channels.find((item) => item.channel === '倍率 0');
  assert.equal(tinyRow.pricingConfigured, true);
  assert.ok(tinyRow.estimatedCost > 0);
  assert.equal(Math.round(tinyRow.estimatedCost * 100), 0);
  assert.equal(zeroRow.pricingConfigured, true);
  assert.equal(zeroRow.estimatedCost, 0);
  assert.equal(ai.estimatedCost, tinyRow.estimatedCost, '倍率 0 的分组按 0 计入合计');
});

test('总预估费用汇总全部已配置分组，不受前端 12 行展示截断影响', () => {
  reset();

  const bulk = createAiResource('pricing-bulk', '批量计费渠道', {
    enabled: true,
    inputPrice: '0.01',
    outputPrice: '0',
    cacheWritePrice: '0',
    cacheReadPrice: '0',
    multiplier: '1',
  });
  for (let index = 0; index < 14; index += 1) {
    aiRow({
      index,
      resourceId: bulk.id,
      model: `bulk-model-${index}`,
      inputTokens: 1_000_000,
    });
  }
  const ai = statsNow().ai;
  assert.equal(ai.channels.length, 14);
  for (const row of ai.channels) near(row.estimatedCost, 0.01);
  near(ai.estimatedCost, 0.14);
});

test('公开模型列表与网关信息不包含计费字段', async () => {
  const { listAiAggregateModels, gatewayModelList } = await import('../src/ai-gateway.js');
  const resource = createAiResource('pricing-public', '公开安全模型', {
    enabled: true,
    inputPrice: '9',
    outputPrice: '9',
    cacheWritePrice: '9',
    cacheReadPrice: '9',
    multiplier: '9',
  });
  const aggregate = {
    id: 999,
    slug: 'public-safe',
    name: '公开安全聚合',
    kind: 'ai',
    enabled: true,
    accessToken: 'test-token',
    config: { modelIds: [resource.id], strategy: 'first', failover: false },
  };
  const models = listAiAggregateModels(aggregate);
  const list = gatewayModelList(aggregate);
  for (const item of models) {
    assert.ok(!('pricing' in item));
    assert.ok(!('pricingConfigured' in item));
    assert.ok(!('estimatedCost' in item));
  }
  const text = JSON.stringify({ models, list });
  for (const marker of ['ai_price', 'inputPrice', 'cacheWritePrice', 'multiplier']) {
    assert.ok(!text.includes(marker), `公开模型信息不应包含 ${marker}`);
  }
});
