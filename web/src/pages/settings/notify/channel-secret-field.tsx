import type { ReactNode } from 'react';
import { FormField } from '@/components/common/form-field';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

export interface ChannelSecretFieldProps {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  saved: boolean;
  clear: boolean;
  onRequestClear: () => void;
  onCancelClear: () => void;
  error?: string;
  hint?: ReactNode;
  newPlaceholder: string;
  savedPlaceholder?: string;
  clearPlaceholder?: string;
  maxLength?: number;
  secret?: boolean;
  testId?: string;
  disabled?: boolean;
  clearAriaLabel?: string;
  cancelAriaLabel?: string;
}

interface SecretControlProps {
  id?: string;
  'aria-invalid'?: boolean;
  'aria-describedby'?: string;
  testId?: string;
  secret: boolean;
  value: string;
  maxLength?: number;
  placeholder: string;
  disabled: boolean;
  saved: boolean;
  clear: boolean;
  onRequestClear: () => void;
  onCancelClear: () => void;
  onChange: (value: string) => void;
  clearAriaLabel: string;
  cancelAriaLabel: string;
}

function SecretClearButtons({
  saved,
  disabled,
  clear,
  onRequestClear,
  onCancelClear,
  clearAriaLabel,
  cancelAriaLabel,
}: {
  saved: boolean;
  disabled: boolean;
  clear: boolean;
  onRequestClear: () => void;
  onCancelClear: () => void;
  clearAriaLabel: string;
  cancelAriaLabel: string;
}) {
  if (!saved || disabled) return null;
  return clear ? (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      aria-label={cancelAriaLabel}
      onClick={onCancelClear}
    >
      取消清除
    </Button>
  ) : (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      aria-label={clearAriaLabel}
      onClick={onRequestClear}
    >
      清除…
    </Button>
  );
}

function SecretControl({
  id,
  'aria-invalid': invalid,
  'aria-describedby': describedBy,
  testId,
  secret,
  value,
  maxLength,
  placeholder,
  disabled,
  saved,
  clear,
  onRequestClear,
  onCancelClear,
  onChange,
  clearAriaLabel,
  cancelAriaLabel,
}: SecretControlProps) {
  return (
    <div className="flex flex-wrap items-start gap-2">
      <Input
        id={id}
        data-testid={testId}
        type={secret ? 'password' : 'text'}
        value={value}
        maxLength={maxLength}
        placeholder={placeholder}
        disabled={disabled}
        aria-invalid={invalid}
        aria-describedby={describedBy}
        autoComplete="new-password"
        spellCheck={false}
        onChange={(event) => {
          if (clear) onCancelClear();
          onChange(event.target.value);
        }}
        className="min-w-0 flex-1"
      />
      <SecretClearButtons
        saved={saved}
        disabled={disabled}
        clear={clear}
        onRequestClear={onRequestClear}
        onCancelClear={onCancelClear}
        clearAriaLabel={clearAriaLabel}
        cancelAriaLabel={cancelAriaLabel}
      />
    </div>
  );
}

export function ChannelSecretField({
  id,
  label,
  value,
  onChange,
  saved,
  clear,
  onRequestClear,
  onCancelClear,
  error,
  hint,
  newPlaceholder,
  savedPlaceholder,
  clearPlaceholder,
  maxLength,
  secret = true,
  testId,
  disabled = false,
  clearAriaLabel,
  cancelAriaLabel,
}: ChannelSecretFieldProps) {
  const placeholder = clear
    ? (clearPlaceholder ?? '保存后清除保存的值，请重新填写')
    : saved
      ? (savedPlaceholder ?? '当前 ****，留空保持不变')
      : newPlaceholder;
  const requestLabel = clearAriaLabel ?? `清除保存的${label}`;
  const cancelLabel = cancelAriaLabel ?? `取消清除${label}`;
  return (
    <FormField label={label} htmlFor={id} hint={hint} error={error}>
      <SecretControl
        testId={testId}
        secret={secret}
        value={value}
        maxLength={maxLength}
        placeholder={placeholder}
        disabled={disabled}
        saved={saved}
        clear={clear}
        onRequestClear={onRequestClear}
        onCancelClear={onCancelClear}
        onChange={onChange}
        clearAriaLabel={requestLabel}
        cancelAriaLabel={cancelLabel}
      />
    </FormField>
  );
}
