import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { McpAggregationView } from '@/lib/contracts/generated';
import type { Aggregate, AggregateKind, JsonObject } from '@/pages/aggregates/aggregate-types';
import { api } from '@/lib/api';
import { ApiError, errorMessage } from '@/lib/errors';
import { warningText } from '@/lib/warning-text';
import { queryKeys } from '@/lib/query-keys';
import { toast } from '@/lib/toast';
import {
  AGGREGATE_KINDS,
  aiAggregatesOf,
  type AggregateFilter,
  type AggregateResourcesState,
} from './aggregate-model';
import {
  useAggregateListData,
  useAggregateListParams,
  useAggregatePaginationSync,
  useAggregateUrlState,
} from './use-aggregates-data-parts';
import { membersOf } from '@/pages/mcp/aggregations/aggregation-model';
import { notifyAggregationCheck } from '@/pages/mcp/aggregations/check-notify';
import { hasCheckFeedback, type CheckOutcome } from '@/components/mcp/check-model';

const FILTERS: AggregateFilter[] = ['all', ...AGGREGATE_KINDS, 'mcp'];
/** 聚合页每 30 秒追一次到期状态（后台不轮询；窗口聚焦时也会 refetch）。 */
const AGGREGATES_REFETCH_MS = 30_000;
/** 通用列表分页大小（02-ui §2.1）；预览/选择器查询用 200 并在截断时显式提示。 */
const AGGREGATE_PAGE_SIZE = 50;
const PREVIEW_PAGE_SIZE = 200;

type QueryState = { isPending: boolean; isError: boolean };

function sourceState(query: QueryState): 'ready' | 'loading' | 'error' {
  if (query.isPending) return 'loading';
  return query.isError ? 'error' : 'ready';
}

function refreshAggregateSources(
  aggregates: { refetch: () => unknown },
  mcpAggregations: { refetch: () => unknown },
  subscriptions: { refetch: () => unknown },
  resources: { refetch: () => unknown },
  overview: { refetch: () => unknown },
) {
  void aggregates.refetch();
  void mcpAggregations.refetch();
  void subscriptions.refetch();
  void resources.refetch();
  void overview.refetch();
}

interface DerivedInput {
  items: Aggregate[];
  mcpItems: McpAggregationView[];
  kind: AggregateFilter;
  aggregates: QueryState & { data?: { meta?: { stats?: unknown }; pagination?: unknown } };
  mcpAggregations: QueryState & { data?: { meta?: { stats?: unknown } } };
}

interface MetaStats {
  total: number;
  enabled: number;
  protected: number;
  expired: number;
  kinds?: Partial<Record<AggregateKind, number>>;
}

interface McpStats {
  total: number;
  enabled: number;
  expired: number;
  protected: number;
}

function metaStatsOf(value: unknown): MetaStats | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  if (
    typeof record.total !== 'number' ||
    typeof record.enabled !== 'number' ||
    typeof record.protected !== 'number' ||
    typeof record.expired !== 'number'
  ) {
    return undefined;
  }
  return record as unknown as MetaStats;
}

function mcpStatsOf(value: unknown): McpStats | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  if (
    typeof record.total !== 'number' ||
    typeof record.enabled !== 'number' ||
    typeof record.expired !== 'number' ||
    typeof record.protected !== 'number'
  ) {
    return undefined;
  }
  return record as unknown as McpStats;
}

/** 服务端全量统计派生（01 AC-01）：计数与顶部统计只取 meta.stats，不由当前页推导。 */
function useAggregateDerived(input: DerivedInput) {
  const { items, mcpItems, kind, aggregates, mcpAggregations } = input;
  const normalState = sourceState(aggregates);
  const mcpState = sourceState(mcpAggregations);
  const normalStats =
    normalState === 'ready' && aggregates.data?.meta
      ? metaStatsOf(aggregates.data.meta.stats)
      : undefined;
  const mcpStats =
    mcpState === 'ready' && mcpAggregations.data?.meta
      ? mcpStatsOf(mcpAggregations.data.meta.stats)
      : undefined;
  const counts = React.useMemo(() => {
    const result: Partial<Record<AggregateFilter, number>> = {};
    if (normalStats) {
      result.all = normalStats.total;
      for (const value of AGGREGATE_KINDS) {
        result[value] = normalStats.kinds?.[value] ?? 0;
      }
    }
    if (mcpStats) result.mcp = mcpStats.total;
    return result;
  }, [normalStats, mcpStats]);
  const totals = React.useMemo(
    () =>
      normalStats && mcpStats
        ? {
            total: normalStats.total + mcpStats.total,
            enabled: normalStats.enabled + mcpStats.enabled,
            protected: normalStats.protected + mcpStats.protected,
            expired: normalStats.expired + mcpStats.expired,
          }
        : { total: 0, enabled: 0, protected: 0, expired: 0 },
    [normalStats, mcpStats],
  );
  // 普通视图只渲染普通聚合；「全部」不再混排 MCP（02-ui §2.3）。
  const filtered = kind === 'mcp' ? [] : items;
  const filteredMcp = kind === 'mcp' ? mcpItems : [];
  const active = kind === 'mcp' ? mcpAggregations : aggregates;
  const resultCount: number | 'loading' | 'unavailable' = active.isPending
    ? 'loading'
    : active.isError && !active.data
      ? 'unavailable'
      : ((active.data as { pagination?: { total?: number } } | undefined)?.pagination?.total ?? 0);
  return {
    counts,
    totals,
    filtered,
    filteredMcp,
    resultCount,
    normalState,
    mcpState,
  };
}

function useAiPageData(
  items: Aggregate[],
  resources: { isPending: boolean; isError: boolean; refetch: () => unknown },
) {
  // AI 页概览/卡片使用全部 AI 聚合（不随搜索/chips 变化）与模型资源静态健康。
  const aiAggregates = React.useMemo(() => aiAggregatesOf(items), [items]);
  const resourcesState: AggregateResourcesState = {
    loading: resources.isPending,
    error: resources.isError,
    retry: () => void resources.refetch(),
  };
  return { aiAggregates, resourcesState };
}

function useAggregateQueries(
  normalParams: Record<string, unknown>,
  mcpParams: Record<string, unknown>,
) {
  const aggregates = useQuery({
    queryKey: queryKeys.aggregatesList(normalParams),
    queryFn: ({ signal }) => api.aggregates(normalParams, signal),
    refetchInterval: AGGREGATES_REFETCH_MS,
    refetchOnWindowFocus: true,
  });
  const mcpAggregations = useQuery({
    queryKey: queryKeys.mcpAggregationsList(mcpParams),
    queryFn: ({ signal }) => api.mcpAggregations(mcpParams, signal),
    refetchInterval: AGGREGATES_REFETCH_MS,
    refetchOnWindowFocus: true,
  });
  const subscriptions = useQuery({
    queryKey: queryKeys.subscriptions,
    queryFn: () => api.subscriptions({ pageSize: PREVIEW_PAGE_SIZE }),
  });
  const resources = useQuery({
    queryKey: queryKeys.resources,
    queryFn: () => api.resources({ pageSize: PREVIEW_PAGE_SIZE }),
  });
  const overview = useQuery({
    queryKey: queryKeys.subscriptionsOverview,
    queryFn: () => api.substoreOverview(),
  });
  return { aggregates, mcpAggregations, subscriptions, resources, overview };
}

export function useAggregatesData() {
  const url = useAggregateUrlState(FILTERS);
  const { kind, setKind, search, setSearch, clearFilters, page, setPage, replacePage } = url;
  const trimmedSearch = search.trim();
  const { normalParams, mcpParams } = useAggregateListParams(
    kind,
    page,
    trimmedSearch,
    AGGREGATE_PAGE_SIZE,
  );
  const { aggregates, mcpAggregations, subscriptions, resources, overview } = useAggregateQueries(
    normalParams,
    mcpParams,
  );
  const { items, mcpItems, expiryNow, formats } = useAggregateListData(aggregates, mcpAggregations);
  const { counts, totals, filtered, filteredMcp, resultCount, normalState, mcpState } =
    useAggregateDerived({
      items,
      mcpItems,
      kind,
      aggregates,
      mcpAggregations,
    });
  const activeQuery = kind === 'mcp' ? mcpAggregations : aggregates;
  const pagination = useAggregatePaginationSync(activeQuery, page, replacePage);
  const { aiAggregates, resourcesState } = useAiPageData(items, resources);
  const refreshAll = () =>
    refreshAggregateSources(aggregates, mcpAggregations, subscriptions, resources, overview);
  return {
    kind,
    setKind,
    search,
    setSearch,
    clearFilters,
    page,
    setPage,
    aggregates,
    mcpAggregations,
    subscriptions,
    resources,
    resourcesState,
    aiAggregates,
    overview,
    formats,
    resourcesTotal: resources.data?.pagination.total ?? 0,
    subscriptionsTotal: subscriptions.data?.pagination.total ?? 0,
    counts,
    totals,
    filtered,
    filteredMcp,
    resultCount,
    normalState,
    mcpState,
    pagination,
    expiryNow,
    mcpWarning: warningText(mcpAggregations.data?.meta.warning),
    refreshAll,
  };
}

function useAggregateEditorTargets() {
  const [editorOpen, setEditorOpen] = React.useState(false);
  const [editing, setEditing] = React.useState<Aggregate | null>(null);
  const [createKind, setCreateKind] = React.useState<AggregateKind | undefined>(undefined);
  const [mcpEditorOpen, setMcpEditorOpen] = React.useState(false);
  const [mcpEditing, setMcpEditing] = React.useState<McpAggregationView | null>(null);
  const returnFocusRef = React.useRef<HTMLElement | null>(null);
  const openEditor = (
    aggregate: Aggregate | null,
    kind?: AggregateKind,
    returnFocus?: HTMLElement | null,
  ) => {
    // Radix 受控弹窗没有 DialogTrigger，关闭时的回焦目标由这里记录；
    // 经过类型选择器时由调用方传入原始「新建」按钮，避免回焦到已卸载的选项。
    returnFocusRef.current =
      returnFocus ??
      (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    setMcpEditorOpen(false);
    setMcpEditing(null);
    setEditing(aggregate);
    setCreateKind(aggregate ? undefined : kind);
    setEditorOpen(true);
  };
  const openMcpEditor = (aggregation: McpAggregationView | null) => {
    returnFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setEditorOpen(false);
    setEditing(null);
    setMcpEditing(aggregation);
    setMcpEditorOpen(true);
  };
  return {
    editorOpen,
    setEditorOpen,
    editing,
    createKind,
    openEditor,
    mcpEditorOpen,
    setMcpEditorOpen,
    mcpEditing,
    setMcpEditing,
    openMcpEditor,
    returnFocusRef,
  };
}

function useAggregateDialogTargets() {
  const [formatsTarget, setFormatsTarget] = React.useState<Aggregate | null>(null);
  const [checksTarget, setChecksTarget] = React.useState<Aggregate | null>(null);
  const [aiTarget, setAiTarget] = React.useState<Aggregate | null>(null);
  const [keysTarget, setKeysTarget] = React.useState<Aggregate | null>(null);
  const [subscriptionsOpen, setSubscriptionsOpen] = React.useState(false);
  const [deleteTarget, setDeleteTarget] = React.useState<Aggregate | null>(null);
  const [mcpDeleteTarget, setMcpDeleteTarget] = React.useState<McpAggregationView | null>(null);
  return {
    formatsTarget,
    setFormatsTarget,
    checksTarget,
    setChecksTarget,
    aiTarget,
    setAiTarget,
    keysTarget,
    setKeysTarget,
    subscriptionsOpen,
    setSubscriptionsOpen,
    deleteTarget,
    setDeleteTarget,
    mcpDeleteTarget,
    setMcpDeleteTarget,
  };
}

export function useAggregateTargets() {
  return { ...useAggregateEditorTargets(), ...useAggregateDialogTargets() };
}

export function useAggregateMutations(
  invalidate: () => Promise<unknown>,
  deleteTarget: Aggregate | null,
  setDeleteTarget: (value: Aggregate | null) => void,
) {
  const queryClient = useQueryClient();
  const [deleting, setDeleting] = React.useState(false);
  const [togglingId, setTogglingId] = React.useState<number | null>(null);
  const toggle = async (aggregate: Aggregate, enabled: boolean) => {
    setTogglingId(aggregate.id);
    try {
      await api.setAggregateEnabled(aggregate.id, enabled, aggregate.revision);
      await invalidate();
      toast.success(enabled ? '聚合已发布' : '聚合停用');
    } catch (err) {
      toast.error('切换失败', errorMessage(err));
      if (err instanceof ApiError && (err.status === 409 || err.status === 412)) {
        await queryClient.invalidateQueries({ queryKey: queryKeys.aggregates });
      }
    } finally {
      setTogglingId(null);
    }
  };
  const remove = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.deleteAggregate(deleteTarget.id, deleteTarget.revision);
      await invalidate();
      toast.success('聚合已删除');
      setDeleteTarget(null);
    } catch (err) {
      toast.error('删除失败', errorMessage(err));
    } finally {
      setDeleting(false);
    }
  };
  return { deleting, togglingId, toggle, remove };
}

/** MCP 聚合的检查/启停/删除：与普通聚合独立请求、独立重试（AC-M8）。 */
export function useMcpAggregationMutations(onDeleted: () => void) {
  const queryClient = useQueryClient();
  const invalidate = () => queryClient.invalidateQueries({ queryKey: queryKeys.mcpAggregations });
  const [checkResult, setCheckResult] = React.useState<{
    name: string;
    outcomes: CheckOutcome[];
  } | null>(null);
  const checkMutation = useMutation({
    mutationFn: (aggregation: McpAggregationView) => api.checkMcpAggregation(aggregation.id),
    onSuccess: (data, aggregation) => {
      const outcomes = notifyAggregationCheck(data, membersOf(aggregation));
      setCheckResult(outcomes.some(hasCheckFeedback) ? { name: aggregation.name, outcomes } : null);
      void invalidate();
    },
    onError: (error) => toast.error('检查失败', errorMessage(error)),
  });
  const toggleMutation = useMutation({
    mutationFn: ({ id, enabled }: { id: number; enabled: boolean }) =>
      api.updateMcpAggregation(id, { enabled } as JsonObject),
    onSuccess: (_data, variables) => {
      toast.success(variables.enabled ? 'MCP 聚合启用' : 'MCP 聚合停用');
      void invalidate();
    },
    onError: (error) => toast.error('切换失败', errorMessage(error)),
  });
  const deleteMutation = useMutation({
    mutationFn: (aggregation: McpAggregationView) => api.deleteMcpAggregation(aggregation.id),
    onSuccess: (_data, aggregation) => {
      toast.success('MCP 聚合已删除', `${aggregation.name} 的成员与 Token 已全部删除`);
      void invalidate();
      onDeleted();
    },
    onError: (error) => toast.error('删除失败', errorMessage(error)),
  });
  return {
    checkMutation,
    toggleMutation,
    deleteMutation,
    checkResult,
    dismissCheckOutcomes: () => setCheckResult(null),
    checkingId: checkMutation.isPending ? (checkMutation.variables?.id ?? null) : null,
    togglingId: toggleMutation.isPending ? (toggleMutation.variables?.id ?? null) : null,
  };
}
