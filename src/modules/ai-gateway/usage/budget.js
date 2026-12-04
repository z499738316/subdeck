import { db, getSetting } from '../../../db.js';
import { HttpError } from '../../../errors.js';
import { dispatchEvent } from '../../../notifications.js';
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
import { aiDefaultBillingUnit } from '../../../shared/ai/protocol/index.js';
import {
  aiBillingScopeForRow,
  aiEffectivePricingForRow,
  aiModelRows,
} from '../../../shared/ai/models.js';

/** 计数与报表只接受有限非负数；NaN/Infinity/负数一律归零。 */
export function finiteNonNegative(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
}

export const AI_BUDGET_SCOPE_LABELS = {
  aggregate: '聚合',
  model: '模型',
};

function scopeLabel(scopeType) {
  return AI_BUDGET_SCOPE_LABELS[scopeType] || '作用域';
}

function safeName(value, max = 80) {
  const text = String(value ?? '')
    // eslint-disable-next-line no-control-regex -- 与原 ai-budget.js 一致：过滤 C0/DEL 控制字符
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return '未命名';
  return text.length > max ? `${text.slice(0, Math.max(0, max - 1))}…` : text;
}

export function counterRow(scopeType, scopeId, periodType, periodKey) {
  return db
    .prepare(
      `SELECT * FROM ai_usage_counters
       WHERE scope_type = ? AND scope_id = ? AND period_type = ? AND period_key = ?`,
    )
    .get(String(scopeType), Number(scopeId), String(periodType), String(periodKey));
}

export function usageFromRow(row) {
  const tokensIn = finiteNonNegative(row?.tokens_in);
  const tokensOut = finiteNonNegative(row?.tokens_out);
  return {
    tokensIn,
    tokensOut,
    tokens: tokensIn + tokensOut,
    requests: finiteNonNegative(row?.requests),
    billableRequests: finiteNonNegative(row?.billable_requests),
    cost: finiteNonNegative(row?.cost),
    costUnknown: finiteNonNegative(row?.cost_unknown),
    characters: finiteNonNegative(row?.characters),
    audioSeconds: finiteNonNegative(row?.audio_seconds),
    images: finiteNonNegative(row?.images),
    videoSeconds: finiteNonNegative(row?.video_seconds),
    estimatedRequests: finiteNonNegative(row?.estimated_requests),
    softAlertAt: row?.soft_alert_at || '',
    hardAlertAt: row?.hard_alert_at || '',
    updatedAt: row?.updated_at || '',
  };
}

export function readAiBudgetEnforcement() {
  return getSetting('ai_budget_enforcement', '1') !== '0';
}

/**
 * token 预算只对 token 计费语义生效：
 * - chat 仍恒适用（沿用改造前语义）；
 * - 非对话按命中行有效类型/有效 pricing 判断（只有行价，无集群默认）：
 *   embedding/rerank/moderation 默认单位为 tokens；
 *   per_unit 时以命中行单位为准；per_request / expression 不参与 token 拦截；
 * - 未传行且模型名未命中时按资源级类型默认（旧调用等价）。
 */
export function tokenBudgetAppliesToModel(resource, model = '', row = null) {
  const ai = resource?.ai || {};
  const name = String(model ?? '').trim();
  const target =
    row ||
    (name
      ? aiModelRows(ai).find((item) => item.mappings.includes(name) || item.model === name)
      : null) ||
    null;
  const modelType = target ? target.effectiveType : ai.modelType || 'chat';
  if (modelType === 'chat') return true;
  const pricing = target ? aiEffectivePricingForRow(ai, target) : null;
  if (pricing?.configured) {
    if (pricing.mode === 'per_request' || pricing.mode === 'expression') return false;
    if (pricing.mode === 'per_unit') {
      const scope = aiBillingScopeForRow(ai, target);
      return scope.unit === 'tokens';
    }
  }
  return aiDefaultBillingUnit(modelType) === 'tokens';
}

/** 聚合 token 预算恒参与判定：混合类型聚合没有 scene；非 token 类型 usage.tokens 为 0。 */
export function tokenBudgetAppliesToAggregate() {
  return true;
}

export function getBudgetUsage(scopeType, scopeId, periodType, now = Date.now()) {
  const range = budgetPeriodRange(periodType, now);
  return {
    ...usageFromRow(counterRow(scopeType, scopeId, periodType, range.key)),
    periodType,
    periodKey: range.key,
    resetAtMs: range.resetAtMs,
    resetAt: new Date(range.resetAtMs).toISOString(),
  };
}

function scopePeriodState({
  scopeType,
  scopeId,
  budget,
  periodType,
  now,
  enforcement,
  tokenBudget,
}) {
  const range = budgetPeriodRange(periodType, now);
  const row = counterRow(scopeType, scopeId, periodType, range.key);
  const usage = usageFromRow(row);
  const evaluated = evaluateBudgetUsage(
    budget,
    { ...usage, periodType },
    { enforcement, tokenBudget },
  );
  return { range, row, usage, evaluated };
}

function blockForPeriod({ scopeType, scopeId, name, periodType, range, usage, evaluated, now }) {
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
    retryAfter: budgetRetryAfterSeconds(range.resetAtMs, now),
  };
}

/**
 * 检查一个作用域当前是否触发硬限额。返回 null 或阻断描述。
 * 只在 budget.enabled 且至少一个上限非空、且全局执行开启时生效。
 */
export function checkBudgetScope({
  scopeType,
  scopeId,
  name,
  budget,
  now = Date.now(),
  enforcement = null,
  tokenBudget = true,
} = {}) {
  if (!budgetIsActive(budget)) return null;
  const enabled = enforcement === null ? readAiBudgetEnforcement() : Boolean(enforcement);
  if (!enabled) return null;
  let worstBlock = null;
  for (const periodType of ['day', 'month']) {
    const state = scopePeriodState({
      scopeType,
      scopeId,
      budget,
      periodType,
      now,
      enforcement: enabled,
      tokenBudget,
    });
    if (!state.evaluated.active || !state.evaluated.exhausted) continue;
    // warn：只告警不拒绝；告警在计数后统一处理，这里保证达到时也有一次。
    maybeDispatchAlert({
      scopeType,
      scopeId,
      name,
      budget,
      periodType,
      row: state.row,
      usage: state.usage,
      now,
      enforcement: enabled,
      tokenBudget,
    });
    if (budget.hardAction === 'warn') continue;
    const candidate = blockForPeriod({ scopeType, scopeId, name, periodType, ...state, now });
    if (!worstBlock || (candidate.percent ?? 0) > (worstBlock.percent ?? 0)) {
      worstBlock = candidate;
    }
  }
  return worstBlock;
}

export function budgetBlockMessage(block) {
  if (!block) return 'AI 预算已达上限';
  const metricLabel = block.metric === 'cost' ? '费用' : 'token';
  const used =
    block.metric === 'cost' ? `¥${formatBudgetNumber(block.used)}` : formatBudgetNumber(block.used);
  const limit =
    block.metric === 'cost'
      ? `¥${formatBudgetNumber(block.limit)}`
      : formatBudgetNumber(block.limit);
  return `AI ${scopeLabel(block.scopeType)}预算已达上限：${block.name} ${budgetPeriodLabel(
    block.periodType,
  )} ${metricLabel} ${used}/${limit}，将于 ${formatBeijingTime(block.resetAtMs)}（北京时间）重置`;
}

function dispatchBudgetAlert({
  scopeType,
  scopeId,
  name,
  budget,
  periodType,
  level,
  metric,
  used,
  limit,
  percent,
  now,
}) {
  const label = scopeLabel(scopeType);
  const periodText = budgetPeriodLabel(periodType);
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
  const title = `AI 预算告警：${safeName(name, 40)}`;
  const message = `${label} ${safeName(name)} ${periodText}${metricLabel}已使用 ${usedText}/${limitText}${
    percentText ? `（${percentText}）` : ''
  }。${actionText}时间：${formatBeijingTime(now)}（北京时间）。`;
  try {
    dispatchEvent({
      eventType: 'ai_budget_alert',
      eventKey: `ai-budget:${scopeType}:${scopeId}:${periodType}:${
        budgetPeriodRange(periodType, now).key
      }:${level}`,
      objectName: `${safeName(name)}（${label}）`,
      title,
      message,
      minIntervalMinutes: 0,
    });
  } catch {
    /* 通知失败不能影响请求或计数 */
  }
}

/**
 * 计数后按最新用量判断是否达到软阈值/硬限额；每类每周期最多一次。
 * 通过条件 UPDATE 抢占告警标记，多请求并发时只有一个会发送。
 */
export function maybeDispatchAlert({
  scopeType,
  scopeId,
  name,
  budget,
  periodType,
  row,
  usage,
  now,
  enforcement,
  tokenBudget = true,
}) {
  if (!enforcement) return;
  const alert = budgetAlertLevel(budget, { ...usage, periodType }, { enforcement, tokenBudget });
  if (!alert) return;
  const range = budgetPeriodRange(periodType, now);
  const column = alert.level === 'hard' ? 'hard_alert_at' : 'soft_alert_at';
  const nowIso = new Date(now).toISOString();
  let changed;
  try {
    // 零额度/首次请求可能在计数行创建前就命中硬限额；先补零行，
    // 否则 UPDATE 无行可改，告警标记永远写不进去。
    if (!row) {
      db.prepare(
        `INSERT OR IGNORE INTO ai_usage_counters
           (scope_type, scope_id, period_type, period_key, tokens_in, tokens_out,
            requests, billable_requests, cost, cost_unknown, updated_at)
         VALUES (?, ?, ?, ?, 0, 0, 0, 0, 0, 0, ?)`,
      ).run(String(scopeType), Number(scopeId), String(periodType), range.key, nowIso);
    }
    changed = db
      .prepare(
        `UPDATE ai_usage_counters SET ${column} = ?
         WHERE scope_type = ? AND scope_id = ? AND period_type = ? AND period_key = ?
           AND ${column} IS NULL`,
      )
      .run(nowIso, String(scopeType), Number(scopeId), String(periodType), range.key).changes;
  } catch {
    return;
  }
  if (!changed) return;
  dispatchBudgetAlert({
    scopeType,
    scopeId,
    name,
    budget,
    periodType,
    level: alert.level,
    metric: alert.metric,
    used: alert.used,
    limit: alert.limit,
    percent: alert.percent,
    now,
  });
}

/**
 * 构造入站协议无关的 429。server.js 会按 Anthropic/OpenAI 入站结构输出，
 * 并带上 Retry-After（≤86400）与 resetAt；消息只含作用域名/周期/用量。
 */
export function budgetHttpError(block) {
  return new HttpError(429, budgetBlockMessage(block), {
    code: 'ai_budget_exceeded',
    budget: {
      scope: block.scopeType,
      scopeId: block.scopeId,
      period: block.periodType,
      metric: block.metric,
      used: block.used,
      limit: block.limit,
      resetAt: block.resetAt,
    },
    headers: {
      'Retry-After': String(block.retryAfter),
      'X-Budget-Reset-At': block.resetAt,
    },
    error: {
      code: 'ai_budget_exceeded',
      resetAt: block.resetAt,
      retryAfter: block.retryAfter,
    },
  });
}

/**
 * 非对话聚合预算前置检查：ASR 需要在读取 25MB body 之前就拒绝。
 * 从 constants.js 移入本文件，避免纯测试/常量路径经预算带入通知/DB 依赖。
 */
export function assertNonChatAggregateBudget(aggregate) {
  const block = checkBudgetScope({
    scopeType: 'aggregate',
    scopeId: aggregate?.id || 0,
    name: aggregate?.name || '',
    budget: aggregate?.config?.budget,
    tokenBudget: tokenBudgetAppliesToAggregate(aggregate),
  });
  if (block) throw budgetHttpError(block);
}

/** 供测试使用：解析存储文本，避免测试重复实现 JSON 解析。 */
export function readBudgetText(text) {
  return parseAiBudget(text);
}
