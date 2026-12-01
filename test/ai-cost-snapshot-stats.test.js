/*
 * AI-3 费用定格：统计读侧测试（纯 DB + getTrafficStats，不启服务）。
 *
 * 新契约（2026-12-01 需求变更）：统计只认访问日志里定格的费用，不回算旧记录。
 * 只 import base 上就存在的模块，保证同一文件能在改动前后都跑通（AC1-1 先红后绿）。
 * 临时 DATA_DIR、前缀 t3-、固定 NOW；不连生产、不真实外发。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-cost-snap-stats-'));
process.env.DATA_DIR = dataDir;
process.env.SUB_DECK_STATS_CACHE = '0';

const { db, insertResource } = await import('../src/db.js');
const { normalizeResourceInput } = await import('../src/resources.js');
const { flushAccessLogs, getTrafficStats, recordAccessLog } = await import('../src/logs.js');

const NOW = Date.parse('2026-12-01T03:30:00.000Z');
const AGG = 't3-snap-agg';
const UNKNOWN_MESSAGE = '存在费用未知的请求，未计入总计';
const PARTIAL_MESSAGE = '部分请求费用未知，实际费用可能更高';

test.after(() => {
  try {
    flushAccessLogs();
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function reset() {
  flushAccessLogs();
  db.exec('DELETE FROM access_logs; DELETE FROM resources;');
  db.exec("DELETE FROM sqlite_sequence WHERE name IN ('access_logs', 'resources');");
}

const USAGE_PRICING = {
  enabled: true,
  mode: 'usage',
  inputPrice: '3',
  outputPrice: '15',
  cacheWritePrice: '3.75',
  cacheReadPrice: '0.3',
  requestPrice: '0.001',
  multiplier: '1.5',
};

function createResource(
  slug,
  pricing,
  { modelType = 'chat', endpointType = 'openai', endpointPath = '/v1/chat/completions' } = {},
) {
  const normalized = normalizeResourceInput({
    name: `t3 ${slug}`,
    slug,
    kind: 'ai_model',
    ai: {
      modelType,
      endpoints: [{ type: endpointType, path: endpointPath, method: 'POST' }],
      baseUrl: 'https://api.example.test',
      model: `${slug}-model`,
      auth: 'none',
      ...(pricing === undefined ? {} : { pricing }),
    },
  });
  assert.deepEqual(normalized.errors, []);
  return insertResource(normalized.value);
}

function insertRow({
  index = 0,
  model = 't3-client-model',
  path: rowPath = `/cc/${AGG}/v1/chat/completions`,
  status = 200,
  method = 'POST',
  inputTokens = 0,
  outputTokens = 0,
  isStream = false,
  detail,
  createdAt,
}) {
  recordAccessLog({
    createdAt: createdAt ?? new Date(NOW - (index + 1) * 60_000).toISOString(),
    kind: 'ai',
    targetType: 'ai',
    targetName: 't3 聚合',
    slug: AGG,
    method,
    path: rowPath,
    status,
    bytes: 200,
    durationMs: 120,
    model,
    inputTokens,
    outputTokens,
    isStream,
    firstByteMs: 100,
    detail,
  });
}

/* 直写库：detail 可以是半截 JSON 或非法 JSON 字面量（recordAccessLog 只收对象）。 */
function insertRawDetail(detail, { path: rowPath = `/cc/${AGG}/v1/chat/completions` } = {}) {
  db.prepare(
    `INSERT INTO access_logs
      (created_at, kind, target_type, target_id, target_name, slug, variant,
       method, path, status, bytes, duration_ms, ip, user_agent, model, detail)
     VALUES (?, 'ai', 'ai', NULL, 't3 聚合', ?, '', 'POST', ?, 200, 1, 1, '', '',
             't3-client-model', ?)`,
  ).run(new Date(NOW - 60_000).toISOString(), AGG, rowPath, detail);
}

function readDetailTexts() {
  flushAccessLogs();
  return db
    .prepare("SELECT detail FROM access_logs WHERE kind = 'ai' ORDER BY id")
    .all()
    .map((row) => row.detail);
}

function statsAt(range = '30d') {
  return getTrafficStats({ range, now: NOW, tzMinutes: 0 });
}

function channelOf(stats, resourceId) {
  const row = stats.ai.channels.find((item) => item.channelKey === `id:${resourceId}`);
  assert.ok(row, `分组 id:${resourceId} 必须出现在 ai.channels`);
  return row;
}

function assertNoSnapshotField(value, label) {
  assert.equal('legacyCostRequests' in value, false, `${label} 不得返回 legacyCostRequests`);
  assert.equal(
    'holidayDataMissingYears' in value,
    false,
    `${label} 不得返回 holidayDataMissingYears`,
  );
}

/* ---------------- AC1：改价不影响已定格的费用 ---------------- */

function insertSnapshotRow(resourceId, index, cost) {
  insertRow({
    resourceId,
    index,
    inputTokens: 1000,
    outputTokens: 500,
    detail: { resource_id: resourceId, cost, cost_mode: 'usage' },
  });
}

test('AC1-1 改价不影响已定格费用（改动前红）', () => {
  reset();
  const resource = createResource('t3-snap-usage', USAGE_PRICING);
  [0.125, 0.25, 0.375].forEach((cost, index) => insertSnapshotRow(resource.id, index, cost));
  const detailBefore = readDetailTexts();

  const first = statsAt();
  const firstChannel = channelOf(first, resource.id);
  assert.equal(firstChannel.estimatedCost, 0.75);
  assert.equal(firstChannel.costStatus, 'configured');
  assert.equal(firstChannel.costPartial, false);
  assert.equal(firstChannel.costUnknownRequests, 0);
  assert.equal(firstChannel.costEvaluatedRequests, 3);
  assert.equal(firstChannel.costTotalRequests, 3);
  assert.equal(first.ai.estimatedCost, 0.75);
  assert.equal(first.ai.costStatus, 'configured');
  assertNoSnapshotField(firstChannel, '渠道行');
  assertNoSnapshotField(first.ai, 'ai 总计');

  db.prepare('UPDATE resources SET ai_price_input = ?, ai_price_output = ? WHERE id = ?').run(
    999,
    999,
    resource.id,
  );

  const second = statsAt();
  const secondChannel = channelOf(second, resource.id);
  assert.equal(secondChannel.estimatedCost, 0.75);
  assert.equal(secondChannel.costStatus, 'configured');
  assert.equal(secondChannel.costUnknownRequests, 0);
  assert.equal(secondChannel.costEvaluatedRequests, 3);
  assert.equal(secondChannel.costTotalRequests, 3);
  assert.equal(second.ai.estimatedCost, 0.75);
  assert.deepEqual(readDetailTexts(), detailBefore);
});

test('AC1-3 改表达式同理：定格行不变，新请求按新表达式', () => {
  reset();
  const resource = createResource('t3-expr-snap', {
    enabled: true,
    mode: 'expression',
    expression: 'tier("peak", fixed(0.02))',
  });
  [0.02, 0.02, 0.02].forEach((cost, index) =>
    insertRow({
      resourceId: resource.id,
      index,
      inputTokens: 1000,
      outputTokens: 500,
      detail: { resource_id: resource.id, cost, cost_mode: 'expression', cost_tier: 'peak' },
    }),
  );
  const before = readDetailTexts();
  const first = statsAt();
  assert.equal(channelOf(first, resource.id).estimatedCost, 0.06);
  assertNoSnapshotField(channelOf(first, resource.id), '表达式渠道行');

  db.prepare('UPDATE resources SET ai_billing_expression = ? WHERE id = ?').run(
    'tier("off-peak", fixed(0.05))',
    resource.id,
  );
  const second = statsAt();
  assert.equal(channelOf(second, resource.id).estimatedCost, 0.06);
  assert.deepEqual(readDetailTexts(), before);

  insertRow({
    resourceId: resource.id,
    index: 10,
    inputTokens: 1000,
    outputTokens: 500,
    detail: {
      resource_id: resource.id,
      cost: 0.05,
      cost_mode: 'expression',
      cost_tier: 'off-peak',
    },
  });
  const third = statsAt();
  assert.equal(channelOf(third, resource.id).estimatedCost, 0.11);
  const texts = readDetailTexts();
  assert.equal(JSON.parse(texts[3]).cost, 0.05);
  assert.equal(JSON.parse(texts[3]).cost_tier, 'off-peak');
});

/* ---------------- AC4：只认定格值、不兼容旧记录 ---------------- */

/* 按量渠道：2 条普通旧行 + 1 条带 cost_unknown 的非对话旧行，另加非计费反例。 */
function seedOldUsageRows(usage) {
  insertRow({
    resourceId: usage.id,
    index: 0,
    inputTokens: 1000,
    outputTokens: 500,
    detail: { resource_id: usage.id },
  });
  insertRow({
    resourceId: usage.id,
    index: 1,
    inputTokens: 1000,
    outputTokens: 500,
    detail: { resource_id: usage.id },
  });
  insertRow({
    resourceId: usage.id,
    index: 2,
    path: `/cc/${AGG}/v1/embeddings`,
    detail: { resource_id: usage.id, cost_unknown: true },
  });
  // 非计费行即使直写库带合法 cost 也不进入费用字段。
  insertRow({
    resourceId: usage.id,
    index: 3,
    status: 500,
    detail: { resource_id: usage.id, cost: 0.5, cost_mode: 'usage' },
  });
  insertRow({
    resourceId: usage.id,
    index: 4,
    path: `/cc/${AGG}/v1/messages/count_tokens`,
    detail: { resource_id: usage.id, cost: 0.5, cost_mode: 'usage' },
  });
  insertRow({ resourceId: usage.id, index: 5, status: 499, detail: { resource_id: usage.id } });
  insertRow({
    resourceId: usage.id,
    index: 6,
    isStream: true,
    detail: { resource_id: usage.id, stream_error: true },
  });
}

/* 其余渠道：按次 / 按单位 / 表达式 / 未计费。 */
function seedOldOtherRows({ perRequest, perUnit, expression, unbilled }) {
  insertRow({ resourceId: perRequest.id, index: 10, detail: { resource_id: perRequest.id } });
  insertRow({
    resourceId: perRequest.id,
    index: 11,
    path: `/cc/${AGG}/v1/embeddings`,
    detail: { resource_id: perRequest.id, cost_unknown: true },
  });
  insertRow({
    resourceId: perUnit.id,
    index: 20,
    path: `/cc/${AGG}/v1/embeddings`,
    detail: { resource_id: perUnit.id, units: { tokens: 1200 } },
  });
  insertRow({
    resourceId: perUnit.id,
    index: 21,
    path: `/cc/${AGG}/v1/embeddings`,
    detail: { resource_id: perUnit.id, cost_unknown: 1 },
  });
  insertRow({ resourceId: expression.id, index: 30, detail: { resource_id: expression.id } });
  insertRow({ resourceId: expression.id, index: 31, detail: { resource_id: expression.id } });
  insertRow({
    resourceId: unbilled.id,
    index: 40,
    detail: { resource_id: unbilled.id, cost_unbilled: true },
  });
}

function seedAllOldRows() {
  const usage = createResource('t3-old-usage', USAGE_PRICING);
  const perRequest = createResource('t3-old-perreq', {
    enabled: true,
    mode: 'per_request',
    requestPrice: '0.07',
  });
  const perUnit = createResource(
    't3-old-unit',
    { enabled: true, mode: 'per_unit', unit: 'tokens', unitSize: 1_000_000, unitPrice: 2 },
    { modelType: 'embedding', endpointType: 'embeddings', endpointPath: '/v1/embeddings' },
  );
  const expression = createResource('t3-old-expr', {
    enabled: true,
    mode: 'expression',
    expression: 'fixed(0.02)',
  });
  const unbilled = createResource('t3-old-unbilled');
  seedOldUsageRows(usage);
  seedOldOtherRows({ perRequest, perUnit, expression, unbilled });
  return { usage, perRequest, perUnit, expression, unbilled };
}

test('AC4-1 全旧/无键数据集不回算：四渠道按定格未知计', () => {
  reset();
  const ids = seedAllOldRows();
  const stats = statsAt();
  const expected = new Map([
    [ids.usage.id, 3],
    [ids.perRequest.id, 2],
    [ids.perUnit.id, 2],
    [ids.expression.id, 2],
  ]);
  for (const [resourceId, unknownCount] of expected) {
    const channel = channelOf(stats, resourceId);
    assert.equal(channel.estimatedCost, null, `id:${resourceId} 不得回算金额`);
    assert.equal(channel.costStatus, 'error');
    assert.equal(channel.costMessage, UNKNOWN_MESSAGE);
    assert.equal(channel.costUnknownRequests, unknownCount);
    assert.equal(channel.costEvaluatedRequests, 0);
    assert.equal(channel.costTotalRequests, unknownCount);
    assert.ok(!('missingYears' in channel));
  }
  const unbilled = channelOf(stats, ids.unbilled.id);
  assert.equal(unbilled.estimatedCost, null);
  assert.equal(unbilled.costStatus, 'unconfigured');
  assert.equal(unbilled.costUnknownRequests, 0);
  assert.equal(unbilled.costTotalRequests, 0);
  assert.equal(unbilled.costMessage, '');
  assert.equal(stats.ai.estimatedCost, null);
  assert.equal(stats.ai.costStatus, 'error');
  assert.equal(stats.ai.costPartial, true);
  assertNoSnapshotField(stats.ai, 'ai 总计');
  for (const channel of stats.ai.channels) assertNoSnapshotField(channel, '渠道行');
});

test('AC4-2 混合分组：定格行求和，无键行计未知、不回算', () => {
  reset();
  const resource = createResource('t3-mixed', USAGE_PRICING);
  [0.125, 0.25].forEach((cost, index) =>
    insertRow({
      resourceId: resource.id,
      index,
      inputTokens: 5_000_000,
      detail: { resource_id: resource.id, cost, cost_mode: 'usage' },
    }),
  );
  [0, 1, 2].forEach((offset) =>
    insertRow({
      resourceId: resource.id,
      index: 10 + offset,
      inputTokens: 5_000_000,
      detail: { resource_id: resource.id },
    }),
  );
  const stats = statsAt();
  const channel = channelOf(stats, resource.id);
  assert.equal(channel.estimatedCost, 0.375);
  assert.equal(channel.costStatus, 'partial');
  assert.equal(channel.costPartial, true);
  assert.equal(channel.costUnknownRequests, 3);
  assert.equal(channel.costEvaluatedRequests, 2);
  assert.equal(channel.costTotalRequests, 5);
  assert.equal(channel.costMessage, PARTIAL_MESSAGE);
  assert.equal(stats.ai.estimatedCost, 0.375);
  assert.equal(stats.ai.costPartial, true);
});

const EXPRESSION_ENV_NAMES = [
  'AI_EXPRESSION_MAX_REQUESTS',
  'AI_STATS_EXPRESSION_MAX_ROWS',
  'AI_BILLING_EXPRESSION_MAX_REQUESTS',
  'AI_EXPRESSION_TIME_BUDGET_MS',
  'AI_STATS_EXPRESSION_TIME_BUDGET_MS',
  'AI_BILLING_EXPRESSION_TIME_BUDGET_MS',
];

function seedExpressionEnvRows({ known, unknown }) {
  for (let index = 0; index < 11; index += 1) {
    insertRow({
      resourceId: known.id,
      index,
      inputTokens: 10,
      outputTokens: 10,
      detail: { resource_id: known.id, cost: 0.125, cost_mode: 'expression' },
    });
    insertRow({
      resourceId: unknown.id,
      index: 20 + index,
      inputTokens: 10,
      outputTokens: 10,
      detail: { resource_id: unknown.id },
    });
  }
}

function withAllExpressionEnv(run) {
  const previous = new Map(EXPRESSION_ENV_NAMES.map((name) => [name, process.env[name]]));
  try {
    for (const name of EXPRESSION_ENV_NAMES) process.env[name] = '1';
    run();
  } finally {
    for (const name of EXPRESSION_ENV_NAMES) {
      if (previous.get(name) === undefined) delete process.env[name];
      else process.env[name] = previous.get(name);
    }
  }
}

test('AC4-3 表达式渠道不再逐条求值；六个环境变量不再生效', () => {
  reset();
  const known = createResource('t3-expr-known', {
    enabled: true,
    mode: 'expression',
    expression: 'fixed(0.125)',
  });
  const unknown = createResource('t3-expr-unknown', {
    enabled: true,
    mode: 'expression',
    expression: 'fixed(0.01)',
  });
  seedExpressionEnvRows({ known, unknown });
  const before = statsAt();
  withAllExpressionEnv(() => assert.deepEqual(statsAt(), before));

  const knownChannel = channelOf(before, known.id);
  assert.equal(knownChannel.costStatus, 'configured');
  assert.equal(knownChannel.estimatedCost, 1.375);
  assert.equal(knownChannel.costEvaluatedRequests, 11);
  assert.equal(knownChannel.costUnknownRequests, 0);
  const unknownChannel = channelOf(before, unknown.id);
  assert.equal(unknownChannel.costStatus, 'error');
  assert.equal(unknownChannel.estimatedCost, null);
  assert.equal(unknownChannel.costUnknownRequests, 11);
  assert.equal(unknownChannel.costEvaluatedRequests, 0);
  assert.equal(unknownChannel.costTotalRequests, 11);
  assert.ok(!('missingYears' in unknownChannel));
  assert.equal('holidayDataMissingYears' in before.ai, false);
  assertNoSnapshotField(knownChannel, '表达式已定格渠道');
});

/* ---------------- AC5：费用未知照旧计入部分估算 ---------------- */

test('AC5-1 对话行未知 → partial，文案全等', () => {
  reset();
  const resource = createResource('t3-unknown-partial', USAGE_PRICING);
  [0.125, 0.25].forEach((cost, index) =>
    insertRow({
      resourceId: resource.id,
      index,
      inputTokens: 1000,
      detail: { resource_id: resource.id, cost, cost_mode: 'usage' },
    }),
  );
  insertRow({
    resourceId: resource.id,
    index: 5,
    detail: { resource_id: resource.id, cost_unknown: true },
  });
  const stats = statsAt();
  const channel = channelOf(stats, resource.id);
  assert.equal(channel.costStatus, 'partial');
  assert.equal(channel.costPartial, true);
  assert.equal(channel.estimatedCost, 0.375);
  assert.equal(channel.costUnknownRequests, 1);
  assert.equal(channel.costMessage, PARTIAL_MESSAGE);
  assert.equal(stats.ai.costPartial, true);
});

test('AC5-2 全部未知 → error（未配置与已配置各一例）；关闭计费仍有定格金额照常显示', () => {
  reset();
  const unconfigured = createResource('t3-unknown-unconfigured');
  insertRow({
    resourceId: unconfigured.id,
    index: 0,
    detail: { resource_id: unconfigured.id, cost_unknown: true },
  });
  const first = statsAt();
  const firstChannel = channelOf(first, unconfigured.id);
  assert.equal(firstChannel.costStatus, 'error');
  assert.equal(firstChannel.estimatedCost, null);
  assert.equal(firstChannel.costMessage, UNKNOWN_MESSAGE);
  assert.equal(first.ai.costStatus, 'error');

  reset();
  const configured = createResource('t3-unknown-configured', USAGE_PRICING);
  insertRow({
    resourceId: configured.id,
    index: 0,
    detail: { resource_id: configured.id, cost_unknown: true },
  });
  const second = statsAt();
  const secondChannel = channelOf(second, configured.id);
  assert.equal(secondChannel.costStatus, 'error');
  assert.equal(secondChannel.estimatedCost, null);
  assert.equal(secondChannel.costMessage, UNKNOWN_MESSAGE);
  assert.equal(second.ai.costStatus, 'error');

  reset();
  const closed = createResource('t3-billing-closed', { ...USAGE_PRICING, enabled: false });
  insertRow({
    resourceId: closed.id,
    index: 0,
    detail: { resource_id: closed.id, cost: 0.25, cost_mode: 'usage' },
  });
  const third = statsAt();
  const thirdChannel = channelOf(third, closed.id);
  assert.equal(thirdChannel.pricingConfigured, false);
  assert.equal(thirdChannel.costStatus, 'configured');
  assert.equal(thirdChannel.estimatedCost, 0.25);
  assert.equal(third.ai.estimatedCost, 0.25);
  assert.equal(third.ai.costStatus, 'configured');
});

test('AC5-3 units.costUnknownRequests 范围不变', () => {
  reset();
  const resource = createResource('t3-units-unknown', USAGE_PRICING);
  insertRow({
    resourceId: resource.id,
    index: 0,
    path: `/cc/${AGG}/v1/chat/completions`,
    detail: { resource_id: resource.id, cost_unknown: true },
  });
  insertRow({
    resourceId: resource.id,
    index: 1,
    path: `/cc/${AGG}/v1/embeddings`,
    detail: { resource_id: resource.id, cost_unknown: true },
  });
  const before = statsAt();
  assert.equal(channelOf(before, resource.id).costUnknownRequests, 2);
  assert.equal(before.ai.units.costUnknownRequests, 1);

  insertRow({
    resourceId: resource.id,
    index: 2,
    path: `/cc/${AGG}/v1/embeddings`,
    detail: { resource_id: resource.id, cost_unbilled: true },
  });
  const after = statsAt();
  assert.equal(channelOf(after, resource.id).costUnknownRequests, 2);
  assert.equal(after.ai.units.costUnknownRequests, 1);
});

test('AC5-4 无键行只按未知计一次；未计费行视同不存在', () => {
  reset();
  const resource = createResource('t3-unknown-once', USAGE_PRICING);
  const details = [
    { cost_unknown: true },
    { cost: '0.5', cost_mode: 'usage' },
    {},
    { cost_unbilled: true },
  ];
  details.forEach((extra, index) =>
    insertRow({ resourceId: resource.id, index, detail: { resource_id: resource.id, ...extra } }),
  );
  const channel = channelOf(statsAt(), resource.id);
  assert.equal(channel.costUnknownRequests, 3);
  assert.equal(channel.costEvaluatedRequests, 0);
  assert.equal(channel.costTotalRequests, 3);
  assert.equal(channel.estimatedCost, null);
  assert.equal(channel.costStatus, 'error');
});

test('AC5-5 脏行兜底：双键 / 非法 cost / 补集无键行只按未知计一次', () => {
  reset();
  const resource = createResource('t3-dirty', USAGE_PRICING);
  const dirtyDetails = [
    { cost_unknown: true, cost_unbilled: true },
    { cost: null, cost_mode: 'usage' },
    { cost: '0.5', cost_mode: 'usage' },
    { cost: true, cost_mode: 'usage' },
    { cost: -1, cost_mode: 'usage' },
    { cost: 1_000_000_000_001, cost_mode: 'usage' },
    { cost_mode: 'usage' },
    { cost_tier: 'peak' },
    { cost_unbilled: false },
  ];
  dirtyDetails.forEach((extra, index) =>
    insertRow({ resourceId: resource.id, index, detail: { resource_id: resource.id, ...extra } }),
  );
  const channel = channelOf(statsAt(), resource.id);
  assert.equal(channel.costUnknownRequests, dirtyDetails.length);
  assert.equal(channel.costEvaluatedRequests, 0);
  assert.equal(channel.costTotalRequests, dirtyDetails.length);
  assert.equal(channel.estimatedCost, null);
  assert.equal(channel.costStatus, 'error');
});

test('AC5-5(c) 半截 JSON：按量与表达式数据集都不抛错，与 detail={} 输出一致', () => {
  const seed = () => {
    reset();
    const usage = createResource('t3-broken-usage', USAGE_PRICING);
    const expression = createResource('t3-broken-expr', {
      enabled: true,
      mode: 'expression',
      expression: 'fixed(0.02)',
    });
    insertRow({
      resourceId: usage.id,
      index: 0,
      inputTokens: 1000,
      detail: { resource_id: usage.id, cost: 0.125, cost_mode: 'usage' },
    });
    insertRow({ resourceId: expression.id, index: 1, detail: { resource_id: expression.id } });
  };
  const variants = ['{"a":1', 'null', '[]', '123', ''];
  seed();
  insertRawDetail('{}');
  const empty = statsAt();
  for (const variant of variants) {
    seed();
    insertRawDetail(variant);
    const stats = statsAt();
    assert.deepEqual(stats, empty, `detail=${JSON.stringify(variant)}`);
    assert.equal(JSON.stringify(stats), JSON.stringify(empty), `字段顺序 ${variant}`);
  }
});

test('AC5-5(c) 单位渠道半截 JSON：不抛错，与 detail={} 的同类行输出一致', () => {
  const unitPath = `/cc/${AGG}/v1/embeddings`;
  const seed = () => {
    reset();
    const unit = createResource(
      't3-broken-unit',
      { enabled: true, mode: 'per_unit', unit: 'tokens', unitSize: 1_000_000, unitPrice: 2 },
      { modelType: 'embedding', endpointType: 'embeddings', endpointPath: '/v1/embeddings' },
    );
    insertRow({
      resourceId: unit.id,
      index: 0,
      path: unitPath,
      inputTokens: 1200,
      detail: { resource_id: unit.id, cost: 0.0024, cost_mode: 'per_unit' },
    });
  };
  const variants = ['{"a":1', 'null', '[]', '123', ''];
  seed();
  insertRawDetail('{}', { path: unitPath });
  const empty = statsAt();
  assert.equal(empty.ai.units.requests, 2, '资源行与直写行都进入单位计量');
  assert.equal(empty.ai.units.estimatedRequests, 0);
  assert.equal(empty.ai.units.costUnknownRequests, 0);
  for (const variant of variants) {
    seed();
    insertRawDetail(variant, { path: unitPath });
    const stats = statsAt();
    assert.deepEqual(stats, empty, `detail=${JSON.stringify(variant)}`);
    assert.equal(JSON.stringify(stats), JSON.stringify(empty), `字段顺序 ${variant}`);
  }
});
