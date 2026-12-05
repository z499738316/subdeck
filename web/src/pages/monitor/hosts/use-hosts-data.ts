import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { HostItem, HostsResponse, HostsSummary } from '../monitor-types';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';

/** 主机列表查询：30 秒轮询只在页面可见时运行；切后台暂停、回前台立即刷新。 */
export const HOSTS_REFETCH_MS = 30_000;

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
  summary: HostsSummary | null;
  /** 服务端当前发布版本；接口缺失/异常时为空串，前端不显示可升级。 */
  agentLatestVersion: string;
  isFirstLoading: boolean;
  isFirstError: boolean;
  isRefreshError: boolean;
  isReady: boolean;
  refreshing: boolean;
  lastSuccessAt: Date | null;
  error: unknown;
  refresh: () => Promise<void>;
}

export function useHostsData(active: boolean): HostsDataState {
  const visible = usePageVisible();
  const query = useQuery<HostsResponse>({
    queryKey: queryKeys.hosts(),
    queryFn: () => api.hosts(),
    enabled: active,
    staleTime: HOSTS_REFETCH_MS,
    refetchInterval: active && visible ? HOSTS_REFETCH_MS : false,
  });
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
    summary: query.data?.meta.summary ?? null,
    agentLatestVersion: query.data?.meta.agentLatestVersion ?? '',
    isFirstLoading: query.isPending,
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
