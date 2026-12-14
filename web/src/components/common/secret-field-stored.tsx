import * as React from 'react';
import { Copy, RefreshCw, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from './confirm-dialog';

export interface StoredSecretProps {
  label: string;
  hint?: React.ReactNode;
  disabledReason?: string;
  /** 仅禁用复制（例如轮换未保存）；轮换/清除仍可用 */
  copyDisabledReason?: string;
  onCopyRetry?: () => void;
  onCopyLink?: () => void;
  onRotate?: () => void;
  onClear?: () => void;
}

function renderStoredHeader({
  label,
  disabled,
  reason,
  reasonId,
  onCopyLink,
  onClear,
  setRotateOpen,
  setClearOpen,
}: {
  label: string;
  disabled: boolean;
  reason?: string;
  reasonId: string;
  onCopyLink?: () => void;
  onClear?: () => void;
  setRotateOpen: (open: boolean) => void;
  setClearOpen: (open: boolean) => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <div className="text-label font-medium text-text-soft">{label}</div>
        <div className="mt-1 flex items-center gap-2">
          <span
            aria-label="访问密钥已设置，已隐藏"
            className="font-mono text-body tracking-[0.2em] text-muted"
          >
            ••••••••
          </span>
          <span className="rounded-xs border border-success/40 bg-success-soft px-1.5 py-0.5 text-meta text-success">
            已设置
          </span>
        </div>
      </div>
      <StoredSecretActions
        disabled={disabled}
        copyDisabled={Boolean(reason)}
        reasonText={reason}
        reasonId={reasonId}
        onCopyLink={onCopyLink}
        onRotate={() => setRotateOpen(true)}
        onClear={onClear ? () => setClearOpen(true) : undefined}
      />
    </div>
  );
}

function renderStoredReason({
  reason,
  copyDisabledReason,
  reasonId,
  onCopyRetry,
}: {
  reason?: string;
  copyDisabledReason?: string;
  reasonId: string;
  onCopyRetry?: () => void;
}) {
  if (!reason) return null;
  return (
    <p id={reasonId} className="text-meta text-warn">
      {reason}
      {copyDisabledReason && onCopyRetry ? (
        <button
          type="button"
          className="ml-1 underline underline-offset-2 hover:text-text"
          onClick={onCopyRetry}
        >
          重试
        </button>
      ) : null}
    </p>
  );
}

export function StoredSecret({
  label,
  hint,
  disabledReason,
  copyDisabledReason,
  onCopyRetry,
  onCopyLink,
  onRotate,
  onClear,
}: StoredSecretProps) {
  const [rotateOpen, setRotateOpen] = React.useState(false);
  const [clearOpen, setClearOpen] = React.useState(false);
  const reasonId = React.useId();
  const disabled = Boolean(disabledReason);
  const reason = disabledReason || copyDisabledReason;

  return (
    <div className="flex flex-col gap-2 rounded-sm border border-border-soft bg-surface-sunken p-3">
      {renderStoredHeader({
        label,
        disabled,
        reason,
        reasonId,
        onCopyLink,
        onClear,
        setRotateOpen,
        setClearOpen,
      })}
      {renderStoredReason({ reason, copyDisabledReason, reasonId, onCopyRetry })}
      {hint ? <p className="text-meta text-muted">{hint}</p> : null}
      <StoredSecretDialogs
        rotateOpen={rotateOpen}
        clearOpen={clearOpen}
        onRotateOpenChange={setRotateOpen}
        onClearOpenChange={setClearOpen}
        onRotate={onRotate}
        onClear={onClear}
      />
    </div>
  );
}

function StoredSecretDialogs({
  rotateOpen,
  clearOpen,
  onRotateOpenChange,
  onClearOpenChange,
  onRotate,
  onClear,
}: {
  rotateOpen: boolean;
  clearOpen: boolean;
  onRotateOpenChange: (open: boolean) => void;
  onClearOpenChange: (open: boolean) => void;
  onRotate?: () => void;
  onClear?: () => void;
}) {
  return (
    <>
      <ConfirmDialog
        open={rotateOpen}
        onOpenChange={onRotateOpenChange}
        title="轮换访问密钥？"
        description="旧密钥立即失效；已分发链接和客户端需要更新。新密钥只显示一次。"
        tone="danger"
        confirmLabel="轮换密钥"
        onConfirm={() => {
          onRotateOpenChange(false);
          onRotate?.();
        }}
      />
      {onClear ? (
        <ConfirmDialog
          open={clearOpen}
          onOpenChange={onClearOpenChange}
          title="清除访问密钥？"
          description="清除后公开链接将不再受密钥保护，启用开关会自动关闭；保存后生效。"
          tone="danger"
          confirmLabel="清除密钥"
          onConfirm={() => {
            onClearOpenChange(false);
            onClear();
          }}
        />
      ) : null}
    </>
  );
}

function StoredSecretActions({
  disabled,
  copyDisabled,
  reasonText,
  reasonId,
  onCopyLink,
  onRotate,
  onClear,
}: {
  disabled: boolean;
  copyDisabled: boolean;
  reasonText?: string;
  reasonId: string;
  onCopyLink?: () => void;
  onRotate: () => void;
  onClear?: () => void;
}) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {onCopyLink ? (
        <Button
          variant="secondary"
          size="md"
          onClick={onCopyLink}
          disabled={copyDisabled}
          title={reasonText}
          aria-describedby={reasonText ? reasonId : undefined}
        >
          <Copy aria-hidden className="size-3.5" />
          复制受保护链接
        </Button>
      ) : null}
      <Button
        variant="danger-outline"
        size="md"
        onClick={onRotate}
        disabled={disabled}
        title={reasonText}
      >
        <RefreshCw aria-hidden className="size-3.5" />
        轮换
      </Button>
      {onClear ? (
        <Button
          variant="danger-outline"
          size="md"
          onClick={onClear}
          disabled={disabled}
          title={reasonText}
        >
          <Trash2 aria-hidden className="size-3.5" />
          清除
        </Button>
      ) : null}
    </div>
  );
}
