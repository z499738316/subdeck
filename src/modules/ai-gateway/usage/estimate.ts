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
import type { AiEffectivePricing, AiExprNode, AiModelRow, AiUsageRow } from '../../../types/ai.js';

/** units 来自网关 detail JSON：逐字段读取仍由 finiteNonNegative/Number 归一。 */
interface UsageUnitsInput {
  tokens?: unknown;
  characters?: unknown;
  audio_seconds?: unknown;
  audioSeconds?: unknown;
  images?: unknown;
  video_seconds?: unknown;
  videoSeconds?: unknown;
  requests?: unknown;
}

/** 计费输入（网关 detail 与访问日志重建共用）；字段全部来自不可信 JSON。 */
interface UsageInput {
  units?: UsageUnitsInput | null;
  inputTokens?: unknown;
  outputTokens?: unknown;
  cacheReadTokens?: unknown;
  cacheWriteTokens?: unknown;
  estimated?: unknown;
  costUnknown?: unknown;
}

/** unitUsageOf 的归一结果：固定六个计量列（外加计费单位键的回退读取）。 */
interface UnitUsage {
  tokens: number;
  characters: number;
  audio_seconds: number;
  images: number;
  video_seconds: number;
  requests: number;
  [key: string]: number;
}

/** 资源视图：只读取模型类型；计费作用域仍由 aiBillingScopeForRow 按行归一。 */
interface EstimateResource {
  ai?: { modelType?: string } | null;
}

/** 单次费用估算结果（三态：cost/billable/costUnknown）。 */
interface CostEstimate {
  cost: number | null;
  billable: boolean;
  costUnknown: boolean;
  mode?: string;
  estimated?: boolean;
  unit?: string;
  unitsQuantity?: number;
  tier?: string;
}

interface PerUnitArgs {
  pricing: AiEffectivePricing;
  resource: EstimateResource | null | undefined;
  row: AiModelRow | null;
  units: UnitUsage;
  billableInput: number;
  output: number;
  estimated: boolean;
}

interface ExpressionArgs {
  pricing: AiEffectivePricing;
  usage: UsageInput;
  units: UnitUsage;
  billingUnit: string;
  chatRow: boolean;
  createdAt: unknown;
  protocol: unknown;
  path: unknown;
  forcedUnknown: boolean;
  estimated: boolean;
  holidayCalendar?: unknown;
}

interface UsageEstimateArgs {
  pricing: AiEffectivePricing;
  billableInput: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  estimated: boolean;
}

interface EstimateRequestArgs {
  resource?: EstimateResource | null;
  usage?: UsageInput;
  row?: AiModelRow | null;
  createdAt?: unknown;
  protocol?: unknown;
  path?: unknown;
  holidayCalendar?: unknown;
}

/** 表达式求值 seam：共享签名把 calendar 标为 AiHolidayCalendar，运行期注入值允许
 *  null/undefined（resolveHolidayDay 以 calendar?.years?.get 容错），只放宽形参类型。 */
type RequestExpressionEvaluator = (
  ast: AiExprNode,
  usage: AiUsageRow,
  createdAt: unknown,
  calendar: unknown,
) => ReturnType<typeof evaluateRequestExpression>;

const evaluateExpression = evaluateRequestExpression as RequestExpressionEvaluator;

/**
 * 归一非对话单位用量。网关传 snake_case（detail 原样），
 * 其他调用方可能传 camelCase；tokens 允许缺省。
 */
export function unitUsageOf(usage: UsageInput = {}): UnitUsage {
  // 边界：units 由原 typeof/Array.isArray 守卫判定；断言只描述对象读取形状。
  const source: UsageUnitsInput =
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

function unitQuantityOf(
  unit: string,
  units: UnitUsage,
  billableInput: number,
  output: number,
): number {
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
function normalizeRequestCost(cost: unknown): number | null {
  const value = Number(cost);
  if (!Number.isFinite(value) || value < 0 || value > MAX_BILLING_COST) return null;
  return Math.round(value * 1_000_000) / 1_000_000;
}

function perRequestEstimate(pricing: AiEffectivePricing): CostEstimate {
  const cost = normalizeRequestCost(perRequestModeCost(pricing, 1));
  if (cost === null) return { cost: null, billable: true, costUnknown: true };
  return { cost, billable: true, costUnknown: false, mode: 'per_request' };
}

function perUnitEstimate({
  pricing,
  resource,
  row,
  units,
  billableInput,
  output,
  estimated,
}: PerUnitArgs): CostEstimate {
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

function expressionUnits(units: UnitUsage, chatRow: boolean) {
  if (chatRow) {
    return {
      tokens: 0,
      characters: 0,
      audio_seconds: 0,
      audioSeconds: 0,
      images: 0,
      video_seconds: 0,
      videoSeconds: 0,
      requests: 0,
    };
  }
  return {
    ...units,
    audioSeconds: units.audio_seconds,
    videoSeconds: units.video_seconds,
  };
}

function expressionEstimate({
  pricing,
  usage,
  units,
  billingUnit,
  chatRow,
  createdAt,
  protocol,
  path,
  forcedUnknown,
  estimated,
  holidayCalendar = null,
}: ExpressionArgs): CostEstimate {
  if (!pricing.expression) {
    return { cost: null, billable: true, costUnknown: true };
  }
  if (forcedUnknown) {
    return { cost: null, billable: true, costUnknown: true };
  }
  const ast = parseExpression(pricing.expression);
  const scopedUnits = expressionUnits(units, chatRow);
  const result = evaluateExpression(
    ast,
    {
      input: Math.max(0, Number(usage.inputTokens) || 0),
      output: Math.max(0, Number(usage.outputTokens) || 0),
      cacheRead: Math.max(0, Number(usage.cacheReadTokens) || 0),
      cacheWrite: Math.max(0, Number(usage.cacheWriteTokens) || 0),
      protocol,
      path,
      ...(billingUnit ? { billingUnit } : {}),
      units: scopedUnits,
      requests: scopedUnits.requests,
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

function usageEstimate({
  pricing,
  billableInput,
  output,
  cacheRead,
  cacheWrite,
  estimated,
}: UsageEstimateArgs): CostEstimate {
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
function requestPricing(
  resource: EstimateResource | null | undefined,
  row: AiModelRow | null,
): AiEffectivePricing | null {
  return row ? aiEffectivePricingForRow(resource?.ai, row) : null;
}

/**
 * 估算单次请求费用。返回 { cost, billable, costUnknown }：
 * - 未配置计费 => cost=null、billable=false、costUnknown=true；
 * - 表达式求值失败 / 缺少必要用量 => cost=null、billable=true、costUnknown=true；
 * - 其他模式 => 数字费用。
 */
function resolveHolidayCalendar(holidayCalendar: unknown): unknown {
  if (holidayCalendar !== null && holidayCalendar !== undefined) return holidayCalendar;
  return typeof defaultHolidayCalendarLoader === 'function' ? defaultHolidayCalendarLoader() : null;
}

function usageTotals(usage: UsageInput): {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
} {
  return {
    input: Math.max(0, Number(usage.inputTokens) || 0),
    output: Math.max(0, Number(usage.outputTokens) || 0),
    cacheRead: Math.max(0, Number(usage.cacheReadTokens) || 0),
    cacheWrite: Math.max(0, Number(usage.cacheWriteTokens) || 0),
  };
}

let defaultHolidayCalendarLoader: (() => unknown) | null = null;

/** 旧门面注入旧 settings 的节假日读取；3.0 显式传入 holidayCalendar。 */
export function setDefaultHolidayCalendarLoader(loader: unknown): void {
  // 边界：注入 seam 在共享类型里是 unknown；原 typeof 守卫保持，只把函数类型声明为无参读取。
  defaultHolidayCalendarLoader = typeof loader === 'function' ? (loader as () => unknown) : null;
}

function expressionModeEstimate(
  pricing: AiEffectivePricing,
  usage: UsageInput,
  units: UnitUsage,
  resource: EstimateResource | null | undefined,
  row: AiModelRow | null,
  options: Omit<ExpressionArgs, 'pricing' | 'usage' | 'units' | 'billingUnit' | 'chatRow'>,
): CostEstimate {
  const chatRow = row?.effectiveType === 'chat';
  const billingUnit = row && !chatRow ? aiBillingScopeForRow(resource?.ai, row).unit : '';
  return expressionEstimate({
    pricing,
    usage,
    units,
    billingUnit,
    chatRow,
    ...options,
  });
}

export function estimateRequestCost({
  resource,
  usage = {},
  row = null,
  createdAt,
  protocol,
  path,
  holidayCalendar = null,
}: EstimateRequestArgs = {}): CostEstimate {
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
      return expressionModeEstimate(pricing, usage, units, resource, row, {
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
