import { useQuery } from '@tanstack/react-query';
import type { MetricsRange, MetricsResponse } from '../monitor-types';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';

/**
 * 历史查询：仅在对话框打开且 ID 有效时启用；10s staleTime 与 API 缓存一致；
 * retry:false（503 立即显示）；不轮询、不在窗口聚焦时刷新。
 */
export function useMetricsHistory({
  kind,
  id,
  open,
  range,
}: {
  kind: 'host' | 'monitor';
  id: number | null;
  open: boolean;
  range: MetricsRange;
}) {
  const enabled = open && id !== null && Number.isSafeInteger(id) && id > 0;
  const query = useQuery<MetricsResponse>({
    queryKey:
      kind === 'host'
        ? queryKeys.hostMetrics(id ?? 0, { range })
        : queryKeys.monitorMetrics(id ?? 0, { range }),
    queryFn: async () =>
      (kind === 'host'
        ? await api.hostMetrics(id as number, range)
        : await api.monitorMetrics(id as number, range)
      ).data,
    enabled,
    staleTime: 10_000,
    gcTime: 60_000,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  return {
    data: query.data,
    isPending: enabled && query.isPending,
    isError: enabled && query.isError,
    isFetching: query.isFetching,
    error: query.error,
    refetch: query.refetch,
  };
}
