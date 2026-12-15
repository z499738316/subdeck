import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { api } from '@/lib/api';
import type { NotificationChannelView } from '@/lib/contracts/generated';
import { ApiError, errorMessage } from '@/lib/errors';
import { queryKeys } from '@/lib/query-keys';
import { toast } from '@/lib/toast';
import { apiErrorMessages } from '../settings-errors';
import {
  EMPTY_CLEAR_FLAGS,
  buildChannelPayload,
  channelFormDefaults,
  readTestResult,
  type ChannelFormValues,
  type ClearFlags,
} from './notify-model';
import {
  buildChannelSchema,
  channelServerField,
  type ChannelSchemaOptions,
} from './notify-validation';

export type ChannelDialogNote = { tone: 'success' | 'error'; text: string } | null;

export function useChannelDialogState() {
  const [clear, setClear] = useState<ClearFlags>({ ...EMPTY_CLEAR_FLAGS });
  const [pendingClear, setPendingClear] = useState<keyof ClearFlags | null>(null);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [note, setNote] = useState<ChannelDialogNote>(null);
  return {
    clear,
    setClear,
    pendingClear,
    setPendingClear,
    saving,
    setSaving,
    testing,
    setTesting,
    note,
    setNote,
  };
}

export function useChannelForm(
  channel: NotificationChannelView | null,
  existingNames: string[],
  clear: ClearFlags,
) {
  const optionsRef = useRef<ChannelSchemaOptions>({
    savedSameType: false,
    hasSavedUrl: false,
    existingNames,
    clear,
  });
  const form = useForm<ChannelFormValues>({
    resolver: zodResolver(buildChannelSchema(optionsRef.current)),
    defaultValues: channelFormDefaults(channel),
  });
  optionsRef.current.existingNames = existingNames;
  optionsRef.current.clear = clear;
  const savedSameType =
    Boolean(channel) && !channel?.legacy && String(channel?.type ?? '') === form.watch('type');
  optionsRef.current.savedSameType = savedSameType;
  optionsRef.current.hasSavedUrl = savedSameType && Boolean(channel?.maskedTarget);

  const resetTypeFields = () => {
    form.reset({
      ...channelFormDefaults(null),
      type: form.getValues('type'),
      name: form.getValues('name'),
      events: form.getValues('events'),
      enabled: form.getValues('enabled'),
    });
  };
  return { form, resetTypeFields };
}

function applyServerErrors(error: unknown, form: ReturnType<typeof useChannelForm>['form']) {
  const messages = apiErrorMessages(error);
  let mapped = false;
  if (error instanceof ApiError) {
    for (const item of error.fieldErrors) {
      const field = channelServerField(item.path) ?? channelServerField(item.message);
      if (field) {
        form.setError(field, { message: item.message });
        mapped = true;
      }
    }
  }
  for (const message of messages) {
    const field = channelServerField(message);
    if (field) {
      form.setError(field, { message });
      mapped = true;
    }
  }
  return mapped ? '' : (messages[0] ?? errorMessage(error));
}

interface SaveProps {
  form: ReturnType<typeof useChannelForm>['form'];
  channel: NotificationChannelView | null;
  clear: ClearFlags;
  onSaved: () => void;
  setSaving: (value: boolean) => void;
  setNote: (note: ChannelDialogNote) => void;
}

export function useSaveChannel({ form, channel, clear, onSaved, setSaving, setNote }: SaveProps) {
  const queryClient = useQueryClient();
  return form.handleSubmit(async (values) => {
    setSaving(true);
    setNote(null);
    try {
      const payload = buildChannelPayload(values, clear);
      if (channel) await api.updateNotificationChannel(channel.id, payload);
      else await api.createNotificationChannel(payload);
      await queryClient.invalidateQueries({ queryKey: queryKeys.notificationChannels });
      toast.success(channel ? '通知渠道保存成功' : '通知渠道已创建');
      onSaved();
    } catch (error) {
      const text = applyServerErrors(error, form);
      if (text) setNote({ tone: 'error', text });
    } finally {
      setSaving(false);
    }
  });
}

export function useDraftTestChannel(
  form: ReturnType<typeof useChannelForm>['form'],
  channel: NotificationChannelView | null,
  setTesting: (value: boolean) => void,
  setNote: (note: ChannelDialogNote) => void,
) {
  const runDraftTest = async () => {
    const valid = await form.trigger();
    if (!valid) {
      setNote({ tone: 'error', text: '请先补全必填字段再发送测试' });
      return;
    }
    setTesting(true);
    setNote(null);
    try {
      const payload = buildChannelPayload(form.getValues(), EMPTY_CLEAR_FLAGS);
      // 草稿测试不落库，但服务端需要 id 作为审计目标；保存/创建路径不带 id。
      if (channel?.id !== undefined) payload.id = channel.id;
      const result = readTestResult(await api.testNotificationDraft(payload));
      setNote({
        tone: result.ok ? 'success' : 'error',
        text: result.hint ? `${result.message} ${result.hint}` : result.message,
      });
    } catch (error) {
      setNote({ tone: 'error', text: errorMessage(error) });
    } finally {
      setTesting(false);
    }
  };
  return runDraftTest;
}
