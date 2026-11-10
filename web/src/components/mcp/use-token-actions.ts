import { useMutation, useQueryClient } from '@tanstack/react-query';
import { errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast';
import { queryKeys } from '@/lib/query-keys';
import type { McpToken } from '@/lib/api-types';
import { revokeEndpointToken, rotateEndpointToken } from './endpoint';

export function useTokenActions({
  onNewToken,
  onError,
}: {
  onNewToken: (name: string, value: string) => void;
  onError: (message: string) => void;
}) {
  const queryClient = useQueryClient();
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.mcpTokens });
    void queryClient.invalidateQueries({ queryKey: queryKeys.mcpServers });
    void queryClient.invalidateQueries({ queryKey: ['mcp', 'aggregations'] });
  };
  const rotateMutation = useMutation({
    mutationFn: (token: McpToken) => rotateEndpointToken(token.id),
    onSuccess: (result, token) => {
      onNewToken(token.name, result.token);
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
