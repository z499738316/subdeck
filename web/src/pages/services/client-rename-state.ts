import * as React from 'react';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast';
import {
  CLIENT_LABEL_MAX,
  mergeClientLabel,
  type ClientLabelRow,
  type ClientRow,
} from './services-model';

export interface ClientRenameFieldsOptions {
  open: boolean;
  target: ClientRow | null;
  label: ClientLabelRow | null;
}

export function useClientRenameFields({ open, target, label }: ClientRenameFieldsOptions) {
  const defaultLabel = label?.defaultLabel || target?.displayName || '';
  const [displayName, setDisplayName] = React.useState('');
  const [confirmed, setConfirmed] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState(false);

  React.useEffect(() => {
    if (!open) return;
    setDisplayName(label?.label || target?.displayName || '');
    setConfirmed(Boolean(label?.confirmed || target?.confirmed));
    setError(null);
  }, [open, label, target]);

  const trimmed = displayName.trim();
  const invalid = trimmed.length < 1 || trimmed.length > CLIENT_LABEL_MAX;

  const changeName = (value: string) => {
    setDisplayName(value);
    setError(null);
  };

  const restoreDefault = () => {
    setDisplayName(defaultLabel);
    setError(null);
  };

  const changeConfirmed = (value: boolean) => {
    setConfirmed(value);
    setError(null);
  };

  return {
    defaultLabel,
    displayName,
    confirmed,
    error,
    saving,
    setSaving,
    setError,
    invalid,
    changeName,
    restoreDefault,
    changeConfirmed,
  };
}

export interface ClientRenameSubmitOptions {
  target: ClientRow | null;
  labels: ClientLabelRow[];
  displayName: string;
  confirmed: boolean;
  invalid: boolean;
  setError: (message: string | null) => void;
  setSaving: (saving: boolean) => void;
  onSaved: () => void;
  onOpenChange: (open: boolean) => void;
}

export function useClientRenameSubmit({
  target,
  labels,
  displayName,
  confirmed,
  invalid,
  setError,
  setSaving,
  onSaved,
  onOpenChange,
}: ClientRenameSubmitOptions) {
  const submit = async () => {
    if (!target) return;
    if (invalid) {
      setError(`显示名需在 1–${CLIENT_LABEL_MAX} 个字符之间`);
      return;
    }
    if (!confirmed) {
      setError('请先勾选「我已确认这是自己的设备」');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const merged = mergeClientLabel(labels, target.family, displayName.trim(), true);
      await api.saveClientLabels(merged);
      toast.success('客户端显示名已更新');
      onSaved();
      onOpenChange(false);
    } catch (saveError) {
      setError(errorMessage(saveError));
    } finally {
      setSaving(false);
    }
  };

  return submit;
}
