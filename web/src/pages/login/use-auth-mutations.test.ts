import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/errors';
import { queryKeys } from '@/lib/query-keys';
import { saveReturnHash } from '@/lib/return-hash';

const mocks = vi.hoisted(() => ({
  login: vi.fn(),
  setup: vi.fn(),
  loginTwoFactor: vi.fn(),
  toast: { info: vi.fn(), success: vi.fn(), error: vi.fn(), warn: vi.fn() },
}));

vi.mock('@/lib/api', () => ({
  api: {
    login: mocks.login,
    setup: mocks.setup,
    loginTwoFactor: mocks.loginTwoFactor,
  },
}));

vi.mock('@/lib/toast', () => ({ toast: mocks.toast }));

import { toPath, useAuthMutations } from './use-auth-mutations';

let passwordInput: HTMLInputElement;
let mfaInput: HTMLInputElement;

function setup() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const navigate = vi.fn();
  const setFormError = vi.fn();
  const setNotice = vi.fn();
  const view = renderHook(
    () => useAuthMutations({ navigate, queryClient, setFormError, setNotice }),
    {
      wrapper: ({ children }: { children: ReactNode }) =>
        createElement(QueryClientProvider, { client: queryClient }, children),
    },
  );
  return { queryClient, navigate, setFormError, setNotice, ...view };
}

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  localStorage.clear();
  passwordInput = document.createElement('input');
  passwordInput.id = 'login-password';
  passwordInput.type = 'password';
  document.body.appendChild(passwordInput);
  mfaInput = document.createElement('input');
  mfaInput.id = 'login-mfa-code';
  mfaInput.type = 'text';
  document.body.appendChild(mfaInput);
});

afterEach(() => {
  passwordInput.remove();
  mfaInput.remove();
});

describe('toPath 安全返回地址', () => {
  it('只保留同源 hash 内部路径，拒绝登录页/协议相对/反斜杠', () => {
    expect(toPath('#/r/7')).toBe('/r/7');
    expect(toPath('#/login')).toBe('/');
    expect(toPath('#/login?next=/r/1')).toBe('/');
    expect(toPath('https://example.com/?token=secret')).toBe('/');
    expect(toPath(null)).toBe('/');
    expect(toPath('')).toBe('/');
    expect(toPath('#//evil.example')).toBe('/');
    expect(toPath('#/\\evil.example')).toBe('/');
    expect(toPath('#/r/7\\x')).toBe('/');
  });
});

describe('登录失败处理', () => {
  it('登录失败：使用 ApiError 文案并聚焦/选中 #login-password', async () => {
    mocks.login.mockRejectedValue(
      new ApiError({ message: '账号或密码不正确', status: 401, code: 'invalid_credentials' }),
    );
    const { result, setFormError } = setup();
    passwordInput.value = 'admin-secret';

    await act(async () => {
      result.current.loginMutation.mutate({ username: 'admin', password: 'admin-secret' });
    });
    await waitFor(() => expect(setFormError).toHaveBeenCalledWith('账号或密码不正确'));
    expect(document.activeElement).toBe(passwordInput);
    expect(passwordInput.selectionStart).toBe(0);
    expect(passwordInput.selectionEnd).toBe('admin-secret'.length);
  });

  it('登录失败：非 ApiError 使用固定兜底文案', async () => {
    mocks.login.mockRejectedValue(new Error('boom-secret'));
    const { result, setFormError } = setup();

    await act(async () => {
      result.current.loginMutation.mutate({ username: 'admin', password: 'x' });
    });
    await waitFor(() => expect(setFormError).toHaveBeenCalledWith('登录失败，请稍后重试'));
    expect(JSON.stringify(setFormError.mock.calls)).not.toContain('boom-secret');
  });
});

describe('MFA 失败处理', () => {
  it('MFA 失败：保留输入，聚焦并全选同一个 #login-mfa-code', async () => {
    mocks.login.mockResolvedValue({ data: { mfaRequired: true, challenge: 'challenge-1' } });
    mocks.loginTwoFactor.mockRejectedValue(
      new ApiError({ message: '验证码或恢复码不正确', status: 400, code: 'invalid_code' }),
    );
    const { result, setFormError } = setup();
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem');

    await act(async () => {
      result.current.loginMutation.mutate({ username: 'admin', password: 'pw' });
    });
    await waitFor(() => expect(result.current.mfaChallenge).toBe('challenge-1'));

    mfaInput.value = 'ABCD-EFGH-IJKL-MNOP';
    await act(async () => {
      result.current.mfaMutation.mutate({
        challenge: 'challenge-1',
        code: 'ABCD-EFGH-IJKL-MNOP',
      });
    });
    await waitFor(() => expect(setFormError).toHaveBeenCalledWith('验证码或恢复码不正确'));
    expect(document.activeElement).toBe(mfaInput);
    expect(mfaInput.value).toBe('ABCD-EFGH-IJKL-MNOP');
    expect(mfaInput.selectionStart).toBe(0);
    expect(mfaInput.selectionEnd).toBe('ABCD-EFGH-IJKL-MNOP'.length);
    expect(setItemSpy).not.toHaveBeenCalled();
    expect(sessionStorage.length).toBe(0);
    expect(localStorage.length).toBe(0);
  });

  it('MFA 失败：非 ApiError 使用固定兜底文案', async () => {
    mocks.loginTwoFactor.mockRejectedValue(new Error('boom-mfa'));
    const { result, setFormError } = setup();

    await act(async () => {
      result.current.mfaMutation.mutate({ challenge: 'challenge-1', code: '123456' });
    });
    await waitFor(() => expect(setFormError).toHaveBeenCalledWith('验证失败，请稍后重试'));
    expect(JSON.stringify(setFormError.mock.calls)).not.toContain('boom-mfa');
  });
});

describe('clearMfa', () => {
  it('clearMfa 清除挑战与错误', async () => {
    mocks.login.mockResolvedValue({ data: { mfaRequired: true, challenge: 'challenge-1' } });
    const { result, setFormError } = setup();
    await act(async () => {
      result.current.loginMutation.mutate({ username: 'admin', password: 'pw' });
    });
    await waitFor(() => expect(result.current.mfaChallenge).toBe('challenge-1'));

    act(() => result.current.clearMfa());
    expect(result.current.mfaChallenge).toBeNull();
    expect(setFormError).toHaveBeenLastCalledWith(null);
  });
});

describe('登录/初始化成功 finish', () => {
  it('登录成功：清理 me 查询、消耗返回地址并跳转', async () => {
    saveReturnHash('#/r/7?token=secret');
    mocks.login.mockResolvedValue({ data: {} });
    const { result, queryClient, navigate } = setup();
    queryClient.setQueryData(queryKeys.me, { data: { initialized: true } });
    const removeSpy = vi.spyOn(queryClient, 'removeQueries');
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem');

    await act(async () => {
      result.current.loginMutation.mutate({ username: 'admin', password: 'secret' });
    });
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/r/7', { replace: true }));
    expect(removeSpy).toHaveBeenCalledWith({ queryKey: queryKeys.me });
    expect(queryClient.getQueryData(queryKeys.me)).toBeUndefined();
    expect(sessionStorage.getItem('subdeck:return-hash')).toBeNull();
    expect(setItemSpy).not.toHaveBeenCalled();
    expect(sessionStorage.length).toBe(0);
    expect(localStorage.length).toBe(0);
  });

  it('初始化成功：清理 me 并跳转返回地址', async () => {
    saveReturnHash('#/r/9');
    mocks.setup.mockResolvedValue({ data: { user: { username: 'admin' } } });
    const { result, queryClient, navigate } = setup();
    queryClient.setQueryData(queryKeys.me, { data: { initialized: false } });

    await act(async () => {
      result.current.setupMutation.mutate({
        username: 'admin',
        password: 'secret1',
        confirmPassword: 'secret1',
      });
    });
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/r/9', { replace: true }));
    expect(queryClient.getQueryData(queryKeys.me)).toBeUndefined();
    expect(sessionStorage.getItem('subdeck:return-hash')).toBeNull();
  });
});

describe('MFA 成功 finish', () => {
  it('MFA 成功：跳转并清理 me 查询', async () => {
    saveReturnHash('#/dashboard');
    mocks.loginTwoFactor.mockResolvedValue({ data: { user: { username: 'admin' } } });
    const { result, queryClient, navigate } = setup();
    queryClient.setQueryData(queryKeys.me, { data: { initialized: true } });

    await act(async () => {
      result.current.mfaMutation.mutate({ challenge: 'challenge-1', code: '123456' });
    });
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/dashboard', { replace: true }));
    expect(queryClient.getQueryData(queryKeys.me)).toBeUndefined();
  });
});

describe('初始化 409', () => {
  it('初始化 409：固定提示并失效 me，不泄漏用户名/内部细节', async () => {
    mocks.setup.mockRejectedValue(
      new ApiError({
        message: 'already_initialized: admin exists',
        status: 409,
        code: 'already_initialized',
      }),
    );
    const { result, queryClient, navigate, setFormError, setNotice } = setup();
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    await act(async () => {
      result.current.setupMutation.mutate({
        username: 'admin',
        password: 'secret1',
        confirmPassword: 'secret1',
      });
    });
    await waitFor(() => expect(mocks.toast.info).toHaveBeenCalledWith('检测到管理员账号，请登录'));
    expect(mocks.toast.info).toHaveBeenCalledTimes(1);
    expect(setNotice).toHaveBeenCalledWith('管理员账号存在，请直接登录');
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: queryKeys.me });
    expect(navigate).not.toHaveBeenCalled();
    expect(setFormError.mock.calls.every(([message]) => message === null)).toBe(true);
    expect(JSON.stringify(mocks.toast.info.mock.calls)).not.toContain('admin');
    expect(JSON.stringify(setNotice.mock.calls)).not.toContain('admin');
    expect(JSON.stringify(setFormError.mock.calls)).not.toContain('already_initialized');
  });
});

describe('初始化其他失败', () => {
  it('初始化非 409 失败：显示 ApiError 文案且不弹提示', async () => {
    mocks.setup.mockRejectedValue(
      new ApiError({ message: '账号至少 3 个字符', status: 422, code: 'validation_error' }),
    );
    const { result, queryClient, setFormError, setNotice } = setup();
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    await act(async () => {
      result.current.setupMutation.mutate({
        username: 'ab',
        password: 'secret1',
        confirmPassword: 'secret1',
      });
    });
    await waitFor(() => expect(setFormError).toHaveBeenCalledWith('账号至少 3 个字符'));
    expect(mocks.toast.info).not.toHaveBeenCalled();
    expect(setNotice).not.toHaveBeenCalled();
    expect(invalidateSpy).not.toHaveBeenCalled();
  });

  it('初始化非 409 非 ApiError：固定兜底文案', async () => {
    mocks.setup.mockRejectedValue(new Error('boom-setup'));
    const { result, setFormError } = setup();

    await act(async () => {
      result.current.setupMutation.mutate({
        username: 'admin',
        password: 'secret1',
        confirmPassword: 'secret1',
      });
    });
    await waitFor(() => expect(setFormError).toHaveBeenCalledWith('初始化失败，请稍后重试'));
  });
});
