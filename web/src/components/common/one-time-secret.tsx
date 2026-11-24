import * as React from 'react';
import { AlertTriangle, Check, Copy, Eye, EyeOff } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ConfirmDialog } from './confirm-dialog';
import { copyText } from '@/lib/copy';
import { toast } from '@/lib/toast';

export interface OneTimeSecretItem {
  label: string;
  value: string;
  /** 默认掩码显示；点眼睛按钮才显示明文 */
  masked?: boolean;
  copyLabel?: string;
}

export interface OneTimeSecretProps {
  /** 兼容单值用法；多值请用 items */
  value?: string;
  label?: string;
  title?: string;
  description?: React.ReactNode;
  items?: OneTimeSecretItem[];
  onClose: () => void;
  onCopied?: () => void;
}

function maskText(value: string): string {
  return '•'.repeat(Math.min(Math.max(value.length, 8), 32));
}

function OneTimeSecretHeader({
  heading,
  description,
}: {
  heading: string;
  description?: React.ReactNode;
}) {
  return (
    <div className="flex items-start gap-2">
      <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0 text-warn" />
      <div className="min-w-0 flex-1">
        <div className="text-body font-semibold text-text">{heading}</div>
        <p className="mt-0.5 text-meta text-text-soft">
          仅显示一次，关闭后无法再次查看，请立即复制保存。
        </p>
        {description ? <div className="mt-1 text-meta text-muted">{description}</div> : null}
      </div>
    </div>
  );
}

function OneTimeSecretRow({
  row,
  index,
  revealed,
  copied,
  onToggleReveal,
  onCopy,
}: {
  row: OneTimeSecretItem;
  index: number;
  revealed: boolean;
  copied: boolean;
  onToggleReveal: (index: number) => void;
  onCopy: (row: OneTimeSecretItem, index: number) => void;
}) {
  const display = row.masked && !revealed ? maskText(row.value) : row.value;
  return (
    <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center">
      <span className="shrink-0 text-label text-text-soft sm:w-32">{row.label}</span>
      <div className="relative min-w-0 flex-1">
        <Input
          readOnly
          value={display}
          aria-label={row.masked && !revealed ? `${row.label}，已掩码` : row.label}
          data-private
          className="pr-9 font-mono text-meta"
          onFocus={(event) => event.currentTarget.select()}
        />
        {row.masked ? (
          <button
            type="button"
            aria-label={revealed ? `隐藏${row.label}` : `显示${row.label}`}
            aria-pressed={revealed}
            className="absolute right-1 top-1/2 inline-flex size-8 -translate-y-1/2 items-center justify-center rounded-xs text-muted hover:bg-surface-hover hover:text-text"
            onClick={() => onToggleReveal(index)}
          >
            {revealed ? (
              <EyeOff aria-hidden className="size-4" />
            ) : (
              <Eye aria-hidden className="size-4" />
            )}
          </button>
        ) : null}
      </div>
      <Button variant="secondary" className="shrink-0" onClick={() => onCopy(row, index)}>
        {copied ? (
          <Check aria-hidden className="size-3.5 text-success" />
        ) : (
          <Copy aria-hidden className="size-3.5" />
        )}
        {copied ? '已复制' : (row.copyLabel ?? '复制')}
      </Button>
    </div>
  );
}

function renderSecretRows({
  rows,
  revealed,
  copied,
  onToggleReveal,
  onCopy,
}: {
  rows: OneTimeSecretItem[];
  revealed: Set<number>;
  copied: Set<number>;
  onToggleReveal: (index: number) => void;
  onCopy: (row: OneTimeSecretItem, index: number) => void;
}) {
  return (
    <div className="mt-2 flex flex-col gap-2">
      {rows.map((row, index) => (
        <OneTimeSecretRow
          key={`${row.label}-${index}`}
          row={row}
          index={index}
          revealed={revealed.has(index)}
          copied={copied.has(index)}
          onToggleReveal={onToggleReveal}
          onCopy={onCopy}
        />
      ))}
    </div>
  );
}

export function OneTimeSecret({
  value,
  label,
  title,
  description,
  items,
  onClose,
  onCopied,
}: OneTimeSecretProps) {
  const [copied, setCopied] = React.useState<Set<number>>(() => new Set());
  const [revealed, setRevealed] = React.useState<Set<number>>(() => new Set());
  const rows = React.useMemo<OneTimeSecretItem[]>(
    () =>
      items && items.length
        ? items
        : [{ label: label ?? '访问密钥（新值）', value: value ?? '', copyLabel: '复制' }],
    [items, label, value],
  );

  const handleCopy = async (row: OneTimeSecretItem, index: number) => {
    const result = await copyText(row.value);
    if (!result.ok) {
      toast.error(result.reason);
      return;
    }
    setCopied((current) => new Set(current).add(index));
    onCopied?.();
    toast.success('已复制');
  };

  const toggleReveal = (index: number) =>
    setRevealed((current) => {
      const next = new Set(current);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });

  return (
    <div className="rounded-md border border-warn/50 bg-warn-soft p-3">
      <OneTimeSecretHeader
        heading={title ?? label ?? '新密钥（仅显示一次）'}
        description={description}
      />
      {renderSecretRows({
        rows,
        revealed,
        copied,
        onToggleReveal: toggleReveal,
        onCopy: handleCopy,
      })}
      <OneTimeSecretFooter copied={copied.size > 0} onClose={onClose} />
    </div>
  );
}

function OneTimeSecretFooter({ copied, onClose }: { copied: boolean; onClose: () => void }) {
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const requestClose = () => {
    if (!copied) {
      setConfirmOpen(true);
      return;
    }
    onClose();
  };
  return (
    <>
      <div className="mt-2 flex justify-end">
        <Button variant="primary" onClick={requestClose}>
          完成
        </Button>
      </div>
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title="尚未复制，确定关闭？"
        description="关闭后该值会从内存清除，无法再次查看。"
        tone="danger"
        confirmLabel="仍然关闭"
        onConfirm={() => {
          setConfirmOpen(false);
          onClose();
        }}
      />
    </>
  );
}
