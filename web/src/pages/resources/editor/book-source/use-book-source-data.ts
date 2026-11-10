import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import type { JsonObject } from '@/lib/api-types';
import { queryKeys } from '@/lib/query-keys';
import type {
  BookSourceDetail,
  BookSourceEstimate,
  BookSourceOverview,
  BookSourceRun,
} from './types';

export function useBookSourceOverview(params: JsonObject, enabled = true) {
  return useQuery({
    queryKey: queryKeys.bookSourceChecks(JSON.stringify(params)),
    queryFn: async () => (await api.bookSourceChecks(params)) as unknown as BookSourceOverview,
    enabled,
    refetchInterval: (query) => (query.state.data?.activeRun ? 2000 : false),
  });
}

export function useBookSourceEstimate(open: boolean, scope: JsonObject) {
  return useQuery({
    queryKey: ['book-source-checks', 'estimate', JSON.stringify(scope)],
    queryFn: async () =>
      (await api.estimateBookSourceChecks(scope)) as unknown as BookSourceEstimate,
    enabled: open,
  });
}

export function useBookSourceDetail(hash: string | null) {
  return useQuery({
    queryKey: ['book-source-checks', 'detail', hash ?? ''],
    queryFn: async () => (await api.bookSourceCheck(hash ?? '')) as unknown as BookSourceDetail,
    enabled: Boolean(hash),
  });
}

export function useBookSourceRuns(enabled: boolean) {
  return useQuery({
    queryKey: ['book-source-checks', 'runs'],
    queryFn: async () => {
      const data = await api.bookSourceRuns(20);
      return (data.items || []) as unknown as BookSourceRun[];
    },
    enabled,
  });
}
