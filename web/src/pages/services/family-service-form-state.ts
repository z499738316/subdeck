import * as React from 'react';
import { api } from '@/lib/api';
import { ApiError, errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast';
import {
  familyFormValues,
  familyPayload,
  validateFamilyForm,
  type FamilyFormErrors,
  type FamilyFormValues,
  type FamilyServiceRow,
} from './services-model';

function serverFieldErrors(error: unknown): FamilyFormErrors {
  if (!(error instanceof ApiError)) return {};
  const result: FamilyFormErrors = {};
  for (const item of error.fieldErrors) {
    if (
      item.field === 'name' ||
      item.field === 'group' ||
      item.field === 'url' ||
      item.field === 'intervalSeconds'
    ) {
      result[item.field] = item.message;
    }
  }
  return result;
}

export function useFamilyServiceForm({
  open,
  service,
  onSaved,
  onOpenChange,
}: {
  open: boolean;
  service: FamilyServiceRow | null;
  onSaved: () => void;
  onOpenChange: (open: boolean) => void;
}) {
  const editing = Boolean(service);
  const [values, setValues] = React.useState<FamilyFormValues>(() => familyFormValues(service));
  const [errors, setErrors] = React.useState<FamilyFormErrors>({});
  const [serverError, setServerError] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState(false);

  React.useEffect(() => {
    if (!open) return;
    setValues(familyFormValues(service));
    setErrors({});
    setServerError(null);
  }, [open, service]);

  const patch = (next: Partial<FamilyFormValues>) => {
    setValues((current) => ({ ...current, ...next }));
  };

  const submit = async () => {
    const nextErrors = validateFamilyForm(values, editing);
    setErrors(nextErrors);
    setServerError(null);
    if (Object.keys(nextErrors).length) return;
    setSaving(true);
    try {
      if (service) await api.updateFamilyService(service.id, familyPayload(values, true));
      else await api.createFamilyService(familyPayload(values, false));
      toast.success(editing ? '家庭服务已更新' : '家庭服务已创建');
      onSaved();
      onOpenChange(false);
    } catch (error) {
      setErrors((current) => ({ ...current, ...serverFieldErrors(error) }));
      setServerError(errorMessage(error));
    } finally {
      setSaving(false);
    }
  };

  return { editing, values, errors, serverError, saving, patch, submit };
}
