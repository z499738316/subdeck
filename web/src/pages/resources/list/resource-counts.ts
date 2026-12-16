import type { ResourceListResponse } from '@/lib/contracts/generated';
import { RESOURCE_FILTERS, type FilterCounts } from '@/lib/resource-type-filters';
import { AI_MODEL_TYPES } from './constants';
import type { AiEnabledFilter, AiTypeFilter } from './resource-filters';

/** 服务端资源列表全量统计（meta.stats，不受分页/搜索影响）。 */
export type ResourceListStats = NonNullable<ResourceListResponse['meta']>['stats'];

export interface FilterCountInput {
  /** null 表示资源统计尚未加载、读取失败或响应缺失 meta.stats。 */
  stats: ResourceListStats | null;
  /** null 表示订阅计数尚未加载或读取失败。 */
  subscriptionTotal: number | null;
  /** null 表示 MCP 计数尚未加载或读取失败。 */
  mcpTotal: number | null;
}

function numberOrDash(value: number | undefined | null): number | string {
  return typeof value === 'number' && Number.isFinite(value) ? value : '—';
}

function kindCountOf(stats: ResourceListStats | null, key: string): number | string {
  if (!stats) return '—';
  const kinds = stats.kinds as Record<string, number | undefined> | undefined;
  return numberOrDash(kinds?.[key]);
}

/**
 * 主筛选计数：资源类型来自服务端 meta.stats，订阅/MCP 用各自服务端 total。
 * 「全部」= 资源总数（与列表口径一致，不再叠加订阅/MCP）；数据未就绪显示 `—`。
 */
export function buildFilterCounts(input: FilterCountInput): FilterCounts {
  const { stats, subscriptionTotal, mcpTotal } = input;
  const counts: FilterCounts = {};
  for (const item of RESOURCE_FILTERS) {
    if (item.key === 'mcp') counts[item.key] = numberOrDash(mcpTotal);
    else if (item.key === 'subscriptions') counts[item.key] = numberOrDash(subscriptionTotal);
    else if (item.key === 'all') counts[item.key] = stats ? numberOrDash(stats.total) : '—';
    else counts[item.key] = kindCountOf(stats, item.key);
  }
  return counts;
}

/** AI 类型 chips 计数：取服务端 meta.stats.aiTypes；缺失/加载/失败显示 `—`。 */
export function buildAiTypeCounts(
  stats: ResourceListStats | null,
): Record<AiTypeFilter, number | string> {
  const result: Record<string, number | string> = {};
  if (!stats) {
    result.all = '—';
    for (const type of AI_MODEL_TYPES) result[type] = '—';
    return result as Record<AiTypeFilter, number | string>;
  }
  const aiTypes = stats.aiTypes as Record<string, number | undefined> | undefined;
  const aiEnabled = stats.aiEnabled as Record<string, number | undefined> | undefined;
  const kinds = stats.kinds as Record<string, number | undefined> | undefined;
  result.all = numberOrDash(aiEnabled?.all ?? kinds?.ai_model);
  for (const type of AI_MODEL_TYPES) result[type] = numberOrDash(aiTypes?.[type]);
  return result as Record<AiTypeFilter, number | string>;
}

/** AI 启用状态 chips 计数：取服务端 meta.stats.aiEnabled。 */
export function buildAiEnabledCounts(
  stats: ResourceListStats | null,
): Record<AiEnabledFilter, number | string> {
  if (!stats) return { all: '—', on: '—', off: '—' };
  const aiEnabled = stats.aiEnabled as Record<string, number | undefined> | undefined;
  return {
    all: numberOrDash(aiEnabled?.all),
    on: numberOrDash(aiEnabled?.on),
    off: numberOrDash(aiEnabled?.off),
  };
}
