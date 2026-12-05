import { useQueryClient } from '@tanstack/react-query';
import type { UseFormReturn } from 'react-hook-form';
import { api } from '@/lib/api';
import type { SettingsResponse } from '@/lib/contracts/generated';
import { errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast';
import { applySettingsResponse } from '../settings-cache';
import { apiErrorCode, applyApiFieldErrors } from '../settings-errors';
import { PUBLIC_BASE_INVALID_MESSAGE, type PublicBaseValues } from './public-base-model';

export type PublicBaseNote = { tone: 'muted' | 'success' | 'error'; text: string } | null;

interface Options {
  form: UseFormReturn<PublicBaseValues>;
  data: SettingsResponse;
  setConfirmValue: (value: string | null) => void;
  setSaving: (value: boolean) => void;
  setNote: (note: PublicBaseNote) => void;
}

export function usePublicBaseSave({ form, data, setConfirmValue, setSaving, setNote }: Options) {
  const queryClient = useQueryClient();

  const save = async (value: string) => {
    setSaving(true);
    setNote(null);
    try {
      const saved = await api.saveSettings({ publicBaseUrl: value });
      applySettingsResponse(queryClient, saved);
      form.reset({ publicBaseUrl: saved.data.settings.publicBaseUrl ?? value });
      setNote({ tone: 'success', text: '已保存，新的公开链接将使用该地址' });
      toast.success('对外地址已保存');
      setConfirmValue(null);
    } catch (error) {
      applyApiFieldErrors(error, form.getValues(), (path, message) =>
        form.setError(path as keyof PublicBaseValues, { message }),
      );
      if (apiErrorCode(error) === 'invalid_public_base_url') {
        form.setError('publicBaseUrl', { message: PUBLIC_BASE_INVALID_MESSAGE });
        setNote({ tone: 'error', text: PUBLIC_BASE_INVALID_MESSAGE });
      } else {
        setNote({ tone: 'error', text: errorMessage(error) });
      }
      setConfirmValue(null);
    } finally {
      setSaving(false);
    }
  };

  const submit = form.handleSubmit((values) => {
    const next = values.publicBaseUrl.trim();
    if (next === (data.data.settings.publicBaseUrl ?? '')) {
      toast.info('对外地址未变化');
      return;
    }
    setConfirmValue(next);
  });

  return { submit, save };
}
