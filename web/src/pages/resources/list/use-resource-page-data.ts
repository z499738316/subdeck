import { useMemo } from 'react';
import type { Resource } from '@/lib/api-types';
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
  const mcpTotal = mcp.data ? mcp.data.items.length : null;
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
    items,
    filtered,
    counts,
    aiCounts,
    baseUrl: settings.data?.baseUrl || window.location.origin,
  };
}
