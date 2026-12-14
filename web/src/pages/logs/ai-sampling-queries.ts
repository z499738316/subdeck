import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import type { AiSamplingConfigUpdate, AiSamplingListQuery } from '@/lib/contracts/generated';
import { queryKeys } from '@/lib/query-keys';

const STALE = 15_000;

export function useSamplingConfig(enabled = true) {
  return useQuery({
    queryKey: queryKeys.aiSamplingConfig,
    queryFn: ({ signal }) => api.samplingConfig(signal),
    enabled,
    staleTime: STALE,
    retry: false,
  });
}

export function useSamplingSamples(params: AiSamplingListQuery, enabled = true) {
  return useQuery({
    queryKey: queryKeys.aiSamplingSamples(params),
    queryFn: ({ signal }) => api.samplingSamples(params, signal),
    enabled,
    staleTime: STALE,
  });
}

export function useUpdateSamplingConfig() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: AiSamplingConfigUpdate) => api.samplingUpdate(body),
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: queryKeys.aiSamplingConfig }),
        client.invalidateQueries({ queryKey: ['ai', 'sampling', 'samples'] }),
      ]);
    },
  });
}

export function useClearSampling() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => api.samplingClear(),
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: queryKeys.aiSamplingConfig }),
        client.invalidateQueries({ queryKey: ['ai', 'sampling', 'samples'] }),
      ]);
    },
  });
}

export function isForbidden(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'status' in error && error.status === 403);
}
