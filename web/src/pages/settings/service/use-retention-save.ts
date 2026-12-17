import type { QueryClient } from '@tanstack/react-query';
import { useQueryClient } from '@tanstack/react-query';
import { useRef } from 'react';
import type { UseFormReturn } from 'react-hook-form';
import type { SettingsResponse, SettingsView } from '@/lib/contracts/generated';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast';
import { applyApiFieldErrors } from '../settings-errors';
import { applySettingsResponse } from '../settings-cache';
import { RETENTION_DEFAULTS, isLowerRetention, type RetentionValues } from './retention-model';

export type RetentionNote = { tone: 'muted' | 'success' | 'error'; text: string } | null;

export type RetentionFeedback =
  | { kind: 'note'; tone: 'muted' | 'success' | 'error'; text: string }
  | { kind: 'cleanup_failed'; error: string }
  | null;

interface Setters {
  form: UseFormReturn<RetentionValues>;
  setConfirmOpen: (open: boolean) => void;
  setSaving: (value: boolean) => void;
  setFeedback: (feedback: RetentionFeedback) => void;
}

interface PersistOptions extends Setters {
  queryClient: QueryClient;
  count: number;
  days: number;
  pendingText?: string;
}

function cleanupFeedback(saved: SettingsResponse): RetentionFeedback {
  const cleanup = saved.data.retentionCleanup;
  if (cleanup?.status === 'failed') {
    return { kind: 'cleanup_failed', error: cleanup.error || '清理旧版本失败，请稍后重试' };
  }
  const deleted = Number(cleanup?.deleted ?? 0);
  return {
    kind: 'note',
    tone: 'success',
    text:
      deleted > 0 ? `保存成功，清理 ${deleted} 个旧版本。` : '保存成功，没有超出保留策略的旧版本。',
  };
}

async function persistRetention({
  queryClient,
  form,
  count,
  days,
  setConfirmOpen,
  setSaving,
  setFeedback,
  pendingText,
}: PersistOptions): Promise<void> {
  setSaving(true);
  setFeedback(pendingText ? { kind: 'note', tone: 'muted', text: pendingText } : null);
  try {
    const saved = await api.saveSettings({
      versionRetentionCount: count,
      versionRetentionDays: days,
    });
    applySettingsResponse(queryClient, saved);
    const applied = saved.data.settings;
    form.reset({
      count: String(applied.versionRetentionCount ?? count),
      days: String(applied.versionRetentionDays ?? days),
    });
    setConfirmOpen(false);
    setFeedback(cleanupFeedback(saved));
    toast.success('版本保留策略保存成功');
  } catch (error) {
    applyApiFieldErrors(error, form.getValues(), (path, message) =>
      form.setError(path as keyof RetentionValues, { message }),
    );
    setFeedback({ kind: 'note', tone: 'error', text: errorMessage(error) });
    setConfirmOpen(false);
  } finally {
    setSaving(false);
  }
}

function currentRetention(settings: SettingsView) {
  return {
    count: Number(settings.versionRetentionCount ?? RETENTION_DEFAULTS.count),
    days: Number(settings.versionRetentionDays ?? RETENTION_DEFAULTS.days),
  };
}

export function useRetentionSave({
  form,
  settings,
  setConfirmOpen,
  setSaving,
  setFeedback,
}: Setters & { settings: SettingsView }) {
  const queryClient = useQueryClient();
  const savedValues = useRef(currentRetention(settings));
  const persist = (count: number, days: number) => {
    savedValues.current = { count, days };
    return persistRetention({
      queryClient,
      form,
      count,
      days,
      setConfirmOpen,
      setSaving,
      setFeedback,
    });
  };

  const submit = form.handleSubmit((values) => {
    const count = Number(values.count);
    const days = Number(values.days);
    const current = currentRetention(settings);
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
    setFeedback({ kind: 'note', tone: 'muted', text: '恢复默认值，点击保存后生效。' });
  };

  const retryCleanup = () => {
    const { count, days } = savedValues.current;
    void persistRetention({
      queryClient,
      form,
      count,
      days,
      setConfirmOpen,
      setSaving,
      setFeedback,
      pendingText: '保存成功，正在清理旧版本…',
    });
  };

  return { submit, persist, resetDefaults, retryCleanup, savedValues };
}
