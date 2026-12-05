import type { QueryClient } from '@tanstack/react-query';
import { useQueryClient } from '@tanstack/react-query';
import type { UseFormReturn } from 'react-hook-form';
import { useNavigate, type NavigateFunction } from 'react-router-dom';
import { api } from '@/lib/api';
import type { MeResponse } from '@/lib/contracts/generated';
import { ApiError, errorMessage } from '@/lib/errors';
import { queryKeys } from '@/lib/query-keys';
import { toast } from '@/lib/toast';
import type { PasswordValues } from './password-model';

export type PasswordNote = { tone: 'success' | 'error'; text: string } | null;

function finishPasswordChange(queryClient: QueryClient, navigate: NavigateFunction): void {
  toast.success('密码已更新，请重新登录');
  queryClient.clear();
  navigate('/login', { replace: true });
}

function finishUsernameChange(
  queryClient: QueryClient,
  form: UseFormReturn<PasswordValues>,
  values: PasswordValues,
  setNote: (note: PasswordNote) => void,
): void {
  queryClient.setQueryData<MeResponse | undefined>(queryKeys.me, (prev) =>
    prev ? { ...prev, data: { ...prev.data, username: values.username } } : prev,
  );
  form.reset({
    username: values.username,
    currentPassword: '',
    newPassword: '',
    confirmPassword: '',
  });
  setNote({ tone: 'success', text: '管理员账号已更新' });
  toast.success('管理员账号已更新');
}

function applyFieldErrors(error: unknown, form: UseFormReturn<PasswordValues>): void {
  if (!(error instanceof ApiError)) return;
  if (error.code === 'invalid_current_password') {
    form.setError('currentPassword', {
      message: error.message || '当前密码不正确',
    });
    return;
  }
  for (const item of error.fieldErrors) {
    if (item.path in form.getValues()) {
      form.setError(item.path as keyof PasswordValues, { message: item.message });
    }
  }
}

interface Options {
  form: UseFormReturn<PasswordValues>;
  currentUsername: string;
  setSaving: (value: boolean) => void;
  setNote: (note: PasswordNote) => void;
}

export function usePasswordSubmit({ form, currentUsername, setSaving, setNote }: Options) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  return async (values: PasswordValues): Promise<void> => {
    if (!values.newPassword && values.username === currentUsername) {
      setNote({ tone: 'error', text: '账号和密码都没有变化' });
      return;
    }
    setSaving(true);
    setNote(null);
    try {
      await api.changePassword({
        username: values.username,
        currentPassword: values.currentPassword,
        newPassword: values.newPassword,
      });
      if (values.newPassword) {
        finishPasswordChange(queryClient, navigate);
        return;
      }
      finishUsernameChange(queryClient, form, values, setNote);
    } catch (error) {
      applyFieldErrors(error, form);
      setNote({ tone: 'error', text: errorMessage(error) });
    } finally {
      setSaving(false);
    }
  };
}
