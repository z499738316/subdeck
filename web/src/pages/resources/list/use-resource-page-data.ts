import { useMemo } from 'react';
import type { ResourceSummary } from '@/lib/contracts/generated';
import { mcpServerParts } from '@/pages/mcp/servers/server-model';
import { aiCountDisplays, buildFilterCounts } from './resource-counts';
import { applyFilters, aiTypeCounts } from './resource-filters';
import { normalizeSubscriptionChecks } from './subscription-check-model';
import { useResourcePageQueries, type ResourcePageParams } from './use-resources-page';

const EMPTY_RESOURCES: ResourceSummary[] = [];

export function useResourcePageData(params: ResourcePageParams) {
  const { resources, subscriptions, mcp } = useResourcePageQueries();
  const items = resources.data?.data ?? EMPTY_RESOURCES;
  const resourceTotal = resources.data?.pagination.total ?? null;
  const subscriptionView = useMemo(
    () => (subscriptions.data ? normalizeSubscriptionChecks(subscriptions.data) : null),
    [subscriptions.data],
  );
  const subscriptionTotal = subscriptionView ? subscriptionView.summary.total : null;
  // MCP 计数与列表同源：内置 + 外部；加载中/失败时该段显示 `—`，不阻塞其它计数。
  const mcpParts = useMemo(() => mcpServerParts(mcp.data), [mcp.data]);
  const mcpTotal = mcp.data && !mcp.isError ? mcpParts.total : null;
  const filtered = useMemo(
    () =>
      applyFilters(items, {
        filter: params.filter,
        query: params.query,
        aiType: params.aiType,
        aiEnabled: params.aiEnabled,
      }),
    [items, params.filter, params.query, params.aiType, params.aiEnabled],
  );
  const counts = useMemo(
    () =>
      buildFilterCounts({
        resources: items,
        resourceFailed: resources.isError,
        subscriptionTotal,
        mcpTotal,
      }),
    [items, resources.isError, subscriptionTotal, mcpTotal],
  );
  const aiCounts = useMemo(
    () => aiCountDisplays(aiTypeCounts(items), resources.isError),
    [items, resources.isError],
  );
  const sourceState: 'ready' | 'loading' | 'error' = resources.isPending
    ? 'loading'
    : resources.isError
      ? 'error'
      : 'ready';
  return {
    resources,
    subscriptions,
    subscriptionView,
    mcp,
    mcpParts,
    items,
    resourceTotal,
    filtered,
    counts,
    aiCounts,
    sourceState,
  };
}
