/*
 * AI-2-1 特征测试：/api/hello 连接预热探测行只留在访问日志，不进任何统计数字。
 *
 * 方法：同一份正常行夹具生成两份数据（只含正常行 / 正常行 + 探测行），
 * 对流量统计 9 个查询（总览、趋势、按类型、热门目标、按变体；AI 总计、
 * 渠道 + 模型明细、按模型、趋势）与「客户端接入」3 个查询（7 天 / 30 天）
 * 逐项比较；探测行必须不影响任何结果。
 *
 * 本文件在改动前应失败（探测行被计入），改动后通过。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-probe-stats-'));
process.env.DATA_DIR = dataDir;
process.env.SUB_DECK_STATS_CACHE = '0';
process.env.AI_EXPRESSION_TIME_BUDGET_MS = '600000';

const { db } = await import('../src/db.js');
const { getTrafficStats, listAccessLogs } = await import('../src/logs.js');
const { getClientStatus } = await import('../src/modules/clients/client-guide.js');
const { toolGetRecentIssues } = await import('../src/modules/ai-tools/tools/system.js');

const NOW = Date.parse('2026-11-30T12:00:00.000Z');
const HOUR = 3_600_000;
const at = (hoursAgo) => new Date(NOW - hoursAgo * HOUR).toISOString();

const CLAUDE_UA = 'claude-code/2.0 probe-stats-agent';
const MIHOMO_UA = 'clash-verge/2.0 probe-stats-agent';
const PROBE_ONLY_UA = 'probe-only-agent/1.0';

const PROBE_PATH = '/cc/demo-ai/api/hello';

test.after(() => {
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function reset() {
  db.exec('DELETE FROM access_logs');
}

function insertRow({
  createdAt,
  kind,
  targetType = 'aggregate',
  targetId = 1,
  targetName = '',
  slug = '',
  variant = '',
  method = 'GET',
  rowPath = '',
  status = 200,
  bytes = 0,
  durationMs = 10,
  ua = '',
  model = '',
  inputTokens = 0,
  outputTokens = 0,
  detail = '{}',
}) {
  db.prepare(
    `INSERT INTO access_logs
      (created_at, kind, target_type, target_id, target_name, slug, variant, method, path,
       status, bytes, duration_ms, ip, user_agent, model, input_tokens, output_tokens, detail)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    createdAt,
    kind,
    targetType,
    targetId,
    targetName,
    slug,
    variant,
    method,
    rowPath,
    status,
    bytes,
    durationMs,
    '203.0.113.1',
    ua,
    model,
    inputTokens,
    outputTokens,
    detail,
  );
}

/* 非 AI 正常行：订阅、规则（含失败），以及一条 variant 恰为 /api/hello 的规则行（反向对照）。 */
function seedNonAiRows() {
  insertRow({
    createdAt: at(1),
    kind: 'subscription',
    targetName: 'Demo Sub',
    targetId: 1,
    slug: 'demo-sub',
    rowPath: '/sub/demo-sub',
    status: 200,
    bytes: 100,
    ua: MIHOMO_UA,
  });
  insertRow({
    createdAt: at(1),
    kind: 'rules',
    targetName: 'Demo Rules',
    targetId: 2,
    slug: 'demo-rules',
    rowPath: '/rules/proxy/demo-rules.list',
    status: 404,
    bytes: 50,
    ua: MIHOMO_UA,
  });
  // 非 AI 行即使 variant 是 /api/hello 也必须照常计入（排除条件限定 kind = 'ai'）。
  insertRow({
    createdAt: at(1),
    kind: 'rules',
    targetName: 'Demo Rules',
    targetId: 3,
    slug: 'demo-rules',
    variant: '/api/hello',
    rowPath: '/rules/proxy/demo-rules.list',
    status: 200,
    bytes: 10,
    ua: MIHOMO_UA,
  });
  insertRow({
    createdAt: at(72),
    kind: 'tvbox',
    targetName: 'Demo TVBox',
    targetId: 4,
    slug: 'demo-tvbox',
    rowPath: '/tvbox/demo-tvbox.json',
    status: 200,
    bytes: 200,
    ua: MIHOMO_UA,
  });
}

/* AI 正常行：成功对话与 count_tokens（token 不计入总量，调用数照常计入）。 */
function seedAiCountedRows() {
  insertRow({
    createdAt: at(2),
    kind: 'ai',
    targetName: 'Demo AI',
    targetId: 5,
    slug: 'demo-ai',
    variant: '/v1/messages',
    method: 'POST',
    rowPath: '/cc/demo-ai/v1/messages',
    status: 200,
    bytes: 300,
    ua: CLAUDE_UA,
    model: 'gpt-x',
    inputTokens: 10,
    outputTokens: 5,
    detail: '{"request_id":"r1"}',
  });
  insertRow({
    createdAt: at(1),
    kind: 'ai',
    targetName: 'Demo AI',
    targetId: 5,
    slug: 'demo-ai',
    variant: '/v1/messages/count_tokens',
    method: 'POST',
    rowPath: '/cc/demo-ai/v1/messages/count_tokens',
    status: 200,
    bytes: 100,
    ua: CLAUDE_UA,
    model: 'gpt-x',
    inputTokens: 999,
    outputTokens: 999,
  });
}

/* AI 边界行：失败对话与 30 天窗口内的旧记录。 */
function seedAiBoundaryRows() {
  insertRow({
    createdAt: at(72),
    kind: 'ai',
    targetName: 'Demo AI',
    targetId: 5,
    slug: 'demo-ai',
    variant: '/v1/messages',
    method: 'POST',
    rowPath: '/cc/demo-ai/v1/messages',
    status: 500,
    bytes: 0,
    ua: CLAUDE_UA,
    model: 'gpt-y',
    inputTokens: 7,
    outputTokens: 3,
  });
  insertRow({
    createdAt: at(480),
    kind: 'ai',
    targetName: 'Demo AI',
    targetId: 5,
    slug: 'demo-ai',
    variant: '/v1/messages',
    method: 'POST',
    rowPath: '/cc/demo-ai/v1/messages',
    status: 200,
    bytes: 120,
    ua: CLAUDE_UA,
    model: 'gpt-x',
    inputTokens: 5,
    outputTokens: 5,
  });
}

/* 正常行全集。 */
function seedNormalRows() {
  seedNonAiRows();
  seedAiCountedRows();
  seedAiBoundaryRows();
}

/* 探测行：401 与 200、HEAD 与 GET，时间分布与正常行相同。 */
function seedProbeRows() {
  insertRow({
    createdAt: at(1),
    kind: 'ai',
    targetName: 'Demo AI',
    targetId: 5,
    slug: 'demo-ai',
    variant: '/api/hello',
    method: 'HEAD',
    rowPath: PROBE_PATH,
    status: 401,
    ua: CLAUDE_UA,
  });
  insertRow({
    createdAt: at(72),
    kind: 'ai',
    targetName: 'Demo AI',
    targetId: 5,
    slug: 'demo-ai',
    variant: '/api/hello',
    method: 'GET',
    rowPath: PROBE_PATH,
    status: 200,
    ua: CLAUDE_UA,
  });
  insertRow({
    createdAt: at(480),
    kind: 'ai',
    targetName: 'Demo AI',
    targetId: 5,
    slug: 'demo-ai',
    variant: '/api/hello',
    method: 'HEAD',
    rowPath: PROBE_PATH,
    status: 401,
    ua: CLAUDE_UA,
  });
  insertRow({
    createdAt: at(480),
    kind: 'ai',
    targetName: 'Demo AI',
    targetId: 5,
    slug: 'demo-ai',
    variant: '/api/hello',
    method: 'GET',
    rowPath: PROBE_PATH,
    status: 200,
    ua: PROBE_ONLY_UA,
  });
}

function stats(range) {
  return getTrafficStats({ range, now: NOW, tzMinutes: 0 });
}

function clientStatus(t, days) {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  try {
    const result = getClientStatus({ days });
    delete result.updatedAt;
    return result;
  } finally {
    t.mock.timers.reset();
  }
}

function snapshot(t) {
  return {
    stats24h: stats('24h'),
    stats7d: stats('7d'),
    stats30d: stats('30d'),
    client7d: clientStatus(t, 7),
    client30d: clientStatus(t, 30),
  };
}

function byKey(rows, keyOf) {
  return [...rows].sort((a, b) => keyOf(a).localeCompare(keyOf(b)));
}

test('AC-05：含探测行与只含正常行的统计逐项相等', (t) => {
  reset();
  seedNormalRows();
  const clean = snapshot(t);
  seedProbeRows();
  const withProbe = snapshot(t);
  assert.deepStrictEqual(withProbe, clean, '探测行不得改变任何统计结果');
});

function assertTrafficTotals(stats24) {
  assert.deepStrictEqual(stats24.totals, {
    requests: 5,
    bytes: 560,
    errors: 1,
    targets: 4,
    aiRequests: 2,
  });
  assert.deepStrictEqual(
    byKey(stats24.kinds, (row) => row.kind),
    [
      { kind: 'ai', requests: 2, bytes: 400, errors: 0 },
      { kind: 'rules', requests: 2, bytes: 60, errors: 1 },
      { kind: 'subscription', requests: 1, bytes: 100, errors: 0 },
    ],
  );
  assert.deepStrictEqual(
    byKey(stats24.variants, (row) => `${row.kind}|${row.variant}`),
    [
      { kind: 'ai', variant: '/v1/messages', requests: 1, bytes: 300 },
      { kind: 'ai', variant: '/v1/messages/count_tokens', requests: 1, bytes: 100 },
      { kind: 'rules', variant: '', requests: 1, bytes: 50 },
      { kind: 'rules', variant: '/api/hello', requests: 1, bytes: 10 },
      { kind: 'subscription', variant: '', requests: 1, bytes: 100 },
    ],
  );
}

function assertAiTotals(stats24) {
  assert.equal(stats24.ai.requests, 2);
  assert.equal(stats24.ai.errors, 0);
  assert.equal(stats24.ai.billableRequests, 1);
  assert.equal(stats24.ai.countRequests, 1, 'count_tokens 仍计入调用数');
  assert.equal(stats24.ai.tokens.input, 10, 'count_tokens 的 token 不计入总量');
  assert.equal(stats24.ai.tokens.output, 5);
  assert.equal(stats24.ai.tokens.total, 15);
}

function assertSeriesBuckets(stats24) {
  const bucket = stats24.series.find((row) => row.bucket === '2026-11-30T11');
  assert.deepStrictEqual(bucket, {
    bucket: '2026-11-30T11',
    label: '11:00',
    requests: 4,
    bytes: 260,
    errors: 1,
  });
  const earlier = stats24.series.find((row) => row.bucket === '2026-11-30T10');
  assert.deepStrictEqual(earlier, {
    bucket: '2026-11-30T10',
    label: '10:00',
    requests: 1,
    bytes: 300,
    errors: 0,
  });
}

test('AC-05：正常行的数字与夹具手算一致（24 小时窗口）', () => {
  reset();
  seedNormalRows();
  const stats24 = stats('24h');
  assertTrafficTotals(stats24);
  assertAiTotals(stats24);
  assertSeriesBuckets(stats24);
});

test('AC-05：只有探测行时统计为 0 或空列表', () => {
  reset();
  seedProbeRows();
  const stats24 = stats('24h');
  assert.deepStrictEqual(stats24.totals, {
    requests: 0,
    bytes: 0,
    errors: 0,
    targets: 0,
    aiRequests: 0,
  });
  assert.equal(stats24.ai.requests, 0);
  assert.equal(stats24.ai.errors, 0);
  assert.equal(stats24.ai.tokens.total, 0);
  assert.deepEqual(stats24.kinds, []);
  assert.deepEqual(stats24.variants, []);
  assert.deepEqual(stats24.ai.models, []);
  assert.deepEqual(stats24.ai.channels, []);
  assert.ok(stats24.series.every((row) => row.requests === 0 && row.errors === 0));
  assert.ok(stats24.ai.series.every((row) => row.total === 0));

  // 30 天窗口覆盖全部 4 条探测行，同样必须为 0。
  const stats30 = stats('30d');
  assert.deepStrictEqual(stats30.totals, {
    requests: 0,
    bytes: 0,
    errors: 0,
    targets: 0,
    aiRequests: 0,
  });
  assert.equal(stats30.ai.requests, 0);
  assert.equal(stats30.ai.errors, 0);
  assert.deepEqual(stats30.kinds, []);
  assert.deepEqual(stats30.variants, []);
  assert.deepEqual(stats30.ai.models, []);
  assert.deepEqual(stats30.ai.channels, []);
  assert.deepEqual(
    stats30.ai.series.every((row) => row.total === 0),
    true,
  );
});

/* 客户端接入夹具：两条业务请求。 */
function seedClientBusinessRows() {
  insertRow({
    createdAt: at(1),
    kind: 'subscription',
    targetType: 'subscription',
    targetName: 'Demo Sub',
    slug: 'demo-sub',
    rowPath: '/sub/demo-sub',
    status: 200,
    ua: MIHOMO_UA,
  });
  insertRow({
    createdAt: at(2),
    kind: 'ai',
    targetType: 'ai',
    targetName: 'Demo AI',
    targetId: 5,
    slug: 'demo-ai',
    variant: '/v1/messages',
    method: 'POST',
    rowPath: '/cc/demo-ai/v1/messages',
    status: 200,
    ua: CLAUDE_UA,
  });
}

/* 客户端接入夹具：业务请求之后的探测 + 只发过探测的客户端。 */
function seedClientProbeRows() {
  // 业务请求之后只有探测：最近访问/状态必须仍取最后一条业务请求。
  insertRow({
    createdAt: at(0.5),
    kind: 'ai',
    targetType: 'ai',
    targetName: 'Demo AI',
    targetId: 5,
    slug: 'demo-ai',
    variant: '/api/hello',
    method: 'HEAD',
    rowPath: PROBE_PATH,
    status: 401,
    ua: CLAUDE_UA,
  });
  insertRow({
    createdAt: at(0.2),
    kind: 'ai',
    targetType: 'ai',
    targetName: 'Demo AI',
    targetId: 5,
    slug: 'demo-ai',
    variant: '/api/hello',
    method: 'GET',
    rowPath: PROBE_PATH,
    status: 200,
    ua: CLAUDE_UA,
  });
  // 只发过探测的客户端：不应出现在列表里。
  insertRow({
    createdAt: at(0.1),
    kind: 'ai',
    targetType: 'ai',
    targetName: 'Demo AI',
    targetId: 5,
    slug: 'demo-ai',
    variant: '/api/hello',
    method: 'GET',
    rowPath: PROBE_PATH,
    status: 200,
    ua: PROBE_ONLY_UA,
  });
}

function seedClientRows() {
  seedClientBusinessRows();
  seedClientProbeRows();
}

test('AC-10：客户端接入的请求数、最近访问与最近状态不含探测行', (t) => {
  reset();
  seedClientRows();
  const status7 = clientStatus(t, 7);
  assert.equal(status7.totalRequests, 2);
  assert.deepStrictEqual(status7.entries, [
    {
      family: 'mihomo',
      displayName: 'mihomo / Clash',
      confirmed: false,
      requestCount: 1,
      latestAt: at(1),
      lastStatus: 200,
      statusClass: 'ok',
      targetTypes: [{ type: 'subscription', label: '订阅', count: 1 }],
    },
    {
      family: 'claude',
      displayName: 'Claude Code / CC Switch',
      confirmed: false,
      requestCount: 1,
      latestAt: at(2),
      lastStatus: 200,
      statusClass: 'ok',
      targetTypes: [{ type: 'ai', label: 'AI 网关', count: 1 }],
    },
  ]);
  const status30 = clientStatus(t, 30);
  assert.equal(status30.totalRequests, status7.totalRequests);
  assert.deepStrictEqual(
    status30.entries,
    status7.entries,
    '7 天与 30 天两档结果一致（夹具都在 7 天内）',
  );
});

test('AC-07：AI 助手日志诊断仍计入探测行（口径不变）', () => {
  reset();
  seedNormalRows();
  seedProbeRows();
  const result = toolGetRecentIssues({ range: '30d' });
  assert.equal(result.total, 12, '总计包含 8 条正常行与 4 条探测行');
  const aiKind = result.byKind.find((row) => row.kind === 'ai');
  assert.equal(aiKind.total, 8, '按类型仍计入探测行');
  assert.equal(aiKind.errors, 3, '2 条 401 探测 + 1 条 500 业务失败');
  const probeError = result.topErrors.find((row) => row.path.endsWith('/api/hello'));
  assert.ok(probeError, '热门错误仍包含 /api/hello 的 401 探测行');
  assert.equal(probeError.status, 401);
  assert.equal(probeError.count, 2);
});

test('AC-04 / AC-07：探测行原样保留，访问日志列表与总数都能查到', () => {
  reset();
  seedNormalRows();
  seedProbeRows();
  const before = db
    .prepare(
      `SELECT id, created_at, status, method, variant, path
         FROM access_logs WHERE variant = '/api/hello' ORDER BY id`,
    )
    .all();

  const logs = listAccessLogs({ range: '30d', pageSize: 100, now: NOW });
  const probeRows = logs.items.filter((row) => row.kind === 'ai' && row.variant === '/api/hello');
  assert.equal(probeRows.length, 4);
  assert.equal(logs.total, 12, '总数包含 4 条探测行与 8 条正常行');

  const after = db
    .prepare(
      `SELECT id, created_at, status, method, variant, path
         FROM access_logs WHERE variant = '/api/hello' ORDER BY id`,
    )
    .all();
  assert.deepStrictEqual(after, before, '统计查询不得修改或删除探测行');
  assert.deepEqual(probeRows.map((row) => row.status).sort(), [200, 200, 401, 401]);
});
