/**
 * 角色弹窗字段与提示区（Phase 4 批 5，02-ui §3.1.2）：名称 / 覆盖模型 / 提示词 /
 * 工具策略 / 预算 / 启用；冲突块、重新加载完成提示与顶部错误块。
 */
import * as React from 'react';
import { FormField } from '@/components/common/form-field';
import { Button } from '@/components/ui/button';
import { DialogBody } from '@/components/ui/dialog';
import { Input, Textarea } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import type { BudgetKey } from './role-budget-field';
import { RoleBudgetField } from './role-budget-field';
import type { RoleFormErrors, RoleFormValues } from './role-form';
import { RoleToolsField } from './role-tools-field';

const NAME_HINT = '不能用纯数字编号；与内置角色形近或全半角不同的名称不做限制，请自行区分';

export function RoleDialogAlerts({
  conflict,
  conflictError,
  reloading,
  reloaded,
  topError,
  onReload,
}: {
  conflict: string | null;
  conflictError: string | null;
  reloading: boolean;
  reloaded: boolean;
  topError: string | null;
  onReload(): void;
}): React.ReactElement {
  return (
    <>
      {conflict !== null ? (
        <div
          role="alert"
          data-testid="role-conflict"
          className="mb-3 rounded-sm border border-danger/40 bg-danger-soft px-3 py-2 text-meta text-danger"
        >
          <p>{conflict}</p>
          {conflictError ? <p className="mt-1">{conflictError}</p> : null}
          <Button
            variant="secondary"
            size="sm"
            className="mt-2"
            loading={reloading}
            loadingLabel="重新加载"
            data-testid="role-conflict-reload"
            onClick={onReload}
          >
            重新加载
          </Button>
        </div>
      ) : reloaded ? (
        <p
          role="status"
          data-testid="role-conflict-reloaded"
          className="mb-3 text-meta text-success"
        >
          重新加载完成，请核对后保存
        </p>
      ) : null}
      {topError !== null ? (
        <p
          role="alert"
          data-testid="role-form-alert"
          className="mb-3 rounded-sm border border-danger/40 bg-danger-soft px-3 py-2 text-meta text-danger"
        >
          {topError}
        </p>
      ) : null}
    </>
  );
}

function RoleNameModelFields({
  builtin,
  values,
  errors,
  onUpdate,
}: {
  builtin: boolean;
  values: RoleFormValues;
  errors: RoleFormErrors;
  onUpdate(patch: Partial<RoleFormValues>): void;
}): React.ReactElement {
  return (
    <>
      <FormField
        label="名称"
        required
        counter={`${Array.from(values.name).length}/64`}
        hint={builtin ? '内置角色不能改名' : NAME_HINT}
        error={errors.name ?? null}
        errorTestId="role-form-name-error"
      >
        <Input
          readOnly={builtin}
          maxLength={64}
          value={values.name}
          onChange={(event) => onUpdate({ name: event.target.value })}
          data-testid="role-form-name"
        />
      </FormField>
      <FormField
        label="覆盖模型"
        error={errors.modelOverride ?? null}
        errorTestId="role-form-model-error"
      >
        <Input
          placeholder="留空用全局模型"
          maxLength={200}
          value={values.modelOverride}
          onChange={(event) => onUpdate({ modelOverride: event.target.value })}
          data-testid="role-form-model"
        />
      </FormField>
    </>
  );
}

function RolePromptField({
  value,
  error,
  onChange,
}: {
  value: string;
  error: string | null;
  onChange(value: string): void;
}): React.ReactElement {
  return (
    <FormField
      label="提示词"
      required
      counter={`${Array.from(value).length}/8000`}
      hint="会进入模型上下文"
      error={error}
      errorTestId="role-form-prompt-error"
      className="md:col-span-2"
    >
      <Textarea
        rows={10}
        className="min-h-[240px]"
        maxLength={8000}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        data-testid="role-form-prompt"
      />
    </FormField>
  );
}

function RoleEnabledField({
  value,
  error,
  warnText,
  onChange,
}: {
  value: boolean;
  error: string | null;
  warnText: string | null;
  onChange(next: boolean): void;
}): React.ReactElement {
  const id = React.useId();
  return (
    <div className="flex flex-col gap-1 md:col-span-2">
      <div className="flex items-center gap-2">
        <Switch
          id={id}
          checked={value}
          onCheckedChange={(checked) => onChange(checked === true)}
          data-testid="role-form-enabled"
        />
        <label htmlFor={id} className="text-sm">
          启用该角色
        </label>
      </div>
      {warnText ? <p className="text-hint text-warn">{warnText}</p> : null}
      {error ? (
        <p role="alert" data-testid="role-form-enabled-error" className="text-meta text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

interface RoleDialogFormBodyProps {
  alerts: React.ReactNode;
  builtin: boolean;
  values: RoleFormValues;
  errors: RoleFormErrors;
  warnText: string | null;
  onUpdate(patch: Partial<RoleFormValues>): void;
  onBudget(key: BudgetKey, value: string): void;
  onSubmit(): void;
}

export function RoleDialogFormBody(props: RoleDialogFormBodyProps): React.ReactElement {
  const { alerts, builtin, values, errors, warnText, onUpdate, onBudget, onSubmit } = props;
  return (
    <DialogBody>
      {alerts}
      <form
        id="role-form"
        className="grid gap-4 md:grid-cols-2"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit();
        }}
      >
        <RoleNameModelFields
          builtin={builtin}
          values={values}
          errors={errors}
          onUpdate={onUpdate}
        />
        <RolePromptField
          value={values.systemPrompt}
          error={errors.systemPrompt ?? null}
          onChange={(systemPrompt) => onUpdate({ systemPrompt })}
        />
        <RoleToolsField
          selected={values.toolPolicy}
          error={errors.toolPolicy ?? null}
          onChange={(toolPolicy) => onUpdate({ toolPolicy })}
        />
        <RoleBudgetField
          values={values.budget}
          error={errors.budgetPolicy ?? null}
          onChange={onBudget}
        />
        <RoleEnabledField
          value={values.enabled}
          error={errors.enabled ?? null}
          warnText={warnText}
          onChange={(enabled) => onUpdate({ enabled })}
        />
      </form>
    </DialogBody>
  );
}
