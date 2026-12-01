import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

/*
 * AI 消耗「聚合」维度明细的统计测试（2026-12-01）。
 * 沿 ai-channel-stats.test.js 基座：临时 DATA_DIR、关闭统计缓存、固定 NOW；
 * 数据前缀 agv-，不碰仓库 data/。口径依据：
 * - 01 §4.2 归一阶梯（id → slug → 历史名 → 未归属）与 §4.3 费用四态；
 * - 06-decision-aggregate-attribution.md：裁决 1（停用聚合的 404 行按 slug
 *   合并进该聚合 id 行）、裁决 2（查询不加 target_type 过滤）。
 */

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-agg-test-'));
process.env.DATA_DIR = dataDir;
process.env.SUB_DECK_STATS_CACHE = '0';

const { flushAccessLogs, getTrafficStats, recordAccessLog } = await import('../src/logs.js');
const { db } = await import('../src/db.js');

test.after(() => {
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const NOW = Date.parse('2026-12-01T12:00:00.000Z');
/* range='24h'、tz=0 时 windowStart(NOW) 的精确值，用于窗口边界用例。 */
const SINCE = '2026-11-30T13:00:00.000Z';

function reset() {
  flushAccessLogs();
  db.exec('DELETE FROM access_logs; DELETE FROM resources; DELETE FROM aggregates;');
}

function insertAggregate(slug, name, enabled = 1) {
  const at = new Date(NOW).toISOString();
  const result = db
    .prepare(
      `INSERT INTO aggregates
          (slug, name, kind, collection, config, rule_ids, rule_policies, options,
           access_token, enabled, hidden, revision, created_at, updated_at)
       VALUES (?, ?, 'ai', '', '{}', '[]', '{}', '{}', NULL, ?, 0, 1, ?, ?)`,
    )
    .run(slug, name, enabled, at, at);
  return Number(result.lastInsertRowid);
}

function insertAiResource(slug, name) {
  const at = new Date(NOW).toISOString();
  const result = db
    .prepare(
      `INSERT INTO resources (slug, name, kind, created_at, updated_at)
       VALUES (?, ?, 'ai_model', ?, ?)`,
    )
    .run(slug, name, at, at);
  return Number(result.lastInsertRowid);
}

function aiRow({
  index = 0,
  detail = {},
  targetId = null,
  targetName = '',
  slug = '',
  variant = '',
  method = 'POST',
  path: rowPath = '/cc/agv-agg-a/v1/messages',
  status = 200,
  inputTokens = 10,
  outputTokens = 20,
} = {}) {
  recordAccessLog({
    createdAt: new Date(NOW - 60_000 - index * 1000).toISOString(),
    kind: 'ai',
    targetType: 'aggregate',
    targetId,
    targetName,
    slug,
    variant,
    method,
    path: rowPath,
    status,
    bytes: 100,
    durationMs: 150,
    model: 'gpt-x',
    inputTokens,
    outputTokens,
    firstByteMs: 100,
    isStream: false,
    detail,
  });
}

function aggregatesOf(now = NOW) {
  flushAccessLogs();
  return getTrafficStats({ range: '24h', now, tzMinutes: 0 }).ai.aggregates;
}

function statsOf(now = NOW) {
  flushAccessLogs();
  return getTrafficStats({ range: '24h', now, tzMinutes: 0 });
}

/* 归一夹具：A 正常（含 slug 归属合并）、B 写行后删除、C 停用，含三种 404 形状。 */
function seedNormalizationRows() {
  reset();
  const a = insertAggregate('agv-agg-a', 'agv-聚合A');
  const b = insertAggregate('agv-agg-b', 'agv-旧B');
  const c = insertAggregate('agv-agg-c', 'agv-停用C', 0);

  aiRow({ index: 0, targetId: a, targetName: 'agv-聚合A', slug: 'agv-agg-a' });
  // 旧客户端/404 形状：只有 slug，按 §4.2(2) 合并进 id:<a> 行。
  aiRow({ index: 1, targetId: null, slug: 'agv-agg-a', targetName: 'agv-聚合A' });
  aiRow({ index: 2, targetId: b, targetName: 'agv-旧B', slug: 'agv-agg-b' });
  db.prepare('DELETE FROM aggregates WHERE id = ?').run(b);
  // target_id 指向已删除聚合但 slug 命中当前聚合 A：按 §4.2(2) 合并进 id:<a>。
  aiRow({ index: 3, targetId: b, slug: 'agv-agg-a', targetName: 'agv-聚合A' });
  // 停用聚合的 404 行：target_id 空、slug 命中 → 合并进 id:<c>（06-decision 裁决 1）。
  aiRow({
    index: 4,
    targetId: null,
    slug: 'agv-agg-c',
    status: 404,
    inputTokens: 0,
    outputTokens: 0,
  });
  // 聚合真不存在 / 路径未解析的 404 行：不进明细，只计数。
  aiRow({
    index: 5,
    targetId: null,
    slug: 'agv-no-such',
    status: 404,
    inputTokens: 0,
    outputTokens: 0,
  });
  aiRow({
    index: 6,
    targetId: null,
    slug: '',
    targetName: '',
    status: 404,
    inputTokens: 0,
    outputTokens: 0,
  });
  return { a, c };
}

test('聚合归一：ID/slug 合并、删除回退历史名、停用 404 合并、恒等式（AC-02）', () => {
  const { a, c } = seedNormalizationRows();
  const stats = statsOf();
  const aggregates = stats.ai.aggregates;
  const rowA = aggregates.find((item) => item.aggregateKey === `id:${a}`);
  assert.ok(rowA, '同一聚合的 id / slug 记录必须合并');
  assert.equal(rowA.aggregate, 'agv-聚合A');
  assert.equal(rowA.aggregateId, a);
  assert.equal(rowA.requests, 3);
  assert.equal(rowA.errors, 0);

  const rowC = aggregates.find((item) => item.aggregateKey === `id:${c}`);
  assert.ok(rowC, '停用聚合的 404 行按 slug 合并进该聚合行（06-decision 裁决 1）');
  assert.equal(rowC.requests, 1);
  assert.equal(rowC.errors, 1);
  assert.equal(rowC.totalTokens, 0);
  assert.equal(rowC.costStatus, 'none');

  const historical = aggregates.find((item) => item.aggregateKey === 'hist:agv-旧B');
  assert.ok(historical, '聚合删除后仍应保留历史名行');
  assert.equal(historical.aggregate, 'agv-旧B');
  assert.equal(historical.aggregateId, null);
  assert.equal(historical.requests, 1);

  assert.ok(!aggregates.some((item) => item.aggregateKey === ''), '未归属行不进入聚合明细');
  assert.equal(stats.ai.unattributedAggregateRequests, 2);
  // 恒等式（01 §4.4）：明细请求和 + 未归属数 = ai.requests（同探测排除口径）。
  const sum = aggregates.reduce((total, row) => total + row.requests, 0);
  assert.equal(sum + stats.ai.unattributedAggregateRequests, stats.ai.requests);
});

test('聚合改名后展示名跟随：窗口内新旧记录合为一行（AC-02）', () => {
  const { a } = seedNormalizationRows();
  assert.ok(aggregatesOf().find((item) => item.aggregateKey === `id:${a}`));
  db.prepare('UPDATE aggregates SET name = ? WHERE id = ?').run('agv-聚合A新名', a);
  const renamed = aggregatesOf().find((item) => item.aggregateKey === `id:${a}`);
  assert.equal(renamed.aggregate, 'agv-聚合A新名');
  assert.equal(renamed.requests, 3);
  assert.equal(renamed.aggregateId, a);
});

/* 四态夹具：known / partial / unknown / none 各一个聚合，费用形状逐行不同。 */
function seedCostStateRows() {
  reset();
  const ids = {
    known: insertAggregate('agv-cost-known', '费用完整聚合'),
    partial: insertAggregate('agv-cost-partial', '部分估算聚合'),
    unknown: insertAggregate('agv-cost-unknown', '费用未知聚合'),
    none: insertAggregate('agv-cost-none', '未计费聚合'),
  };
  const row = (index, key, detail, extra = {}) =>
    aiRow({ index, targetId: ids[key], slug: `agv-cost-${key}`, detail, ...extra });
  row(0, 'known', { cost: 0.5, cost_mode: 'usage' });
  row(1, 'known', { cost: 0.25 });
  row(2, 'partial', { cost: 0.25 });
  row(3, 'partial', { cost_unknown: 1 });
  row(4, 'unknown', { cost_unknown: 1 });
  row(5, 'unknown', { cost: 'abc' });
  row(6, 'unknown', {});
  row(7, 'none', { cost_unbilled: 1 });
  row(8, 'none', {}, { method: 'GET', path: '/cc/agv-cost-none/v1/models' });
  return ids;
}

test('聚合费用四态：known / partial / unknown / none 与计数字段（AC-03）', () => {
  const ids = seedCostStateRows();
  const rows = aggregatesOf();
  const byKey = (key) => rows.find((item) => item.aggregateKey === `id:${ids[key]}`);

  const knownRow = byKey('known');
  assert.equal(knownRow.costStatus, 'known');
  assert.equal(knownRow.estimatedCost, 0.75);
  assert.equal(knownRow.costPartial, false);
  assert.equal(knownRow.costEvaluatedRequests, 2);
  assert.equal(knownRow.costUnknownRequests, 0);

  const partialRow = byKey('partial');
  assert.equal(partialRow.costStatus, 'partial');
  assert.equal(partialRow.estimatedCost, 0.25);
  assert.equal(partialRow.costPartial, true);
  assert.equal(partialRow.costEvaluatedRequests, 1);
  assert.equal(partialRow.costUnknownRequests, 1);

  const unknownRow = byKey('unknown');
  assert.equal(unknownRow.costStatus, 'unknown');
  assert.equal(unknownRow.estimatedCost, null);
  assert.equal(unknownRow.costPartial, false);
  assert.equal(unknownRow.costEvaluatedRequests, 0);
  // unknown = invalid + unknown_key + no_key 三类合计。
  assert.equal(unknownRow.costUnknownRequests, 3);

  const noneRow = byKey('none');
  assert.equal(noneRow.costStatus, 'none');
  assert.equal(noneRow.estimatedCost, null);
  assert.equal(noneRow.costPartial, false);
  assert.equal(noneRow.costEvaluatedRequests, 0);
  assert.equal(noneRow.costUnknownRequests, 0);
});

test('改价不回算：修改资源价格后聚合行费用数字不变（AC-03）', () => {
  reset();
  const resource = insertAiResource('agv-price-res', '改价渠道');
  const agg = insertAggregate('agv-price-agg', '改价聚合');
  aiRow({
    index: 0,
    targetId: agg,
    slug: 'agv-price-agg',
    detail: { resource_id: resource, cost: 0.5 },
  });
  const before = aggregatesOf().find((item) => item.aggregateKey === `id:${agg}`);
  assert.equal(before.estimatedCost, 0.5);

  db.prepare(
    'UPDATE resources SET ai_pricing_configured = 1, ai_price_input = 999 WHERE id = ?',
  ).run(resource);
  const after = aggregatesOf().find((item) => item.aggregateKey === `id:${agg}`);
  assert.equal(after.estimatedCost, 0.5);
  assert.equal(after.costEvaluatedRequests, 1);
});

test('探测行排除：不计入聚合行任何数字，也不计入未归属数（AC-04）', () => {
  reset();
  const a = insertAggregate('agv-probe-agg', '探测聚合');
  aiRow({
    index: 0,
    targetId: a,
    targetName: '探测聚合',
    slug: 'agv-probe-agg',
    detail: { cost: 0.5 },
  });
  // 带完整归属的探测行（真实形状：/api/hello 探测会带 target_id）。
  aiRow({
    index: 1,
    targetId: a,
    targetName: '探测聚合',
    slug: 'agv-probe-agg',
    variant: '/api/hello',
    method: 'HEAD',
    path: '/cc/agv-probe-agg/api/hello',
    inputTokens: 0,
    outputTokens: 0,
    detail: {},
  });
  // 无法归属的探测行同样不进未归属计数。
  aiRow({
    index: 2,
    targetId: null,
    slug: 'agv-no-such',
    variant: '/api/hello',
    method: 'GET',
    path: '/cc/agv-no-such/api/hello',
    status: 404,
    inputTokens: 0,
    outputTokens: 0,
  });

  const stats = statsOf();
  const row = stats.ai.aggregates.find((item) => item.aggregateKey === `id:${a}`);
  assert.equal(row.requests, 1);
  assert.equal(row.estimatedCost, 0.5);
  assert.equal(stats.ai.unattributedAggregateRequests, 0);
  assert.equal(stats.ai.requests, 1);
});

/* 对账夹具：7 行全部聚合与渠道两侧可归属、无探测；费用覆盖 known/未知/未计费。 */
function seedParityRows() {
  reset();
  const resource = insertAiResource('agv-parity-res', '对账渠道');
  const agg = insertAggregate('agv-parity-agg', '对账聚合');
  const base = { targetId: agg, slug: 'agv-parity-agg', targetName: '对账聚合' };
  const row = (index, detail, extra = {}) =>
    aiRow({
      ...base,
      index,
      detail: { resource_id: resource, ...detail },
      inputTokens: 0,
      outputTokens: 0,
      ...extra,
    });
  // 行 0：openai 协议带缓存读（70+40+30 = 140）；行 1：anthropic 默认（50+10 = 60）。
  row(
    0,
    { protocol: 'openai', cost: 0.5, cache: { read_tokens: 30 } },
    { inputTokens: 100, outputTokens: 40 },
  );
  row(1, { cost: 0.25 }, { inputTokens: 50, outputTokens: 10 });
  row(2, { cost_unknown: 1 });
  row(3, { cost: 'abc' });
  row(4, {});
  row(5, { cost_unbilled: 1 });
  // 非计费行会被剥费用键，但 resource_id 保留：渠道侧同样可归属（对账前提）。
  row(6, {}, { method: 'GET', path: '/cc/agv-parity-agg/v1/models' });
  return agg;
}

test('数字一致性：聚合与渠道两侧对账、恒等式成立（AC-05）', () => {
  seedParityRows();
  const stats = statsOf();
  const aggregates = stats.ai.aggregates;
  assert.equal(aggregates.length, 1);
  const aggRow = aggregates[0];
  const channels = stats.ai.channels;
  assert.equal(channels.length, 1);

  const sum = (rows, field) => rows.reduce((total, row) => total + Number(row[field] ?? 0), 0);
  assert.equal(sum(aggregates, 'requests'), stats.ai.requests);
  assert.equal(sum(channels, 'requests'), stats.ai.requests);
  assert.equal(aggRow.requests, 7);
  assert.equal(aggRow.totalTokens, stats.ai.tokens.total);
  assert.equal(aggRow.totalTokens, 200);
  assert.equal(stats.ai.tokens.total, 200);
  assert.equal(aggRow.estimatedCost, 0.75);
  assert.equal(stats.ai.estimatedCost, 0.75);
  assert.equal(channels[0].estimatedCost, 0.75);
  assert.equal(aggRow.costEvaluatedRequests, channels[0].costEvaluatedRequests);
  assert.equal(aggRow.costEvaluatedRequests, 2);
  assert.equal(aggRow.costUnknownRequests, channels[0].costUnknownRequests);
  assert.equal(aggRow.costUnknownRequests, 3);
  assert.equal(stats.ai.unattributedAggregateRequests, 0);
  assert.equal(stats.ai.unattributedRequests, 0);
});

test('恒等式：含未归属与探测行时 sum(聚合.requests) + 未归属数 = ai.requests（AC-05）', () => {
  reset();
  const a = insertAggregate('agv-mix-agg', '混合聚合');
  aiRow({ index: 0, targetId: a, slug: 'agv-mix-agg', detail: { cost: 0.5 } });
  aiRow({
    index: 1,
    targetId: null,
    slug: 'agv-gone',
    status: 404,
    inputTokens: 0,
    outputTokens: 0,
  });
  aiRow({
    index: 2,
    targetId: null,
    slug: '',
    targetName: '',
    status: 404,
    inputTokens: 0,
    outputTokens: 0,
  });
  aiRow({
    index: 3,
    targetId: a,
    slug: 'agv-mix-agg',
    variant: '/api/hello',
    method: 'HEAD',
    path: '/cc/agv-mix-agg/api/hello',
    inputTokens: 0,
    outputTokens: 0,
  });

  const stats = statsOf();
  const sum = stats.ai.aggregates.reduce((total, row) => total + row.requests, 0);
  assert.equal(sum, 1);
  assert.equal(stats.ai.unattributedAggregateRequests, 2);
  assert.equal(sum + stats.ai.unattributedAggregateRequests, stats.ai.requests);
  assert.equal(stats.ai.requests, 3);
});

test('Token 合计口径：OpenAI 输入扣缓存读、count_tokens 只计请求、lastAt 取最近（AC-01）', () => {
  reset();
  const a = insertAggregate('agv-token-openai', 'OpenAI聚合');
  const b = insertAggregate('agv-token-anthropic', 'Anthropic聚合');
  // openai：input 100 含缓存命中 30 → 计费输入 70；70 + 20 + 30 + 5 = 125。
  aiRow({
    index: 1,
    targetId: a,
    slug: 'agv-token-openai',
    inputTokens: 100,
    outputTokens: 20,
    detail: { protocol: 'openai', cache: { read_tokens: 30, creation_tokens: 5 } },
  });
  // anthropic：input 不含缓存，100 + 20 + 30 + 5 = 155。
  aiRow({
    index: 2,
    targetId: b,
    slug: 'agv-token-anthropic',
    inputTokens: 100,
    outputTokens: 20,
    detail: { protocol: 'anthropic', cache: { read_tokens: 30, creation_tokens: 5 } },
  });
  // count_tokens：计入 requests 与 lastAt，不计入 token。
  aiRow({
    index: 0,
    targetId: a,
    slug: 'agv-token-openai',
    path: '/cc/agv-token-openai/v1/messages/count_tokens',
    inputTokens: 999,
    outputTokens: 999,
  });

  const rows = aggregatesOf();
  const openai = rows.find((item) => item.aggregateKey === `id:${a}`);
  assert.equal(openai.requests, 2);
  assert.equal(openai.totalTokens, 125);
  const anthropic = rows.find((item) => item.aggregateKey === `id:${b}`);
  assert.equal(anthropic.totalTokens, 155);
  assert.equal(openai.totalTokens + anthropic.totalTokens, statsOf().ai.tokens.total);
  // index 越小时间越晚；lastAt 取窗口内最近一次（count_tokens 行参与取 MAX）。
  assert.equal(openai.lastAt, new Date(NOW - 60_000).toISOString());
});

test('排序与不截断：requests 降序、并列按聚合名 zh-CN、超过 12 行全返回', () => {
  reset();
  const ids = [];
  for (let index = 0; index < 15; index += 1) {
    ids.push(insertAggregate(`agv-sort-${index}`, `agv排序${index}`));
  }
  for (let index = 0; index < 15; index += 1) {
    aiRow({ index, targetId: ids[index], slug: `agv-sort-${index}` });
    if (index < 3) {
      aiRow({ index: index + 100, targetId: ids[index], slug: `agv-sort-${index}` });
    }
  }

  const rows = aggregatesOf();
  assert.equal(rows.length, 15, '聚合行不截断');
  for (let index = 1; index < rows.length; index += 1) {
    assert.ok(rows[index - 1].requests >= rows[index].requests, '请求降序');
  }
  const tied = rows.filter((row) => row.requests === 1).map((row) => row.aggregate);
  const sorted = [...tied].sort((one, other) => one.localeCompare(other, 'zh-CN'));
  assert.deepStrictEqual(tied, sorted, '并列时按聚合名 zh-CN localeCompare');
});

test('窗口边界：since-1ms 不计入 requests / totalTokens / lastAt，恰 since 计入', () => {
  reset();
  const a = insertAggregate('agv-edge-agg', '边界聚合');
  recordAccessLog({
    createdAt: new Date(Date.parse(SINCE) - 1).toISOString(),
    kind: 'ai',
    targetType: 'aggregate',
    targetId: a,
    targetName: '边界聚合',
    slug: 'agv-edge-agg',
    method: 'POST',
    path: '/cc/agv-edge-agg/v1/messages',
    status: 200,
    inputTokens: 10,
    outputTokens: 5,
  });
  recordAccessLog({
    createdAt: SINCE,
    kind: 'ai',
    targetType: 'aggregate',
    targetId: a,
    targetName: '边界聚合',
    slug: 'agv-edge-agg',
    method: 'POST',
    path: '/cc/agv-edge-agg/v1/messages',
    status: 200,
    inputTokens: 7,
    outputTokens: 3,
  });

  const stats = statsOf();
  const row = stats.ai.aggregates.find((item) => item.aggregateKey === `id:${a}`);
  assert.equal(row.requests, 1);
  assert.equal(row.totalTokens, 10);
  assert.equal(row.lastAt, SINCE);
  assert.equal(stats.ai.requests, 1);
  assert.equal(stats.ai.tokens.total, 10);
});

test('detail 非 JSON 的历史行不抛错：归属照常、费用按 no_key 计未知（R-07）', () => {
  reset();
  const a = insertAggregate('agv-dirty-agg', '脏数据聚合');
  db.prepare(
    `INSERT INTO access_logs
        (created_at, kind, target_type, target_id, target_name, slug, variant,
         method, path, status, bytes, duration_ms, ip, user_agent, detail)
     VALUES (?, 'ai', 'aggregate', ?, '脏数据聚合', 'agv-dirty-agg', '',
             'POST', '/cc/agv-dirty-agg/v1/messages', 200, 100, 150, '', '', 'not-json')`,
  ).run(new Date(NOW - 60_000).toISOString(), a);

  const stats = statsOf();
  const row = stats.ai.aggregates.find((item) => item.aggregateKey === `id:${a}`);
  assert.ok(row, 'json_valid 守卫下脏 detail 行不阻断统计');
  assert.equal(row.requests, 1);
  assert.equal(row.costStatus, 'unknown');
  assert.equal(row.estimatedCost, null);
  assert.equal(row.costUnknownRequests, 1);
});

test('API shape：空库为零值、行字段与 01 §4.5 清单一致（AC-06）', () => {
  reset();
  const empty = statsOf();
  assert.deepStrictEqual(empty.ai.aggregates, []);
  assert.ok(Number.isInteger(empty.ai.unattributedAggregateRequests));
  assert.equal(empty.ai.unattributedAggregateRequests, 0);

  const a = insertAggregate('agv-shape-agg', '形状聚合');
  const resource = insertAiResource('agv-shape-res', '形状渠道');
  aiRow({
    index: 0,
    targetId: a,
    slug: 'agv-shape-agg',
    targetName: '形状聚合',
    inputTokens: 10,
    outputTokens: 20,
    detail: { resource_id: resource, cost: 0.5 },
  });
  const row = statsOf().ai.aggregates[0];
  assert.deepStrictEqual(Object.keys(row), [
    'aggregateKey',
    'aggregate',
    'aggregateId',
    'requests',
    'errors',
    'totalTokens',
    'estimatedCost',
    'costStatus',
    'costPartial',
    'costEvaluatedRequests',
    'costUnknownRequests',
    'lastAt',
  ]);
  assert.deepStrictEqual(row, {
    aggregateKey: `id:${a}`,
    aggregate: '形状聚合',
    aggregateId: a,
    requests: 1,
    errors: 0,
    totalTokens: 30,
    estimatedCost: 0.5,
    costStatus: 'known',
    costPartial: false,
    costEvaluatedRequests: 1,
    costUnknownRequests: 0,
    lastAt: new Date(NOW - 60_000).toISOString(),
  });
  // 只加不改：渠道明细与总费用字段仍在。
  assert.ok(Array.isArray(statsOf().ai.channels));
  assert.equal(statsOf().ai.unattributedRequests, 0);
});
