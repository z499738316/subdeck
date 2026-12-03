import { useId } from 'react';
import { X } from 'lucide-react';
import { Input } from '@/components/ui/input';

/** 到期日期：原生 date，min/max 1970–2100；有值时右侧清除按钮。 */
export function HostExpiryField({
  value,
  error,
  disabled,
  onChange,
}: {
  value: string;
  error: string | null;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <label htmlFor={id} className="text-label font-medium text-text-soft">
        到期日期
      </label>
      <div className="relative">
        <Input
          id={id}
          type="date"
          data-testid="field-host-expiry"
          min="1970-01-01"
          max="2100-12-31"
          value={value}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${errorId} ${hintId}` : hintId}
          className="pr-10 font-mono"
        />
        {value ? (
          <button
            type="button"
            aria-label="清空到期日期"
            title="清空到期日期"
            disabled={disabled}
            onClick={() => onChange('')}
            className="absolute right-1 top-1/2 inline-flex size-8 -translate-y-1/2 items-center justify-center rounded-xs text-dim hover:bg-surface-hover hover:text-text max-md:size-10"
          >
            <X aria-hidden className="size-4" />
          </button>
        ) : null}
      </div>
      <p id={hintId} className="text-hint text-dim">
        可选，1970–2100 年；按本地日期算。
      </p>
      {error ? (
        <p id={errorId} role="alert" className="text-meta text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
