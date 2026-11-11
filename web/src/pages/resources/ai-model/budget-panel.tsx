import { useState } from 'react';
import { Input, NativeSelect } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { ErrorState } from '@/components/common/error-state';
import { FormField } from '@/components/common/form-field';
import { LoadingState } from '@/components/common/loading-state';
import { StatReadout } from '@/components/common/stat-readout';
import { formatCost, formatNumber } from '@/lib/format';
import { BUDGET_HARD_ACTIONS } from './constants';
import type { BudgetEditor } from './use-budget-editor';

function usageValue(record: Record<string, number | string> | undefined, key: string): number {
  const value = Number(record?.[key] ?? 0);
  return Number.isFinite(value) ? value : 0;
}

function BudgetUsage({ budget }: { budget: BudgetEditor }) {
  if (budget.isLoading) return <LoadingState variant="line" label="正在加载用量" />;
  if (budget.queryError) {
    return (
      <ErrorState
        compact
        title="用量加载失败"
        message={budget.queryError}
        onRetry={budget.refetch}
      />
    );
  }
  const day = budget.usage?.day;
  const month = budget.usage?.month;
  return (
    <div className="grid grid-cols-2 gap-3 rounded-sm border border-border-soft bg-surface-sunken p-3 sm:grid-cols-4">
      <StatReadout label="今日 tokens" value={formatNumber(usageValue(day, 'tokens'))} />
      <StatReadout label="今日费用" value={formatCost(usageValue(day, 'cost'))} />
      <StatReadout label="本月 tokens" value={formatNumber(usageValue(month, 'tokens'))} />
      <StatReadout label="本月费用" value={formatCost(usageValue(month, 'cost'))} />
    </div>
  );
}

function BudgetLimitFields({ budget }: { budget: BudgetEditor }) {
  const values = budget.budget;
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <FormField label="每日 Token 上限" error={budget.errors.dailyTokens}>
        <Input
          value={values.dailyTokens}
          inputMode="numeric"
          placeholder="不限额"
          onChange={(event) => budget.setField('dailyTokens', event.target.value)}
          data-testid="field-budget-dailyTokens"
        />
      </FormField>
      <FormField label="每月 Token 上限" error={budget.errors.monthlyTokens}>
        <Input
          value={values.monthlyTokens}
          inputMode="numeric"
          placeholder="不限额"
          onChange={(event) => budget.setField('monthlyTokens', event.target.value)}
          data-testid="field-budget-monthlyTokens"
        />
      </FormField>
      <FormField label="每日费用上限（元）" error={budget.errors.dailyCost}>
        <Input
          value={values.dailyCost}
          inputMode="decimal"
          placeholder="不限额"
          onChange={(event) => budget.setField('dailyCost', event.target.value)}
          data-testid="field-budget-dailyCost"
        />
      </FormField>
      <FormField label="每月费用上限（元）" error={budget.errors.monthlyCost}>
        <Input
          value={values.monthlyCost}
          inputMode="decimal"
          placeholder="不限额"
          onChange={(event) => budget.setField('monthlyCost', event.target.value)}
          data-testid="field-budget-monthlyCost"
        />
      </FormField>
    </div>
  );
}

function BudgetPolicyFields({ budget }: { budget: BudgetEditor }) {
  const values = budget.budget;
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <FormField label="软阈值（%）" hint="50–95，默认 80" error={budget.errors.softPercent}>
        <Input
          value={values.softPercent}
          inputMode="numeric"
          onChange={(event) => budget.setField('softPercent', event.target.value)}
          data-testid="field-budget-softPercent"
        />
      </FormField>
      <FormField label="硬限额动作" error={budget.errors.hardAction}>
        <NativeSelect
          value={values.hardAction}
          onChange={(event) =>
            budget.setField('hardAction', event.target.value === 'warn' ? 'warn' : 'reject')
          }
          data-testid="field-budget-hardAction"
        >
          {BUDGET_HARD_ACTIONS.map((action) => (
            <option key={action.value} value={action.value}>
              {action.label}
            </option>
          ))}
        </NativeSelect>
      </FormField>
    </div>
  );
}

function BudgetFields({ budget }: { budget: BudgetEditor }) {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-3 rounded-sm border border-border-soft bg-surface-sunken p-2.5">
        <div>
          <Label htmlFor="field-budget-enabled" className="text-label font-medium text-text-soft">
            启用预算
          </Label>
          <p className="mt-0.5 text-meta text-muted">
            达到软阈值告警，达到硬限额按下方动作处理；空白表示不限额。
          </p>
        </div>
        <Switch
          id="field-budget-enabled"
          checked={budget.budget.enabled}
          onCheckedChange={(checked) => budget.setField('enabled', checked)}
          data-testid="field-budget-enabled"
        />
      </div>
      <BudgetLimitFields budget={budget} />
      <BudgetPolicyFields budget={budget} />
    </div>
  );
}

export function BudgetPanel({ budget }: { budget: BudgetEditor }) {
  const [zeroOpen, setZeroOpen] = useState(false);
  const requestSave = () => {
    if (budget.zeroFields.length) setZeroOpen(true);
    else void budget.save();
  };
  return (
    <div className="flex flex-col gap-3" data-testid="budget-panel">
      <BudgetFields budget={budget} />
      <BudgetUsage budget={budget} />
      {budget.saveError ? (
        <p
          role="alert"
          className="rounded-sm border border-danger/40 bg-danger-soft px-2.5 py-2 text-meta text-danger"
        >
          {budget.saveError}
        </p>
      ) : null}
      {budget.dirty ? (
        <p className="text-meta text-warn">预算有未保存修改；页面保存也会一并提交。</p>
      ) : null}
      <div>
        <Button
          variant="secondary"
          size="sm"
          loading={budget.saving}
          onClick={requestSave}
          data-testid="action-save-budget"
        >
          保存预算
        </Button>
      </div>
      <ConfirmDialog
        open={zeroOpen}
        onOpenChange={setZeroOpen}
        title="将预算额度改为 0？"
        description={`以下额度将从非 0 变为 0，可能导致请求被拒绝或仅告警：${budget.zeroFields.join('、')}`}
        confirmLabel="确认保存"
        tone="danger"
        onConfirm={() => {
          setZeroOpen(false);
          void budget.save();
        }}
      />
    </div>
  );
}
