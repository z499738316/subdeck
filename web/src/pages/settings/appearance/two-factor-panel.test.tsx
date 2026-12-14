import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/utils';
import { TwoFactorPanel } from './two-factor-panel';

const apiMocks = vi.hoisted(() => ({
  twoFactorStatus: vi.fn(),
  setupTwoFactor: vi.fn(),
  enableTwoFactor: vi.fn(),
  disableTwoFactor: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

const STATUS_OFF = {
  data: {
    available: true,
    required: false,
    enabled: false,
    configured: false,
    recoveryCodesRemaining: 0,
    pending: false,
  },
};
const RECOVERY_CODES = Array.from({ length: 10 }, (_, index) => `CODE${index}-CODE${index}`);
const STATUS_ON = {
  data: {
    available: true,
    required: true,
    enabled: true,
    configured: true,
    recoveryCodesRemaining: 9,
    pending: false,
  },
};

async function openEnableFlow(user: ReturnType<typeof userEvent.setup>) {
  apiMocks.setupTwoFactor.mockResolvedValue({
    data: { secret: 'SECRET', otpauthUrl: 'otpauth://totp/x', account: 'admin' },
  });
  apiMocks.enableTwoFactor.mockResolvedValue({
    data: { enabled: true, recoveryCodes: RECOVERY_CODES },
  });
  renderWithProviders(<TwoFactorPanel />);
  await user.click(await screen.findByTestId('action-setup-two-factor'));
  await user.type(await screen.findByTestId('field-two-factor-code'), '123456');
  await user.click(screen.getByTestId('action-enable-two-factor'));
}

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.twoFactorStatus.mockResolvedValue(STATUS_OFF);
});

describe('两步验证面板', () => {
  it('未启用：显示启用入口；点击后展示密钥与验证码输入', async () => {
    apiMocks.setupTwoFactor.mockResolvedValue({
      data: {
        secret: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567',
        otpauthUrl: 'otpauth://totp/x',
        account: 'admin',
      },
    });
    const user = userEvent.setup();
    renderWithProviders(<TwoFactorPanel />);

    expect(await screen.findByTestId('action-setup-two-factor')).toBeInTheDocument();
    expect(screen.getByText('未开启两步验证，登录只需密码。')).toBeInTheDocument();
    await user.click(screen.getByTestId('action-setup-two-factor'));
    expect(await screen.findByTestId('two-factor-secret')).toHaveTextContent(
      'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567',
    );
    expect(screen.getByTestId('field-two-factor-code')).toBeInTheDocument();
    expect(apiMocks.setupTwoFactor).toHaveBeenCalledTimes(1);
  });

  it('确认启用后展示恢复码；完成后恢复码消失', async () => {
    const user = userEvent.setup();
    await openEnableFlow(user);
    expect(await screen.findAllByTestId('two-factor-recovery-code')).toHaveLength(10);
    expect(apiMocks.enableTwoFactor).toHaveBeenCalledWith('123456');
    expect(screen.getByText(/恢复码只显示这一次/)).toBeInTheDocument();

    await user.click(screen.getByTestId('two-factor-done'));
    expect(screen.queryByTestId('two-factor-recovery')).toBeNull();
  });

  it('已启用：关闭需要密码与验证码，成功后刷新为未开启', async () => {
    apiMocks.twoFactorStatus.mockResolvedValueOnce(STATUS_ON).mockResolvedValueOnce(STATUS_OFF);
    apiMocks.disableTwoFactor.mockResolvedValue({ data: { enabled: false } });
    const user = userEvent.setup();
    renderWithProviders(<TwoFactorPanel />);

    expect(await screen.findByText(/剩余恢复码 9 个/)).toBeInTheDocument();
    await user.click(screen.getByTestId('action-open-disable-two-factor'));
    await user.type(screen.getByTestId('field-two-factor-password'), 'admin-pass');
    await user.type(screen.getByTestId('field-two-factor-disable-code'), '654321');
    await user.click(screen.getByTestId('action-disable-two-factor'));

    await waitFor(() => {
      expect(apiMocks.disableTwoFactor).toHaveBeenCalledWith('admin-pass', '654321');
    });
    expect(await screen.findByTestId('action-setup-two-factor')).toBeInTheDocument();
  });

  it('缺少 secret.key 时禁用启用按钮并提示', async () => {
    apiMocks.twoFactorStatus.mockResolvedValue({
      data: { ...STATUS_OFF.data, available: false },
    });
    renderWithProviders(<TwoFactorPanel />);
    expect(await screen.findByText(/缺少 secret.key/)).toBeInTheDocument();
    expect(screen.getByTestId('action-setup-two-factor')).toBeDisabled();
  });
});
