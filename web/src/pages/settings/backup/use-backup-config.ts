import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent, type RefObject } from 'react';
import { api } from '@/lib/api';
import type { BackupAutoConfigResponse, BackupAutoUpdate } from '@/lib/contracts/generated';
import { errorMessage } from '@/lib/errors';
import { queryKeys } from '@/lib/query-keys';
import { toast } from '@/lib/toast';
import {
  applyFormField,
  clearFieldError,
  configToForm,
  detectDangerousChanges,
  isFormDirty,
  mapBackupFieldErrors,
  requiresSecretAck,
  toUpdatePayload,
  validateBackupForm,
  type BackupConfig,
  type BackupFieldErrors,
  type BackupFormValues,
  type DangerousChange,
  type PassphraseStatus,
} from './backup-model';

export interface BackupSaveNote {
  tone: 'success' | 'error';
  text: string;
}

export function useBackupConfigQuery() {
  return useQuery({
    queryKey: queryKeys.backupAuto,
    queryFn: ({ signal }) => api.backupAutoConfig(signal),
    staleTime: 30_000,
  });
}

export function useSaveBackupConfig() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: BackupAutoUpdate) => api.saveBackupAuto(body),
    onSuccess: (response: BackupAutoConfigResponse) => {
      queryClient.setQueryData(queryKeys.backupAuto, response);
      void queryClient.invalidateQueries({ queryKey: queryKeys.backupAutoStatus });
    },
  });
}

/** 字符串表单状态：保留份数不依赖 Number('')===0；密码不 trim。 */
export function useBackupFormState(saved: BackupConfig) {
  const [values, setValues] = useState<BackupFormValues>(() => configToForm(saved));
  const [errors, setErrors] = useState<BackupFieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [note, setNote] = useState<BackupSaveNote | null>(null);

  function setField<K extends keyof BackupFormValues>(field: K, value: BackupFormValues[K]) {
    setValues((prev) => applyFormField(prev, field, value, saved));
    setErrors((prev) => clearFieldError(prev, field));
  }

  function reset(next: BackupConfig) {
    setValues(configToForm(next));
    setErrors({});
    setFormError(null);
  }

  return {
    values,
    setField,
    errors,
    setErrors,
    formError,
    setFormError,
    note,
    setNote,
    reset,
  };
}

export type BackupFormState = ReturnType<typeof useBackupFormState>;
export type SaveBackupMutation = ReturnType<typeof useSaveBackupConfig>;

interface SaveFlowDeps {
  form: BackupFormState;
  saved: BackupConfig;
  passphrase: PassphraseStatus;
  saveMutation: SaveBackupMutation;
  refetchStatus: () => void;
  setConfirmOpen: (open: boolean) => void;
  setChanges: (changes: DangerousChange[]) => void;
  setSaving: (saving: boolean) => void;
}

async function persistBackupConfig(deps: SaveFlowDeps): Promise<void> {
  const { form, saveMutation, refetchStatus, setConfirmOpen, setChanges, setSaving } = deps;
  setSaving(true);
  form.setNote(null);
  try {
    const response = await saveMutation.mutateAsync(toUpdatePayload(form.values));
    form.reset(response.data.config);
    setConfirmOpen(false);
    setChanges([]);
    form.setNote({ tone: 'success', text: '保存成功' });
    toast.success('保存成功');
    void refetchStatus();
  } catch (error) {
    const mapped = mapBackupFieldErrors(error);
    const message =
      mapped.messages.join('；') ||
      (Object.keys(mapped.fields).length ? null : errorMessage(error));
    form.setErrors(mapped.fields);
    form.setFormError(message);
    if (message) form.setNote({ tone: 'error', text: message });
    setConfirmOpen(false);
    setChanges([]);
  } finally {
    setSaving(false);
  }
}

function prepareBackupSubmit(deps: SaveFlowDeps, event: FormEvent<HTMLFormElement>) {
  event.preventDefault();
  const { form, saved, passphrase, setConfirmOpen, setChanges } = deps;
  if (!isFormDirty(form.values, saved)) {
    toast.info('配置未变化');
    return;
  }
  const fieldErrors = validateBackupForm(form.values, saved, passphrase);
  if (Object.keys(fieldErrors).length) {
    form.setErrors(fieldErrors);
    form.setFormError(null);
    return;
  }
  form.setErrors({});
  form.setFormError(null);
  const changes = detectDangerousChanges(form.values, saved);
  if (changes.length) {
    setChanges(changes);
    setConfirmOpen(true);
    return;
  }
  void persistBackupConfig(deps);
}

function handleBackupConfirmOpenChange(
  open: boolean,
  saving: boolean,
  saveRef: RefObject<HTMLButtonElement | null>,
  setConfirmOpen: (open: boolean) => void,
  setChanges: (changes: DangerousChange[]) => void,
) {
  if (open) {
    setConfirmOpen(true);
    return;
  }
  if (saving) return;
  setConfirmOpen(false);
  setChanges([]);
  window.setTimeout(() => saveRef.current?.focus(), 0);
}

export function useBackupSaveFlow({
  form,
  saved,
  passphrase,
  saveMutation,
  refetchStatus,
  saveRef,
}: {
  form: BackupFormState;
  saved: BackupConfig;
  passphrase: PassphraseStatus;
  saveMutation: SaveBackupMutation;
  refetchStatus: () => void;
  saveRef: RefObject<HTMLButtonElement | null>;
}) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [changes, setChanges] = useState<DangerousChange[]>([]);
  const [saving, setSaving] = useState(false);
  const requireAck = requiresSecretAck(form.values, saved);
  const deps = {
    form,
    saved,
    passphrase,
    saveMutation,
    refetchStatus,
    setConfirmOpen,
    setChanges,
    setSaving,
  };
  return {
    saving,
    confirmOpen,
    changes,
    requireAck,
    submit: (event: FormEvent<HTMLFormElement>) => prepareBackupSubmit(deps, event),
    persist: () => persistBackupConfig(deps),
    handleOpenChange: (open: boolean) =>
      handleBackupConfirmOpenChange(open, saving, saveRef, setConfirmOpen, setChanges),
  };
}
