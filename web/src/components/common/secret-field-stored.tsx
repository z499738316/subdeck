import * as React from 'react';
import { Copy, RefreshCw, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from './confirm-dialog';

export interface StoredSecretProps {
  label: string;
  hint?: React.ReactNode;
  disabledReason?: string;
  onCopyLink?: () => void;
  onRotate?: () => void;
  onClear?: () => void;
}

export function StoredSecret({
  label,
  hint,
  disabledReason,
  onCopyLink,
  onRotate,
  onClear,
}: StoredSecretProps) {
  const [rotateOpen, setRotateOpen] = React.useState(false);
  const [clearOpen, setClearOpen] = React.useState(false);
  const disabled = Boolean(disabledReason);

  return (
    <div className="flex flex-col gap-2 rounded-sm border border-border bg-surface-sunken p-3">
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
          disabledReason={disabledReason}
          onCopyLink={onCopyLink}
          onRotate={() => setRotateOpen(true)}
          onClear={onClear ? () => setClearOpen(true) : undefined}
        />
      </div>
      {disabledReason ? <p className="text-meta text-warn">{disabledReason}</p> : null}
      {hint ? <p className="text-meta text-muted">{hint}</p> : null}
      <ConfirmDialog
        open={rotateOpen}
        onOpenChange={setRotateOpen}
        title="轮换访问密钥？"
        description="旧密钥会立即失效，已分发的链接和客户端需要更新为新值。"
        tone="danger"
        confirmLabel="轮换密钥"
        onConfirm={() => {
          setRotateOpen(false);
          onRotate?.();
        }}
      />
      {onClear ? (
        <ConfirmDialog
          open={clearOpen}
          onOpenChange={setClearOpen}
          title="清除访问密钥？"
          description="清除后公开链接将不再受密钥保护，启用开关会自动关闭；保存后生效。"
          tone="danger"
          confirmLabel="清除密钥"
          onConfirm={() => {
            setClearOpen(false);
            onClear();
          }}
        />
      ) : null}
    </div>
  );
}

function StoredSecretActions({
  disabled,
  disabledReason,
  onCopyLink,
  onRotate,
  onClear,
}: {
  disabled: boolean;
  disabledReason?: string;
  onCopyLink?: () => void;
  onRotate: () => void;
  onClear?: () => void;
}) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {onCopyLink ? (
        <Button
          variant="secondary"
          size="sm"
          onClick={onCopyLink}
          disabled={disabled}
          title={disabledReason}
        >
          <Copy aria-hidden className="size-3.5" />
          复制受保护链接
        </Button>
      ) : null}
      <Button
        variant="secondary"
        size="sm"
        onClick={onRotate}
        disabled={disabled}
        title={disabledReason}
      >
        <RefreshCw aria-hidden className="size-3.5" />
        轮换
      </Button>
      {onClear ? (
        <Button
          variant="danger-outline"
          size="sm"
          onClick={onClear}
          disabled={disabled}
          title={disabledReason}
        >
          <Trash2 aria-hidden className="size-3.5" />
          清除
        </Button>
      ) : null}
    </div>
  );
}
