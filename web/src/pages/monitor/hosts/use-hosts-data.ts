import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { HostItem, HostsResponse, HostsSummary } from '../monitor-types';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import type { HostsUrlState } from './hosts-url-state';

/** 主机列表查询：30 秒轮询只在页面可见时运行；切后台暂停、回前台立即刷新。 */
export const HOSTS_REFETCH_MS = 30_000;
export const HOSTS_PAGE_SIZE = 50;

export type HostsQuery = Pick<
  HostsUrlState,
  'q' | 'group' | 'status' | 'tag' | 'expiry' | 'sort' | 'page'
>;
export type HostsPagination = HostsResponse['pagination'];

export function hostsQueryParams(query: HostsQuery) {
  return {
    page: query.page,
    pageSize: HOSTS_PAGE_SIZE,
    q: query.q.trim() || undefined,
    group: query.group || undefined,
    status: query.status || undefined,
    tag: query.tag || undefined,
    expiry: query.expiry || undefined,
    sort: query.sort || undefined,
  };
}

interface HostsMetaState {
  summary: HostsSummary | null;
  agentLatestVersion: string;
  tags: string[];
  groups: string[];
}

function normalizeMeta(meta: HostsResponse['meta']): HostsMetaState {
  return {
    summary: meta.summary ?? null,
    agentLatestVersion: meta.agentLatestVersion ?? '',
    tags: meta.tags ?? [],
    groups: meta.groups ?? [],
  };
}

function readVisible(): boolean {
  return typeof document === 'undefined' || document.visibilityState !== 'hidden';
}

function usePageVisible(): boolean {
  const [visible, setVisible] = useState(readVisible);
  useEffect(() => {
    const onChange = () => setVisible(readVisible());
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, []);
  return visible;
}

function useVisibilityRefetch(visible: boolean, active: boolean, refetch: () => unknown): void {
  const wasHidden = useRef(false);
  useEffect(() => {
    if (!visible) {
      wasHidden.current = true;
      return;
    }
    if (wasHidden.current) {
      wasHidden.current = false;
      if (active) void refetch();
    }
  }, [visible, active, refetch]);
}

export interface HostsDataState {
  hosts: HostItem[];
  pagination: HostsPagination | null;
  summary: HostsSummary | null;
  tags: string[];
  groups: string[];
  /** 服务端当前发布版本；接口缺失/异常时为空串，前端不显示可升级。 */
  agentLatestVersion: string;
  /** 当前查询键没有数据（首次加载或翻页/筛选加载）。 */
  isPending: boolean;
  /** 首次加载（尚无任何全局 meta）；翻页/筛选时保留全局汇总，不回到骨架。 */
  isFirstLoading: boolean;
  isFirstError: boolean;
  isRefreshError: boolean;
  isReady: boolean;
  refreshing: boolean;
  lastSuccessAt: Date | null;
  error: unknown;
  refresh: () => Promise<void>;
}

export function useHostsData(active: boolean, queryState: HostsQuery): HostsDataState {
  const visible = usePageVisible();
  const params = hostsQueryParams(queryState);
  const metaRef = useRef<HostsMetaState | null>(null);
  const query = useQuery<HostsResponse>({
    queryKey: queryKeys.hosts(params),
    queryFn: ({ signal }) => api.hosts(params, signal),
    enabled: active,
    staleTime: HOSTS_REFETCH_MS,
    refetchInterval: active && visible ? HOSTS_REFETCH_MS : false,
  });
  const liveMeta = query.data?.meta ? normalizeMeta(query.data.meta) : null;
  useEffect(() => {
    if (query.data?.meta) metaRef.current = normalizeMeta(query.data.meta);
  }, [query.data]);
  const meta = liveMeta ?? metaRef.current;
  const { refetch } = query;
  useVisibilityRefetch(visible, active, refetch);

  const [manualRefreshing, setManualRefreshing] = useState(false);
  const refresh = useCallback(async () => {
    setManualRefreshing(true);
    try {
      await refetch();
    } catch {
      /* 错误由 query 状态呈现（首次失败/刷新失败横幅） */
    } finally {
      setManualRefreshing(false);
    }
  }, [refetch]);

  const isFirstError = query.isError && !query.data;
  return {
    hosts: query.data?.data ?? [],
    pagination: query.data?.pagination ?? null,
    summary: meta?.summary ?? null,
    tags: meta?.tags ?? [],
    groups: meta?.groups ?? [],
    agentLatestVersion: meta?.agentLatestVersion ?? '',
    isPending: query.isPending,
    isFirstLoading: query.isPending && !meta,
    isFirstError,
    isRefreshError: query.isError && Boolean(query.data),
    isReady: Boolean(query.data) && !query.isError,
    refreshing: manualRefreshing,
    lastSuccessAt: query.dataUpdatedAt ? new Date(query.dataUpdatedAt) : null,
    error: query.error,
    refresh,
  };
}

export function applyHostToCache(
  previous: HostsResponse | undefined,
  host: HostItem,
): HostsResponse | undefined {
  if (!previous) return previous;
  const exists = previous.data.some((item) => item.id === host.id);
  return {
    ...previous,
    data: exists
      ? previous.data.map((item) => (item.id === host.id ? host : item))
      : [...previous.data, host],
  };
}
