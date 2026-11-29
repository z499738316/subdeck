import * as React from 'react';
import { Check, Copy } from 'lucide-react';
import { Button, type ButtonProps } from '@/components/ui/button';
import { ConfirmDialog } from './confirm-dialog';
import { copyText } from '@/lib/copy';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import type { ProtectedCopyController } from './use-protected-copy';

/** 统一可访问名分隔：标签 + 单个全角冒号 + 对象名（去首尾冒号/空白）。 */
function copyAriaLabel(label: string, objectLabel?: string): string {
  const object = objectLabel?.replace(/^[\s:：]+|[\s:：]+$/g, '') ?? '';
  return object ? `${label}：${object}` : label;
}

export interface CopyButtonProps extends Omit<ButtonProps, 'onClick' | 'value'> {
  value?: string;
  getValue?: () => string | null | undefined;
  label?: string;
  protectedLink?: boolean;
  objectLabel?: string;
  onConfirm?: () => void;
  stopPropagation?: boolean;
}

interface CopyButtonRenderProps {
  size: ButtonProps['size'];
  variant: ButtonProps['variant'];
  className?: string;
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
  ariaLabel: string;
  copied: boolean;
  label: string;
  children?: React.ReactNode;
  buttonProps: ButtonProps;
  protectedLink?: boolean;
  confirmOpen: boolean;
  onConfirmOpenChange: (open: boolean) => void;
  doCopy: () => Promise<void>;
  onConfirm?: () => void;
}

function renderCopyButton({
  size,
  variant,
  className,
  onClick,
  ariaLabel,
  copied,
  label,
  children,
  buttonProps,
  protectedLink,
  confirmOpen,
  onConfirmOpenChange,
  doCopy,
  onConfirm,
}: CopyButtonRenderProps) {
  // 复制入口图标统一 16；图标按钮与卡片操作槽同尺寸。
  const iconSize = 'size-4';
  return (
    <>
      <Button
        type="button"
        size={size}
        variant={variant}
        className={className}
        onClick={onClick}
        aria-label={ariaLabel}
        {...buttonProps}
      >
        {copied ? (
          <Check aria-hidden className={`${iconSize} text-success`} />
        ) : (
          <Copy aria-hidden className={iconSize} />
        )}
        {children ?? (String(size ?? 'sm').startsWith('icon') ? null : label)}
      </Button>
      {protectedLink ? (
        <ConfirmDialog
          open={confirmOpen}
          onOpenChange={onConfirmOpenChange}
          title="复制受保护的链接？"
          description="链接包含访问密钥，请勿公开分享；完整值只写入剪贴板。"
          confirmLabel="复制链接"
          onConfirm={() => {
            onConfirmOpenChange(false);
            onConfirm?.();
            void doCopy();
          }}
        />
      ) : null}
    </>
  );
}

/** 受保护链接：完整值只进剪贴板，剪贴板不可用时不降级写 DOM。 */
function copyButtonText(content: string, protectedLink?: boolean) {
  return protectedLink ? copyText(content, { sensitive: true }) : copyText(content);
}

export function CopyButton({
  value,
  getValue,
  label = '复制',
  protectedLink,
  objectLabel,
  onConfirm,
  size = 'md',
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
    const result = await copyButtonText(content, protectedLink);
    if (result.ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
      toast.success('已复制');
    } else {
      toast.error(result.reason);
    }
  }, [getValue, protectedLink, value]);

  const handleClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (stopPropagation) event.stopPropagation();
    if (protectedLink) {
      setConfirmOpen(true);
      return;
    }
    void doCopy();
  };

  return renderCopyButton({
    size,
    variant,
    className,
    onClick: handleClick,
    ariaLabel: copyAriaLabel(label, objectLabel),
    copied,
    label,
    children,
    buttonProps: props,
    protectedLink,
    confirmOpen,
    onConfirmOpenChange: setConfirmOpen,
    doCopy,
    onConfirm,
  });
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

function ProtectedCopyReason({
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
  /** 固定高度卡片用：不插入原因行，改为 `title` + `sr-only`（2.4.0）。 */
  hideReason?: boolean;
}

export function ProtectedCopyButton({
  copy,
  protectedLabel,
  publicLabel,
  objectLabel,
  iconOnly,
  hideReason,
  className,
  ...props
}: ProtectedCopyButtonProps) {
  const label = copy.protectedMode ? protectedLabel : (publicLabel ?? protectedLabel);
  // 固定高度卡片（hideReason）不用行内重试按钮，读取失败时按钮保留可点：点击即重试。
  const retryable = Boolean(hideReason) && Boolean(copy.error) && !copy.loading;
  return (
    <span
      className={cn('inline-flex min-w-0 flex-col items-start gap-1', hideReason && 'contents')}
    >
      <Button
        {...props}
        type="button"
        className={cn(className)}
        onClick={retryable ? copy.retry : copy.requestCopy}
        disabled={(copy.disabled && !retryable) || props.disabled}
        aria-label={iconOnly || objectLabel ? copyAriaLabel(label, objectLabel) : undefined}
        aria-describedby={copy.disabledReason ? copy.reasonId : undefined}
        title={copy.disabledReason || props.title}
      >
        <Copy aria-hidden className="size-4" />
        {iconOnly ? null : label}
      </Button>
      {hideReason ? (
        copy.disabledReason ? (
          <span id={copy.reasonId} className="sr-only">
            {copy.disabledReason}
            {retryable ? '；点击可重试' : ''}
          </span>
        ) : null
      ) : copy.disabledReason ? (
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
