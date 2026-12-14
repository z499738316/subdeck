/*
 * AI 行价格派生：计费模式/单位常量、价格归一、每行价格视图（无集群默认分支）。
 * 从 ai-models.ts 拆出以控制单文件规模；ai-models.ts 再导出，既有 import 不变。
 */

/** 行价格原始值（表单/回读用；configured===true 才计费）。 */
export interface AiPricing {
  mode: AiPricingMode;
  expression: string;
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
  request: number;
  multiplier: number;
  configured: boolean;
  unit?: string;
  unitSize?: number;
  unitPrice?: number;
}

export const AI_PRICING_MODES = ['usage', 'per_request', 'per_unit', 'expression'] as const;
export type AiPricingMode = (typeof AI_PRICING_MODES)[number];

export const AI_BILLING_UNITS = [
  'tokens',
  'characters',
  'audio_seconds',
  'images',
  'video_seconds',
  'requests',
] as const;
export type AiBillingUnit = (typeof AI_BILLING_UNITS)[number];

/** 各模型类型的默认计费单位（与后端 aiDefaultBillingUnit 一致）。 */
export const AI_TYPE_DEFAULT_UNIT: Record<string, AiBillingUnit> = {
  chat: 'tokens',
  embedding: 'tokens',
  rerank: 'tokens',
  tts: 'characters',
  asr: 'audio_seconds',
  image: 'images',
  video: 'video_seconds',
  moderation: 'tokens',
};

/** 各单位默认数量（与后端 aiDefaultBillingUnitSize 一致）。 */
export const AI_UNIT_DEFAULT_SIZE: Record<AiBillingUnit, number> = {
  tokens: 1_000_000,
  characters: 10_000,
  audio_seconds: 60,
  images: 1,
  video_seconds: 1,
  requests: 1,
};

export const AI_BILLING_UNIT_LABELS: Record<AiBillingUnit, string> = {
  tokens: 'tokens',
  characters: '字符',
  audio_seconds: '音频秒',
  images: '张',
  video_seconds: '视频秒',
  requests: '次',
};

/** 行有效价格（12 键归一）。 */
export interface AiEffectivePricing {
  mode: AiPricingMode;
  expression: string;
  unit: AiBillingUnit;
  unitSize: number;
  unitPrice: number;
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
  request: number;
  multiplier: number;
  configured: boolean;
}

/** 价格来源只有「本行」或「未计费」；不再有集群默认分支。 */
export type AiPricingSource = 'row' | 'none';

export function aiDefaultBillingUnit(modelType: string): AiBillingUnit {
  return AI_TYPE_DEFAULT_UNIT[modelType] ?? 'tokens';
}

/** 计费单位是否与模型类型兼容（chat 只允许 tokens）。 */
export function aiBillingUnitCompatible(modelType: string, unit: string): boolean {
  if (modelType === 'chat') return unit === 'tokens';
  const allowed = aiBillingUnitsFor(modelType);
  return allowed.includes(unit as AiBillingUnit);
}

export function aiBillingUnitsFor(modelType: string): AiBillingUnit[] {
  if (modelType === 'chat') return ['tokens'];
  const defaultUnit = aiDefaultBillingUnit(modelType);
  return defaultUnit === 'requests' ? ['requests'] : [defaultUnit, 'requests'];
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function finiteNumber(value: unknown, fallback = 0): number {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function positiveIntegerOr(value: unknown, fallback: number): number {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : fallback;
}

function pricingModeOf(value: unknown): AiPricingMode {
  const text = typeof value === 'string' ? value.trim() : '';
  return (AI_PRICING_MODES as readonly string[]).includes(text) ? (text as AiPricingMode) : 'usage';
}

/**
 * 归一价格对象：不可用单位按类型默认、非法数值归 0/1，
 * 与后端 `resources/ai-config/pricing.js` 的默认值一致。
 */
export function normalizeAiPricing(raw: unknown, modelType: string): AiEffectivePricing {
  const source = asRecord(raw);
  const unit =
    typeof source.unit === 'string' && aiBillingUnitCompatible(modelType, source.unit)
      ? (source.unit as AiBillingUnit)
      : aiDefaultBillingUnit(modelType);
  return {
    mode: pricingModeOf(source.mode),
    expression: typeof source.expression === 'string' ? source.expression : '',
    unit,
    unitSize: positiveIntegerOr(source.unitSize, AI_UNIT_DEFAULT_SIZE[unit]),
    unitPrice: finiteNumber(source.unitPrice),
    input: finiteNumber(source.input),
    output: finiteNumber(source.output),
    cacheWrite: finiteNumber(source.cacheWrite),
    cacheRead: finiteNumber(source.cacheRead),
    request: finiteNumber(source.request),
    multiplier: source.multiplier === undefined ? 1 : finiteNumber(source.multiplier),
    configured: source.configured === true,
  };
}

export interface AiRowPricingView {
  pricing: Partial<AiPricing>;
  effectivePricing: AiEffectivePricing;
  /** true = 行未计费，展示/校验用类型默认值。 */
  pricingInherited: boolean;
  pricingSource: AiPricingSource;
}

/**
 * 行价格视图（01 §3.4）：
 * - 行 `configured===true` → source `row`，按行内值计费；
 * - 否则 source `none`，有效价格为 12 键默认（单位按行类型、价格 0、倍率 1）。
 * 集群默认（ai.pricing）不参与任何分支。
 */
export function aiPricingViewForRow(
  _ai: unknown,
  rawRow: unknown,
  effectiveType: string,
): AiRowPricingView {
  const row = asRecord(rawRow);
  const rawPricing = asRecord(row.pricing);
  const rowPricing = normalizeAiPricing(rawPricing, effectiveType);
  if (rowPricing.configured) {
    return {
      pricing: rawPricing as Partial<AiPricing>,
      effectivePricing: rowPricing,
      pricingInherited: false,
      pricingSource: 'row',
    };
  }
  return {
    pricing: rawPricing as Partial<AiPricing>,
    effectivePricing: normalizeAiPricing({ configured: false }, effectiveType),
    pricingInherited: true,
    pricingSource: 'none',
  };
}
