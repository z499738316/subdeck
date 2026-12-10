/*
 * AI 模型行级计费（P1a 第三轮）：行 pricing 存储归一与有效计费派生。
 *
 * 唯一规则（2026-11-26 冻结）：
 * - 计费只属于模型行：行 pricing 缺省 / {} / 非对象 / configured !== true → 未计费；
 * - configured === true → 使用行内值（不逐字段合并）；
 * - 无集群默认计费、无继承；资源级 ai_pricing_* 仅旧数据/回滚读取；
 * - 单位按行有效类型：行未填/不兼容时取类型默认；
 * - 未计费仍记录单位用量，但不产生费用（沿用现状未配置语义）。
 *
 * 本模块只依赖 shared/ai/protocol 的纯函数；models.js 复用并再导出。
 */
import {
  aiBillingUnitCompatible,
  aiDefaultBillingUnit,
  aiDefaultBillingUnitSize,
  normalizeAiBillingUnit,
  normalizeAiModelType,
} from './protocol/index.js';
import { isPlainObject } from '../object.js';
import type {
  AiBillingRow,
  AiBillingScope,
  AiEffectivePricing,
  AiRowPricing,
} from '../../types/ai.js';

/** 行级 pricing 只允许的 12 个键（顺序即保存/快照归一顺序）。 */
export const AI_ROW_PRICING_KEYS = Object.freeze([
  'mode',
  'unit',
  'unitSize',
  'unitPrice',
  'input',
  'output',
  'cacheWrite',
  'cacheRead',
  'request',
  'multiplier',
  'configured',
  'expression',
]);

function pricingNumber(value: unknown, fallback = 0) {
  if (value === undefined || value === null || value === '') return fallback;
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function pricingMultiplier(value: unknown) {
  return value === undefined || value === null ? 1 : pricingNumber(value, 0);
}

function pricingMode(value: unknown) {
  const text = typeof value === 'string' ? value.trim() : '';
  return text === 'per_request' || text === 'per_unit' || text === 'expression' ? text : 'usage';
}

function pricingExpression(value: unknown) {
  return typeof value === 'string' ? value : '';
}

/**
 * 读取/序列化容错：只保留 12 个已知键，值原样保留（不填默认值）。
 * 空对象/非对象返回 null，表示行未配置计费。
 */
export function aiStoredRowPricing(value: unknown): AiRowPricing | null {
  if (!isPlainObject(value)) return null;
  const out: Record<string, unknown> = {};
  for (const key of AI_ROW_PRICING_KEYS) {
    if (value[key] !== undefined) out[key] = value[key];
  }
  return Object.keys(out).length ? out : null;
}

/** 行是否显式启用计费（仅 configured === true 生效）。 */
export function aiRowPricingConfigured(row: AiBillingRow | null | undefined) {
  return isPlainObject(row?.pricing) && row.pricing.configured === true;
}

function rowScope(row: AiBillingRow | null | undefined) {
  const rowType = normalizeAiModelType(row?.effectiveType || row?.type);
  const pricing: Record<string, unknown> = isPlainObject(row?.pricing) ? row.pricing : {};
  return { rowType, pricing };
}

/**
 * 计费单位作用域（只按行）：
 * - 行 configured === true：按行有效类型校验并采用行 unit/unitSize，未填/不兼容按类型默认；
 * - 行未计费：单位仍按类型默认（展示/单位用量用，不产生费用）。
 */
export function aiBillingScopeForRow(
  ai: unknown,
  row: AiBillingRow | null | undefined,
): AiBillingScope {
  void ai;
  const { rowType, pricing } = rowScope(row);
  const fallbackUnit = aiDefaultBillingUnit(rowType);
  const configured = pricing.configured === true;
  const requested = normalizeAiBillingUnit(pricing.unit, fallbackUnit);
  const unit = aiBillingUnitCompatible(rowType, requested) ? requested : fallbackUnit;
  const size = Number(pricing.unitSize);
  return {
    type: rowType,
    unit,
    unitSize:
      configured && Number.isSafeInteger(size) && size > 0
        ? size
        : aiDefaultBillingUnitSize(rowType, unit),
    usesResourceUnit: false,
    usesRowUnit: configured,
  };
}

/**
 * 有效 pricing（归一后的 12 键对象）：
 * - 行 configured === true → 行值 + 行级默认；
 * - 否则 configured=false（未配置计费），数值为 0、倍率 1、单位按类型默认。
 */
export function aiEffectivePricingForRow(
  ai: unknown,
  row: AiBillingRow | null | undefined,
): AiEffectivePricing {
  const scope = aiBillingScopeForRow(ai, row);
  const pricing: Record<string, unknown> = isPlainObject(row?.pricing) ? row.pricing : {};
  if (pricing.configured === true) {
    return {
      mode: pricingMode(pricing.mode),
      unit: scope.unit,
      unitSize: scope.unitSize,
      unitPrice: pricingNumber(pricing.unitPrice),
      input: pricingNumber(pricing.input),
      output: pricingNumber(pricing.output),
      cacheWrite: pricingNumber(pricing.cacheWrite),
      cacheRead: pricingNumber(pricing.cacheRead),
      request: pricingNumber(pricing.request),
      multiplier: pricingMultiplier(pricing.multiplier),
      configured: true,
      expression: pricingExpression(pricing.expression),
    };
  }
  return {
    mode: pricingMode(pricing.mode),
    unit: scope.unit,
    unitSize: scope.unitSize,
    unitPrice: 0,
    input: 0,
    output: 0,
    cacheWrite: 0,
    cacheRead: 0,
    request: 0,
    multiplier: 1,
    configured: false,
    expression: pricingExpression(pricing.expression),
  };
}
