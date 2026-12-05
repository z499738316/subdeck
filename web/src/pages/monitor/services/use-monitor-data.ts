import { useCallback, useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { MonitorsResponse, MonitorsSummary, MonitorItem } from '../monitor-types';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';

/** 服务监控查询：30 秒轮询、仅页面可见；手动刷新单独 loading（02-ui §4.1）。 */

export const MONITOR_POLL_MS = 30_000;

function isPageVisible(): boolean {
  return typeof document === 'undefined' || document.visibilityState !== 'hidden';
}

export interface MonitorsQueryResult {
  data: MonitorsResponse | undefined;
  monitors: MonitorItem[];
  summary: MonitorsSummary | undefined;
  /** 首次加载（无缓存且请求中）。 */
  isLoading: boolean;
  /** 首次加载失败（无数据）。 */
  firstLoadFailed: boolean;
  error: unknown;
  /** 已有数据但最近一次刷新失败。 */
  refreshFailed: boolean;
  lastSuccessAt: Date | null;
  /** 手动刷新进行中；轮询刷新不触发。 */
  refreshing: boolean;
  refresh: () => Promise<void>;
}

export function useMonitors(active: boolean): MonitorsQueryResult {
  const query = useQuery({
    queryKey: queryKeys.monitors(),
    queryFn: () => api.monitors(),
    enabled: active,
    staleTime: MONITOR_POLL_MS,
    refetchInterval: () => (isPageVisible() ? MONITOR_POLL_MS : false),
  });
  const { refetch } = query;

  // 切回前台立即刷新一次；后台不轮询。
  useEffect(() => {
    if (!active || typeof document === 'undefined') return;
    const onVisibility = () => {
      if (!document.hidden) void refetch();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [active, refetch]);

  const [refreshing, setRefreshing] = useState(false);
  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await refetch();
    } finally {
      setRefreshing(false);
    }
  }, [refetch]);

  const data = query.data;
  const lastSuccessAt = query.dataUpdatedAt > 0 ? new Date(query.dataUpdatedAt) : null;

  return {
    data,
    monitors: data?.data ?? [],
    summary: data?.meta.summary,
    isLoading: active && query.isPending,
    firstLoadFailed: !data && query.isError,
    error: query.error,
    refreshFailed: Boolean(data) && query.isError,
    lastSuccessAt,
    refreshing,
    refresh,
  };
}

/** 展开详情：独立 query，只在展开项存在时请求；与列表同样 30 秒可见性轮询。 */
export function useMonitorDetail(id: number | null, active = true) {
  return useQuery({
    queryKey: queryKeys.monitorDetail(id ?? 0),
    queryFn: () => api.monitorDetail(id as number),
    enabled: active && id !== null,
    staleTime: MONITOR_POLL_MS,
    refetchInterval: () => (isPageVisible() ? MONITOR_POLL_MS : false),
  });
}

/** 状态页设置：独立 query，打开对话框时请求；返回契约 data。 */
export function useStatusPage(open: boolean) {
  return useQuery({
    queryKey: queryKeys.statusPage,
    queryFn: async () => (await api.statusPage()).data,
    enabled: open,
  });
}

/** 写入成功后刷新列表、汇总与状态页。 */
export function useInvalidateMonitors(): () => Promise<void> {
  const client = useQueryClient();
  return useCallback(async () => {
    await Promise.all([
      client.invalidateQueries({ queryKey: queryKeys.monitors() }),
      client.invalidateQueries({ queryKey: queryKeys.statusPage }),
    ]);
  }, [client]);
}
