import { useMutation, useQueryClient } from '@tanstack/react-query';
import { queryKeys } from '@/lib/query-keys';
import { toast } from '@/lib/toast';
import { errorMessage } from '@/lib/errors';
import {
  buildToolSavePayload,
  isBuiltinEndpoint,
  resetEndpointTools,
  saveEndpointTools,
} from './endpoint';
import {
  changedTools,
  isToolUnavailable,
  resetToDefaults,
  type EnabledMap,
  type ToolEntry,
} from './tools-model';
import type { McpEndpointRef } from './types';

export interface ToolsResetOutcome {
  builtin: boolean;
  defaults: EnabledMap | null;
  changed: boolean;
}

function useInvalidateEndpointTools(endpoint: McpEndpointRef) {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({
      queryKey: queryKeys.mcpResourceTools(endpoint.type, endpoint.id),
    });
    void queryClient.invalidateQueries({ queryKey: queryKeys.mcpServers });
    void queryClient.invalidateQueries({ queryKey: queryKeys.mcpAggregations });
    void queryClient.invalidateQueries({ queryKey: queryKeys.mcpTokens() });
  };
}

function useSaveToolsMutation({
  endpoint,
  entries,
  draft,
  onSaved,
  onError,
  invalidate,
}: {
  endpoint: McpEndpointRef;
  entries: ToolEntry[];
  draft: EnabledMap;
  onSaved: (draft: EnabledMap) => void;
  onError: (message: string | null) => void;
  invalidate: () => void;
}) {
  return useMutation({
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
}

function useResetToolsMutation({
  endpoint,
  entries,
  onResetSuccess,
  onResetError,
  onError,
  invalidate,
}: {
  endpoint: McpEndpointRef;
  entries: ToolEntry[];
  onResetSuccess: (outcome: ToolsResetOutcome) => void;
  onResetError: (message: string | null) => void;
  onError: (message: string | null) => void;
  invalidate: () => void;
}) {
  return useMutation({
    mutationFn: async (): Promise<ToolsResetOutcome> => {
      if (isBuiltinEndpoint(endpoint)) {
        await resetEndpointTools(endpoint);
        return { builtin: true, defaults: null, changed: false };
      }
      const defaults = resetToDefaults(entries);
      const changes = changedTools(entries, defaults);
      if (changes.length) {
        await saveEndpointTools(endpoint, buildToolSavePayload(endpoint, changes));
      }
      return { builtin: false, defaults, changed: changes.length > 0 };
    },
    onMutate: () => onResetError(null),
    onSuccess: (outcome) => {
      onResetError(null);
      onResetSuccess(outcome);
      onError(null);
      if (outcome.builtin) {
        toast.success('已恢复默认工具开关');
        invalidate();
      } else if (outcome.changed) {
        toast.success('工具开关已恢复默认', '已保存并通知已连接客户端');
        invalidate();
      } else {
        toast.success('工具已为默认值');
      }
    },
    onError: (error) => {
      const message = errorMessage(error);
      if (isBuiltinEndpoint(endpoint)) onError(message);
      else onResetError(message);
    },
  });
}

export function useToolsSave({
  endpoint,
  entries,
  draft,
  onSaved,
  onError,
  onResetSuccess,
  onResetError,
}: {
  endpoint: McpEndpointRef;
  entries: ToolEntry[];
  draft: EnabledMap;
  onSaved: (draft: EnabledMap) => void;
  onError: (message: string | null) => void;
  onResetSuccess: (outcome: ToolsResetOutcome) => void;
  onResetError: (message: string | null) => void;
}) {
  const invalidate = useInvalidateEndpointTools(endpoint);
  const saveMutation = useSaveToolsMutation({
    endpoint,
    entries,
    draft,
    onSaved,
    onError,
    invalidate,
  });
  const resetMutation = useResetToolsMutation({
    endpoint,
    entries,
    onResetSuccess,
    onResetError,
    onError,
    invalidate,
  });
  const unavailable = entries.filter(isToolUnavailable).length;
  return { saveMutation, resetMutation, unavailable };
}
