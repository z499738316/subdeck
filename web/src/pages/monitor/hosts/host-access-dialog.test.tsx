import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '@/lib/errors';
import { HostAccessDialog } from './host-access-dialog';
import { makeHost } from './hosts-test-fixtures';

const apiMocks = vi.hoisted(() => ({
  hostToken: vi.fn(),
  hostInstallCommand: vi.fn(),
  createHostInstallLink: vi.fn(),
  downloadHostInstallScript: vi.fn(),
  downloadHostOfflinePackage: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));
vi.mock('@/hooks/use-data', () => ({
  useMe: () => ({ data: { version: '2.8.1' } }),
}));

const FULL_TOKEN = `hk_${'A'.repeat(32)}`;
const ROOT_COMMAND = `printf '%s' '${FULL_TOKEN}' | sh install.sh`;
const SUDO_COMMAND = `printf '%s' '${FULL_TOKEN}' | sudo sh install.sh`;
const UNINSTALL_COMMAND = `sh install.sh --uninstall`;
const LINK_ID = `i${'B'.repeat(31)}`;
const SHORT_URL = `https://panel.example.com/deck/i/${LINK_ID}`;
const SHORT_JUDGE =
  'if [ "$(id -u)" = "0" ]; then sh; elif command -v sudo >/dev/null 2>&1; then sudo sh; else echo "需要 root 或 sudo 权限；如短链接已使用，请重新复制" >&2; exit 1; fi';
const SHORT_SUDO = `curl -fsSL '${SHORT_URL}' | sudo sh`;
const SHORT_ROOT = `curl -fsSL '${SHORT_URL}' | sh`;
const SHORT_COMPAT = `curl -fsSL '${SHORT_URL}' | sh -c '${SHORT_JUDGE}'`;

const originalLocation = window.location;

function mockClipboard(writeText: ReturnType<typeof vi.fn>) {
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });
}

function setLocation(https: boolean) {
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: https
      ? {
          origin: 'https://panel.example.com',
          pathname: '/deck/monitor/hosts',
          protocol: 'https:',
        }
      : originalLocation,
  });
}

function makeLink(overrides: Record<string, unknown> = {}) {
  return {
    url: SHORT_URL,
    expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
    sudo: SHORT_SUDO,
    root: SHORT_ROOT,
    compat: SHORT_COMPAT,
    version: '2.8.1',
    ...overrides,
  };
}

function renderDialog(latestVersion = '', host = makeHost(), onRotate = vi.fn()) {
  apiMocks.hostToken.mockResolvedValue({ token: FULL_TOKEN });
  apiMocks.hostInstallCommand.mockResolvedValue({
    root: ROOT_COMMAND,
    sudo: SUDO_COMMAND,
    uninstall: UNINSTALL_COMMAND,
    version: '0.1.0',
  });
  return render(
    <HostAccessDialog
      host={host}
      latestVersion={latestVersion}
      open
      onOpenChange={() => undefined}
      onClose={() => undefined}
      onRotate={onRotate}
    />,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  setLocation(false);
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: vi.fn(() => 'blob:subdeck'),
  });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

it('默认脱敏且不请求完整 token/命令，高级默认收起', () => {
  renderDialog();
  expect(screen.getByTestId('host-token-masked')).toHaveTextContent('hk_••••1a2b');
  expect(apiMocks.hostToken).not.toHaveBeenCalled();
  expect(apiMocks.hostInstallCommand).not.toHaveBeenCalled();
  expect(screen.getByTestId('host-advanced')).toHaveAttribute('aria-expanded', 'false');
  expect(screen.getByTestId('host-advanced-content')).not.toBeVisible();
  expect(screen.queryByTestId('host-install-troubleshoot')).toBeNull();
});

it('非 HTTPS：三个新入口禁用并显示原因，长命令仍需二次确认', async () => {
  const user = userEvent.setup();
  renderDialog();
  expect(screen.getByTestId('host-quick-access')).toBeInTheDocument();
  for (const testId of ['host-short-action', 'host-script-action', 'host-bundle-action']) {
    const button = screen.getByTestId(testId);
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('data-disabled-reason', 'https');
  }
  expect(screen.getByTestId('host-quick-http-note')).toBeInTheDocument();
  await user.click(screen.getByTestId('host-advanced'));
  await user.click(screen.getByRole('button', { name: '复制安装命令（root）' }));
  expect(screen.getByTestId('dialog-host-http-confirm')).toBeInTheDocument();
  expect(apiMocks.hostInstallCommand).not.toHaveBeenCalled();
});

it('查看 token 后隐藏即清除；值为只读文本块而非输入框', async () => {
  const user = userEvent.setup();
  renderDialog();
  await user.click(screen.getByRole('button', { name: '查看 token' }));
  const value = await screen.findByTestId('host-token-value');
  expect(value.tagName).not.toBe('INPUT');
  expect(value).toHaveTextContent(FULL_TOKEN);
  expect(value).toHaveAttribute('aria-readonly', 'true');
  expect(value).toHaveAttribute('tabindex', '0');
  await user.click(screen.getByRole('button', { name: '隐藏 token' }));
  expect(screen.queryByTestId('host-token-value')).not.toBeInTheDocument();
});

it('HTTPS：生成短命令、展示有效期与 root/sudo 两版 POSIX sh 命令', async () => {
  const user = userEvent.setup();
  const writeText = vi.fn().mockResolvedValue(undefined);
  mockClipboard(writeText);
  setLocation(true);
  apiMocks.createHostInstallLink.mockResolvedValue(makeLink());
  renderDialog();
  await user.click(screen.getByTestId('host-short-action'));
  expect(apiMocks.createHostInstallLink).toHaveBeenCalledWith(1, 'https://panel.example.com/deck');
  const panel = await screen.findByTestId('host-short-panel');
  expect(panel).toHaveAttribute('data-state', 'ready');
  expect(screen.getByTestId('host-short-validity')).toHaveTextContent(
    '30 分钟内有效 · 仅可使用一次',
  );
  expect(screen.getByTestId('host-command-short-sudo')).toHaveTextContent(SHORT_URL);
  expect(screen.getByTestId('host-command-short-sudo')).toHaveTextContent('| sudo sh');
  expect(screen.getByTestId('host-command-short-root')).toHaveTextContent(SHORT_ROOT);
  expect(screen.getByTestId('host-command-short-root')).toHaveTextContent('| sh');
  expect(screen.getByTestId('host-command-short-root')).not.toHaveTextContent('bash');
  expect(screen.queryByTestId('host-command-short-compat')).not.toBeInTheDocument();
  expect(screen.getByTestId('host-short-compat-note')).toHaveTextContent('root 直接执行');
  expect(screen.getByTestId('host-short-compat-note')).toHaveTextContent('非 root 有 sudo');
  expect(screen.getByTestId('host-short-version-note')).toHaveTextContent('OpenWrt');
  expect(screen.getByTestId('host-short-version-note')).toHaveTextContent('sudo 版');
  expect(document.querySelector(`a[href="${SHORT_URL}"]`)).toBeNull();
  expect(JSON.stringify({ ...localStorage })).not.toContain(SHORT_URL);
  expect(JSON.stringify({ ...sessionStorage })).not.toContain(SHORT_URL);
  expect(JSON.stringify({ ...localStorage })).not.toContain(FULL_TOKEN);
  expect(JSON.stringify({ ...sessionStorage })).not.toContain(FULL_TOKEN);
  await user.click(screen.getByRole('button', { name: '复制短命令（sudo）' }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(SHORT_SUDO));
  expect(screen.getByTestId('host-short-action')).toHaveTextContent('重新生成');
});

it('重新生成立即移除旧命令；接口失败显示可读错误', async () => {
  const user = userEvent.setup();
  setLocation(true);
  apiMocks.createHostInstallLink
    .mockResolvedValueOnce(makeLink())
    .mockRejectedValueOnce(new ApiError('rate', 429, null, 7))
    .mockResolvedValueOnce(makeLink({ url: `https://panel.example.com/i/${'C'.repeat(32)}` }));
  renderDialog();
  await user.click(screen.getByTestId('host-short-action'));
  await screen.findByTestId('host-short-panel');
  await user.click(screen.getByTestId('host-short-action'));
  expect(screen.queryByTestId('host-command-short-sudo')).not.toBeInTheDocument();
  expect(await screen.findByTestId('host-short-error')).toHaveTextContent(
    '短命令生成失败：请求过于频繁，请 7 秒后重试。',
  );
  await user.click(screen.getByTestId('host-short-action'));
  expect(await screen.findByTestId('host-short-panel')).toHaveAttribute('data-state', 'ready');
});

it('短命令到期后显示过期态并移除命令', async () => {
  const user = userEvent.setup();
  setLocation(true);
  apiMocks.createHostInstallLink.mockResolvedValue(
    makeLink({ expiresAt: new Date(Date.now() - 1000).toISOString() }),
  );
  renderDialog();
  await user.click(screen.getByTestId('host-short-action'));
  expect(await screen.findByTestId('host-short-expired')).toHaveTextContent(
    '短命令过期（30 分钟）',
  );
  expect(screen.queryByTestId('host-command-short-sudo')).not.toBeInTheDocument();
});

it('下载安装脚本：显示服务端文件名并触发保存', async () => {
  const user = userEvent.setup();
  setLocation(true);
  apiMocks.downloadHostInstallScript.mockResolvedValue({
    blob: new Blob(['#!/bin/sh\n']),
    filename: 'subdeck-agent-debian-lab.sh',
  });
  renderDialog();
  await user.click(screen.getByTestId('host-script-action'));
  expect(apiMocks.downloadHostInstallScript).toHaveBeenCalledWith(
    1,
    'https://panel.example.com/deck',
    expect.any(AbortSignal),
  );
  expect(await screen.findByTestId('host-script-status')).toHaveTextContent(
    '下载完成：subdeck-agent-debian-lab.sh',
  );
  expect(URL.createObjectURL).toHaveBeenCalled();
});

it('下载离线包：429 显示等待秒数，按钮恢复', async () => {
  const user = userEvent.setup();
  setLocation(true);
  apiMocks.downloadHostOfflinePackage.mockRejectedValue(new ApiError('rate', 429, null, 5));
  renderDialog();
  await user.click(screen.getByTestId('host-bundle-action'));
  expect(await screen.findByTestId('host-bundle-error')).toHaveTextContent(
    '下载失败：请求过于频繁，请 5 秒后重试。',
  );
  expect(screen.getByTestId('host-bundle-action')).toBeEnabled();
  expect(URL.createObjectURL).not.toHaveBeenCalled();
});

it('非 HTTPS：复制安装命令先二次确认，取消不读取命令', async () => {
  const user = userEvent.setup();
  const writeText = vi.fn().mockResolvedValue(undefined);
  mockClipboard(writeText);
  renderDialog();
  expect(screen.getByTestId('host-http-warning')).toHaveTextContent(
    '当前不是 HTTPS：短命令与下载不可用；完整命令在「高级」内，复制前需确认。',
  );
  await user.click(screen.getByTestId('host-advanced'));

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
  await user.click(screen.getByTestId('host-advanced'));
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
  await user.click(screen.getByTestId('host-advanced'));
  await user.click(screen.getByRole('button', { name: '复制安装命令（root）' }));
  await user.click(screen.getByRole('button', { name: '仍要复制' }));
  expect(await screen.findByText('复制失败，请手动复制')).toHaveAttribute('role', 'alert');
  expect(screen.getByLabelText('安装命令（root 直接执行）手动复制内容')).toHaveValue(ROOT_COMMAND);
});

it('高级展开后显示 noexec/无 sudo 排查与两条失败说明', async () => {
  const user = userEvent.setup();
  setLocation(true);
  renderDialog();
  expect(screen.queryByTestId('host-install-troubleshoot')).toBeNull();
  await user.click(screen.getByTestId('host-advanced'));
  const troubleshoot = await screen.findByTestId('host-install-troubleshoot');
  expect(troubleshoot).toHaveTextContent('root 或 sudo');
  expect(troubleshoot).toHaveTextContent('noexec');
  expect(troubleshoot).toHaveTextContent('TMPDIR');
  await user.click(screen.getByTestId('host-install-details'));
  expect(screen.getByTestId('host-install-nosudo')).toHaveTextContent('需要 root 或 sudo');
  expect(screen.getByTestId('host-install-noexec')).toHaveTextContent('临时目录不可执行');
});

it('token 行轮换按钮调用现有轮换入口', async () => {
  const user = userEvent.setup();
  const host = makeHost();
  const onRotate = vi.fn();
  renderDialog('', host, onRotate);
  const rotate = screen.getByTestId('host-token-rotate');
  expect(rotate).toHaveTextContent('轮换');
  await user.click(rotate);
  expect(onRotate).toHaveBeenCalledWith(host);
  expect(apiMocks.hostToken).not.toHaveBeenCalled();
  expect(apiMocks.hostInstallCommand).not.toHaveBeenCalled();
});

it('tokenHint 变化后清空已展示的旧 token 与短命令', async () => {
  const user = userEvent.setup();
  setLocation(true);
  apiMocks.createHostInstallLink.mockResolvedValue(makeLink());
  const host = makeHost();
  const view = render(
    <HostAccessDialog
      host={host}
      open
      onOpenChange={() => undefined}
      onClose={() => undefined}
      onRotate={() => undefined}
    />,
  );
  await user.click(screen.getByTestId('host-short-action'));
  await screen.findByTestId('host-short-panel');
  await user.click(screen.getByRole('button', { name: '查看 token' }));
  expect(await screen.findByTestId('host-token-value')).toHaveTextContent(FULL_TOKEN);
  view.rerender(
    <HostAccessDialog
      host={{ ...host, tokenHint: 'hk_••••9z9z' }}
      open
      onOpenChange={() => undefined}
      onClose={() => undefined}
      onRotate={() => undefined}
    />,
  );
  expect(screen.queryByTestId('host-token-value')).not.toBeInTheDocument();
  expect(screen.queryByTestId('host-short-panel')).not.toBeInTheDocument();
  expect(screen.getByTestId('host-token-masked')).toHaveTextContent('hk_••••9z9z');
});

it('低版本：显示一行升级提示与核心区/高级入口，无升级按钮/自动升级', async () => {
  const user = userEvent.setup();
  renderDialog('2.8.2', makeHost({ agentVersion: '2.8.1' }));
  const notice = screen.getByTestId('host-upgrade-notice');
  expect(notice).toHaveAttribute('data-current-version', '2.8.1');
  expect(notice).toHaveAttribute('data-latest-version', '2.8.2');
  expect(notice).toHaveTextContent('可升级 2.8.2');
  expect(notice).toHaveTextContent('当前 2.8.1');
  expect(notice).toHaveTextContent('重新执行安装命令即升级，不自动升级');
  expect(notice).not.toHaveAttribute('role');
  expect(within(notice).queryByRole('button')).not.toBeInTheDocument();
  expect(screen.getByTestId('host-quick-access')).toBeInTheDocument();
  expect(screen.getByTestId('host-advanced')).toBeInTheDocument();
  await user.click(screen.getByTestId('host-advanced'));
  expect(screen.getByTestId('host-command-install-root')).toBeInTheDocument();
  expect(screen.getByTestId('host-command-install-sudo')).toBeInTheDocument();
  const quick = screen.getByTestId('host-quick-access');
  expect(notice.compareDocumentPosition(quick) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.queryByRole('button', { name: /升级/ })).not.toBeInTheDocument();
});

it('HTTPS：升级提示使用同一行文案', () => {
  setLocation(true);
  renderDialog('2.8.2', makeHost({ agentVersion: '2.8.1' }));
  expect(screen.getByTestId('host-upgrade-notice')).toHaveTextContent(
    '重新执行安装命令即升级，不自动升级',
  );
});

it.each([
  ['2.8.2', '2.8.2'],
  ['2.8.3', '2.8.2'],
  ['2.8.1', ''],
  ['2.8.1', 'latest'],
  ['unknown', '2.8.2'],
  ['', '2.8.2'],
])('同版本/更高/缺失/非法（%s / %s）不显示升级提示', (agentVersion, latestVersion) => {
  renderDialog(latestVersion, makeHost({ agentVersion }));
  expect(screen.queryByTestId('host-upgrade-notice')).not.toBeInTheDocument();
  expect(screen.queryByText('已是最新')).not.toBeInTheDocument();
});
