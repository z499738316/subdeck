import * as React from 'react';
import { Eye, EyeOff, KeyRound } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { FormField } from './form-field';
import { OneTimeSecret } from './one-time-secret';
import { StoredSecret } from './secret-field-stored';

export type SecretFieldMode = 'new' | 'stored' | 'oneTime' | 'unset';

export interface SecretFieldProps {
  mode: SecretFieldMode;
  value?: string;
  onChange?: (value: string) => void;
  hasValue?: boolean;
  onRotate?: () => void;
  onClear?: () => void;
  onCopyLink?: () => void;
  oneTimeValue?: string;
  onDismiss?: () => void;
  minLength?: number;
  disabledReason?: string;
  copyDisabledReason?: string;
  onCopyRetry?: () => void;
  label?: string;
  hint?: React.ReactNode;
  id?: string;
  autoComplete?: string;
}

export function SecretField({
  mode,
  value = '',
  onChange,
  hasValue,
  onRotate,
  onClear,
  onCopyLink,
  oneTimeValue,
  onDismiss,
  minLength,
  disabledReason,
  copyDisabledReason,
  onCopyRetry,
  label = '访问密钥',
  hint,
  id,
  autoComplete,
}: SecretFieldProps) {
  const [visible, setVisible] = React.useState(false);

  if (mode === 'oneTime' && oneTimeValue) {
    return (
      <OneTimeSecret
        value={oneTimeValue}
        label={`${label}（新值）`}
        description={hint}
        onClose={() => onDismiss?.()}
      />
    );
  }
  if (mode === 'stored' || (mode === 'unset' && hasValue)) {
    return (
      <StoredSecret
        label={label}
        hint={hint}
        disabledReason={disabledReason}
        copyDisabledReason={copyDisabledReason}
        onCopyRetry={onCopyRetry}
        onCopyLink={onCopyLink}
        onRotate={onRotate}
        onClear={onClear}
      />
    );
  }
  return (
    <SecretInput
      id={id}
      label={label}
      hint={hint}
      minLength={minLength}
      disabledReason={disabledReason}
      autoComplete={autoComplete}
      value={value}
      onChange={onChange}
      visible={visible}
      onToggle={() => setVisible((current) => !current)}
      onHide={() => setVisible(false)}
    />
  );
}

function SecretInput({
  id,
  label,
  hint,
  minLength,
  disabledReason,
  autoComplete,
  value,
  onChange,
  visible,
  onToggle,
  onHide,
}: {
  id?: string;
  label: string;
  hint?: React.ReactNode;
  minLength?: number;
  disabledReason?: string;
  autoComplete?: string;
  value: string;
  onChange?: (value: string) => void;
  visible: boolean;
  onToggle: () => void;
  onHide: () => void;
}) {
  const disabled = Boolean(disabledReason);
  return (
    <FormField
      label={label}
      htmlFor={id}
      hint={
        disabledReason ? undefined : (
          <>
            保存后仅显示掩码，请先复制保存。{minLength ? `至少 ${minLength} 个字符。` : ''} {hint}
          </>
        )
      }
      disabledReason={disabledReason}
    >
      <div className="flex gap-1.5">
        <div className="relative flex-1">
          <Input
            id={id}
            type={visible ? 'text' : 'password'}
            value={value}
            onChange={(event) => onChange?.(event.target.value)}
            onBlur={onHide}
            autoComplete={autoComplete || 'new-password'}
            spellCheck={false}
            disabled={disabled}
            className="pr-9 font-mono"
          />
          <button
            type="button"
            aria-label={visible ? '隐藏密钥输入' : '显示密钥输入'}
            aria-pressed={visible}
            onClick={onToggle}
            disabled={disabled}
            className="absolute right-1 top-1/2 inline-flex size-8 -translate-y-1/2 items-center justify-center rounded-xs text-muted hover:bg-surface-hover hover:text-text disabled:text-dim"
          >
            {visible ? (
              <EyeOff aria-hidden className="size-4" />
            ) : (
              <Eye aria-hidden className="size-4" />
            )}
          </button>
        </div>
        <span className="inline-flex items-center gap-1 rounded-sm border border-border-soft bg-surface px-2 text-meta text-muted">
          <KeyRound aria-hidden className="size-3.5" />
          仅保存后生效
        </span>
      </div>
    </FormField>
  );
}
