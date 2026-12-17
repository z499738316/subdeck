import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/utils';
import { ApiError } from '@/lib/errors';
import { TwoFactorPanel } from './two-factor-panel';

const mocks = vi.hoisted(() => ({
  api: {
    twoFactorStatus: vi.fn(),
    setupTwoFactor: vi.fn(),
    enableTwoFactor: vi.fn(),
    disableTwoFactor: vi.fn(),
  },
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() },
  copyText: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: mocks.api }));
vi.mock('@/lib/toast', () => ({ toast: mocks.toast }));
vi.mock('@/lib/copy', () => ({ copyText: mocks.copyText }));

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
const SECRET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const OTPAUTH = 'otpauth://totp/x?secret=SECRET-URL';

type User = ReturnType<typeof userEvent.setup>;

async function openSecretSetup(user: User) {
  mocks.api.setupTwoFactor.mockResolvedValue({
    data: { secret: SECRET, otpauthUrl: OTPAUTH, account: 'admin' },
  });
  renderWithProviders(<TwoFactorPanel />);
  await user.click(await screen.findByTestId('action-setup-two-factor'));
  await screen.findByTestId('two-factor-secret');
}

async function openEnableFlow(user: User) {
  mocks.api.setupTwoFactor.mockResolvedValue({
    data: { secret: SECRET, otpauthUrl: OTPAUTH, account: 'admin' },
  });
  mocks.api.enableTwoFactor.mockResolvedValue({
    data: { enabled: true, recoveryCodes: RECOVERY_CODES },
  });
  renderWithProviders(<TwoFactorPanel />);
  await user.click(await screen.findByTestId('action-setup-two-factor'));
  await user.type(await screen.findByTestId('field-two-factor-code'), '123456');
  await user.click(screen.getByTestId('action-enable-two-factor'));
}

function stubClipboardDom() {
  const writeText = vi.fn().mockRejectedValue(new Error('denied'));
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  const exec = vi.fn(() => true);
  Object.defineProperty(document, 'execCommand', { configurable: true, value: exec });
  return { writeText, exec };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.copyText.mockResolvedValue({ ok: true });
  mocks.api.twoFactorStatus.mockResolvedValue(STATUS_OFF);
});

afterEach(() => {
  Reflect.deleteProperty(navigator, 'clipboard');
  Reflect.deleteProperty(document, 'execCommand');
});

describe('两步验证启用与恢复码展示', () => {
  it('未启用：显示启用入口；点击后展示密钥与文本键盘验证码输入', async () => {
    mocks.api.setupTwoFactor.mockResolvedValue({
      data: { secret: SECRET, otpauthUrl: OTPAUTH, account: 'admin' },
    });
    const user = userEvent.setup();
    renderWithProviders(<TwoFactorPanel />);

    expect(await screen.findByTestId('action-setup-two-factor')).toBeInTheDocument();
    expect(screen.getByText('未开启两步验证，登录只需密码。')).toBeInTheDocument();
    await user.click(screen.getByTestId('action-setup-two-factor'));
    expect(await screen.findByTestId('two-factor-secret')).toHaveTextContent(SECRET);
    const code = screen.getByTestId('field-two-factor-code');
    expect(code).toHaveAttribute('type', 'text');
    expect(code).toHaveAttribute('inputmode', 'text');
    expect(code).toHaveAttribute('maxlength', '20');
    expect(mocks.api.setupTwoFactor).toHaveBeenCalledTimes(1);
  });

  it('确认启用后展示恢复码；完成后恢复码消失', async () => {
    const user = userEvent.setup();
    await openEnableFlow(user);
    expect(await screen.findAllByTestId('two-factor-recovery-code')).toHaveLength(10);
    expect(mocks.api.enableTwoFactor).toHaveBeenCalledWith('123456');
    expect(screen.getByText(/恢复码只显示这一次/)).toBeInTheDocument();

    await user.click(screen.getByTestId('two-factor-done'));
    expect(screen.queryByTestId('two-factor-recovery')).toBeNull();
    expect(document.body.textContent).not.toContain(RECOVERY_CODES[0]);
  });
});

describe('两步验证复制成功走敏感复制', () => {
  it('复制密钥与 otpauth 链接走敏感复制并给出成功提示', async () => {
    const user = userEvent.setup();
    await openSecretSetup(user);

    await user.click(screen.getByRole('button', { name: '复制密钥' }));
    await waitFor(() => expect(mocks.copyText).toHaveBeenCalledWith(SECRET, { sensitive: true }));
    expect(mocks.toast.success).toHaveBeenCalledWith('密钥复制完成');
    expect(screen.getByRole('button', { name: '复制密钥' }).innerHTML).toContain('text-success');

    await user.click(screen.getByRole('button', { name: '复制 otpauth 链接' }));
    await waitFor(() => expect(mocks.copyText).toHaveBeenCalledWith(OTPAUTH, { sensitive: true }));
    expect(mocks.toast.success).toHaveBeenCalledWith('链接复制完成');
  });

  it('复制全部恢复码走敏感复制并给出恢复码复制完成', async () => {
    const user = userEvent.setup();
    await openEnableFlow(user);
    expect(await screen.findAllByTestId('two-factor-recovery-code')).toHaveLength(10);

    await user.click(screen.getByRole('button', { name: '复制全部' }));
    await waitFor(() =>
      expect(mocks.copyText).toHaveBeenCalledWith(RECOVERY_CODES.join('\n'), {
        sensitive: true,
      }),
    );
    expect(mocks.toast.success).toHaveBeenCalledWith('恢复码复制完成');
    expect(screen.getAllByTestId('two-factor-recovery-code')).toHaveLength(10);
  });
});

describe('两步验证复制失败不降级 DOM', () => {
  it('复制失败：固定原因 toast，不走剪贴板/DOM 兜底且不泄漏明文', async () => {
    mocks.copyText.mockResolvedValue({
      ok: false,
      reason: '复制失败，请检查浏览器剪贴板权限',
    });
    const { writeText, exec } = stubClipboardDom();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const user = userEvent.setup();
    await openSecretSetup(user);

    await user.click(screen.getByRole('button', { name: '复制密钥' }));
    await waitFor(() =>
      expect(mocks.toast.error).toHaveBeenCalledWith('复制失败，请检查浏览器剪贴板权限'),
    );
    expect(mocks.copyText).toHaveBeenCalledWith(SECRET, { sensitive: true });
    expect(mocks.toast.success).not.toHaveBeenCalled();
    expect(writeText).not.toHaveBeenCalled();
    expect(exec).not.toHaveBeenCalled();
    expect(document.querySelector('textarea')).toBeNull();
    expect(JSON.stringify(mocks.toast.error.mock.calls)).not.toContain(SECRET);
    expect(JSON.stringify(errorSpy.mock.calls)).not.toContain(SECRET);
    const button = screen.getByRole('button', { name: '复制密钥' });
    expect(button.getAttribute('title') ?? '').not.toContain(SECRET);
    expect(button.getAttribute('aria-label') ?? '').not.toContain(SECRET);
  });
});

describe('两步验证关闭流程', () => {
  it('已启用：关闭需要密码与恢复码文本输入，成功后刷新为未开启', async () => {
    mocks.api.twoFactorStatus.mockResolvedValueOnce(STATUS_ON).mockResolvedValueOnce(STATUS_OFF);
    mocks.api.disableTwoFactor.mockResolvedValue({ data: { enabled: false } });
    const user = userEvent.setup();
    renderWithProviders(<TwoFactorPanel />);

    expect(await screen.findByText(/剩余恢复码 9 个/)).toBeInTheDocument();
    await user.click(screen.getByTestId('action-open-disable-two-factor'));
    const code = screen.getByTestId('field-two-factor-disable-code');
    expect(code).toHaveAttribute('type', 'text');
    expect(code).not.toHaveAttribute('inputmode', 'numeric');
    expect(code).toHaveAttribute('maxlength', '20');
    await user.type(screen.getByTestId('field-two-factor-password'), 'admin-pass');
    await user.type(code, 'ABCD-EFGH-IJKL-MNOP');
    await user.click(screen.getByTestId('action-disable-two-factor'));

    await waitFor(() => {
      expect(mocks.api.disableTwoFactor).toHaveBeenCalledWith('admin-pass', 'ABCD-EFGH-IJKL-MNOP');
    });
    expect(await screen.findByTestId('action-setup-two-factor')).toBeInTheDocument();
  });

  it('关闭两步验证失败：错误行 role=alert 且保留表单状态', async () => {
    mocks.api.twoFactorStatus.mockResolvedValue(STATUS_ON);
    mocks.api.disableTwoFactor.mockRejectedValue(
      new ApiError({ message: '验证码或恢复码不正确', status: 400, code: 'invalid_code' }),
    );
    const user = userEvent.setup();
    renderWithProviders(<TwoFactorPanel />);

    await user.click(await screen.findByTestId('action-open-disable-two-factor'));
    await user.type(screen.getByTestId('field-two-factor-password'), 'admin-pass');
    await user.type(screen.getByTestId('field-two-factor-disable-code'), 'WRONG-CODE');
    await user.click(screen.getByTestId('action-disable-two-factor'));

    expect(await screen.findByRole('alert')).toHaveTextContent('验证码或恢复码不正确');
    expect(screen.getByTestId('field-two-factor-disable-code')).toHaveValue('WRONG-CODE');
  });
});

describe('两步验证边界状态', () => {
  it('取消启用与关闭流程会清空临时展示与错误', async () => {
    const user = userEvent.setup();
    await openSecretSetup(user);

    await user.click(screen.getByRole('button', { name: '取消' }));
    expect(screen.queryByTestId('two-factor-secret')).toBeNull();
    expect(document.body.textContent).not.toContain(SECRET);
    expect(mocks.api.setupTwoFactor).toHaveBeenCalledTimes(1);
  });

  it('缺少 secret.key 时禁用启用按钮并提示', async () => {
    mocks.api.twoFactorStatus.mockResolvedValue({
      data: { ...STATUS_OFF.data, available: false },
    });
    renderWithProviders(<TwoFactorPanel />);
    expect(await screen.findByText(/缺少 secret.key/)).toBeInTheDocument();
    expect(screen.getByTestId('action-setup-two-factor')).toBeDisabled();
  });
});
