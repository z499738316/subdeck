import type { JsonObject } from '@/lib/types';
import type { ResourceView } from '@/lib/contracts/generated';
import { primaryMappingOfRows } from '@/lib/ai-models';
import { hasRowBudgetValues, rowBudgetToPayload } from '@/lib/ai-model-budget';
import { defaultBillingUnit, defaultUnitSize, deriveProtocol } from './constants';
import { formModelRows } from './form-models';
import type { AiModelFormValues, AiRowPricingValues, BudgetFormValues } from './schema';
import { hasTtsRows, ttsConfigToPayload } from './tts-config';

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

/** 行价格 → 12 键 payload（仅 configured||stored 时输出；否则未计费）。 */
export function rowPricingToPayload(pricing: AiRowPricingValues): JsonObject {
  const unit = pricing.unit;
  const unitSize = parseOptionalInteger(pricing.unitSize, defaultUnitSize(unit));
  return {
    mode: pricing.mode,
    expression: pricing.expression.trim(),
    input: parseOptionalNumber(pricing.input),
    output: parseOptionalNumber(pricing.output),
    cacheWrite: parseOptionalNumber(pricing.cacheWrite),
    cacheRead: parseOptionalNumber(pricing.cacheRead),
    request: parseOptionalNumber(pricing.request),
    multiplier: parseOptionalNumber(pricing.multiplier, 1),
    unit,
    unitSize: unitSize > 0 ? unitSize : defaultUnitSize(unit),
    unitPrice: parseOptionalNumber(pricing.unitPrice),
    configured: pricing.configured,
  };
}

function rowMappings(row: AiModelFormValues['models'][number]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of row.mappings ?? []) {
    const name = String(item ?? '').trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push(name);
  }
  return out;
}

/** 行内原始值：model=上游名、mappings=对外名；不写 upstream/capabilities/typeConfig。 */
export function modelRowsPayload(values: AiModelFormValues): JsonObject[] {
  return (values.models ?? []).map((row) => {
    const payload: JsonObject = {
      model: row.model.trim(),
      mappings: rowMappings(row),
      enabled: row.enabled,
      type: row.type,
      endpoints: (row.endpoints ?? []).map((endpoint) => ({
        name: endpoint.name.trim(),
        type: endpoint.type.trim(),
        path: endpoint.path.trim(),
        method: endpoint.method.toUpperCase() === 'GET' ? 'GET' : 'POST',
      })),
    };
    // 未计费行不写 pricing；启用计费或保留旧值才输出完整 12 键。
    if (row.pricing && (row.pricing.configured || row.pricing.stored)) {
      payload.pricing = rowPricingToPayload(row.pricing);
    }
    // 模型预算只保存/回读（本轮不执行）；全空且未启用 = 未配置。
    if (row.budget && hasRowBudgetValues(row.budget)) {
      payload.budget = rowBudgetToPayload(row.budget);
    }
    return payload;
  });
}

/** 保存 payload：模型行（含行预算）、连接与密钥；仅含 TTS 行时写资源级 TTS typeConfig。 */
export function buildAiPayload(values: AiModelFormValues): JsonObject {
  const models = modelRowsPayload(values);
  const ai: JsonObject = {
    baseUrl: normalizeBaseUrlValue(values.baseUrl),
    models,
    model: primaryMappingOfRows(values.models),
    auth: values.auth,
    thinkingPolicy: values.thinkingPolicy,
  };
  if (hasTtsRows(values)) ai.typeConfig = ttsConfigToPayload(values.tts);
  return ai;
}

/** 保存 payload：只含资源字段与 AI 配置；修订号由调用方通过 If-Match 发送。 */
export function buildUpdatePayload(values: AiModelFormValues): JsonObject {
  return {
    name: values.name.trim(),
    description: values.description,
    enabled: values.enabled,
    ai: buildAiPayload(values),
  };
}

/**
 * 测试连接：后端仍是单模型契约，前端按选中行合成单模型请求。
 * - ai.model = 选中行 model（上游模型名）；
 * - ai.modelType = 行有效类型；ai.endpoints = 行有效端点（带 name）；
 * - 不发 mappings/pricing/budget/capabilities/typeConfig（测试连接保存后使用已存配置）。
 */
export function buildTestPayload(
  resource: ResourceView,
  values: AiModelFormValues,
  modelIndex = 0,
): JsonObject {
  const ai: JsonObject = {
    baseUrl: normalizeBaseUrlValue(values.baseUrl),
    auth: values.auth,
  };
  const rows = formModelRows(values);
  const index =
    Number.isInteger(modelIndex) && modelIndex >= 0 && modelIndex < rows.length ? modelIndex : 0;
  const row = rows[index];
  if (!row) {
    ai.model = '';
    return { resourceId: resource.id, ai };
  }
  ai.model = row.model;
  ai.modelType = row.effectiveType;
  ai.endpoints = row.effectiveEndpoints.map((endpoint) => ({
    name: endpoint.name,
    type: endpoint.type.trim(),
    path: endpoint.path.trim(),
    method: endpoint.method.toUpperCase() === 'GET' ? 'GET' : 'POST',
  }));
  ai.protocol = deriveProtocol(row.effectiveEndpoints);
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

/** 供价格字段组判断单位是否与类型兼容（chat 只允许 tokens）。 */
export function isBillingUnitCompatible(modelType: string, unit: string): boolean {
  if (modelType === 'chat') return unit === 'tokens';
  const allowed = [defaultBillingUnit(modelType), 'requests'];
  return allowed.includes(unit);
}
