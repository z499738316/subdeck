/*
 * 预算状态只读快照（Phase 4 批 4）：聚合预算 / 密钥限额计数 / 模型预算计数 / 工作台角色预算。
 * - 只读本地表显式列（聚合 id/name/enabled/config、密钥预算/配额/启用列、角色
 *   id/name/enabled/budget_policy、模型资源 ai_models 计数），不读密钥名称 / 密文 / 地址；
 * - 当前周期按北京时间日 / 月；模型预算只计数（只保存不执行）；
 * - 角色预算不受全局网关执行开关影响（运行准入控制），不出现 paused。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import {
  budgetHasConfig,
  budgetIsActive,
  budgetPeriodRange,
  evaluateBudgetUsage,
  normalizeAiBudget,
  parseAiBudget,
} from '../../../shared/ai/budget-config.js';
import { parseAiModelsColumn } from '../../../shared/ai/models.js';
import type { AiBudgetValue } from '../../../types/ai.js';
import { BUDGET_MODELS_NOTE, BUDGET_PERIOD_LABELS } from './copy.js';
import { parseConfigObject, readAggregateRouting } from './routing.js';
import { readBudgetEnforcement } from './settings.js';
import {
  aggregateSlot,
  roleSlot,
  slotFlags,
  type PeriodType,
  type SnapshotAggregate,
  type SnapshotRole,
} from './slots.js';
import { parseAgentBudgetPolicy } from '../runtime/agent-budget.js';
import type { CounterTotals } from './usage-read.js';

export type { BudgetSlot, SnapshotAggregate, SnapshotRole } from './slots.js';

export interface BudgetSnapshot {
  enforcement: boolean;
  periods: {
    day: { label: string; startAt: string; resetAt: string };
    month: { label: string; startAt: string; resetAt: string };
  };
  aggregates: SnapshotAggregate[];
  accessKeys: { withLimits: number; overLimit: number; warned: number };
  models: { budgetsConfigured: number; executed: boolean; note: string };
  workbenchRoles: SnapshotRole[];
}

function num(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function emptyTotals(): CounterTotals {
  return {
    tokensIn: 0,
    tokensOut: 0,
    requests: 0,
    billableRequests: 0,
    cost: 0,
    costUnknown: 0,
    estimatedRequests: 0,
  };
}

function totalsOf(row: Record<string, unknown>): CounterTotals {
  return {
    tokensIn: num(row.tokens_in),
    tokensOut: num(row.tokens_out),
    requests: num(row.requests),
    billableRequests: num(row.billable_requests),
    cost: num(row.cost),
    costUnknown: num(row.cost_unknown),
    estimatedRequests: num(row.estimated_requests),
  };
}

export function readCounterTotals(
  db: PlatformDatabase,
  scopeType: string,
  dayKey: string,
  monthKey: string,
  scopeId?: number,
): Map<number, { day?: CounterTotals; month?: CounterTotals }> {
  const filter = scopeId === undefined ? '' : ' AND scope_id = ?';
  const params: Array<string | number> = [scopeType, dayKey, monthKey];
  if (scopeId !== undefined) params.push(scopeId);
  const rows = db
    .prepare(
      `SELECT scope_id, period_type,
              SUM(tokens_in) AS tokens_in, SUM(tokens_out) AS tokens_out,
              SUM(requests) AS requests, SUM(billable_requests) AS billable_requests,
              SUM(cost) AS cost, SUM(cost_unknown) AS cost_unknown,
              SUM(estimated_requests) AS estimated_requests
         FROM ai_usage_counters
        WHERE scope_type = ? AND ((period_type = 'day' AND period_key = ?)
            OR (period_type = 'month' AND period_key = ?))${filter}
        GROUP BY scope_id, period_type`,
    )
    .all(...params) as Array<Record<string, unknown>>;
  const out = new Map<number, { day?: CounterTotals; month?: CounterTotals }>();
  for (const row of rows) {
    const id = num(row.scope_id);
    const bucket = out.get(id) ?? {};
    if (row.period_type === 'month') bucket.month = totalsOf(row);
    else bucket.day = totalsOf(row);
    out.set(id, bucket);
  }
  return out;
}

export function buildPeriods(now: number): BudgetSnapshot['periods'] {
  const rangeOf = (type: PeriodType) => {
    const range = budgetPeriodRange(type, now);
    return {
      label: BUDGET_PERIOD_LABELS[type],
      startAt: new Date(range.startMs).toISOString(),
      resetAt: new Date(range.resetAtMs).toISOString(),
    };
  };
  return { day: rangeOf('day'), month: rangeOf('month') };
}

interface AggregateRow {
  id: number;
  name: string;
  enabled: number;
  config: string | null;
}

function snapshotAggregate(
  row: AggregateRow,
  usage: { day?: CounterTotals; month?: CounterTotals },
  enforcement: boolean,
  now: number,
): SnapshotAggregate {
  const config = parseConfigObject(row.config);
  const budget = parseAiBudget(config.budget);
  const configured = budgetHasConfig(budget);
  const active = budgetIsActive(budget);
  const dayUsage = usage.day ?? emptyTotals();
  const monthUsage = usage.month ?? emptyTotals();
  const day = aggregateSlot({
    budget,
    active,
    period: 'day',
    usage: dayUsage,
    enforcement,
    range: budgetPeriodRange('day', now),
    now,
  });
  const month = aggregateSlot({
    budget,
    active,
    period: 'month',
    usage: monthUsage,
    enforcement,
    range: budgetPeriodRange('month', now),
    now,
  });
  const dayFlags = slotFlags(budget, active, 'day', day.usedTokens, day.usedCost);
  const monthFlags = slotFlags(budget, active, 'month', month.usedTokens, month.usedCost);
  return {
    id: Number(row.id),
    name: String(row.name ?? ''),
    enabled: Number(row.enabled) === 1,
    budgetActive: active,
    budgetConfigured: configured,
    routing: readAggregateRouting(config),
    day,
    month,
    exhausted: dayFlags.exhausted || monthFlags.exhausted,
    nearLimit: dayFlags.nearLimit || monthFlags.nearLimit,
  };
}

function readAggregates(
  db: PlatformDatabase,
  dayKey: string,
  monthKey: string,
  enforcement: boolean,
  now: number,
): SnapshotAggregate[] {
  const rows = db
    .prepare('SELECT id, name, enabled, config FROM aggregates WHERE kind = ? ORDER BY id ASC')
    .all('ai') as unknown as AggregateRow[];
  const counters = readCounterTotals(db, 'aggregate', dayKey, monthKey);
  return rows.map((row) =>
    snapshotAggregate(row, counters.get(Number(row.id)) ?? {}, enforcement, now),
  );
}

interface KeyRow {
  id: number;
  enabled: number;
  budget_json: string | null;
}

function keyBudget(row: KeyRow): AiBudgetValue {
  return parseAiBudget(row.budget_json);
}

function readKeyCounts(
  db: PlatformDatabase,
  dayKey: string,
  monthKey: string,
  enforcement: boolean,
): BudgetSnapshot['accessKeys'] {
  const rows = db
    .prepare(
      `SELECT k.id, k.enabled, k.budget_json
         FROM aggregate_access_keys k
         JOIN aggregates a ON a.id = k.aggregate_id AND a.kind = 'ai'`,
    )
    .all() as unknown as KeyRow[];
  const counters = readCounterTotals(db, 'key', dayKey, monthKey);
  let withLimits = 0;
  let overLimit = 0;
  let warned = 0;
  for (const row of rows) {
    const budget = keyBudget(row);
    if (!budgetHasConfig(budget)) continue;
    withLimits += 1;
    if (!budgetIsActive(budget)) continue;
    const usage = counters.get(Number(row.id)) ?? {};
    let isLimit = false;
    let isWarn = false;
    for (const period of ['day', 'month'] as const) {
      const totals = (period === 'day' ? usage.day : usage.month) ?? emptyTotals();
      const evaluated = evaluateBudgetUsage(
        budget,
        {
          tokens: totals.tokensIn + totals.tokensOut,
          cost: totals.cost,
          costUnknown: totals.costUnknown,
          periodType: period,
        },
        { enforcement, tokenBudget: true },
      );
      if (evaluated.status === 'limit') isLimit = true;
      else if (evaluated.status === 'warn') isWarn = true;
    }
    if (isLimit) overLimit += 1;
    else if (isWarn) warned += 1;
  }
  return { withLimits, overLimit, warned };
}

function countModelBudgets(db: PlatformDatabase): number {
  const rows = db
    .prepare("SELECT ai_models FROM resources WHERE kind = 'ai_model'")
    .all() as Array<{ ai_models: string | null }>;
  let count = 0;
  for (const row of rows) {
    const models = parseAiModelsColumn(row.ai_models);
    if (!models) continue;
    for (const entry of models) {
      if (
        entry.budget &&
        budgetHasConfig(normalizeAiBudget(entry.budget, { strict: false }).value)
      ) {
        count += 1;
      }
    }
  }
  return count;
}

interface AgentRow {
  id: number;
  name: string;
  enabled: number;
  budget_policy: string;
}

function snapshotRole(
  row: AgentRow,
  usage: { day?: CounterTotals; month?: CounterTotals },
  now: number,
): SnapshotRole {
  const limits = parseAgentBudgetPolicy(row.budget_policy);
  const dayUsed = (usage.day?.tokensIn ?? 0) + (usage.day?.tokensOut ?? 0);
  const monthUsed = (usage.month?.tokensIn ?? 0) + (usage.month?.tokensOut ?? 0);
  const day = roleSlot({
    limits,
    period: 'day',
    usedTokens: dayUsed,
    range: budgetPeriodRange('day', now),
    now,
  });
  const month = roleSlot({
    limits,
    period: 'month',
    usedTokens: monthUsed,
    range: budgetPeriodRange('month', now),
    now,
  });
  const dayLimit = limits.dailyTokens;
  const monthLimit = limits.monthlyTokens;
  const dayExhausted = dayLimit !== null && dayUsed >= dayLimit;
  const monthExhausted = monthLimit !== null && monthUsed >= monthLimit;
  const dayNear = dayLimit !== null && !dayExhausted && dayUsed >= dayLimit * 0.8;
  const monthNear = monthLimit !== null && !monthExhausted && monthUsed >= monthLimit * 0.8;
  return {
    id: Number(row.id),
    name: String(row.name ?? ''),
    enabled: Number(row.enabled) === 1,
    budgetConfigured: dayLimit !== null || monthLimit !== null,
    day,
    month,
    exhausted: dayExhausted || monthExhausted,
    nearLimit: dayNear || monthNear,
  };
}

function readRoles(
  db: PlatformDatabase,
  dayKey: string,
  monthKey: string,
  now: number,
): SnapshotRole[] {
  const rows = db
    .prepare('SELECT id, name, enabled, budget_policy FROM ai_workbench_agents ORDER BY id ASC')
    .all() as unknown as AgentRow[];
  const counters = readCounterTotals(db, 'workbench', dayKey, monthKey);
  return rows.map((row) => snapshotRole(row, counters.get(Number(row.id)) ?? {}, now));
}

export function readBudgetSnapshot(db: PlatformDatabase, now: number): BudgetSnapshot {
  const dayKey = budgetPeriodRange('day', now).key;
  const monthKey = budgetPeriodRange('month', now).key;
  const enforcement = readBudgetEnforcement(db);
  return {
    enforcement,
    periods: buildPeriods(now),
    aggregates: readAggregates(db, dayKey, monthKey, enforcement, now),
    accessKeys: readKeyCounts(db, dayKey, monthKey, enforcement),
    models: {
      budgetsConfigured: countModelBudgets(db),
      executed: false,
      note: BUDGET_MODELS_NOTE,
    },
    workbenchRoles: readRoles(db, dayKey, monthKey, now),
  };
}
