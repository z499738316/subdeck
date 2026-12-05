import { useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import type { HostItem, HostMutationInput } from '../monitor-types';
import { errorMessage } from '@/lib/errors';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { FormField } from '@/components/common/form-field';
import { HostAutoUpdateConfirmDialog } from './host-auto-update-dialog';
import { HostExpiryField } from './host-expiry-field';
import { HostTagInput } from './host-tag-input';
import {
  validateHostExpiry,
  validateHostGroup,
  validateHostName,
  validateHostTags,
} from './hosts-model';

interface FieldErrors {
  name: string | null;
  group: string | null;
  expiry: string | null;
  tags: string | null;
}

const NO_ERRORS: FieldErrors = { name: null, group: null, expiry: null, tags: null };

interface FormValues {
  name: string;
  group: string;
  expiry: string;
  tags: string[];
  autoUpdate: boolean;
}

function initialValues(host: HostItem | null): FormValues {
  return {
    name: host?.name ?? '',
    group: host?.group ?? '',
    expiry: host?.expiresAt ?? '',
    tags: host?.tags ?? [],
    autoUpdate: host?.autoUpdate === true,
  };
}

function validateForm(values: FormValues, host: HostItem | null, hosts: HostItem[]): FieldErrors {
  const otherNames = hosts.filter((item) => item.id !== host?.id).map((item) => item.name);
  return {
    name: validateHostName(values.name, otherNames),
    group: validateHostGroup(values.group),
    expiry: validateHostExpiry(values.expiry),
    tags: validateHostTags(values.tags),
  };
}

function buildInput(values: FormValues, editing: boolean): HostMutationInput {
  const input: HostMutationInput = {
    name: values.name.trim(),
    group: values.group.trim(),
    expiresAt: values.expiry.trim() || null,
    tags: values.tags.map((tag) => tag.trim()),
  };
  if (editing) input.autoUpdate = values.autoUpdate;
  return input;
}

function HostIdentityFields({
  values,
  errors,
  saving,
  onChange,
}: {
  values: FormValues;
  errors: FieldErrors;
  saving: boolean;
  onChange: (patch: Partial<FormValues>) => void;
}) {
  return (
    <>
      <FormField
        label="名称"
        required
        counter={`${values.name.length} / 32`}
        hint="1–32 字符，实例内唯一。"
        error={errors.name}
      >
        <Input
          data-testid="field-host-name"
          value={values.name}
          maxLength={32}
          placeholder="例如 debian-lab"
          disabled={saving}
          onChange={(event) => onChange({ name: event.target.value })}
        />
      </FormField>
      <FormField
        label="分组"
        counter={`${values.group.length} / 20`}
        hint="留空归入未分组。"
        error={errors.group}
      >
        <Input
          data-testid="field-host-group"
          value={values.group}
          maxLength={20}
          placeholder="例如 lab"
          disabled={saving}
          onChange={(event) => onChange({ group: event.target.value })}
        />
      </FormField>
    </>
  );
}

const FORM_RISK = '开启后采集器会在后台下载并替换自身二进制（以 root 权限运行）；失败保留旧版本。';

function HostAutoUpdateField({
  checked,
  name,
  disabled,
  inputRef,
  onChange,
}: {
  checked: boolean;
  name: string;
  disabled: boolean;
  inputRef: RefObject<HTMLButtonElement | null>;
  onChange: (checked: boolean) => void;
}) {
  return (
    <div
      data-testid="host-form-auto-update"
      className="flex items-start justify-between gap-3 border-t border-border-soft pt-3"
    >
      <div className="min-w-0">
        <span className="text-label font-semibold text-text-soft">自动升级</span>
        <p data-testid="host-form-auto-update-hint" className="mt-1 text-hint text-dim">
          {FORM_RISK}
        </p>
      </div>
      <Switch
        ref={inputRef}
        data-testid="field-host-auto-update"
        checked={checked}
        disabled={disabled}
        aria-label={`自动升级：${name.trim() || '该主机'}`}
        onCheckedChange={onChange}
      />
    </div>
  );
}

function HostFormFields({
  values,
  errors,
  saving,
  editing,
  formError,
  autoUpdateRef,
  onChange,
}: {
  values: FormValues;
  errors: FieldErrors;
  saving: boolean;
  editing: boolean;
  formError: string | null;
  autoUpdateRef: RefObject<HTMLButtonElement | null>;
  onChange: (patch: Partial<FormValues>) => void;
}) {
  return (
    <DialogBody className="flex flex-col gap-4">
      <HostIdentityFields values={values} errors={errors} saving={saving} onChange={onChange} />
      <HostExpiryField
        value={values.expiry}
        error={errors.expiry}
        disabled={saving}
        onChange={(expiry) => onChange({ expiry })}
      />
      <HostTagInput
        tags={values.tags}
        error={errors.tags}
        disabled={saving}
        onChange={(tags) => onChange({ tags })}
      />
      {editing ? (
        <HostAutoUpdateField
          checked={values.autoUpdate}
          name={values.name}
          disabled={saving}
          inputRef={autoUpdateRef}
          onChange={(autoUpdate) => onChange({ autoUpdate })}
        />
      ) : null}
      {formError ? (
        <p role="alert" className="text-meta text-danger">
          {formError}
        </p>
      ) : null}
    </DialogBody>
  );
}

function HostFormFooter({
  editing,
  saving,
  onClose,
  onSubmit,
}: {
  editing: boolean;
  saving: boolean;
  onClose: () => void;
  onSubmit: () => void;
}) {
  return (
    <DialogFooter>
      <Button variant="secondary" disabled={saving} onClick={onClose}>
        取消
      </Button>
      <Button
        variant="primary"
        loading={saving}
        loadingLabel={editing ? '保存修改' : '创建主机'}
        onClick={onSubmit}
      >
        {editing ? '保存修改' : '创建主机'}
      </Button>
    </DialogFooter>
  );
}

function useHostFormState(open: boolean, host: HostItem | null) {
  const [values, setValues] = useState<FormValues>(() => initialValues(host));
  const [errors, setErrors] = useState<FieldErrors>(NO_ERRORS);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);

  useEffect(() => {
    if (!open) {
      setSaving(false);
      setConfirmOpen(false);
      return;
    }
    setValues(initialValues(host));
    setErrors(NO_ERRORS);
    setFormError(null);
    setConfirmOpen(false);
  }, [open, host]);

  return {
    values,
    setValues,
    errors,
    setErrors,
    formError,
    setFormError,
    saving,
    setSaving,
    confirmOpen,
    setConfirmOpen,
  };
}

type HostFormState = ReturnType<typeof useHostFormState>;

/** 保存编排：先字段校验；编辑 off→on 先弹确认；取消整单不提交并回退开关。 */
function useHostFormActions({
  form,
  host,
  hosts,
  onSubmit,
}: {
  form: HostFormState;
  host: HostItem | null;
  hosts: HostItem[];
  onSubmit: (input: HostMutationInput) => Promise<void>;
}) {
  const { values, setFormError, setSaving } = form;
  const submitInput = async (input: HostMutationInput) => {
    setSaving(true);
    try {
      await onSubmit(input);
    } catch (error: unknown) {
      setFormError(errorMessage(error));
    } finally {
      setSaving(false);
    }
  };
  const handleSubmit = () => {
    const nextErrors = validateForm(values, host, hosts);
    form.setErrors(nextErrors);
    setFormError(null);
    if (Object.values(nextErrors).some(Boolean)) return;
    if (host && !host.autoUpdate && values.autoUpdate) {
      form.setConfirmOpen(true);
      return;
    }
    void submitInput(buildInput(values, Boolean(host)));
  };
  const confirm = async () => {
    await submitInput(buildInput({ ...values, autoUpdate: true }, true));
    // 成功时表单随之关闭；失败时按 02 §2.4 关闭确认框，错误留在表单内。
    form.setConfirmOpen(false);
  };
  const cancel = () => {
    form.setConfirmOpen(false);
    form.setValues((current) => ({ ...current, autoUpdate: false }));
  };
  return { handleSubmit, confirm, cancel };
}

/** 新增/编辑主机：名称/分组/到期/标签；错误就近 role=alert；保存中禁止关闭。 */
export function HostFormDialog({
  open,
  host,
  hosts,
  onOpenChange,
  onSubmit,
}: {
  open: boolean;
  host: HostItem | null;
  hosts: HostItem[];
  onOpenChange: (open: boolean) => void;
  onSubmit: (input: HostMutationInput) => Promise<void>;
}) {
  const form = useHostFormState(open, host);
  const autoUpdateRef = useRef<HTMLButtonElement>(null);
  const editing = Boolean(host);
  const actions = useHostFormActions({ form, host, hosts, onSubmit });
  const handleOpenChange = (next: boolean) => {
    if (form.saving && !next) return;
    onOpenChange(next);
  };

  return (
    <>
      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogContent size="sm" data-testid="dialog-host-form">
          <DialogHeader>
            <DialogTitle>{editing ? '编辑主机' : '新增主机'}</DialogTitle>
            <DialogDescription>名称与分组用于列表；到期与标签只影响卡片展示。</DialogDescription>
          </DialogHeader>
          <HostFormFields
            values={form.values}
            errors={form.errors}
            saving={form.saving}
            editing={editing}
            formError={form.formError}
            autoUpdateRef={autoUpdateRef}
            onChange={(patch) => form.setValues((current) => ({ ...current, ...patch }))}
          />
          <HostFormFooter
            editing={editing}
            saving={form.saving}
            onClose={() => handleOpenChange(false)}
            onSubmit={actions.handleSubmit}
          />
        </DialogContent>
      </Dialog>
      <HostAutoUpdateConfirmDialog
        open={form.confirmOpen}
        hostName={form.values.name}
        loading={form.saving}
        returnFocusRef={autoUpdateRef}
        onOpenChange={(next) => {
          if (!next) actions.cancel();
        }}
        onConfirm={() => void actions.confirm()}
      />
    </>
  );
}
