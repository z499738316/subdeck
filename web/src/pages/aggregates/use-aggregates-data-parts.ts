import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import type { McpAggregationView } from '@/lib/contracts/generated';
import { queryKeys } from '@/lib/query-keys';
import { useEnumParam, useStringParam } from '@/hooks/use-url-state';
import { usePageParam } from '@/hooks/use-page-param';
import type { AggregateFilter } from './aggregate-model';
import type { Aggregate, RuleFormat } from '@/pages/aggregates/aggregate-types';
import { toAggregate } from '@/pages/aggregates/aggregate-types';
import { isExpired, useExpiryNow } from './aggregate-expiry-model';

interface AggregatesQueryLike {
  data?: {
    data?: Parameters<typeof toAggregate>[0][];
    meta: { formats?: RuleFormat[] };
  };
}

interface McpAggregationsQueryLike {
  data?: { data?: McpAggregationView[] };
}

export interface PaginatedQueryLike {
  isSuccess: boolean;
  data?: {
    pagination?: { total: number; page: number; pageSize: number; totalPages: number };
  };
}

export function useAggregateUrlState(filters: readonly AggregateFilter[]) {
  const [kind] = useEnumParam<AggregateFilter>('kind', filters, 'all');
  const [search] = useStringParam('q');
  const [urlParams, setUrlParams] = useSearchParams();
  const { page, setPage, replacePage } = usePageParam();
  const updateUrl = (mutate: (next: URLSearchParams) => void) => {
    const next = new URLSearchParams(urlParams);
    mutate(next);
    setUrlParams(next, { replace: false });
  };
  const setKind = (next: AggregateFilter) =>
    updateUrl((params) => {
      if (next === 'all') params.delete('kind');
      else params.set('kind', next);
      params.delete('page');
    });
  const setSearch = (next: string) =>
    updateUrl((params) => {
      if (next) params.set('q', next);
      else params.delete('q');
      params.delete('page');
    });
  const clearFilters = () =>
    updateUrl((params) => {
      params.delete('kind');
      params.delete('q');
      params.delete('page');
    });
  return { kind, search, page, setPage, replacePage, setKind, setSearch, clearFilters };
}

export function useAggregateListParams(
  kind: AggregateFilter,
  page: number,
  trimmedSearch: string,
  pageSize: number,
) {
  const normalParams = React.useMemo(() => {
    const statsOnly = kind === 'mcp';
    return {
      page: statsOnly ? 1 : page,
      pageSize: statsOnly ? 1 : pageSize,
      ...(statsOnly || kind === 'all' ? {} : { kind }),
      ...(!statsOnly && trimmedSearch ? { q: trimmedSearch } : {}),
    };
  }, [kind, page, trimmedSearch, pageSize]);
  const mcpParams = React.useMemo(
    () =>
      kind === 'mcp'
        ? { page, pageSize, ...(trimmedSearch ? { q: trimmedSearch } : {}) }
        : { page: 1, pageSize: 1 },
    [kind, page, pageSize, trimmedSearch],
  );
  return { normalParams, mcpParams };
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

function expiryKeysOf(
  items: Aggregate[],
  mcpItems: McpAggregationView[],
): Array<string | null | undefined> {
  return [...items.map((item) => item.expiresAt), ...mcpItems.map((item) => item.expiresAt)];
}

export function useAggregateListData(
  aggregates: AggregatesQueryLike,
  mcpAggregations: McpAggregationsQueryLike,
) {
  const items = React.useMemo(
    () => (aggregates.data?.data || []).map(toAggregate),
    [aggregates.data],
  );
  const mcpItems = React.useMemo(() => mcpAggregations.data?.data || [], [mcpAggregations.data]);
  // 统一到期时钟：30 秒重算 + 60 秒内到期的一次性定时器；卡片共用同一 now。
  const expiryNow = useExpiryNow(expiryKeysOf(items, mcpItems));
  useExpiryInvalidation(items, mcpItems, expiryNow);
  const formats: RuleFormat[] = React.useMemo(
    () => aggregates.data?.meta.formats || [],
    [aggregates.data],
  );
  return { items, mcpItems, expiryNow, formats };
}

export function useAggregatePaginationSync(
  activeQuery: PaginatedQueryLike,
  page: number,
  replacePage: (page: number) => void,
) {
  const activePagination = activeQuery.data?.pagination;
  const activeTotal = activePagination?.total;
  const activeTotalPages = activePagination?.totalPages;
  const activeSuccess = activeQuery.isSuccess;
  React.useEffect(() => {
    if (!activeSuccess || activeTotal === undefined || activeTotalPages === undefined) return;
    if (activeTotal === 0) {
      if (page !== 1) replacePage(1);
      return;
    }
    if (page > activeTotalPages) replacePage(activeTotalPages);
  }, [activeSuccess, activeTotal, activeTotalPages, page, replacePage]);
  return activeSuccess && activePagination && activePagination.total > 0
    ? {
        total: activePagination.total,
        page: activePagination.page,
        pageSize: activePagination.pageSize,
        pageCount: activePagination.totalPages,
      }
    : null;
}
