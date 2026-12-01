/*
 * AI-3 费用定格：统计读侧特征测试（纯 DB + getTrafficStats，不启服务）。
 *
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

function createUsageResource() {
  const normalized = normalizeResourceInput({
    name: 't3 定格渠道',
    slug: 't3-snap-usage',
    kind: 'ai_model',
    ai: {
      modelType: 'chat',
      endpoints: [{ type: 'openai', path: '/v1/chat/completions', method: 'POST' }],
      baseUrl: 'https://api.example.test',
      model: 't3-snap-model',
      auth: 'none',
      pricing: {
        enabled: true,
        mode: 'usage',
        inputPrice: '3',
        outputPrice: '15',
        cacheWritePrice: '3.75',
        cacheReadPrice: '0.3',
        requestPrice: '0.001',
        multiplier: '1.5',
      },
    },
  });
  assert.deepEqual(normalized.errors, []);
  return insertResource(normalized.value);
}

function insertSnapshotRow(resourceId, index, cost) {
  recordAccessLog({
    createdAt: new Date(NOW - (index + 1) * 60_000).toISOString(),
    kind: 'ai',
    targetType: 'ai',
    targetName: 't3 聚合',
    slug: AGG,
    method: 'POST',
    path: `/cc/${AGG}/v1/chat/completions`,
    status: 200,
    bytes: 200,
    durationMs: 120,
    model: 't3-client-model',
    inputTokens: 1000,
    outputTokens: 500,
    firstByteMs: 100,
    detail: { resource_id: resourceId, cost, cost_mode: 'usage' },
  });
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
  assert.ok(row, '定格分组必须出现在 ai.channels');
  return row;
}

test('AC1-1 改价不影响已定格费用（改动前红）', () => {
  reset();
  const resource = createUsageResource();
  const costs = [0.125, 0.25, 0.375];
  costs.forEach((cost, index) => insertSnapshotRow(resource.id, index, cost));
  const detailBefore = readDetailTexts();

  const first = statsAt();
  const firstChannel = channelOf(first, resource.id);
  assert.equal(firstChannel.estimatedCost, 0.75);
  assert.equal(firstChannel.legacyCostRequests, 0);
  assert.equal(firstChannel.costStatus, 'configured');
  assert.equal(firstChannel.costPartial, false);
  assert.equal(first.ai.estimatedCost, 0.75);
  assert.equal(first.ai.legacyCostRequests, 0);

  db.prepare('UPDATE resources SET ai_price_input = ?, ai_price_output = ? WHERE id = ?').run(
    999,
    999,
    resource.id,
  );

  const second = statsAt();
  const secondChannel = channelOf(second, resource.id);
  assert.equal(secondChannel.estimatedCost, 0.75);
  assert.equal(secondChannel.legacyCostRequests, 0);
  assert.equal(second.ai.estimatedCost, 0.75);
  assert.equal(second.ai.legacyCostRequests, 0);
  assert.deepEqual(readDetailTexts(), detailBefore);
});

/* ---------------- 其余统计读侧用例 ---------------- */

function createResource(slug, pricing, { modelType = 'chat', path = '/v1/chat/completions' } = {}) {
  const normalized = normalizeResourceInput({
    name: `t3 ${slug}`,
    slug,
    kind: 'ai_model',
    ai: {
      modelType,
      endpoints: [{ type: 'openai', path, method: 'POST' }],
      baseUrl: 'https://api.example.test',
      model: `${slug}-model`,
      auth: 'none',
      ...(pricing === undefined ? {} : { pricing }),
    },
  });
  assert.deepEqual(normalized.errors, []);
  return insertResource(normalized.value);
}

const USAGE_PRICING = {
  enabled: true,
  mode: 'usage',
  inputPrice: '1',
  outputPrice: '0',
  cacheWritePrice: '0',
  cacheReadPrice: '0',
  requestPrice: '0',
  multiplier: '1',
};

function insertRow({
  index = 0,
  model = 't3-client-model',
  path = `/cc/${AGG}/v1/chat/completions`,
  status = 200,
  method = 'POST',
  inputTokens = 0,
  outputTokens = 0,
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
    path,
    status,
    bytes: 200,
    durationMs: 120,
    model,
    inputTokens,
    outputTokens,
    firstByteMs: 100,
    detail,
  });
}

test('AC1-3 改表达式同理：定格行不变，新请求按新表达式', () => {
  reset();
  const resource = createResource('t3-expr-snap', {
    enabled: true,
    mode: 'expression',
    expression: 'tier("peak", fixed(0.02))',
  });
  const rows = [0.02, 0.02, 0.02];
  rows.forEach((cost, index) =>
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
  const firstChannel = channelOf(first, resource.id);
  assert.equal(firstChannel.estimatedCost, 0.06);
  assert.equal(firstChannel.legacyCostRequests, 0);

  db.prepare('UPDATE resources SET ai_billing_expression = ? WHERE id = ?').run(
    'tier("off-peak", fixed(0.05))',
    resource.id,
  );
  const second = statsAt();
  const secondChannel = channelOf(second, resource.id);
  assert.equal(secondChannel.estimatedCost, 0.06);
  assert.equal(secondChannel.legacyCostRequests, 0);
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

test('AC4-2 混合分组：定格 + 旧记录，旧记录不触发 partial', () => {
  reset();
  const resource = createResource('t3-mixed', USAGE_PRICING);
  [0.125, 0.25].forEach((cost, index) =>
    insertRow({
      resourceId: resource.id,
      index,
      inputTokens: 5_000_000,
      outputTokens: 0,
      detail: { resource_id: resource.id, cost, cost_mode: 'usage' },
    }),
  );
  [0, 1, 2].forEach((offset) =>
    insertRow({
      resourceId: resource.id,
      index: 10 + offset,
      inputTokens: 1_000_000,
      outputTokens: 0,
      detail: { resource_id: resource.id },
    }),
  );
  const stats = statsAt();
  const channel = channelOf(stats, resource.id);
  assert.equal(channel.estimatedCost, 3.375);
  assert.equal(channel.legacyCostRequests, 3);
  assert.equal(channel.costStatus, 'configured');
  assert.equal(channel.costPartial, false);
  assert.equal(stats.ai.estimatedCost, 3.375);
  assert.equal(stats.ai.legacyCostRequests, 3);
});

test('AC4-3 表达式上限只管旧记录', () => {
  reset();
  const previous = process.env.AI_EXPRESSION_MAX_REQUESTS;
  process.env.AI_EXPRESSION_MAX_REQUESTS = '10';
  try {
    const snapshot = createResource('t3-expr-known', {
      enabled: true,
      mode: 'expression',
      expression: 'fixed(0.125)',
    });
    const legacy = createResource('t3-expr-legacy', {
      enabled: true,
      mode: 'expression',
      expression: 'fixed(0.01)',
    });
    for (let index = 0; index < 11; index += 1) {
      insertRow({
        resourceId: snapshot.id,
        index,
        inputTokens: 10,
        outputTokens: 10,
        detail: { resource_id: snapshot.id, cost: 0.125, cost_mode: 'expression' },
      });
      insertRow({
        resourceId: legacy.id,
        index: 20 + index,
        inputTokens: 10,
        outputTokens: 10,
        detail: { resource_id: legacy.id },
      });
    }
    const stats = statsAt();
    const known = channelOf(stats, snapshot.id);
    assert.equal(known.costStatus, 'configured');
    assert.equal(known.estimatedCost, 1.375);
    assert.equal(known.costEvaluatedRequests, 11);
    const old = channelOf(stats, legacy.id);
    assert.equal(old.costStatus, 'partial');
    assert.equal(old.costEvaluatedRequests, 10);
    assert.equal(old.costTotalRequests, 11);
  } finally {
    if (previous === undefined) delete process.env.AI_EXPRESSION_MAX_REQUESTS;
    else process.env.AI_EXPRESSION_MAX_REQUESTS = previous;
  }
});

test('AC4-4 不回填：旧记录滚出窗口后标注消失、库内行不变', () => {
  reset();
  const resource = createResource('t3-window', USAGE_PRICING);
  [0.125, 0.25].forEach((cost, index) =>
    insertRow({
      resourceId: resource.id,
      index,
      createdAt: new Date(NOW - (index + 1) * 60_000).toISOString(),
      inputTokens: 1000,
      outputTokens: 0,
      detail: { resource_id: resource.id, cost, cost_mode: 'usage' },
    }),
  );
  [0, 1, 2].forEach((offset) =>
    insertRow({
      resourceId: resource.id,
      index: 10 + offset,
      createdAt: new Date(NOW - 10 * 24 * 3600_000 - offset * 60_000).toISOString(),
      inputTokens: 1_000_000,
      outputTokens: 0,
      detail: { resource_id: resource.id },
    }),
  );
  const before = readDetailTexts();
  const stats = statsAt('24h');
  const channel = channelOf(stats, resource.id);
  assert.equal(channel.estimatedCost, 0.375);
  assert.equal(channel.legacyCostRequests, 0);
  assert.equal(stats.ai.legacyCostRequests, 0);
  assert.deepEqual(readDetailTexts(), before);
});

test('AC5-1 对话行费用未知 → partial，文案全等', () => {
  reset();
  const resource = createResource('t3-unknown-partial', USAGE_PRICING);
  [0.125, 0.25].forEach((cost, index) =>
    insertRow({
      resourceId: resource.id,
      index,
      inputTokens: 1000,
      outputTokens: 0,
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
  assert.equal(channel.costMessage, '部分请求费用未知，实际费用可能更高');
  assert.equal(stats.ai.costPartial, true);
});

test('AC5-2 全部未知 → error，两例文案全等', () => {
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
  assert.equal(firstChannel.costMessage, '存在费用未知的请求，未计入总计');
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
  assert.equal(secondChannel.costMessage, '存在费用未知的请求，未计入总计');
  assert.equal(second.ai.costStatus, 'error');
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
  const beforeChannel = channelOf(before, resource.id);
  assert.equal(beforeChannel.costUnknownRequests, 2);
  assert.equal(before.ai.units.costUnknownRequests, 1);

  insertRow({
    resourceId: resource.id,
    index: 2,
    path: `/cc/${AGG}/v1/embeddings`,
    detail: { resource_id: resource.id, cost_unbilled: true },
  });
  const after = statsAt();
  const afterChannel = channelOf(after, resource.id);
  assert.equal(afterChannel.costUnknownRequests, 2);
  assert.equal(after.ai.units.costUnknownRequests, 1);
});

test('AC5-5 脏行兜底：同时存在 / 非法 cost / 半截 JSON 不抛错', () => {
  reset();
  const resource = createResource('t3-dirty', USAGE_PRICING);
  insertRow({
    resourceId: resource.id,
    index: 0,
    inputTokens: 1000,
    outputTokens: 0,
    detail: { resource_id: resource.id },
  });
  const baseline = statsAt();
  const baselineChannel = channelOf(baseline, resource.id);

  const dirtyDetails = [
    { resource_id: resource.id, cost_unknown: true, cost_unbilled: true },
    { resource_id: resource.id, cost: null, cost_mode: 'usage' },
    { resource_id: resource.id, cost: '0.5', cost_mode: 'usage' },
    { resource_id: resource.id, cost: true, cost_mode: 'usage' },
    { resource_id: resource.id, cost: -1, cost_mode: 'usage' },
    { resource_id: resource.id, cost: 1_000_000_000_001, cost_mode: 'usage' },
  ];
  dirtyDetails.forEach((detail, index) =>
    insertRow({
      resourceId: resource.id,
      index: 10 + index,
      inputTokens: 5_000_000,
      outputTokens: 0,
      detail,
    }),
  );
  const dirty = statsAt();
  const dirtyChannel = channelOf(dirty, resource.id);
  assert.equal(dirtyChannel.estimatedCost, baselineChannel.estimatedCost);
  assert.equal(dirtyChannel.legacyCostRequests, baselineChannel.legacyCostRequests);
  assert.equal(dirtyChannel.costUnknownRequests, 6);

  // 半截 JSON 与 detail={} 的同类行输出一致（现状）。
  const insertDetail = (detail) =>
    db
      .prepare(
        `INSERT INTO access_logs
          (created_at, kind, target_type, target_id, target_name, slug, variant,
           method, path, status, bytes, duration_ms, ip, user_agent, detail)
         VALUES (?, 'ai', 'ai', NULL, 't3', ?, '', 'POST', ?, 200, 1, 1, '', '', ?)`,
      )
      .run(new Date(NOW - 60_000).toISOString(), AGG, `/cc/${AGG}/v1/chat/completions`, detail);
  reset();
  insertDetail('{"a":1');
  const broken = statsAt();
  reset();
  insertDetail('{}');
  const empty = statsAt();
  assert.deepEqual(broken, empty);
});
