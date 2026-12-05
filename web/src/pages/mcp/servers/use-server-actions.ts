import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { JsonObject } from '@/lib/types';
import type { McpServer } from '@/components/mcp/types';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { queryKeys } from '@/lib/query-keys';
import { toast } from '@/lib/toast';
import { checkResultToast } from './server-model';
import {
  checkDescriptionWithDiff,
  normalizeCheckOutcome,
  type CheckOutcome,
} from '@/components/mcp/check-model';

export function useServerActions(
  options: {
    onCheckSuccess?: (server: McpServer, outcome: CheckOutcome) => void;
  } = {},
) {
  const queryClient = useQueryClient();
  const invalidate = (id?: number) => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.mcpServers });
    if (id !== undefined) void queryClient.invalidateQueries({ queryKey: queryKeys.mcpServer(id) });
  };
  const checkMutation = useMutation({
    mutationFn: (server: McpServer) => api.checkMcpServer(server.id),
    onSuccess: (data, server) => {
      const outcome = normalizeCheckOutcome(data.data, {
        key: `resource:${server.id}`,
        name: server.name,
        previousStatus: server.health?.status || server.lastCheckStatus,
      });
      const summary = checkResultToast(data.data.result);
      const description = checkDescriptionWithDiff(outcome, summary.description);
      if (summary.kind === 'success') toast.success(summary.title, description);
      else if (summary.kind === 'warn') toast.warn(summary.title, description);
      else toast.error(summary.title, description);
      options.onCheckSuccess?.(server, outcome);
      invalidate(server.id);
    },
    onError: (error) => toast.error('检查失败', errorMessage(error)),
  });
  const updateMutation = useMutation({
    mutationFn: ({ id, input }: { id: number; input: JsonObject }) =>
      api.updateMcpServer(id, input),
    onSuccess: (_data, variables) => invalidate(variables.id),
    onError: (error) => toast.error('更新失败', errorMessage(error)),
  });
  const deleteMutation = useMutation({
    mutationFn: (server: McpServer) => api.deleteMcpServer(server.id),
    onSuccess: (_data, server) => {
      toast.success('MCP 已删除', `${server.name} 的 Token 已全部撤销`);
      invalidate(server.id);
    },
    onError: (error) => toast.error('删除失败', errorMessage(error)),
  });
  return { checkMutation, updateMutation, deleteMutation };
}
