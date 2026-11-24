import type { BudgetForm } from './aggregate-model';
import { FormField } from '@/components/common/form-field';
import { Input, NativeSelect } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { formatNumber } from '@/lib/format';

export interface BudgetFieldsProps {
  value: BudgetForm;
  onChange: (next: BudgetForm) => void;
  usage?: Record<string, unknown> | null;
  idPrefix?: string;
  disabled?: boolean;
}

function usageText(value: unknown): string {
  if (!value || typeof value !== 'object') return '—';
  const usage = value as Record<string, unknown>;
  const tokens = Number(usage.tokens) || 0;
  const cost = Number(usage.cost);
  const parts = [`Token ${formatNumber(tokens)}`];
  if (Number.isFinite(cost)) parts.push(`费用 $${cost.toFixed(4)}`);
  return parts.join(' · ');
}

function BudgetUsage({ usage }: { usage: Record<string, unknown> }) {
  return (
    <div className="grid gap-2 rounded-sm border border-border-soft bg-surface-sunken p-2 text-meta text-muted sm:grid-cols-2">
      <span>今日用量：{usageText(usage.day)}</span>
      <span>本月用量：{usageText(usage.month)}</span>
    </div>
  );
}

function BudgetLimitFields({
  value,
  patch,
  idPrefix,
  disabled,
}: {
  value: BudgetForm;
  patch: (next: Partial<BudgetForm>) => void;
  idPrefix: string;
  disabled?: boolean;
}) {
  const field = (
    key: keyof BudgetForm,
    label: string,
    suffix: string,
    mode: 'numeric' | 'decimal',
    hint?: string,
  ) => (
    <FormField label={label} htmlFor={`${idPrefix}-${suffix}`} hint={hint}>
      <Input
        id={`${idPrefix}-${suffix}`}
        inputMode={mode}
        value={String(value[key])}
        disabled={disabled}
        placeholder="留空表示不限制"
        onChange={(event) => patch({ [key]: event.target.value })}
      />
    </FormField>
  );
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {field('dailyTokens', '每日 Token 上限', 'daily-tokens', 'numeric')}
      {field('monthlyTokens', '每月 Token 上限', 'monthly-tokens', 'numeric')}
      {field('dailyCost', '每日费用上限（USD）', 'daily-cost', 'decimal')}
      {field('monthlyCost', '每月费用上限（USD）', 'monthly-cost', 'decimal')}
      {field('softPercent', '软阈值（%）', 'soft', 'numeric', '达到后只告警，不拦截')}
      <FormField label="硬上限动作" htmlFor={`${idPrefix}-hard`}>
        <NativeSelect
          id={`${idPrefix}-hard`}
          value={value.hardAction}
          disabled={disabled}
          onChange={(event) =>
            patch({ hardAction: event.target.value === 'warn' ? 'warn' : 'reject' })
          }
        >
          <option value="reject">拒绝请求（reject）</option>
          <option value="warn">仅告警（warn）</option>
        </NativeSelect>
      </FormField>
    </div>
  );
}

export function BudgetFields({
  value,
  onChange,
  usage,
  idPrefix = 'budget',
  disabled,
}: BudgetFieldsProps) {
  const patch = (next: Partial<BudgetForm>) => onChange({ ...value, ...next });
  return (
    <div className="flex flex-col gap-3">
      <label
        htmlFor={`${idPrefix}-enabled`}
        className="flex min-h-10 items-center justify-between gap-3 text-body text-text"
      >
        <span>启用预算</span>
        <Switch
          id={`${idPrefix}-enabled`}
          checked={value.enabled}
          disabled={disabled}
          onCheckedChange={(checked) => patch({ enabled: checked === true })}
          aria-label="启用预算"
        />
      </label>
      <BudgetLimitFields value={value} patch={patch} idPrefix={idPrefix} disabled={disabled} />
      {usage ? <BudgetUsage usage={usage} /> : null}
    </div>
  );
}
