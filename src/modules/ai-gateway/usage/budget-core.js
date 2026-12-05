/*
 * AI 预算纯规则（B5a）：不访问 DB/设置/通知；3.0 与旧 HTTP 共用。
 */
import { HttpError } from '../../../infra/errors.js';
import {
  budgetPeriodLabel,
  formatBeijingTime,
  formatBudgetNumber,
} from '../../../shared/ai/budget-config.js';
import {
  aiBillingScopeForRow,
  aiEffectivePricingForRow,
  aiModelRows,
} from '../../../shared/ai/models.js';
import { aiDefaultBillingUnit } from '../../../shared/ai/protocol/index.js';

/** 计数与报表只接受有限非负数；NaN/Infinity/负数一律归零。 */
export function finiteNonNegative(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
}

export const AI_BUDGET_SCOPE_LABELS = {
  aggregate: '聚合',
  model: '模型',
};

export function scopeLabel(scopeType) {
  return AI_BUDGET_SCOPE_LABELS[scopeType] || '作用域';
}

export function safeName(value, max = 80) {
  const text = String(value ?? '')
    // eslint-disable-next-line no-control-regex -- 与原 ai-budget.js 一致：过滤 C0/DEL 控制字符
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return '未命名';
  return text.length > max ? `${text.slice(0, Math.max(0, max - 1))}…` : text;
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

/** token 预算只对 token 计费语义生效。 */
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

export function tokenBudgetAppliesToAggregate() {
  return true;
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

/** 构造入站协议无关的 429；由调用方按 Anthropic/OpenAI 信封输出。 */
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
