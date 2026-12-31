/*
 * get_ai_budget_status 只读计算（Phase 4 批 4，01 §4.9 / 06-decision-02 二）：
 * - scope 过滤：all 全量；aggregate / key / model / workbench 只返回对应段，
 *   其余段返回空数组或零计数对象；
 * - routing 仅 aggregate / all 返回，其余为空数组（聚合段整体为空）；
 * - 角色预算状态不受全局执行开关影响；模型预算只展示不执行。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { BUDGET_ERROR_MESSAGES, BUDGET_MODELS_NOTE, BUDGET_NOTES } from './copy.js';
import {
  readBudgetSnapshot,
  type BudgetSnapshot,
  type SnapshotAggregate,
  type SnapshotRole,
} from './snapshot.js';

export const BUDGET_STATUS_SCOPES = Object.freeze([
  'all',
  'aggregate',
  'model',
  'key',
  'workbench',
] as const);
export type BudgetStatusScope = (typeof BUDGET_STATUS_SCOPES)[number];

function scopeListFor(scope: BudgetStatusScope): {
  aggregates: boolean;
  accessKeys: boolean;
  models: boolean;
  roles: boolean;
} {
  if (scope === 'all') {
    return { aggregates: true, accessKeys: true, models: true, roles: true };
  }
  return {
    aggregates: scope === 'aggregate',
    accessKeys: scope === 'key',
    models: scope === 'model',
    roles: scope === 'workbench',
  };
}

function aggregateView(row: SnapshotAggregate): Record<string, unknown> {
  return {
    id: row.id,
    name: row.name,
    enabled: row.enabled,
    budgetActive: row.budgetActive,
    routing: row.routing,
    day: row.day,
    month: row.month,
  };
}

function roleView(row: SnapshotRole): Record<string, unknown> {
  return {
    id: row.id,
    name: row.name,
    enabled: row.enabled,
    budgetConfigured: row.budgetConfigured,
    day: row.day,
    month: row.month,
  };
}

function statusCount(rows: Array<{ day: { status: string }; month: { status: string } }>): {
  limit: number;
  warn: number;
} {
  let limit = 0;
  let warn = 0;
  for (const row of rows) {
    if (row.day.status === 'limit' || row.month.status === 'limit') limit += 1;
    else if (row.day.status === 'warn' || row.month.status === 'warn') warn += 1;
  }
  return { limit, warn };
}

function statusSummary(
  aggregates: SnapshotAggregate[],
  roles: SnapshotRole[],
  latencyMs: number,
  failed: boolean,
): string {
  if (failed) return `预算状态：查询未完成，耗时 ${latencyMs} 毫秒`;
  const aggConfigured = aggregates.filter((row) => row.budgetConfigured).length;
  const aggCounts = statusCount(aggregates);
  const roleConfigured = roles.filter((row) => row.budgetConfigured).length;
  const roleCounts = statusCount(roles);
  return `预算状态：聚合预算 ${aggConfigured} 个（超限 ${aggCounts.limit}、预警 ${aggCounts.warn}），角色预算 ${roleConfigured} 个（超限 ${roleCounts.limit}），耗时 ${latencyMs} 毫秒`;
}

function filterSnapshot(
  snapshot: BudgetSnapshot,
  scope: BudgetStatusScope,
): Record<string, unknown> {
  const parts = scopeListFor(scope);
  return {
    scope,
    enforcement: snapshot.enforcement,
    periods: snapshot.periods,
    aggregates: parts.aggregates ? snapshot.aggregates.map(aggregateView) : [],
    accessKeys: parts.accessKeys ? snapshot.accessKeys : { withLimits: 0, overLimit: 0, warned: 0 },
    models: parts.models
      ? snapshot.models
      : { budgetsConfigured: 0, executed: false, note: BUDGET_MODELS_NOTE },
    workbenchRoles: parts.roles ? snapshot.workbenchRoles.map(roleView) : [],
  };
}

export function computeBudgetStatus(
  db: PlatformDatabase,
  args: Record<string, unknown>,
  now: number,
  startedAt: number,
): Record<string, unknown> {
  const scope = (BUDGET_STATUS_SCOPES as readonly string[]).includes(String(args.scope ?? 'all'))
    ? (String(args.scope ?? 'all') as BudgetStatusScope)
    : 'all';
  const latencyMs = Math.max(0, Math.floor(now - startedAt));
  const base = {
    ok: true,
    summary: '',
    checkedAt: new Date(now).toISOString(),
    latencyMs,
    errors: [] as Array<Record<string, unknown>>,
    notes: [
      BUDGET_NOTES.modelBudget,
      BUDGET_NOTES.roleBudgetDefault,
      BUDGET_NOTES.workbenchUnpriced,
    ],
  };
  try {
    const snapshot = readBudgetSnapshot(db, now);
    const viewed = filterSnapshot(snapshot, scope);
    const aggregates = scope === 'all' || scope === 'aggregate' ? snapshot.aggregates : [];
    const roles = scope === 'all' || scope === 'workbench' ? snapshot.workbenchRoles : [];
    return {
      ...base,
      ...viewed,
      summary: statusSummary(aggregates, roles, latencyMs, false),
    };
  } catch {
    return {
      ...base,
      ok: false,
      errors: [
        {
          step: 'budget',
          errorCode: 'internal_error',
          httpStatus: 500,
          message: BUDGET_ERROR_MESSAGES.internal_error,
        },
      ],
      scope,
      enforcement: false,
      periods: {
        day: { label: '', startAt: '', resetAt: '' },
        month: { label: '', startAt: '', resetAt: '' },
      },
      aggregates: [],
      accessKeys: { withLimits: 0, overLimit: 0, warned: 0 },
      models: { budgetsConfigured: 0, executed: false, note: BUDGET_MODELS_NOTE },
      workbenchRoles: [],
      summary: statusSummary([], [], latencyMs, true),
    };
  }
}
