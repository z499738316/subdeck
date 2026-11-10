import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import type { TvboxDetail, TvboxRun, TvboxSummary } from './types';

export function useTvboxSummary() {
  return useQuery({
    queryKey: ['tvbox-checks', 'summary'],
    queryFn: async () => (await api.tvboxCheckSummary()).summary as TvboxSummary,
    refetchInterval: (query) => (query.state.data?.activeRun ? 2000 : false),
  });
}

export function useTvboxRuns(enabled: boolean) {
  return useQuery({
    queryKey: ['tvbox-checks', 'runs'],
    queryFn: async () => {
      const data = await api.tvboxCheckRuns(50);
      return (data.items || []) as unknown as TvboxRun[];
    },
    enabled,
  });
}

export function useTvboxDetail(runId: string | null) {
  return useQuery({
    queryKey: ['tvbox-checks', 'run', runId ?? ''],
    queryFn: async () => (await api.tvboxCheckRun(runId ?? '')) as unknown as TvboxDetail,
    enabled: Boolean(runId),
    refetchInterval: (query) =>
      query.state.data?.run && !query.state.data.run.finished ? 2000 : false,
  });
}
