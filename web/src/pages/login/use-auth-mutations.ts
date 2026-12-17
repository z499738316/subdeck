import { useMutation, type QueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { NavigateFunction } from 'react-router-dom';
import { api } from '@/lib/api';
import { ApiError } from '@/lib/errors';
import { queryKeys } from '@/lib/query-keys';
import { takeReturnHash } from '@/lib/return-hash';
import { toast } from '@/lib/toast';
import type { LoginValues, SetupValues } from './login-schemas';

export function toPath(hash: string | null): string {
  if (!hash || !hash.startsWith('#/') || hash.startsWith('#/login')) return '/';
  const path = hash.slice(1);
  if (path.startsWith('//') || path.includes('\\')) return '/';
  return path;
}

function focusAndSelect(id: string): void {
  const input = document.getElementById(id);
  if (input instanceof HTMLInputElement) {
    input.focus();
    input.select();
  }
}

function useMfaLogin({
  finish,
  setFormError,
}: {
  finish: () => void;
  setFormError: (message: string | null) => void;
}) {
  const [mfaChallenge, setMfaChallenge] = useState<string | null>(null);
  const loginMutation = useMutation({
    mutationFn: (values: LoginValues) => api.login(values.username, values.password),
    onSuccess: (payload) => {
      const data = payload?.data;
      if (data?.mfaRequired && data.challenge) {
        setFormError(null);
        setMfaChallenge(data.challenge);
        return;
      }
      finish();
    },
    onError: (error) => {
      setFormError(error instanceof ApiError ? error.message : '登录失败，请稍后重试');
      focusAndSelect('login-password');
    },
  });
  const mfaMutation = useMutation({
    mutationFn: (values: { challenge: string; code: string }) =>
      api.loginTwoFactor(values.challenge, values.code),
    onSuccess: finish,
    onError: (error) => {
      setFormError(error instanceof ApiError ? error.message : '验证失败，请稍后重试');
      focusAndSelect('login-mfa-code');
    },
  });
  return {
    loginMutation,
    mfaMutation,
    mfaChallenge,
    clearMfa: () => {
      setFormError(null);
      setMfaChallenge(null);
    },
  };
}

export function useAuthMutations({
  navigate,
  queryClient,
  setFormError,
  setNotice,
}: {
  navigate: NavigateFunction;
  queryClient: QueryClient;
  setFormError: (message: string | null) => void;
  setNotice: (message: string | null) => void;
}) {
  /*
   * 登录成功后不再把 AuthMe 写回缓存：登录页自身会根据 authenticated 渲染
   * <Navigate>，与这里的目标路由竞争，可能把返回地址覆盖成 `/`。
   * 清掉 me 查询并跳到目标路由，由 AuthGate 重新读取会话。
   */
  const finish = () => {
    const target = toPath(takeReturnHash());
    queryClient.removeQueries({ queryKey: queryKeys.me });
    navigate(target, { replace: true });
  };

  const { loginMutation, mfaMutation, mfaChallenge, clearMfa } = useMfaLogin({
    finish,
    setFormError,
  });

  const setupMutation = useMutation({
    mutationFn: (values: SetupValues) => api.setup(values.username, values.password),
    onSuccess: finish,
    onError: (error) => {
      if (error instanceof ApiError && error.status === 409) {
        setFormError(null);
        toast.info('检测到管理员账号，请登录');
        setNotice('管理员账号存在，请直接登录');
        void queryClient.invalidateQueries({ queryKey: queryKeys.me });
        return;
      }
      setFormError(error instanceof ApiError ? error.message : '初始化失败，请稍后重试');
    },
  });

  return { loginMutation, setupMutation, mfaMutation, mfaChallenge, clearMfa };
}
