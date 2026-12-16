import type { AiBudget } from '@/lib/ai-model-budget';
import type { AiEndpoint } from '@/lib/ai-endpoints';
import type { ResourceAi } from '@/lib/contracts/generated';
import type { ResourceView } from '@/lib/contracts/generated';
import {
  chatProtocolOfEndpoints,
  compatibleEndpointsForType,
  defaultEndpointValuesForType,
  fallbackEndpointsForType,
  normalizeEndpointValues,
} from '@/lib/ai-endpoints';
import {
  AI_MODEL_TYPES,
  AI_UNIT_DEFAULT_SIZE,
  aiBillingUnitCompatible,
  normalizeAiModelEntry,
  type AiModelTypeValue,
} from '@/lib/ai-models';
import { mappingsOf } from '@/lib/ai-model-mappings';
import { readRowBudget } from '@/lib/ai-model-budget';
import { defaultBillingUnit, defaultUnitSize, normalizeModelType } from './constants';
import { normalizeThinkingPolicy } from './thinking-policy';
import type {
  AiModelFormValues,
  AiModelRowValues,
  AiRowPricingValues,
  BudgetFormValues,
} from './schema';
import { emptyTtsConfig, hasTtsRows, readTtsConfigFromTypeConfig } from './tts-config';

export interface BudgetUsageView {
  day?: Record<string, number | string>;
  month?: Record<string, number | string>;
}

export interface KeyStrategy {
  value: 'rotate' | 'first';
}

export function emptyBudgetForm(): BudgetFormValues {
  return {
    enabled: false,
    dailyTokens: '',
    monthlyTokens: '',
    dailyCost: '',
    monthlyCost: '',
    softPercent: '80',
    hardAction: 'reject',
  };
}

export function budgetFromAi(ai: ResourceAi | null | undefined): BudgetFormValues {
  const raw = ai?.budget as (Partial<AiBudget> & Record<string, unknown>) | null | undefined;
  if (!raw) return emptyBudgetForm();
  return {
    enabled: Boolean(raw.enabled),
    dailyTokens: numberText(raw.dailyTokens),
    monthlyTokens: numberText(raw.monthlyTokens),
    dailyCost: numberText(raw.dailyCost),
    monthlyCost: numberText(raw.monthlyCost),
    softPercent: numberText(raw.softPercent) || '80',
    hardAction: raw.hardAction === 'warn' ? 'warn' : 'reject',
  };
}

export function budgetFromApiPayload(raw: unknown): BudgetFormValues {
  if (!raw || typeof raw !== 'object') return emptyBudgetForm();
  return budgetFromAi({ budget: raw as AiBudget } as ResourceAi);
}

function endpointValues(endpoints: AiEndpoint[]): AiModelRowValues['endpoints'] {
  return endpoints.map((endpoint) => ({
    name: String(endpoint.name ?? '').trim(),
    type: String(endpoint.type ?? '').trim(),
    path: String(endpoint.path ?? ''),
    method: String(endpoint.method ?? 'POST').toUpperCase() === 'GET' ? 'GET' : 'POST',
  }));
}

/** 旧数据回退的 chat 默认协议：所有行端点首个对话协议 → 资源 ai.protocol → anthropic。 */
function resourceChatProtocol(
  rawModels: unknown[],
  ai: ResourceAi | null | undefined,
): 'openai' | 'anthropic' {
  const all = rawModels.flatMap((raw) => normalizeAiModelEntry(raw).endpoints);
  return chatProtocolOfEndpoints(all, String(ai?.protocol ?? 'anthropic'));
}

/**
 * 行端点物化（不写回资源级）：原始行端点 → 资源级兼容子集 → 类型默认，补齐 name。
 * 非对话行异常端点归一到首个兼容端点/默认值，避免打开即死锁。
 */
function materializeEndpoints(
  rawEndpoints: AiEndpoint[],
  effectiveType: string,
  resourceEndpoints: AiEndpoint[],
  protocol: 'openai' | 'anthropic',
): AiModelRowValues['endpoints'] {
  const fallback = rawEndpoints.length
    ? rawEndpoints
    : fallbackEndpointsForType(effectiveType, resourceEndpoints, protocol);
  if (effectiveType === 'chat') return endpointValues(fallback);
  const compatible = compatibleEndpointsForType(fallback, effectiveType);
  if (!compatible.length) {
    return endpointValues(defaultEndpointValuesForType(effectiveType, protocol));
  }
  return endpointValues([compatible[0]]);
}

/**
 * 行端点读取：显式提交过 endpoints 数组的行按原值（空数组=未配置，保留给默认端点）；
 * 旧行缺少 endpoints 字段时物化资源级兼容子集/类型默认，保证旧单模型行为不变。
 */
function readRowEndpoints(
  raw: unknown,
  entryEndpoints: AiEndpoint[],
  effectiveType: string,
  resourceEndpoints: AiEndpoint[],
  protocol: 'openai' | 'anthropic',
): AiModelRowValues['endpoints'] {
  const rawList = (raw as { endpoints?: unknown } | null)?.endpoints;
  if (Array.isArray(rawList)) return endpointValues(entryEndpoints);
  return materializeEndpoints(entryEndpoints, effectiveType, resourceEndpoints, protocol);
}

/** 行价格单位：行单位与行有效类型不兼容时回退该类型默认单位。 */
function rowPricingUnit(unit: unknown, effectiveType: string): AiRowPricingValues['unit'] {
  const candidate = String(unit ?? '');
  return aiBillingUnitCompatible(effectiveType, candidate)
    ? (candidate as AiRowPricingValues['unit'])
    : (defaultBillingUnit(effectiveType) as AiRowPricingValues['unit']);
}

function rowPricingNumbers(
  source: Record<string, unknown>,
): Pick<
  AiRowPricingValues,
  'input' | 'output' | 'cacheWrite' | 'cacheRead' | 'request' | 'unitPrice'
> {
  return {
    input: numberText(source.input),
    output: numberText(source.output),
    cacheWrite: numberText(source.cacheWrite),
    cacheRead: numberText(source.cacheRead),
    request: numberText(source.request),
    unitPrice: numberText(source.unitPrice),
  };
}

function normalizePricingMode(mode: string, effectiveType: string): AiRowPricingValues['mode'] {
  if (mode === 'per_request' || mode === 'expression' || mode === 'per_unit') {
    if (mode === 'per_unit' && effectiveType === 'chat') return 'usage';
    return mode;
  }
  return 'usage';
}

/** 读取行价格：仅行价；缺失/非对象 = 未计费（configured=false/stored=false）。 */
export function readRowPricing(rawPricing: unknown, effectiveType: string): AiRowPricingValues {
  if (!rawPricing || typeof rawPricing !== 'object' || Array.isArray(rawPricing)) {
    const unit = defaultBillingUnit(effectiveType) as AiRowPricingValues['unit'];
    return {
      configured: false,
      stored: false,
      mode: 'usage',
      expression: '',
      input: '',
      output: '',
      cacheWrite: '',
      cacheRead: '',
      request: '',
      multiplier: '1',
      unit,
      unitSize: String(AI_UNIT_DEFAULT_SIZE[unit] ?? defaultUnitSize(unit)),
      unitPrice: '',
    };
  }
  const source = rawPricing as Record<string, unknown>;
  const mode = normalizePricingMode(String(source.mode ?? 'usage'), effectiveType);
  const unit = rowPricingUnit(source.unit, effectiveType);
  const rawSize = Number(source.unitSize);
  const unitSize =
    Number.isSafeInteger(rawSize) && rawSize > 0
      ? String(rawSize)
      : String(AI_UNIT_DEFAULT_SIZE[unit] ?? defaultUnitSize(unit));
  return {
    configured: source.configured === true,
    stored: true,
    mode,
    expression: String(source.expression ?? ''),
    ...rowPricingNumbers(source),
    multiplier: source.multiplier === undefined ? '1' : numberText(source.multiplier),
    unit,
    unitSize,
    unitPrice: numberText(source.unitPrice),
  };
}

function validRowType(value: string): '' | AiModelTypeValue {
  return (AI_MODEL_TYPES as readonly string[]).includes(value) ? (value as AiModelTypeValue) : '';
}

function readModelRows(ai: ResourceAi | null | undefined): AiModelRowValues[] {
  const rawModels = Array.isArray(ai?.models) ? ai.models : [];
  const resourceType = normalizeModelType(ai?.modelType);
  const resourceEndpoints = normalizeEndpointValues(ai?.endpoints);
  const protocol = resourceChatProtocol(rawModels, ai);
  if (rawModels.length) {
    return rawModels.map((raw) => {
      const entry = normalizeAiModelEntry(raw);
      const effectiveType = normalizeModelType(entry.type || resourceType);
      const mappings = mappingsOf(entry.mappings);
      return {
        model: entry.model,
        mappings: mappings.length ? mappings : entry.model ? [entry.model] : [],
        enabled: entry.enabled,
        type: validRowType(entry.type),
        endpoints: readRowEndpoints(
          raw,
          entry.endpoints,
          effectiveType,
          resourceEndpoints,
          protocol,
        ),
        pricing: readRowPricing((raw as { pricing?: unknown } | null)?.pricing, effectiveType),
        budget: readRowBudget((raw as { budget?: unknown } | null)?.budget),
      };
    });
  }
  // 旧单模型资源回退 1 行 1 映射；没有 ai.models 也没有 ai.model 时保持 0 行（异常/空集群）。
  const legacyModel = String(ai?.model ?? '').trim();
  if (!legacyModel) return [];
  return [
    {
      model: legacyModel,
      mappings: [legacyModel],
      enabled: true,
      type: '',
      endpoints: materializeEndpoints([], resourceType, resourceEndpoints, protocol),
      pricing: readRowPricing(null, resourceType),
      budget: readRowBudget(null),
    },
  ];
}

export function resourceToForm(resource: ResourceView): AiModelFormValues {
  const ai = resource.ai;
  const values: AiModelFormValues = {
    name: String(resource.name ?? ''),
    description: String(resource.description ?? ''),
    enabled: Boolean(resource.enabled),
    modelType: normalizeModelType(ai?.modelType) as AiModelFormValues['modelType'],
    protocol: ai?.protocol === 'openai' ? 'openai' : 'anthropic',
    baseUrl: String(ai?.baseUrl ?? ''),
    models: readModelRows(ai),
    auth: ai?.auth === 'none' ? 'none' : 'auto',
    thinkingPolicy: normalizeThinkingPolicy(ai?.thinkingPolicy),
  };
  // 仅含 TTS 行时回读资源级 typeConfig 白名单；非 TTS 保持只读旧值、不进表单。
  values.tts = hasTtsRows(values) ? readTtsConfigFromTypeConfig(ai?.typeConfig) : emptyTtsConfig();
  return values;
}

export function numberText(value: unknown): string {
  if (value === null || value === undefined || value === '') return '';
  const number = Number(value);
  return Number.isFinite(number) ? String(number) : '';
}
