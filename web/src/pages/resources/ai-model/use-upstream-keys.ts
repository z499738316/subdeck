import { useCallback, useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { JsonObject, ResourceDetail } from '@/lib/api-types';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { queryKeys } from '@/lib/query-keys';
import type {
  UpstreamKeyInput,
  UpstreamKeyItem,
  UpstreamKeyTestResult,
  UpstreamKeysData,
} from './types';
import { normalizeUpstreamKeysResponse } from './upstream-keys-normalize';
import { useUpstreamKeyMutations } from './use-upstream-key-mutations';

export interface UpstreamKeysEditor {
  data: UpstreamKeysData | null;
  isLoading: boolean;
  queryError: string | null;
  refetch: () => void;
  mutating: boolean;
  actionError: string | null;
  clearActionError: () => void;
  canAdd: boolean;
  create: (input: UpstreamKeyInput) => Promise<boolean>;
  update: (item: UpstreamKeyItem, input: UpstreamKeyInput) => Promise<boolean>;
  toggle: (item: UpstreamKeyItem) => Promise<boolean>;
  remove: (item: UpstreamKeyItem) => Promise<boolean>;
  reorder: (ids: Array<number | string>) => Promise<boolean>;
  testKey: (item: UpstreamKeyItem) => Promise<UpstreamKeyTestResult>;
}

/** 乐观更新缓存里的这一行：先用测试返回的最新密钥行覆盖，再 refetch 确认。 */
function patchKeyInResponse(current: JsonObject, tested: UpstreamKeyItem): JsonObject {
  const items = Array.isArray(current.items) ? current.items : null;
  if (!items) return current;
  return {
    ...current,
    items: items.map((item) => {
      if (!item || typeof item !== 'object') return item;
      const row = item as JsonObject;
      return String(row.id) === String(tested.id) ? { ...row, ...tested } : item;
    }),
  };
}

export function useUpstreamKeys(resource: ResourceDetail): UpstreamKeysEditor {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: queryKeys.resourceUpstreamKeys(resource.id),
    queryFn: () => api.resourceUpstreamKeys(resource.id),
  });
  const data = useMemo(
    () => (query.data === undefined ? null : normalizeUpstreamKeysResponse(query.data)),
    [query.data],
  );
  const applyTestedKey = useCallback(
    (tested: UpstreamKeyItem) => {
      const queryKey = queryKeys.resourceUpstreamKeys(resource.id);
      const current = queryClient.getQueryData<JsonObject>(queryKey);
      if (!current) return;
      queryClient.setQueryData(queryKey, patchKeyInResponse(current, tested));
    },
    [queryClient, resource.id],
  );
  const mutations = useUpstreamKeyMutations(resource.id, query.refetch, applyTestedKey);

  return {
    data,
    isLoading: query.isPending,
    queryError: query.isError ? errorMessage(query.error) : null,
    refetch: () => void query.refetch(),
    ...mutations,
    canAdd: data ? data.count < data.max : false,
  };
}
