/*
 * 模型抽屉 · 预算：启用 + 每日/每月 Token、费用上限、软阈值、硬限额动作。
 * 仅保存，暂不执行；关闭时保留值。错误路径 models.<i>.budget.<field>。
 */
import { FormField } from '@/components/common/form-field';
import { Input, NativeSelect } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import type { RowBudgetValues } from '@/lib/ai-model-budget';
import type { ClusterEditor } from './use-cluster-editor';

const BUDGET_LABELS: Record<keyof RowBudgetValues, string> = {
  enabled: '启用预算',
  dailyTokens: '每日 Token 上限',
  monthlyTokens: '每月 Token 上限',
  dailyCost: '每日费用上限',
  monthlyCost: '每月费用上限',
  softPercent: '软阈值',
  hardAction: '硬限额动作',
};

function BudgetSwitch({ editor }: { editor: ClusterEditor }) {
  const enabled = editor.drawer.draft?.budget.enabled ?? false;
  return (
    <div className="flex items-center justify-between gap-3 rounded-sm border border-border-soft bg-surface-sunken p-2.5">
      <Label htmlFor="drawer-budget-enabled" className="text-label font-medium text-text-soft">
        启用预算
      </Label>
      <Switch
        id="drawer-budget-enabled"
        aria-label="启用预算"
        data-testid="drawer-budget-enabled"
        checked={enabled}
        onCheckedChange={(value) => editor.drawer.setBudgetField('enabled', value)}
      />
    </div>
  );
}

function BudgetLimitFields({ editor }: { editor: ClusterEditor }) {
  const drawer = editor.drawer;
  const budget = drawer.draft?.budget;
  if (!budget) return null;
  const errors = drawer.errors.budgetFields;
  return (
    <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
      <FormField label="每日 Token 上限" error={errors.dailyTokens}>
        <Input
          value={budget.dailyTokens}
          inputMode="numeric"
          placeholder="不限额"
          data-testid="drawer-budget-field-dailyTokens"
          onChange={(event) => drawer.setBudgetField('dailyTokens', event.target.value)}
        />
      </FormField>
      <FormField label="每月 Token 上限" error={errors.monthlyTokens}>
        <Input
          value={budget.monthlyTokens}
          inputMode="numeric"
          placeholder="不限额"
          data-testid="drawer-budget-field-monthlyTokens"
          onChange={(event) => drawer.setBudgetField('monthlyTokens', event.target.value)}
        />
      </FormField>
      <FormField label="每日费用上限" error={errors.dailyCost}>
        <Input
          value={budget.dailyCost}
          inputMode="decimal"
          placeholder="不限额"
          data-testid="drawer-budget-field-dailyCost"
          onChange={(event) => drawer.setBudgetField('dailyCost', event.target.value)}
        />
      </FormField>
      <FormField label="每月费用上限" error={errors.monthlyCost}>
        <Input
          value={budget.monthlyCost}
          inputMode="decimal"
          placeholder="不限额"
          data-testid="drawer-budget-field-monthlyCost"
          onChange={(event) => drawer.setBudgetField('monthlyCost', event.target.value)}
        />
      </FormField>
    </div>
  );
}

function BudgetPolicyFields({ editor }: { editor: ClusterEditor }) {
  const drawer = editor.drawer;
  const budget = drawer.draft?.budget;
  if (!budget) return null;
  const errors = drawer.errors.budgetFields;
  return (
    <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
      <FormField label="软阈值" hint="50–95，默认 80" error={errors.softPercent}>
        <Input
          value={budget.softPercent}
          inputMode="numeric"
          data-testid="drawer-budget-field-softPercent"
          onChange={(event) => drawer.setBudgetField('softPercent', event.target.value)}
        />
      </FormField>
      <FormField label="硬限额动作" error={errors.hardAction}>
        <NativeSelect
          value={budget.hardAction}
          data-testid="drawer-budget-field-hardAction"
          onChange={(event) =>
            drawer.setBudgetField('hardAction', event.target.value === 'warn' ? 'warn' : 'reject')
          }
        >
          <option value="reject">拒绝（429）</option>
          <option value="warn">仅告警</option>
        </NativeSelect>
      </FormField>
    </div>
  );
}

function DisabledBudgetErrors({ editor }: { editor: ClusterEditor }) {
  const errors = editor.drawer.errors.budgetFields;
  const entries = Object.entries(errors).filter(([, message]) => Boolean(message));
  if (!entries.length) return null;
  return (
    <ul role="alert" className="flex flex-col gap-0.5 text-meta text-danger">
      {entries.map(([field, message]) => (
        <li key={field} className="break-words">
          {BUDGET_LABELS[field as keyof RowBudgetValues] ?? field}：{message}
        </li>
      ))}
    </ul>
  );
}

export function ModelBudgetFields({ editor }: { editor: ClusterEditor }) {
  const drawer = editor.drawer;
  if (!drawer.draft) return null;
  const enabled = drawer.draft.budget.enabled;
  return (
    <section
      id="drawer-budget"
      data-testid="drawer-budget"
      aria-label="预算"
      tabIndex={-1}
      className="flex flex-col gap-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-label font-semibold text-text-soft">预算</h3>
        <span className="text-meta text-muted">仅保存，暂不执行</span>
      </div>
      <BudgetSwitch editor={editor} />
      {enabled ? (
        <>
          <BudgetLimitFields editor={editor} />
          <BudgetPolicyFields editor={editor} />
        </>
      ) : (
        <p className="text-meta text-muted">未启用</p>
      )}
      {enabled ? null : <DisabledBudgetErrors editor={editor} />}
    </section>
  );
}
