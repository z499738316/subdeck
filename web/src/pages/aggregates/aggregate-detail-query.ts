import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';

/**
 * 聚合详情共享查询：内容质量与内容快照共用同一次请求与缓存。
 * 每次挂载都重新读取（staleTime 0 / refetchOnMount always），只读不触发重新统计。
 */
export function useAggregateDetailQuery(aggregateId: number) {
  return useQuery({
    queryKey: queryKeys.aggregate(aggregateId),
    queryFn: ({ signal }) => api.aggregate(aggregateId, signal),
    staleTime: 0,
    refetchOnMount: 'always',
  });
}
