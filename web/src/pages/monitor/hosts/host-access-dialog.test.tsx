import { beforeEach, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HostAccessDialog } from './host-access-dialog';
import { makeHost } from './hosts-test-fixtures';

const apiMocks = vi.hoisted(() => ({
  hostToken: vi.fn(),
  hostInstallCommand: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

const FULL_TOKEN = `hk_${'A'.repeat(32)}`;
const ROOT_COMMAND = `printf '%s' '${FULL_TOKEN}' | sh install.sh`;
const SUDO_COMMAND = `printf '%s' '${FULL_TOKEN}' | sudo sh install.sh`;
const UNINSTALL_COMMAND = `sh install.sh --uninstall`;

function mockClipboard(writeText: ReturnType<typeof vi.fn>) {
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });
}

function renderDialog() {
  apiMocks.hostToken.mockResolvedValue({ token: FULL_TOKEN });
  apiMocks.hostInstallCommand.mockResolvedValue({
    root: ROOT_COMMAND,
    sudo: SUDO_COMMAND,
    uninstall: UNINSTALL_COMMAND,
    version: '0.1.0',
  });
  return render(
    <HostAccessDialog
      host={makeHost()}
      open
      onOpenChange={() => undefined}
      onClose={() => undefined}
    />,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

it('默认脱敏且不请求完整 token/命令', () => {
  renderDialog();
  expect(screen.getByTestId('host-token-masked')).toHaveTextContent('hk_••••1a2b');
  expect(apiMocks.hostToken).not.toHaveBeenCalled();
  expect(apiMocks.hostInstallCommand).not.toHaveBeenCalled();
  expect(screen.getByTestId('host-command-install-root')).not.toHaveTextContent(FULL_TOKEN);
});

it('查看 token 后隐藏即清除', async () => {
  const user = userEvent.setup();
  renderDialog();
  await user.click(screen.getByRole('button', { name: '查看 token' }));
  const input = await screen.findByTestId('host-token-value');
  expect(input).toHaveValue(FULL_TOKEN);
  await user.click(screen.getByRole('button', { name: '隐藏 token' }));
  expect(screen.queryByTestId('host-token-value')).not.toBeInTheDocument();
});

it('非 HTTPS：复制安装命令先二次确认，取消不读取命令', async () => {
  const user = userEvent.setup();
  const writeText = vi.fn().mockResolvedValue(undefined);
  mockClipboard(writeText);
  renderDialog();
  expect(screen.getByTestId('host-http-warning')).toBeInTheDocument();

  await user.click(screen.getByRole('button', { name: '复制安装命令（root）' }));
  expect(screen.getByTestId('dialog-host-http-confirm')).toBeInTheDocument();
  expect(apiMocks.hostInstallCommand).not.toHaveBeenCalled();

  await user.click(screen.getByRole('button', { name: '取消' }));
  expect(apiMocks.hostInstallCommand).not.toHaveBeenCalled();

  await user.click(screen.getByRole('button', { name: '复制安装命令（root）' }));
  await user.click(screen.getByRole('button', { name: '仍要复制' }));
  await waitFor(() =>
    expect(apiMocks.hostInstallCommand).toHaveBeenCalledWith(1, 'http://localhost:3000'),
  );
  expect(writeText).toHaveBeenCalledWith(ROOT_COMMAND);
  await waitFor(() =>
    expect(screen.getByTestId('host-command-install-root')).toHaveTextContent('hk_••••1a2b'),
  );
  expect(screen.getByTestId('host-command-install-root')).not.toHaveTextContent(FULL_TOKEN);
});

it('复制 token 前二次确认，确认后复制完整值', async () => {
  const user = userEvent.setup();
  const writeText = vi.fn().mockResolvedValue(undefined);
  mockClipboard(writeText);
  renderDialog();
  await user.click(screen.getByRole('button', { name: '复制 token' }));
  expect(apiMocks.hostToken).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: '仍要复制' }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(FULL_TOKEN));
});

it('卸载命令不需要确认且不含 token', async () => {
  const user = userEvent.setup();
  const writeText = vi.fn().mockResolvedValue(undefined);
  mockClipboard(writeText);
  renderDialog();
  await user.click(screen.getByRole('button', { name: '复制卸载命令' }));
  expect(screen.queryByTestId('dialog-host-http-confirm')).not.toBeInTheDocument();
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(UNINSTALL_COMMAND));
  expect(screen.getByTestId('host-command-uninstall')).not.toHaveTextContent(FULL_TOKEN);
});

it('剪贴板被拒时展开手动面板并提示复制失败', async () => {
  const user = userEvent.setup();
  const writeText = vi.fn().mockRejectedValue(new Error('denied'));
  mockClipboard(writeText);
  renderDialog();
  await user.click(screen.getByRole('button', { name: '复制安装命令（root）' }));
  await user.click(screen.getByRole('button', { name: '仍要复制' }));
  expect(await screen.findByText('复制失败，请手动复制')).toHaveAttribute('role', 'alert');
  expect(screen.getByLabelText('安装命令（root 直接执行）手动复制内容')).toHaveValue(ROOT_COMMAND);
});
