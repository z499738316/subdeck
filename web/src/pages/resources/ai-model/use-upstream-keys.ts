import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { ResourceDetail } from '@/lib/api-types';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { queryKeys } from '@/lib/query-keys';
import type { UpstreamKeyInput, UpstreamKeyItem, UpstreamKeysData } from './types';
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
}

export function useUpstreamKeys(resource: ResourceDetail): UpstreamKeysEditor {
  const hasKey = Boolean(resource.ai?.hasKey);
  const query = useQuery({
    queryKey: queryKeys.resourceUpstreamKeys(resource.id),
    queryFn: () => api.resourceUpstreamKeys(resource.id),
  });
  const data = useMemo(
    () => (query.data === undefined ? null : normalizeUpstreamKeysResponse(query.data, hasKey)),
    [query.data, hasKey],
  );
  const mutations = useUpstreamKeyMutations(resource.id, query.refetch);

  return {
    data,
    isLoading: query.isPending,
    queryError: query.isError ? errorMessage(query.error) : null,
    refetch: () => void query.refetch(),
    ...mutations,
    canAdd: data ? data.count < data.max : false,
  };
}
