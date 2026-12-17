import { useQueryClient } from '@tanstack/react-query';
import type { UseFormReturn } from 'react-hook-form';
import { api } from '@/lib/api';
import { errorMessage, fieldErrorMap } from '@/lib/errors';
import { toast } from '@/lib/toast';
import { applySettingsResponse } from '../settings-cache';
import type { NotifyPolicyValues } from './notify-policy-model';

export type NotifyPolicyNote = { tone: 'muted' | 'success' | 'error'; text: string } | null;

interface Options {
  form: UseFormReturn<NotifyPolicyValues>;
  setSaving: (value: boolean) => void;
  setNote: (note: NotifyPolicyNote) => void;
}

/** 服务端字段名 → 表单字段名（其余路径交给面板 note）。 */
const FIELD_TO_FORM: Record<string, keyof NotifyPolicyValues> = {
  dedupe: 'dedupe',
  notificationDedupeMinutes: 'dedupe',
  aggregateExpiryReminderDays: 'aggregateDays',
  resourceCooldown: 'resourceCooldown',
  resourceChangeCooldownHours: 'resourceCooldown',
};

export function useNotifyPolicySubmit({ form, setSaving, setNote }: Options) {
  const queryClient = useQueryClient();

  return form.handleSubmit(async (values) => {
    setSaving(true);
    setNote(null);
    try {
      const saved = await api.saveSettings({
        notificationDedupeMinutes: Number(values.dedupe),
        aggregateExpiryReminderDays: Number(values.aggregateDays),
        resourceChangeCooldownHours: Number(values.resourceCooldown),
      });
      applySettingsResponse(queryClient, saved);
      form.reset({
        dedupe: String(saved.data.settings.notificationDedupeMinutes ?? 10),
        aggregateDays: String(saved.data.settings.aggregateExpiryReminderDays ?? 7),
        resourceCooldown: String(saved.data.settings.resourceChangeCooldownHours ?? 6),
      });
      setNote({ tone: 'success', text: '通知设置保存成功' });
      toast.success('通知设置保存成功');
    } catch (error) {
      let mapped = false;
      let unmapped = false;
      for (const [path, message] of Object.entries(fieldErrorMap(error))) {
        const key = FIELD_TO_FORM[path] ?? FIELD_TO_FORM[path.replace(/^body\./, '')];
        if (key) {
          form.setError(key, { message });
          mapped = true;
        } else {
          unmapped = true;
        }
      }
      if (unmapped || !mapped) setNote({ tone: 'error', text: errorMessage(error) });
    } finally {
      setSaving(false);
    }
  });
}
