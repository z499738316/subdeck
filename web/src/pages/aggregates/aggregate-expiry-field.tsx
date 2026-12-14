/*
 * 有效期字段（02-ui §2.3）：普通聚合、AI 聚合、MCP 聚合三个编辑器复用同一实现。
 * 预设 chip 组 + 自定义日期 + 预览/校验；文案逐字按 02 §10。
 */
import { Input } from '@/components/ui/input';
import { FormField } from '@/components/common/form-field';
import { cn } from '@/lib/utils';
import {
  EXPIRY_PRESETS,
  expiryFormError,
  expiryPreview,
  type ExpiryFormValue,
} from './aggregate-expiry-model';

export interface ExpiryFieldProps {
  value: ExpiryFormValue;
  onChange: (value: ExpiryFormValue) => void;
  /** 提交过一次后为 true：此时才显示「请选择到期日期」。 */
  showErrors?: boolean;
  idPrefix?: string;
  className?: string;
}

const CHIP_BASE =
  'relative flex h-10 min-w-[72px] cursor-pointer items-center justify-center gap-1.5 rounded-sm border px-3 text-label font-medium max-lg:h-11 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-focus';

function ExpiryChip({
  preset,
  checked,
  idPrefix,
  date,
  onChange,
}: {
  preset: (typeof EXPIRY_PRESETS)[number];
  checked: boolean;
  idPrefix: string;
  date: string;
  onChange: (value: ExpiryFormValue) => void;
}) {
  return (
    <label
      className={cn(
        CHIP_BASE,
        checked
          ? 'border-accent bg-accent-soft text-accent'
          : 'border-border-soft bg-surface-sunken text-muted hover:text-text',
      )}
    >
      {checked ? (
        <span aria-hidden className="absolute inset-y-0 left-0 w-[3px] bg-accent" />
      ) : null}
      <input
        type="radio"
        name={idPrefix}
        value={preset.value}
        checked={checked}
        data-testid={`${idPrefix}-${preset.value}`}
        className="sr-only"
        onChange={() => onChange({ preset: preset.value, date })}
      />
      <span>{preset.label}</span>
    </label>
  );
}

export function ExpiryField({
  value,
  onChange,
  showErrors = false,
  idPrefix = 'aggregate-expiry',
  className,
}: ExpiryFieldProps) {
  const preview = expiryPreview(value);
  const error = showErrors ? expiryFormError(value) : '';
  return (
    <div className={cn('flex min-w-0 flex-col gap-2', className)}>
      <span className="text-label font-medium text-text-soft">有效期</span>
      <div role="radiogroup" aria-label="有效期" className="flex flex-wrap gap-2">
        {EXPIRY_PRESETS.map((preset) => (
          <ExpiryChip
            key={preset.value}
            preset={preset}
            checked={preset.value === value.preset}
            idPrefix={idPrefix}
            date={value.date}
            onChange={onChange}
          />
        ))}
      </div>
      {value.preset === 'custom' ? (
        <FormField label="到期日期" htmlFor={`${idPrefix}-date`} error={error || undefined}>
          <Input
            id={`${idPrefix}-date`}
            type="date"
            aria-label="自定义到期日期"
            value={value.date}
            onChange={(event) => onChange({ preset: 'custom', date: event.target.value })}
          />
        </FormField>
      ) : null}
      {preview ? (
        <p role="status" className="text-meta text-muted">
          {preview.text}
          {preview.warning ? <span className="text-warn"> {preview.warning}</span> : null}
        </p>
      ) : null}
    </div>
  );
}
