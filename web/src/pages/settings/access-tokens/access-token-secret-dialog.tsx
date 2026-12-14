import { useEffect, useState } from 'react';
import { AlertTriangle, Check, Copy } from 'lucide-react';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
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
import { Input } from '@/components/ui/input';
import { copyText } from '@/lib/copy';
import { permissionLabel, type AccessTokenPermission } from './access-token-model';

export interface AccessTokenSecret {
  token: string;
  name: string;
  permission: AccessTokenPermission;
}

function SecretWarning() {
  return (
    <div className="flex items-start gap-2 rounded-md border border-warn/50 bg-warn-soft p-3">
      <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0 text-warn" />
      <p className="text-meta text-text-soft">令牌只显示一次。关闭后无法再次查看，请立即复制。</p>
    </div>
  );
}

function useSecretCopy(secret: AccessTokenSecret | null, onClose: () => void) {
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  useEffect(() => {
    setCopied(false);
    setCopyError('');
    setConfirmOpen(false);
  }, [secret]);
  useEffect(() => {
    if (!secret) return undefined;
    const clear = () => onClose();
    window.addEventListener('pagehide', clear);
    return () => window.removeEventListener('pagehide', clear);
  }, [secret, onClose]);
  const close = () => {
    setConfirmOpen(false);
    onClose();
  };
  const requestClose = () => {
    if (copied) close();
    else setConfirmOpen(true);
  };
  const copy = async () => {
    if (!secret) return;
    setCopyError('');
    const result = await copyText(secret.token, { sensitive: true });
    if (result.ok) {
      setCopied(true);
      return;
    }
    setCopyError(`${result.reason}；可手动选中令牌复制。`);
  };
  return { copied, copyError, confirmOpen, setConfirmOpen, close, requestClose, copy };
}

function SecretBody({
  token,
  copied,
  copyError,
  onCopy,
}: {
  token: string;
  copied: boolean;
  copyError: string;
  onCopy: () => void;
}) {
  return (
    <DialogBody>
      <SecretWarning />
      <div className="mt-4 flex flex-col gap-2">
        <span className="text-meta text-text-soft">访问令牌</span>
        <Input
          readOnly
          value={token}
          aria-label="新访问令牌"
          data-private
          className="font-mono text-meta"
          onFocus={(event) => event.currentTarget.select()}
        />
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button type="button" variant="secondary" size="md" onClick={onCopy}>
          {copied ? (
            <Check aria-hidden className="size-4" />
          ) : (
            <Copy aria-hidden className="size-4" />
          )}
          {copied ? '复制成功' : '复制令牌'}
        </Button>
        <span role="status" aria-live="polite" className="sr-only">
          {copied ? '复制成功' : ''}
        </span>
      </div>
      {copyError ? (
        <p role="alert" className="mt-2 text-meta text-danger">
          {copyError}
        </p>
      ) : null}
    </DialogBody>
  );
}

export function AccessTokenSecretDialog({
  secret,
  onClose,
}: {
  secret: AccessTokenSecret | null;
  onClose: () => void;
}) {
  const { copied, copyError, confirmOpen, setConfirmOpen, close, requestClose, copy } =
    useSecretCopy(secret, onClose);
  return (
    <>
      <Dialog open={Boolean(secret)} onOpenChange={(open) => (open ? undefined : requestClose())}>
        <DialogContent size="md" data-testid="dialog-access-token-secret">
          <DialogHeader>
            <DialogTitle>访问令牌创建成功</DialogTitle>
            <DialogDescription>
              {secret ? `${secret.name} · ${permissionLabel(secret.permission)}` : ''}
            </DialogDescription>
          </DialogHeader>
          <SecretBody
            token={secret?.token ?? ''}
            copied={copied}
            copyError={copyError}
            onCopy={() => void copy()}
          />
          <DialogFooter>
            <Button type="button" variant="primary" size="lg" onClick={requestClose}>
              完成
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={(open) => {
          if (!open) setConfirmOpen(false);
        }}
        title="尚未复制令牌，确定关闭？"
        description="关闭后完整令牌从内存清除，无法再次查看；只能吊销后重新创建。"
        cancelLabel="取消"
        confirmLabel="仍然关闭"
        tone="danger"
        onConfirm={close}
      />
    </>
  );
}
