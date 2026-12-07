import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { McpAggregationView } from '@/lib/contracts/generated';
import type {
  Aggregate,
  AggregateKind,
  JsonObject,
  RuleFormat,
} from '@/pages/aggregates/aggregate-types';
import { toAggregate } from '@/pages/aggregates/aggregate-types';
import { api } from '@/lib/api';
import { ApiError, errorMessage } from '@/lib/errors';
import { warningText } from '@/lib/warning-text';
import { queryKeys } from '@/lib/query-keys';
import { toast } from '@/lib/toast';
import { useEnumParam, useStringParam } from '@/hooks/use-url-state';
import {
  AGGREGATE_KINDS,
  aggregateMatches,
  aiAggregatesOf,
  type AggregateFilter,
  type AggregateResourcesState,
} from './aggregate-model';
import { isExpired, useExpiryNow } from './aggregate-expiry-model';
import { filterAggregations, membersOf } from '@/pages/mcp/aggregations/aggregation-model';
import { notifyAggregationCheck } from '@/pages/mcp/aggregations/check-notify';
import { hasCheckFeedback, type CheckOutcome } from '@/components/mcp/check-model';

const FILTERS: AggregateFilter[] = ['all', ...AGGREGATE_KINDS, 'mcp'];
/** 聚合页每 30 秒追一次到期状态（后台不轮询；窗口聚焦时也会 refetch）。 */
const AGGREGATES_REFETCH_MS = 30_000;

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
  search: string;
  aggregates: QueryState;
  mcpAggregations: QueryState;
  now: number;
}

/** 计数/统计/筛选派生值（01 §4.2）：MCP 未就绪不计入；已到期按 expiresAt，不依赖后台改写开关。 */
function useAggregateDerived(input: DerivedInput) {
  const { items, mcpItems, kind, search, aggregates, mcpAggregations, now } = input;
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
        items.filter((item) => item.enabled && !isExpired(item.expiresAt, now)).length +
        (mcpReady
          ? mcpItems.filter((item) => item.enabled && !isExpired(item.expiresAt, now)).length
          : 0),
      protected:
        items.filter((item) => item.hasAccessToken).length +
        (mcpReady ? mcpItems.filter((item) => Number(item.activeTokenCount) > 0).length : 0),
      // 已到期口径与「聚合总数」一致：普通聚合 + MCP，按到期时刻判断，不等后台改写开关。
      expired:
        items.filter((item) => isExpired(item.expiresAt, now)).length +
        (mcpReady ? mcpItems.filter((item) => isExpired(item.expiresAt, now)).length : 0),
    }),
    [items, mcpItems, mcpReady, now],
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

/**
 * 本地时间越过 expiresAt 时 invalidate 一次，追上服务端已改写的 enabled（2.1.5）。
 * 只对「上一次未到期、现在到期」的聚合触发；首帧或新数据里已到期的聚合不额外请求。
 * 展示本身按 derived expired，不回弹。
 */
function useExpiryInvalidation(
  items: Aggregate[],
  mcpItems: McpAggregationView[],
  now: number,
): void {
  const queryClient = useQueryClient();
  const signature = React.useMemo(() => {
    const entries: string[] = [];
    for (const item of items) {
      entries.push(`a${item.id}:${isExpired(item.expiresAt, now) ? 1 : 0}`);
    }
    for (const item of mcpItems) {
      entries.push(`m${item.id}:${isExpired(item.expiresAt, now) ? 1 : 0}`);
    }
    return entries.join('|');
  }, [items, mcpItems, now]);
  const previous = React.useRef<Map<string, boolean> | null>(null);
  React.useEffect(() => {
    const current = new Map<string, boolean>();
    for (const entry of signature ? signature.split('|') : []) {
      const [key, flag] = entry.split(':');
      current.set(key, flag === '1');
    }
    const before = previous.current;
    previous.current = current;
    if (!before) return;
    let crossed = false;
    for (const [key, expired] of current) {
      if (expired && before.get(key) === false) {
        crossed = true;
        break;
      }
    }
    if (!crossed) return;
    void queryClient.invalidateQueries({ queryKey: queryKeys.aggregates });
    void queryClient.invalidateQueries({ queryKey: queryKeys.mcpAggregations });
  }, [signature, queryClient]);
}

function useAggregateQueries() {
  const aggregates = useQuery({
    queryKey: queryKeys.aggregates,
    queryFn: () => api.aggregates(),
    refetchInterval: AGGREGATES_REFETCH_MS,
    refetchOnWindowFocus: true,
  });
  const mcpAggregations = useQuery({
    queryKey: queryKeys.mcpAggregations,
    queryFn: () => api.mcpAggregations(),
    refetchInterval: AGGREGATES_REFETCH_MS,
    refetchOnWindowFocus: true,
  });
  const subscriptions = useQuery({
    queryKey: queryKeys.subscriptions,
    queryFn: () => api.subscriptions(),
  });
  const resources = useQuery({ queryKey: queryKeys.resources, queryFn: () => api.resources() });
  const overview = useQuery({
    queryKey: queryKeys.subscriptionsOverview,
    queryFn: () => api.substoreOverview(),
  });
  return { aggregates, mcpAggregations, subscriptions, resources, overview };
}

/** 到期时钟只关心所有聚合的到期时刻；抽出来保持主 hook 行数。 */
function expiryKeysOf(
  items: Aggregate[],
  mcpItems: McpAggregationView[],
): Array<string | null | undefined> {
  return [...items.map((item) => item.expiresAt), ...mcpItems.map((item) => item.expiresAt)];
}

export function useAggregatesData() {
  const [kind, setKind] = useEnumParam<AggregateFilter>('kind', FILTERS, 'all');
  const [search, setSearch] = useStringParam('q');
  const { aggregates, mcpAggregations, subscriptions, resources, overview } = useAggregateQueries();
  const items = React.useMemo(
    () => (aggregates.data?.data || []).map(toAggregate),
    [aggregates.data],
  );
  const mcpItems = React.useMemo(() => mcpAggregations.data?.data || [], [mcpAggregations.data]);
  // 统一到期时钟：30 秒重算 + 60 秒内到期的一次性定时器；统计与卡片共用同一 now。
  const expiryNow = useExpiryNow(expiryKeysOf(items, mcpItems));
  useExpiryInvalidation(items, mcpItems, expiryNow);
  const formats: RuleFormat[] = React.useMemo(
    () => aggregates.data?.meta.formats || [],
    [aggregates.data],
  );
  const { counts, totals, filtered, filteredMcp, resultCount, normalState, mcpState } =
    useAggregateDerived({
      items,
      mcpItems,
      kind,
      search,
      aggregates,
      mcpAggregations,
      now: expiryNow,
    });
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
