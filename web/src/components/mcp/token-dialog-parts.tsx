import { KeyRound, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import type { McpEndpointRef, McpProfile, McpToken } from './types';
import { TokenCreateDialog } from './token-create-dialog';
import { TokenPreviewDialog } from './token-preview-dialog';

interface TokenConfirmationsProps {
  rotateTarget: McpToken | null;
  revokeTarget: McpToken | null;
  lastActive: boolean;
  actionError: string | null;
  rotating: boolean;
  revoking: boolean;
  onRotateOpenChange: (open: boolean) => void;
  onRevokeOpenChange: (open: boolean) => void;
  onConfirmRotate: () => void;
  onConfirmRevoke: () => void;
}

export interface TokenAuxDialogsProps {
  createOpen: boolean;
  onCreateOpenChange: (open: boolean) => void;
  endpoint: McpEndpointRef;
  profiles: McpProfile[];
  onCreated: (value: string, name: string) => void;
  previewToken: McpToken | null;
  onPreviewChange: (token: McpToken | null) => void;
}

export function TokenConfirmations(props: TokenConfirmationsProps) {
  return (
    <>
      <ConfirmDialog
        open={Boolean(props.rotateTarget)}
        onOpenChange={props.onRotateOpenChange}
        title="轮换 Token？"
        description="旧 Token 立即失效，已连接客户端会断开并返回 401；新值只显示一次。"
        tone="danger"
        confirmLabel="轮换 Token"
        loading={props.rotating}
        error={props.actionError}
        onConfirm={props.onConfirmRotate}
      />
      <ConfirmDialog
        open={Boolean(props.revokeTarget)}
        onOpenChange={props.onRevokeOpenChange}
        title="撤销 Token？"
        description={
          props.lastActive
            ? '这是该端点最后一个有效 Token。撤销后端点将无可用 Token，客户端会立即 401，且不可恢复。'
            : '撤销后该 Token 立即失效，客户端会立即 401；记录保留但不可恢复。'
        }
        tone="danger"
        confirmLabel="撤销 Token"
        requireCheckbox={props.lastActive ? '我了解端点将无可用 Token' : undefined}
        loading={props.revoking}
        error={props.actionError}
        onConfirm={props.onConfirmRevoke}
      />
    </>
  );
}

export function TokenDialogHeader({ name }: { name: string }) {
  return (
    <DialogHeader>
      <DialogTitle className="flex items-center gap-2">
        <KeyRound aria-hidden className="size-4 text-accent" />
        MCP Token · {name}
      </DialogTitle>
      <DialogDescription>
        Token 明文只在创建/轮换后显示一次；服务端只保存 SHA-256 哈希与 12 位前缀。
      </DialogDescription>
    </DialogHeader>
  );
}

export function TokenAuxDialogs(props: TokenAuxDialogsProps) {
  return (
    <>
      <TokenCreateDialog
        open={props.createOpen}
        onOpenChange={props.onCreateOpenChange}
        endpoint={props.endpoint}
        profiles={props.profiles}
        onCreated={props.onCreated}
      />
      <TokenPreviewDialog
        open={Boolean(props.previewToken)}
        onOpenChange={(next) => !next && props.onPreviewChange(null)}
        token={props.previewToken}
      />
    </>
  );
}

export function TokenDialogFooter({
  onClose,
  onCreate,
}: {
  onClose: () => void;
  onCreate: () => void;
}) {
  return (
    <DialogFooter>
      <Button variant="secondary" onClick={onClose}>
        关闭
      </Button>
      <Button variant="primary" onClick={onCreate}>
        <Plus aria-hidden className="size-3.5" />
        新建 Token
      </Button>
    </DialogFooter>
  );
}
