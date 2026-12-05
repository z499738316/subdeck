import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { McpExportDialog } from '@/components/mcp/export-dialog';
import { McpTokenDialog } from '@/components/mcp/token-dialog';
import { McpToolsDialog } from '@/components/mcp/tools-dialog';
import type { McpEndpointRef } from '@/components/mcp/types';
import type { McpServer } from '@/components/mcp/types';

export type EndpointDialogKind = 'tools' | 'tokens' | 'export';

interface EndpointDialogsProps {
  endpoint: McpEndpointRef;
  kind: EndpointDialogKind;
  onClose: () => void;
}

export function EndpointDialogs(props: EndpointDialogsProps) {
  return (
    <>
      <McpToolsDialog
        open={props.kind === 'tools'}
        onOpenChange={(next) => !next && props.onClose()}
        endpoint={props.endpoint}
      />
      <McpTokenDialog
        open={props.kind === 'tokens'}
        onOpenChange={(next) => !next && props.onClose()}
        endpoint={props.endpoint}
      />
      <McpExportDialog
        open={props.kind === 'export'}
        onOpenChange={(next) => !next && props.onClose()}
        endpoint={props.endpoint}
      />
    </>
  );
}

interface DeleteServerConfirmProps {
  target: McpServer | null;
  pending: boolean;
  onClose: () => void;
  onConfirm: () => void;
}

export function DeleteServerConfirm(props: DeleteServerConfirmProps) {
  return (
    <ConfirmDialog
      open={Boolean(props.target)}
      onOpenChange={(next) => !next && props.onClose()}
      title="删除 MCP 服务器？"
      description={`「${props.target?.name ?? ''}」的公开地址会立即 404，全部 Token 撤销，工具开关与缓存一并删除；此操作不可恢复。`}
      tone="danger"
      confirmLabel="删除 MCP"
      requireCheckbox="我了解公开地址立即失效且 Token 全部撤销"
      loading={props.pending}
      onConfirm={props.onConfirm}
    />
  );
}
