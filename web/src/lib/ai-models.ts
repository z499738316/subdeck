/*
 * 资源内多模型（AI 多模型 P1a）的共享派生函数：编辑器、资源卡、聚合页共用。
 *
 * 行结构：{ model = 上游模型名, mappings = 对外名[], enabled, type, endpoints, pricing? }。
 * 表单与保存只使用原始值（ai.models）；effective* 只用于展示、过滤与聚合，
 * 不得写回表单或保存 payload。ai.models 缺失/损坏时回退 ai.model 单行单映射。
 * 端点属于模型行：行端点缺省时仅旧数据回退资源级兼容子集/类型默认。
 */
import type { ResourceAi, ResourceSummary } from './contracts/generated';
import type { AiEndpoint } from './ai-endpoint-catalog';
import type { AiBudget } from './ai-model-budget';
import type { AiPricing } from './ai-model-pricing';
import {
  endpointSemanticOf,
  fallbackEndpointsForType,
  normalizeEndpointValues,
} from './ai-endpoints';
import {
  aiPricingViewForRow,
  normalizeAiPricing,
  type AiEffectivePricing,
  type AiPricingSource,
} from './ai-model-pricing';
import { mappingsOf } from './ai-model-mappings';

export {
  AI_BILLING_UNIT_LABELS,
  AI_BILLING_UNITS,
  AI_PRICING_MODES,
  AI_TYPE_DEFAULT_UNIT,
  AI_UNIT_DEFAULT_SIZE,
  aiBillingUnitCompatible,
  aiBillingUnitsFor,
  aiDefaultBillingUnit,
  aiPricingViewForRow,
  normalizeAiPricing,
} from './ai-model-pricing';
export type {
  AiBillingUnit,
  AiEffectivePricing,
  AiPricing,
  AiPricingMode,
  AiPricingSource,
  AiRowPricingView,
} from './ai-model-pricing';

export const AI_MODEL_MAX = 50;
export const AI_MODEL_NAME_MAX = 200;

export const AI_MODEL_TYPES = [
  'chat',
  'embedding',
  'rerank',
  'tts',
  'asr',
  'image',
  'video',
  'moderation',
] as const;

export type AiModelTypeValue = (typeof AI_MODEL_TYPES)[number];

export const AI_MODEL_TYPE_SHORT: Record<string, string> = {
  chat: '对话',
  embedding: '向量',
  rerank: '重排',
  tts: '语音合成',
  asr: '语音识别',
  image: '图像',
  video: '视频',
  moderation: '审核',
};

export const AI_MODEL_TYPE_LABEL: Record<string, string> = {
  chat: '对话 / LLM',
  embedding: '向量 / Embedding',
  rerank: '重排 / Rerank',
  tts: '语音合成 / TTS',
  asr: '语音识别 / ASR',
  image: '图像生成',
  video: '视频生成',
  moderation: '内容审核',
};

/** 场景 → 接受的模型类型；与后端 AI_SCENE_INFO 保持一致。 */
export const AI_SCENE_MODEL_TYPES: Record<string, string[]> = {
  chat: ['chat'],
  embedding: ['embedding'],
  rerank: ['rerank'],
  speech: ['tts', 'asr'],
  image: ['image'],
  video: ['video'],
  moderation: ['moderation'],
};

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function normalizeModelType(value: unknown, fallback = 'chat'): string {
  const type = text(value).toLowerCase();
  return (AI_MODEL_TYPES as readonly string[]).includes(type) ? type : fallback;
}

/** aiModelRows 只读取这些字段；表单视图与契约视图都可传入。 */
export interface AiModelSource {
  model?: string;
  models?: ReadonlyArray<unknown>;
  protocol?: string;
  modelType?: string;
  endpoints?: unknown;
}

/** 行类型原始值：合法类型 → 小写值；空/未知 → ''（读取时回退资源级类型）。 */
function rawModelType(value: unknown): string {
  const type = text(value).toLowerCase();
  return (AI_MODEL_TYPES as readonly string[]).includes(type) ? type : '';
}

/**
 * 模型行原始值（表单/保存 payload 用）：
 * model=上游模型名（实际发给上游），mappings=对外名；type 留空回退资源级类型。
 */
export interface AiModelEntry {
  model: string;
  mappings: string[];
  enabled: boolean;
  type: string;
  endpoints?: AiEndpoint[];
  pricing?: Partial<AiPricing>;
  budget?: Partial<AiBudget>;
}

/** 原始条目归一（读取容错）；用于把接口/表单值统一成行结构。 */
export function normalizeAiModelEntry(raw: unknown): {
  model: string;
  mappings: string[];
  enabled: boolean;
  type: string;
  endpoints: AiEndpoint[];
  pricing: Partial<AiPricing>;
} {
  const source = asRecord(raw);
  const model = text(source.model);
  const mappings = mappingsOf(source.mappings);
  return {
    model,
    mappings: mappings.length ? mappings : model ? [model] : [],
    enabled: source.enabled !== false,
    type: rawModelType(source.type),
    endpoints: normalizeEndpointValues(source.endpoints),
    pricing: asRecord(source.pricing) as Partial<AiPricing>,
  };
}

export interface AiModelRowView {
  /** 上游模型名（实际发给上游的 model）。 */
  model: string;
  /** 对外名（客户端请求名）；默认 [model]。 */
  mappings: string[];
  mappingCount: number;
  enabled: boolean;
  type: string;
  endpoints: AiEndpoint[];
  pricing: Partial<AiPricing>;
  index: number;
  effectiveType: string;
  effectiveEndpoints: AiEndpoint[];
  effectivePricing: AiEffectivePricing;
  endpointsInherited: boolean;
  typeInherited: boolean;
  pricingSource: AiPricingSource;
}

export function aiModelRows(ai: AiModelSource | null | undefined): AiModelRowView[] {
  const source = ai || ({} as ResourceAi);
  const rawList = Array.isArray(source.models) && source.models.length ? source.models : [];
  const fallback = text(source.model);
  const list = rawList.length ? rawList : fallback ? [{ model: fallback }] : [];
  const resourceType = normalizeModelType(source.modelType);
  const resourceEndpoints = normalizeEndpointValues(source.endpoints);
  return list.map((raw, index) => {
    const entry = normalizeAiModelEntry(raw);
    const effectiveType = normalizeModelType(entry.type || resourceType);
    const endpointsInherited = entry.endpoints.length === 0;
    const effectiveEndpoints = endpointsInherited
      ? fallbackEndpointsForType(
          effectiveType,
          resourceEndpoints,
          String(source.protocol ?? 'anthropic'),
        )
      : entry.endpoints;
    const pricingView = aiPricingViewForRow(source, raw, effectiveType);
    return {
      model: entry.model,
      mappings: entry.mappings,
      mappingCount: entry.mappings.length,
      enabled: entry.enabled,
      type: entry.type,
      endpoints: entry.endpoints,
      pricing: entry.pricing,
      index,
      effectiveType,
      effectiveEndpoints,
      effectivePricing: pricingView.effectivePricing,
      endpointsInherited,
      typeInherited: !entry.type,
      pricingSource: pricingView.pricingSource,
    };
  });
}

/**
 * 行有效价格：只使用行 `pricing`（configured===true 才计费），无集群默认。
 * effectiveType 缺省时按行 type → 资源级 ai.modelType 回退。
 */
export function aiEffectivePricingForRow(
  ai: ResourceAi | null | undefined,
  row: unknown,
  effectiveType?: string,
): AiEffectivePricing {
  const source = asRecord(row);
  const type = effectiveType || normalizeModelType(source.type || ai?.modelType);
  return aiPricingViewForRow(ai, source, type).effectivePricing;
}

/** 按对外名/上游名命中行的有效价格；未命中取首行，无行按资源级类型默认。 */
export function aiEffectivePricingForModel(
  ai: ResourceAi | null | undefined,
  mappingOrModel: unknown,
): AiEffectivePricing {
  const key = text(mappingOrModel);
  const rows = aiModelRows(ai);
  if (!rows.length) {
    return normalizeAiPricing({ configured: false }, normalizeModelType(ai?.modelType));
  }
  const hit =
    (key ? rows.find((row) => row.mappings.includes(key)) : undefined) ||
    (key ? rows.find((row) => row.model === key) : undefined) ||
    rows[0];
  return hit.effectivePricing;
}

/** 兼容镜像 ai.model：首启用行首个映射；无启用行取首行；无行=''。 */
export function primaryMappingOfRows(
  models: readonly PrimaryMappingRow[] | null | undefined,
): string {
  const rows = Array.isArray(models) ? models : [];
  if (!rows.length) return '';
  const primary = rows.find((row) => row && row.enabled !== false) || rows[0];
  const mappings = mappingsOf(primary?.mappings);
  return mappings[0] ?? '';
}

export interface PrimaryMappingRow {
  model?: string;
  mappings?: string[];
  enabled?: boolean;
}

/** 模型数（含停用）；无模型返回 0。 */
export function modelCountOf(resource: ResourceSummary | null | undefined): number {
  return aiModelRows(resource?.ai).length;
}

/** 资源内出现的有效类型（去重，含停用行）。 */
export function modelTypesOf(resource: ResourceSummary | null | undefined): string[] {
  return [...new Set(aiModelRows(resource?.ai).map((row) => row.effectiveType))];
}

/** 启用行的有效类型（去重）。 */
export function enabledTypesOf(resource: ResourceSummary | null | undefined): string[] {
  return [
    ...new Set(
      aiModelRows(resource?.ai)
        .filter((row) => row.enabled)
        .map((row) => row.effectiveType),
    ),
  ];
}

/** 类型摘要：label 模式用中文短标签，raw 模式用原始类型值。 */
export function typeSummaryOf(
  resource: ResourceSummary | null | undefined,
  mode: 'label' | 'raw' = 'label',
): string {
  const types = modelTypesOf(resource);
  if (!types.length) return '';
  const names = types.map((type) => (mode === 'raw' ? type : AI_MODEL_TYPE_SHORT[type] || type));
  if (names.length > 3) return mode === 'raw' ? names.join(' / ') : `多类型（${names.length}）`;
  return names.join(' / ');
}

/** 该场景类型的行（含停用）。 */
export function sceneRowsOf(
  resource: ResourceSummary | null | undefined,
  scene: string,
): AiModelRowView[] {
  const accepted = new Set(AI_SCENE_MODEL_TYPES[scene] || []);
  if (!accepted.size) return [];
  return aiModelRows(resource?.ai).filter((row) => accepted.has(row.effectiveType));
}

/** none=没有该场景类型的行；disabled=有但全停用；ready=至少 1 个启用行。 */
export function sceneStateOf(
  resource: ResourceSummary | null | undefined,
  scene: string,
): 'none' | 'disabled' | 'ready' {
  const rows = sceneRowsOf(resource, scene);
  if (!rows.length) return 'none';
  return rows.some((row) => row.enabled) ? 'ready' : 'disabled';
}

/** 启用行数（含所有类型）。 */
export function enabledModelCountOf(resource: ResourceSummary | null | undefined): number {
  return aiModelRows(resource?.ai).filter((row) => row.enabled).length;
}

/** 所有行端点并集（含停用行），按 type 不区分大小写去重、保留首次顺序。 */
export function endpointUnionOf(resource: ResourceSummary | null | undefined): AiEndpoint[] {
  return endpointUnionOfAi(resource?.ai);
}

export function endpointUnionOfAi(ai: ResourceAi | null | undefined): AiEndpoint[] {
  const out: AiEndpoint[] = [];
  const seen = new Set<string>();
  for (const row of aiModelRows(ai)) {
    for (const endpoint of row.effectiveEndpoints) {
      const key = endpoint.type.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(endpoint);
    }
  }
  return out;
}

/** 所有行端点类型并集（去重）；单模型资源与镜像端点等价。 */
export function endpointTypeUnionOf(resource: ResourceSummary | null | undefined): string[] {
  return [...new Set(endpointUnionOf(resource).map((endpoint) => endpoint.type))];
}

/** 所有行端点总数（含停用行）；用于“M 条端点 · 按模型配置”。 */
export function endpointCountOf(resource: ResourceSummary | null | undefined): number {
  return aiModelRows(resource?.ai).reduce((sum, row) => sum + row.effectiveEndpoints.length, 0);
}

/** 首个启用行的端点（没有启用行取第 1 行）；aiDisplayPath 用。 */
export function firstRowEndpoints(ai: ResourceAi | null | undefined): AiEndpoint[] {
  const rows = aiModelRows(ai);
  if (!rows.length) return [];
  const row = rows.find((item) => item.enabled) || rows[0];
  return row.effectiveEndpoints;
}

/** 展示路径：首个启用行首个端点 → 首行 → 镜像端点。 */
export function firstDisplayEndpointPath(ai: ResourceAi | null | undefined): string {
  const first = firstRowEndpoints(ai)[0];
  if (first?.path) return first.path;
  const mirror = Array.isArray(ai?.endpoints) ? ai.endpoints : [];
  return String(mirror[0]?.path ?? '');
}

/** 行端点是否有未按模型行保存（旧数据回退）：仅 UI 提示用。 */
export function rowEndpointsInherited(
  resource: ResourceSummary | null | undefined,
  index: number,
): boolean {
  const rawModels = Array.isArray(resource?.ai?.models) ? resource.ai.models : [];
  const row = rawModels[index];
  if (!row) return false;
  return normalizeEndpointValues(row.endpoints).length === 0;
}

/** 端点语义（供行摘要/校验复用 lib 唯一实现）。 */
export function endpointSemantic(endpoint: AiEndpoint): string | null {
  return endpointSemanticOf(endpoint);
}
