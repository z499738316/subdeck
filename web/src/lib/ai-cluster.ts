/*
 * AI 集群（一个 AI 资源 = 一个上游连接 + 多个模型）的只读派生：列表卡/表格/页头共用。
 * 与 ai-models.ts 的分工：那里是“行视图”，这里只做集群级聚合（类型分布、对外名预览、
 * 搜索命中、端点并集短名、Key 状态、base host），不得写回表单或保存 payload。
 *
 * 语义（P1a）：row.model = 上游模型名，row.mappings = 对外名（客户端请求名）。
 * 列表/搜索/预览以对外名为客户端可见名，同时覆盖上游名。
 */
import type { ResourceAi, ResourceSummary } from './contracts/generated';
import { endpointTypeShort } from './ai-endpoints';
import {
  AI_BILLING_UNIT_LABELS,
  AI_MODEL_TYPE_SHORT,
  AI_MODEL_TYPES,
  aiModelRows,
  aiPricingViewForRow,
  endpointUnionOfAi,
  modelTypesOf,
  normalizeModelType,
  typeSummaryOf,
  type AiEffectivePricing,
  type AiPricingSource,
} from './ai-models';
import { mappingsOf } from './ai-model-mappings';

function compactNumber(value: number): string {
  if (!Number.isFinite(value)) return '0';
  const rounded = Math.round(value * 1_000_000) / 1_000_000;
  return String(rounded);
}

/** 价格金额：¥2 / ¥0.015（最多 6 位小数，去尾零）。 */
export function formatAiPrice(value: number): string {
  return `¥${compactNumber(value)}`;
}

function groupNumber(value: number): string {
  const text = String(Math.max(0, Math.round(value)));
  return text.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function multiplierSuffix(pricing: AiEffectivePricing): string {
  return pricing.multiplier === 1 ? '' : ` · ×${compactNumber(pricing.multiplier)}`;
}

/** 价格是否全 0（按模式的有效价格字段）。 */
export function aiPricingAllZero(pricing: AiEffectivePricing): boolean {
  if (pricing.mode === 'usage') {
    return (
      pricing.input === 0 &&
      pricing.output === 0 &&
      pricing.cacheWrite === 0 &&
      pricing.cacheRead === 0 &&
      pricing.request === 0
    );
  }
  if (pricing.mode === 'per_request') return pricing.request === 0;
  if (pricing.mode === 'per_unit') return pricing.unitPrice === 0;
  return false;
}

/** 价格摘要：按量/按次/按单位/表达式；全 0 追加「 · 全 0」。 */
export function aiPricingSummary(pricing: AiEffectivePricing): string {
  const zero = aiPricingAllZero(pricing) ? ' · 全 0' : '';
  if (pricing.mode === 'per_request') {
    return `按次 · ${formatAiPrice(pricing.request)}/次${multiplierSuffix(pricing)}${zero}`;
  }
  if (pricing.mode === 'per_unit') {
    const unit = AI_BILLING_UNIT_LABELS[pricing.unit] ?? pricing.unit;
    return `按单位 · ${formatAiPrice(pricing.unitPrice)} / ${groupNumber(
      pricing.unitSize,
    )} ${unit}${multiplierSuffix(pricing)}${zero}`;
  }
  if (pricing.mode === 'expression') {
    return '表达式 · 自定义公式';
  }
  const requestSuffix = pricing.request > 0 ? ` · +${formatAiPrice(pricing.request)}/次` : '';
  return `按量 · 入 ${formatAiPrice(pricing.input)} / 出 ${formatAiPrice(
    pricing.output,
  )} / 百万 tokens${requestSuffix}${multiplierSuffix(pricing)}${zero}`;
}

export interface AiPricingSummaryView {
  source: AiPricingSource;
  label: '本行' | '未计费';
  summary: string;
  allZero: boolean;
}

const PRICING_SOURCE_LABELS: Record<AiPricingSource, AiPricingSummaryView['label']> = {
  row: '本行',
  none: '未计费',
};

function summaryView(pricing: AiEffectivePricing, source: AiPricingSource): AiPricingSummaryView {
  const row = source === 'row';
  return {
    source,
    label: PRICING_SOURCE_LABELS[source],
    summary: row ? aiPricingSummary(pricing) : '未计费；仍记录用量。',
    allZero: row && aiPricingAllZero(pricing),
  };
}

/** 模型行（或单模型）价格摘要：只有「本行 / 未计费」，无集群默认分支。 */
export function clusterModelPricingSummary(
  ai: ResourceAi | null | undefined,
  rowIndex: number | null = null,
): AiPricingSummaryView {
  const rawModels = Array.isArray(ai?.models) ? ai.models : [];
  const raw =
    rowIndex !== null && rawModels[rowIndex]
      ? rawModels[rowIndex]
      : ai?.model
        ? { model: ai.model }
        : null;
  const resourceType = normalizeModelType(ai?.modelType);
  const rowType =
    raw && typeof raw === 'object' ? String((raw as { type?: unknown }).type ?? '').trim() : '';
  const effectiveType = normalizeModelType(rowType || resourceType);
  const view = aiPricingViewForRow(ai, raw, effectiveType);
  return summaryView(view.effectivePricing, view.pricingSource);
}

export interface AiTypeCount {
  type: string;
  short: string;
  count: number;
}

function typeOrder(type: string): number {
  const index = (AI_MODEL_TYPES as readonly string[]).indexOf(type);
  return index < 0 ? AI_MODEL_TYPES.length : index;
}

/** 集群内各有效类型的模型数（含停用），固定按 AI_MODEL_TYPES 顺序，只返回 count>0。 */
export function clusterTypeCounts(ai: ResourceAi | null | undefined): AiTypeCount[] {
  const counts = new Map<string, number>();
  for (const row of aiModelRows(ai)) {
    counts.set(row.effectiveType, (counts.get(row.effectiveType) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([type, count]) => ({
      type,
      short: AI_MODEL_TYPE_SHORT[type] ?? type,
      count,
    }))
    .sort((left, right) => typeOrder(left.type) - typeOrder(right.type));
}

/** 类型分布摘要（保持首次出现顺序；>3 折叠为“多类型（N）”）。 */
export function clusterTypeSummary(ai: ResourceAi | null | undefined): string {
  return typeSummaryOf({ ai } as ResourceSummary, 'label');
}

export interface ClusterModelPreview {
  /** 对外名预览（启用行优先，没有启用行取全部行）。 */
  names: string[];
  more: number;
  /** 全量 title：`上游名 → 对外名`，包含上游名与全部映射名。 */
  title: string;
}

/**
 * 对外名预览：启用行优先，最多 max 个对外名 + 剩余数；没有启用行时取前 max。
 * 行存在但没有对外名时返回空 names，由调用方显示「还没有对外名」。
 */
export function clusterModelPreview(
  ai: ResourceAi | null | undefined,
  max = 3,
): ClusterModelPreview {
  const rows = aiModelRows(ai);
  const active = rows.filter((row) => row.enabled);
  const source = active.length ? active : rows;
  const allNames = source.flatMap((row) => mappingsOf(row.mappings));
  const title = source
    .map((row) => {
      const mappings = mappingsOf(row.mappings);
      return mappings.length ? `${row.model || '未填写模型'} → ${mappings.join('、')}` : row.model;
    })
    .join('；');
  return {
    names: allNames.slice(0, max),
    more: Math.max(0, allNames.length - Math.min(allNames.length, max)),
    title,
  };
}

export interface ClusterEndpointSummary {
  labels: string[];
  more: number;
  title: string;
}

/** 端点并集短名（去重，最多 max 个 +N），用于卡片/表格元信息。 */
export function clusterEndpointSummary(
  ai: ResourceAi | null | undefined,
  max = 4,
): ClusterEndpointSummary {
  const union = endpointUnionOfAi(ai);
  const labels = [...new Set(union.map((endpoint) => endpointTypeShort(endpoint.type)))];
  return {
    labels: labels.slice(0, max),
    more: Math.max(0, labels.length - max),
    title: labels.length ? labels.join(' / ') : '端点未配置',
  };
}

/** 去掉 scheme、userinfo、query、fragment 与尾部斜杠；解析失败时也不得带参数。 */
function fallbackBaseHost(raw: string): string {
  const withoutScheme = raw.replace(/^[A-Za-z][A-Za-z0-9+.-]*:\/\//, '');
  const cut = [withoutScheme.indexOf('?'), withoutScheme.indexOf('#')]
    .filter((index) => index >= 0)
    .sort((a, b) => a - b)[0];
  let value = cut === undefined ? withoutScheme : withoutScheme.slice(0, cut);
  const slash = value.indexOf('/');
  const authority = slash < 0 ? value : value.slice(0, slash);
  const at = authority.lastIndexOf('@');
  if (at >= 0) value = value.slice(at + 1);
  return value.replace(/\/+$/, '');
}

/** base host（含路径前缀）：api.deepseek.com/v1；空值/非法值回退可读文本。 */
export function clusterBaseHost(ai: ResourceAi | null | undefined): string {
  const raw = String(ai?.baseUrl ?? '').trim();
  if (!raw) return '未填写接口地址';
  const withScheme = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(raw) ? raw : `https://${raw}`;
  try {
    const url = new URL(withScheme);
    const path = url.pathname.replace(/\/+$/, '');
    return `${url.host}${path}`;
  } catch {
    const fallback = fallbackBaseHost(raw);
    return fallback || '未填写接口地址';
  }
}

export type ClusterKeyStatus = 'configured' | 'missing' | 'none';

export function clusterKeyStatus(ai: ResourceAi | null | undefined): ClusterKeyStatus {
  if (ai?.auth === 'none') return 'none';
  return ai?.hasKey ? 'configured' : 'missing';
}

export const CLUSTER_KEY_STATUS_LABELS: Record<ClusterKeyStatus, string> = {
  configured: '密钥已配置',
  missing: '未配置密钥',
  none: '无需鉴权',
};

/** 集群搜索文本：集群名/slug/描述/baseUrl/上游模型名/全部对外名（小写）。 */
export function clusterSearchText(
  ai: ResourceAi | null | undefined,
  resource?: ResourceSummary,
): string {
  const parts = [
    resource?.name ?? '',
    resource?.slug ?? '',
    resource?.description ?? '',
    String(ai?.baseUrl ?? ''),
  ];
  for (const row of aiModelRows(ai)) {
    parts.push(row.model);
    parts.push(...row.mappings);
  }
  return parts.filter(Boolean).join('\n').toLowerCase();
}

export function clusterMatchesQuery(
  resource: ResourceSummary | null | undefined,
  query: string,
): boolean {
  const keyword = query.trim().toLowerCase();
  if (!keyword) return true;
  return clusterSearchText(resource?.ai, resource ?? undefined).includes(keyword);
}

/**
 * 搜索命中名称（上游模型名或对外名命中）；用于卡内“匹配模型/匹配对外名”提示。
 * 对外名优先展示；同一值只出现一次。
 */
export function clusterMatchedModels(ai: ResourceAi | null | undefined, query: string): string[] {
  const keyword = query.trim().toLowerCase();
  if (!keyword) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (name: string) => {
    if (!name || seen.has(name)) return;
    seen.add(name);
    out.push(name);
  };
  for (const row of aiModelRows(ai)) {
    for (const mapping of row.mappings) {
      if (mapping.toLowerCase().includes(keyword)) push(mapping);
    }
  }
  for (const row of aiModelRows(ai)) {
    if (row.model.toLowerCase().includes(keyword)) push(row.model || '未填写模型');
  }
  return out;
}

/** 类型分布是否包含指定类型（含停用行）。 */
export function clusterHasType(ai: ResourceAi | null | undefined, type: string): boolean {
  if (!type || type === 'all') return true;
  return modelTypesOf({ ai } as ResourceSummary).includes(type);
}

export interface ClusterModelStats {
  modelCount: number;
  enabledCount: number;
  mappingCount: number;
  endpointCount: number;
  allDisabled: boolean;
}

/** 模型数/启用数/对外名总数/端点总数（含停用行）与是否全部停用。 */
export function clusterModelStats(ai: ResourceAi | null | undefined): ClusterModelStats {
  const rows = aiModelRows(ai);
  const enabled = rows.filter((row) => row.enabled).length;
  return {
    modelCount: rows.length,
    enabledCount: enabled,
    mappingCount: rows.reduce((sum, row) => sum + row.mappings.length, 0),
    endpointCount: rows.reduce((sum, row) => sum + row.effectiveEndpoints.length, 0),
    allDisabled: rows.length > 0 && enabled === 0,
  };
}
