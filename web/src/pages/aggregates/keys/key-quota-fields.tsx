/*
 * AI 配额字段（02 §2.7）：开关 + RPM/TPM/并发。仅 AI 聚合渲染；
 * 默认关闭、关闭时禁用并保留值；开启且三项全空时填 60/200000/4。
 */
import { FormField } from '@/components/common/form-field';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import {
  QUOTA_LIMITS,
  applyQuotaEnabled,
  type KeyFormErrors,
  type KeyQuotaForm,
  type QuotaField,
} from './keys-model';

export interface KeyQuotaFieldsProps {
  value: KeyQuotaForm;
  errors?: KeyFormErrors;
  idPrefix: string;
  disabled?: boolean;
  onChange: (next: KeyQuotaForm) => void;
}

const FIELD_META: Array<{ field: QuotaField; label: string }> = [
  { field: 'rpm', label: 'RPM（次/分钟）' },
  { field: 'tpm', label: 'TPM（tokens/分钟）' },
  { field: 'concurrency', label: '并发（同时请求）' },
];

function QuotaInput({
  field,
  label,
  value,
  error,
  disabled,
  idPrefix,
  onChange,
}: {
  field: QuotaField;
  label: string;
  value: string;
  error?: string;
  disabled: boolean;
  idPrefix: string;
  onChange: (field: QuotaField, value: string) => void;
}) {
  const limit = QUOTA_LIMITS[field];
  return (
    <FormField
      label={label}
      htmlFor={`${idPrefix}-quota-${field}`}
      hint={`${limit.min}–${limit.max}`}
      error={error}
    >
      <Input
        id={`${idPrefix}-quota-${field}`}
        type="text"
        inputMode="numeric"
        value={value}
        placeholder="留空不限"
        disabled={disabled}
        onChange={(event) => onChange(field, event.target.value)}
      />
    </FormField>
  );
}

function QuotaHeader({
  value,
  titleId,
  disabled,
  onChange,
}: {
  value: KeyQuotaForm;
  titleId: string;
  disabled: boolean;
  onChange: (enabled: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-2">
      <h3 id={titleId} className="text-label font-semibold text-text">
        AI 配额
      </h3>
      <Switch
        checked={value.enabled}
        disabled={disabled}
        aria-label="启用 AI 配额"
        onCheckedChange={(checked) => onChange(checked === true)}
      />
    </div>
  );
}

export function KeyQuotaFields({
  value,
  errors = {},
  idPrefix,
  disabled = false,
  onChange,
}: KeyQuotaFieldsProps) {
  const titleId = `${idPrefix}-quota-title`;
  const patch = (next: Partial<KeyQuotaForm>) => onChange({ ...value, ...next });
  return (
    <div
      role="group"
      aria-labelledby={titleId}
      aria-describedby={errors.quota ? `${idPrefix}-quota-error` : undefined}
      className="flex flex-col gap-2 border-t border-border-soft pt-3"
    >
      <QuotaHeader
        value={value}
        titleId={titleId}
        disabled={disabled}
        onChange={(enabled) => onChange(applyQuotaEnabled(value, enabled))}
      />
      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        {FIELD_META.map((meta) => (
          <QuotaInput
            key={meta.field}
            field={meta.field}
            label={meta.label}
            value={value[meta.field]}
            error={value.enabled ? errors[meta.field] : undefined}
            disabled={disabled || !value.enabled}
            idPrefix={idPrefix}
            onChange={(field, text) => patch({ [field]: text })}
          />
        ))}
      </div>
      {value.enabled ? (
        <p className="text-meta text-dim">TPM 按输入+输出累计；留空表示不限。</p>
      ) : (
        <p className="text-meta text-dim">关闭时不检查、不计数。</p>
      )}
      {errors.quota ? (
        <p id={`${idPrefix}-quota-error`} role="alert" className="text-meta text-danger">
          {errors.quota}
        </p>
      ) : null}
    </div>
  );
}
