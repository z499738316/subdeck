/*
 * 模型抽屉的草稿种子：新行/编辑/复制的初始值（上游名、对外名、启用、类型、端点、价格、预算）。
 * 端点同时生成逐行单行 JSON：path 可推导时省略 type（旧冲突值收敛），无法推导时带旧 type。
 * 从 model-drawer-draft.ts 拆出；对外仍经该模块再导出。
 */
import type { AiEndpoint } from '@/lib/ai-endpoints';
import {
  defaultEndpointValuesForType,
  normalizeEndpointValue,
  parseEndpointJsonLine,
  serializeEndpointJsonLine,
} from '@/lib/ai-endpoints';
import { emptyRowBudget } from '@/lib/ai-model-budget';
import { normalizeModelType, type AiModelRowView } from '@/lib/ai-models';
import { formModelRows } from '../ai-model/form-models';
import {
  emptyRowPricing,
  type AiModelFormValues,
  type AiModelRowValues,
  type AiRowPricingValues,
} from '../ai-model/schema';
import type { DrawerTarget } from './types';

export interface DraftSeed {
  draft: AiModelRowValues;
  /** 每行端点 JSON 文本（与 draft.endpoints 一一对应）。 */
  endpointTexts: string[];
}

const MODEL_NAME_MAX = 200;

type DraftEndpoint = AiModelRowValues['endpoints'][number];

function draftEndpointOf(endpoint: AiEndpoint): DraftEndpoint {
  return {
    name: String(endpoint.name ?? ''),
    type: String(endpoint.type ?? ''),
    path: String(endpoint.path ?? ''),
    method: String(endpoint.method ?? 'POST').toUpperCase() === 'GET' ? 'GET' : 'POST',
  };
}

export function toDraftEndpoints(raw: unknown): AiModelRowValues['endpoints'] {
  const list = Array.isArray(raw) ? raw : [];
  return list
    .map((item) => normalizeEndpointValue(item))
    .filter((item): item is AiEndpoint => item !== null)
    .map(draftEndpointOf);
}

export function defaultEndpointsFor(
  type: string,
  protocol: 'openai' | 'anthropic' = 'anthropic',
): AiModelRowValues['endpoints'] {
  return defaultEndpointValuesForType(type, protocol).map(draftEndpointOf);
}

/** 序列化每行 JSON 并把可推导 path 的有效 type 收敛为推导值。 */
function convergeEndpoints(endpoints: DraftEndpoint[]): {
  endpoints: DraftEndpoint[];
  texts: string[];
} {
  const texts: string[] = [];
  const next = endpoints.map((endpoint) => {
    const text = serializeEndpointJsonLine(endpoint, { includeType: false });
    texts.push(text);
    const parsed = parseEndpointJsonLine(text);
    if (!parsed.ok) return endpoint;
    return {
      ...endpoint,
      type: parsed.endpoint.type,
      path: parsed.endpoint.path,
      method: parsed.endpoint.method,
    };
  });
  return { endpoints: next, texts };
}

function draftSeed(draft: AiModelRowValues): DraftSeed {
  const seeded = convergeEndpoints(draft.endpoints);
  return {
    draft: { ...draft, endpoints: seeded.endpoints },
    endpointTexts: seeded.texts,
  };
}

export function clonePricing(
  pricing: AiRowPricingValues | undefined,
  type: string,
): AiRowPricingValues {
  const base = emptyRowPricing(type);
  if (!pricing) return base;
  return { ...base, ...pricing };
}

function uniqueTypeOf(rows: AiModelRowView[]): string | null {
  const types = [...new Set(rows.map((row) => row.effectiveType))];
  return types.length === 1 ? types[0] : null;
}

/** 新行默认类型：集群唯一类型 → 上次使用类型 → 对话。 */
export function preferredType(values: AiModelFormValues): string {
  const rows = formModelRows(values);
  const unique = uniqueTypeOf(rows);
  if (unique) return unique;
  return rows.length ? rows[rows.length - 1].effectiveType : 'chat';
}

function copyNameOf(rows: AiModelRowValues[], base: string): string {
  const root = (base.trim() || 'model').slice(0, 190);
  const used = new Set(rows.map((row) => row.model.trim()));
  let candidate = `${root}-copy`;
  let counter = 2;
  while (used.has(candidate)) {
    candidate = `${root}-copy${counter}`;
    counter += 1;
  }
  return candidate.slice(0, MODEL_NAME_MAX);
}

function newRowSeed(values: AiModelFormValues): DraftSeed {
  const type = preferredType(values);
  return draftSeed({
    model: '',
    mappings: [],
    enabled: true,
    type: type as AiModelRowValues['type'],
    endpoints: defaultEndpointsFor(type, values.protocol),
    pricing: clonePricing(undefined, type),
    budget: emptyRowBudget(),
  });
}

function rowSourceOf(values: AiModelFormValues, index: number): AiModelRowValues | null {
  const raw = values.models?.[index];
  const row = formModelRows(values)[index];
  if (raw) {
    const effectiveType = normalizeModelType(row?.effectiveType || raw.type || values.modelType);
    return {
      model: raw.model,
      mappings: [...(raw.mappings ?? [])],
      enabled: raw.enabled,
      type: raw.type,
      endpoints: raw.endpoints
        ? toDraftEndpoints(raw.endpoints)
        : defaultEndpointsFor(effectiveType, values.protocol),
      pricing: clonePricing(raw.pricing, effectiveType),
      budget: raw.budget ? { ...raw.budget } : emptyRowBudget(),
    };
  }
  if (!row) return null;
  return {
    model: row.model,
    mappings: [...row.mappings],
    enabled: row.enabled,
    type: row.type as AiModelRowValues['type'],
    endpoints: toDraftEndpoints(row.effectiveEndpoints),
    pricing: clonePricing(undefined, row.effectiveType),
    budget: emptyRowBudget(),
  };
}

function editSeed(values: AiModelFormValues, index: number): DraftSeed {
  const source = rowSourceOf(values, index);
  if (!source) return newRowSeed(values);
  return draftSeed(source);
}

function copySeed(values: AiModelFormValues, index: number): DraftSeed {
  const base = editSeed(values, index);
  const model = copyNameOf(values.models ?? [], base.draft.model);
  return draftSeed({
    ...base.draft,
    model,
    mappings: model ? [model] : [],
    enabled: false,
    endpoints: base.draft.endpoints.map((endpoint) => ({ ...endpoint })),
    pricing: { ...base.draft.pricing },
    budget: { ...base.draft.budget },
  });
}

export function seedFor(target: DrawerTarget, values: AiModelFormValues): DraftSeed {
  if (target.mode === 'create') return newRowSeed(values);
  if (target.mode === 'copy') return copySeed(values, target.index);
  return editSeed(values, target.index);
}
