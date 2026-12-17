/*
 * 编辑密钥对话框（02 §2.6）：只改名称/备注/配额；密钥值只读掩码，更换走轮换确认。
 * 服务端字段错误映射到就近字段；保存失败保留输入。
 */
import * as React from 'react';
import type { AggregateKeyUpdate, AggregateKeyView } from '@/lib/contracts/generated';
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
import { RefreshCw } from 'lucide-react';
import { KeyBudgetFields } from './key-budget-fields';
import { KeyQuotaFields } from './key-quota-fields';
import {
  KEY_NAME_MAX,
  KEY_REMARK_MAX,
  budgetFormFromView,
  emptyKeyForm,
  keyBudgetPayload,
  mapKeyFieldErrors,
  quotaFormFromView,
  quotaPayload,
  unmappedKeyFieldMessages,
  validateKeyForm,
  type KeyFormErrors,
  type KeyFormValues,
} from './keys-model';

export interface KeyEditDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  keyView: AggregateKeyView | null;
  aggregateName: string;
  isAi: boolean;
  names: string[];
  pending: boolean;
  onSave: (input: AggregateKeyUpdate) => Promise<unknown>;
  onRotate: (keyView: AggregateKeyView) => void;
}

function editFormFromKey(keyView: AggregateKeyView | null): KeyFormValues {
  if (!keyView) return emptyKeyForm();
  return {
    name: keyView.name,
    remark: keyView.remark,
    value: '',
    quota: keyView.quota ? quotaFormFromView(keyView.quota) : emptyKeyForm().quota,
    budget: budgetFormFromView(keyView.budget),
    budgetCleared: false,
  };
}

function useKeyEditForm(open: boolean, keyView: AggregateKeyView | null) {
  const [values, setValues] = React.useState<KeyFormValues>(() => editFormFromKey(keyView));
  const [errors, setErrors] = React.useState<KeyFormErrors>({});
  const [formError, setFormError] = React.useState('');
  React.useEffect(() => {
    if (!open) return;
    setValues(editFormFromKey(keyView));
    setErrors({});
    setFormError('');
  }, [open, keyView]);
  const onChange = (next: Partial<KeyFormValues>) =>
    setValues((current) => ({ ...current, ...next }));
  return { values, errors, formError, setErrors, setFormError, onChange };
}

function KeyMaskRow({ keyView, onRotate }: { keyView: AggregateKeyView; onRotate: () => void }) {
  return (
    <div className="flex flex-col gap-2 rounded-sm border border-border-soft bg-surface-sunken p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="text-label font-medium text-text-soft">密钥值</div>
          <div
            className="mt-1 truncate font-mono text-body text-muted"
            title={keyView.mask || '无掩码'}
          >
            {keyView.mask || '—'}
          </div>
        </div>
        <Button variant="danger-outline" size="md" onClick={onRotate}>
          <RefreshCw aria-hidden className="size-3.5" />
          轮换
        </Button>
      </div>
      <p className="text-meta text-muted">密钥值不可编辑；需要更换时轮换。</p>
    </div>
  );
}

function KeyEditAiFields({
  values,
  errors,
  budgetExists,
  pending,
  onChange,
}: {
  values: KeyFormValues;
  errors: KeyFormErrors;
  budgetExists: boolean;
  pending: boolean;
  onChange: (next: Partial<KeyFormValues>) => void;
}) {
  return (
    <>
      <KeyQuotaFields
        value={values.quota}
        errors={errors}
        idPrefix="key-edit"
        disabled={pending}
        onChange={(quota) => onChange({ quota })}
      />
      <KeyBudgetFields
        value={values.budget}
        errors={errors}
        idPrefix="key-edit"
        disabled={pending}
        hasExisting={budgetExists}
        cleared={values.budgetCleared}
        onChange={(budget) => onChange({ budget, budgetCleared: false })}
        onClear={() => onChange({ budget: emptyRowBudget(), budgetCleared: true })}
      />
    </>
  );
}

function KeyEditFields({
  values,
  errors,
  isAi,
  budgetExists,
  pending,
  onChange,
}: {
  values: KeyFormValues;
  errors: KeyFormErrors;
  isAi: boolean;
  budgetExists: boolean;
  pending: boolean;
  onChange: (next: Partial<KeyFormValues>) => void;
}) {
  return (
    <>
      <FormField
        label="名称"
        htmlFor="key-edit-name"
        required
        counter={`${Array.from(values.name).length}/${KEY_NAME_MAX}`}
        error={errors.name}
      >
        <Input
          id="key-edit-name"
          value={values.name}
          maxLength={KEY_NAME_MAX}
          disabled={pending}
          onChange={(event) => onChange({ name: event.target.value })}
        />
      </FormField>
      <FormField
        label="备注"
        htmlFor="key-edit-remark"
        counter={`${Array.from(values.remark).length}/${KEY_REMARK_MAX}`}
        error={errors.remark}
      >
        <Input
          id="key-edit-remark"
          value={values.remark}
          maxLength={KEY_REMARK_MAX}
          disabled={pending}
          placeholder="可选，仅管理端可见"
          onChange={(event) => onChange({ remark: event.target.value })}
        />
      </FormField>
      {isAi ? (
        <KeyEditAiFields
          values={values}
          errors={errors}
          budgetExists={budgetExists}
          pending={pending}
          onChange={onChange}
        />
      ) : null}
    </>
  );
}

function useKeyEditSubmit(options: {
  keyView: AggregateKeyView | null;
  values: KeyFormValues;
  isAi: boolean;
  names: string[];
  onSave: KeyEditDialogProps['onSave'];
  form: ReturnType<typeof useKeyEditForm>;
}) {
  const { keyView, values, isAi, names, onSave, form } = options;
  return async () => {
    if (!keyView) return;
    const found = validateKeyForm(values, {
      names,
      excludeName: keyView.name,
      isAi,
    });
    if (Object.keys(found).length) {
      form.setErrors(found);
      form.setFormError('');
      return;
    }
    form.setErrors({});
    form.setFormError('');
    try {
      await onSave({
        name: values.name.trim(),
        remark: values.remark.trim(),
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

function KeyEditHeader({ aggregateName }: { aggregateName: string }) {
  return (
    <DialogHeader>
      <DialogTitle>编辑密钥</DialogTitle>
      <DialogDescription className="truncate" title={aggregateName}>
        {aggregateName}
      </DialogDescription>
    </DialogHeader>
  );
}

function KeyEditFooter({
  pending,
  onCancel,
  onSubmit,
}: {
  pending: boolean;
  onCancel: () => void;
  onSubmit: () => void;
}) {
  return (
    <DialogFooter className="sticky bottom-0 bg-surface-raised">
      <Button variant="secondary" size="lg" disabled={pending} onClick={onCancel}>
        取消
      </Button>
      <Button variant="primary" size="lg" loading={pending} onClick={onSubmit}>
        保存修改
      </Button>
    </DialogFooter>
  );
}

export function KeyEditDialog({
  open,
  onOpenChange,
  keyView,
  aggregateName,
  isAi,
  names,
  pending,
  onSave,
  onRotate,
}: KeyEditDialogProps) {
  const form = useKeyEditForm(open, keyView);
  const submit = useKeyEditSubmit({ keyView, values: form.values, isAi, names, onSave, form });
  const requestClose = (next: boolean) => {
    if (!next && pending) return;
    onOpenChange(next);
  };
  return (
    <Dialog open={open} onOpenChange={requestClose}>
      <DialogContent size="md" data-testid="dialog-key-edit">
        <KeyEditHeader aggregateName={aggregateName} />
        <DialogBody className="flex flex-col gap-4 px-6 py-6">
          {keyView ? (
            <KeyMaskRow
              keyView={keyView}
              onRotate={() => {
                onOpenChange(false);
                onRotate(keyView);
              }}
            />
          ) : null}
          <KeyEditFields
            values={form.values}
            errors={form.errors}
            isAi={isAi}
            budgetExists={Boolean(keyView?.budget)}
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
        <KeyEditFooter
          pending={pending}
          onCancel={() => requestClose(false)}
          onSubmit={() => void submit()}
        />
      </DialogContent>
    </Dialog>
  );
}
