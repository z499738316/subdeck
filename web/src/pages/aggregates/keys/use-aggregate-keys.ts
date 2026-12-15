/*
 * 聚合访问密钥的数据层（02 §7.2）：列表查询、增删改/启停/轮换/复制链接 mutation、
 * 失效与错误传递。组件只消费这里的状态，不直接裸调 api。
 */
import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  AggregateKeyCreate,
  AggregateKeyEnabledUpdate,
  AggregateKeyUpdate,
  AggregateKeyView,
  AggregateLinkRequest,
} from '@/lib/contracts/generated';
import type { Aggregate } from '@/pages/aggregates/aggregate-types';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { copyText } from '@/lib/copy';
import { toast } from '@/lib/toast';
import { queryKeys } from '@/lib/query-keys';
import { KEY_MAX_COUNT } from './keys-model';

/** 密钥列表查询键：按聚合 id 隔离；前缀 `aggregates` 使聚合列表失效时一并刷新。 */
export function aggregateKeysQueryKey(id: number | string | null | undefined) {
  return ['aggregates', 'keys', String(id ?? '')] as const;
}

export interface AggregateKeysData {
  keys: AggregateKeyView[];
  max: number;
  keyCount: number;
  enabledKeyCount: number;
}

export interface AggregateKeysQuery {
  data: AggregateKeysData | null;
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  isFetching: boolean;
  refetch: () => void;
}

function toKeysData(payload: {
  data: AggregateKeyView[];
  meta: { max: number; keyCount: number; enabledKeyCount: number };
}): AggregateKeysData {
  const keys = payload.data ?? [];
  return {
    keys,
    max: payload.meta?.max ?? KEY_MAX_COUNT,
    keyCount: payload.meta?.keyCount ?? keys.length,
    enabledKeyCount: payload.meta?.enabledKeyCount ?? keys.filter((item) => item.enabled).length,
  };
}

/** 打开面板/窗口聚焦/每次 mutation 成功后刷新；不轮询。 */
export function useAggregateKeysQuery(aggregate: Aggregate | null): AggregateKeysQuery {
  const query = useQuery({
    queryKey: aggregateKeysQueryKey(aggregate?.id),
    queryFn: () => api.aggregateKeys(aggregate?.id ?? 0),
    enabled: Boolean(aggregate),
    staleTime: 0,
    refetchOnWindowFocus: true,
  });
  return {
    data: query.data ? toKeysData(query.data) : null,
    isLoading: query.isPending,
    isError: query.isError,
    error: query.error,
    isFetching: query.isFetching,
    refetch: () => void query.refetch(),
  };
}

export interface AggregateKeyMutations {
  creating: boolean;
  create: (
    input: AggregateKeyCreate,
  ) => Promise<{ key: AggregateKeyView; secret: string; url: string }>;
  update: (keyId: number, input: AggregateKeyUpdate) => Promise<AggregateKeyView>;
  setEnabled: (keyId: number, enabled: boolean) => Promise<AggregateKeyView>;
  rotate: (keyId: number) => Promise<{ key: AggregateKeyView; secret: string; url: string }>;
  remove: (keyId: number) => Promise<void>;
  /** 该行有 mutation 进行中时返回 true（行内操作与 Switch 禁用）。 */
  isKeyPending: (keyId: number) => boolean;
  /** 复制该密钥的受保护链接：URL 只写剪贴板，返回错误文案（空串成功）。 */
  copyKeyLink: (keyId: number, input?: AggregateLinkRequest) => Promise<string>;
}

type KeyMutationVariables = { keyId: number };

function useInvalidateKeys(aggregateId: number | null) {
  const queryClient = useQueryClient();
  return React.useCallback(() => {
    if (aggregateId === null) return Promise.resolve();
    return Promise.all([
      queryClient.invalidateQueries({ queryKey: aggregateKeysQueryKey(aggregateId) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.aggregates }),
      queryClient.invalidateQueries({ queryKey: queryKeys.aggregate(aggregateId) }),
    ]);
  }, [aggregateId, queryClient]);
}

/** 复制受保护链接：服务端生成（no-store、写审计），完整 URL 只进剪贴板。 */
async function writeKeyLink(
  aggregateId: number,
  keyId: number,
  input: AggregateLinkRequest = {},
): Promise<string> {
  try {
    const response = await api.copyAggregateKeyLink(aggregateId, keyId, input);
    const result = await copyText(response.data.url, { sensitive: true });
    if (result.ok) {
      toast.success('复制成功');
      return '';
    }
    return result.reason;
  } catch (err) {
    return errorMessage(err);
  }
}

export function useAggregateKeyMutations(aggregateId: number | null): AggregateKeyMutations {
  const invalidate = useInvalidateKeys(aggregateId);
  const createMutation = useMutation({
    mutationFn: (input: AggregateKeyCreate) => api.createAggregateKey(aggregateId ?? 0, input),
    onSettled: () => void invalidate(),
  });
  const updateMutation = useMutation({
    mutationFn: (variables: KeyMutationVariables & { input: AggregateKeyUpdate }) =>
      api.updateAggregateKey(aggregateId ?? 0, variables.keyId, variables.input),
    onSettled: () => void invalidate(),
  });
  const toggleMutation = useMutation({
    mutationFn: (variables: KeyMutationVariables & AggregateKeyEnabledUpdate) =>
      api.setAggregateKeyEnabled(aggregateId ?? 0, variables.keyId, variables.enabled),
    onSettled: () => void invalidate(),
  });
  const rotateMutation = useMutation({
    mutationFn: (variables: KeyMutationVariables) =>
      api.rotateAggregateKey(aggregateId ?? 0, variables.keyId),
    onSettled: () => void invalidate(),
  });
  const deleteMutation = useMutation({
    mutationFn: (variables: KeyMutationVariables) =>
      api.deleteAggregateKey(aggregateId ?? 0, variables.keyId),
    onSettled: () => void invalidate(),
  });
  const pendingIdOf = (mutation: {
    isPending: boolean;
    variables: unknown;
  }): number | undefined => {
    if (!mutation.isPending) return undefined;
    return (mutation.variables as KeyMutationVariables | undefined)?.keyId;
  };
  const pendingIds = [
    pendingIdOf(updateMutation),
    pendingIdOf(toggleMutation),
    pendingIdOf(rotateMutation),
    pendingIdOf(deleteMutation),
  ];
  return {
    creating: createMutation.isPending,
    create: async (input) => {
      const response = await createMutation.mutateAsync(input);
      createMutation.reset();
      return response.data;
    },
    update: (keyId, input) =>
      updateMutation.mutateAsync({ keyId, input }).then((response) => response.data.key),
    setEnabled: (keyId, enabled) =>
      toggleMutation.mutateAsync({ keyId, enabled }).then((response) => response.data.key),
    rotate: async (keyId) => {
      const response = await rotateMutation.mutateAsync({ keyId });
      rotateMutation.reset();
      return response.data;
    },
    remove: (keyId) => deleteMutation.mutateAsync({ keyId }).then(() => undefined),
    isKeyPending: (keyId) => pendingIds.includes(keyId),
    copyKeyLink: (keyId, input = {}) => writeKeyLink(aggregateId ?? 0, keyId, input),
  };
}
