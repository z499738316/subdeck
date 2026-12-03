import { useEffect, useState } from 'react';
import type { HostItem, HostMutationInput } from '@/lib/api-types';
import { errorMessage } from '@/lib/errors';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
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
}

function initialValues(host: HostItem | null): FormValues {
  return {
    name: host?.name ?? '',
    group: host?.group ?? '',
    expiry: host?.expiresAt ?? '',
    tags: host?.tags ?? [],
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

function buildInput(values: FormValues): HostMutationInput {
  return {
    name: values.name.trim(),
    group: values.group.trim(),
    expiresAt: values.expiry.trim() || null,
    tags: values.tags.map((tag) => tag.trim()),
  };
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

function HostFormFields({
  values,
  errors,
  saving,
  formError,
  onChange,
}: {
  values: FormValues;
  errors: FieldErrors;
  saving: boolean;
  formError: string | null;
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

  useEffect(() => {
    if (!open) {
      setSaving(false);
      return;
    }
    setValues(initialValues(host));
    setErrors(NO_ERRORS);
    setFormError(null);
  }, [open, host]);

  return { values, setValues, errors, setErrors, formError, setFormError, saving, setSaving };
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
  const { values, setValues, errors, setErrors, formError, setFormError, saving, setSaving } =
    useHostFormState(open, host);
  const handleOpenChange = (next: boolean) => {
    if (saving && !next) return;
    onOpenChange(next);
  };

  const handleSubmit = async () => {
    const nextErrors = validateForm(values, host, hosts);
    setErrors(nextErrors);
    setFormError(null);
    if (Object.values(nextErrors).some(Boolean)) return;
    setSaving(true);
    try {
      await onSubmit(buildInput(values));
    } catch (error: unknown) {
      setFormError(errorMessage(error));
    } finally {
      setSaving(false);
    }
  };

  const editing = Boolean(host);
  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent size="sm" data-testid="dialog-host-form">
        <DialogHeader>
          <DialogTitle>{editing ? '编辑主机' : '新增主机'}</DialogTitle>
          <DialogDescription>名称与分组用于列表；到期与标签只影响卡片展示。</DialogDescription>
        </DialogHeader>
        <HostFormFields
          values={values}
          errors={errors}
          saving={saving}
          formError={formError}
          onChange={(patch) => setValues((current) => ({ ...current, ...patch }))}
        />
        <HostFormFooter
          editing={editing}
          saving={saving}
          onClose={() => handleOpenChange(false)}
          onSubmit={() => void handleSubmit()}
        />
      </DialogContent>
    </Dialog>
  );
}
