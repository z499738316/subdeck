import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import type { JsonObject } from '@/lib/types';
import type { McpServer } from '@/components/mcp/types';
import { errorMessage } from '@/lib/errors';
import { queryKeys } from '@/lib/query-keys';
import { toast } from '@/lib/toast';
import { mcpFieldErrors } from '@/components/mcp/endpoint';

const FIELD_ALIASES: Record<string, string> = {
  env: 'env',
  headers: 'headers',
  args: 'args',
  command: 'command',
  url: 'url',
  cwd: 'cwd',
  slug: 'slug',
  name: 'name',
  timeout: 'timeout',
  transport: 'transport',
};

function mapFieldErrors(error: unknown): Record<string, string> {
  const raw = mcpFieldErrors(error);
  const out: Record<string, string> = {};
  for (const [field, message] of Object.entries(raw)) {
    const top = field.split(/[.[]/)[0];
    const key = FIELD_ALIASES[top] || top;
    if (!out[key]) out[key] = message;
  }
  return out;
}

export function useServerSave({
  server,
  onOpenChange,
  onFieldErrors,
  onActionError,
}: {
  server: McpServer | null;
  onOpenChange: (open: boolean) => void;
  onFieldErrors: (errors: Record<string, string>) => void;
  onActionError: (message: string | null) => void;
}) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: JsonObject) =>
      server ? api.updateMcpServer(server.id, payload) : api.createMcpServer(payload),
    onSuccess: (data) => {
      toast.success(server ? 'MCP 已更新' : 'MCP 已创建', data.data.server?.name);
      void queryClient.invalidateQueries({ queryKey: queryKeys.mcpServers });
      if (data.data.server?.id) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.mcpServer(data.data.server.id) });
      }
      onActionError(null);
      onOpenChange(false);
    },
    onError: (error) => {
      const fields = mapFieldErrors(error);
      if (Object.keys(fields).length) {
        onFieldErrors(fields);
        onActionError('部分字段校验未通过，请检查标记项');
        return;
      }
      onActionError(errorMessage(error));
    },
  });
}
