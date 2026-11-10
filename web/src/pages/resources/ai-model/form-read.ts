import type { AiBudget, JsonObject, ResourceAi, ResourceDetail } from '@/lib/api-types';
import {
  CAPABILITY_VALUES,
  defaultBillingUnit,
  defaultEndpointsFor,
  defaultUnitSize,
  deriveProtocol,
  modelTypeAllowsMultiple,
  normalizeModelType,
  stringifyTypeConfig,
} from './constants';
import type { AiModelFormValues, BudgetFormValues } from './schema';

export interface PricingView {
  mode: string;
  expression: string;
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
  request: number;
  multiplier: number;
  unit: string;
  unitSize: number;
  unitPrice: number;
  configured: boolean;
}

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

export function readPricing(ai: ResourceAi | null | undefined): PricingView {
  const raw = (ai?.pricing ?? {}) as unknown as Record<string, unknown>;
  return {
    mode: String(raw.mode ?? 'usage'),
    expression: String(raw.expression ?? ''),
    input: numberOr(raw.input, 0),
    output: numberOr(raw.output, 0),
    cacheWrite: numberOr(raw.cacheWrite, 0),
    cacheRead: numberOr(raw.cacheRead, 0),
    request: numberOr(raw.request, 0),
    multiplier: raw.multiplier === undefined ? 1 : numberOr(raw.multiplier, 0),
    unit: String(raw.unit ?? 'tokens'),
    unitSize: safePositiveInteger(raw.unitSize, 0),
    unitPrice: numberOr(raw.unitPrice, 0),
    configured: Boolean(raw.configured),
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

export function resourceToForm(resource: ResourceDetail): AiModelFormValues {
  const ai = resource.ai;
  const modelType = normalizeModelType(ai?.modelType);
  const pricing = readPricing(ai);
  const pricingMode = normalizePricingMode(pricing.mode, modelType);
  const unit = normalizeUnit(pricing.unit, modelType);
  const endpoints =
    Array.isArray(ai?.endpoints) && ai.endpoints.length
      ? ai.endpoints.map((endpoint) => {
          const method: 'GET' | 'POST' =
            String(endpoint.method ?? 'POST').toUpperCase() === 'GET' ? 'GET' : 'POST';
          return {
            type: String(endpoint.type ?? '').trim(),
            path: String(endpoint.path ?? ''),
            method,
          };
        })
      : defaultEndpointsFor(modelType, deriveProtocol(ai?.endpoints ?? []));
  const config = ai?.typeConfig && typeof ai.typeConfig === 'object' ? ai.typeConfig : {};
  return {
    name: String(resource.name ?? ''),
    description: String(resource.description ?? ''),
    enabled: Boolean(resource.enabled),
    modelType,
    capabilities: Array.isArray(ai?.capabilities)
      ? ai.capabilities.filter((item): item is AiModelFormValues['capabilities'][number] =>
          (CAPABILITY_VALUES as readonly string[]).includes(String(item)),
        )
      : [],
    endpoints,
    baseUrl: String(ai?.baseUrl ?? ''),
    model: String(ai?.model ?? ''),
    auth: ai?.auth === 'none' ? 'none' : 'auto',
    allowPrivate: Boolean(ai?.allowPrivate),
    thinkingPolicy:
      ai?.thinkingPolicy === 'always' || ai?.thinkingPolicy === 'never'
        ? ai.thinkingPolicy
        : 'auto',
    apiKey: '',
    clearKey: false,
    typeConfigText: stringifyTypeConfig(config as JsonObject),
    pricingMode,
    pricingExpression: pricing.expression,
    pricingInput: numberText(pricing.input),
    pricingOutput: numberText(pricing.output),
    pricingCacheWrite: numberText(pricing.cacheWrite),
    pricingCacheRead: numberText(pricing.cacheRead),
    pricingRequest: numberText(pricing.request),
    pricingMultiplier: numberText(pricing.multiplier || 1),
    pricingUnit: unit,
    pricingUnitSize: String(pricing.unitSize || defaultUnitSize(unit)),
    pricingUnitPrice: numberText(pricing.unitPrice),
    pricingConfigured: pricing.configured,
  };
}

export function normalizePricingMode(
  mode: string,
  modelType: string,
): AiModelFormValues['pricingMode'] {
  if (mode === 'per_request' || mode === 'expression' || mode === 'per_unit') {
    if (mode === 'per_unit' && modelType === 'chat') return 'usage';
    return mode;
  }
  return 'usage';
}

export function normalizeUnit(unit: string, modelType: string): AiModelFormValues['pricingUnit'] {
  const allowed = modelTypeAllowsMultiple(modelType)
    ? ['tokens']
    : [defaultBillingUnit(modelType), 'requests'];
  return allowed.includes(unit)
    ? (unit as AiModelFormValues['pricingUnit'])
    : defaultBillingUnit(modelType);
}

export function numberText(value: unknown): string {
  if (value === null || value === undefined || value === '') return '';
  const number = Number(value);
  return Number.isFinite(number) ? String(number) : '';
}

function numberOr(value: unknown, fallback: number): number {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function safePositiveInteger(value: unknown, fallback: number): number {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : fallback;
}
