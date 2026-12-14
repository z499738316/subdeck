import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import type { PatTokenCreateRequest, PatTokenView } from '@/lib/contracts/generated';
import { queryKeys } from '@/lib/query-keys';

/** 访问令牌列表：只缓存掩码视图，不缓存任何明文。 */
export function useAccessTokens() {
  return useQuery({
    queryKey: queryKeys.accessTokens,
    queryFn: ({ signal }) => api.accessTokens(signal),
  });
}

/** 创建：成功响应（含一次性明文）只由调用方持有；关闭时 reset 清缓存。 */
export function useCreateAccessToken() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: PatTokenCreateRequest) => api.createAccessToken(input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.accessTokens }),
  });
}

export function useRevokeAccessToken() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => api.revokeAccessToken(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.accessTokens }),
  });
}

export interface AccessTokenSecretState {
  token: string;
  item: PatTokenView;
}

export type { PatTokenCreateRequest };
