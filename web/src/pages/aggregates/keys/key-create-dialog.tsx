/*
 * 新建密钥对话框（02 §2.5）：名称/备注/密钥值（可选）+ 仅 AI 的配额分区。
 * 本地校验与服务端 fieldErrors 都就近显示；成功后由面板切换到一次性结果。
 */
import * as React from 'react';
import type { AggregateKeyCreate } from '@/lib/contracts/generated';
import { ApiError, errorMessage } from '@/lib/errors';
import { emptyRowBudget } from '@/lib/ai-model-budget';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { FormField } from '@/components/common/form-field';
import { SecretField } from '@/components/common/secret-field';
import { KeyBudgetFields } from './key-budget-fields';
import { KeyQuotaFields } from './key-quota-fields';
import {
  KEY_NAME_MAX,
  KEY_REMARK_MAX,
  emptyKeyForm,
  keyBudgetPayload,
  mapKeyFieldErrors,
  quotaPayload,
  unmappedKeyFieldMessages,
  validateKeyForm,
  type KeyFormErrors,
  type KeyFormValues,
} from './keys-model';

export interface KeyCreateDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  aggregateName: string;
  isAi: boolean;
  names: string[];
  pending: boolean;
  onCreate: (input: AggregateKeyCreate) => Promise<unknown>;
}

interface FieldsProps {
  values: KeyFormValues;
  errors: KeyFormErrors;
  isAi: boolean;
  pending: boolean;
  onChange: (next: Partial<KeyFormValues>) => void;
}

function KeyNameField({ values, errors, pending, onChange }: Omit<FieldsProps, 'isAi'>) {
  return (
    <FormField
      label="名称"
      htmlFor="key-create-name"
      required
      counter={`${Array.from(values.name).length}/${KEY_NAME_MAX}`}
      error={errors.name}
    >
      <Input
        id="key-create-name"
        value={values.name}
        maxLength={KEY_NAME_MAX}
        disabled={pending}
        // eslint-disable-next-line jsx-a11y/no-autofocus -- 有意初始焦点：新建密钥打开即聚焦名称。
        autoFocus
        placeholder="例如：手机"
        onChange={(event) => onChange({ name: event.target.value })}
      />
    </FormField>
  );
}

function KeyRemarkField({ values, errors, pending, onChange }: Omit<FieldsProps, 'isAi'>) {
  return (
    <FormField
      label="备注"
      htmlFor="key-create-remark"
      counter={`${Array.from(values.remark).length}/${KEY_REMARK_MAX}`}
      error={errors.remark}
    >
      <Input
        id="key-create-remark"
        value={values.remark}
        maxLength={KEY_REMARK_MAX}
        disabled={pending}
        placeholder="可选，仅管理端可见"
        onChange={(event) => onChange({ remark: event.target.value })}
      />
    </FormField>
  );
}

function KeyValueField({ values, errors, onChange }: Omit<FieldsProps, 'isAi' | 'pending'>) {
  return (
    <div className="flex flex-col gap-1">
      <SecretField
        mode="new"
        id="key-create-value"
        label="密钥值"
        value={values.value}
        minLength={16}
        hint="留空自动生成；16–128 字符；创建后不可编辑。"
        onChange={(value) => onChange({ value })}
      />
      {errors.value ? (
        <p role="alert" className="text-meta text-danger">
          {errors.value}
        </p>
      ) : null}
    </div>
  );
}

function KeyCreateBody({ values, errors, isAi, pending, onChange }: FieldsProps) {
  return (
    <>
      <KeyNameField values={values} errors={errors} pending={pending} onChange={onChange} />
      <KeyRemarkField values={values} errors={errors} pending={pending} onChange={onChange} />
      <KeyValueField values={values} errors={errors} onChange={onChange} />
      {isAi ? (
        <>
          <KeyQuotaFields
            value={values.quota}
            errors={errors}
            idPrefix="key-create"
            disabled={pending}
            onChange={(quota) => onChange({ quota })}
          />
          <KeyBudgetFields
            value={values.budget}
            errors={errors}
            idPrefix="key-create"
            disabled={pending}
            hasExisting={false}
            cleared={values.budgetCleared}
            onChange={(budget) => onChange({ budget, budgetCleared: false })}
            onClear={() => onChange({ budget: emptyRowBudget(), budgetCleared: true })}
          />
        </>
      ) : null}
    </>
  );
}

function useKeyCreateForm(open: boolean) {
  const [values, setValues] = React.useState<KeyFormValues>(emptyKeyForm);
  const [errors, setErrors] = React.useState<KeyFormErrors>({});
  const [formError, setFormError] = React.useState('');
  React.useEffect(() => {
    if (!open) return;
    setValues(emptyKeyForm());
    setErrors({});
    setFormError('');
  }, [open]);
  const onChange = (next: Partial<KeyFormValues>) =>
    setValues((current) => ({ ...current, ...next }));
  return { values, errors, formError, setErrors, setFormError, onChange };
}

function useKeyCreateSubmit(options: {
  values: KeyFormValues;
  isAi: boolean;
  names: string[];
  onCreate: KeyCreateDialogProps['onCreate'];
  form: ReturnType<typeof useKeyCreateForm>;
}) {
  const { values, isAi, names, onCreate, form } = options;
  return async () => {
    const found = validateKeyForm(values, { names, isAi });
    if (Object.keys(found).length) {
      form.setErrors(found);
      form.setFormError('');
      return;
    }
    form.setErrors({});
    form.setFormError('');
    try {
      await onCreate({
        name: values.name.trim(),
        remark: values.remark.trim(),
        value: values.value.trim() || undefined,
        ...(isAi
          ? {
              quota: quotaPayload(values.quota),
              budget: keyBudgetPayload(values.budget, values.budgetCleared),
            }
          : {}),
      });
    } catch (err) {
      const apiError = err instanceof ApiError ? err : null;
      const fieldErrors = apiError ? apiError.fieldErrors : [];
      const mapped = mapKeyFieldErrors(fieldErrors);
      if (apiError && apiError.status === 409 && !mapped.name) {
        mapped.name = '同名密钥已存在';
      }
      const unknown = unmappedKeyFieldMessages(fieldErrors);
      form.setErrors(mapped);
      form.setFormError(
        unknown.join('；') || (Object.keys(mapped).length ? '' : errorMessage(err)),
      );
    }
  };
}

export function KeyCreateDialog({
  open,
  onOpenChange,
  aggregateName,
  isAi,
  names,
  pending,
  onCreate,
}: KeyCreateDialogProps) {
  const form = useKeyCreateForm(open);
  const submit = useKeyCreateSubmit({ values: form.values, isAi, names, onCreate, form });
  const requestClose = (next: boolean) => {
    if (!next && pending) return;
    onOpenChange(next);
  };
  return (
    <Dialog open={open} onOpenChange={requestClose}>
      <DialogContent size="md" data-testid="dialog-key-create">
        <DialogHeader>
          <DialogTitle>新建密钥</DialogTitle>
          <DialogDescription className="truncate" title={aggregateName}>
            {aggregateName}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-4 px-6 py-6">
          <KeyCreateBody
            values={form.values}
            errors={form.errors}
            isAi={isAi}
            pending={pending}
            onChange={form.onChange}
          />
          {form.formError ? (
            <p
              role="alert"
              className="rounded-sm border border-danger/40 bg-danger-soft px-3 py-2 text-meta text-danger"
            >
              {form.formError}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter className="sticky bottom-0 bg-surface-raised">
          <Button
            variant="secondary"
            size="lg"
            disabled={pending}
            onClick={() => requestClose(false)}
          >
            取消
          </Button>
          <Button variant="primary" size="lg" loading={pending} onClick={() => void submit()}>
            创建密钥
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
