import { useState } from 'react';
import { errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast';
import type { B4MaintenanceWindowView, B4StatusEventView } from '@/lib/contracts/generated';
import type { useStatusEventsData } from './status-events-hooks';
import type { ConfirmState, View } from './status-events-dialog-model';

export function useDialogViewState(onClose: () => void) {
  const [view, setView] = useState<View>({ kind: 'list' });
  const [tab, setTab] = useState('events');
  const [page, setPage] = useState(1);
  const [saving, setSaving] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [confirmSaving, setConfirmSaving] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const close = () => {
    if (saving) return;
    setView({ kind: 'list' });
    setServerError(null);
    onClose();
  };
  const toList = () => {
    setServerError(null);
    setView({ kind: 'list' });
  };
  return {
    view,
    setView,
    tab,
    setTab,
    page,
    setPage,
    saving,
    setSaving,
    serverError,
    setServerError,
    confirm,
    setConfirm,
    confirmSaving,
    setConfirmSaving,
    confirmError,
    setConfirmError,
    close,
    toList,
  };
}

type Setter<T> = (value: T) => void;

async function run(
  action: () => Promise<void>,
  message: string,
  setSaving: Setter<boolean>,
  setError: Setter<string | null>,
) {
  setSaving(true);
  setError(null);
  try {
    await action();
    toast.success(message);
    return true;
  } catch (error) {
    setError(errorMessage(error));
    return false;
  } finally {
    setSaving(false);
  }
}

export function useDialogMutations(data: ReturnType<typeof useStatusEventsData>) {
  return {
    saveEvent: (
      event: B4StatusEventView | undefined,
      input: Record<string, unknown>,
      setSaving: Setter<boolean>,
      setError: Setter<string | null>,
    ) =>
      run(
        () => (event ? data.updateEvent(event.id, input) : data.createEvent(input)),
        '保存成功',
        setSaving,
        setError,
      ),
    progressEvent: (
      event: B4StatusEventView,
      input: Record<string, unknown>,
      setSaving: Setter<boolean>,
      setError: Setter<string | null>,
    ) =>
      run(
        () => data.progressEvent(event.id, input),
        input.status === 'resolved' ? '事件结束' : '更新成功',
        setSaving,
        setError,
      ),
    saveWindow: (
      window: B4MaintenanceWindowView | undefined,
      input: Record<string, unknown>,
      setSaving: Setter<boolean>,
      setError: Setter<string | null>,
    ) =>
      run(
        () => (window ? data.updateWindow(window.id, input) : data.createWindow(input)),
        '保存成功',
        setSaving,
        setError,
      ),
  };
}

export async function runConfirm(
  confirm: ConfirmState,
  data: ReturnType<typeof useStatusEventsData>,
) {
  if (confirm.kind === 'delete-event') {
    await data.deleteEvent(confirm.event.id, confirm.event.title);
    toast.success('事件删除完成');
    return;
  }
  if (confirm.kind === 'end-event') {
    await data.progressEvent(confirm.event.id, { status: 'resolved' });
    toast.success('事件结束');
    return;
  }
  if (confirm.kind === 'end-window') {
    await data.endWindow(confirm.window.id, confirm.window.title);
    toast.success('维护结束');
    return;
  }
  await data.deleteWindow(confirm.window.id, confirm.window.title);
  toast.success('维护窗口删除完成');
}
