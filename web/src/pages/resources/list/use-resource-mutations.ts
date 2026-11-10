import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { Resource } from '@/lib/api-types';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';

export function useResourceMutations() {
  const queryClient = useQueryClient();
  const invalidateList = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.resources });
    void queryClient.invalidateQueries({ queryKey: queryKeys.validation });
  };
  const update = useMutation({
    mutationFn: (input: { id: number; enabled: boolean; revision: number }) =>
      api.updateResource(input.id, { enabled: input.enabled, revision: input.revision }),
    onSuccess: (_data, input) => {
      invalidateList();
      void queryClient.invalidateQueries({ queryKey: queryKeys.resource(input.id) });
    },
  });
  const duplicate = useMutation({
    mutationFn: (id: number) => api.duplicateResource(id),
    onSuccess: () => invalidateList(),
  });
  const sync = useMutation({
    mutationFn: (resource: Resource) => api.syncResource(resource.id, {}),
    onSuccess: (_data, resource) => {
      invalidateList();
      void queryClient.invalidateQueries({ queryKey: queryKeys.resource(resource.id) });
    },
  });
  const remove = useMutation({
    mutationFn: (id: number) => api.deleteResource(id),
    onSuccess: () => invalidateList(),
  });
  return { update, duplicate, sync, remove };
}
