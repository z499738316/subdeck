import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';

export function useMe() {
  return useQuery({
    queryKey: queryKeys.me,
    queryFn: ({ signal }) => api.me(signal),
    staleTime: 30_000,
    retry: false,
  });
}

export function useSettings() {
  return useQuery({
    queryKey: queryKeys.settings,
    queryFn: ({ signal }) => api.settings(signal),
    staleTime: 30_000,
  });
}

export function useResources() {
  return useQuery({
    queryKey: queryKeys.resourceList({ pageSize: 1 }),
    queryFn: ({ signal }) => api.resources({ pageSize: 1 }, signal),
  });
}

export function useAggregates() {
  return useQuery({
    queryKey: queryKeys.aggregates,
    queryFn: ({ signal }) => api.aggregates({ pageSize: 1 }, signal),
  });
}
