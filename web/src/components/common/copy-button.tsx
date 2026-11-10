import * as React from 'react';
import { Check, Copy } from 'lucide-react';
import { Button, type ButtonProps } from '@/components/ui/button';
import { ConfirmDialog } from './confirm-dialog';
import { copyText } from '@/lib/copy';
import { toast } from '@/lib/toast';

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
      toast.success(protectedLink ? '链接已复制' : `${label}已复制`);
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
          description="链接包含访问密钥，请勿公开分享。复制后不会在页面上显示密钥。"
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
