import { useQuery } from '@tanstack/react-query';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Badge } from '@/components/ui/badge';
import { LoadingState } from '@/components/common/loading-state';
import { ErrorState } from '@/components/common/error-state';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import type { McpToken } from './types';

interface PreviewTool {
  name: string;
  title?: string;
  label?: string;
  category?: string;
  risk?: string;
}

export interface TokenPreviewDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  token: McpToken | null;
}

export function TokenPreviewDialog({ open, onOpenChange, token }: TokenPreviewDialogProps) {
  const query = useQuery({
    queryKey: queryKeys.mcpTokenTools(token?.id ?? 0),
    queryFn: () => api.mcpTokenTools(token?.id ?? 0),
    enabled: open && Boolean(token),
  });
  const tools = (query.data?.data.tools as PreviewTool[] | undefined) ?? [];
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md" className="max-w-[640px]" data-testid="dialog-mcp-token-preview">
        <DialogHeader>
          <DialogTitle>Token 可见工具</DialogTitle>
          <DialogDescription>
            {token?.name ?? ''} · Profile {String(token?.profile ?? '')} · Scope read
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          {query.isPending ? <LoadingState variant="line" /> : null}
          {query.isError ? (
            <ErrorState compact error={query.error} onRetry={() => void query.refetch()} />
          ) : null}
          {query.data ? (
            <div className="flex flex-col gap-2">
              <p className="text-meta text-muted">
                共 {tools.length} 个工具；实际可见还取决于全局开关与依赖可用性。
              </p>
              <ul className="flex flex-col divide-y divide-border-soft rounded-sm border border-border-soft">
                {tools.map((tool) => (
                  <li
                    key={tool.name}
                    className="flex items-start justify-between gap-2 px-2.5 py-2"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-mono text-meta text-text">{tool.name}</div>
                      <div className="text-meta text-muted">{tool.title || tool.label || ''}</div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      {tool.category ? <Badge>{tool.category}</Badge> : null}
                      {tool.risk ? <Badge tone="warn">{tool.risk}</Badge> : null}
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
