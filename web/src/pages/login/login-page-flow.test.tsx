import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/errors';
import { saveReturnHash } from '@/lib/return-hash';

const mocks = vi.hoisted(() => ({
  api: {
    me: vi.fn(),
    setup: vi.fn(),
    login: vi.fn(),
    loginTwoFactor: vi.fn(),
  },
  toast: { info: vi.fn(), success: vi.fn(), error: vi.fn(), warn: vi.fn() },
}));

vi.mock('@/lib/api', () => ({ api: mocks.api }));
vi.mock('@/lib/toast', () => ({ toast: mocks.toast }));

import LoginPage from './login-page';

function newClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

function renderLogin(client = newClient()) {
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/login']}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/r/7" element={<p>target-page</p>} />
          <Route path="*" element={<p>fallback-page</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function mePayload(overrides: Record<string, unknown> = {}) {
  return {
    data: {
      authenticated: false,
      initialized: true,
      username: null,
      csrfToken: 'csrf-test',
      icpNumber: '渝ICP备00000000号-1',
      policeNumber: '渝公网安备00000000000000',
      version: '0.0.0-test',
      ...overrides,
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  localStorage.clear();
});

describe('F8 初始化 409 自动切换', () => {
  it('初始化 409：toast+notice、失效重取 me 后自动切登录并保留提示', async () => {
    mocks.api.me
      .mockResolvedValueOnce(mePayload({ initialized: false }))
      .mockResolvedValue(mePayload({ initialized: true }));
    mocks.api.setup.mockRejectedValue(
      new ApiError({
        message: 'already_initialized: fixture-admin exists',
        status: 409,
        code: 'already_initialized',
      }),
    );
    const user = userEvent.setup();
    renderLogin();

    expect(await screen.findByRole('heading', { name: '初始化管理员' })).toBeInTheDocument();
    await user.type(screen.getByLabelText('管理员账号'), 'fixture-admin');
    await user.type(screen.getByLabelText('密码'), 'fixture-password');
    await user.type(screen.getByLabelText('确认密码'), 'fixture-password');
    await user.click(screen.getByRole('button', { name: '初始化并进入' }));

    await waitFor(() => expect(mocks.toast.info).toHaveBeenCalledWith('检测到管理员账号，请登录'));
    expect(await screen.findByRole('heading', { name: '登录' })).toBeInTheDocument();
    expect(mocks.api.me).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('status')).toHaveTextContent('管理员账号存在，请直接登录');
    expect(screen.getByRole('status').textContent).not.toContain('fixture-admin');
    expect(screen.queryByText('已有管理员？返回登录')).toBeNull();
    expect(screen.queryByText('首次部署？初始化管理员')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByLabelText('账号')).toBeInTheDocument();
  });
});

describe('F9 MFA 失败焦点与错误关联', () => {
  it('MFA 失败：错误关联并保留输入，聚焦全选同一 #login-mfa-code', async () => {
    mocks.api.me.mockResolvedValue(mePayload());
    mocks.api.login.mockResolvedValue({ data: { mfaRequired: true, challenge: 'challenge-1' } });
    mocks.api.loginTwoFactor.mockRejectedValue(
      new ApiError({ message: '验证码或恢复码不正确', status: 400, code: 'invalid_code' }),
    );
    const consoleSpies = (['log', 'error', 'warn'] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => {}),
    );
    const user = userEvent.setup();
    renderLogin();

    expect(await screen.findByRole('heading', { name: '登录' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^登录$/ }));
    expect(await screen.findByRole('heading', { name: '两步验证' })).toBeInTheDocument();
    const input = screen.getByLabelText('验证码') as HTMLInputElement;
    await user.type(input, 'ABCD-EFGH-IJKL-MNOP');
    await user.click(screen.getByRole('button', { name: '验证并登录' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('验证码或恢复码不正确');
    expect(alert).toHaveAttribute('id', 'login-mfa-code-error');
    expect(input).toHaveAttribute('id', 'login-mfa-code');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAttribute('aria-describedby', 'login-mfa-code-error');
    expect(input).toHaveValue('ABCD-EFGH-IJKL-MNOP');
    expect(document.activeElement).toBe(input);
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe('ABCD-EFGH-IJKL-MNOP'.length);
    for (const spy of consoleSpies) {
      expect(JSON.stringify(spy.mock.calls)).not.toContain('ABCD-EFGH');
    }
    expect(sessionStorage.length).toBe(0);
    expect(localStorage.length).toBe(0);
  });
});

describe('F9 登录失败与成功跳转', () => {
  it('登录失败：显示错误并聚焦全选 #login-password', async () => {
    mocks.api.me.mockResolvedValue(mePayload());
    mocks.api.login.mockRejectedValue(
      new ApiError({ message: '账号或密码不正确', status: 401, code: 'invalid_credentials' }),
    );
    const user = userEvent.setup();
    renderLogin();

    expect(await screen.findByRole('heading', { name: '登录' })).toBeInTheDocument();
    const password = screen.getByLabelText('密码') as HTMLInputElement;
    await user.click(screen.getByRole('button', { name: /^登录$/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('账号或密码不正确');
    expect(document.activeElement).toBe(password);
    expect(password.selectionStart).toBe(0);
    expect(password.selectionEnd).toBe(password.value.length);
  });

  it('登录成功按安全返回地址跳转并清理返回记录', async () => {
    mocks.api.me.mockResolvedValue(mePayload());
    mocks.api.login.mockResolvedValue({ data: {} });
    saveReturnHash('#/r/7?token=secret');
    const user = userEvent.setup();
    renderLogin();

    expect(await screen.findByRole('heading', { name: '登录' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^登录$/ }));
    expect(await screen.findByText('target-page')).toBeInTheDocument();
    expect(sessionStorage.getItem('subdeck:return-hash')).toBeNull();
  });
});
