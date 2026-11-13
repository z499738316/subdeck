import { useMemo } from 'react';
import type { Resource } from '@/lib/api-types';
import { mcpServerParts } from '@/pages/mcp/servers/server-model';
import { aiCountDisplays, buildFilterCounts } from './resource-counts';
import { applyFilters, aiTypeCounts } from './resource-filters';
import { normalizeSubscriptionChecks } from './subscription-check-model';
import { useResourcePageQueries, type ResourcePageParams } from './use-resources-page';

const EMPTY_RESOURCES: Resource[] = [];

export function useResourcePageData(params: ResourcePageParams) {
  const { resources, settings, subscriptions, mcp } = useResourcePageQueries();
  const items = resources.data?.items ?? EMPTY_RESOURCES;
  const subscriptionTotal = subscriptions.data
    ? normalizeSubscriptionChecks(subscriptions.data).summary.total
    : null;
  // MCP 计数与列表同源：内置 + 外部；加载中/失败时该段显示 `—`，不阻塞其它计数。
  const mcpParts = mcpServerParts(mcp.data);
  const mcpTotal = mcp.data && !mcp.isError ? mcpParts.total : null;
  const filtered = useMemo(
    () =>
      applyFilters(items, {
        filter: params.filter,
        query: params.query,
        aiType: params.aiType,
      }),
    [items, params.filter, params.query, params.aiType],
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
  return {
    resources,
    settings,
    subscriptions,
    mcp,
    mcpParts,
    items,
    filtered,
    counts,
    aiCounts,
    baseUrl: settings.data?.baseUrl || window.location.origin,
  };
}
