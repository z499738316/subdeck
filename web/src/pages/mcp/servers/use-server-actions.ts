import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { JsonObject, McpServer } from '@/lib/api-types';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { queryKeys } from '@/lib/query-keys';
import { toast } from '@/lib/toast';
import { checkResultToast, type CheckResult } from './server-model';

export function useServerActions() {
  const queryClient = useQueryClient();
  const invalidate = (id?: number) => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.mcpServers });
    if (id !== undefined) void queryClient.invalidateQueries({ queryKey: queryKeys.mcpServer(id) });
  };
  const checkMutation = useMutation({
    mutationFn: (server: McpServer) => api.checkMcpServer(server.id),
    onSuccess: (data, server) => {
      const result = (data as { result?: CheckResult }).result;
      const summary = checkResultToast(result);
      if (summary.kind === 'success') toast.success(summary.title, summary.description);
      else if (summary.kind === 'warn') toast.warn(summary.title, summary.description);
      else toast.error(summary.title, summary.description);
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
