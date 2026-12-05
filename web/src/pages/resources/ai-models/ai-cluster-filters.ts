/*
 * AI 集群列表页的客户端筛选/计数（类型、集群启用状态、搜索）。
 * 类型语义与 lib/ai-cluster 一致：集群内「存在」该有效类型的模型（含停用）。
 * 不新增服务端查询参数；URL 事实源由 useResourcePageParams 负责。
 */
import type { ResourceSummary } from '@/lib/contracts/generated';
import { clusterHasType, clusterMatchesQuery } from '@/lib/ai-cluster';
import type { AiEnabledFilter, AiTypeFilter } from '../list/resource-filters';

export interface AiClusterFilterInput {
  type: AiTypeFilter;
  enabled: AiEnabledFilter;
  query: string;
}

export function aiClusterResources(resources: readonly ResourceSummary[]): ResourceSummary[] {
  return resources.filter((resource) => resource.kind === 'ai_model');
}

export function clusterMatchesEnabled(
  resource: ResourceSummary,
  enabled: AiEnabledFilter,
): boolean {
  if (enabled === 'all') return true;
  return Boolean(resource.enabled) === (enabled === 'on');
}

/** 类型 / 集群启用 / 搜索 AND；搜索覆盖集群名、slug、描述、baseUrl、模型名与上游映射。 */
export function clusterMatchesFilters(
  resource: ResourceSummary,
  input: AiClusterFilterInput,
): boolean {
  return (
    clusterHasType(resource.ai, input.type) &&
    clusterMatchesEnabled(resource, input.enabled) &&
    clusterMatchesQuery(resource, input.query)
  );
}

export function filterAiClusters(
  resources: readonly ResourceSummary[],
  input: AiClusterFilterInput,
): ResourceSummary[] {
  return aiClusterResources(resources).filter((resource) => clusterMatchesFilters(resource, input));
}

/** 状态 chips 计数：按集群 enabled，与类型/搜索无关。 */
export function aiEnabledCounts(
  resources: readonly ResourceSummary[],
): Record<AiEnabledFilter, number> {
  const counts: Record<AiEnabledFilter, number> = { all: 0, on: 0, off: 0 };
  for (const resource of aiClusterResources(resources)) {
    counts.all += 1;
    counts[resource.enabled ? 'on' : 'off'] += 1;
  }
  return counts;
}

export function hasActiveAiFilters(input: AiClusterFilterInput): boolean {
  return input.type !== 'all' || input.enabled !== 'all' || input.query.trim().length > 0;
}
