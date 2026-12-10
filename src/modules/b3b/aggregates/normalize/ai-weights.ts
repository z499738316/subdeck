/*
 * AI 聚合切换策略与模型权重归一化（S4-3 从 src/aggregates.js 搬移，函数体未改）。
 * 写入路径（normalize/ai.js）与读取路径（aggregates.js 的 rowToAggregate）共用。
 */
import {
  AI_STRATEGIES,
  DEFAULT_AI_MODEL_WEIGHT,
  LEGACY_AI_STRATEGIES,
  MAX_AI_MODEL_WEIGHT,
  MIN_AI_MODEL_WEIGHT,
} from './constants.js';

export function normalizeAiStrategy(value: unknown, fallback = 'weighted'): unknown {
  if (AI_STRATEGIES.has(value)) return value;
  if (LEGACY_AI_STRATEGIES.has(value)) return 'weighted';
  return fallback;
}

export function isLegacyAiStrategy(value: unknown): boolean {
  return LEGACY_AI_STRATEGIES.has(value);
}

/**
 * 解析单个模型权重。空值（未配置 / null / 空字符串）按默认 10 处理且不告警；
 * 其余不合法的数字（0、负数、小数、>100、非数字、布尔、对象等）同样回退 10，
 * 但会标记 invalid 供写入路径生成 warning。
 */
function readAiModelWeight(value: unknown): { weight: number; invalid: boolean } {
  if (value === undefined || value === null) {
    return { weight: DEFAULT_AI_MODEL_WEIGHT, invalid: false };
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return { weight: DEFAULT_AI_MODEL_WEIGHT, invalid: false };
    const parsed = Number(trimmed);
    if (
      Number.isInteger(parsed) &&
      parsed >= MIN_AI_MODEL_WEIGHT &&
      parsed <= MAX_AI_MODEL_WEIGHT
    ) {
      return { weight: parsed, invalid: false };
    }
    return { weight: DEFAULT_AI_MODEL_WEIGHT, invalid: true };
  }
  if (typeof value === 'number') {
    if (Number.isInteger(value) && value >= MIN_AI_MODEL_WEIGHT && value <= MAX_AI_MODEL_WEIGHT) {
      return { weight: value, invalid: false };
    }
    return { weight: DEFAULT_AI_MODEL_WEIGHT, invalid: true };
  }
  // 布尔、数组、对象等不能隐式转成有效权重。
  return { weight: DEFAULT_AI_MODEL_WEIGHT, invalid: true };
}

interface WeightOptions {
  modelNames?: Map<unknown, string> | null;
  warn?: ((message: string) => void) | null;
}

/**
 * 按 modelIds 生成有效权重表：
 * - 只为已选模型保留条目，未选中的权重静默丢弃；
 * - 缺省 / 空值按 10，非法值回退 10；
 * - 传入 warn 时才输出 warning，读取路径保持静默。
 */
export function normalizeAiModelWeights(
  modelIds: unknown[],
  rawWeights: Record<string, unknown> | null | undefined,
  { modelNames = null, warn = null }: WeightOptions = {},
): Record<string, number> {
  const weights: Record<string, number> = {};
  let source: Record<string, unknown> = {};
  if (rawWeights !== undefined && rawWeights !== null) {
    if (typeof rawWeights !== 'object' || Array.isArray(rawWeights)) {
      if (warn) warn('模型权重格式不正确，已使用默认权重 10');
    } else {
      source = rawWeights;
    }
  }
  for (const id of modelIds) {
    const key = String(id);
    const parsed = readAiModelWeight(source[key]);
    weights[key] = parsed.weight;
    if (parsed.invalid && warn) {
      const name = modelNames?.get(id) || `#${id}`;
      warn(`「${name}」的权重不合法，已使用默认权重 10`);
    }
  }
  return weights;
}
