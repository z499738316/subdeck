import { useEffect, useMemo } from 'react';
import type { ResourceSummary } from '@/lib/contracts/generated';
import { mcpServerParts } from '@/pages/mcp/servers/server-model';
import {
  buildAiEnabledCounts,
  buildAiTypeCounts,
  buildFilterCounts,
  type ResourceListStats,
} from './resource-counts';
import { normalizeSubscriptionChecks } from './subscription-check-model';
import { useResourcePageQueries, type ResourcePageParams } from './use-resources-page';

const EMPTY_RESOURCES: ResourceSummary[] = [];

function mcpTotalOf(
  mcp: ReturnType<typeof useResourcePageQueries>['mcp'],
  fallback: number,
): number | null {
  if (!mcp.data || mcp.isError) return null;
  const meta = mcp.data.meta as
    | {
        stats?: { total?: number };
        serverCount?: number;
        builtinCount?: number;
        builtin?: unknown;
      }
    | undefined;
  if (typeof meta?.stats?.total === 'number') return meta.stats.total;
  if (typeof meta?.serverCount === 'number') {
    const builtinCount =
      typeof meta.builtinCount === 'number' ? meta.builtinCount : meta.builtin ? 1 : 0;
    return meta.serverCount + builtinCount;
  }
  return fallback;
}

function useResourcePageCounts(
  resourceStats: ResourceListStats | null,
  subscriptionTotal: number | null,
  mcpTotal: number | null,
) {
  const counts = useMemo(
    () => buildFilterCounts({ stats: resourceStats, subscriptionTotal, mcpTotal }),
    [resourceStats, subscriptionTotal, mcpTotal],
  );
  const aiCounts = useMemo(() => buildAiTypeCounts(resourceStats), [resourceStats]);
  const aiEnabledCounts = useMemo(() => buildAiEnabledCounts(resourceStats), [resourceStats]);
  return { counts, aiCounts, aiEnabledCounts };
}

function useResourcePageRecovery(
  enabled: boolean,
  pagination: { total: number; totalPages: number } | null,
  page: number,
  replacePage: (page: number) => void,
): void {
  useEffect(() => {
    if (!enabled || !pagination) return;
    if (pagination.total > 0 && page > pagination.totalPages) {
      replacePage(pagination.totalPages);
    } else if (pagination.total === 0 && page > 1) {
      replacePage(1);
    }
  }, [enabled, pagination, page, replacePage]);
}

export function useResourcePageData(params: ResourcePageParams) {
  const { resources, subscriptions, mcp } = useResourcePageQueries(params);
  const items = resources.data?.data ?? EMPTY_RESOURCES;
  const subscriptionView = useMemo(
    () => (subscriptions.data ? normalizeSubscriptionChecks(subscriptions.data) : null),
    [subscriptions.data],
  );
  const subscriptionTotal = subscriptionView ? subscriptionView.summary.total : null;
  // MCP 计数与列表同源：内置 + 外部；加载中/失败时该段显示 `—`，不阻塞其它计数。
  const mcpParts = useMemo(() => mcpServerParts(mcp.data), [mcp.data]);
  const mcpTotal = mcpTotalOf(mcp, mcpParts.total);
  const sourceState: 'ready' | 'loading' | 'error' = resources.isPending
    ? 'loading'
    : resources.isError
      ? 'error'
      : 'ready';
  // 资源分页/越界恢复只由资源列表视图（含 AI 模型）负责；订阅与 MCP 各自管理自己的页码。
  const ownsResourcePage = params.filter !== 'subscriptions' && params.filter !== 'mcp';
  const pagination = ownsResourcePage ? (resources.data?.pagination ?? null) : null;
  const resourceStats = sourceState === 'ready' ? (resources.data?.meta?.stats ?? null) : null;
  const { counts, aiCounts, aiEnabledCounts } = useResourcePageCounts(
    resourceStats,
    subscriptionTotal,
    mcpTotal,
  );
  const recoveringPage = Boolean(
    ownsResourcePage && pagination && pagination.total > 0 && params.page > pagination.totalPages,
  );
  useResourcePageRecovery(ownsResourcePage, pagination, params.page, params.replacePage);

  return {
    resources,
    subscriptions,
    subscriptionView,
    mcp,
    mcpParts,
    items,
    resourceTotal: pagination?.total ?? null,
    pagination,
    resourceStats,
    recoveringPage,
    filtered: items,
    counts,
    aiCounts,
    aiEnabledCounts,
    sourceState,
  };
}
