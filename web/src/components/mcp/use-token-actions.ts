import { useMutation, useQueryClient } from '@tanstack/react-query';
import { errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast';
import { queryKeys } from '@/lib/query-keys';
import type { McpEndpointRef, McpToken } from './types';
import { revokeEndpointToken, rotateEndpointToken } from './endpoint';

export function useTokenActions({
  onNewToken,
  onError,
  endpoint,
}: {
  onNewToken: (name: string, value: string) => void;
  onError: (message: string) => void;
  endpoint?: McpEndpointRef;
}) {
  const queryClient = useQueryClient();
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.mcpTokens() });
    void queryClient.invalidateQueries({ queryKey: queryKeys.mcpServers });
    void queryClient.invalidateQueries({ queryKey: queryKeys.mcpAggregations });
    if (endpoint) {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.mcpResourceTokens(endpoint.type, endpoint.id),
      });
    }
  };
  const rotateMutation = useMutation({
    mutationFn: (token: McpToken) => rotateEndpointToken(token.id),
    onSuccess: (result, token) => {
      const plaintext = result.data.plaintext;
      if (!plaintext) {
        onError('Token 已轮换但未返回明文，请重试或重新创建');
        return;
      }
      onNewToken(token.name, plaintext);
      invalidate();
      toast.success('Token 已轮换', '旧值已立即失效，请更新客户端');
    },
    onError: (error) => onError(errorMessage(error)),
  });
  const revokeMutation = useMutation({
    mutationFn: (token: McpToken) => revokeEndpointToken(token.id),
    onSuccess: () => {
      invalidate();
      toast.success('Token 已撤销');
    },
    onError: (error) => onError(errorMessage(error)),
  });
  return { rotateMutation, revokeMutation, invalidate };
}
