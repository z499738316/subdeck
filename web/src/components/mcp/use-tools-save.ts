import { useMutation, useQueryClient } from '@tanstack/react-query';
import { queryKeys } from '@/lib/query-keys';
import { toast } from '@/lib/toast';
import { errorMessage } from '@/lib/errors';
import { buildToolSavePayload, resetEndpointTools, saveEndpointTools } from './endpoint';
import { changedTools, isToolUnavailable, type EnabledMap, type ToolEntry } from './tools-model';
import type { McpEndpointRef } from './types';

export function useToolsSave({
  endpoint,
  entries,
  draft,
  onSaved,
  onError,
  onResetDraft,
}: {
  endpoint: McpEndpointRef;
  entries: ToolEntry[];
  draft: EnabledMap;
  onSaved: (draft: EnabledMap) => void;
  onError: (message: string | null) => void;
  onResetDraft: () => void;
}) {
  const queryClient = useQueryClient();
  const invalidate = () => {
    void queryClient.invalidateQueries({
      queryKey: queryKeys.mcpResourceTools(endpoint.type, endpoint.id),
    });
    void queryClient.invalidateQueries({ queryKey: queryKeys.mcpServers });
    void queryClient.invalidateQueries({ queryKey: queryKeys.mcpAggregations });
    void queryClient.invalidateQueries({ queryKey: queryKeys.mcpTokens() });
  };
  const saveMutation = useMutation({
    mutationFn: () => {
      const changes = changedTools(entries, draft);
      if (!changes.length) throw new Error('没有需要保存的工具开关');
      return saveEndpointTools(endpoint, buildToolSavePayload(endpoint, changes));
    },
    onSuccess: () => {
      onSaved(draft);
      onError(null);
      toast.success('工具设置已保存', '已通知已连接客户端');
      invalidate();
    },
    onError: (error) => onError(errorMessage(error)),
  });
  const resetMutation = useMutation({
    mutationFn: () => resetEndpointTools(endpoint),
    onSuccess: () => {
      onResetDraft();
      onError(null);
      toast.success('已恢复默认工具开关');
      invalidate();
    },
    onError: (error) => onError(errorMessage(error)),
  });
  const unavailable = entries.filter(isToolUnavailable).length;
  return { saveMutation, resetMutation, unavailable };
}
