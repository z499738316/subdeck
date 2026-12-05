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

export {
  AI_BUDGET_SCOPE_LABELS,
  budgetBlockMessage,
  budgetHttpError,
  finiteNonNegative,
  tokenBudgetAppliesToAggregate,
  tokenBudgetAppliesToModel,
  usageFromRow,
} from './budget-core.js';

function budgetContext({ db, getSetting, dispatchEvent = null, now = Date.now } = {}) {
  if (!db || typeof db.prepare !== 'function') throw new Error('预算模块需要数据库连接');
  if (typeof getSetting !== 'function') throw new Error('预算模块需要 getSetting');
  return { db, getSetting, dispatchEvent, now };
}

function counterRowOf(ctx, scopeType, scopeId, periodType, periodKey) {
  return ctx.db
    .prepare(
      `SELECT * FROM ai_usage_counters
       WHERE scope_type = ? AND scope_id = ? AND period_type = ? AND period_key = ?`,
    )
    .get(String(scopeType), Number(scopeId), String(periodType), String(periodKey));
}

function readEnforcement(ctx) {
  return ctx.getSetting('ai_budget_enforcement', '1') !== '0';
}

function budgetUsage(ctx, scopeType, scopeId, periodType, current = ctx.now()) {
  const range = budgetPeriodRange(periodType, current);
  return {
    ...usageFromRow(counterRowOf(ctx, scopeType, scopeId, periodType, range.key)),
    periodType,
    periodKey: range.key,
    resetAtMs: range.resetAtMs,
    resetAt: new Date(range.resetAtMs).toISOString(),
  };
}

function scopePeriodState(ctx, args) {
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

function blockForPeriod(args) {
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

function alertText(args) {
  const { scopeType, name, budget, periodType, level, metric, used, limit, percent } = args;
  const label = scopeLabel(scopeType);
  const metricLabel = metric === 'cost' ? '费用' : 'token';
  const usedText = metric === 'cost' ? `¥${formatBudgetNumber(used)}` : formatBudgetNumber(used);
  const limitText = metric === 'cost' ? `¥${formatBudgetNumber(limit)}` : formatBudgetNumber(limit);
  const percentText = formatBudgetPercent(percent);
  const isHard = level === 'hard';
  const actionText =
    isHard && budget.hardAction === 'reject'
      ? '已达到硬限额，相关请求已被拒绝。'
      : isHard
        ? '已达到硬限额，当前为仅告警模式，请求继续。'
        : '已达到软阈值，请求继续。';
  return {
    label,
    title: `AI 预算告警：${safeName(name, 40)}`,
    message: `${label} ${safeName(name)} ${budgetPeriodLabel(periodType)}${metricLabel}已使用 ${usedText}/${limitText}${
      percentText ? `（${percentText}）` : ''
    }。${actionText}时间：${formatBeijingTime(args.current)}（北京时间）。`,
  };
}

function dispatchBudgetAlert(ctx, args) {
  if (typeof ctx.dispatchEvent !== 'function') return;
  const { scopeType, scopeId, name, periodType, level, current } = args;
  const text = alertText(args);
  try {
    ctx.dispatchEvent({
      eventType: 'ai_budget_alert',
      eventKey: `ai-budget:${scopeType}:${scopeId}:${periodType}:${
        budgetPeriodRange(periodType, current).key
      }:${level}`,
      objectName: `${safeName(name)}（${text.label}）`,
      title: text.title,
      message: text.message,
      minIntervalMinutes: 0,
    });
  } catch {
    /* 通知失败不能影响请求或计数 */
  }
}

function ensureCounterRow(ctx, { scopeType, scopeId, periodType, range, current }) {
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

function claimAlertRow(ctx, { scopeType, scopeId, periodType, range, column, current }) {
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

function maybeDispatchAlert(ctx, args) {
  const { scopeType, scopeId, budget, periodType, row, usage, current, enforcement } = args;
  const tokenBudget = args.tokenBudget ?? true;
  if (!enforcement) return;
  const alert = budgetAlertLevel(budget, { ...usage, periodType }, { enforcement, tokenBudget });
  if (!alert) return;
  const range = budgetPeriodRange(periodType, current);
  const column = alert.level === 'hard' ? 'hard_alert_at' : 'soft_alert_at';
  let changed;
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

function activeBlock(ctx, args) {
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
  if (budget.hardAction === 'warn') return null;
  return blockForPeriod({ scopeType, scopeId, name, periodType, ...state, current });
}

function checkBudgetScope(ctx, args = {}) {
  const { scopeType, scopeId, name, budget, current = ctx.now(), tokenBudget = true } = args;
  if (!budgetIsActive(budget)) return null;
  const enforcement =
    args.enforcement === null || args.enforcement === undefined
      ? readEnforcement(ctx)
      : Boolean(args.enforcement);
  if (!enforcement) return null;
  let worstBlock = null;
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

function assertNonChatAggregateBudget(ctx, aggregate) {
  const block = checkBudgetScope(ctx, {
    scopeType: 'aggregate',
    scopeId: aggregate?.id || 0,
    name: aggregate?.name || '',
    budget: aggregate?.config?.budget,
    tokenBudget: tokenBudgetAppliesToAggregate(aggregate),
  });
  if (block) throw budgetHttpError(block);
}

export function createBudgetModule(deps = {}) {
  const ctx = budgetContext(deps);
  return {
    counterRow: (scopeType, scopeId, periodType, periodKey) =>
      counterRowOf(ctx, scopeType, scopeId, periodType, periodKey),
    readAiBudgetEnforcement: () => readEnforcement(ctx),
    getBudgetUsage: (scopeType, scopeId, periodType, current) =>
      budgetUsage(ctx, scopeType, scopeId, periodType, current),
    checkBudgetScope: (args) =>
      checkBudgetScope(ctx, { ...args, current: args?.current ?? args?.now }),
    maybeDispatchAlert: (args) =>
      maybeDispatchAlert(ctx, { ...args, current: args?.current ?? args?.now }),
    assertNonChatAggregateBudget: (aggregate) => assertNonChatAggregateBudget(ctx, aggregate),
    readBudgetText: (text) => parseAiBudget(text),
  };
}
