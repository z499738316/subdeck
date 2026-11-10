import type { JsonObject, ResourceAi, ResourceDetail } from '@/lib/api-types';
import {
  defaultBillingUnit,
  defaultUnitSize,
  deriveProtocol,
  modelTypeAllowsMultiple,
  parseTypeConfigText,
} from './constants';
import type { AiModelFormValues, BudgetFormValues } from './schema';
import { emptyBudgetForm, readPricing, type PricingView } from './form-read';

const PRICE_FIELDS: {
  form: keyof AiModelFormValues;
  pricing: keyof PricingView;
  label: string;
}[] = [
  { form: 'pricingInput', pricing: 'input', label: '输入价格' },
  { form: 'pricingOutput', pricing: 'output', label: '输出价格' },
  { form: 'pricingCacheWrite', pricing: 'cacheWrite', label: '缓存写入价格' },
  { form: 'pricingCacheRead', pricing: 'cacheRead', label: '缓存读取价格' },
  { form: 'pricingRequest', pricing: 'request', label: '每次请求价格' },
  { form: 'pricingUnitPrice', pricing: 'unitPrice', label: '单位价格' },
];

export function parseOptionalNumber(text: string, fallback = 0): number {
  const raw = String(text ?? '').trim();
  if (!raw) return fallback;
  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

export function parseOptionalInteger(text: string, fallback = 0): number {
  const value = parseOptionalNumber(text, fallback);
  return Number.isSafeInteger(value) ? value : fallback;
}

export function pricingToPayload(values: AiModelFormValues): JsonObject {
  const unit = values.pricingUnit;
  const unitSize = parseOptionalInteger(values.pricingUnitSize, defaultUnitSize(unit));
  return {
    mode: values.pricingMode,
    expression: values.pricingExpression.trim(),
    input: parseOptionalNumber(values.pricingInput),
    output: parseOptionalNumber(values.pricingOutput),
    cacheWrite: parseOptionalNumber(values.pricingCacheWrite),
    cacheRead: parseOptionalNumber(values.pricingCacheRead),
    request: parseOptionalNumber(values.pricingRequest),
    multiplier: parseOptionalNumber(values.pricingMultiplier, 1),
    unit,
    unitSize: unitSize > 0 ? unitSize : defaultUnitSize(unit),
    unitPrice: parseOptionalNumber(values.pricingUnitPrice),
    configured: values.pricingConfigured,
  };
}

export function budgetToPayload(budget: BudgetFormValues): JsonObject {
  return {
    enabled: budget.enabled,
    dailyTokens: nullableInteger(budget.dailyTokens),
    monthlyTokens: nullableInteger(budget.monthlyTokens),
    dailyCost: nullableNumber(budget.dailyCost),
    monthlyCost: nullableNumber(budget.monthlyCost),
    softPercent: parseOptionalInteger(budget.softPercent, 80),
    hardAction: budget.hardAction,
  };
}

function nullableInteger(text: string): number | null {
  const raw = String(text ?? '').trim();
  if (!raw) return null;
  return parseOptionalInteger(raw, 0);
}

function nullableNumber(text: string): number | null {
  const raw = String(text ?? '').trim();
  if (!raw) return null;
  return parseOptionalNumber(raw, 0);
}

export function typeConfigObject(values: AiModelFormValues): JsonObject {
  const parsed = parseTypeConfigText(values.typeConfigText);
  return parsed.ok ? parsed.value : {};
}

export function buildAiPayload(values: AiModelFormValues, budget: BudgetFormValues): JsonObject {
  const endpoints = values.endpoints.map((endpoint) => ({
    type: endpoint.type.trim(),
    path: endpoint.path.trim(),
    method: endpoint.method,
  }));
  const ai: JsonObject = {
    protocol: deriveProtocol(endpoints),
    endpoints,
    baseUrl: normalizeBaseUrlValue(values.baseUrl),
    model: values.model.trim(),
    modelType: values.modelType,
    capabilities: [...new Set(values.capabilities)],
    typeConfig: typeConfigObject(values),
    auth: values.auth,
    thinkingPolicy: values.thinkingPolicy,
    allowPrivate: values.allowPrivate,
    pricing: pricingToPayload(values),
    budget: budgetToPayload(budget),
  };
  if (values.auth === 'auto') {
    if (values.clearKey) ai.clearKey = true;
    else if (values.apiKey.trim()) ai.apiKey = values.apiKey.trim();
  } else if (values.clearKey) {
    ai.clearKey = true;
  }
  return ai;
}

export function buildUpdatePayload(
  resource: ResourceDetail,
  values: AiModelFormValues,
  budget: BudgetFormValues,
  keyStrategy: 'rotate' | 'first',
): JsonObject {
  return {
    name: values.name.trim(),
    description: values.description,
    enabled: values.enabled,
    revision: resource.revision,
    ai: { ...buildAiPayload(values, budget), keyStrategy },
  };
}

export function buildTestPayload(resource: ResourceDetail, values: AiModelFormValues): JsonObject {
  const ai = buildAiPayload(values, emptyBudgetForm());
  delete ai.pricing;
  delete ai.budget;
  return { resourceId: resource.id, ai };
}

export function normalizeBaseUrlValue(value: string): string {
  let raw = String(value ?? '').trim();
  if (!raw) return raw;
  if (!/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(raw)) raw = `https://${raw}`;
  try {
    const url = new URL(raw);
    url.hash = '';
    url.pathname = url.pathname.replace(/\/+$/, '');
    let normalized = url.toString();
    if (!url.pathname && !url.search) normalized = normalized.replace(/\/$/, '');
    return normalized;
  } catch {
    return raw;
  }
}

export function pricingZeroTransitions(
  values: AiModelFormValues,
  ai: ResourceAi | null | undefined,
): string[] {
  const baseline = readPricing(ai);
  const fields: string[] = [];
  for (const field of PRICE_FIELDS) {
    const before = Number(baseline[field.pricing]);
    const after = parseOptionalNumber(String(values[field.form] ?? ''));
    if (before > 0 && after === 0) fields.push(field.label);
  }
  return fields;
}

export function budgetZeroTransitions(
  budget: BudgetFormValues,
  baseline: BudgetFormValues,
): string[] {
  const items: [keyof BudgetFormValues, string][] = [
    ['dailyTokens', '每日 Token'],
    ['monthlyTokens', '每月 Token'],
    ['dailyCost', '每日费用'],
    ['monthlyCost', '每月费用'],
  ];
  const fields: string[] = [];
  for (const [key, label] of items) {
    const before = parseOptionalNumber(baseline[key] as string, 0);
    const raw = String(budget[key] ?? '').trim();
    const after = parseOptionalNumber(raw, 0);
    if (before > 0 && raw !== '' && after === 0) fields.push(label);
  }
  return fields;
}

export function isBillingUnitCompatible(modelType: string, unit: string): boolean {
  const allowed = modelTypeAllowsMultiple(modelType)
    ? ['tokens']
    : [defaultBillingUnit(modelType), 'requests'];
  return allowed.includes(unit);
}

export function clampUnitSize(value: string): string {
  const number = parseOptionalInteger(value, 0);
  return number > 0 ? String(number) : '';
}
