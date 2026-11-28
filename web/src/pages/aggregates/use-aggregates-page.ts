import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  Aggregate,
  AggregateKind,
  JsonObject,
  McpAggregation,
  RuleFormat,
} from '@/lib/api-types';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { warningText } from '@/lib/warning-text';
import { queryKeys } from '@/lib/query-keys';
import { aggregateSecretKey, secretVault } from '@/lib/secret-vault';
import { toast } from '@/lib/toast';
import { useEnumParam, useStringParam } from '@/hooks/use-url-state';
import {
  AGGREGATE_KINDS,
  aggregateMatches,
  aiAggregatesOf,
  type AggregateFilter,
  type AggregateResourcesState,
} from './aggregate-model';
import { aggregateHasStoredToken } from './aggregate-token';
import { filterAggregations, membersOf } from '@/pages/mcp/aggregations/aggregation-model';
import { notifyAggregationCheck } from '@/pages/mcp/aggregations/check-notify';
import { hasCheckFeedback, type CheckOutcome } from '@/components/mcp/check-model';

const FILTERS: AggregateFilter[] = ['all', ...AGGREGATE_KINDS, 'mcp'];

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

/** 计数/统计/筛选派生值（01 §4.2）：MCP 未就绪不计入，有缓存只算普通聚合。 */
function useAggregateDerived(
  items: Aggregate[],
  mcpItems: McpAggregation[],
  kind: AggregateFilter,
  search: string,
  aggregates: QueryState,
  mcpAggregations: QueryState,
) {
  const mcpReady = !mcpAggregations.isPending && !mcpAggregations.isError;
  const counts = React.useMemo(() => {
    const result: Record<string, number> = { all: items.length + (mcpReady ? mcpItems.length : 0) };
    for (const value of AGGREGATE_KINDS) {
      result[value] = items.filter((item) => item.kind === value).length;
    }
    result.mcp = mcpItems.length;
    return result;
  }, [items, mcpItems, mcpReady]);
  const totals = React.useMemo(
    () => ({
      total: items.length + (mcpReady ? mcpItems.length : 0),
      enabled:
        items.filter((item) => item.enabled).length +
        (mcpReady ? mcpItems.filter((item) => item.enabled).length : 0),
      protected:
        items.filter((item) => aggregateHasStoredToken(item)).length +
        (mcpReady ? mcpItems.filter((item) => Number(item.activeTokenCount) > 0).length : 0),
      cached: items.filter((item) => Number(item.cachedBytes) > 0).length,
    }),
    [items, mcpItems, mcpReady],
  );
  const filtered = React.useMemo(
    () => (kind === 'mcp' ? [] : items.filter((item) => aggregateMatches(item, kind, search))),
    [items, kind, search],
  );
  const filteredMcp = React.useMemo(
    () => (kind === 'all' || kind === 'mcp' ? filterAggregations(mcpItems, search) : []),
    [mcpItems, kind, search],
  );
  const resultCount: number | 'loading' =
    kind === 'mcp'
      ? mcpAggregations.isPending
        ? 'loading'
        : filteredMcp.length
      : kind === 'all'
        ? aggregates.isPending || mcpAggregations.isPending
          ? 'loading'
          : filtered.length + filteredMcp.length
        : aggregates.isPending
          ? 'loading'
          : filtered.length;
  return {
    counts,
    totals,
    filtered,
    filteredMcp,
    resultCount,
    normalState: sourceState(aggregates),
    mcpState: sourceState(mcpAggregations),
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

export function useAggregatesData() {
  const [kind, setKind] = useEnumParam<AggregateFilter>('kind', FILTERS, 'all');
  const [search, setSearch] = useStringParam('q');
  const aggregates = useQuery({ queryKey: queryKeys.aggregates, queryFn: () => api.aggregates() });
  const mcpAggregations = useQuery({
    queryKey: queryKeys.mcpAggregations,
    queryFn: () => api.mcpAggregations(),
  });
  const subscriptions = useQuery({
    queryKey: queryKeys.subscriptions,
    queryFn: () => api.subscriptions(),
  });
  const resources = useQuery({ queryKey: queryKeys.resources, queryFn: () => api.resources() });
  const overview = useQuery({
    queryKey: ['substore', 'overview'],
    queryFn: () => api.substoreOverview(),
  });
  const items = React.useMemo(() => aggregates.data?.items || [], [aggregates.data]);
  const mcpItems = React.useMemo(() => mcpAggregations.data?.items || [], [mcpAggregations.data]);
  const formats: RuleFormat[] = React.useMemo(
    () => aggregates.data?.formats || [],
    [aggregates.data],
  );
  const { counts, totals, filtered, filteredMcp, resultCount, normalState, mcpState } =
    useAggregateDerived(items, mcpItems, kind, search, aggregates, mcpAggregations);
  const { aiAggregates, resourcesState } = useAiPageData(items, resources);
  const refreshAll = () =>
    refreshAggregateSources(aggregates, mcpAggregations, subscriptions, resources, overview);
  const clearFilters = () => {
    setKind('all');
    setSearch('');
  };
  return {
    kind,
    setKind,
    search,
    setSearch,
    clearFilters,
    aggregates,
    mcpAggregations,
    subscriptions,
    resources,
    resourcesState,
    aiAggregates,
    overview,
    formats,
    counts,
    totals,
    filtered,
    filteredMcp,
    resultCount,
    normalState,
    mcpState,
    mcpWarning: warningText(mcpAggregations.data?.warning),
    refreshAll,
  };
}

function useAggregateEditorTargets() {
  const [editorOpen, setEditorOpen] = React.useState(false);
  const [editing, setEditing] = React.useState<Aggregate | null>(null);
  const [createKind, setCreateKind] = React.useState<AggregateKind | undefined>(undefined);
  const [mcpEditorOpen, setMcpEditorOpen] = React.useState(false);
  const [mcpEditing, setMcpEditing] = React.useState<McpAggregation | null>(null);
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
  const openMcpEditor = (aggregation: McpAggregation | null) => {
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
  const [wizardTarget, setWizardTarget] = React.useState<Aggregate | null>(null);
  const [formatsTarget, setFormatsTarget] = React.useState<Aggregate | null>(null);
  const [checksTarget, setChecksTarget] = React.useState<Aggregate | null>(null);
  const [aiTarget, setAiTarget] = React.useState<Aggregate | null>(null);
  const [subscriptionsOpen, setSubscriptionsOpen] = React.useState(false);
  const [deleteTarget, setDeleteTarget] = React.useState<Aggregate | null>(null);
  const [mcpDeleteTarget, setMcpDeleteTarget] = React.useState<McpAggregation | null>(null);
  return {
    wizardTarget,
    setWizardTarget,
    formatsTarget,
    setFormatsTarget,
    checksTarget,
    setChecksTarget,
    aiTarget,
    setAiTarget,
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
  const [deleting, setDeleting] = React.useState(false);
  const [togglingId, setTogglingId] = React.useState<number | null>(null);
  const toggle = async (aggregate: Aggregate, enabled: boolean) => {
    setTogglingId(aggregate.id);
    try {
      await api.setAggregateEnabled(aggregate.id, enabled);
      await invalidate();
      toast.success(enabled ? '聚合已发布' : '聚合已停用');
    } catch (err) {
      toast.error('切换失败', errorMessage(err));
    } finally {
      setTogglingId(null);
    }
  };
  const remove = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.deleteAggregate(deleteTarget.id);
      secretVault.delete(aggregateSecretKey(deleteTarget.id));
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
    mutationFn: (aggregation: McpAggregation) => api.checkMcpAggregation(aggregation.id),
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
      toast.success(variables.enabled ? 'MCP 聚合已启用' : 'MCP 聚合已停用');
      void invalidate();
    },
    onError: (error) => toast.error('切换失败', errorMessage(error)),
  });
  const deleteMutation = useMutation({
    mutationFn: (aggregation: McpAggregation) => api.deleteMcpAggregation(aggregation.id),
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
