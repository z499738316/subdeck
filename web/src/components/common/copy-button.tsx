import * as React from 'react';
import { Check, Copy } from 'lucide-react';
import { Button, type ButtonProps } from '@/components/ui/button';
import { ConfirmDialog } from './confirm-dialog';
import { copyText } from '@/lib/copy';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import type { ProtectedCopyController } from './use-protected-copy';

export interface CopyButtonProps extends Omit<ButtonProps, 'onClick' | 'value'> {
  value?: string;
  getValue?: () => string | null | undefined;
  label?: string;
  protectedLink?: boolean;
  objectLabel?: string;
  onConfirm?: () => void;
  stopPropagation?: boolean;
}

export function CopyButton({
  value,
  getValue,
  label = '复制',
  protectedLink,
  objectLabel,
  onConfirm,
  size = 'sm',
  variant = 'ghost',
  className,
  stopPropagation,
  children,
  ...props
}: CopyButtonProps) {
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const [copied, setCopied] = React.useState(false);

  const doCopy = React.useCallback(async () => {
    const content = getValue ? getValue() : value;
    if (!content) {
      toast.warn('没有可复制的内容', '请重新打开该对象后再复制，或先轮换密钥');
      return;
    }
    const result = await copyText(content);
    if (result.ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
      toast.success('已复制');
    } else {
      toast.error(result.reason);
    }
  }, [getValue, label, protectedLink, value]);

  const handleClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (stopPropagation) event.stopPropagation();
    if (protectedLink) {
      setConfirmOpen(true);
      return;
    }
    void doCopy();
  };

  return (
    <>
      <Button
        type="button"
        size={size}
        variant={variant}
        className={className}
        onClick={handleClick}
        aria-label={objectLabel ? `${label}${objectLabel}` : label}
        {...props}
      >
        {copied ? (
          <Check aria-hidden className="size-3.5 text-success" />
        ) : (
          <Copy aria-hidden className="size-3.5" />
        )}
        {children ?? (String(size ?? 'sm').startsWith('icon') ? null : label)}
      </Button>
      {protectedLink ? (
        <ConfirmDialog
          open={confirmOpen}
          onOpenChange={setConfirmOpen}
          title="复制受保护的链接？"
          description="链接包含访问密钥，请勿公开分享；完整值只写入剪贴板。"
          confirmLabel="复制链接"
          onConfirm={() => {
            setConfirmOpen(false);
            onConfirm?.();
            void doCopy();
          }}
        />
      ) : null}
    </>
  );
}

export function ProtectedCopyConfirm({
  open,
  onOpenChange,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}) {
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title="复制受保护的链接？"
      description="链接包含访问密钥，请勿公开分享；完整值只写入剪贴板。"
      confirmLabel="复制链接"
      onConfirm={onConfirm}
    />
  );
}

export function ProtectedCopyReason({
  id,
  text,
  tone = 'warn',
  onRetry,
}: {
  id: string;
  text: string;
  tone?: 'muted' | 'warn';
  onRetry?: () => void;
}) {
  return (
    <span
      className={cn(
        'inline-flex flex-wrap items-center gap-x-1 text-meta',
        tone === 'warn' ? 'text-warn' : 'text-muted',
      )}
    >
      <span id={id}>{text}</span>
      {onRetry ? (
        <button
          type="button"
          className="underline underline-offset-2 hover:text-text"
          onClick={onRetry}
        >
          重试
        </button>
      ) : null}
    </span>
  );
}

export interface ProtectedCopyButtonProps extends Omit<ButtonProps, 'onClick' | 'children'> {
  copy: ProtectedCopyController;
  protectedLabel: string;
  publicLabel?: string;
  objectLabel?: string;
  iconOnly?: boolean;
}

export function ProtectedCopyButton({
  copy,
  protectedLabel,
  publicLabel,
  objectLabel,
  iconOnly,
  className,
  ...props
}: ProtectedCopyButtonProps) {
  const label = copy.protectedMode ? protectedLabel : (publicLabel ?? protectedLabel);
  return (
    <span className="inline-flex min-w-0 flex-col items-start gap-1">
      <Button
        {...props}
        type="button"
        className={cn(className)}
        onClick={copy.requestCopy}
        disabled={copy.disabled || props.disabled}
        aria-label={iconOnly || objectLabel ? `${label}${objectLabel ?? ''}` : undefined}
        aria-describedby={copy.disabledReason ? copy.reasonId : undefined}
        title={copy.disabledReason || props.title}
      >
        <Copy aria-hidden className="size-3.5" />
        {iconOnly ? null : label}
      </Button>
      {copy.disabledReason ? (
        <ProtectedCopyReason
          id={copy.reasonId}
          text={copy.disabledReason}
          tone={copy.reasonTone}
          onRetry={copy.error ? copy.retry : undefined}
        />
      ) : null}
      <ProtectedCopyConfirm
        open={copy.confirmOpen}
        onOpenChange={copy.setConfirmOpen}
        onConfirm={copy.confirmCopy}
      />
    </span>
  );
}
