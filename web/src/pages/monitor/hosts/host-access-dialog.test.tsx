import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '@/lib/errors';
import { toast } from '@/lib/toast';
import { HostAccessDialog } from './host-access-dialog';
import { formatHostDateTime } from './hosts-model';
import { makeHost, makeLastUpgrade } from './hosts-test-fixtures';

const apiMocks = vi.hoisted(() => ({
  hostToken: vi.fn(),
  hostInstallCommand: vi.fn(),
  createHostInstallLink: vi.fn(),
  downloadHostInstallScript: vi.fn(),
  downloadHostOfflinePackage: vi.fn(),
  updateHost: vi.fn(),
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

function renderDialog(
  latestVersion = '',
  host = makeHost(),
  onRotate = vi.fn(),
  onAutoUpdateChange = vi.fn(),
) {
  apiMocks.hostToken.mockResolvedValue({ data: { token: FULL_TOKEN } });
  apiMocks.hostInstallCommand.mockResolvedValue({
    data: {
      root: ROOT_COMMAND,
      sudo: SUDO_COMMAND,
      uninstall: UNINSTALL_COMMAND,
      version: '0.1.0',
    },
  });
  return render(
    <HostAccessDialog
      host={host}
      latestVersion={latestVersion}
      open
      onOpenChange={() => undefined}
      onClose={() => undefined}
      onRotate={onRotate}
      onAutoUpdateChange={onAutoUpdateChange}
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
  apiMocks.createHostInstallLink.mockResolvedValue({ data: makeLink() });
  renderDialog();
  const dialog = screen.getByTestId('dialog-host-access');
  expect(dialog).toHaveTextContent('短命令 30 分钟内有效，仅能成功打开一次');
  expect(dialog).toHaveTextContent('一次性链接：30 分钟内有效，仅能成功打开一次');
  expect(dialog).toHaveTextContent('勿在聊天或浏览器预览（打开即消耗）');
  expect(dialog).toHaveTextContent('执行报 404 或安装失败时再重新生成');
  await user.click(screen.getByTestId('host-short-action'));
  expect(apiMocks.createHostInstallLink).toHaveBeenCalledWith(1, 'https://panel.example.com');
  const panel = await screen.findByTestId('host-short-panel');
  expect(panel).toHaveAttribute('data-state', 'ready');
  expect(screen.getByTestId('host-short-validity')).toHaveTextContent(
    '30 分钟内有效 · 仅能成功打开一次',
  );
  expect(screen.getByTestId('host-short-usage-note')).toHaveTextContent(
    '勿在聊天或浏览器预览（打开即消耗）；生成后直接复制到终端执行',
  );
  expect(screen.getByTestId('host-short-regen-note')).toHaveTextContent(
    '重新生成会立即作废旧链接，勿重复生成；执行报 404 或安装失败时再重新生成',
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
    .mockResolvedValueOnce({ data: makeLink() })
    .mockRejectedValueOnce(new ApiError({ message: 'rate', status: 429, retryAfterSeconds: 7 }))
    .mockResolvedValueOnce({
      data: makeLink({ url: `https://panel.example.com/i/${'C'.repeat(32)}` }),
    });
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
  apiMocks.createHostInstallLink.mockResolvedValue({
    data: makeLink({ expiresAt: new Date(Date.now() - 1000).toISOString() }),
  });
  renderDialog();
  await user.click(screen.getByTestId('host-short-action'));
  expect(await screen.findByTestId('host-short-expired')).toHaveTextContent(
    '短命令过期（30 分钟）。旧链接已失效',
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
    'https://panel.example.com',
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
  apiMocks.downloadHostOfflinePackage.mockRejectedValue(
    new ApiError({ message: 'rate', status: 429, retryAfterSeconds: 5 }),
  );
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
  apiMocks.createHostInstallLink.mockResolvedValue({ data: makeLink() });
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
  expect(notice).toHaveAttribute('data-auto-update', 'false');
  expect(notice).toHaveAttribute('data-supported', 'false');
  expect(notice).toHaveTextContent('可升级 2.8.2');
  expect(notice).toHaveTextContent('当前 2.8.1');
  expect(notice).toHaveTextContent(
    '可升级 2.8.2（当前 2.8.1）· 重新执行安装命令即升级；可在「自动升级」中开启',
  );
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
    '重新执行安装命令即升级；可在「自动升级」中开启',
  );
});

it('升级提示三变体：开关开且采集器支持/不支持', () => {
  renderDialog('2.10.0', makeHost({ agentVersion: '2.9.0', autoUpdate: true }));
  let notice = screen.getByTestId('host-upgrade-notice');
  expect(notice).toHaveAttribute('data-auto-update', 'true');
  expect(notice).toHaveAttribute('data-supported', 'true');
  expect(notice).toHaveTextContent(
    '可升级 2.10.0（当前 2.9.0）· 自动升级 开，下一次上报后自动升级',
  );

  cleanup();
  renderDialog('2.10.0', makeHost({ agentVersion: '2.8.9', autoUpdate: true }));
  notice = screen.getByTestId('host-upgrade-notice');
  expect(notice).toHaveAttribute('data-auto-update', 'true');
  expect(notice).toHaveAttribute('data-supported', 'false');
  expect(notice).toHaveTextContent(
    '当前采集器不支持自动升级，需先手动执行一次安装命令升级到 2.9.0 或更高',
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

describe('自动升级面板', () => {
  const at = '2026-12-03T15:02:00+08:00';
  const time = formatHostDateTime(at);

  it('默认关：状态/最近/关闭提示/风险/旧采集器/非 HTTPS；开关可操作', () => {
    renderDialog();
    const section = screen.getByTestId('host-auto-update-section');
    expect(section).toHaveAttribute('data-state', 'off');
    expect(section).toHaveAttribute('data-supported', 'false');
    expect(screen.getByTestId('host-auto-update-state')).toHaveTextContent('自动升级 关');
    expect(screen.getByTestId('host-auto-update-last')).toHaveTextContent('最近：暂无升级记录');
    expect(screen.getByTestId('host-auto-update-last')).toHaveAttribute('data-result', 'none');
    expect(screen.getByTestId('host-auto-update-hint')).toHaveTextContent(
      '关闭后下一次上报起不再下发升级指令；正在进行的升级可能完成。',
    );
    expect(screen.getByTestId('host-auto-update-support-hint')).toHaveTextContent(
      '当前采集器不支持自动升级，需先手动执行一次安装命令升级到 2.9.0 或更高',
    );
    expect(screen.getByTestId('host-auto-update-https-hint')).toHaveTextContent(
      '当前管理页不是 HTTPS；自动升级要求主机以 HTTPS 访问 Subdeck，请确认公开地址为 HTTPS。',
    );
    expect(screen.getByTestId('host-auto-update-risk')).toHaveTextContent(
      '开启后采集器会在该主机后台下载并替换自身二进制（以 root 权限运行）；失败保留旧版本。',
    );
    const toggle = screen.getByTestId('host-auto-update-switch');
    expect(toggle).toHaveAttribute('role', 'switch');
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(toggle).toBeEnabled();
  });

  it('开、成功：状态开、最近成功、无额外提示；HTTPS 下无 HTTPS 提示', () => {
    setLocation(true);
    const host = makeHost({
      agentVersion: '2.9.0',
      autoUpdate: true,
      lastUpgrade: makeLastUpgrade({ at }),
    });
    renderDialog('', host);
    const section = screen.getByTestId('host-auto-update-section');
    expect(section).toHaveAttribute('data-state', 'on');
    expect(section).toHaveAttribute('data-supported', 'true');
    expect(screen.getByTestId('host-auto-update-state')).toHaveTextContent('自动升级 开');
    const last = screen.getByTestId('host-auto-update-last');
    expect(last).toHaveTextContent(`最近：升级成功 · 2.8.9 → 2.9.0 · ${time}`);
    expect(last).toHaveAttribute('data-result', 'success');
    expect(last).toHaveAttribute('title', `最近：升级成功 · 2.8.9 → 2.9.0 · ${time}`);
    expect(screen.queryByTestId('host-auto-update-hint')).not.toBeInTheDocument();
    expect(screen.queryByTestId('host-auto-update-support-hint')).not.toBeInTheDocument();
    expect(screen.queryByTestId('host-auto-update-https-hint')).not.toBeInTheDocument();
  });
});

describe('自动升级面板 失败与历史', () => {
  const at = '2026-12-03T15:02:00+08:00';
  const time = formatHostDateTime(at);

  it('开、失败：warn 最近行与 24h 提示，title 追加已知错误码', () => {
    const host = makeHost({
      agentVersion: '2.9.0',
      autoUpdate: true,
      lastUpgrade: makeLastUpgrade({ result: 'failed', error: 'hash_mismatch', at }),
    });
    renderDialog('', host);
    const last = screen.getByTestId('host-auto-update-last');
    expect(last).toHaveTextContent(`最近：升级失败 · 哈希校验失败 · ${time}`);
    expect(last).toHaveAttribute('data-result', 'failed');
    expect(last).toHaveAttribute(
      'title',
      `最近：升级失败 · 哈希校验失败 · ${time}（错误码 hash_mismatch）`,
    );
    expect(screen.getByTestId('host-auto-update-hint')).toHaveTextContent(
      '失败保留旧版本；同一目标版本 24 小时内最多尝试一次，之后随上报再试。',
    );
  });

  it.each([
    ['internal_error', '最近：升级失败（未知原因）'],
    ['mystery_code', '最近：升级失败（未知原因）'],
  ])('失败错误码 %s：未知原因且 title 不回显原始码', (code, prefix) => {
    const host = makeHost({
      agentVersion: '2.9.0',
      autoUpdate: true,
      lastUpgrade: makeLastUpgrade({ result: 'failed', error: code, at }),
    });
    renderDialog('', host);
    const last = screen.getByTestId('host-auto-update-last');
    expect(last).toHaveTextContent(`${prefix} · ${time}`);
    if (code === 'mystery_code') {
      expect(last.getAttribute('title')).not.toContain('mystery_code');
    }
  });

  it('关闭但有历史结果：仍只读展示最近结果', () => {
    const host = makeHost({
      autoUpdate: false,
      lastUpgrade: makeLastUpgrade({ result: 'failed', error: 'timeout', at }),
    });
    renderDialog('', host);
    expect(screen.getByTestId('host-auto-update-state')).toHaveTextContent('自动升级 关');
    expect(screen.getByTestId('host-auto-update-last')).toHaveTextContent(
      `最近：升级失败 · 下载超时 · ${time}`,
    );
  });
});

describe('自动升级开关 开启', () => {
  it('off→on：只打开确认框不发请求；取消初始焦点且无请求；确认仅 1 次 PUT', async () => {
    setLocation(true);
    const user = userEvent.setup();
    apiMocks.updateHost.mockResolvedValue({ data: makeHost({ autoUpdate: true }) });
    const onChange = vi.fn();
    renderDialog('', makeHost({ agentVersion: '2.9.0' }), vi.fn(), onChange);
    const toggle = screen.getByTestId('host-auto-update-switch');

    await user.click(toggle);
    expect(apiMocks.updateHost).not.toHaveBeenCalled();
    const dialog = await screen.findByTestId('dialog-host-auto-update');
    expect(dialog).toHaveTextContent('开启自动升级？');
    for (const phrase of [
      'root 权限',
      'HTTPS 同源',
      'SHA-256',
      'Ed25519',
      '保留旧版',
      '远程命令',
      'Subdeck 被控制',
    ]) {
      expect(dialog).toHaveTextContent(phrase);
    }
    expect(dialog).not.toHaveTextContent(FULL_TOKEN);
    expect(dialog.querySelector('input')).toBeNull();
    const cancel = screen.getByTestId('host-auto-update-cancel');
    await waitFor(() => expect(cancel).toHaveFocus());
    await user.keyboard('{Escape}');
    await waitFor(() =>
      expect(screen.queryByTestId('dialog-host-auto-update')).not.toBeInTheDocument(),
    );
    expect(apiMocks.updateHost).not.toHaveBeenCalled();
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(toggle).toHaveFocus();

    await user.click(toggle);
    await user.click(await screen.findByTestId('host-auto-update-confirm'));
    await waitFor(() => expect(apiMocks.updateHost).toHaveBeenCalledWith(1, { autoUpdate: true }));
    expect(apiMocks.updateHost).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(makeHost({ autoUpdate: true })));
    expect(toast.success).toHaveBeenCalledWith('自动升级 开');
    await waitFor(() =>
      expect(screen.queryByTestId('dialog-host-auto-update')).not.toBeInTheDocument(),
    );
    expect(
      screen.queryByRole('button', { name: /立即升级|全部升级|批量/ }),
    ).not.toBeInTheDocument();
  });
});

describe('自动升级开关 开启失败', () => {
  it('开启失败：确认框保留 alert、开关不乐观翻转、toast 提示', async () => {
    setLocation(true);
    const user = userEvent.setup();
    apiMocks.updateHost.mockRejectedValue(new ApiError({ message: '保存失败', status: 500 }));
    renderDialog('', makeHost({ agentVersion: '2.9.0' }));
    const toggle = screen.getByTestId('host-auto-update-switch');
    await user.click(toggle);
    await user.click(await screen.findByTestId('host-auto-update-confirm'));
    expect(await screen.findByTestId('host-auto-update-confirm-error')).toHaveTextContent(
      '开启失败：保存失败',
    );
    expect(screen.getByTestId('dialog-host-auto-update')).toBeInTheDocument();
    expect(screen.getByTestId('host-auto-update-error')).toHaveTextContent('切换失败：保存失败');
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByTestId('host-auto-update-section')).toHaveAttribute('data-state', 'off');
    expect(toast.error).toHaveBeenCalledWith('自动升级切换失败');
  });
});

describe('自动升级开关 关闭', () => {
  it('on→off：不弹确认立即提交；更新中开关禁用并显示更新中，成功后 toast', async () => {
    setLocation(true);
    const user = userEvent.setup();
    let resolveUpdate: (value: { data: ReturnType<typeof makeHost> }) => void = () => undefined;
    apiMocks.updateHost.mockReturnValue(
      new Promise((resolve) => {
        resolveUpdate = resolve;
      }),
    );
    const onChange = vi.fn();
    const host = makeHost({ agentVersion: '2.9.0', autoUpdate: true });
    renderDialog('', host, vi.fn(), onChange);
    const toggle = screen.getByTestId('host-auto-update-switch');
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    await user.click(toggle);
    expect(screen.queryByTestId('dialog-host-auto-update')).not.toBeInTheDocument();
    await waitFor(() => expect(apiMocks.updateHost).toHaveBeenCalledWith(1, { autoUpdate: false }));
    expect(toggle).toBeDisabled();
    expect(toggle).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('host-auto-update-pending')).toHaveTextContent('更新中…');
    expect(screen.getByTestId('host-auto-update-pending')).toHaveAttribute('role', 'status');
    await act(async () => {
      resolveUpdate({ data: { ...host, autoUpdate: false } });
    });
    await waitFor(() => expect(toggle).toBeEnabled());
    expect(screen.queryByTestId('host-auto-update-pending')).not.toBeInTheDocument();
    expect(onChange).toHaveBeenCalledWith({ ...host, autoUpdate: false });
    expect(toast.success).toHaveBeenCalledWith('自动升级 关');
  });
});

describe('自动升级开关 关闭失败与旧采集器', () => {
  it('关闭失败：开关按服务端值仍开、行内 alert 与 toast', async () => {
    setLocation(true);
    const user = userEvent.setup();
    apiMocks.updateHost.mockRejectedValue(new ApiError({ message: '保存失败', status: 500 }));
    renderDialog('', makeHost({ agentVersion: '2.9.0', autoUpdate: true }));
    const toggle = screen.getByTestId('host-auto-update-switch');
    await user.click(toggle);
    expect(await screen.findByTestId('host-auto-update-error')).toHaveTextContent(
      '切换失败：保存失败',
    );
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(toggle).toBeEnabled();
    expect(screen.getByTestId('host-auto-update-section')).toHaveAttribute('data-state', 'on');
    expect(screen.queryByTestId('dialog-host-auto-update')).not.toBeInTheDocument();
    expect(toast.error).toHaveBeenCalledWith('自动升级切换失败');
  });

  it('旧采集器：面板提示先手动升级，开关仍可开启', async () => {
    setLocation(true);
    const user = userEvent.setup();
    renderDialog('', makeHost({ agentVersion: '2.8.9', autoUpdate: false }));
    expect(screen.getByTestId('host-auto-update-section')).toHaveAttribute(
      'data-supported',
      'false',
    );
    expect(screen.getByTestId('host-auto-update-state')).toHaveTextContent('自动升级 关');
    expect(screen.getByTestId('host-auto-update-support-hint')).toHaveTextContent(
      '需先手动执行一次安装命令升级到 2.9.0 或更高',
    );
    const toggle = screen.getByTestId('host-auto-update-switch');
    expect(toggle).toBeEnabled();
    await user.click(toggle);
    expect(await screen.findByTestId('dialog-host-auto-update')).toBeInTheDocument();

    cleanup();
    renderDialog('', makeHost({ agentVersion: '2.8.9', autoUpdate: true }));
    expect(screen.getByTestId('host-auto-update-state')).toHaveTextContent('自动升级 开');
    expect(screen.getByTestId('host-auto-update-support-hint')).toBeInTheDocument();
  });
});
