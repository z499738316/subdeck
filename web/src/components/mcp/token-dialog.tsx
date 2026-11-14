import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { KeyRound, Plus } from 'lucide-react';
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
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import { OneTimeSecret } from '@/components/common/one-time-secret';
import { queryKeys } from '@/lib/query-keys';
import type { McpProfile, McpToken, McpTokenListResponse } from '@/lib/api-types';
import { listEndpointTokens } from './endpoint';
import { isLastActiveToken } from './token-model';
import { TokenCreateDialog } from './token-create-dialog';
import { TokenPreviewDialog } from './token-preview-dialog';
import { TokenSummary } from './token-summary';
import { TokenTable } from './token-table';
import { useTokenActions } from './use-token-actions';
import type { McpDialogProps, McpEndpointRef } from './types';

interface OneTimeToken {
  name: string;
  value: string;
}

function TokenDialogBody({
  loading,
  error,
  data,
  builtin,
  oneTime,
  actionError,
  onRetry,
  onDismissOneTime,
  onRotate,
  onRevoke,
  onPreview,
}: {
  loading: boolean;
  error: unknown;
  data: McpTokenListResponse | undefined;
  builtin: boolean;
  oneTime: OneTimeToken | null;
  actionError: string | null;
  onRetry: () => void;
  onDismissOneTime: () => void;
  onRotate: (token: McpToken) => void;
  onRevoke: (token: McpToken) => void;
  onPreview: (token: McpToken) => void;
}) {
  const profiles: McpProfile[] = data?.profiles ?? [];
  return (
    <DialogBody className="flex flex-col gap-3">
      {loading ? <LoadingState variant="table" rows={4} /> : null}
      {error ? <ErrorState compact error={error} onRetry={onRetry} /> : null}
      {!builtin ? (
        <div className="rounded-sm border border-info/30 bg-info-soft px-2.5 py-2 text-meta text-info">
          <p>外部端点不使用 Profile：Token 可调用的工具由「工具范围」决定。</p>
          <p>范围为空表示「全部已启用工具」，并会自动包含之后新启用的工具。</p>
          <p>如需调整范围，请新建 Token 并撤销旧 Token。</p>
        </div>
      ) : null}
      {data ? <TokenSummary summary={data.summary} /> : null}
      {oneTime ? (
        <OneTimeSecret
          value={oneTime.value}
          label={`${oneTime.name} 的新 Token`}
          description="旧值已立即失效；关闭此面板后无法再次查看。"
          onClose={onDismissOneTime}
        />
      ) : null}
      {actionError ? (
        <p
          role="alert"
          className="rounded-sm border border-danger/40 bg-danger-soft px-2.5 py-2 text-body text-danger"
        >
          {actionError}
        </p>
      ) : null}
      {data ? (
        <TokenTable
          tokens={data.items}
          profiles={profiles}
          builtin={builtin}
          loading={loading}
          onRetry={onRetry}
          onRotate={onRotate}
          onRevoke={onRevoke}
          onPreview={onPreview}
        />
      ) : null}
    </DialogBody>
  );
}

function TokenConfirmations({
  rotateTarget,
  revokeTarget,
  lastActive,
  actionError,
  rotating,
  revoking,
  onRotateOpenChange,
  onRevokeOpenChange,
  onConfirmRotate,
  onConfirmRevoke,
}: {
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
}) {
  return (
    <>
      <ConfirmDialog
        open={Boolean(rotateTarget)}
        onOpenChange={onRotateOpenChange}
        title="轮换 Token？"
        description="旧 Token 立即失效，已连接客户端会断开并返回 401；新值只显示一次。"
        tone="danger"
        confirmLabel="轮换 Token"
        loading={rotating}
        error={actionError}
        onConfirm={onConfirmRotate}
      />
      <ConfirmDialog
        open={Boolean(revokeTarget)}
        onOpenChange={onRevokeOpenChange}
        title="撤销 Token？"
        description={
          lastActive
            ? '这是该端点最后一个有效 Token。撤销后端点将无可用 Token，客户端会立即 401，且不可恢复。'
            : '撤销后该 Token 立即失效，客户端会立即 401；记录保留但不可恢复。'
        }
        tone="danger"
        confirmLabel="撤销 Token"
        requireCheckbox={lastActive ? '我了解端点将无可用 Token' : undefined}
        loading={revoking}
        error={actionError}
        onConfirm={onConfirmRevoke}
      />
    </>
  );
}

function TokenDialogHeader({ name }: { name: string }) {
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

interface TokenAuxDialogsProps {
  createOpen: boolean;
  onCreateOpenChange: (open: boolean) => void;
  endpoint: McpEndpointRef;
  profiles: McpProfile[];
  onCreated: (value: string, name: string) => void;
  previewToken: McpToken | null;
  onPreviewChange: (token: McpToken | null) => void;
}

function TokenAuxDialogs(props: TokenAuxDialogsProps) {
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

function TokenDialogFooter({ onClose, onCreate }: { onClose: () => void; onCreate: () => void }) {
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

export function McpTokenDialog({ open, onOpenChange, endpoint }: McpDialogProps) {
  const [createOpen, setCreateOpen] = React.useState(false);
  const [oneTime, setOneTime] = React.useState<OneTimeToken | null>(null);
  const [previewToken, setPreviewToken] = React.useState<McpToken | null>(null);
  const [rotateTarget, setRotateTarget] = React.useState<McpToken | null>(null);
  const [revokeTarget, setRevokeTarget] = React.useState<McpToken | null>(null);
  const [actionError, setActionError] = React.useState<string | null>(null);

  const tokensQuery = useQuery({
    queryKey: [...queryKeys.mcpTokens, endpoint.type, String(endpoint.id)],
    queryFn: () => listEndpointTokens(endpoint),
    enabled: open,
  });
  const tokens = tokensQuery.data?.items ?? [];
  const { rotateMutation, revokeMutation } = useTokenActions({
    onNewToken: (name, value) => {
      setRotateTarget(null);
      setActionError(null);
      setOneTime({ name, value });
    },
    onError: setActionError,
  });
  const close = () => {
    setOneTime(null);
    onOpenChange(false);
  };
  const resetAction = () => setActionError(null);
  const builtin = endpoint.type === 'server' && Number(endpoint.id) === 0;
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? onOpenChange(true) : close())}>
      <DialogContent size="xl" data-testid="dialog-mcp-token">
        <TokenDialogHeader name={endpoint.name} />
        <TokenDialogBody
          loading={tokensQuery.isPending}
          error={tokensQuery.isError ? tokensQuery.error : null}
          data={tokensQuery.data}
          builtin={builtin}
          oneTime={oneTime}
          actionError={actionError}
          onRetry={() => void tokensQuery.refetch()}
          onDismissOneTime={() => setOneTime(null)}
          onRotate={(token) => {
            resetAction();
            setRotateTarget(token);
          }}
          onRevoke={(token) => {
            resetAction();
            setRevokeTarget(token);
          }}
          onPreview={setPreviewToken}
        />
        <TokenDialogFooter onClose={close} onCreate={() => setCreateOpen(true)} />
      </DialogContent>
      <TokenAuxDialogs
        createOpen={createOpen}
        onCreateOpenChange={setCreateOpen}
        endpoint={endpoint}
        profiles={tokensQuery.data?.profiles ?? []}
        onCreated={(value, name) => {
          setOneTime({ name, value });
          void tokensQuery.refetch();
        }}
        previewToken={previewToken}
        onPreviewChange={setPreviewToken}
      />
      <TokenConfirmations
        rotateTarget={rotateTarget}
        revokeTarget={revokeTarget}
        lastActive={revokeTarget ? isLastActiveToken(tokens, revokeTarget) : false}
        actionError={actionError}
        rotating={rotateMutation.isPending}
        revoking={revokeMutation.isPending}
        onRotateOpenChange={(next) => !next && setRotateTarget(null)}
        onRevokeOpenChange={(next) => !next && setRevokeTarget(null)}
        onConfirmRotate={() => rotateTarget && rotateMutation.mutate(rotateTarget)}
        onConfirmRevoke={() => revokeTarget && revokeMutation.mutate(revokeTarget)}
      />
    </Dialog>
  );
}
