import type { ResourceSummary } from '@/lib/contracts/generated';
import { RESOURCE_FILTERS, type FilterCounts } from '@/lib/resource-type-filters';
import { countResources } from './resource-filters';

export interface FilterCountInput {
  resources: readonly ResourceSummary[];
  resourceFailed: boolean;
  /** null 表示订阅计数尚未加载或读取失败。 */
  subscriptionTotal: number | null;
  /** null 表示 MCP 计数尚未加载或读取失败。 */
  mcpTotal: number | null;
}

/**
 * 主筛选计数：订阅与 MCP 用各自 Query；「全部」= 资源 + 订阅 + MCP（含内置）。
 * 数据未就绪时返回 `—`，不让一个段失败阻塞其它计数。
 */
export function buildFilterCounts(input: FilterCountInput): FilterCounts {
  const { resources, resourceFailed, subscriptionTotal, mcpTotal } = input;
  const counts: FilterCounts = {};
  for (const item of RESOURCE_FILTERS) {
    if (item.key === 'mcp') counts[item.key] = mcpTotal ?? '—';
    else if (item.key === 'subscriptions') counts[item.key] = subscriptionTotal ?? '—';
    else if (resourceFailed) counts[item.key] = '—';
    else counts[item.key] = countResources(resources, item.key);
  }
  counts.all =
    resourceFailed || subscriptionTotal === null || mcpTotal === null
      ? '—'
      : resources.length + subscriptionTotal + mcpTotal;
  return counts;
}

export function aiCountDisplays<T extends string>(
  counts: Record<T, number>,
  resourceFailed: boolean,
): Record<T, number | string> {
  if (!resourceFailed) return counts;
  const empty = {} as Record<T, number | string>;
  for (const key of Object.keys(counts) as T[]) empty[key] = '—';
  return empty;
}
