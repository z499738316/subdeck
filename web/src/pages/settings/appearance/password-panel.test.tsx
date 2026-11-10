import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/utils';
import { PasswordPanel } from './password-panel';

const apiMocks = vi.hoisted(() => ({ changePassword: vi.fn() }));
const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({ toast: toastMocks }));

async function fillPasswords(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByTestId('field-pw-current'), 'oldpass');
  await user.type(screen.getByTestId('field-pw-new'), 'newpass1');
  await user.type(screen.getByTestId('field-pw-confirm'), 'newpass1');
}

describe('管理员改密面板', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.changePassword.mockResolvedValue({ ok: true });
  });

  it('改密前必须确认所有会话失效', async () => {
    const user = userEvent.setup();
    renderWithProviders(<PasswordPanel currentUsername="admin" />);
    await fillPasswords(user);
    await user.click(screen.getByTestId('action-save-password'));

    expect(await screen.findByText('请确认所有会话将立即失效')).toBeInTheDocument();
    expect(apiMocks.changePassword).not.toHaveBeenCalled();
  });

  it('确认后提交账号、当前密码与新密码', async () => {
    const user = userEvent.setup();
    renderWithProviders(<PasswordPanel currentUsername="admin" />);
    await fillPasswords(user);
    await user.click(screen.getByTestId('field-pw-revoke-ack'));
    await user.click(screen.getByTestId('action-save-password'));

    await waitFor(() =>
      expect(apiMocks.changePassword).toHaveBeenCalledWith({
        username: 'admin',
        currentPassword: 'oldpass',
        newPassword: 'newpass1',
      }),
    );
    expect(toastMocks.success).toHaveBeenCalledWith('密码已更新，请重新登录');
  });

  it('两次新密码不一致时显示内联错误', async () => {
    const user = userEvent.setup();
    renderWithProviders(<PasswordPanel currentUsername="admin" />);
    await user.type(screen.getByTestId('field-pw-current'), 'oldpass');
    await user.type(screen.getByTestId('field-pw-new'), 'newpass1');
    await user.type(screen.getByTestId('field-pw-confirm'), 'newpass2');
    await user.click(screen.getByTestId('field-pw-revoke-ack'));
    await user.click(screen.getByTestId('action-save-password'));

    expect(await screen.findByText('两次输入的新密码不一致')).toBeInTheDocument();
    expect(apiMocks.changePassword).not.toHaveBeenCalled();
  });
});
