import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-pricing-test-'));
process.env.DATA_DIR = dataDir;
// S6-Opt-3：既有统计用例在关闭缓存下运行（缓存开启路径由 traffic-stats-cache.test.js 覆盖）。
process.env.SUB_DECK_STATS_CACHE = '0';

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
  path: rowPath = '/cc/agg/v1/chat/completions',
  method = 'POST',
  status = 200,
  inputTokens = 0,
  outputTokens = 0,
  isStream = false,
  detailExtra = {},
  createdAt,
} = {}) {
  recordAccessLog({
    createdAt: createdAt || new Date(NOW - 60_000 - index * 1000).toISOString(),
    kind: 'ai',
    targetType: 'ai',
    targetName: '',
    method,
    path: rowPath,
    status,
    bytes: 100,
    durationMs: 150,
    model,
    inputTokens,
    outputTokens,
    firstByteMs: 100,
    isStream,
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
  assertPricingDefaultsNormalized();
  assertPricingValidAndMaximum();
  assertPricingDisabledAndBlank();
});

function assertPricingDefaultsNormalized() {
  reset();

  const defaults = normalizeResourceInput({
    name: '默认模型',
    slug: 'pricing-default',
    kind: 'ai_model',
    ai: aiInput(),
  });
  assert.deepEqual(defaults.errors, []);
  assert.deepEqual(defaults.value.ai.pricing, {
    mode: 'usage',
    expression: '',
    input: 0,
    output: 0,
    cacheWrite: 0,
    cacheRead: 0,
    request: 0,
    multiplier: 1,
    unit: 'tokens',
    unitSize: 1_000_000,
    unitPrice: 0,
    configured: false,
  });
}

function assertPricingValidAndMaximum() {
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
      requestPrice: '0.5000000',
      multiplier: '1.2000',
    }),
  });
  assert.deepEqual(valid.errors, []);
  assert.deepEqual(valid.value.ai.pricing, {
    mode: 'usage',
    expression: '',
    input: 2.5,
    output: 8,
    cacheWrite: 0,
    cacheRead: 0.000001,
    request: 0.5,
    multiplier: 1.2,
    unit: 'tokens',
    unitSize: 1_000_000,
    unitPrice: 0,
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
}

function assertPricingDisabledAndBlank() {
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
      mode: 'usage',
      expression: '',
      input: 3,
      output: 4,
      cacheWrite: 5,
      cacheRead: 6,
      request: 0,
      multiplier: 7,
      unit: 'tokens',
      unitSize: 1_000_000,
      unitPrice: 0,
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
    mode: 'usage',
    expression: '',
    input: 0,
    output: 0,
    cacheWrite: 0,
    cacheRead: 0,
    request: 0,
    multiplier: 1,
    unit: 'tokens',
    unitSize: 1_000_000,
    unitPrice: 0,
    configured: true,
  });
}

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
    ['requestPrice', '-0.1', '每次请求价格不能为负数'],
    ['requestPrice', '1e3', '每次请求价格不支持科学计数法'],
    ['requestPrice', '1,000', '每次请求价格请输入半角数字'],
    ['requestPrice', '0.1234567', '每次请求价格最多 6 位小数'],
    ['requestPrice', '1000000.1', '每次请求价格不能超过 1,000,000'],
    ['requestPrice', '１', '每次请求价格请输入半角数字'],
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

test('每次请求价格：别名、空白、边界与显式开关', () => {
  reset();

  const aliases = [
    ['requestPrice', '0.25'],
    ['request', '0.25'],
  ];
  for (const [field, value] of aliases) {
    const nested = normalizeAiModelConfig(aiInput({ enabled: true, [field]: value }));
    assert.deepEqual(nested.errors, [], `${field} 嵌套应合法`);
    assert.equal(nested.value.pricing.request, 0.25);
    assert.equal(nested.value.pricing.configured, true);

    const flat = normalizeAiModelConfig(
      aiInput(undefined, { enabled: true, [field]: value })
    );
    assert.deepEqual(flat.errors, [], `${field} 平铺应合法`);
    assert.equal(flat.value.pricing.request, 0.25);
  }

  const white = normalizeAiModelConfig(aiInput({ enabled: true, requestPrice: '  ' }));
  assert.deepEqual(white.errors, []);
  assert.equal(white.value.pricing.request, 0);

  const max = normalizeAiModelConfig(aiInput({ enabled: true, requestPrice: '1000000' }));
  assert.deepEqual(max.errors, []);
  assert.equal(max.value.pricing.request, 1_000_000);

  const sixDecimals = normalizeAiModelConfig(aiInput({ enabled: true, requestPrice: '0.123456' }));
  assert.deepEqual(sixDecimals.errors, []);
  assert.equal(sixDecimals.value.pricing.request, 0.123456);

  const leadingDot = normalizeAiModelConfig(aiInput({ enabled: true, requestPrice: '.5' }));
  assert.deepEqual(leadingDot.errors, []);
  assert.equal(leadingDot.value.pricing.request, 0.5);

  // 只填请求价格不会自动启用计费；开关仍需显式提交。
  const notEnabled = normalizeAiModelConfig(aiInput({ requestPrice: '2' }));
  assert.deepEqual(notEnabled.errors, []);
  assert.equal(notEnabled.value.pricing.request, 2);
  assert.equal(notEnabled.value.pricing.configured, false);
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
      requestPrice: '0.25',
      multiplier: '9',
    })
  ).value;
  assert.equal(existing.pricing.request, 0.25);
  existing.hasKey = false;

  const kept = normalizeAiModelConfig({ ...aiInput(), model: 'gpt-next' }, existing);
  assert.deepEqual(kept.errors, []);
  assert.equal(kept.value.pricing.input, 5);
  assert.equal(kept.value.pricing.cacheRead, 8);
  assert.equal(kept.value.pricing.request, 0.25, '未提交计费时请求价格保留');
  assert.equal(kept.value.pricing.configured, true);

  const partial = normalizeAiModelConfig(
    aiInput({ outputPrice: '9' }),
    existing
  );
  assert.deepEqual(partial.errors, []);
  assert.equal(partial.value.pricing.input, 5);
  assert.equal(partial.value.pricing.output, 9);
  assert.equal(partial.value.pricing.request, 0.25, '只提交部分字段时请求价格保留');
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
  const { created, read } = assertPricingPersistCreateRead();
  const changedRow = assertPricingPersistUpdateAndCopy(created, read);
  assertPricingPersistClearedAndLegacy(created, changedRow);
});

function assertPricingPersistCreateRead() {
  reset();

  const created = createAiResource('pricing-persist', '持久化模型', {
    enabled: true,
    inputPrice: '1.25',
    outputPrice: '2.5',
    cacheWritePrice: '0.125',
    cacheReadPrice: '0.0625',
    requestPrice: '0.75',
    multiplier: '3',
  });
  const read = findResourceById(created.id);
  assert.deepEqual(read.ai.pricing, {
    mode: 'usage',
    expression: '',
    input: 1.25,
    output: 2.5,
    cacheWrite: 0.125,
    cacheRead: 0.0625,
    request: 0.75,
    multiplier: 3,
    configured: true,
  });

  const listed = listResourceRows({ withContent: false })
    .map(rowToResource)
    .find((item) => item.id === created.id);
  assert.deepEqual(listed.ai.pricing, read.ai.pricing, '列表接口不能丢计费字段');
  return { created, read };
}

function assertPricingPersistUpdateAndCopy(created, read) {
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
          requestPrice: '1.5',
          multiplier: '2.5',
        },
      },
    },
    updated
  );
  assert.deepEqual(changed.errors, []);
  const changedRow = updateResource(created.id, changed.value);
  assert.deepEqual(changedRow.ai.pricing, {
    mode: 'usage',
    expression: '',
    input: 10,
    output: 20,
    cacheWrite: 30,
    cacheRead: 40,
    request: 1.5,
    multiplier: 2.5,
    configured: false,
  });

  const copy = insertResource({ ...changedRow, slug: 'pricing-persist-copy', name: '副本' });
  assert.deepEqual(copy.ai.pricing, changedRow.ai.pricing, '复制资源应复制计费配置');
  return changedRow;
}

function assertPricingPersistClearedAndLegacy(created, changedRow) {
  // 显式提交空白才把请求价格归零；未提交继续保留。
  const cleared = normalizeResourceInput(
    { name: '持久化模型改名', slug: 'pricing-persist', kind: 'ai_model', ai: { pricing: { requestPrice: '   ' } } },
    changedRow
  );
  assert.deepEqual(cleared.errors, []);
  const clearedRow = updateResource(created.id, cleared.value);
  assert.equal(clearedRow.ai.pricing.request, 0, '空白请求价格按 0');
  assert.equal(clearedRow.ai.pricing.input, 10, '其他未提交价格保留');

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
    mode: 'usage',
    expression: '',
    input: 0,
    output: 0,
    cacheWrite: 0,
    cacheRead: 0,
    request: 0,
    multiplier: 1,
    configured: false,
  });
}

test('按渠道与模型回算预估费用：四项价格、倍率、缓存、count_tokens 与未归属', () => {
  const a = seedPricingChannelRows();
  assertPricingChannelStats();
  assertPricingRepriceRecalculation(a);
});

function seedPricingChannelRows() {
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
  return a;
}

function assertPricingChannelStats() {
  const stats = statsNow();
  const ai = stats.ai;
  assert.equal(ai.requests, 6);
  assert.equal(ai.billableRequests, 5, '未归属的成功推理也计入总量，但缺少渠道不产生费用');
  assert.equal(ai.tokens.input, 1_000_000 + 100_000 + 10 + 5 + 50);
  assert.equal(ai.tokens.output, 500_000 + 50_000 + 20 + 5 + 60);
  assert.equal(ai.countRequests, 1);

  const rowsByChannel = new Map(ai.channels.map((item) => [item.channel, item]));
  const rowA = rowsByChannel.get('A 渠道');
  const rowB = rowsByChannel.get('B 渠道');
  const rowC = rowsByChannel.get('C 渠道');
  assert.ok(rowA && rowB && rowC);
  assert.equal(rowA.requests, 3);
  assert.equal(rowA.billableRequests, 2);
  assert.equal(rowA.inputTokens, 1_100_000);
  assert.equal(rowA.outputTokens, 550_000);
  assert.equal(rowA.pricingConfigured, true);
  // OpenAI/chat 路径：首条 input 1,000,000 含缓存读 300,000，计费输入按 700,000；
  // 加上第二条 100,000 = 800,000。token 费 = 0.8 + 1.1 + 0.1 + 0.03 = 2.03，×2 = 4.06。
  near(rowA.estimatedCost, 4.06);
  assert.equal(rowB.pricingConfigured, false);
  assert.equal(rowB.estimatedCost, null);
  assert.equal(rowB.billableRequests, 1);
  assert.equal(rowC.pricingConfigured, true);
  assert.equal(rowC.estimatedCost, 0);
  assert.equal(rowC.billableRequests, 1);
  near(ai.estimatedCost, 4.06);

  assert.equal(ai.unattributedRequests, 1);
  assert.ok(!ai.channels.some((item) => item.channelKey === ''));
  const accessUnattributed = ai.accessChannels.find((item) => item.channelKey === '');
  assert.ok(accessUnattributed, '访问日志渠道来源仍应包含未归属分组');
  assert.equal(accessUnattributed.channel, '未记录渠道');
  assert.equal(accessUnattributed.model, 'unattributed-model');
  assert.equal(accessUnattributed.requests, 1);
  assert.ok(!('estimatedCost' in accessUnattributed));
  assert.ok(!('pricingConfigured' in accessUnattributed));
}

function assertPricingRepriceRecalculation(a) {
  // 改价后历史窗口立即按当前价格重算，不做价格快照。
  db.prepare('UPDATE resources SET ai_price_input = 2 WHERE id = ?').run(a.id);
  const repriced = statsNow();
  const repricedA = repriced.ai.channels.find((item) => item.channel === 'A 渠道');
  near(repricedA.estimatedCost, 5.66);
  near(repriced.ai.estimatedCost, 5.66);
}

test('仅按请求计费：只计成功推理 POST，排除失败/499/0/流式中断/count_tokens/模型查询', () => {
  reset();

  const resource = createAiResource('pricing-request-only', '按请求渠道', {
    enabled: true,
    inputPrice: '0',
    outputPrice: '0',
    cacheWritePrice: '0',
    cacheReadPrice: '0',
    requestPrice: '0.5',
    multiplier: '2',
  });

  // 四个推理端点的成功 POST 各计 1 次（含流式）。
  aiRow({ index: 0, resourceId: resource.id, path: '/cc/agg/v1/messages' });
  aiRow({ index: 1, resourceId: resource.id, path: '/cc/agg/v1/chat/completions', isStream: true });
  aiRow({ index: 2, resourceId: resource.id, path: '/cc/agg/v1/responses' });
  aiRow({ index: 3, resourceId: resource.id, path: '/cc/agg/v1/responses/compact' });
  // 以下均不计费请求。
  aiRow({ index: 4, resourceId: resource.id, status: 500 });
  aiRow({ index: 5, resourceId: resource.id, status: 429 });
  aiRow({ index: 6, resourceId: resource.id, path: '/cc/agg/v1/messages/count_tokens' });
  aiRow({ index: 7, resourceId: resource.id, method: 'GET', path: '/cc/agg/v1/models' });
  aiRow({ index: 8, resourceId: resource.id, method: 'GET', path: '/cc/agg/v1/models/m' });
  aiRow({ index: 9, resourceId: resource.id, method: 'GET', path: '/cc/agg' });
  aiRow({ index: 10, resourceId: resource.id, status: 499 });
  aiRow({ index: 11, resourceId: resource.id, status: 0 });
  aiRow({
    index: 12,
    resourceId: resource.id,
    isStream: true,
    detailExtra: { stream_error: true },
  });
  aiRow({ index: 13, resourceId: resource.id, status: 302 });
  aiRow({ index: 14, resourceId: resource.id, method: 'OPTIONS' });
  aiRow({ index: 15, resourceId: resource.id, method: 'HEAD' });
  aiRow({ index: 16, resourceId: resource.id, path: '/cc/agg/v1/embeddings' });

  const ai = statsNow().ai;
  assert.equal(ai.requests, 17, '请求列仍包含全部 AI 请求');
  assert.equal(ai.billableRequests, 5, '非对话成功 POST（embeddings）也计入计费请求');
  assert.equal(ai.countRequests, 1, 'count_tokens 仍计入请求列');
  assert.equal(ai.channels.length, 1);
  const row = ai.channels[0];
  assert.equal(row.requests, 17);
  assert.equal(row.billableRequests, 5, '渠道行与总量复用同一口径');
  assert.equal(row.pricingConfigured, true);
  near(row.estimatedCost, 5 * 0.5 * 2);
  near(ai.estimatedCost, 5);
});

test('token 费用与请求费用叠加后再乘倍率，失败/流式中断只可能产生 token 费', () => {
  reset();

  const resource = createAiResource('pricing-request-mix', '叠加渠道', {
    enabled: true,
    inputPrice: '1',
    outputPrice: '0',
    cacheWritePrice: '0',
    cacheReadPrice: '0',
    requestPrice: '0.5',
    multiplier: '1.5',
  });

  aiRow({ index: 0, resourceId: resource.id, path: '/cc/agg/v1/messages', inputTokens: 1_000_000 });
  aiRow({ index: 1, resourceId: resource.id, path: '/cc/agg/v1/messages' });
  // 失败与流式中断不产生请求费，但已上报的 token 仍按 1.26 口径计入 token 费。
  aiRow({ index: 2, resourceId: resource.id, status: 500, inputTokens: 1_000_000 });
  aiRow({
    index: 3,
    resourceId: resource.id,
    isStream: true,
    inputTokens: 1_000_000,
    detailExtra: { stream_error: true },
  });

  const row = statsNow().ai.channels.find((item) => item.channel === '叠加渠道');
  assert.equal(row.requests, 4);
  assert.equal(row.billableRequests, 2);
  // token 费用 = 3,000,000 / 1,000,000 × 1 = 3；请求费用 = 2 × 0.5 = 1；
  // 合计 4 × 1.5 = 6。
  near(row.estimatedCost, (3 + 1) * 1.5);
  near(statsNow().ai.estimatedCost, 6);
});

test('未归属与已删除资源的计费请求计入总量但不产生请求费', () => {
  reset();

  const resource = createAiResource('pricing-request-gone', '请求费历史渠道', {
    enabled: true,
    requestPrice: '0.5',
    multiplier: '2',
  });
  aiRow({
    index: 0,
    resourceId: resource.id,
    path: '/cc/agg/v1/messages',
    detailExtra: { upstream_resource: '请求费历史渠道' },
  });
  aiRow({ index: 1, path: '/cc/agg/v1/messages', model: 'orphan-model' });

  let ai = statsNow().ai;
  assert.equal(ai.billableRequests, 2, '总量包含未归属成功请求');
  assert.equal(ai.unattributedRequests, 1, '未归属请求语义不变');
  near(ai.estimatedCost, 0.5 * 2);

  db.prepare('DELETE FROM resources WHERE id = ?').run(resource.id);
  ai = statsNow().ai;
  assert.equal(ai.billableRequests, 2);
  const historical = ai.channels.find((item) => item.channel === '请求费历史渠道');
  assert.ok(historical);
  assert.equal(historical.billableRequests, 1);
  assert.equal(historical.pricingConfigured, false);
  assert.equal(historical.estimatedCost, null);
  assert.equal(ai.estimatedCost, null, '没有可定价渠道时总费用为未配置');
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
    requestPrice: '0.5',
    multiplier: '0',
  });
  const free = createAiResource('pricing-all-zero', '全零免费', {
    enabled: true,
    inputPrice: '0',
    outputPrice: '0',
    cacheWritePrice: '0',
    cacheReadPrice: '0',
    requestPrice: '0',
    multiplier: '1',
  });
  aiRow({ index: 0, resourceId: tiny.id, inputTokens: 1 });
  aiRow({ index: 1, resourceId: zeroMultiplier.id, inputTokens: 1_000_000, outputTokens: 1_000_000 });
  aiRow({ index: 2, resourceId: free.id });

  const ai = statsNow().ai;
  const tinyRow = ai.channels.find((item) => item.channel === '极小金额');
  const zeroRow = ai.channels.find((item) => item.channel === '倍率 0');
  assert.equal(tinyRow.pricingConfigured, true);
  assert.ok(tinyRow.estimatedCost > 0);
  assert.equal(Math.round(tinyRow.estimatedCost * 100), 0);
  assert.equal(zeroRow.pricingConfigured, true);
  assert.equal(zeroRow.billableRequests, 1, '倍率 0 仍然统计计费请求');
  assert.equal(zeroRow.estimatedCost, 0, '倍率 0 时请求费也归零');
  const freeRow = ai.channels.find((item) => item.channel === '全零免费');
  assert.equal(freeRow.pricingConfigured, true);
  assert.equal(freeRow.estimatedCost, 0, '五项全 0 是免费，不是未配置');
  assert.equal(ai.estimatedCost, tinyRow.estimatedCost, '倍率 0 与免费分组按 0 计入合计');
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

test('计费方式与表达式：默认值、枚举校验、空表达式、未提交保留', () => {
  reset();
  const expressionMode = assertPricingModeNormalization();
  const base = assertPricingModeRetention(expressionMode);
  assertPricingModeClearDraft(base);
});

function assertPricingModeNormalization() {
  const create = (pricing) =>
    normalizeResourceInput(resourceInput('mode-normalize', pricing));
  const expressionMode = create({ enabled: true, mode: 'expression', expression: ' p * 2 ' });
  assert.deepEqual(expressionMode.errors, []);
  assert.equal(expressionMode.value.ai.pricing.mode, 'expression');
  assert.equal(expressionMode.value.ai.pricing.expression, 'p * 2', '表达式 trim 后保存');
  assert.equal(expressionMode.value.ai.pricing.configured, true);

  const invalidMode = create({ mode: 'foo' });
  assert.ok(
    invalidMode.errors.some((message) =>
      message.includes('usage / per_request / per_unit / expression')
    )
  );
  const invalidModeDetail = invalidMode.errorDetails.find(
    (item) => item.field === 'ai.pricing.mode'
  );
  assert.ok(invalidModeDetail, '非法 mode 必须带字段名');

  const emptyEnabled = create({ enabled: true, mode: 'expression', expression: '   ' });
  assert.ok(emptyEnabled.errors.some((message) => message.includes('必须填写表达式')));
  assert.equal(
    emptyEnabled.errorDetails.find((item) => item.field === 'ai.pricing.expression')?.field,
    'ai.pricing.expression'
  );

  const emptyDisabled = create({ enabled: false, mode: 'expression', expression: '' });
  assert.deepEqual(emptyDisabled.errors, []);
  assert.equal(emptyDisabled.value.ai.pricing.mode, 'expression');
  assert.equal(emptyDisabled.value.ai.pricing.expression, '');

  const badDraft = create({
    enabled: false,
    mode: 'usage',
    expression: 'p.toString()',
  });
  assert.ok(
    badDraft.errors.some((message) => message.includes('属性访问')),
    '非表达式模式、未启用计费时，非空坏表达式也必须校验'
  );
  return expressionMode;
}

function assertPricingModeRetention(expressionMode) {
  const base = expressionMode.value;
  const kept = normalizeResourceInput(
    {
      name: 'mode-normalize',
      slug: 'mode-normalize',
      kind: 'ai_model',
      ai: { model: 'next-model' },
    },
    base
  );
  assert.deepEqual(kept.errors, []);
  assert.equal(kept.value.ai.pricing.mode, 'expression', '未提交 mode 时保留');
  assert.equal(kept.value.ai.pricing.expression, 'p * 2', '未提交 expression 时保留');

  // configured=true + expression 模式不允许清空表达式。
  const clearedEnabled = normalizeResourceInput(
    {
      name: 'mode-normalize',
      slug: 'mode-normalize',
      kind: 'ai_model',
      ai: { pricing: { expression: '' } },
    },
    base
  );
  assert.ok(
    clearedEnabled.errors.some((message) => message.includes('必须填写表达式')),
    '启用表达式计费时显式清空应报错'
  );
  return base;
}

function assertPricingModeClearDraft(base) {
  // 关闭计费后允许清空表达式草稿，mode 仍保留。
  const disabledBase = normalizeResourceInput(
    {
      name: 'mode-normalize',
      slug: 'mode-normalize',
      kind: 'ai_model',
      ai: { pricing: { enabled: false } },
    },
    base
  ).value;
  const cleared = normalizeResourceInput(
    {
      name: 'mode-normalize',
      slug: 'mode-normalize',
      kind: 'ai_model',
      ai: { pricing: { expression: '' } },
    },
    disabledBase
  );
  assert.deepEqual(cleared.errors, []);
  assert.equal(cleared.value.ai.pricing.expression, '', '显式空串清空表达式');
  assert.equal(cleared.value.ai.pricing.mode, 'expression', '清空表达式不改变 mode');
}

test('按次模式：只按计费请求数 × 每次价，不乘倍率、不叠加 token 价', () => {
  reset();
  const resource = createAiResource('mode-per-request', '按次渠道', {
    enabled: true,
    mode: 'per_request',
    inputPrice: '100',
    outputPrice: '100',
    cacheWritePrice: '100',
    cacheReadPrice: '100',
    requestPrice: '0.5',
    multiplier: '2',
  });
  for (let index = 0; index < 4; index += 1) {
    aiRow({ index, resourceId: resource.id, path: '/cc/agg/v1/messages', inputTokens: 1_000_000 });
  }
  aiRow({ index: 4, resourceId: resource.id, status: 500 });
  aiRow({ index: 5, resourceId: resource.id, path: '/cc/agg/v1/messages/count_tokens' });

  const ai = statsNow().ai;
  const row = ai.channels.find((item) => item.channel === '按次渠道');
  assert.equal(row.billingMode, 'per_request');
  assert.equal(row.billableRequests, 4);
  assert.equal(row.estimatedCost, 2, '4 × 0.5，不乘倍率 2、不看 token 价');
  assert.equal(row.costStatus, 'configured');
  assert.equal(row.costPartial, false);
  assert.equal(row.costEvaluatedRequests, 4);
});

test('表达式模式：逐请求求和，不叠加 token/请求/倍率；缺失 usage 仍按 fixed 收费', () => {
  reset();
  const resource = createAiResource('mode-expression', '表达式渠道', {
    enabled: true,
    mode: 'expression',
    expression: 'fixed(0.01)',
    inputPrice: '100',
    outputPrice: '100',
    cacheWritePrice: '100',
    cacheReadPrice: '100',
    requestPrice: '50',
    multiplier: '3',
  });
  aiRow({ index: 0, resourceId: resource.id, inputTokens: 2_000_000, outputTokens: 2_000_000 });
  aiRow({ index: 1, resourceId: resource.id });
  aiRow({ index: 2, resourceId: resource.id, status: 500 });
  aiRow({ index: 3, resourceId: resource.id, path: '/cc/agg/v1/messages/count_tokens' });

  const ai = statsNow().ai;
  const row = ai.channels.find((item) => item.channel === '表达式渠道');
  assert.equal(row.billingMode, 'expression');
  assert.equal(row.billableRequests, 2);
  assert.equal(row.costStatus, 'configured');
  near(row.estimatedCost, 0.02, 1e-12);
  assert.equal(row.costEvaluatedRequests, 2);
  assert.equal(row.costTotalRequests, 2);
  assert.equal(row.expressionErrorRequests, 0);
  near(ai.estimatedCost, 0.02, 1e-12);
});

test('表达式模式按请求时间与用量求值：DeepSeek 峰谷、tier、缓存变量', () => {
  reset();
  const peak = [
    'weekday >= 1 && weekday <= 5 && !holiday',
    '? ((hour >= 9 && hour < 12) || (hour >= 14 && hour < 18))',
    '? tier("peak", p * 2 + c * 8 + cr * 0.04)',
    ': tier("offpeak", p * 1 + c * 4 + cr * 0.02)',
    ': tier("offpeak", p * 1 + c * 4 + cr * 0.02)',
  ].join(' ');
  const resource = createAiResource('mode-peak', '峰谷渠道', {
    enabled: true,
    mode: 'expression',
    expression: peak,
    multiplier: '99',
  });
  // 2026-11-05 是周四：UTC 01:00 = 北京 09:00 高峰；UTC 04:00 = 北京 12:00 闲时。
  const usage = { cache: { creation_tokens: 0, read_tokens: 200 } };
  aiRow({
    index: 0,
    resourceId: resource.id,
    path: '/cc/agg/v1/messages',
    inputTokens: 1000,
    outputTokens: 500,
    detailExtra: usage,
    createdAt: '2026-11-05T01:00:00.000Z',
  });
  aiRow({
    index: 1,
    resourceId: resource.id,
    path: '/cc/agg/v1/messages',
    inputTokens: 1000,
    outputTokens: 500,
    detailExtra: usage,
    createdAt: '2026-11-05T04:00:00.000Z',
  });

  const row = statsNow().ai.channels.find((item) => item.channel === '峰谷渠道');
  assert.equal(row.billingMode, 'expression');
  // 高峰 0.006008 + 闲时 0.003004，倍率 99 不参与。
  near(row.estimatedCost, 0.009012, 1e-12);
  assert.equal(row.costStatus, 'configured');
});

test('表达式运行期失败：失败条不计费、部分估算/全部失败/空表达式降级', () => {
  reset();
  const partial = createAiResource('mode-partial', '部分失败渠道', {
    enabled: true,
    mode: 'expression',
    expression: 'c == 0.000001 ? fixed(0.01) / 0 : fixed(0.02)',
  });
  // 保存样例没有 c=0.000001 的用量，因此能保存；真实 1 output token 请求运行期除零。
  aiRow({ index: 0, resourceId: partial.id, outputTokens: 1 });
  aiRow({ index: 1, resourceId: partial.id, outputTokens: 500 });

  let ai = statsNow().ai;
  let row = ai.channels.find((item) => item.channel === '部分失败渠道');
  assert.equal(row.costStatus, 'partial');
  assert.equal(row.costPartial, true);
  near(row.estimatedCost, 0.02, 1e-12);
  assert.equal(row.costEvaluatedRequests, 2);
  assert.equal(row.costTotalRequests, 2);
  assert.equal(row.expressionErrorRequests, 1);
  assert.match(row.costMessage, /部分估算/);
  assert.equal(ai.costStatus, 'partial');
  assert.equal(ai.costPartial, true);

  reset();
  const failed = createAiResource('mode-failed', '全部失败渠道', {
    enabled: true,
    mode: 'expression',
    expression: 'c == 0.000001 ? fixed(0.01) / 0 : fixed(0.02)',
  });
  aiRow({ index: 0, resourceId: failed.id, outputTokens: 1 });
  aiRow({ index: 1, resourceId: failed.id, outputTokens: 1 });
  ai = statsNow().ai;
  row = ai.channels.find((item) => item.channel === '全部失败渠道');
  assert.equal(row.costStatus, 'error');
  assert.equal(row.estimatedCost, null);
  assert.equal(row.expressionErrorRequests, 2);
  assert.equal(ai.costStatus, 'error');
  assert.equal(ai.estimatedCost, null);
  assert.ok(ai.costPartial);

  // DB 中表达式损坏（空）但 configured=true：全部失败，不 500、不回退按量。
  db.prepare(
    "UPDATE resources SET ai_billing_mode = 'expression', ai_billing_expression = '', ai_pricing_configured = 1 WHERE id = ?"
  ).run(failed.id);
  ai = statsNow().ai;
  row = ai.channels.find((item) => item.channel === '全部失败渠道');
  assert.equal(row.costStatus, 'error');
  assert.equal(row.estimatedCost, null);
  assert.match(row.costMessage, /表达式为空\/无效/);
});

test('表达式求值条数上限：已求值部分保留并标部分估算', () => {
  reset();
  const resource = createAiResource('mode-limit', '限额渠道', {
    enabled: true,
    mode: 'expression',
    expression: 'fixed(0.01)',
  });
  for (let index = 0; index < 3; index += 1) {
    aiRow({ index, resourceId: resource.id, outputTokens: 100 });
  }
  const previous = process.env.AI_EXPRESSION_MAX_REQUESTS;
  process.env.AI_EXPRESSION_MAX_REQUESTS = '2';
  try {
    const ai = statsNow().ai;
    const row = ai.channels.find((item) => item.channel === '限额渠道');
    assert.equal(row.costStatus, 'partial');
    assert.equal(row.costEvaluatedRequests, 2);
    assert.equal(row.costTotalRequests, 3);
    near(row.estimatedCost, 0.02, 1e-12);
    assert.equal(row.costPartial, true);
  } finally {
    if (previous === undefined) delete process.env.AI_EXPRESSION_MAX_REQUESTS;
    else process.env.AI_EXPRESSION_MAX_REQUESTS = previous;
  }
});

test('未知年份：表达式 normal 降级、费用照算，并汇总缺失年份', () => {
  reset();
  const resource = createAiResource('mode-missing-year', '缺失年份渠道', {
    enabled: true,
    mode: 'expression',
    expression: 'workday ? fixed(0.01) : fixed(0.02)',
  });
  aiRow({
    index: 0,
    resourceId: resource.id,
    path: '/cc/agg/v1/messages',
    createdAt: '2028-01-03T02:00:00.000Z',
  });
  flushAccessLogs();
  const stats = getTrafficStats({
    range: '24h',
    now: Date.parse('2028-01-03T12:00:00.000Z'),
    tzMinutes: 0,
  });
  const row = stats.ai.channels.find((item) => item.channel === '缺失年份渠道');
  assert.equal(row.costStatus, 'configured');
  near(row.estimatedCost, 0.01, 1e-12);
  assert.deepEqual(row.missingYears, [2028]);
  assert.deepEqual(stats.ai.holidayDataMissingYears, [2028]);
});

test('OpenAI/Responses 缓存修正：计费输入扣除缓存读且只计一次；Anthropic 不扣减', () => {
  assertOpenAiCacheBilling();
  assertAnthropicCacheBilling();
  assertCacheOverflowBilling();
});

function assertOpenAiCacheBilling() {
  reset();
  const openai = createAiResource('cache-openai', 'OpenAI 缓存渠道', {
    enabled: true,
    inputPrice: '3',
    outputPrice: '15',
    cacheWritePrice: '3.75',
    cacheReadPrice: '0.3',
    requestPrice: '0.01',
    multiplier: '1.2',
  });
  aiRow({
    index: 0,
    resourceId: openai.id,
    path: '/cc/agg/v1/chat/completions',
    inputTokens: 1_200_000,
    outputTokens: 500_000,
    detailExtra: {
      protocol: 'openai',
      cache: { creation_tokens: 100_000, read_tokens: 200_000 },
    },
  });
  const openaiAi = statsNow().ai;
  const openaiRow = openaiAi.channels.find((item) => item.channel === 'OpenAI 缓存渠道');
  assert.equal(openaiRow.billableInputTokens, 1_000_000);
  assert.equal(openaiRow.cacheReadTokens, 200_000);
  assert.equal(openaiRow.cacheWriteTokens, 100_000);
  // (1M×3 + 500k×15 + 200k×0.3 + 100k×3.75)/1e6 + 0.01 = 10.945；×1.2 = 13.134。
  near(openaiRow.estimatedCost, 13.134, 1e-9);
  assert.equal(openaiAi.tokens.input, 1_200_000, '原始输入仍保留');
  assert.equal(openaiAi.tokens.billableInput, 1_000_000);
}

function assertAnthropicCacheBilling() {
  reset();
  const anthropic = createAiResource('cache-anthropic', 'Anthropic 缓存渠道', {
    enabled: true,
    inputPrice: '3',
    outputPrice: '15',
    cacheWritePrice: '3.75',
    cacheReadPrice: '0.3',
    requestPrice: '0.01',
    multiplier: '1.2',
  });
  aiRow({
    index: 0,
    resourceId: anthropic.id,
    path: '/cc/agg/v1/messages',
    inputTokens: 1_200_000,
    outputTokens: 500_000,
    detailExtra: {
      protocol: 'anthropic',
      cache: { creation_tokens: 100_000, read_tokens: 200_000 },
    },
  });
  const anthropicRow = statsNow().ai.channels.find(
    (item) => item.channel === 'Anthropic 缓存渠道'
  );
  assert.equal(anthropicRow.billableInputTokens, 1_200_000, 'Anthropic 不扣缓存');
  // (1.2M×3 + 500k×15 + 200k×0.3 + 100k×3.75)/1e6 + 0.01 = 11.545；×1.2 = 13.854。
  near(anthropicRow.estimatedCost, 13.854, 1e-9);
}

function assertCacheOverflowBilling() {
  reset();
  const overflow = createAiResource('cache-overflow', '缓存超输入', {
    enabled: true,
    inputPrice: '1000000',
    cacheReadPrice: '1000000',
  });
  aiRow({
    index: 0,
    resourceId: overflow.id,
    path: '/cc/agg/v1/responses',
    inputTokens: 100,
    detailExtra: { cache: { read_tokens: 200 } },
  });
  const overflowRow = statsNow().ai.channels.find((item) => item.channel === '缓存超输入');
  assert.equal(overflowRow.billableInputTokens, 0, '缓存读 > 输入时未命中输入按 0');
  // 200 缓存读取 tokens × ¥1,000,000 / 百万 = ¥200；未命中输入 0。
  near(overflowRow.estimatedCost, 200, 1e-12, '缓存读取仍按上报值计一次');
}

test('未知计费方式读取按 usage 并标记 modeUnknown', () => {
  reset();
  const resource = createAiResource('mode-unknown', '未知模式渠道', {
    enabled: true,
    inputPrice: '1',
  });
  db.prepare("UPDATE resources SET ai_billing_mode = 'foo' WHERE id = ?").run(resource.id);
  const read = findResourceById(resource.id);
  assert.equal(read.ai.pricing.mode, 'usage');
  assert.equal(read.ai.pricing.modeUnknown, true);

  aiRow({ index: 0, resourceId: resource.id, inputTokens: 1_000_000 });
  const row = statsNow().ai.channels.find((item) => item.channel === '未知模式渠道');
  assert.equal(row.billingMode, 'usage');
  near(row.estimatedCost, 1);
});

test('公开模型列表与网关信息不包含计费字段', async () => {
  const { listAiAggregateModels, gatewayModelList } = await import('../src/modules/ai-gateway/service.js');
  const resource = createAiResource('pricing-public', '公开安全模型', {
    enabled: true,
    inputPrice: '9',
    outputPrice: '9',
    cacheWritePrice: '9',
    cacheReadPrice: '9',
    requestPrice: '0.75',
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
  for (const marker of [
    'ai_price', 'inputPrice', 'cacheWritePrice', 'requestPrice', 'billableRequests',
    'estimatedCost', 'multiplier',
  ]) {
    assert.ok(!text.includes(marker), `公开模型信息不应包含 ${marker}`);
  }
});
