/*
 * 一次性密钥结果（02 §2.8）：创建/轮换成功后只在内存显示一次明文。
 * 关闭即清空；复制链接二次确认（含审计提示），完整 URL 只进剪贴板。
 */
import * as React from 'react';
import { AlertTriangle, Copy, Eye, EyeOff } from 'lucide-react';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { copyText } from '@/lib/copy';
import { toast } from '@/lib/toast';
import { copyLinkConfirmText } from './key-confirm-text';

export interface KeySecretResultDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: 'create' | 'rotate';
  keyId: number;
  keyName: string;
  secret: string;
  onCopyLink: (keyId: number) => Promise<string>;
  /** 订阅聚合：转交格式选择弹窗，不直接复制默认格式链接。 */
  onRequestLink?: (keyId: number, keyName: string) => void;
}

function maskSecret(value: string): string {
  return '•'.repeat(Math.min(Math.max(Array.from(value).length, 8), 32));
}

function SecretHeader({ mode, keyName }: { mode: 'create' | 'rotate'; keyName: string }) {
  return (
    <DialogHeader>
      <DialogTitle>{mode === 'create' ? '密钥创建成功' : '密钥轮换成功'}</DialogTitle>
      <DialogDescription className="truncate" title={keyName}>
        {keyName}
      </DialogDescription>
    </DialogHeader>
  );
}

function WarningNotice() {
  return (
    <div className="flex items-start gap-2">
      <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0 text-warn" />
      <p className="text-meta text-text-soft">仅显示一次，关闭后无法再次查看，请立即复制保存。</p>
    </div>
  );
}

function SecretRow({
  secret,
  revealed,
  onToggleReveal,
  onCopy,
}: {
  secret: string;
  revealed: boolean;
  onToggleReveal: () => void;
  onCopy: () => void;
}) {
  return (
    <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center">
      <span className="shrink-0 text-label text-text-soft sm:w-24">访问密钥</span>
      <div className="relative min-w-0 flex-1">
        <Input
          readOnly
          data-private
          aria-label={revealed ? '新访问密钥' : '新访问密钥（掩码）'}
          value={revealed ? secret : maskSecret(secret)}
          className="pr-9 font-mono text-meta"
          onFocus={(event) => event.currentTarget.select()}
        />
        <button
          type="button"
          aria-label={revealed ? '隐藏访问密钥' : '显示访问密钥'}
          aria-pressed={revealed}
          className="absolute right-1 top-1/2 inline-flex size-8 -translate-y-1/2 items-center justify-center rounded-xs text-muted hover:bg-surface-hover hover:text-text"
          onClick={onToggleReveal}
        >
          {revealed ? (
            <EyeOff aria-hidden className="size-4" />
          ) : (
            <Eye aria-hidden className="size-4" />
          )}
        </button>
      </div>
      <Button variant="secondary" className="shrink-0" onClick={onCopy}>
        <Copy aria-hidden className="size-3.5" />
        复制
      </Button>
    </div>
  );
}

/** 链接确认：生成成功才关闭；失败留在框内可重试。 */
function useCopyLinkAction(keyId: number, onCopyLink: (keyId: number) => Promise<string>) {
  const [open, setOpen] = React.useState(false);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState('');
  const confirm = async () => {
    setLoading(true);
    setError('');
    const message = await onCopyLink(keyId);
    setLoading(false);
    if (message) setError(message);
    else setOpen(false);
  };
  return {
    open,
    setOpen,
    loading,
    error,
    request: () => {
      setError('');
      setOpen(true);
    },
    confirm,
  };
}

function CopyLinkSection({
  copy,
  mode,
}: {
  copy: ReturnType<typeof useCopyLinkAction>;
  mode: 'create' | 'rotate';
}) {
  return (
    <>
      <div className="flex flex-col items-start gap-1">
        <Button variant="secondary" onClick={copy.request}>
          复制受保护链接
        </Button>
        <p className="text-meta text-dim">复制链接会写入审计。</p>
      </div>
      {mode === 'rotate' ? (
        <p className="text-meta text-warn">旧值立即失效，使用旧值的客户端需要更新。</p>
      ) : null}
      <ConfirmDialog
        open={copy.open}
        onOpenChange={copy.setOpen}
        title={copyLinkConfirmText().title}
        description={copyLinkConfirmText().description}
        confirmLabel="复制链接"
        loading={copy.loading}
        error={copy.error}
        onConfirm={() => void copy.confirm()}
      />
    </>
  );
}

function useSecretCopy(secret: string, open: boolean) {
  const [copied, setCopied] = React.useState(false);
  const [revealed, setRevealed] = React.useState(false);
  React.useEffect(() => {
    if (!open) return;
    setCopied(false);
    setRevealed(false);
  }, [open, secret]);
  const copy = async () => {
    const result = await copyText(secret, { sensitive: true });
    if (!result.ok) {
      toast.error(result.reason);
      return;
    }
    setCopied(true);
    toast.success('复制成功');
  };
  return { copied, revealed, setRevealed: () => setRevealed((value) => !value), copy };
}

function useResultClose(pending: boolean) {
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const requestClose = (close: () => void) => {
    if (pending) {
      setConfirmOpen(true);
      return;
    }
    close();
  };
  return { confirmOpen, setConfirmOpen, requestClose };
}

function ResultBody({
  mode,
  secret,
  copy,
  link,
}: {
  mode: 'create' | 'rotate';
  secret: string;
  copy: ReturnType<typeof useSecretCopy>;
  link: ReturnType<typeof useCopyLinkAction>;
}) {
  return (
    <DialogBody className="flex flex-col gap-3 px-6 py-6">
      <div className="flex flex-col gap-3 rounded-md border border-warn/50 bg-warn-soft p-3">
        <WarningNotice />
        {secret ? (
          <SecretRow
            secret={secret}
            revealed={copy.revealed}
            onToggleReveal={copy.setRevealed}
            onCopy={() => void copy.copy()}
          />
        ) : (
          <p data-testid="key-secret-missing" className="text-meta text-text-soft">
            未返回密钥值，请在列表中复制受保护链接。
          </p>
        )}
        <CopyLinkSection copy={link} mode={mode} />
      </div>
      <p role="status" className="sr-only">
        密钥创建成功，请复制访问密钥。
      </p>
    </DialogBody>
  );
}

function CloseConfirm({
  guard,
  close,
}: {
  guard: ReturnType<typeof useResultClose>;
  close: () => void;
}) {
  return (
    <ConfirmDialog
      open={guard.confirmOpen}
      onOpenChange={guard.setConfirmOpen}
      title="尚未复制密钥，确定关闭？"
      description="关闭后密钥值从内存清除，无法再次查看；之后可通过受保护链接使用该密钥。"
      tone="danger"
      confirmLabel="仍然关闭"
      onConfirm={() => {
        guard.setConfirmOpen(false);
        close();
      }}
    />
  );
}

export function KeySecretResultDialog({
  open,
  onOpenChange,
  mode,
  keyId,
  keyName,
  secret,
  onCopyLink,
  onRequestLink,
}: KeySecretResultDialogProps) {
  const copy = useSecretCopy(secret, open);
  const copyLink = useCopyLinkAction(keyId, onCopyLink);
  const link = onRequestLink
    ? { ...copyLink, request: () => onRequestLink(keyId, keyName) }
    : copyLink;
  const guard = useResultClose(Boolean(secret) && !copy.copied);
  const close = () => onOpenChange(false);
  const requestOpenChange = (next: boolean) => {
    if (next) {
      onOpenChange(true);
      return;
    }
    guard.requestClose(close);
  };
  return (
    <Dialog open={open} onOpenChange={requestOpenChange}>
      <DialogContent size="md" data-testid="dialog-key-secret">
        <SecretHeader mode={mode} keyName={keyName} />
        <ResultBody mode={mode} secret={secret} copy={copy} link={link} />
        <DialogFooter className="sticky bottom-0 bg-surface-raised">
          <Button variant="secondary" size="lg" onClick={() => guard.requestClose(close)}>
            完成
          </Button>
        </DialogFooter>
      </DialogContent>
      <CloseConfirm guard={guard} close={close} />
    </Dialog>
  );
}
