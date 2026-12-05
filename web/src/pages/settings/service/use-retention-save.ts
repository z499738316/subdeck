import type { QueryClient } from '@tanstack/react-query';
import { useQueryClient } from '@tanstack/react-query';
import type { UseFormReturn } from 'react-hook-form';
import type { SettingsView } from '@/lib/contracts/generated';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast';
import { applyApiFieldErrors } from '../settings-errors';
import { applySettingsResponse } from '../settings-cache';
import { RETENTION_DEFAULTS, isLowerRetention, type RetentionValues } from './retention-model';

export type RetentionNote = { tone: 'muted' | 'success' | 'error'; text: string } | null;

interface Setters {
  form: UseFormReturn<RetentionValues>;
  setConfirmOpen: (open: boolean) => void;
  setSaving: (value: boolean) => void;
  setNote: (note: RetentionNote) => void;
}

interface PersistOptions extends Setters {
  queryClient: QueryClient;
  count: number;
  days: number;
}

async function persistRetention({
  queryClient,
  form,
  count,
  days,
  setConfirmOpen,
  setSaving,
  setNote,
}: PersistOptions): Promise<void> {
  setSaving(true);
  setNote(null);
  try {
    const saved = await api.saveSettings({
      versionRetentionCount: count,
      versionRetentionDays: days,
    });
    applySettingsResponse(queryClient, saved);
    form.reset({
      count: String(saved.data.settings.versionRetentionCount ?? count),
      days: String(saved.data.settings.versionRetentionDays ?? days),
    });
    setNote({ tone: 'success', text: '已保存；超出新策略的旧版本将在后台清理。' });
    toast.success('版本保留策略已保存');
    setConfirmOpen(false);
  } catch (error) {
    applyApiFieldErrors(error, form.getValues(), (path, message) =>
      form.setError(path as keyof RetentionValues, { message }),
    );
    setNote({ tone: 'error', text: errorMessage(error) });
    setConfirmOpen(false);
  } finally {
    setSaving(false);
  }
}

export function useRetentionSave({
  form,
  settings,
  setConfirmOpen,
  setSaving,
  setNote,
}: Setters & { settings: SettingsView }) {
  const queryClient = useQueryClient();
  const persist = (count: number, days: number) =>
    persistRetention({ queryClient, form, count, days, setConfirmOpen, setSaving, setNote });

  const submit = form.handleSubmit((values) => {
    const count = Number(values.count);
    const days = Number(values.days);
    const current = {
      count: Number(settings.versionRetentionCount ?? RETENTION_DEFAULTS.count),
      days: Number(settings.versionRetentionDays ?? RETENTION_DEFAULTS.days),
    };
    if (count === current.count && days === current.days) {
      toast.info('保留策略未变化');
      return;
    }
    if (isLowerRetention({ count, days }, current)) {
      setConfirmOpen(true);
      return;
    }
    void persist(count, days);
  });

  const resetDefaults = () => {
    form.reset({ count: String(RETENTION_DEFAULTS.count), days: String(RETENTION_DEFAULTS.days) });
    setNote({ tone: 'muted', text: '已恢复默认值，点击保存后生效。' });
  };

  return { submit, persist, resetDefaults };
}
