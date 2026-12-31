/*
 * AI 预算管家只读工具测试（Phase 4 批 4）：
 * AC-02 入参封闭/目标错误；AC-03 用量分析主路径；AC-04 空态与覆盖不足；
 * AC-05 异常触发矩阵；AC-06 不触发/上限/确定性/零写入；AC-07 预算状态；
 * AC-16 质量纯函数与报表同源。临时 DATA_DIR + 前缀 aiwb-p4b4-，固定注入时钟。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initDb } from '../src/platform/db.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import { runBudgetRead } from '../src/modules/ai-workbench/budget/tools.js';
import {
  BUDGET_COST_NOTE,
  BUDGET_ERROR_MESSAGES,
  BUDGET_NOTES,
  BUDGET_READ_MESSAGE_TABLE,
  BUDGET_RECOMMENDATION_MESSAGES,
  BUDGET_ANOMALY_MESSAGES,
  BUDGET_ANOMALY_THRESHOLDS,
} from '../src/modules/ai-workbench/budget/copy.js';
import { budgetPeriodRange, beijingDayKey } from '../src/shared/ai/budget-config.js';
import { readCallQuality } from '../src/modules/ai-workbench/budget/quality.js';
import {
  BUDGET_PREFIX,
  agentIdByName,
  insertAccessKey,
  insertAiAggregate,
  insertAiModelResource,
  seedAiLog,
  seedUsageCounter,
  setAgentBudgetPolicy,
} from './helpers/budget-fixtures.ts';
import type { PlatformDatabase } from '../src/types/db.js';

const NOW = Date.UTC(2026, 11, 30, 4, 0, 0); // 北京时间 2026-12-30 12:00
const DAY = 24 * 60 * 60_000;
const DAY_KEYS = Array.from({ length: 31 }, (_, index) => beijingDayKey(NOW - (index + 1) * DAY));
const TODAY_KEY = beijingDayKey(NOW);

type TestCtx = { after(fn: () => unknown): unknown };
type Row = Record<string, unknown>;

function makeDb(t: TestCtx): PlatformDatabase {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-aiwb-p4b4-'));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return db as unknown as PlatformDatabase;
}

function readTool(db: PlatformDatabase, tool: string, args: Row, now = NOW): Row {
  return runBudgetRead(db, tool, args, () => now);
}

function windowDays(days: number): string[] {
  return DAY_KEYS.slice(0, days).reverse();
}

function seedMany(
  db: PlatformDatabase,
  scopeType: 'aggregate' | 'model' | 'key' | 'workbench',
  scopeId: number,
  keys: string[],
  fn: (index: number) => Row,
): void {
  keys.forEach((periodKey, index) => {
    seedUsageCounter(db, { scopeType, scopeId, periodType: 'day', periodKey, ...fn(index) });
  });
}

function seedBaseline(db: PlatformDatabase, scopeId: number, days: number, perDay: Row): void {
  // 异常基线窗口 = [T−1−days, T−2]（不含昨日、今日），DAY_KEYS[1..days]
  seedMany(db, 'aggregate', scopeId, DAY_KEYS.slice(1, days + 1), () => perDay);
}

function setSetting(db: PlatformDatabase, key: string, value: string): void {
  db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run(key, value);
}

// prettier-ignore
const STATUS_FULL_BUDGET = { enabled: true, dailyTokens: 1000, monthlyTokens: 5000, softPercent: 80, hardAction: 'reject' };
// prettier-ignore
const REC_BUDGET = { enabled: true, dailyTokens: 100, monthlyTokens: null, dailyCost: null, monthlyCost: null, softPercent: 80, hardAction: 'reject' };

function budgetJsonOf(
  enabled: boolean,
  dailyTokens: number | null,
  monthlyTokens: number | null = null,
): string {
  return JSON.stringify({
    enabled,
    dailyTokens,
    monthlyTokens,
    dailyCost: null,
    monthlyCost: null,
    softPercent: 80,
    hardAction: 'reject',
  });
}

function stripVolatile(value: Row): Row {
  const clone = JSON.parse(JSON.stringify(value)) as Row;
  delete clone.checkedAt;
  delete clone.latencyMs;
  delete clone.summary;
  return clone;
}

/* ------------------- AC-03 analyze_ai_usage 主路径 ------------------- */

function seedAnalysisAggregate(db: PlatformDatabase): { aggregateId: number; resourceId: number } {
  const resourceId = insertAiModelResource(db, {
    name: `${BUDGET_PREFIX}模型资源`,
    models: [{ model: 'm-one', mappings: ['pub-one'], type: 'chat', enabled: true }],
  });
  const aggregateId = insertAiAggregate(db, {
    name: `${BUDGET_PREFIX}主聚合`,
    config: {
      mode: 'primary_backup',
      targets: [
        { resourceId, model: 'm-one', type: 'chat', mapping: 'pub-one', priority: 10, weight: 10 },
      ],
      budget: {
        enabled: true,
        dailyTokens: 1000,
        monthlyTokens: 10000,
        softPercent: 80,
        hardAction: 'reject',
      },
    },
  });
  return { aggregateId, resourceId };
}

function seedAnalysisCounters(db: PlatformDatabase, resourceId: number, aggregateId: number): void {
  const keyId = insertAccessKey(db, aggregateId, { name: 'key-a' });
  const roleId = agentIdByName(db, '通用助手');
  const days = windowDays(30);
  const activeDays = days.filter((_, index) => ![3, 8, 15].includes(index));
  seedMany(db, 'aggregate', aggregateId, activeDays, (index) => ({
    requests: 10 + index,
    billableRequests: 10 + index,
    tokensIn: 1000 + index * 10,
    tokensOut: 500 + index,
    cost: 1.5 + index * 0.25,
    costUnknown: index % 2,
    estimatedRequests: index % 3,
  }));
  seedMany(db, 'model', resourceId, days.slice(0, 8), (index) => ({
    requests: 5 + index,
    tokensIn: 400 + index * 10,
    tokensOut: 100,
    cost: 0.4 + index * 0.1,
  }));
  seedMany(db, 'key', keyId, days.slice(0, 8), (index) => ({
    requests: 5 + index,
    tokensIn: 400 + index * 10,
    tokensOut: 100,
    cost: 0.4,
  }));
  seedMany(db, 'workbench', roleId, days.slice(0, 5), (index) => ({
    requests: 2 + index,
    tokensIn: 300 + index,
    tokensOut: 50,
    cost: 0,
    costUnknown: 1,
    estimatedRequests: 1,
  }));
}

function seedAnalysisLogs(db: PlatformDatabase): void {
  const createdAt = new Date(NOW - 3 * DAY).toISOString();
  seedAiLog(db, { createdAt, status: 200, durationMs: 1000, detail: { upstream_attempts: 1 } });
  seedAiLog(db, { createdAt, status: 200, durationMs: 2000, detail: { upstream_attempts: 2 } });
  seedAiLog(db, {
    createdAt,
    status: 502,
    durationMs: 3000,
    detail: {
      upstream_attempts: 2,
      usage_estimated: true,
      error: { type: 'upstream_error', code: 502, status_code: 502 },
    },
  });
  seedAiLog(db, {
    createdAt,
    status: 429,
    durationMs: 4000,
    detail: { candidate_index: 2, error: { type: 'http_error', code: 429, status_code: 429 } },
  });
}

function sqlOverview(db: PlatformDatabase): Row {
  return db
    .prepare(
      `SELECT COALESCE(SUM(requests), 0) AS requests, COALESCE(SUM(billable_requests), 0) AS billable,
              COALESCE(SUM(tokens_in), 0) AS ti, COALESCE(SUM(tokens_out), 0) AS to_,
              COALESCE(SUM(cost), 0) AS cost, COALESCE(SUM(cost_unknown), 0) AS cu,
              COALESCE(SUM(estimated_requests), 0) AS est
         FROM ai_usage_counters
        WHERE scope_type IN ('aggregate', 'workbench') AND period_type = 'day'
          AND period_key BETWEEN ? AND ?`,
    )
    .get(windowDays(30)[0], windowDays(30)[29]) as Row;
}

function assertAnalysisOverview(db: PlatformDatabase, overview: Row): void {
  const sum = sqlOverview(db);
  assert.equal(overview.requests, sum.requests);
  assert.equal(overview.billableRequests, sum.billable);
  assert.equal(overview.tokensIn, sum.ti);
  assert.equal(overview.tokensOut, sum.to_);
  assert.ok(Math.abs(Number(overview.cost) - Number(sum.cost)) < 1e-6);
  assert.equal(overview.costUnknownRequests, sum.cu);
  assert.equal(overview.estimatedRequests, sum.est);
}

function assertAnalysisQuality(result: Row): void {
  const quality = result.quality as Row;
  assert.equal(quality.qualitySource, 'logs');
  assert.equal(quality.errorRate, 50);
  assert.equal(quality.successRate, 50);
  assert.equal(quality.retryShare, 75);
  assert.equal(quality.estimatedShare, 25);
  assert.equal(quality.latencyAvgMs, 2500);
  assert.equal(quality.latencyP95Ms, 4000);
  const cats = quality.errorCategories as Array<{ category: string; count: number }>;
  assert.equal(
    cats.some((item) => item.category === 'upstream_unavailable'),
    true,
  );
  assert.equal(
    cats.some((item) => item.category === 'gateway_quota'),
    true,
  );
}

test('AC-03：analyze_ai_usage 真实计数/日志/质量/确定性/无补零/建议码', (t) => {
  const db = makeDb(t);
  const { aggregateId, resourceId } = seedAnalysisAggregate(db);
  seedAnalysisCounters(db, resourceId, aggregateId);
  seedAnalysisLogs(db);
  const result = readTool(db, 'analyze_ai_usage', { days: 30 });
  assert.equal(result.ok, true);
  const window = result.window as Row;
  assert.equal(window.days, 30);
  assert.equal(window.timezone, 'Asia/Shanghai');
  assert.equal(
    window.startAt,
    new Date(budgetPeriodRange('day', NOW).startMs - 30 * DAY).toISOString(),
  );
  assert.equal(window.endAt, new Date(budgetPeriodRange('day', NOW).startMs).toISOString());
  const trend = result.trend as Array<{ day: string; requests: number }>;
  assert.equal(trend.length, 28, '27 个聚合活跃日 + 1 个仅角色活跃日');
  assert.ok(
    trend.every((item) => item.requests > 0),
    '不补零、无空天',
  );
  assertAnalysisOverview(db, result.overview as Row);
  assert.equal(result.costNote, BUDGET_COST_NOTE);
  assert.equal((result.byModel as Row[])[0]?.name, `${BUDGET_PREFIX}模型资源 · m-one`);
  assert.equal((result.byAggregate as Row[])[0]?.name, `${BUDGET_PREFIX}主聚合`);
  assert.equal((result.byRole as Row[])[0]?.name, '通用助手');
  assertAnalysisQuality(result);
  assert.equal(JSON.stringify(result).includes('keyName'), false);
  assert.equal(JSON.stringify(result).includes(`${BUDGET_PREFIX}key`), false, '不输出密钥名称');
  const again = readTool(db, 'analyze_ai_usage', { days: 30 });
  assert.deepEqual(stripVolatile(again), stripVolatile(result), '同库同时钟确定性');
  assert.match(
    String(result.summary),
    /^用量分析：窗口 30 天，请求 \d+ 次，估算费用 .+（非账单），建议 \d+ 条，耗时 \d+ 毫秒$/,
  );
  for (const rec of result.recommendations as Row[]) {
    assert.ok(
      BUDGET_RECOMMENDATION_MESSAGES[
        rec.recommendationCode as keyof typeof BUDGET_RECOMMENDATION_MESSAGES
      ],
    );
  }
});

test('AC-03 过滤：aggregateId 只保留聚合维度并标注角色为空，窗口切换', (t) => {
  const db = makeDb(t);
  const { aggregateId, resourceId } = seedAnalysisAggregate(db);
  seedAnalysisCounters(db, resourceId, aggregateId);
  seedAnalysisLogs(db);
  const all = readTool(db, 'analyze_ai_usage', { days: 30 });
  const filtered = readTool(db, 'analyze_ai_usage', { days: 30, aggregateId });
  assert.equal(filtered.ok, true);
  assert.deepEqual(filtered.byRole, []);
  assert.ok((filtered.notes as string[]).includes(BUDGET_NOTES.filteredRoleEmpty));
  assert.equal((filtered.byModel as Row[])[0]?.name, `${BUDGET_PREFIX}模型资源 · m-one`);
  const allRequests = Number((all.overview as Row).requests);
  const filteredRequests = Number((filtered.overview as Row).requests);
  assert.ok(filteredRequests < allRequests, '过滤后不含工作台用量');
  const workbenchRequests = (
    db
      .prepare(
        "SELECT COALESCE(SUM(requests), 0) AS n FROM ai_usage_counters WHERE scope_type = 'workbench' AND period_type = 'day' AND period_key BETWEEN ? AND ?",
      )
      .get(windowDays(30)[0], windowDays(30)[29]) as { n: number }
  ).n;
  assert.equal(workbenchRequests, 20);
  assert.equal(filteredRequests, (sqlOverview(db).requests as number) - workbenchRequests);
  const days7 = readTool(db, 'analyze_ai_usage', { days: 7 });
  assert.equal((days7.window as Row).days, 7);
  assert.equal((filtered.trend as Row[]).length > 0, true);
});

/* ------------------- AC-04 空态与覆盖不足 / AC-02 目标错误 ------------------- */

function seedEmptyScenario(db: PlatformDatabase): { aggregateId: number; nonAi: number } {
  const aggregateId = insertAiAggregate(db, { name: `${BUDGET_PREFIX}空聚合` });
  const nonAi = insertAiAggregate(db, { name: `${BUDGET_PREFIX}非AI`, config: {} });
  db.prepare("UPDATE aggregates SET kind = 'rules' WHERE id = ?").run(nonAi);
  return { aggregateId, nonAi };
}

test('AC-04/AC-02：空态、目标错误、保留期不足与入参封闭', (t) => {
  const db = makeDb(t);
  const empty = readTool(db, 'analyze_ai_usage', { days: 30 });
  assert.equal(empty.ok, true);
  assert.equal((empty.overview as Row).requests, 0);
  assert.deepEqual(empty.trend, []);
  assert.deepEqual(empty.byModel, []);
  assert.deepEqual(empty.byAggregate, []);
  assert.deepEqual(empty.byRole, []);
  assert.deepEqual(empty.recommendations, []);
  assert.ok((empty.notes as string[]).includes(BUDGET_NOTES.emptyWindow));
  assert.equal((empty.quality as Row).qualitySource, 'none');
  assert.equal((empty.quality as Row).successRate, null);
  assert.equal((empty.quality as Row).latencyP95Ms, null);
  const { aggregateId, nonAi } = seedEmptyScenario(db);
  const filteredEmpty = readTool(db, 'analyze_ai_usage', { days: 30, aggregateId });
  assert.deepEqual(filteredEmpty.trend, []);
  assert.ok((filteredEmpty.notes as string[]).includes(BUDGET_NOTES.filteredRoleEmpty));
  const missing = readTool(db, 'analyze_ai_usage', { days: 30, aggregateId: 999999 });
  assert.equal(missing.ok, false);
  assert.equal((missing.errors as Row[])[0]?.errorCode, 'target_not_found');
  assert.equal((missing.errors as Row[])[0]?.message, BUDGET_ERROR_MESSAGES.target_not_found);
  const mismatch = readTool(db, 'analyze_ai_usage', { days: 30, aggregateId: nonAi });
  assert.equal(mismatch.ok, false);
  assert.equal((mismatch.errors as Row[])[0]?.errorCode, 'target_kind_mismatch');
});

test('AC-04：保留期不足 note、仍按计数表输出趋势、非法入参拒绝', (t) => {
  const db = makeDb(t);
  setSetting(db, 'log_retention_days', '8');
  const roleId = agentIdByName(db, '通用助手');
  seedUsageCounter(db, {
    scopeType: 'workbench',
    scopeId: roleId,
    periodType: 'day',
    periodKey: windowDays(30)[10],
    requests: 3,
    tokensIn: 30,
    tokensOut: 10,
  });
  seedAiLog(db, {
    createdAt: new Date(NOW - 20 * DAY).toISOString(),
    status: 200,
    durationMs: 100,
    detail: {},
  });
  const partial = readTool(db, 'analyze_ai_usage', { days: 30 });
  assert.equal((partial.quality as Row).qualitySource, 'none');
  assert.ok((partial.notes as string[]).includes(BUDGET_NOTES.retentionPartial));
  assert.equal((partial.trend as unknown[]).length, 1);
  for (const bad of [
    { days: 30, ratio: 1 },
    { days: 15 },
    { days: '30' },
    { aggregateId: -1 },
    { scope: 'all' },
  ]) {
    assert.throws(
      () => readTool(db, 'analyze_ai_usage', bad),
      /invalid_args|未知|参数|超出|枚举|整数/,
    );
  }
});

/* ------------------- AC-05 异常触发矩阵 ------------------- */

function seedAnomalyBasic(db: PlatformDatabase): Record<string, number> {
  const requestSpike = insertAiAggregate(db, { name: `${BUDGET_PREFIX}请求突增` });
  seedBaseline(db, requestSpike, 30, { requests: 100 });
  seedUsageCounter(db, {
    scopeType: 'aggregate',
    scopeId: requestSpike,
    periodType: 'day',
    periodKey: DAY_KEYS[0],
    requests: 1000,
  });
  const tokenSpike = insertAiAggregate(db, { name: `${BUDGET_PREFIX}用量突增` });
  seedBaseline(db, tokenSpike, 30, { requests: 1, tokensIn: 300_000 });
  seedUsageCounter(db, {
    scopeType: 'aggregate',
    scopeId: tokenSpike,
    periodType: 'day',
    periodKey: TODAY_KEY,
    requests: 1,
    tokensIn: 2_000_000,
  });
  const costSpike = insertAiAggregate(db, { name: `${BUDGET_PREFIX}费用突增` });
  seedBaseline(db, costSpike, 30, { requests: 1, cost: 2 });
  seedUsageCounter(db, {
    scopeType: 'aggregate',
    scopeId: costSpike,
    periodType: 'day',
    periodKey: DAY_KEYS[0],
    requests: 1,
    cost: 20,
  });
  const multi = insertAiAggregate(db, { name: `${BUDGET_PREFIX}多指标` });
  seedBaseline(db, multi, 30, { requests: 100, tokensIn: 300_000, cost: 1 });
  seedUsageCounter(db, {
    scopeType: 'aggregate',
    scopeId: multi,
    periodType: 'day',
    periodKey: DAY_KEYS[0],
    requests: 1000,
    tokensIn: 2_000_000,
    cost: 20,
  });
  return { requestSpike, tokenSpike, costSpike, multi };
}

function seedErrorRateScenario(db: PlatformDatabase): number {
  const aggregateId = insertAiAggregate(db, { name: `${BUDGET_PREFIX}错误率突增` });
  seedBaseline(db, aggregateId, 30, { requests: 1 });
  seedUsageCounter(db, {
    scopeType: 'aggregate',
    scopeId: aggregateId,
    periodType: 'day',
    periodKey: DAY_KEYS[0],
    requests: 200,
  });
  const baselineIso = new Date(NOW - 10 * DAY).toISOString();
  for (let i = 0; i < 10; i += 1) {
    seedAiLog(db, {
      createdAt: baselineIso,
      status: i === 0 ? 502 : 200,
      durationMs: 10,
      targetType: 'aggregate',
      targetId: aggregateId,
    });
  }
  const yesterdayStartMs = budgetPeriodRange('day', NOW).startMs - DAY;
  const yesterdayIso = new Date(yesterdayStartMs + 60 * 60_000).toISOString();
  for (let i = 0; i < 200; i += 1) {
    seedAiLog(db, {
      createdAt: yesterdayIso,
      status: i < 80 ? 502 : 200,
      durationMs: 10,
      targetType: 'aggregate',
      targetId: aggregateId,
    });
  }
  return aggregateId;
}

function assertBasicAnomalies(byId: Map<string, Row>, ids: Record<string, number>): void {
  const r1 = byId.get(`aggregate:${ids.requestSpike}`);
  assert.equal(r1?.anomalyCode, 'request_spike');
  assert.equal(r1?.window, 'yesterday');
  assert.equal(r1?.ratio, 10);
  assert.equal(r1?.observed, 1000);
  assert.equal(r1?.baselineAvg, 100);
  assert.equal(r1?.message, BUDGET_ANOMALY_MESSAGES.request_spike);
  const r2 = byId.get(`aggregate:${ids.tokenSpike}`);
  assert.equal(r2?.anomalyCode, 'token_spike');
  assert.equal(r2?.window, 'today');
  assert.equal(r2?.baselineAvg, 300000);
  const r3 = byId.get(`aggregate:${ids.costSpike}`);
  assert.equal(r3?.anomalyCode, 'cost_spike');
  assert.equal(r3?.ratio, 10);
  const r5 = byId.get(`aggregate:${ids.multi}`);
  assert.equal(r5?.anomalyCode, 'cost_spike');
  assert.equal(r5?.ratio, 20);
}

test('AC-05：四类规则触发、多指标取最大比值、排序与摘要', (t) => {
  const db = makeDb(t);
  const ids = seedAnomalyBasic(db);
  const errId = seedErrorRateScenario(db);
  const result = readTool(db, 'detect_ai_spend_anomaly', { days: 30 });
  assert.equal(result.ok, true);
  assert.equal(result.hasAnomaly, true);
  const anomalies = result.anomalies as Row[];
  const byId = new Map(
    anomalies.map((item) => [`${String(item.scope)}:${String(item.scopeId)}`, item]),
  );
  assertBasicAnomalies(byId, ids);
  const r4 = byId.get(`aggregate:${errId}`);
  assert.equal(r4?.anomalyCode, 'error_rate_spike');
  assert.equal(r4?.observed, 40);
  assert.equal(r4?.baselineAvg, 10);
  assert.equal(r4?.ratio, 4);
  assert.deepEqual(result.thresholds, { ...BUDGET_ANOMALY_THRESHOLDS });
  assert.equal(
    anomalies.some((item) => item.scope === 'key'),
    false,
  );
  for (let i = 1; i < anomalies.length; i += 1) {
    assert.ok(Number(anomalies[i - 1].ratio) >= Number(anomalies[i].ratio));
  }
  assert.match(
    String(result.summary),
    /^异常探测：发现 \d+ 项异常（请求数突增 \d+、用量突增 \d+、估算费用突增 \d+、错误率突增 \d+），数据不足对象 \d+ 个，耗时 \d+ 毫秒$/,
  );
});

/* ------------------- AC-06 不触发 / 上限 / 确定性 / 零写入 ------------------- */

function seedNonTriggerCases(db: PlatformDatabase): void {
  const belowThreshold = insertAiAggregate(db, { name: `${BUDGET_PREFIX}过倍数不过门槛` });
  seedBaseline(db, belowThreshold, 30, { requests: 10 });
  seedUsageCounter(db, {
    scopeType: 'aggregate',
    scopeId: belowThreshold,
    periodType: 'day',
    periodKey: DAY_KEYS[0],
    requests: 250,
  });
  const belowRatio = insertAiAggregate(db, { name: `${BUDGET_PREFIX}过门槛不过倍数` });
  seedBaseline(db, belowRatio, 30, { requests: 500 });
  seedUsageCounter(db, {
    scopeType: 'aggregate',
    scopeId: belowRatio,
    periodType: 'day',
    periodKey: DAY_KEYS[0],
    requests: 1000,
  });
  const noBaseline = insertAiAggregate(db, { name: `${BUDGET_PREFIX}新对象` });
  seedUsageCounter(db, {
    scopeType: 'aggregate',
    scopeId: noBaseline,
    periodType: 'day',
    periodKey: DAY_KEYS[0],
    requests: 5000,
  });
}

test('AC-06：绝对门槛/倍数/无基线不触发，保留期不足不评估错误率', (t) => {
  const db = makeDb(t);
  seedNonTriggerCases(db);
  const result = readTool(db, 'detect_ai_spend_anomaly', { days: 30 });
  assert.equal(result.hasAnomaly, false);
  assert.deepEqual(result.anomalies, []);
  const rules = result.rules as Row[];
  assert.equal(rules.find((item) => item.rule === 'request_spike')?.evaluated, true);
  assert.ok(Number((result.coverage as Row).noBaselineCount) >= 1);
  assert.ok((result.notes as string[]).includes(BUDGET_NOTES.countersNoBaseline));
  setSetting(db, 'log_retention_days', '8');
  const retention = readTool(db, 'detect_ai_spend_anomaly', { days: 30 });
  assert.equal(retention.hasAnomaly, false);
  const errRule = (retention.rules as Row[]).find((item) => item.rule === 'error_rate_spike');
  assert.equal(errRule?.evaluated, false);
  assert.equal(errRule?.reason, 'retention');
});

function seedManyAnomalies(db: PlatformDatabase): void {
  for (let index = 0; index < 30; index += 1) {
    const id = insertAiAggregate(db, {
      name:
        index === 0 ? `${BUDGET_PREFIX}https://leak.example.test` : `${BUDGET_PREFIX}批量-${index}`,
    });
    seedBaseline(db, id, 30, { requests: 100 });
    seedUsageCounter(db, {
      scopeType: 'aggregate',
      scopeId: id,
      periodType: 'day',
      periodKey: index % 2 === 0 ? DAY_KEYS[0] : TODAY_KEY,
      requests: index < 2 ? 3000 : 300 + index,
    });
  }
}

function assertStableOrder(list: Row[]): void {
  const winRank: Record<string, number> = { yesterday: 0, today: 1 };
  const scopeRank: Record<string, number> = { aggregate: 0, model: 1, workbench: 2 };
  for (let i = 1; i < list.length; i += 1) {
    const prev = list[i - 1];
    const cur = list[i];
    const prevRatio = Number(prev.ratio);
    const curRatio = Number(cur.ratio);
    if (prevRatio !== curRatio) {
      assert.ok(prevRatio > curRatio);
      continue;
    }
    if (prev.window !== cur.window) {
      assert.ok((winRank[String(prev.window)] ?? 9) < (winRank[String(cur.window)] ?? 9));
    } else if (prev.scope !== cur.scope) {
      assert.ok((scopeRank[String(prev.scope)] ?? 9) < (scopeRank[String(cur.scope)] ?? 9));
    } else {
      assert.ok(Number(prev.scopeId) < Number(cur.scopeId));
    }
  }
}

test('AC-06：30 对象上限 20、URL 归零、确定性、零写入、阈值不可覆盖', (t) => {
  const db = makeDb(t);
  seedManyAnomalies(db);
  const countOf = (table: string) =>
    (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  const before = { audit: countOf('audit_logs'), proposals: countOf('ai_workbench_proposals') };
  const capped = readTool(db, 'detect_ai_spend_anomaly', { days: 30 });
  const list = capped.anomalies as Row[];
  assert.equal(list.length, 20);
  assertStableOrder(list);
  assert.equal(list[0].window, 'yesterday', '比值并列时昨日优先');
  assert.equal(list[1].window, 'today');
  assert.equal(String(list[0].scopeName).includes('https://'), false, 'URL 归零');
  assert.equal(String(list[0].scopeName).includes('[链接已脱敏]'), true);
  const repeat1 = readTool(db, 'detect_ai_spend_anomaly', { days: 30 });
  const repeat2 = readTool(db, 'detect_ai_spend_anomaly', { days: 30 });
  assert.deepEqual(stripVolatile(repeat1), stripVolatile(repeat2));
  assert.deepEqual(stripVolatile(repeat1), stripVolatile(capped));
  assert.deepEqual(
    { audit: countOf('audit_logs'), proposals: countOf('ai_workbench_proposals') },
    before,
  );
  assert.throws(
    () => readTool(db, 'detect_ai_spend_anomaly', { days: 30, ratio: 1 }),
    /invalid_args|未知/,
  );
});

/* ------------------- AC-07 get_ai_budget_status ------------------- */

function seedStatusKeys(db: PlatformDatabase, aggregateId: number): number {
  const k1 = insertAccessKey(db, aggregateId, { budgetJson: budgetJsonOf(true, 100) });
  insertAccessKey(db, aggregateId, { budgetJson: budgetJsonOf(true, 1000) });
  insertAccessKey(db, aggregateId, {});
  return k1;
}

function seedStatusBase(db: PlatformDatabase): Row {
  const dayKey = budgetPeriodRange('day', NOW).key;
  const resourceId = insertAiModelResource(db, {
    name: `${BUDGET_PREFIX}状态模型`,
    models: [
      {
        model: 'm1',
        mappings: ['pub-a'],
        type: 'chat',
        enabled: true,
        budget: STATUS_FULL_BUDGET,
      },
    ],
  });
  const fullBudget = STATUS_FULL_BUDGET;
  const targets = [
    { resourceId, model: 'm1', type: 'chat', mapping: 'pub-a', priority: 1, weight: 10 },
  ];
  const a = insertAiAggregate(db, {
    name: `${BUDGET_PREFIX}预算A`,
    config: { mode: 'primary_backup', targets, budget: fullBudget },
  });
  const b = insertAiAggregate(db, {
    name: `${BUDGET_PREFIX}预算B`,
    config: {
      mode: 'regular',
      targets: [],
      budget: { enabled: false, dailyTokens: 1000, monthlyTokens: 2000 },
    },
  });
  const c = insertAiAggregate(db, { name: `${BUDGET_PREFIX}预算C`, config: {} });
  seedUsageCounter(db, {
    scopeType: 'aggregate',
    scopeId: a,
    periodType: 'day',
    periodKey: dayKey,
    requests: 10,
    tokensIn: 800,
    tokensOut: 100,
    cost: 1,
  });
  const k1 = seedStatusKeys(db, a);
  seedUsageCounter(db, {
    scopeType: 'key',
    scopeId: k1,
    periodType: 'day',
    periodKey: dayKey,
    tokensIn: 150,
  });
  return { a, b, c, resourceId, dayKey };
}

function seedStatusRoles(db: PlatformDatabase): { r1: number; r2: number; r3: number } {
  const dayKey = budgetPeriodRange('day', NOW).key;
  const r1 = agentIdByName(db, '值班诊断员');
  const r2 = agentIdByName(db, '通用助手');
  const r3 = agentIdByName(db, '配置师');
  setAgentBudgetPolicy(db, r1, { rounds: 6, dailyTokens: 500000, monthlyTokens: 2000000 });
  setAgentBudgetPolicy(db, r2, {
    rounds: 6,
    toolCalls: 12,
    durationSeconds: 180,
    maxTokens: 120000,
  });
  setAgentBudgetPolicy(db, r3, { dailyTokens: 1000 });
  db.prepare('UPDATE ai_workbench_agents SET enabled = 0 WHERE id = ?').run(r3);
  seedUsageCounter(db, {
    scopeType: 'workbench',
    scopeId: r1,
    periodType: 'day',
    periodKey: dayKey,
    requests: 5,
    tokensIn: 150000,
    tokensOut: 50000,
  });
  setSetting(db, 'ai_budget_enforcement', '1');
  return { r1, r2, r3 };
}

function assertStatusAggregates(all: Row, ids: Row): void {
  const aggs = all.aggregates as Row[];
  const aggA = aggs.find((row) => row.id === ids.a) as Row;
  const aggB = aggs.find((row) => row.id === ids.b) as Row;
  const aggC = aggs.find((row) => row.id === ids.c) as Row;
  assert.equal(aggA.budgetActive, true);
  assert.equal(aggB.budgetActive, false);
  assert.equal(aggC.budgetActive, false);
  const slotA = aggA.day as Row;
  assert.equal(slotA.status, 'warn');
  assert.ok(Math.abs(Number(slotA.percent) - 90) < 0.01);
  assert.equal(slotA.limitTokens, 1000);
  assert.equal(slotA.usedTokens, 900);
  const slotC = aggC.day as Row;
  assert.equal(slotC.status, 'none');
  assert.equal(slotC.limitTokens, null);
  assert.equal(slotC.limitCost, null);
  const routing = aggA.routing as Row;
  assert.equal(routing.mode, 'primary_backup');
  assert.deepEqual((routing.targets as Row[])[0], {
    resourceId: ids.resourceId,
    model: 'm1',
    targetType: 'chat',
    mapping: 'pub-a',
    priority: 1,
    weight: 10,
  });
}

function assertStatusRoles(all: Row, roles: { r1: number; r2: number; r3: number }): void {
  const list = all.workbenchRoles as Row[];
  const role1 = list.find((row) => row.id === roles.r1) as Row;
  const role2 = list.find((row) => row.id === roles.r2) as Row;
  const role3 = list.find((row) => row.id === roles.r3) as Row;
  assert.equal(role1.budgetConfigured, true);
  assert.equal((role1.day as Row).usedTokens, 200000);
  assert.ok(Math.abs(Number((role1.day as Row).percent) - 40) < 0.01);
  assert.equal((role1.day as Row).limitCost, null);
  assert.equal((role1.day as Row).usedCost, 0);
  assert.equal(role2.budgetConfigured, false);
  assert.equal((role2.day as Row).status, 'none');
  assert.equal(role3.enabled, false);
}

test('AC-07：全量预算状态、routing、聚合/密钥/模型/角色段与同周期对照', (t) => {
  const db = makeDb(t);
  const ids = seedStatusBase(db);
  const roles = seedStatusRoles(db);
  const all = readTool(db, 'get_ai_budget_status', {});
  assert.equal(all.ok, true);
  assert.equal(all.enforcement, true);
  assert.equal(all.scope, 'all');
  const periods = all.periods as Record<string, Row>;
  assert.equal(
    periods.day.resetAt,
    new Date(budgetPeriodRange('day', NOW).resetAtMs).toISOString(),
  );
  assert.equal(
    periods.month.startAt,
    new Date(budgetPeriodRange('month', NOW).startMs).toISOString(),
  );
  assertStatusAggregates(all, ids);
  assert.deepEqual(all.accessKeys, { withLimits: 2, overLimit: 1, warned: 0 });
  assert.deepEqual(all.models, {
    budgetsConfigured: 1,
    executed: false,
    note: '模型预算只保存不执行',
  });
  assertStatusRoles(all, roles);
  const aggA = (all.aggregates as Row[]).find((row) => row.id === ids.a) as Row;
  const usageRow = db
    .prepare(
      "SELECT tokens_in + tokens_out AS tokens FROM ai_usage_counters WHERE scope_type = 'aggregate' AND scope_id = ? AND period_type = 'day' AND period_key = ?",
    )
    .get(Number(ids.a), String(ids.dayKey)) as { tokens: number };
  assert.equal((aggA.day as Row).usedTokens, usageRow.tokens);
  assert.equal((aggA.month as Row).usedTokens, 0);
  assert.equal((aggA.month as Row).status, 'ok');
  const serialized = JSON.stringify(all);
  assert.equal(serialized.includes(`${BUDGET_PREFIX}key-`), false, '不含密钥名称');
  assert.equal(serialized.includes('****'), false, '不含掩码');
  assert.match(
    String(all.summary),
    /^预算状态：聚合预算 \d+ 个（超限 \d+、预警 \d+），角色预算 \d+ 个（超限 \d+），耗时 \d+ 毫秒$/,
  );
});

test('AC-07：scope 过滤各段归零/保留与执行开关 paused（角色不受影响）', (t) => {
  const db = makeDb(t);
  const ids = seedStatusBase(db);
  const roles = seedStatusRoles(db);
  const onlyAgg = readTool(db, 'get_ai_budget_status', { scope: 'aggregate' });
  assert.equal((onlyAgg.aggregates as unknown[]).length, 3);
  assert.deepEqual(onlyAgg.accessKeys, { withLimits: 0, overLimit: 0, warned: 0 });
  assert.deepEqual(onlyAgg.workbenchRoles, []);
  const onlyKey = readTool(db, 'get_ai_budget_status', { scope: 'key' });
  assert.deepEqual(onlyKey.aggregates, []);
  assert.deepEqual(onlyKey.accessKeys, { withLimits: 2, overLimit: 1, warned: 0 });
  const onlyWorkbench = readTool(db, 'get_ai_budget_status', { scope: 'workbench' });
  assert.equal((onlyWorkbench.workbenchRoles as unknown[]).length >= 3, true);
  assert.deepEqual(onlyWorkbench.aggregates, []);
  const onlyModel = readTool(db, 'get_ai_budget_status', { scope: 'model' });
  assert.equal((onlyModel.models as Row).budgetsConfigured, 1);
  assert.deepEqual(onlyModel.aggregates, []);
  setSetting(db, 'ai_budget_enforcement', '0');
  const paused = readTool(db, 'get_ai_budget_status', {});
  assert.equal(paused.enforcement, false);
  const pausedA = (paused.aggregates as Row[]).find((row) => row.id === ids.a) as Row;
  assert.equal((pausedA.day as Row).status, 'paused');
  const pausedRole = (paused.workbenchRoles as Row[]).find((row) => row.id === roles.r1) as Row;
  assert.equal((pausedRole.day as Row).status, 'ok');
});

/* ------------------- AC-02 非法入参 & 数值稳定 ------------------- */

test('AC-02/AC-16：只读 schema 封闭、无非有限数值、质量空态与文案表闭包', (t) => {
  const db = makeDb(t);
  const badArgs: Array<[string, Row]> = [
    ['analyze_ai_usage', { days: 30, threshold: 1 }],
    ['analyze_ai_usage', { days: 30, aggregateId: '1' }],
    ['detect_ai_spend_anomaly', { days: 30, minRequests: 0 }],
    ['get_ai_budget_status', { scope: 'other' }],
    ['get_ai_budget_status', { keyId: 1 }],
  ];
  for (const [tool, args] of badArgs) {
    assert.throws(
      () => readTool(db, tool, args),
      /invalid_args|未知|参数|枚举|整数/,
      `${tool} ${JSON.stringify(args)}`,
    );
  }
  for (const tool of ['analyze_ai_usage', 'detect_ai_spend_anomaly', 'get_ai_budget_status']) {
    const text = JSON.stringify(readTool(db, tool, {}));
    assert.equal(text.includes('Infinity'), false);
    assert.equal(text.includes('NaN'), false);
  }
  const quality = readCallQuality(db, NOW - 30 * DAY, NOW, NOW);
  assert.equal(quality.qualitySource, 'none');
  assert.equal(quality.requests, 0);
  const anomaly = readTool(db, 'detect_ai_spend_anomaly', {});
  for (const note of anomaly.notes as string[])
    assert.ok(BUDGET_READ_MESSAGE_TABLE.includes(note), note);
  const analysis = readTool(db, 'analyze_ai_usage', {});
  const notes = [
    ...(analysis.notes as string[]),
    ...((analysis.coverage as Row).notes as string[]),
  ];
  for (const note of notes) assert.ok(BUDGET_READ_MESSAGE_TABLE.includes(note), note);
  assert.ok(BUDGET_READ_MESSAGE_TABLE.includes(BUDGET_COST_NOTE));
});

/* ------------------- 建议码顺序与预算建议 ------------------- */

function seedRecommendationAggregates(
  db: PlatformDatabase,
  todayKey: string,
  dayKey: string,
): number {
  const resourceId = insertAiModelResource(db, { name: `${BUDGET_PREFIX}推荐模型` });
  const budget = REC_BUDGET;
  // prettier-ignore
  const target = { resourceId, model: `${BUDGET_PREFIX}model`, type: 'chat', mapping: `${BUDGET_PREFIX}mapping`, priority: 10, weight: 10 };
  const aggregateId = insertAiAggregate(db, {
    name: `${BUDGET_PREFIX}推荐聚合`,
    config: { mode: 'regular', targets: [target], budget },
  });
  seedUsageCounter(db, {
    scopeType: 'aggregate',
    scopeId: aggregateId,
    periodType: 'day',
    periodKey: dayKey,
    requests: 60,
    tokensIn: 90,
    cost: 2,
    estimatedRequests: 40,
  });
  seedUsageCounter(db, {
    scopeType: 'aggregate',
    scopeId: aggregateId,
    periodType: 'day',
    periodKey: todayKey,
    requests: 5,
    tokensIn: 100,
  });
  const warnAggregateId = insertAiAggregate(db, {
    name: `${BUDGET_PREFIX}预警聚合`,
    config: { mode: 'regular', targets: [], budget },
  });
  seedUsageCounter(db, {
    scopeType: 'aggregate',
    scopeId: warnAggregateId,
    periodType: 'day',
    periodKey: todayKey,
    requests: 1,
    tokensIn: 90,
  });
  const roleId = agentIdByName(db, '通用助手');
  seedUsageCounter(db, {
    scopeType: 'workbench',
    scopeId: roleId,
    periodType: 'day',
    periodKey: dayKey,
    requests: 10,
    tokensIn: 5000,
    tokensOut: 1000,
    costUnknown: 1,
  });
  return aggregateId;
}

function seedRecommendationLogs(db: PlatformDatabase): void {
  const created = new Date(NOW - 2 * DAY).toISOString();
  for (let i = 0; i < 50; i += 1) {
    seedAiLog(db, {
      createdAt: created,
      status: i < 10 ? 500 : 200,
      durationMs: 35_000,
      detail: { upstream_attempts: 2, usage_estimated: true },
    });
  }
}

function seedRecommendationFixture(db: PlatformDatabase): { aggregateId: number } {
  const todayKey = budgetPeriodRange('day', NOW).key;
  const aggregateId = seedRecommendationAggregates(db, todayKey, DAY_KEYS[0]);
  seedRecommendationLogs(db);
  return { aggregateId };
}

test('AC-03/AC-07：建议码固定顺序与条数、预算建议触发、limit 状态', (t) => {
  const db = makeDb(t);
  seedRecommendationFixture(db);
  const result = readTool(db, 'analyze_ai_usage', { days: 30 });
  const recs = result.recommendations as Array<{ recommendationCode: string; message: string }>;
  const codes = recs.map((item) => item.recommendationCode);
  for (const code of [
    'high_error_rate',
    'high_latency',
    'high_retry_rate',
    'budget_near_limit',
    'budget_exceeded',
    'budget_not_configured',
    'high_estimated_share',
  ]) {
    assert.ok(codes.includes(code), `应含建议码 ${code}，实际 ${codes.join(',')}`);
  }
  assert.equal(new Set(codes).size, codes.length, '每码至多 1 条');
  assert.ok(codes.length <= 8);
  for (const rec of recs) {
    assert.equal(
      rec.message,
      BUDGET_RECOMMENDATION_MESSAGES[
        rec.recommendationCode as keyof typeof BUDGET_RECOMMENDATION_MESSAGES
      ],
    );
  }
  assert.equal(result.ok, true);
  const status = readTool(db, 'get_ai_budget_status', { scope: 'aggregate' });
  const statusAggs = status.aggregates as Row[];
  assert.ok(statusAggs.some((row) => (row.day as Row).status === 'limit'));
  assert.ok(statusAggs.some((row) => (row.day as Row).status === 'warn'));
});
