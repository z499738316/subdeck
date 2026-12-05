import {
  MAX_BILLING_COST,
  billableInputTokens,
  evaluateRequestExpression,
  parseExpression,
  perRequestModeCost,
  perUnitModeCost,
  usageModeCost,
} from '../../../shared/ai/pricing/index.js';
import { AI_BILLING_UNIT_INFO, aiDefaultBillingUnit } from '../../../shared/ai/protocol/index.js';
import { aiBillingScopeForRow, aiEffectivePricingForRow } from '../../../shared/ai/models.js';
import { finiteNonNegative } from './budget-core.js';

/**
 * 归一非对话单位用量。网关传 snake_case（detail 原样），
 * 其他调用方可能传 camelCase；tokens 允许缺省。
 */
export function unitUsageOf(usage = {}) {
  const source =
    usage.units && typeof usage.units === 'object' && !Array.isArray(usage.units)
      ? usage.units
      : {};
  return {
    tokens: finiteNonNegative(source.tokens),
    characters: finiteNonNegative(source.characters),
    audio_seconds: finiteNonNegative(
      source.audio_seconds === undefined ? source.audioSeconds : source.audio_seconds,
    ),
    images: finiteNonNegative(source.images),
    video_seconds: finiteNonNegative(
      source.video_seconds === undefined ? source.videoSeconds : source.video_seconds,
    ),
    requests: finiteNonNegative(source.requests),
  };
}

function unitQuantityOf(unit, units, billableInput, output) {
  if (unit === 'requests') return units.requests > 0 ? units.requests : 1;
  if (unit === 'tokens') {
    return units.tokens > 0 ? units.tokens : billableInput + output;
  }
  return units[unit] || 0;
}

/*
 * 当次费用的唯一舍入/值域出口（AI-3）：6 位小数、有限、不小于 0、不超过单次上限。
 * 按量、按次在此补齐；按单位、表达式沿用各自函数内的同口径舍入。
 */
function normalizeRequestCost(cost) {
  const value = Number(cost);
  if (!Number.isFinite(value) || value < 0 || value > MAX_BILLING_COST) return null;
  return Math.round(value * 1_000_000) / 1_000_000;
}

function perRequestEstimate(pricing) {
  const cost = normalizeRequestCost(perRequestModeCost(pricing, 1));
  if (cost === null) return { cost: null, billable: true, costUnknown: true };
  return { cost, billable: true, costUnknown: false, mode: 'per_request' };
}

function perUnitEstimate({ pricing, resource, row, units, billableInput, output, estimated }) {
  // 只按命中行：行单位/类型默认单位；无行时沿用传入 pricing 的单位（旧调用）。
  const scope = aiBillingScopeForRow(resource?.ai, row);
  const unit = row
    ? scope.unit
    : pricing.unit || aiDefaultBillingUnit(resource?.ai?.modelType || 'chat');
  if (!Object.hasOwn(AI_BILLING_UNIT_INFO, unit)) {
    return { cost: null, billable: true, costUnknown: true };
  }
  const quantity = unitQuantityOf(unit, units, billableInput, output);
  // requests 是兜底单位，即使上游没有返回用量也至少按 1 次可算。
  if (unit !== 'requests' && !(quantity > 0)) {
    return { cost: null, billable: true, costUnknown: true };
  }
  const unitPricing = row ? { ...pricing, unit, unitSize: scope.unitSize } : pricing;
  const cost = perUnitModeCost(unitPricing, quantity);
  if (cost == null) {
    // 非 finite/超上限的用量或费用：按未知处理，绝不能写坏预算。
    return {
      cost: null,
      billable: true,
      costUnknown: true,
      estimated,
      unit,
      unitsQuantity: quantity,
    };
  }
  return {
    cost,
    billable: true,
    costUnknown: false,
    estimated,
    unit,
    unitsQuantity: quantity,
    mode: 'per_unit',
  };
}

function expressionEstimate({
  pricing,
  usage,
  units,
  createdAt,
  protocol,
  path,
  forcedUnknown,
  estimated,
  holidayCalendar = null,
}) {
  if (!pricing.expression) {
    return { cost: null, billable: true, costUnknown: true };
  }
  if (forcedUnknown) {
    return { cost: null, billable: true, costUnknown: true };
  }
  const ast = parseExpression(pricing.expression);
  const result = evaluateRequestExpression(
    ast,
    {
      input: Math.max(0, Number(usage.inputTokens) || 0),
      output: Math.max(0, Number(usage.outputTokens) || 0),
      cacheRead: Math.max(0, Number(usage.cacheReadTokens) || 0),
      cacheWrite: Math.max(0, Number(usage.cacheWriteTokens) || 0),
      protocol,
      path,
      units: {
        ...units,
        audioSeconds: units.audio_seconds,
        videoSeconds: units.video_seconds,
      },
      requests: units.requests,
    },
    createdAt,
    holidayCalendar,
  );
  if (!result.ok) {
    return { cost: null, billable: true, costUnknown: true };
  }
  const cost = Number(result.cost);
  if (!Number.isFinite(cost) || cost < 0 || cost > MAX_BILLING_COST) {
    return { cost: null, billable: true, costUnknown: true };
  }
  const tier = typeof result.tier === 'string' && result.tier ? result.tier : undefined;
  return {
    cost: Math.round(cost * 1_000_000) / 1_000_000,
    billable: true,
    costUnknown: false,
    estimated,
    mode: 'expression',
    ...(tier ? { tier } : {}),
  };
}

function usageEstimate({ pricing, billableInput, output, cacheRead, cacheWrite, estimated }) {
  // 按量模式：四项用量全 0 时不能把费用当成 0（含上游不返回 usage 的成功请求）。
  if (billableInput + output + cacheRead + cacheWrite === 0) {
    return { cost: null, billable: true, costUnknown: true };
  }
  const cost = normalizeRequestCost(
    usageModeCost(pricing, {
      billableInputTokens: billableInput,
      outputTokens: output,
      cacheReadTokens: cacheRead,
      cacheWriteTokens: cacheWrite,
      billableRequests: 1,
    }),
  );
  if (cost === null) return { cost: null, billable: true, costUnknown: true };
  return {
    cost,
    billable: true,
    costUnknown: false,
    estimated,
    mode: 'usage',
  };
}

/** 只按命中行计费：行 configured=true 用行内价格；无行/未配置=未计费（无集群默认）。 */
function requestPricing(resource, row) {
  return row ? aiEffectivePricingForRow(resource?.ai, row) : null;
}

/**
 * 估算单次请求费用。返回 { cost, billable, costUnknown }：
 * - 未配置计费 => cost=null、billable=false、costUnknown=true；
 * - 表达式求值失败 / 缺少必要用量 => cost=null、billable=true、costUnknown=true；
 * - 其他模式 => 数字费用。
 */
function resolveHolidayCalendar(holidayCalendar) {
  if (holidayCalendar !== null && holidayCalendar !== undefined) return holidayCalendar;
  return typeof defaultHolidayCalendarLoader === 'function' ? defaultHolidayCalendarLoader() : null;
}

function usageTotals(usage) {
  return {
    input: Math.max(0, Number(usage.inputTokens) || 0),
    output: Math.max(0, Number(usage.outputTokens) || 0),
    cacheRead: Math.max(0, Number(usage.cacheReadTokens) || 0),
    cacheWrite: Math.max(0, Number(usage.cacheWriteTokens) || 0),
  };
}

let defaultHolidayCalendarLoader = null;

/** 旧门面注入旧 settings 的节假日读取；3.0 显式传入 holidayCalendar。 */
export function setDefaultHolidayCalendarLoader(loader) {
  defaultHolidayCalendarLoader = typeof loader === 'function' ? loader : null;
}

export function estimateRequestCost({
  resource,
  usage = {},
  row = null,
  createdAt,
  protocol,
  path,
  holidayCalendar = null,
} = {}) {
  const pricing = requestPricing(resource, row);
  if (!pricing || !pricing.configured) {
    return { cost: null, billable: false, costUnknown: true };
  }
  const { input, output, cacheRead, cacheWrite } = usageTotals(usage);
  const billableInput = billableInputTokens({ input, cacheRead, protocol, path });
  const units = unitUsageOf(usage);
  const estimated = Boolean(usage.estimated),
    forcedUnknown = Boolean(usage.costUnknown);
  try {
    if (pricing.mode === 'per_request') {
      return perRequestEstimate(pricing);
    }
    if (pricing.mode === 'per_unit') {
      return perUnitEstimate({
        pricing,
        resource,
        row,
        units,
        billableInput,
        output,
        estimated,
      });
    }
    if (pricing.mode === 'expression') {
      return expressionEstimate({
        pricing,
        usage,
        units,
        createdAt,
        protocol,
        path,
        forcedUnknown,
        holidayCalendar: resolveHolidayCalendar(holidayCalendar),
        estimated,
      });
    }
    return usageEstimate({
      pricing,
      billableInput,
      output,
      cacheRead,
      cacheWrite,
      estimated,
    });
  } catch {
    return { cost: null, billable: true, costUnknown: true };
  }
}
