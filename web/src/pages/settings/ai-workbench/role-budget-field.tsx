/**
 * 角色表单「预算」六项（Phase 4 批 5，02-ui §3.1.2）：轮次 → 工具调用 → 时长 →
 * Token → 日 Token → 月 Token；留空用默认；组级错误显示在预算组末。
 */
import * as React from 'react';
import { Input } from '@/components/ui/input';
import { FormField } from '@/components/common/form-field';
import { BUDGET_FIELDS } from '@/lib/ai-workbench-labels';

export type BudgetKey = (typeof BUDGET_FIELDS)[number]['key'];
export type BudgetValues = Record<BudgetKey, string>;

export interface RoleBudgetFieldProps {
  values: BudgetValues;
  error: string | null;
  onChange(key: BudgetKey, value: string): void;
}

export function RoleBudgetField({
  values,
  error,
  onChange,
}: RoleBudgetFieldProps): React.ReactElement {
  const errorId = React.useId();
  return (
    <fieldset className="md:col-span-2" aria-describedby={error ? errorId : undefined}>
      <legend className="text-sm font-medium">预算</legend>
      <p className="mt-1 text-hint text-dim">留空用默认值</p>
      <div className="mt-2 grid grid-cols-2 gap-3 md:grid-cols-3">
        {BUDGET_FIELDS.map((field) => (
          <FormField
            key={field.key}
            htmlFor={`role-form-budget-${field.key}`}
            label={field.label}
            hint={field.hint}
          >
            <Input
              type="number"
              inputMode="numeric"
              step={1}
              placeholder="默认"
              value={values[field.key]}
              onChange={(event) => onChange(field.key, event.target.value)}
              data-testid={`role-form-budget-${field.key}`}
            />
          </FormField>
        ))}
      </div>
      {error ? (
        <p
          id={errorId}
          role="alert"
          data-testid="role-form-budgetPolicy-error"
          className="mt-1 text-meta text-danger"
        >
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}
