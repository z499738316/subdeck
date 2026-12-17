/*
 * 访问密钥「费用/用量限额」分区（02 §2.2.3）：仅 AI 聚合渲染。
 * 复用 lib/ai-model-budget 的表单值与校验口径；关闭保留数值并禁用；清空提交 null。
 */
import { FormField } from '@/components/common/form-field';
import { Button } from '@/components/ui/button';
import { Input, NativeSelect } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import type { RowBudgetValues } from '@/lib/ai-model-budget';
import { keyBudgetClearVisible, type KeyFormErrors } from './keys-model';

type LimitField = 'dailyTokens' | 'monthlyTokens' | 'dailyCost' | 'monthlyCost';
type LimitMode = 'numeric' | 'decimal';

const LIMIT_FIELDS: Array<{
  field: LimitField;
  label: string;
  hint: string;
  mode: LimitMode;
}> = [
  { field: 'dailyTokens', label: '每日 Token 上限', hint: '整数，留空不限', mode: 'numeric' },
  { field: 'monthlyTokens', label: '每月 Token 上限', hint: '整数，留空不限', mode: 'numeric' },
  { field: 'dailyCost', label: '每日费用上限（USD）', hint: '最多 6 位小数', mode: 'decimal' },
  { field: 'monthlyCost', label: '每月费用上限（USD）', hint: '最多 6 位小数', mode: 'decimal' },
];

export interface KeyBudgetFieldsProps {
  value: RowBudgetValues;
  errors?: KeyFormErrors;
  idPrefix: string;
  disabled?: boolean;
  hasExisting?: boolean;
  cleared: boolean;
  onChange: (next: RowBudgetValues) => void;
  onClear: () => void;
}

function BudgetHeader({
  value,
  titleId,
  idPrefix,
  disabled,
  showClear,
  onToggle,
  onClear,
}: {
  value: RowBudgetValues;
  titleId: string;
  idPrefix: string;
  disabled: boolean;
  showClear: boolean;
  onToggle: (enabled: boolean) => void;
  onClear: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 id={titleId} className="text-label font-semibold text-text">
        费用/用量限额
      </h3>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-label text-text-soft">启用密钥限额</span>
        <Switch
          id={`${idPrefix}-budget-enabled`}
          checked={value.enabled}
          disabled={disabled}
          aria-label="启用密钥限额"
          onCheckedChange={(checked) => onToggle(checked === true)}
        />
        {showClear ? (
          <Button variant="ghost" size="sm" disabled={disabled} onClick={onClear}>
            清空限额
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function LimitFieldInput({
  meta,
  value,
  error,
  idPrefix,
  disabled,
  onChange,
}: {
  meta: (typeof LIMIT_FIELDS)[number];
  value: string;
  error?: string;
  idPrefix: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const id = `${idPrefix}-budget-${meta.field}`;
  return (
    <FormField label={meta.label} htmlFor={id} hint={meta.hint} error={error}>
      <Input
        id={id}
        type="text"
        inputMode={meta.mode}
        value={value}
        placeholder="留空不限"
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
    </FormField>
  );
}

function PolicyFields({
  value,
  errors,
  idPrefix,
  disabled,
  onChange,
}: {
  value: RowBudgetValues;
  errors: KeyFormErrors;
  idPrefix: string;
  disabled: boolean;
  onChange: (next: Partial<RowBudgetValues>) => void;
}) {
  return (
    <>
      <FormField
        label="软阈值（%）"
        htmlFor={`${idPrefix}-budget-softPercent`}
        hint="50–95，默认 80"
        error={errors.softPercent}
      >
        <Input
          id={`${idPrefix}-budget-softPercent`}
          type="text"
          inputMode="numeric"
          value={value.softPercent}
          disabled={disabled}
          onChange={(event) => onChange({ softPercent: event.target.value })}
        />
      </FormField>
      <FormField
        label="硬上限动作"
        htmlFor={`${idPrefix}-budget-hardAction`}
        error={errors.hardAction}
      >
        <NativeSelect
          id={`${idPrefix}-budget-hardAction`}
          value={value.hardAction}
          disabled={disabled}
          onChange={(event) =>
            onChange({ hardAction: event.target.value === 'warn' ? 'warn' : 'reject' })
          }
        >
          <option value="reject">拒绝请求（reject）</option>
          <option value="warn">仅告警（warn）</option>
        </NativeSelect>
      </FormField>
    </>
  );
}

function BudgetFieldsGrid({
  value,
  errors,
  idPrefix,
  disabled,
  onChange,
}: {
  value: RowBudgetValues;
  errors: KeyFormErrors;
  idPrefix: string;
  disabled: boolean;
  onChange: (next: RowBudgetValues) => void;
}) {
  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
      {LIMIT_FIELDS.map((meta) => (
        <LimitFieldInput
          key={meta.field}
          meta={meta}
          value={value[meta.field]}
          error={errors[meta.field]}
          idPrefix={idPrefix}
          disabled={disabled}
          onChange={(text) => onChange({ ...value, [meta.field]: text })}
        />
      ))}
      <PolicyFields
        value={value}
        errors={errors}
        idPrefix={idPrefix}
        disabled={disabled}
        onChange={(next) => onChange({ ...value, ...next })}
      />
    </div>
  );
}

function BudgetNotes({ enabled, cleared }: { enabled: boolean; cleared: boolean }) {
  return (
    <>
      {cleared ? <p className="text-meta text-muted">保存后清除限额设置。</p> : null}
      {enabled ? (
        <>
          <p className="text-meta text-dim">启用后从后续请求累计，不回算启用前同周期用量。</p>
          <p className="text-meta text-dim">全局预算执行关闭时只计数，不告警、不拦截。</p>
        </>
      ) : (
        <p className="text-meta text-dim">关闭时保留数值，不告警、不拦截。</p>
      )}
    </>
  );
}

export function KeyBudgetFields({
  value,
  errors = {},
  idPrefix,
  disabled = false,
  hasExisting = false,
  cleared,
  onChange,
  onClear,
}: KeyBudgetFieldsProps) {
  const titleId = `${idPrefix}-budget-title`;
  const errorId = `${idPrefix}-budget-error`;
  const showClear = keyBudgetClearVisible(value, hasExisting, cleared);
  return (
    <div
      role="group"
      aria-labelledby={titleId}
      aria-describedby={errors.budget ? errorId : undefined}
      className="flex flex-col gap-2 border-t border-border-soft pt-3"
    >
      <BudgetHeader
        value={value}
        titleId={titleId}
        idPrefix={idPrefix}
        disabled={disabled}
        showClear={showClear}
        onToggle={(enabled) => onChange({ ...value, enabled })}
        onClear={onClear}
      />
      <BudgetFieldsGrid
        value={value}
        errors={errors}
        idPrefix={idPrefix}
        disabled={disabled || !value.enabled}
        onChange={onChange}
      />
      {errors.budget ? (
        <p id={errorId} role="alert" className="text-meta text-danger">
          {errors.budget}
        </p>
      ) : null}
      <BudgetNotes enabled={value.enabled} cleared={cleared} />
    </div>
  );
}
