import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import type { McpProfile } from '@/lib/api-types';
import { TokenCreateFields } from './token-create-fields';
import { useTokenCreateController } from './token-create-controller';
import type { McpEndpointRef } from './types';

export interface TokenCreateDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  endpoint: McpEndpointRef;
  profiles: McpProfile[];
  onCreated: (token: string, tokenName: string) => void;
}

function TokenCreateFooter({
  saving,
  disabled,
  onCancel,
}: {
  saving: boolean;
  disabled: boolean;
  onCancel: () => void;
}) {
  return (
    <DialogFooter>
      <Button type="button" variant="secondary" onClick={onCancel} disabled={saving}>
        取消
      </Button>
      <Button type="submit" variant="primary" loading={saving} disabled={disabled}>
        创建 Token
      </Button>
    </DialogFooter>
  );
}

export function TokenCreateDialog({
  open,
  onOpenChange,
  endpoint,
  profiles,
  onCreated,
}: TokenCreateDialogProps) {
  const state = useTokenCreateController({ open, endpoint, profiles, onCreated, onOpenChange });
  return (
    <Dialog open={open} onOpenChange={(next) => !state.mutation.isPending && onOpenChange(next)}>
      <DialogContent size="md" className="max-w-[640px]" data-testid="dialog-mcp-token-create">
        <DialogHeader>
          <DialogTitle>新建 MCP Token</DialogTitle>
          <DialogDescription>
            <span className="block">明文只在创建成功后显示一次；服务端只保存哈希与前缀。</span>
            {!state.builtin ? (
              <span className="mt-1 block">
                外部端点不使用 Profile：Token 可调用的工具由「工具范围」决定。
              </span>
            ) : null}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={state.handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <DialogBody className="flex flex-col gap-3">
            <TokenCreateFields
              values={state.values}
              errors={state.errors}
              profiles={profiles}
              endpoint={endpoint}
              tools={state.tools}
              toolsLoading={state.toolsQuery.isPending}
              toolsError={state.toolsQuery.isError ? state.toolsQuery.error : null}
              onRetryTools={() => void state.toolsQuery.refetch()}
              patch={state.patch}
            />
            {state.formError ? (
              <p
                role="alert"
                className="rounded-sm border border-danger/40 bg-danger-soft px-2.5 py-2 text-body text-danger"
              >
                {state.formError}
              </p>
            ) : null}
          </DialogBody>
          <TokenCreateFooter
            saving={state.mutation.isPending}
            disabled={state.scopeBlocksSubmit}
            onCancel={() => onOpenChange(false)}
          />
        </form>
      </DialogContent>
    </Dialog>
  );
}
