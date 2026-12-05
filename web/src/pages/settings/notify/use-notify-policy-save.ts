import { useQueryClient } from '@tanstack/react-query';
import type { UseFormReturn } from 'react-hook-form';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast';
import { applySettingsResponse } from '../settings-cache';
import { applyApiFieldErrors } from '../settings-errors';
import type { NotifyPolicyValues } from './notify-policy-model';

export type NotifyPolicyNote = { tone: 'muted' | 'success' | 'error'; text: string } | null;

interface Options {
  form: UseFormReturn<NotifyPolicyValues>;
  setSaving: (value: boolean) => void;
  setNote: (note: NotifyPolicyNote) => void;
}

export function useNotifyPolicySubmit({ form, setSaving, setNote }: Options) {
  const queryClient = useQueryClient();

  return form.handleSubmit(async (values) => {
    setSaving(true);
    setNote(null);
    try {
      const saved = await api.saveSettings({ notificationDedupeMinutes: Number(values.dedupe) });
      applySettingsResponse(queryClient, saved);
      form.reset({ dedupe: String(saved.data.settings.notificationDedupeMinutes ?? 10) });
      setNote({ tone: 'success', text: '通知设置已保存' });
      toast.success('通知设置已保存');
    } catch (error) {
      applyApiFieldErrors(error, form.getValues(), (path, message) =>
        form.setError(path as keyof NotifyPolicyValues, { message }),
      );
      setNote({ tone: 'error', text: errorMessage(error) });
    } finally {
      setSaving(false);
    }
  });
}
