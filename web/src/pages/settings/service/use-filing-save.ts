import { useQueryClient } from '@tanstack/react-query';
import type { UseFormReturn } from 'react-hook-form';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast';
import { applyApiFieldErrors } from '../settings-errors';
import { applyFilingToMe, applySettingsResponse } from '../settings-cache';
import type { FilingValues } from './filing-model';

export type FilingNote = { tone: 'muted' | 'success' | 'error'; text: string } | null;

interface Options {
  form: UseFormReturn<FilingValues>;
  setSaving: (value: boolean) => void;
  setNote: (note: FilingNote) => void;
}

export function useFilingSubmit({ form, setSaving, setNote }: Options) {
  const queryClient = useQueryClient();

  return form.handleSubmit(async (values) => {
    setSaving(true);
    setNote(null);
    try {
      const saved = await api.saveSettings({
        icpNumber: values.icpNumber.trim(),
        policeNumber: values.policeNumber.trim(),
      });
      applySettingsResponse(queryClient, saved);
      applyFilingToMe(queryClient, saved.data.settings.icpNumber, saved.data.settings.policeNumber);
      form.reset({
        icpNumber: saved.data.settings.icpNumber ?? '',
        policeNumber: saved.data.settings.policeNumber ?? '',
      });
      const filled = Boolean(saved.data.settings.icpNumber || saved.data.settings.policeNumber);
      setNote({
        tone: 'success',
        text: filled ? '备案信息已保存，页面底部已更新' : '备案信息已清空，页面底部不再显示',
      });
      toast.success('备案信息已保存');
    } catch (error) {
      applyApiFieldErrors(error, form.getValues(), (path, message) =>
        form.setError(path as keyof FilingValues, { message }),
      );
      setNote({ tone: 'error', text: errorMessage(error) });
    } finally {
      setSaving(false);
    }
  });
}
