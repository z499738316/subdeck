import * as React from 'react';
import { AlertTriangle, Check, Copy } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ConfirmDialog } from './confirm-dialog';
import { copyText } from '@/lib/copy';
import { toast } from '@/lib/toast';

export interface OneTimeSecretProps {
  value: string;
  label: string;
  description?: React.ReactNode;
  onClose: () => void;
  onCopied?: () => void;
}

export function OneTimeSecret({
  value,
  label,
  description,
  onClose,
  onCopied,
}: OneTimeSecretProps) {
  const [copied, setCopied] = React.useState(false);
  const [confirmOpen, setConfirmOpen] = React.useState(false);

  const handleCopy = async () => {
    const result = await copyText(value);
    if (result.ok) {
      setCopied(true);
      onCopied?.();
      toast.success('已复制');
    } else {
      toast.error(result.reason);
    }
  };

  const requestClose = () => {
    if (!copied) {
      setConfirmOpen(true);
      return;
    }
    onClose();
  };

  return (
    <div className="rounded-md border border-warn/50 bg-warn-soft p-3">
      <div className="flex items-start gap-2">
        <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0 text-warn" />
        <div className="min-w-0 flex-1">
          <div className="text-body font-semibold text-text">{label}</div>
          <p className="mt-0.5 text-meta text-text-soft">
            仅显示一次，关闭后无法再次查看，请立即复制保存。
          </p>
          {description ? <div className="mt-1 text-meta text-muted">{description}</div> : null}
        </div>
      </div>
      <div className="mt-2 flex flex-col gap-2 sm:flex-row">
        <Input
          readOnly
          value={value}
          aria-label={label}
          className="font-mono text-meta"
          onFocus={(event) => event.currentTarget.select()}
        />
        <Button variant="secondary" onClick={handleCopy} className="shrink-0">
          {copied ? (
            <Check aria-hidden className="size-3.5 text-success" />
          ) : (
            <Copy aria-hidden className="size-3.5" />
          )}
          {copied ? '已复制' : '复制'}
        </Button>
        <Button variant="primary" onClick={requestClose} className="shrink-0">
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
    </div>
  );
}
