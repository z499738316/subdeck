export const BILLING_MODES = ['usage', 'per_request', 'per_unit', 'expression'];
export const BILLING_MODE_LABELS = {
  usage: '按量',
  per_request: '按次',
  per_unit: '按单位',
  expression: '表达式',
};

/** 计费配置行：字段来自资源 JSON/DB，读取前仍由本文件的 Number/isFinite 守卫归一。 */
interface BillingPricingConfig {
  input?: unknown;
  output?: unknown;
  cacheWrite?: unknown;
  cacheRead?: unknown;
  request?: unknown;
  multiplier?: unknown;
  unitSize?: unknown;
  unitPrice?: unknown;
}

/* ----------------------------- 费用计算 ----------------------------- */

export function normalizeBillingMode(value: unknown): string {
  const text = String(value ?? '').trim();
  return BILLING_MODES.includes(text) ? text : 'usage';
}

export function isValidBillingMode(value: unknown): boolean {
  return BILLING_MODES.includes(String(value ?? '').trim());
}

/**
 * 按量模式费用 =（token 费 + 计费请求数 × 请求附加费）× 倍率。
 * 服务端保留未舍入值；调用方负责格式化。
 */
export function usageModeCost(pricing: BillingPricingConfig, totals: Record<string, unknown> = {}) {
  const input = Math.max(0, Number(totals.billableInputTokens) || 0);
  const output = Math.max(0, Number(totals.outputTokens) || 0);
  const cacheRead = Math.max(0, Number(totals.cacheReadTokens) || 0);
  const cacheWrite = Math.max(0, Number(totals.cacheWriteTokens) || 0);
  const requests = Math.max(0, Number(totals.billableRequests) || 0);
  const tokenCost =
    (input * (Number(pricing?.input) || 0) +
      output * (Number(pricing?.output) || 0) +
      cacheWrite * (Number(pricing?.cacheWrite) || 0) +
      cacheRead * (Number(pricing?.cacheRead) || 0)) /
    1_000_000;
  const requestCost = requests * (Number(pricing?.request) || 0);
  const multiplier =
    pricing?.multiplier === undefined || pricing?.multiplier === null
      ? 1
      : Number(pricing.multiplier) || 0;
  return (tokenCost + requestCost) * multiplier;
}

export function perRequestModeCost(pricing: BillingPricingConfig, billableRequests: unknown) {
  return Math.max(0, Number(billableRequests) || 0) * (Number(pricing?.request) || 0);
}

/**
 * 单次请求可信费用上限（元）。超过视为异常用量/坏配置，降级为未知费用，
 * 避免把预算计数写坏或产生 Infinity。
 */
export const MAX_BILLING_COST = 1_000_000_000_000;

/**
 * 按单位模式费用 =（实际单位用量 / 单位数量）× 单位单价 × 倍率。
 * 统一保留 6 位小数，避免浮点尾差进入预算与报表。
 * 非 finite/负数用量或超上限费用返回 null，由调用方标记 costUnknown。
 */
export function perUnitModeCost(pricing: BillingPricingConfig, units: unknown): number | null {
  const quantity = Number(units);
  if (!Number.isFinite(quantity) || quantity < 0) return null;
  const unitSize = Number(pricing?.unitSize);
  const size = Number.isFinite(unitSize) && unitSize > 0 ? unitSize : 1;
  const rawPrice = Number(pricing?.unitPrice);
  const unitPrice = Number.isFinite(rawPrice) && rawPrice > 0 ? rawPrice : 0;
  const rawMultiplier =
    pricing?.multiplier === undefined || pricing?.multiplier === null
      ? 1
      : Number(pricing.multiplier);
  const multiplier = Number.isFinite(rawMultiplier) && rawMultiplier >= 0 ? rawMultiplier : 0;
  const cost = (quantity / size) * unitPrice * multiplier;
  if (!Number.isFinite(cost) || cost < 0 || cost > MAX_BILLING_COST) return null;
  return Math.round(cost * 1_000_000) / 1_000_000;
}
