import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { ResourceSummary } from '@/lib/contracts/generated';
import { api } from '@/lib/api';
import { invalidateByResource } from '@/lib/query-keys';
import { resourceTogglePayload } from './resource-write-payloads';

export function useResourceMutations() {
  const queryClient = useQueryClient();
  const invalidateList = () => {
    void invalidateByResource(queryClient, 'resources');
  };
  const update = useMutation({
    // 3.0 PUT 是 strict schema 全量更新且 name 必填；启停按页面资源合并请求体，
    // 修订号只走 If-Match（第三参），请求体不得包含 revision。
    mutationFn: (input: { resource: ResourceSummary; enabled: boolean }) =>
      api.updateResource(
        input.resource.id,
        resourceTogglePayload(input.resource, input.enabled),
        input.resource.revision,
      ),
    onSuccess: () => {
      invalidateList();
    },
  });
  const duplicate = useMutation({
    mutationFn: (id: number) => api.duplicateResource(id),
    onSuccess: () => invalidateList(),
  });
  const sync = useMutation({
    // 同步的 revision 走 If-Match，请求体保持为空。
    mutationFn: (resource: ResourceSummary) =>
      api.syncResource(resource.id, undefined, resource.revision),
    onSuccess: () => {
      invalidateList();
    },
  });
  const remove = useMutation({
    mutationFn: (input: { id: number; revision?: number }) =>
      api.deleteResource(input.id, input.revision),
    onSuccess: () => invalidateList(),
  });
  return { update, duplicate, sync, remove };
}
