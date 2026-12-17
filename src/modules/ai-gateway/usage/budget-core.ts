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
import type { AiModelRow } from '../../../types/ai.js';
import type { SqlRow } from '../../../types/db.js';

/** 预算块与错误信封共用的只读视图（由计数工厂在运行期产出）。 */
interface BudgetBlockView {
  scopeType: string | undefined;
  scopeId: unknown;
  name: string;
  periodType: string;
  metric: string;
  used: number;
  limit: number | null;
  percent?: number | null;
  resetAtMs: number;
  resetAt: string;
  retryAfter: number;
}

/** ai_usage_counters 行（SELECT *；数值列继续由 Number/isFinite 归一）。 */
interface UsageCounterRow extends SqlRow {
  tokens_in: number | null;
  tokens_out: number | null;
  requests: number | null;
  billable_requests: number | null;
  cost: number | null;
  cost_unknown: number | null;
  characters: number | null;
  audio_seconds: number | null;
  images: number | null;
  video_seconds: number | null;
  estimated_requests: number | null;
  soft_alert_at: string | null;
  hard_alert_at: string | null;
  updated_at: string | null;
}

/** 用量视图：计数工厂与本文件共用同一形状，字段均为已归一数值/文本。 */
interface UsageTotals {
  tokensIn: number;
  tokensOut: number;
  tokens: number;
  requests: number;
  billableRequests: number;
  cost: number;
  costUnknown: number;
  characters: number;
  audioSeconds: number;
  images: number;
  videoSeconds: number;
  estimatedRequests: number;
  softAlertAt: string;
  hardAlertAt: string;
  updatedAt: string;
}

/** 资源视图：ai 来自资源行 JSON，读取处继续用 aiModelRows/aiDefaultBillingUnit 归一。 */
interface TokenBudgetResource {
  ai?: { modelType?: string; models?: unknown; model?: unknown } | null;
}

/** 计数与报表只接受有限非负数；NaN/Infinity/负数一律归零。 */
export function finiteNonNegative(value: unknown): number {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
}

export const AI_BUDGET_SCOPE_LABELS: Record<string, string> = {
  aggregate: '聚合',
  model: '模型',
  key: '密钥',
};

export function scopeLabel(scopeType: string | undefined): string {
  // 边界：scopeType 来自调用方选项包，未传时 JS 以 'undefined' 键读取并回退「作用域」；
  // 断言只把该读取描述为 string 索引，运行期值不变。
  return AI_BUDGET_SCOPE_LABELS[scopeType as string] || '作用域';
}

export function safeName(value: unknown, max = 80): string {
  const text = String(value ?? '')
    // eslint-disable-next-line no-control-regex -- 与原 ai-budget.js 一致：过滤 C0/DEL 控制字符
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return '未命名';
  return text.length > max ? `${text.slice(0, Math.max(0, max - 1))}…` : text;
}

export function usageFromRow(row: unknown): UsageTotals {
  // 边界：row 来自 SQLite 查询结果（SELECT *）；可选链保留原 row?.x 语义（null/非对象读出的
  // 属性同为 undefined），数值仍由 finiteNonNegative 归一。
  const source = row as UsageCounterRow | null | undefined;
  const tokensIn = finiteNonNegative(source?.tokens_in);
  const tokensOut = finiteNonNegative(source?.tokens_out);
  return {
    tokensIn,
    tokensOut,
    tokens: tokensIn + tokensOut,
    requests: finiteNonNegative(source?.requests),
    billableRequests: finiteNonNegative(source?.billable_requests),
    cost: finiteNonNegative(source?.cost),
    costUnknown: finiteNonNegative(source?.cost_unknown),
    characters: finiteNonNegative(source?.characters),
    audioSeconds: finiteNonNegative(source?.audio_seconds),
    images: finiteNonNegative(source?.images),
    videoSeconds: finiteNonNegative(source?.video_seconds),
    estimatedRequests: finiteNonNegative(source?.estimated_requests),
    softAlertAt: source?.soft_alert_at || '',
    hardAlertAt: source?.hard_alert_at || '',
    updatedAt: source?.updated_at || '',
  };
}

/** token 预算只对 token 计费语义生效。 */
export function tokenBudgetAppliesToModel(
  resource: TokenBudgetResource | null | undefined,
  model: unknown = '',
  row: AiModelRow | null = null,
): boolean {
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

/** 聚合级预算始终按 token 口径适用；resource 形参只为对齐调用方旧签名（运行期忽略）。 */
export function tokenBudgetAppliesToAggregate(resource?: unknown): boolean;
export function tokenBudgetAppliesToAggregate() {
  return true;
}

export function budgetBlockMessage(block: BudgetBlockView | null | undefined): string {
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
export function budgetHttpError(block: BudgetBlockView): HttpError {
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
