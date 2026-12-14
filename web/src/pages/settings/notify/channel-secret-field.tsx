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
  maxLength?: number;
  secret?: boolean;
  testId?: string;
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
  maxLength,
  secret = true,
  testId,
}: ChannelSecretFieldProps) {
  const placeholder = clear
    ? '保存后将清除已保存值，请重新填写'
    : saved
      ? (savedPlaceholder ?? '已保存 ****，留空保持不变')
      : newPlaceholder;
  return (
    <FormField label={label} htmlFor={id} hint={hint} error={error}>
      <div className="flex flex-wrap items-start gap-2">
        <Input
          id={id}
          data-testid={testId}
          type={secret ? 'password' : 'text'}
          value={value}
          maxLength={maxLength}
          placeholder={placeholder}
          autoComplete="new-password"
          spellCheck={false}
          onChange={(event) => {
            if (clear) onCancelClear();
            onChange(event.target.value);
          }}
          className="min-w-0 flex-1"
        />
        {saved ? (
          clear ? (
            <Button type="button" variant="ghost" size="sm" onClick={onCancelClear}>
              取消清除
            </Button>
          ) : (
            <Button type="button" variant="ghost" size="sm" onClick={onRequestClear}>
              清除已保存…
            </Button>
          )
        ) : null}
      </div>
    </FormField>
  );
}
