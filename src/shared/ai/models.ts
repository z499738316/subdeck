/*
 * 资源内多模型（AI 多模型 P1a，2026-11-26 契约）：模型=上游模型、映射=对外名。
 *
 * 唯一事实来源是 resources.ai_models（TEXT JSON 数组），每项
 * { model, mappings, enabled, type, endpoints, pricing? }。
 * - model 是实际发往上游的模型名；mappings 是客户端可见的对外名（至少 1 个，默认 [model]）；
 * - type 留空 = 继承资源级 ai.modelType；enabled !== false 参与路由；
 * - endpoints 属于模型行；行无端点仅旧数据回退资源级 ai.endpoints，再回退该类型默认端点；
 * - pricing 属于模型行，configured === true 才计费；无集群默认/继承；
 * - 有效值只在这里派生，不写回数据库与 API 响应（API 返回原始 models）。
 *
 * 本模块只依赖 shared/ai/protocol 的纯函数，网关、资源、统计共用。
 */
import {
  aiEndpointCompatibleWithModelType,
  aiEndpointInfo,
  aiEndpointTypeFromPath,
  aiEndpointsOf,
  aiSceneAcceptsModelType,
  defaultAiEndpointsForModelType,
  normalizeAiModelType,
} from './protocol/index.js';
import { isPlainObject } from '../object.js';
import { budgetHasConfig, normalizeAiBudget } from './budget-config.js';
import {
  aiBillingScopeForRow,
  aiEffectivePricingForRow,
  aiStoredRowPricing,
} from './model-pricing.js';
import type {
  AiBillingScope,
  AiBudgetValue,
  AiEffectivePricing,
  AiEndpointConfig,
  AiModelEndpoint,
  AiModelEntry,
  AiModelResource,
  AiModelRow,
} from '../../types/ai.js';

export {
  AI_ROW_PRICING_KEYS,
  aiBillingScopeForRow,
  aiEffectivePricingForRow,
  aiStoredRowPricing,
} from './model-pricing.js';

/** 单资源模型条数上限；与前端 schema 一致。 */
export const AI_MODEL_MAX = 50;
/** 单个模型行的端点条数上限；与前端 schema 一致（chat 可多条，非对话恰好 1 条）。 */
export const AI_MODEL_ENDPOINT_MAX = 16;
/** 模型名、对外名与端点名称的最大长度。 */
export const AI_MODEL_NAME_MAX = 200;
export const AI_ENDPOINT_NAME_MAX = 200;
/** C0 控制字符与 DEL：模型名/对外名/端点名不允许包含。 */
// eslint-disable-next-line no-control-regex -- 有意拒绝模型名/对外名/端点名中的 C0 控制字符与 DEL
export const AI_MODEL_CONTROL_RE = /[\u0000-\u001f\u007f]/;

function trimText(value: unknown) {
  return typeof value === 'string' ? value.trim() : '';
}

function stringList(value: unknown) {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    const text = trimText(item);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    out.push(text);
  }
  return out;
}

function endpointBaseName(source: Record<string, unknown>, type: string) {
  const name = trimText(source.name);
  if (name) return name;
  const info = aiEndpointInfo(type);
  return info?.short || type;
}

function uniqueEndpointName(base: string, used: Set<string>) {
  if (!used.has(base)) return base;
  let suffix = 2;
  while (used.has(`${base}-${suffix}`)) suffix += 1;
  return `${base}-${suffix}`;
}

/**
 * 读取容错：把任意端点值归一为 { name, type, path, method }。
 * type 缺失时按 path 后缀推导（01 §3.3.2）；仍无法确定或 path 为空的项被丢弃。
 * name 缺失按内置类型短名补齐；method 只认 GET，其余按 POST。
 */
export function normalizeAiModelEndpoint(raw: unknown): AiModelEndpoint | null {
  const source: Record<string, unknown> = isPlainObject(raw) ? raw : {};
  const path = trimText(source.path);
  const type = trimText(source.type) || aiEndpointTypeFromPath(path) || '';
  if (!type || !path) return null;
  return {
    name: endpointBaseName(source, type),
    type,
    path,
    method:
      String(source.method ?? '')
        .trim()
        .toUpperCase() === 'GET'
        ? 'GET'
        : 'POST',
  };
}

/** 读取容错：归一模型行端点数组，按 type（不区分大小写）去重、名称重复自动加后缀。 */
export function normalizeAiModelEndpoints(value: unknown): AiModelEndpoint[] {
  if (!Array.isArray(value)) return [];
  const out: AiModelEndpoint[] = [];
  const seenType = new Set<string>();
  const seenName = new Set<string>();
  for (const item of value) {
    const endpoint = normalizeAiModelEndpoint(item);
    if (!endpoint) continue;
    const typeKey = endpoint.type.toLowerCase();
    if (seenType.has(typeKey)) continue;
    seenType.add(typeKey);
    endpoint.name = uniqueEndpointName(endpoint.name, seenName);
    seenName.add(endpoint.name);
    out.push(endpoint);
  }
  return out;
}

/**
 * 读取容错：把任意 JSON 值归一为条目形状（不校验业务规则，不抛错）。
 * 未知字段被丢弃；mappings 缺失/为空且 model 非空时默认 [model]；
 * 缺省值 enabled=true、type=''、endpoints=[]；行 pricing 只在存储存在时保留原始 12 键。
 * 旧字段 upstream/capabilities/typeConfig 仅用于旧数据转换：有 upstream 时
 * model = upstream，mappings 默认 [旧 model]（由调用方迁移/保存时写入）。
 */
/** 模型行预算（只保存/回读/版本，不执行）：非对象/空配置丢弃；归一后保留 7 键。 */
export function normalizeAiModelBudgetValue(value: unknown): AiBudgetValue | null {
  if (!isPlainObject(value)) return null;
  const normalized = normalizeAiBudget(value, { strict: false }).value;
  return budgetHasConfig(normalized) ? normalized : null;
}

export function normalizeAiModelEntry(raw: unknown): AiModelEntry {
  const source: Record<string, unknown> = isPlainObject(raw) ? raw : {};
  const model = trimText(source.model);
  const upstream = trimText(source.upstream);
  const entry: AiModelEntry = {
    model: upstream || model,
    mappings: stringList(source.mappings),
    enabled: source.enabled !== false,
    type: trimText(source.type).toLowerCase(),
    endpoints: normalizeAiModelEndpoints(source.endpoints),
  };
  if (!entry.mappings.length) {
    const legacyName = upstream ? model : entry.model;
    if (legacyName) entry.mappings = [legacyName];
  }
  const pricing = aiStoredRowPricing(source.pricing);
  if (pricing) entry.pricing = pricing;
  const budget = normalizeAiModelBudgetValue(source.budget);
  if (budget) entry.budget = budget;
  return entry;
}

/**
 * 解析 ai_models 列。空值/非法 JSON/非数组/空数组返回 null，
 * 由调用方回退到单模型 ai_model（读取等价）。
 */
export function parseAiModelsColumn(value: unknown): AiModelEntry[] | null {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) return null;
  let list: unknown;
  try {
    list = JSON.parse(text);
  } catch {
    return null;
  }
  if (!Array.isArray(list) || !list.length) return null;
  return list.map((item: unknown) => normalizeAiModelEntry(item));
}

/**
 * 行端点回退（仅旧数据）：资源级端点中与该行有效类型兼容的子集；
 * 没有兼容项时使用该类型默认端点（chat 按资源 protocol 派生）。
 */
export function aiFallbackEndpointsForType(
  ai: AiModelResource | null | undefined,
  modelType: unknown,
): AiModelEndpoint[] {
  const type = normalizeAiModelType(modelType);
  const compatible = aiEndpointsOf(ai).filter((endpoint) =>
    aiEndpointCompatibleWithModelType(type, endpoint),
  );
  if (compatible.length) return compatible;
  return defaultAiEndpointsForModelType(type, ai?.protocol);
}

/**
 * 有效值视图：原始字段 + 派生字段。index 为在列表中的序号（0 起），
 * endpoints 为行原始端点；effectiveEndpoints 在行缺端点时回退资源级/类型默认。
 * pricing 为原始行对象（无则 {}）；effectivePricing/pricingSource 见 model-pricing.js。
 */
function aiModelRowView(
  raw: unknown,
  ai: AiModelResource | null | undefined,
  index: number,
): AiModelRow {
  const entry = normalizeAiModelEntry(raw);
  const resourceType = normalizeAiModelType(ai?.modelType);
  const effectiveType = normalizeAiModelType(entry.type || resourceType);
  const endpointsInherited = entry.endpoints.length === 0;
  const effectiveEndpoints = endpointsInherited
    ? aiFallbackEndpointsForType(ai, effectiveType)
    : entry.endpoints;
  const pricing: Record<string, unknown> = isPlainObject(entry.pricing) ? entry.pricing : {};
  const budget: Record<string, unknown> = isPlainObject(entry.budget) ? entry.budget : {};
  const effectivePricing = aiEffectivePricingForRow(ai, { effectiveType, pricing });
  const rowPricing = pricing.configured === true;
  return {
    ...entry,
    index,
    pricing,
    budget,
    effectivePricing,
    pricingSource: rowPricing ? 'row' : 'none',
    effectiveType,
    effectiveEndpoints,
    endpointsInherited,
    typeInherited: !entry.type,
    mappingCount: entry.mappings.length,
  };
}

/** ai.models 为空/缺失/损坏时回退到 ai.model 单行（mappings=[ai.model]）；都空返回空数组。 */
export function aiModelRows(ai: AiModelResource | null | undefined): AiModelRow[] {
  const list =
    Array.isArray(ai?.models) && (ai.models as unknown[]).length
      ? ai.models
      : trimText(ai?.model)
        ? [{ model: ai?.model }]
        : [];
  return list.map((raw: unknown, index: number) => aiModelRowView(raw, ai, index));
}

/** 模型数（含停用）；无模型返回 0。 */
export function aiModelCount(ai: AiModelResource | null | undefined) {
  return aiModelRows(ai).length;
}

/** 对外名总数（含停用行）。 */
export function aiMappingCount(ai: AiModelResource | null | undefined) {
  return aiModelRows(ai).reduce((sum, row) => sum + row.mappings.length, 0);
}

/** 兼容镜像 ai.model：首个启用条目的首个映射，没有启用条目时取第 1 条；无条目返回空串。 */
export function aiModelMirror(ai: AiModelResource | null | undefined) {
  const rows = aiModelRows(ai);
  if (!rows.length) return '';
  const chosen = rows.find((row) => row.enabled) || rows[0];
  return chosen.mappings[0] || chosen.model;
}

/**
 * 兼容镜像 ai.endpoints：首个启用行的端点（没有启用行取第 1 行）。
 * 保存时写回 ai_endpoints 列；旧代码/回滚读取。
 */
export function aiModelMirrorEndpoints(ai: AiModelResource | null | undefined) {
  const rows = aiModelRows(ai);
  if (!rows.length) return [];
  const chosen = rows.find((row) => row.enabled) || rows[0];
  return chosen.endpoints.length ? chosen.endpoints : chosen.effectiveEndpoints;
}

/** 所有行端点的并集（含停用行），按 type 不区分大小写去重、保留首次顺序；供展示摘要。 */
export function aiEndpointUnion(ai: AiModelResource | null | undefined) {
  const out: AiModelEndpoint[] = [];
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

/** 所有行端点类型并集（去重）；旧单模型与资源级端点视图等价。 */
export function aiEndpointTypeUnion(ai: AiModelResource | null | undefined) {
  return [...new Set(aiEndpointUnion(ai).map((endpoint) => endpoint.type))];
}

/** 所有行端点总数（含停用行）；用于“M 条端点 · 按模型配置”。 */
export function aiEndpointCount(ai: AiModelResource | null | undefined) {
  return aiModelRows(ai).reduce((sum, row) => sum + row.effectiveEndpoints.length, 0);
}

/** 资源内出现过的有效类型（去重，含停用行）；供端点校验/展示。 */
export function aiModelTypes(ai: AiModelResource | null | undefined) {
  return [...new Set(aiModelRows(ai).map((row) => row.effectiveType))];
}

/** 启用行的有效类型（去重）。 */
export function aiModelEnabledTypes(ai: AiModelResource | null | undefined) {
  return [
    ...new Set(
      aiModelRows(ai)
        .filter((row) => row.enabled)
        .map((row) => row.effectiveType),
    ),
  ];
}

/** 启用行中 mappings 包含客户端模型名的条目（trim、区分大小写）。 */
export function aiModelHitRows(ai: AiModelResource | null | undefined, clientModel: unknown) {
  const model = trimText(clientModel);
  if (!model) return [];
  return aiModelRows(ai).filter((row) => row.enabled && row.mappings.includes(model));
}

/**
 * 命中行对应的对外名：客户端名在 mappings 内时取客户端名（trim 后），
 * 否则回退首个映射/上游名。日志与计费归因统一使用。
 */
export function matchedMappingOf(row: AiModelRow | null | undefined, clientModel: unknown) {
  if (!row) return '';
  const model = trimText(clientModel);
  if (model && Array.isArray(row.mappings) && row.mappings.includes(model)) return model;
  return row.mappings?.[0] || row.model || '';
}

/**
 * 网关条目选择：
 * 1. 客户端 model 命中启用条目时优先用它；命中条目与入口类型不兼容时
 *    返回 matched=true、compatible=false（调用方按既有 400 处理）；
 * 2. 未命中时取第一个「启用且有效类型在 types 内」的条目；
 * 3. 没有可用条目返回 null。
 * types 为空/缺省表示不限类型。
 */
export function resolveAiModelRow(
  ai: AiModelResource | null | undefined,
  { clientModel = '', types = null }: { clientModel?: unknown; types?: unknown } = {},
): { row: AiModelRow; matched: boolean; compatible: boolean } | null {
  const accepted = Array.isArray(types) && types.length ? new Set(types) : null;
  const rows = aiModelRows(ai).filter((row) => row.enabled);
  const ofType = (list: AiModelRow[]) =>
    accepted ? list.filter((row) => accepted.has(row.effectiveType)) : list;
  const hits = aiModelHitRows(ai, clientModel);
  if (hits.length) {
    const compatible = ofType(hits);
    if (compatible.length) return { row: compatible[0], matched: true, compatible: true };
    return { row: hits[0], matched: true, compatible: false };
  }
  const fallback = ofType(rows);
  if (fallback.length) return { row: fallback[0], matched: false, compatible: true };
  return null;
}

/** 场景状态：none=没有该场景类型的行；disabled=有但全停用；ready=至少 1 个启用行。 */
export function aiSceneState(ai: AiModelResource | null | undefined, scene: unknown) {
  const rows = aiModelRows(ai).filter((row) => aiSceneAcceptsModelType(scene, row.effectiveType));
  if (!rows.length) return 'none';
  return rows.some((row) => row.enabled) ? 'ready' : 'disabled';
}

/** 端点是否兼容某个有效类型（供网关按命中条目过滤端点）。 */
export function aiEndpointAllowsModelType(
  endpoint: AiEndpointConfig | string | null | undefined,
  modelType: unknown,
) {
  return aiEndpointCompatibleWithModelType(modelType, endpoint);
}

/**
 * 命中条目的有效 ai 视图：把条目的上游模型名与行端点覆盖到资源级 ai 上，
 * 供 TTS/图像/视频等按条目配置构造请求；不写回数据库/API。
 * 行级 typeConfig 已冻结移除：typeConfig 始终取资源级旧值（仅后端回退）。
 */
export function aiWithRowOverrides(
  ai: AiModelResource | null | undefined,
  row: AiModelRow | null | undefined,
): AiModelResource {
  if (!row) return ai || {};
  return {
    ...(ai || {}),
    model: row.model,
    endpoints: row.effectiveEndpoints,
  };
}

/**
 * 某个有效类型的端点：优先取该类型首个行的有效端点（行端点/旧数据回退），
 * 没有该类型行时回退资源级端点过滤（纯 ai 对象/旧调用等价）。
 */
export function aiEndpointsForModelType(
  ai: AiModelResource | null | undefined,
  modelType: unknown,
): AiModelEndpoint[] {
  const type = normalizeAiModelType(modelType);
  const row = aiModelRows(ai).find((item) => item.effectiveType === type);
  if (row) return row.effectiveEndpoints;
  return aiEndpointsOf(ai).filter((endpoint) => aiEndpointAllowsModelType(endpoint, type));
}

/** 按对外名（映射）解析命中条目的计费作用域；找不到条目时按资源级类型默认。 */
export function aiBillingScopeForModel(
  ai: AiModelResource | null | undefined,
  model: unknown,
): AiBillingScope {
  const name = trimText(model);
  const row = name
    ? aiModelRows(ai).find((item) => item.mappings.includes(name) || item.model === name)
    : null;
  return aiBillingScopeForRow(ai, row);
}

/** 按对外名（映射）解析命中条目的有效 pricing；找不到条目时未计费。 */
export function aiEffectivePricingForModel(
  ai: AiModelResource | null | undefined,
  model: unknown,
): AiEffectivePricing {
  const name = trimText(model);
  const row = name
    ? aiModelRows(ai).find((item) => item.mappings.includes(name) || item.model === name)
    : null;
  return aiEffectivePricingForRow(ai, row);
}
