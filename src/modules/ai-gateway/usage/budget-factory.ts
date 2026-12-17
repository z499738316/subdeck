/*
 * AI 预算数据访问工厂（B5a）：注入 3.0/旧库连接、设置读取与通知投递。
 * 纯规则在 budget-core.js；本文件只保留需要 DB/设置/通知的部分。
 */
import {
  budgetAlertLevel,
  budgetIsActive,
  budgetPeriodLabel,
  budgetPeriodRange,
  budgetRetryAfterSeconds,
  evaluateBudgetUsage,
  formatBeijingTime,
  formatBudgetNumber,
  formatBudgetPercent,
  parseAiBudget,
} from '../../../shared/ai/budget-config.js';
import {
  budgetHttpError,
  safeName,
  scopeLabel,
  tokenBudgetAppliesToAggregate,
  usageFromRow,
} from './budget-core.js';
import type { PlatformDatabase } from '../../../types/db.js';
import { moduleLogger } from '../../../infra/logger.js';

export {
  AI_BUDGET_SCOPE_LABELS,
  budgetBlockMessage,
  budgetHttpError,
  finiteNonNegative,
  tokenBudgetAppliesToAggregate,
  tokenBudgetAppliesToModel,
  usageFromRow,
} from './budget-core.js';

type UsageTotals = ReturnType<typeof usageFromRow>;
type PeriodRange = ReturnType<typeof budgetPeriodRange>;
type BudgetEvaluation = ReturnType<typeof evaluateBudgetUsage>;

/** 预算配置读取视图（聚合 config JSON / 资源行）；使用前仍由 budgetIsActive 判定。 */
interface BudgetLike {
  enabled?: boolean;
  dailyTokens?: number | null;
  monthlyTokens?: number | null;
  dailyCost?: number | null;
  monthlyCost?: number | null;
  softPercent?: number;
  hardAction?: string;
}

/** 工厂上下文：注入完成后各 seam 均可用。 */
interface BudgetContext {
  db: PlatformDatabase;
  getSetting: (key: string, fallback?: unknown) => unknown;
  dispatchEvent: ((...args: unknown[]) => unknown) | null;
  now: () => number;
}

interface BudgetDeps {
  db?: PlatformDatabase;
  getSetting?: ((key: string, fallback?: unknown) => unknown) | null;
  dispatchEvent?: ((...args: unknown[]) => unknown) | null;
  now?: () => number;
}

/** 网关核对入参：字段来自调用方选项包，缺省/未知值由运行期归一（与原 JSON 一致）。 */
interface BudgetScopeInput {
  scopeType?: unknown;
  scopeId?: unknown;
  name?: unknown;
  budget?: unknown;
  current?: unknown;
  now?: unknown;
  enforcement?: unknown;
  tokenBudget?: unknown;
}

interface BudgetScopeArgs {
  scopeType?: string;
  scopeId?: unknown;
  name?: unknown;
  budget?: unknown;
  current?: number;
  now?: number;
  enforcement?: unknown;
  tokenBudget?: unknown;
}

interface AggregateInput {
  id?: unknown;
  name?: unknown;
  config?: { budget?: unknown } | null;
}

interface ScopePeriodStateArgs {
  scopeType?: string;
  scopeId?: unknown;
  budget?: unknown;
  periodType: string;
  current: number;
  enforcement: unknown;
  tokenBudget?: unknown;
}

interface BlockForPeriodArgs {
  scopeType?: string;
  scopeId?: unknown;
  name?: unknown;
  periodType: string;
  range: PeriodRange;
  row?: unknown;
  usage: UsageTotals;
  evaluated: BudgetEvaluation;
  current: number;
}

interface BudgetBlock {
  scopeType: string | undefined;
  scopeId: unknown;
  name: string;
  periodType: string;
  periodKey: string;
  metric: string;
  used: number;
  limit: number | null;
  percent: number;
  resetAtMs: number;
  resetAt: string;
  retryAfter: number;
}

interface DispatchAlertArgs {
  scopeType?: string;
  scopeId?: unknown;
  name?: unknown;
  budget?: unknown;
  periodType?: string;
  level: string;
  metric: string;
  used: number | null;
  limit: number | null;
  percent: number | null;
  current?: number;
  row?: unknown;
  usage?: unknown;
  enforcement?: unknown;
  tokenBudget?: unknown;
  now?: unknown;
}

interface MaybeAlertArgs {
  scopeType: string | undefined;
  scopeId: unknown;
  name: unknown;
  budget: unknown;
  periodType: string;
  row?: unknown;
  usage?: UsageTotals;
  current: number;
  now?: number;
  enforcement: unknown;
  tokenBudget?: unknown;
}

/** 预算告警方法入参：字段来自调用方选项包（缺省值由运行期默认参数处理）。 */
interface MaybeAlertInput {
  scopeType?: string;
  scopeId?: unknown;
  name?: unknown;
  budget?: unknown;
  periodType?: string;
  row?: unknown;
  usage?: UsageTotals;
  current?: unknown;
  now?: unknown;
  enforcement?: unknown;
  tokenBudget?: unknown;
}

interface ActiveBlockArgs {
  scopeType?: string;
  scopeId?: unknown;
  name?: unknown;
  budget: unknown;
  periodType: string;
  current: number;
  tokenBudget: unknown;
}

function budgetContext({ db, getSetting, dispatchEvent = null, now = Date.now }: BudgetDeps = {}) {
  if (!db || typeof db.prepare !== 'function') throw new Error('预算模块需要数据库连接');
  if (typeof getSetting !== 'function') throw new Error('预算模块需要 getSetting');
  return { db, getSetting, dispatchEvent, now };
}

function counterRowOf(
  ctx: BudgetContext,
  scopeType: unknown,
  scopeId: unknown,
  periodType: unknown,
  periodKey: unknown,
) {
  return ctx.db
    .prepare(
      `SELECT * FROM ai_usage_counters
       WHERE scope_type = ? AND scope_id = ? AND period_type = ? AND period_key = ?`,
    )
    .get(String(scopeType), Number(scopeId), String(periodType), String(periodKey));
}

function readEnforcement(ctx: BudgetContext): boolean {
  return ctx.getSetting('ai_budget_enforcement', '1') !== '0';
}

function budgetUsage(
  ctx: BudgetContext,
  scopeType: unknown,
  scopeId: unknown,
  periodType: unknown,
  current: number = ctx.now(),
) {
  const range = budgetPeriodRange(periodType, current);
  return {
    ...usageFromRow(counterRowOf(ctx, scopeType, scopeId, periodType, range.key)),
    periodType,
    periodKey: range.key,
    resetAtMs: range.resetAtMs,
    resetAt: new Date(range.resetAtMs).toISOString(),
  };
}

function scopePeriodState(ctx: BudgetContext, args: ScopePeriodStateArgs) {
  const { scopeType, scopeId, budget, periodType, current, enforcement, tokenBudget } = args;
  const range = budgetPeriodRange(periodType, current);
  const row = counterRowOf(ctx, scopeType, scopeId, periodType, range.key);
  const usage = usageFromRow(row);
  const evaluated = evaluateBudgetUsage(
    budget,
    { ...usage, periodType },
    { enforcement, tokenBudget },
  );
  return { range, row, usage, evaluated };
}

function blockForPeriod(args: BlockForPeriodArgs): BudgetBlock {
  const { scopeType, scopeId, name, periodType, range, usage, evaluated, current } = args;
  const metric = evaluated.worst || {
    metric: 'tokens',
    used: usage.tokens,
    limit: null,
    percent: 100,
  };
  return {
    scopeType,
    scopeId,
    name: safeName(name),
    periodType,
    periodKey: range.key,
    metric: metric.metric,
    used: metric.used,
    limit: metric.limit,
    percent: metric.percent ?? 100,
    resetAtMs: range.resetAtMs,
    resetAt: new Date(range.resetAtMs).toISOString(),
    retryAfter: budgetRetryAfterSeconds(range.resetAtMs, current),
  };
}

function alertText(args: DispatchAlertArgs) {
  const { scopeType, name, budget, periodType, level, metric, used, limit, percent } = args;
  const label = scopeLabel(scopeType);
  const metricLabel = metric === 'cost' ? '费用' : 'token';
  const usedText = metric === 'cost' ? `¥${formatBudgetNumber(used)}` : formatBudgetNumber(used);
  const limitText = metric === 'cost' ? `¥${formatBudgetNumber(limit)}` : formatBudgetNumber(limit);
  const percentText = formatBudgetPercent(percent);
  const isKeyScope = scopeType === 'key';
  const titleLimit = isKeyScope ? 120 : 40;
  const messageLimit = isKeyScope ? 200 : 80;
  const isHard = level === 'hard';
  // 边界：budget 来自聚合 config JSON/资源行（共享类型为 unknown）；预算已由
  // budgetAlertLevel 判定为 active，这里只读取 hardAction 与 'reject' 比较。
  const actionText =
    isHard && (budget as BudgetLike).hardAction === 'reject'
      ? '已达到硬限额，相关请求已被拒绝。'
      : isHard
        ? '已达到硬限额，当前为仅告警模式，请求继续。'
        : '已达到软阈值，请求继续。';
  return {
    label,
    title: `AI 预算告警：${safeName(name, titleLimit)}`,
    message: `${label} ${safeName(name, messageLimit)} ${budgetPeriodLabel(periodType)}${metricLabel}已使用 ${usedText}/${limitText}${
      percentText ? `（${percentText}）` : ''
    }。${actionText}时间：${formatBeijingTime(args.current)}（北京时间）。`,
  };
}

function dispatchBudgetAlert(ctx: BudgetContext, args: DispatchAlertArgs): void {
  if (typeof ctx.dispatchEvent !== 'function') return;
  const { scopeType, scopeId, name, periodType, level, current } = args;
  const text = alertText(args);
  try {
    ctx.dispatchEvent({
      eventType: 'ai_budget_alert',
      eventKey: `ai-budget:${scopeType}:${scopeId}:${periodType}:${
        budgetPeriodRange(periodType, current).key
      }:${level}`,
      objectName: `${safeName(name, scopeType === 'key' ? 120 : 80)}（${text.label}）`,
      title: text.title,
      message: text.message,
      minIntervalMinutes: 0,
    });
  } catch {
    /* 通知失败不能影响请求或计数 */
  }
}

function ensureCounterRow(
  ctx: BudgetContext,
  {
    scopeType,
    scopeId,
    periodType,
    range,
    current,
  }: {
    scopeType: unknown;
    scopeId: unknown;
    periodType: unknown;
    range: PeriodRange;
    current: number;
  },
): void {
  ctx.db
    .prepare(
      `INSERT OR IGNORE INTO ai_usage_counters
         (scope_type, scope_id, period_type, period_key, tokens_in, tokens_out,
          requests, billable_requests, cost, cost_unknown, updated_at)
       VALUES (?, ?, ?, ?, 0, 0, 0, 0, 0, 0, ?)`,
    )
    .run(
      String(scopeType),
      Number(scopeId),
      String(periodType),
      range.key,
      new Date(current).toISOString(),
    );
}

function claimAlertRow(
  ctx: BudgetContext,
  {
    scopeType,
    scopeId,
    periodType,
    range,
    column,
    current,
  }: {
    scopeType: unknown;
    scopeId: unknown;
    periodType: unknown;
    range: PeriodRange;
    column: 'hard_alert_at' | 'soft_alert_at';
    current: number;
  },
): number | bigint {
  return ctx.db
    .prepare(
      `UPDATE ai_usage_counters SET ${column} = ?
       WHERE scope_type = ? AND scope_id = ? AND period_type = ? AND period_key = ?
         AND ${column} IS NULL`,
    )
    .run(
      new Date(current).toISOString(),
      String(scopeType),
      Number(scopeId),
      String(periodType),
      range.key,
    ).changes;
}

function maybeDispatchAlert(ctx: BudgetContext, args: MaybeAlertArgs): void {
  const { scopeType, scopeId, budget, periodType, row, usage, current, enforcement } = args;
  const tokenBudget = args.tokenBudget ?? true;
  if (!enforcement) return;
  const alert = budgetAlertLevel(budget, { ...usage, periodType }, { enforcement, tokenBudget });
  if (!alert) return;
  const range = budgetPeriodRange(periodType, current);
  const column = alert.level === 'hard' ? 'hard_alert_at' : 'soft_alert_at';
  let changed: number | bigint | undefined;
  try {
    if (!row) ensureCounterRow(ctx, { scopeType, scopeId, periodType, range, current });
    changed = claimAlertRow(ctx, {
      scopeType,
      scopeId,
      periodType,
      range,
      column,
      current,
    });
  } catch {
    return;
  }
  if (!changed) return;
  dispatchBudgetAlert(ctx, {
    ...args,
    level: alert.level,
    metric: alert.metric,
    used: alert.used,
    limit: alert.limit,
    percent: alert.percent,
  });
}

function activeBlock(ctx: BudgetContext, args: ActiveBlockArgs): BudgetBlock | null {
  const { scopeType, scopeId, name, budget, periodType, current, tokenBudget } = args;
  const state = scopePeriodState(ctx, {
    scopeType,
    scopeId,
    budget,
    periodType,
    current,
    enforcement: true,
    tokenBudget,
  });
  if (!state.evaluated.active || !state.evaluated.exhausted) return null;
  maybeDispatchAlert(ctx, {
    scopeType,
    scopeId,
    name,
    budget,
    periodType,
    row: state.row,
    usage: state.usage,
    current,
    enforcement: true,
    tokenBudget,
  });
  // 边界：budget 来自调用方选项包（共享类型为 unknown）；此处已由 budgetIsActive
  // 判定为 active，只读取 hardAction 与 'warn' 比较（null 时与原实现同样抛错）。
  if ((budget as BudgetLike).hardAction === 'warn') return null;
  return blockForPeriod({ scopeType, scopeId, name, periodType, ...state, current });
}

function checkBudgetScope(ctx: BudgetContext, args: BudgetScopeArgs = {}) {
  const { scopeType, scopeId, name, budget, current = ctx.now(), tokenBudget = true } = args;
  if (!budgetIsActive(budget)) return null;
  const enforcement =
    args.enforcement === null || args.enforcement === undefined
      ? readEnforcement(ctx)
      : Boolean(args.enforcement);
  if (!enforcement) return null;
  let worstBlock: BudgetBlock | null = null;
  for (const periodType of ['day', 'month']) {
    const candidate = activeBlock(ctx, {
      scopeType,
      scopeId,
      name,
      budget,
      periodType,
      current,
      tokenBudget,
    });
    if (!candidate) continue;
    if (!worstBlock || (candidate.percent ?? 0) > (worstBlock.percent ?? 0)) {
      worstBlock = candidate;
    }
  }
  return worstBlock;
}

function assertNonChatAggregateBudget(
  ctx: BudgetContext,
  aggregate: AggregateInput | null | undefined,
): void {
  const block = checkBudgetScope(ctx, {
    scopeType: 'aggregate',
    scopeId: aggregate?.id || 0,
    name: aggregate?.name || '',
    budget: aggregate?.config?.budget,
    tokenBudget: tokenBudgetAppliesToAggregate(aggregate),
  });
  if (block) throw budgetHttpError(block);
}

export interface BudgetGuardLogger {
  warn(message: string, meta?: Record<string, unknown>): void;
}

export interface BudgetGuardMeta {
  aggregateId?: unknown;
  keyId?: unknown;
  name?: unknown;
}

function guardErrorCode(err: unknown) {
  const view = err && typeof err === 'object' ? (err as { code?: unknown; name?: unknown }) : {};
  return String(view.code ?? view.name ?? '').slice(0, 64);
}

/**
 * 预算读取/判定异常显式 fail-open：仅记录 aggregateId/keyId/name/code 后放行请求，
 * 不把异常或其他内容写日志，也不全局误阻断。
 */
export function createBudgetGuard({
  logger = moduleLogger('ai-gateway'),
}: { logger?: BudgetGuardLogger } = {}) {
  return function runBudgetGuard<T>(meta: BudgetGuardMeta, run: () => T | null): T | null {
    try {
      return run();
    } catch (err) {
      try {
        logger.warn('AI 预算检查失败，已跳过本次拦截', {
          aggregateId: meta?.aggregateId ?? null,
          keyId: meta?.keyId ?? null,
          name: safeName(meta?.name, 80),
          code: guardErrorCode(err),
        });
      } catch {
        /* 日志失败不阻断请求 */
      }
      return null;
    }
  };
}

export { syncKeyBudgetState } from '../../../shared/ai/key-budget-state.js';

export function createBudgetModule(deps: BudgetDeps = {}) {
  const ctx = budgetContext(deps);
  return {
    counterRow: (scopeType: unknown, scopeId: unknown, periodType: unknown, periodKey: unknown) =>
      counterRowOf(ctx, scopeType, scopeId, periodType, periodKey),
    readAiBudgetEnforcement: (): boolean => readEnforcement(ctx),
    getBudgetUsage: (scopeType: unknown, scopeId: unknown, periodType: unknown, current?: number) =>
      budgetUsage(ctx, scopeType, scopeId, periodType, current),
    checkBudgetScope: (args?: BudgetScopeInput) =>
      checkBudgetScope(ctx, { ...args, current: args?.current ?? args?.now } as BudgetScopeArgs),
    maybeDispatchAlert: (args: MaybeAlertInput) =>
      maybeDispatchAlert(ctx, { ...args, current: args?.current ?? args?.now } as MaybeAlertArgs),
    assertNonChatAggregateBudget: (aggregate: AggregateInput | null | undefined) =>
      assertNonChatAggregateBudget(ctx, aggregate),
    readBudgetText: (text: unknown) => parseAiBudget(text),
  };
}
