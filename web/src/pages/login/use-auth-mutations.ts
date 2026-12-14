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
  return hash.slice(1);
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
      const input = document.getElementById('login-password') as HTMLInputElement | null;
      if (input) {
        input.focus();
        input.select();
      }
    },
  });
  const mfaMutation = useMutation({
    mutationFn: (values: { challenge: string; code: string }) =>
      api.loginTwoFactor(values.challenge, values.code),
    onSuccess: finish,
    onError: (error) => {
      setFormError(error instanceof ApiError ? error.message : '验证失败，请稍后重试');
      const input = document.getElementById('login-mfa-code') as HTMLInputElement | null;
      if (input) {
        input.focus();
        input.select();
      }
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
  setSetupMode,
}: {
  navigate: NavigateFunction;
  queryClient: QueryClient;
  setFormError: (message: string | null) => void;
  setNotice: (message: string | null) => void;
  setSetupMode: (mode: boolean) => void;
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
        toast.info('管理员已存在，请登录');
        setNotice('管理员已存在，请直接登录');
        setSetupMode(false);
        void queryClient.invalidateQueries({ queryKey: queryKeys.me });
        return;
      }
      setFormError(error instanceof ApiError ? error.message : '初始化失败，请稍后重试');
    },
  });

  return { loginMutation, setupMutation, mfaMutation, mfaChallenge, clearMfa };
}
