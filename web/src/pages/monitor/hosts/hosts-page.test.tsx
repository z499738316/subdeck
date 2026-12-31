import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation } from 'react-router-dom';
import { queryKeys } from '@/lib/query-keys';
import { ApiError } from '@/lib/errors';
import { toast } from '@/lib/toast';
import { renderWithProviders } from '@/test/utils';
import HostsTab from './hosts-tab';
import { makeHost, makeHostsResponse, makeSummary } from './hosts-test-fixtures';

const apiMocks = vi.hoisted(() => ({
  hosts: vi.fn(),
  createHost: vi.fn(),
  updateHost: vi.fn(),
  deleteHost: vi.fn(),
  rotateHostToken: vi.fn(),
  hostToken: vi.fn(),
  hostInstallCommand: vi.fn(),
  me: vi.fn(),
  createHostInstallLink: vi.fn(),
  downloadHostInstallScript: vi.fn(),
  downloadHostOfflinePackage: vi.fn(),
  hostMetrics: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
const aiWorkbenchMocks = vi.hoisted(() => ({
  outputList: vi.fn(),
  outputGet: vi.fn(),
  outputReadings: vi.fn(),
}));
vi.mock('@/lib/api/ai-workbench', () => ({ aiWorkbenchApi: aiWorkbenchMocks }));
vi.mock('@/lib/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

const EMPTY_SUMMARY = makeSummary({
  total: 0,
  online: 0,
  offline: 0,
  pending: 0,
  avgCpu: null,
  avgMemory: null,
  netUp: null,
  netDown: null,
});

function renderTab(route = '/monitor/hosts') {
  return renderWithProviders(<HostsTab active />, { route });
}

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location-search">{location.search}</div>;
}

function renderTabWithLocation(route = '/monitor/hosts') {
  return renderWithProviders(
    <>
      <HostsTab active />
      <LocationProbe />
    </>,
    { route },
  );
}

const originalLocation = window.location;

function setHttpsLocation() {
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: {
      origin: 'https://panel.example.com',
      pathname: '/monitor/hosts',
      protocol: 'https:',
    },
  });
}

function restoreLocation() {
  Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
}

afterEach(() => {
  restoreLocation();
});

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.me.mockResolvedValue({ authenticated: true, version: '2.8.1' });
  aiWorkbenchMocks.outputList.mockResolvedValue({ data: [] });
});

it('空数据：汇总 0/—、空态面板无创建按钮、工具条创建可用', async () => {
  apiMocks.hosts.mockResolvedValue(makeHostsResponse([], EMPTY_SUMMARY));
  renderTab();
  expect(await screen.findByText('还没有主机')).toBeInTheDocument();
  expect(screen.getByTestId('hosts-summary')).toHaveAttribute('data-state', 'empty');
  expect(screen.getByTestId('hosts-summary-online-value')).toHaveTextContent('0/0');
  expect(screen.getByTestId('hosts-summary-cpu')).toHaveTextContent('—');
  expect(screen.getByTestId('hosts-summary-net-down')).toHaveTextContent('—');
  expect(screen.getByTestId('hosts-summary-offline')).toHaveTextContent('0');
  expect(within(screen.getByTestId('hosts-empty')).queryByRole('button')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: '新增主机' })).toBeEnabled();
});

it('主机历史入口：打开对话框显示未启用态，现有卡片仍可用', async () => {
  const user = userEvent.setup();
  apiMocks.hosts.mockResolvedValue(
    makeHostsResponse([makeHost()], makeSummary({ total: 1, online: 1, offline: 0 })),
  );
  apiMocks.hostMetrics.mockResolvedValue({
    data: { enabled: false, range: '24h', step: 300, latencyOffsetSeconds: 10, series: [] },
  });
  renderTab();
  const card = await screen.findByTestId('host-card-1');
  const entry = within(card).getByTestId('host-history');
  expect(entry).toHaveAttribute('aria-label', '历史：debian-lab');
  await user.click(entry);
  const dialog = await screen.findByTestId('host-history-dialog');
  expect(dialog).toHaveAttribute('data-state', 'disabled');
  expect(await screen.findByTestId('history-disabled')).toHaveTextContent('长期历史未启用');
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByTestId('host-history-dialog')).not.toBeInTheDocument());
  expect(card).toBeInTheDocument();
});

it('首次加载显示 6 张骨架与汇总骨架，工具条筛选禁用、创建与刷新可用', async () => {
  apiMocks.hosts.mockReturnValue(new Promise(() => undefined));
  renderTab();
  expect(screen.getByTestId('hosts-loading')).toHaveAttribute('role', 'status');
  expect(screen.getAllByTestId('host-card-skeleton')).toHaveLength(6);
  expect(screen.getByTestId('hosts-summary')).toHaveAttribute('data-state', 'loading');
  expect(screen.getByTestId('hosts-result-count')).toHaveTextContent('加载中…');
  expect(screen.getByRole('searchbox', { name: '搜索主机' })).toBeDisabled();
  expect(screen.getByTestId('hosts-filter-group')).toBeDisabled();
  expect(screen.getByTestId('hosts-filter-tag')).toBeDisabled();
  expect(screen.getByTestId('hosts-filter-expiry')).toBeDisabled();
  expect(screen.getByRole('button', { name: '新增主机' })).toBeEnabled();
  expect(screen.getByRole('button', { name: '刷新' })).toBeEnabled();
});

it('首次失败：错误态与重试、汇总值 —', async () => {
  apiMocks.hosts.mockRejectedValue(new Error('网络连接失败'));
  renderTab();
  expect(await screen.findByText('主机列表加载失败')).toBeInTheDocument();
  expect(screen.getByText('请确认服务可用后重试。')).toBeInTheDocument();
  expect(screen.getByTestId('hosts-summary')).toHaveAttribute('data-state', 'error');
  expect(screen.getByTestId('hosts-summary-online-value')).toHaveTextContent('—/—');
  expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();
});

it('刷新失败保留旧数据并显示 warn 横幅与最后成功时间', async () => {
  const user = userEvent.setup();
  apiMocks.hosts
    .mockResolvedValueOnce(
      makeHostsResponse(
        [makeHost({ expiresAt: '2099-12-31' })],
        makeSummary({ total: 1, online: 1, offline: 0 }),
      ),
    )
    .mockRejectedValueOnce(new Error('网络连接失败'));
  renderTab();
  expect(await screen.findByTestId('host-card-1')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: '刷新' }));
  expect(await screen.findByText('刷新失败，数据可能不是最新')).toBeInTheDocument();
  expect(screen.getByTestId('host-card-1')).toBeInTheDocument();
  expect(screen.getByTestId('hosts-summary')).toHaveAttribute('data-state', 'stale');
});

it('汇总来自接口且不受筛选影响；筛选空态可清除', async () => {
  const user = userEvent.setup();
  const host = makeHost({ expiresAt: '2099-12-31' });
  const summary = makeSummary({ total: 2, online: 1, offline: 1 });
  apiMocks.hosts.mockImplementation((params: { q?: string }) =>
    Promise.resolve(
      params.q
        ? makeHostsResponse([], summary, '0.1.0', { total: 0, tags: ['主力'] })
        : makeHostsResponse([host], summary, '0.1.0', { total: 2, tags: ['主力'] }),
    ),
  );
  renderTab('/monitor/hosts?q=zzz');
  expect(await screen.findByText('没有符合条件的主机')).toBeInTheDocument();
  expect(screen.getByTestId('hosts-result-count')).toHaveTextContent('匹配 0 台（全部 2 台）');
  expect(screen.getByTestId('hosts-summary-online-value')).toHaveTextContent('1/2');
  expect(screen.getByTestId('hosts-summary-cpu')).toHaveTextContent('42%');
  await user.click(
    within(screen.getByTestId('hosts-filter-empty')).getByRole('button', { name: '清除筛选' }),
  );
  expect(await screen.findByTestId('host-card-1')).toBeInTheDocument();
  await waitFor(() =>
    expect(apiMocks.hosts).toHaveBeenLastCalledWith(
      expect.objectContaining({ q: undefined, page: 1 }),
      expect.anything(),
    ),
  );
  expect(screen.getByTestId('hosts-result-count')).toHaveTextContent('共 2 台');
});

it('新建流程：表单提交后打开接入信息并刷新列表', async () => {
  const user = userEvent.setup();
  const created = makePendingHost();
  prepareCreateMocks(created);
  renderTab();
  await screen.findByText('还没有主机');
  await submitCreateForm(user);
  await waitFor(() =>
    expect(apiMocks.createHost).toHaveBeenCalledWith({
      name: 'new-host',
      group: '',
      expiresAt: null,
      tags: [],
    }),
  );
  expect(await screen.findByTestId('dialog-host-access')).toBeInTheDocument();
  await waitFor(() => expect(apiMocks.hosts.mock.calls.length).toBeGreaterThanOrEqual(2));
});

function makePendingHost() {
  return makeHost({
    id: 7,
    name: 'new-host',
    group: '',
    status: 'pending',
    last: null,
    lastSeenAt: null,
    expiresAt: null,
    tags: [],
  });
}

function prepareCreateMocks(created: ReturnType<typeof makeHost>) {
  apiMocks.hosts
    .mockResolvedValueOnce(makeHostsResponse([], EMPTY_SUMMARY))
    .mockResolvedValue(
      makeHostsResponse([created], makeSummary({ total: 1, online: 0, offline: 0, pending: 1 })),
    );
  apiMocks.createHost.mockResolvedValue({ data: created });
}

async function submitCreateForm(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: '新增主机' }));
  await user.type(screen.getByTestId('field-host-name'), 'new-host');
  await user.click(screen.getByRole('button', { name: '创建主机' }));
}

it('列表按 agentLatestVersion 标记低版本主机可升级', async () => {
  const low = makeHost({ id: 1, name: 'low', agentVersion: '2.8.1', expiresAt: '2099-12-31' });
  const latest = makeHost({
    id: 2,
    name: 'latest',
    agentVersion: '2.8.2',
    expiresAt: '2099-12-31',
  });
  apiMocks.hosts.mockResolvedValue(
    makeHostsResponse(
      [low, latest],
      makeSummary({ total: 2, online: 2, offline: 0, pending: 0 }),
      '2.8.2',
    ),
  );
  renderTab();
  await screen.findByTestId('host-card-1');
  expect(
    within(screen.getByTestId('host-card-1')).getByTestId('host-agent-version'),
  ).toHaveTextContent('agent 2.8.1 · 可升级 2.8.2');
  expect(
    within(screen.getByTestId('host-card-2')).getByTestId('host-agent-version'),
  ).toHaveTextContent('agent 2.8.2');
  expect(
    within(screen.getByTestId('host-card-2')).queryByTestId('host-agent-upgrade'),
  ).not.toBeInTheDocument();
});

it('编辑局部更新保留 agentLatestVersion 与其它主机可升级后缀', async () => {
  const user = userEvent.setup();
  const low = makeHost({ id: 1, name: 'low', agentVersion: '2.8.1', expiresAt: '2099-12-31' });
  const other = makeHost({ id: 2, name: 'other', agentVersion: '2.8.2', expiresAt: '2099-12-31' });
  const summary = makeSummary({ total: 2, online: 2, offline: 0, pending: 0 });
  apiMocks.hosts.mockResolvedValue(makeHostsResponse([low, other], summary, '2.8.2'));
  const updatedOther = { ...other, name: 'other-renamed' };
  apiMocks.updateHost.mockResolvedValue({ data: updatedOther });
  const { queryClient } = renderTab();
  await screen.findByTestId('host-card-1');
  await user.click(within(screen.getByTestId('host-card-2')).getByTestId('host-menu'));
  await user.click(await screen.findByTestId('host-menu-edit'));
  const nameInput = screen.getByTestId('field-host-name');
  await user.clear(nameInput);
  await user.type(nameInput, 'other-renamed');
  await user.click(screen.getByRole('button', { name: '保存修改' }));
  await waitFor(() => expect(apiMocks.updateHost).toHaveBeenCalled());
  expect(
    within(screen.getByTestId('host-card-1')).getByTestId('host-agent-version'),
  ).toHaveTextContent('agent 2.8.1 · 可升级 2.8.2');
  const data = queryClient.getQueryData<{ meta: { agentLatestVersion?: string } }>(
    queryKeys.hosts({ page: 1, pageSize: 50 }),
  );
  expect(data?.meta.agentLatestVersion).toBe('2.8.2');
});

it('接入信息打开期间版本上报更新：升级提示消失且主机记录不变', async () => {
  const user = userEvent.setup();
  const host = makeHost({ id: 1, name: 'low', agentVersion: '2.7.9', expiresAt: '2099-12-31' });
  const summary = makeSummary({ total: 1, online: 1, offline: 0, pending: 0 });
  apiMocks.hosts.mockResolvedValue(makeHostsResponse([host], summary, '2.8.2'));
  const { queryClient } = renderTab();
  await screen.findByTestId('host-card-1');
  await user.click(screen.getByTestId('host-access'));
  expect(await screen.findByTestId('host-upgrade-notice')).toBeInTheDocument();

  const upgraded = { ...host, agentVersion: '2.8.2' };
  act(() => {
    queryClient.setQueryData(
      queryKeys.hosts({ page: 1, pageSize: 50 }),
      makeHostsResponse([upgraded], summary, '2.8.2'),
    );
  });
  await waitFor(() => expect(screen.queryByTestId('host-upgrade-notice')).not.toBeInTheDocument());
  expect(screen.getByTestId('host-agent-version')).toHaveTextContent('agent 2.8.2');
  expect(screen.getByTestId('host-card-1')).toHaveAttribute('aria-label', '主机 low，在线');
  const data = queryClient.getQueryData<{ data: (typeof host)[] }>(
    queryKeys.hosts({ page: 1, pageSize: 50 }),
  );
  expect(data?.data[0]).toMatchObject({
    id: host.id,
    name: host.name,
    group: host.group,
    expiresAt: host.expiresAt,
    tags: host.tags,
    tokenHint: host.tokenHint,
    lastRotatedAt: host.lastRotatedAt,
  });
  expect(apiMocks.rotateHostToken).not.toHaveBeenCalled();
  expect(apiMocks.updateHost).not.toHaveBeenCalled();
  expect(apiMocks.createHost).not.toHaveBeenCalled();
});

const LINK_ID = `i${'B'.repeat(31)}`;
const SHORT_URL = `https://panel.example.com/install/${LINK_ID}`;
const SHORT_JUDGE =
  'if [ "$(id -u)" = "0" ]; then sh; elif command -v sudo >/dev/null 2>&1; then sudo sh; else echo "需要 root 或 sudo 权限；如短链接已使用，请重新复制" >&2; exit 1; fi';
const SHORT_SUDO = `curl -fsSL '${SHORT_URL}' | sudo sh`;
const SHORT_ROOT = `curl -fsSL '${SHORT_URL}' | sh`;
const SHORT_COMPAT = `curl -fsSL '${SHORT_URL}' | sh -c '${SHORT_JUDGE}'`;
const SHORT_TOAST =
  '30 分钟内有效，仅能成功打开一次；生成后直接到终端执行（兼容 root/sudo），勿在聊天或浏览器预览；重新生成会立即作废旧链接，失败或过期后重新复制。';
const FULL_TOKEN = `hk_${'A'.repeat(32)}`;
const FULL_ROOT = `printf '%s' '${FULL_TOKEN}' | sh install.sh`;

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

function mockClipboard(writeText: ReturnType<typeof vi.fn>) {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
}

function mockFullCommand() {
  apiMocks.hostInstallCommand.mockResolvedValue({
    data: {
      root: FULL_ROOT,
      sudo: `${FULL_ROOT} # sudo`,
      uninstall: 'sh install.sh --uninstall',
      version: '2.8.1',
    },
  });
}

function renderOneHost() {
  apiMocks.hosts.mockResolvedValue(makeHostsResponse([makeHost({ expiresAt: '2099-12-31' })]));
  return renderTab();
}

it('底部复制图标：生成一次性短命令并复制接口返回的兼容命令', async () => {
  setHttpsLocation();
  const user = userEvent.setup();
  const writeText = vi.fn().mockResolvedValue(undefined);
  mockClipboard(writeText);
  apiMocks.createHostInstallLink.mockResolvedValue({ data: makeLink() });
  renderOneHost();
  await screen.findByTestId('host-card-1');
  await user.click(screen.getByTestId('host-copy-short'));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(SHORT_COMPAT));
  expect(writeText).not.toHaveBeenCalledWith(SHORT_SUDO);
  expect(writeText).not.toHaveBeenCalledWith(SHORT_ROOT);
  expect(SHORT_COMPAT).not.toContain('bash');
  expect(apiMocks.createHostInstallLink).toHaveBeenCalledTimes(1);
  expect(apiMocks.createHostInstallLink).toHaveBeenCalledWith(
    1,
    'https://panel.example.com',
    expect.any(AbortSignal),
  );
  expect(apiMocks.hostInstallCommand).not.toHaveBeenCalled();
  expect(toast.success).toHaveBeenCalledWith('复制成功', SHORT_TOAST);
  expect(screen.getByTestId('host-copy-short').querySelector('.text-success')).not.toBeNull();
  expect(screen.getByTestId('host-copy-short')).toHaveAttribute('data-state', 'copied');
  expect(document.querySelector(`a[href*="/i/"]`)).toBeNull();
  expect(JSON.stringify({ ...localStorage })).not.toContain(LINK_ID);
  expect(JSON.stringify({ ...sessionStorage })).not.toContain(LINK_ID);
  expect(document.body.innerHTML).not.toContain(LINK_ID);
  expect(document.body.innerHTML).not.toContain(FULL_TOKEN);
});

it('生成失败：不写剪贴板、打开对话框；重试再次生成并完成复制', async () => {
  setHttpsLocation();
  const user = userEvent.setup();
  const writeText = vi.fn().mockResolvedValue(undefined);
  mockClipboard(writeText);
  apiMocks.createHostInstallLink.mockRejectedValueOnce(
    new ApiError({ message: 'rate', status: 429, retryAfterSeconds: 30 }),
  );
  renderOneHost();
  await screen.findByTestId('host-card-1');
  await user.click(screen.getByTestId('host-copy-short'));
  expect(await screen.findByTestId('dialog-host-copy-short-error')).toBeInTheDocument();
  expect(screen.getByTestId('host-copy-short-error-reason')).toHaveTextContent(
    '短命令生成失败：请求过于频繁，请 30 秒后重试。',
  );
  expect(screen.getByTestId('host-copy-short-error-hint')).toHaveTextContent(
    '执行报 404 时，链接可能已被打开或重新生成',
  );
  expect(screen.getByTestId('host-copy-short-error-hint')).toHaveTextContent(
    '勿在聊天或浏览器预览',
  );
  expect(screen.getByTestId('dialog-host-copy-short-error')).toHaveTextContent(
    '30 分钟内有效，仅能成功打开一次；重新生成会立即作废旧链接',
  );
  expect(writeText).not.toHaveBeenCalled();
  expect(apiMocks.hostInstallCommand).not.toHaveBeenCalled();
  expect(apiMocks.updateHost).not.toHaveBeenCalled();
  expect(apiMocks.rotateHostToken).not.toHaveBeenCalled();
  expect(apiMocks.deleteHost).not.toHaveBeenCalled();
  expect(screen.getByTestId('host-copy-short')).toBeEnabled();

  apiMocks.createHostInstallLink.mockResolvedValueOnce({ data: makeLink() });
  await user.click(screen.getByTestId('host-copy-short-retry'));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(SHORT_COMPAT));
  expect(apiMocks.createHostInstallLink).toHaveBeenCalledTimes(2);
  await waitFor(() =>
    expect(screen.queryByTestId('dialog-host-copy-short-error')).not.toBeInTheDocument(),
  );
  expect(toast.success).toHaveBeenCalledWith('复制成功', SHORT_TOAST);
});

it.each([
  [
    new ApiError({ message: '网络失败', status: 0 }),
    '短命令生成失败：网络连接失败，请检查服务后重试。',
  ],
  [
    new ApiError({ message: 'server', status: 503 }),
    '短命令生成失败：服务端密钥不可用，请联系管理员恢复备份后重试。',
  ],
  [
    new ApiError({ message: 'server', status: 500 }),
    '短命令生成失败：请求失败（500），请稍后重试。',
  ],
])('生成失败原因使用固定映射：%#', async (error, message) => {
  setHttpsLocation();
  const user = userEvent.setup();
  mockClipboard(vi.fn().mockResolvedValue(undefined));
  apiMocks.createHostInstallLink.mockRejectedValue(error);
  renderOneHost();
  await screen.findByTestId('host-card-1');
  await user.click(screen.getByTestId('host-copy-short'));
  expect(await screen.findByTestId('host-copy-short-error-reason')).toHaveTextContent(message);
});

it('生成失败：复制完整命令需显式点击，取消不读取命令', async () => {
  setHttpsLocation();
  const user = userEvent.setup();
  const writeText = vi.fn().mockResolvedValue(undefined);
  mockClipboard(writeText);
  mockFullCommand();
  apiMocks.createHostInstallLink.mockRejectedValue(
    new ApiError({ message: 'server', status: 500 }),
  );
  renderOneHost();
  await screen.findByTestId('host-card-1');
  await user.click(screen.getByTestId('host-copy-short'));
  await screen.findByTestId('dialog-host-copy-short-error');
  expect(writeText).not.toHaveBeenCalled();
  await user.click(screen.getByTestId('host-copy-short-full'));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(FULL_ROOT));
  expect(apiMocks.hostInstallCommand).toHaveBeenCalledWith(1, 'https://panel.example.com');
  expect(apiMocks.createHostInstallLink).toHaveBeenCalledTimes(1);
  await waitFor(() =>
    expect(screen.queryByTestId('dialog-host-copy-short-error')).not.toBeInTheDocument(),
  );
});

it('生成失败：取消不写剪贴板、不读取完整命令', async () => {
  setHttpsLocation();
  const user = userEvent.setup();
  const writeText = vi.fn().mockResolvedValue(undefined);
  mockClipboard(writeText);
  apiMocks.createHostInstallLink.mockRejectedValue(
    new ApiError({ message: 'server', status: 500 }),
  );
  renderOneHost();
  await screen.findByTestId('host-card-1');
  await user.click(screen.getByTestId('host-copy-short'));
  await screen.findByTestId('dialog-host-copy-short-error');
  await user.click(screen.getByTestId('host-copy-short-cancel'));
  await waitFor(() =>
    expect(screen.queryByTestId('dialog-host-copy-short-error')).not.toBeInTheDocument(),
  );
  expect(writeText).not.toHaveBeenCalled();
  expect(apiMocks.hostInstallCommand).not.toHaveBeenCalled();
});

it('剪贴板拒绝：手动面板展示同一条短命令，重试复制不重新生成', async () => {
  setHttpsLocation();
  const user = userEvent.setup();
  const writeText = vi.fn().mockRejectedValueOnce(new Error('denied')).mockResolvedValue(undefined);
  mockClipboard(writeText);
  apiMocks.createHostInstallLink.mockResolvedValue({ data: makeLink() });
  renderOneHost();
  await screen.findByTestId('host-card-1');
  await user.click(screen.getByTestId('host-copy-short'));
  const dialog = await screen.findByTestId('dialog-host-copy-fallback');
  expect(dialog).toHaveAttribute('data-source', 'short');
  expect(screen.getByTestId('host-copy-short-manual-value')).toHaveValue(SHORT_COMPAT);
  expect(screen.getByTestId('dialog-host-copy-fallback')).toHaveTextContent(
    '复制后直接到终端执行，重新生成会立即作废旧链接',
  );
  expect(apiMocks.createHostInstallLink).toHaveBeenCalledTimes(1);
  expect(apiMocks.hostInstallCommand).not.toHaveBeenCalled();

  await user.click(screen.getByTestId('host-copy-fallback-retry'));
  await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
  expect(writeText).toHaveBeenLastCalledWith(SHORT_COMPAT);
  expect(apiMocks.createHostInstallLink).toHaveBeenCalledTimes(1);
  await waitFor(() =>
    expect(screen.queryByTestId('dialog-host-copy-fallback')).not.toBeInTheDocument(),
  );
  expect(toast.success).toHaveBeenCalledWith('复制成功', SHORT_TOAST);
});

it('短命令手动面板关闭即清；再次点击生成新链接且旧链接失效', async () => {
  setHttpsLocation();
  const user = userEvent.setup();
  const writeText = vi.fn().mockRejectedValue(new Error('denied'));
  mockClipboard(writeText);
  apiMocks.createHostInstallLink.mockResolvedValueOnce({ data: makeLink() });
  renderOneHost();
  await screen.findByTestId('host-card-1');
  await user.click(screen.getByTestId('host-copy-short'));
  await screen.findByTestId('dialog-host-copy-fallback');
  await user.click(screen.getByTestId('host-copy-fallback-close'));
  await waitFor(() =>
    expect(screen.queryByTestId('dialog-host-copy-fallback')).not.toBeInTheDocument(),
  );
  expect(screen.queryByTestId('host-copy-short-manual-value')).not.toBeInTheDocument();

  const nextUrl = `https://panel.example.com/install/${'C'.repeat(32)}`;
  const nextCompat = `curl -fsSL '${nextUrl}' | sh -c '${SHORT_JUDGE}'`;
  apiMocks.createHostInstallLink.mockResolvedValueOnce({
    data: makeLink({ url: nextUrl, compat: nextCompat }),
  });
  await user.click(screen.getByTestId('host-copy-short'));
  expect(await screen.findByTestId('host-copy-short-manual-value')).toHaveValue(nextCompat);
  expect(apiMocks.createHostInstallLink).toHaveBeenCalledTimes(2);
});

it('按主机独立 loading：一台生成中不阻塞另一台', async () => {
  setHttpsLocation();
  const user = userEvent.setup();
  const writeText = vi.fn().mockResolvedValue(undefined);
  mockClipboard(writeText);
  let resolveFirst: (value: { data: ReturnType<typeof makeLink> }) => void = () => undefined;
  const otherUrl = `https://panel.example.com/install/${'D'.repeat(32)}`;
  const otherCompat = `curl -fsSL '${otherUrl}' | sh -c '${SHORT_JUDGE}'`;
  apiMocks.createHostInstallLink.mockImplementation((id: number) =>
    id === 1
      ? new Promise<{ data: ReturnType<typeof makeLink> }>((resolve) => {
          resolveFirst = resolve;
        })
      : Promise.resolve({ data: makeLink({ url: otherUrl, compat: otherCompat }) }),
  );
  const first = makeHost({ id: 1, name: 'first', expiresAt: '2099-12-31' });
  const second = makeHost({ id: 2, name: 'second', expiresAt: '2099-12-31' });
  apiMocks.hosts.mockResolvedValue(
    makeHostsResponse([first, second], makeSummary({ total: 2, online: 2, offline: 0 })),
  );
  renderTab();
  await screen.findByTestId('host-card-1');
  const firstButton = within(screen.getByTestId('host-card-1')).getByTestId('host-copy-short');
  const secondButton = within(screen.getByTestId('host-card-2')).getByTestId('host-copy-short');
  await user.click(firstButton);
  await waitFor(() => expect(firstButton).toBeDisabled());
  expect(firstButton).toHaveAttribute('aria-busy', 'true');
  expect(apiMocks.createHostInstallLink).toHaveBeenCalledTimes(1);
  expect(secondButton).toBeEnabled();
  await user.click(secondButton);
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(otherCompat));
  await act(async () => {
    resolveFirst({ data: makeLink() });
  });
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(SHORT_COMPAT));
});

it('非 HTTPS：复制图标禁用且不生成；菜单完整命令需二次确认', async () => {
  const user = userEvent.setup();
  const writeText = vi.fn().mockResolvedValue(undefined);
  mockClipboard(writeText);
  mockFullCommand();
  renderOneHost();
  await screen.findByTestId('host-card-1');
  const copy = screen.getByTestId('host-copy-short');
  expect(copy).toBeDisabled();
  expect(copy).toHaveAttribute('title', '短命令需要 HTTPS');
  expect(copy).toHaveAttribute('data-state', 'https');
  const describedBy = copy.getAttribute('aria-describedby');
  expect(document.getElementById(describedBy ?? '')).toHaveTextContent('短命令需要 HTTPS');
  await user.click(screen.getByTestId('host-menu'));
  expect(await screen.findByTestId('host-menu-copy-full')).toHaveTextContent('复制完整命令');
  await user.click(screen.getByTestId('host-menu-copy-full'));
  expect(screen.getByTestId('dialog-host-http-confirm')).toBeInTheDocument();
  expect(apiMocks.hostInstallCommand).not.toHaveBeenCalled();
  expect(apiMocks.createHostInstallLink).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: '取消' }));
  expect(apiMocks.hostInstallCommand).not.toHaveBeenCalled();
  expect(writeText).not.toHaveBeenCalled();

  await user.click(screen.getByTestId('host-menu'));
  await user.click(await screen.findByTestId('host-menu-copy-full'));
  await user.click(screen.getByRole('button', { name: '仍要复制' }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(FULL_ROOT));
  expect(apiMocks.hostInstallCommand).toHaveBeenCalledWith(1, 'http://localhost:3000');
  expect(apiMocks.createHostInstallLink).not.toHaveBeenCalled();
});

it('菜单复制完整命令：HTTPS 直接复制，不生成短链接、不闪卡片 Check', async () => {
  setHttpsLocation();
  const user = userEvent.setup();
  const writeText = vi.fn().mockResolvedValue(undefined);
  mockClipboard(writeText);
  mockFullCommand();
  renderOneHost();
  await screen.findByTestId('host-card-1');
  await user.click(screen.getByTestId('host-menu'));
  await user.click(await screen.findByTestId('host-menu-copy-full'));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(FULL_ROOT));
  expect(apiMocks.hostInstallCommand).toHaveBeenCalledWith(1, 'https://panel.example.com');
  expect(apiMocks.createHostInstallLink).not.toHaveBeenCalled();
  expect(toast.success).toHaveBeenCalledWith('复制成功');
  expect(screen.getByTestId('host-copy-short').querySelector('.text-success')).toBeNull();
});

it('生成失败重试中：重试按钮 loading、复制完整命令禁用', async () => {
  setHttpsLocation();
  const user = userEvent.setup();
  const writeText = vi.fn().mockResolvedValue(undefined);
  mockClipboard(writeText);
  apiMocks.createHostInstallLink.mockRejectedValueOnce(
    new ApiError({ message: 'server', status: 500 }),
  );
  renderOneHost();
  await screen.findByTestId('host-card-1');
  await user.click(screen.getByTestId('host-copy-short'));
  await screen.findByTestId('dialog-host-copy-short-error');
  let resolveRetry: (value: { data: ReturnType<typeof makeLink> }) => void = () => undefined;
  apiMocks.createHostInstallLink.mockImplementationOnce(
    () =>
      new Promise<{ data: ReturnType<typeof makeLink> }>((resolve) => {
        resolveRetry = resolve;
      }),
  );
  await user.click(screen.getByTestId('host-copy-short-retry'));
  await waitFor(() => expect(screen.getByTestId('host-copy-short-retry')).toBeDisabled());
  expect(screen.getByTestId('host-copy-short-retry')).toHaveAttribute('aria-busy', 'true');
  expect(screen.getByTestId('host-copy-short-full')).toBeDisabled();
  await act(async () => {
    resolveRetry({ data: makeLink() });
  });
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(SHORT_COMPAT));
  await waitFor(() =>
    expect(screen.queryByTestId('dialog-host-copy-short-error')).not.toBeInTheDocument(),
  );
});

it('菜单复制完整命令：剪贴板被拒打开完整命令手动面板，重试可复制', async () => {
  setHttpsLocation();
  const user = userEvent.setup();
  const writeText = vi.fn().mockRejectedValueOnce(new Error('denied')).mockResolvedValue(undefined);
  mockClipboard(writeText);
  mockFullCommand();
  renderOneHost();
  await screen.findByTestId('host-card-1');
  await user.click(screen.getByTestId('host-menu'));
  await user.click(await screen.findByTestId('host-menu-copy-full'));
  const dialog = await screen.findByTestId('dialog-host-copy-fallback');
  expect(dialog).toHaveAttribute('data-source', 'full');
  expect(screen.getByLabelText('待复制内容')).toHaveValue(FULL_ROOT);
  expect(apiMocks.createHostInstallLink).not.toHaveBeenCalled();
  await user.click(screen.getByTestId('host-copy-fallback-retry'));
  await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(FULL_ROOT));
  await waitFor(() =>
    expect(screen.queryByTestId('dialog-host-copy-fallback')).not.toBeInTheDocument(),
  );
});

it('接入信息 token 行轮换：取消不发请求；确认后保持对话框打开并清除旧 token', async () => {
  setHttpsLocation();
  const user = userEvent.setup();
  const host = makeHost({ tokenHint: 'hk_••••1a2b', lastRotatedAt: null, expiresAt: '2099-12-31' });
  const rotated = {
    ...host,
    tokenHint: 'hk_••••9z9z',
    lastRotatedAt: '2026-12-03T12:30:00+08:00',
  };
  const summary = makeSummary({ total: 1, online: 1, offline: 0, pending: 0 });
  apiMocks.hosts
    .mockResolvedValueOnce(makeHostsResponse([host], summary))
    .mockResolvedValue(makeHostsResponse([rotated], summary));
  apiMocks.hostToken.mockResolvedValue({ data: { token: FULL_TOKEN } });
  apiMocks.rotateHostToken.mockResolvedValue({
    data: { lastRotatedAt: rotated.lastRotatedAt },
  });
  renderTab();
  await screen.findByTestId('host-card-1');
  await user.click(screen.getByTestId('host-access'));
  expect(await screen.findByTestId('dialog-host-access')).toBeInTheDocument();

  await user.click(screen.getByRole('button', { name: '查看 token' }));
  expect(await screen.findByTestId('host-token-value')).toHaveTextContent(FULL_TOKEN);

  await user.click(screen.getByTestId('host-token-rotate'));
  const rotateDialog = await screen.findByTestId('dialog-host-rotate');
  expect(rotateDialog).toHaveTextContent('旧 token');
  await user.click(within(rotateDialog).getByRole('button', { name: '取消' }));
  expect(apiMocks.rotateHostToken).not.toHaveBeenCalled();

  await user.click(screen.getByTestId('host-token-rotate'));
  const again = await screen.findByTestId('dialog-host-rotate');
  await user.click(within(again).getByRole('button', { name: '轮换 token' }));
  await waitFor(() => expect(apiMocks.rotateHostToken).toHaveBeenCalledTimes(1));
  await waitFor(() =>
    expect(screen.getByTestId('host-token-masked')).toHaveTextContent('hk_••••9z9z'),
  );
  expect(screen.getByTestId('dialog-host-access')).toBeInTheDocument();
  expect(screen.queryByTestId('host-token-value')).not.toBeInTheDocument();
  expect(screen.getByTestId('host-last-rotated')).not.toHaveTextContent('从未轮换');
  expect(toast.success).toHaveBeenCalledWith('轮换完成');
});

it('接入信息轮换失败：确认框保留错误、token 与主机记录不变', async () => {
  setHttpsLocation();
  const user = userEvent.setup();
  const host = makeHost({ tokenHint: 'hk_••••1a2b', lastRotatedAt: null, expiresAt: '2099-12-31' });
  apiMocks.hosts.mockResolvedValue(
    makeHostsResponse([host], makeSummary({ total: 1, online: 1, offline: 0, pending: 0 })),
  );
  apiMocks.hostToken.mockResolvedValue({ data: { token: FULL_TOKEN } });
  apiMocks.rotateHostToken.mockRejectedValue(
    new ApiError({ message: '服务端轮换失败', status: 500 }),
  );
  renderTab();
  await screen.findByTestId('host-card-1');
  await user.click(screen.getByTestId('host-access'));
  await user.click(screen.getByRole('button', { name: '查看 token' }));
  expect(await screen.findByTestId('host-token-value')).toHaveTextContent(FULL_TOKEN);
  await user.click(screen.getByTestId('host-token-rotate'));
  const rotateDialog = await screen.findByTestId('dialog-host-rotate');
  await user.click(within(rotateDialog).getByRole('button', { name: '轮换 token' }));
  await waitFor(() => expect(rotateDialog).toHaveTextContent('服务端轮换失败'));
  expect(rotateDialog).toBeInTheDocument();
  expect(screen.getByTestId('host-token-masked')).toHaveTextContent('hk_••••1a2b');
  expect(screen.getByTestId('host-token-value')).toHaveTextContent(FULL_TOKEN);
  expect(screen.getByTestId('dialog-host-access')).toBeInTheDocument();
  expect(apiMocks.rotateHostToken).toHaveBeenCalledTimes(1);
  expect(screen.getByTestId('host-last-rotated')).toHaveTextContent('从未轮换');
});

it('接入信息切换自动升级成功：PUT 仅传 autoUpdate、缓存回写并刷新、卡片标记更新', async () => {
  setHttpsLocation();
  const user = userEvent.setup();
  const host = makeHost({
    id: 1,
    name: 'auto-on',
    agentVersion: '2.9.0',
    autoUpdate: false,
    lastUpgrade: null,
    expiresAt: '2099-12-31',
  });
  const summary = makeSummary({ total: 1, online: 1, offline: 0, pending: 0 });
  let current = [host];
  apiMocks.hosts.mockImplementation(() =>
    Promise.resolve(makeHostsResponse(current, summary, '2.9.0')),
  );
  apiMocks.updateHost.mockImplementation(async (_id: number, input: { autoUpdate?: boolean }) => {
    const updated = { ...host, autoUpdate: Boolean(input.autoUpdate) };
    current = [updated];
    return { data: updated };
  });
  renderTab();
  await screen.findByTestId('host-card-1');
  const card = screen.getByTestId('host-card-1');
  expect(within(card).getByTestId('host-auto-update')).toHaveAttribute('data-state', 'off');
  await user.click(within(card).getByTestId('host-access'));
  const toggle = await screen.findByTestId('host-auto-update-switch');
  await user.click(toggle);
  await user.click(await screen.findByTestId('host-auto-update-confirm'));
  await waitFor(() => expect(apiMocks.updateHost).toHaveBeenCalledWith(1, { autoUpdate: true }));
  await waitFor(() =>
    expect(
      within(screen.getByTestId('host-card-1')).getByTestId('host-auto-update'),
    ).toHaveAttribute('data-state', 'on'),
  );
  expect(screen.getByTestId('host-auto-update-switch')).toHaveAttribute('aria-checked', 'true');
  expect(toast.success).toHaveBeenCalledWith('自动升级 开');
  await waitFor(() => expect(apiMocks.hosts.mock.calls.length).toBeGreaterThanOrEqual(2));
});

it('接入信息切换自动升级失败：toast + 行内 alert、开关回退、卡片标记不变', async () => {
  setHttpsLocation();
  const user = userEvent.setup();
  const host = makeHost({
    id: 1,
    name: 'auto-fail',
    agentVersion: '2.9.0',
    autoUpdate: false,
    expiresAt: '2099-12-31',
  });
  apiMocks.hosts.mockResolvedValue(
    makeHostsResponse(
      [host],
      makeSummary({ total: 1, online: 1, offline: 0, pending: 0 }),
      '2.9.0',
    ),
  );
  apiMocks.updateHost.mockRejectedValue(new ApiError({ message: '保存失败', status: 500 }));
  renderTab();
  await screen.findByTestId('host-card-1');
  await user.click(within(screen.getByTestId('host-card-1')).getByTestId('host-access'));
  const toggle = await screen.findByTestId('host-auto-update-switch');
  await user.click(toggle);
  await user.click(await screen.findByTestId('host-auto-update-confirm'));
  expect(await screen.findByTestId('host-auto-update-error')).toHaveTextContent(
    '切换失败：保存失败',
  );
  expect(screen.getByTestId('dialog-host-auto-update')).toBeInTheDocument();
  expect(toggle).toHaveAttribute('aria-checked', 'false');
  expect(within(screen.getByTestId('host-card-1')).getByTestId('host-auto-update')).toHaveAttribute(
    'data-state',
    'off',
  );
  expect(toast.error).toHaveBeenCalledWith('自动升级切换失败');
  expect(apiMocks.updateHost).toHaveBeenCalledTimes(1);
});

it('每主机独立：切换一台自动升级不影响另一台卡片标记', async () => {
  setHttpsLocation();
  const user = userEvent.setup();
  const first = makeHost({
    id: 1,
    name: 'first',
    agentVersion: '2.9.0',
    autoUpdate: false,
    expiresAt: '2099-12-31',
  });
  const second = makeHost({
    id: 2,
    name: 'second',
    agentVersion: '2.9.0',
    autoUpdate: false,
    expiresAt: '2099-12-31',
  });
  const summary = makeSummary({ total: 2, online: 2, offline: 0, pending: 0 });
  let current = [first, second];
  apiMocks.hosts.mockImplementation(() =>
    Promise.resolve(makeHostsResponse(current, summary, '2.9.0')),
  );
  apiMocks.updateHost.mockImplementation(async (id: number, input: { autoUpdate?: boolean }) => {
    const target = current.find((item) => item.id === id) ?? first;
    const updated = { ...target, autoUpdate: Boolean(input.autoUpdate) };
    current = current.map((item) => (item.id === id ? updated : item));
    return { data: updated };
  });
  renderTab();
  await screen.findByTestId('host-card-1');
  await user.click(within(screen.getByTestId('host-card-1')).getByTestId('host-access'));
  await user.click(await screen.findByTestId('host-auto-update-switch'));
  await user.click(await screen.findByTestId('host-auto-update-confirm'));
  await waitFor(() =>
    expect(
      within(screen.getByTestId('host-card-1')).getByTestId('host-auto-update'),
    ).toHaveAttribute('data-state', 'on'),
  );
  expect(within(screen.getByTestId('host-card-2')).getByTestId('host-auto-update')).toHaveAttribute(
    'data-state',
    'off',
  );
  expect(apiMocks.updateHost).toHaveBeenCalledTimes(1);
});

it('服务端请求携带全部筛选与分页参数，pageSize 固定 50，计数取服务端 total', async () => {
  const summary = makeSummary({ total: 150, online: 100, offline: 50 });
  apiMocks.hosts.mockResolvedValue(
    makeHostsResponse([makeHost({ id: 3, name: 'lab-host' })], summary, '0.1.0', {
      page: 2,
      pageSize: 50,
      total: 120,
      totalPages: 3,
      tags: ['主力', '备用'],
      groups: ['A', 'B'],
    }),
  );
  renderTab('/monitor/hosts?q=lab&group=A&status=online&tag=主力&expiry=within7d&sort=cpu&page=2');
  await screen.findByTestId('host-card-3');
  expect(apiMocks.hosts).toHaveBeenCalledWith(
    {
      page: 2,
      pageSize: 50,
      q: 'lab',
      group: 'A',
      status: 'online',
      tag: '主力',
      expiry: 'within7d',
      sort: 'cpu',
    },
    expect.anything(),
  );
  expect(screen.getByRole('searchbox', { name: '搜索主机' })).toHaveAttribute(
    'placeholder',
    '搜索名称、分组、IP 或标签',
  );
  expect(screen.getByTestId('hosts-result-count')).toHaveTextContent('匹配 120 台（全部 150 台）');
  expect(screen.getByTestId('hosts-pagination')).toHaveTextContent(
    '共 120 台 · 第 2/3 页 · 每页 50 台',
  );
  expect(screen.getByTestId('hosts-clear-filters')).toBeInTheDocument();
  expect(screen.getByTestId('hosts-pagination-prev')).toBeEnabled();
  expect(screen.getByTestId('hosts-pagination-next')).toBeEnabled();
});

it('单页列表显示计数行不显示翻页按钮', async () => {
  const summary = makeSummary({ total: 1, online: 1, offline: 0 });
  apiMocks.hosts.mockResolvedValue(
    makeHostsResponse([makeHost({ id: 1 })], summary, '0.1.0', { total: 1 }),
  );
  renderTab();
  await screen.findByTestId('host-card-1');
  expect(screen.getByTestId('hosts-result-count')).toHaveTextContent('共 1 台');
  expect(screen.getByTestId('hosts-pagination')).toHaveTextContent('共 1 台 · 每页 50 台');
  expect(screen.queryByTestId('hosts-pagination-prev')).not.toBeInTheDocument();
  expect(screen.queryByTestId('hosts-pagination-next')).not.toBeInTheDocument();
  expect(screen.queryByTestId('hosts-clear-filters')).not.toBeInTheDocument();
});

it('翻页请求对应页并更新分页与 URL，加载中显示骨架且隐藏旧卡片与分页', async () => {
  const user = userEvent.setup();
  const summary = makeSummary({ total: 120, online: 100, offline: 20 });
  let resolvePage2: (value: ReturnType<typeof makeHostsResponse>) => void = () => undefined;
  apiMocks.hosts.mockImplementation((params: { page?: number }) => {
    const page = params.page ?? 1;
    if (page === 2) {
      return new Promise<ReturnType<typeof makeHostsResponse>>((resolve) => {
        resolvePage2 = resolve;
      });
    }
    return Promise.resolve(
      makeHostsResponse([makeHost({ id: 1, name: 'page-1' })], summary, '0.1.0', {
        page: 1,
        total: 120,
        totalPages: 3,
      }),
    );
  });
  renderTabWithLocation('/monitor/hosts');
  expect(await screen.findByTestId('host-card-1')).toBeInTheDocument();
  expect(screen.getByTestId('hosts-pagination')).toHaveTextContent(
    '共 120 台 · 第 1/3 页 · 每页 50 台',
  );
  expect(screen.getByTestId('hosts-pagination-prev')).toBeDisabled();
  await user.click(screen.getByTestId('hosts-pagination-next'));
  await waitFor(() => expect(screen.getByTestId('hosts-loading')).toBeInTheDocument());
  expect(screen.queryByTestId('host-card-1')).not.toBeInTheDocument();
  expect(screen.getAllByTestId('host-card-skeleton')).toHaveLength(6);
  expect(screen.queryByTestId('hosts-pagination')).not.toBeInTheDocument();
  expect(screen.getByTestId('hosts-result-count')).toHaveTextContent('加载中…');
  expect(screen.getByTestId('hosts-filter-group')).toBeDisabled();
  expect(screen.getByRole('button', { name: '刷新' })).toBeEnabled();
  expect(screen.getByTestId('hosts-summary')).toHaveAttribute('data-state', 'ready');
  expect(screen.getByTestId('location-search')).toHaveTextContent('?page=2');
  await act(async () => {
    resolvePage2(
      makeHostsResponse([makeHost({ id: 2, name: 'page-2' })], summary, '0.1.0', {
        page: 2,
        total: 120,
        totalPages: 3,
      }),
    );
  });
  expect(await screen.findByTestId('host-card-2')).toBeInTheDocument();
  expect(apiMocks.hosts).toHaveBeenLastCalledWith(
    expect.objectContaining({ page: 2, pageSize: 50 }),
    expect.anything(),
  );
  expect(screen.getByTestId('hosts-pagination')).toHaveTextContent('第 2/3 页');
  expect(screen.getByTestId('hosts-pagination-prev')).toBeEnabled();
});

function mockHostsMetaPage() {
  const summary = makeSummary({ total: 120, online: 120, offline: 0 });
  apiMocks.hosts.mockImplementation((params: { page?: number }) =>
    Promise.resolve(
      makeHostsResponse([makeHost({ id: 1, tags: ['主力'] })], summary, '0.1.0', {
        page: params.page ?? 1,
        total: 120,
        totalPages: 3,
        tags: ['主力', '备用', '测试'],
        groups: ['A', 'B'],
      }),
    ),
  );
}

it('标签选项来自服务端全量 meta，选择后重置 page 并写入请求参数', async () => {
  const user = userEvent.setup();
  mockHostsMetaPage();
  renderTabWithLocation('/monitor/hosts?page=2');
  await screen.findByTestId('host-card-1');
  await user.click(screen.getByTestId('hosts-filter-tag'));
  const tagOptions = await screen.findAllByRole('option');
  expect(tagOptions.map((option) => option.textContent)).toEqual([
    '全部标签',
    '主力',
    '备用',
    '测试',
  ]);
  await user.click(screen.getByRole('option', { name: '备用' }));
  await waitFor(() =>
    expect(apiMocks.hosts).toHaveBeenLastCalledWith(
      expect.objectContaining({ tag: '备用', page: 1 }),
      expect.anything(),
    ),
  );
  expect(screen.getByTestId('location-search')).not.toHaveTextContent('page=2');
});

it('到期与分组选项来自服务端全量 meta，选择后写入请求参数', async () => {
  const user = userEvent.setup();
  mockHostsMetaPage();
  renderTabWithLocation('/monitor/hosts?page=2');
  await screen.findByTestId('host-card-1');
  await user.click(screen.getByTestId('hosts-filter-tag'));
  await screen.findAllByRole('option');
  await user.click(screen.getByRole('option', { name: '备用' }));
  await waitFor(() =>
    expect(apiMocks.hosts).toHaveBeenLastCalledWith(
      expect.objectContaining({ tag: '备用', page: 1 }),
      expect.anything(),
    ),
  );
  await user.click(screen.getByTestId('hosts-filter-expiry'));
  const expiryOptions = await screen.findAllByRole('option');
  expect(expiryOptions.map((option) => option.textContent)).toEqual([
    '全部',
    '7 天内到期',
    '过期',
    '未设置',
  ]);
  await user.click(screen.getByRole('option', { name: '7 天内到期' }));
  await waitFor(() =>
    expect(apiMocks.hosts).toHaveBeenLastCalledWith(
      expect.objectContaining({ tag: '备用', expiry: 'within7d', page: 1 }),
      expect.anything(),
    ),
  );
  await user.click(screen.getByTestId('hosts-filter-group'));
  const groupOptions = await screen.findAllByRole('option');
  expect(groupOptions.map((option) => option.textContent)).toEqual([
    '全部分组',
    '未分组',
    'A',
    'B',
  ]);
  await user.click(screen.getByRole('option', { name: 'A' }));
  await waitFor(() =>
    expect(apiMocks.hosts).toHaveBeenLastCalledWith(
      expect.objectContaining({ group: 'A', tag: '备用', expiry: 'within7d', page: 1 }),
      expect.anything(),
    ),
  );
});

it('无标签数据时标签筛选仅显示全部标签并禁用', async () => {
  apiMocks.hosts.mockResolvedValue(
    makeHostsResponse(
      [makeHost({ tags: [] })],
      makeSummary({ total: 1, online: 1, offline: 0 }),
      '0.1.0',
      {
        tags: [],
      },
    ),
  );
  renderTab();
  await screen.findByTestId('host-card-1');
  const tagSelect = screen.getByTestId('hosts-filter-tag');
  expect(tagSelect).toBeDisabled();
  expect(tagSelect).toHaveTextContent('全部标签');
});

it('清除筛选清空 q/group/status/tag/expiry/page 并保留 sort', async () => {
  const user = userEvent.setup();
  const summary = makeSummary({ total: 60, online: 60, offline: 0 });
  apiMocks.hosts.mockImplementation((params: { page?: number }) =>
    Promise.resolve(
      makeHostsResponse([makeHost({ id: 1 })], summary, '0.1.0', {
        page: params.page ?? 1,
        total: 60,
        totalPages: 2,
      }),
    ),
  );
  renderTabWithLocation(
    '/monitor/hosts?q=lab&group=A&status=online&tag=主力&expiry=within7d&sort=cpu&page=2',
  );
  await screen.findByTestId('host-card-1');
  await user.click(screen.getByTestId('hosts-clear-filters'));
  await waitFor(() =>
    expect(apiMocks.hosts).toHaveBeenLastCalledWith(
      {
        page: 1,
        pageSize: 50,
        q: undefined,
        group: undefined,
        status: undefined,
        tag: undefined,
        expiry: undefined,
        sort: 'cpu',
      },
      expect.anything(),
    ),
  );
  expect(screen.getByTestId('location-search')).toHaveTextContent('?sort=cpu');
  expect(screen.getByTestId('location-search')).not.toHaveTextContent('page');
  await waitFor(() => expect(screen.queryByTestId('hosts-clear-filters')).not.toBeInTheDocument());
});

it('无匹配空态区分无主机并显示清除筛选，未筛选空数据不渲染分页', async () => {
  apiMocks.hosts.mockResolvedValue(
    makeHostsResponse([], makeSummary({ total: 5, online: 3, offline: 2 }), '0.1.0', { total: 0 }),
  );
  renderTab('/monitor/hosts?q=missing');
  expect(await screen.findByTestId('hosts-filter-empty')).toHaveTextContent('没有符合条件的主机');
  expect(screen.getByTestId('hosts-filter-empty')).toHaveTextContent('换个关键词，或清除筛选。');
  expect(screen.getByTestId('hosts-result-count')).toHaveTextContent('匹配 0 台（全部 5 台）');
  expect(screen.getByTestId('hosts-clear-filters')).toBeInTheDocument();
  expect(screen.queryByTestId('hosts-pagination')).not.toBeInTheDocument();
  expect(screen.queryByTestId('hosts-empty')).not.toBeInTheDocument();
});

it('加载失败显示错误态，重试保留筛选与页码并重发同一查询', async () => {
  const user = userEvent.setup();
  const summary = makeSummary({ total: 60, online: 60, offline: 0 });
  apiMocks.hosts
    .mockRejectedValueOnce(new ApiError({ message: 'boom', status: 500 }))
    .mockImplementation((params: { page?: number }) =>
      Promise.resolve(
        makeHostsResponse([makeHost({ id: 7 })], summary, '0.1.0', {
          page: params.page ?? 2,
          total: 60,
          totalPages: 2,
        }),
      ),
    );
  renderTabWithLocation('/monitor/hosts?q=lab&tag=主力&page=2');
  expect(await screen.findByText('主机列表加载失败')).toBeInTheDocument();
  expect(screen.getByText('请确认服务可用后重试。')).toBeInTheDocument();
  expect(screen.getByRole('searchbox', { name: '搜索主机' })).toHaveValue('lab');
  expect(screen.getByTestId('hosts-filter-tag')).toHaveTextContent('主力');
  expect(screen.getByTestId('location-search')).toHaveTextContent('page=2');
  await user.click(screen.getByRole('button', { name: '重试' }));
  await waitFor(() => expect(apiMocks.hosts).toHaveBeenCalledTimes(2));
  expect(apiMocks.hosts).toHaveBeenLastCalledWith(
    expect.objectContaining({ q: 'lab', tag: '主力', page: 2, pageSize: 50 }),
    expect.anything(),
  );
  expect(await screen.findByTestId('host-card-7')).toBeInTheDocument();
  expect(screen.getByTestId('location-search')).toHaveTextContent('page=2');
});

it('页码越界成功响应后 replace 到末页并重新请求，不闪筛选空态', async () => {
  const summary = makeSummary({ total: 60, online: 60, offline: 0 });
  apiMocks.hosts.mockImplementation((params: { page?: number }) => {
    const page = params.page ?? 1;
    const data = page === 2 ? [makeHost({ id: 2, name: 'page-2-host' })] : [];
    return Promise.resolve(
      makeHostsResponse(data, summary, '0.1.0', { page, total: 60, totalPages: 2 }),
    );
  });
  renderTabWithLocation('/monitor/hosts?page=5');
  await waitFor(() =>
    expect(apiMocks.hosts).toHaveBeenCalledWith(
      expect.objectContaining({ page: 2 }),
      expect.anything(),
    ),
  );
  expect(await screen.findByTestId('host-card-2')).toBeInTheDocument();
  expect(screen.getByTestId('location-search')).toHaveTextContent('?page=2');
  expect(screen.queryByTestId('hosts-filter-empty')).not.toBeInTheDocument();
  expect(apiMocks.hosts.mock.calls.some(([params]) => params.page === 5)).toBe(true);
});

it('total=0 且 URL 带 page 时删除 page 并显示无主机空态', async () => {
  apiMocks.hosts.mockResolvedValue(
    makeHostsResponse([], EMPTY_SUMMARY, '0.1.0', { page: 1, total: 0 }),
  );
  renderTabWithLocation('/monitor/hosts?page=3');
  expect(await screen.findByTestId('hosts-empty')).toBeInTheDocument();
  await waitFor(() => expect(screen.getByTestId('location-search').textContent).toBe(''));
  expect(screen.queryByTestId('hosts-pagination')).not.toBeInTheDocument();
});

it('末页最后一项删除后回退到上一页并重新请求，不卡在空页', async () => {
  const user = userEvent.setup();
  const summary51 = makeSummary({ total: 51, online: 51, offline: 0 });
  const summary50 = makeSummary({ total: 50, online: 50, offline: 0 });
  let calls = 0;
  apiMocks.hosts.mockImplementation((params: { page?: number }) => {
    calls += 1;
    if (calls === 1) {
      return Promise.resolve(
        makeHostsResponse([makeHost({ id: 2, name: 'last-page-host' })], summary51, '0.1.0', {
          page: 2,
          total: 51,
          totalPages: 2,
        }),
      );
    }
    if (calls === 2) {
      return Promise.resolve(
        makeHostsResponse([], summary50, '0.1.0', { page: 2, total: 50, totalPages: 1 }),
      );
    }
    return Promise.resolve(
      makeHostsResponse([makeHost({ id: 99, name: 'remaining-host' })], summary50, '0.1.0', {
        page: params.page ?? 1,
        total: 50,
        totalPages: 1,
      }),
    );
  });
  apiMocks.deleteHost.mockResolvedValue(undefined);
  renderTabWithLocation('/monitor/hosts?page=2');
  await screen.findByTestId('host-card-2');
  await user.click(within(screen.getByTestId('host-card-2')).getByTestId('host-menu'));
  await user.click(await screen.findByTestId('host-menu-delete'));
  const dialog = await screen.findByTestId('dialog-host-delete');
  await user.type(within(dialog).getByLabelText('输入主机名确认'), 'last-page-host');
  await user.click(within(dialog).getByRole('button', { name: '删除主机' }));
  await waitFor(() => expect(apiMocks.deleteHost).toHaveBeenCalled());
  await waitFor(() =>
    expect(apiMocks.hosts).toHaveBeenCalledWith(
      expect.objectContaining({ page: 1 }),
      expect.anything(),
    ),
  );
  expect(await screen.findByTestId('host-card-99')).toBeInTheDocument();
  expect(screen.getByTestId('location-search').textContent).toBe('');
  expect(screen.queryByTestId('hosts-filter-empty')).not.toBeInTheDocument();
});

it('搜索输入防抖后 replace 写入 q 并重置 page', async () => {
  const user = userEvent.setup();
  const summary = makeSummary({ total: 60, online: 60, offline: 0 });
  apiMocks.hosts.mockImplementation((params: { page?: number }) =>
    Promise.resolve(
      makeHostsResponse([makeHost({ id: 1 })], summary, '0.1.0', {
        page: params.page ?? 1,
        total: 60,
        totalPages: 2,
      }),
    ),
  );
  renderTabWithLocation('/monitor/hosts?page=2');
  await screen.findByTestId('host-card-1');
  await user.type(screen.getByRole('searchbox', { name: '搜索主机' }), '主力');
  await waitFor(() =>
    expect(apiMocks.hosts).toHaveBeenLastCalledWith(
      expect.objectContaining({ q: '主力', page: 1 }),
      expect.anything(),
    ),
  );
  const search = screen.getByTestId('location-search').textContent ?? '';
  expect(search).toContain('q=');
  expect(search).not.toContain('page');
});

it('工具条 390 两列网格与 ≥720 固定宽度类、计数与清除行右对齐', async () => {
  apiMocks.hosts.mockResolvedValue(
    makeHostsResponse([makeHost()], makeSummary({ total: 1, online: 1, offline: 0 }), '0.1.0', {
      total: 1,
    }),
  );
  renderTab('/monitor/hosts?q=x');
  await screen.findByTestId('host-card-1');
  const toolbar = screen.getByRole('toolbar', { name: '主机筛选与排序' });
  expect(toolbar).toHaveClass('flex-row', 'flex-wrap');
  const grid = screen.getByTestId('hosts-filter-tag').closest('fieldset')?.parentElement;
  expect(grid).toHaveClass('grid', 'w-full', 'grid-cols-2', 'md:flex', 'md:flex-wrap');
  expect(screen.getByTestId('hosts-filter-group')).toHaveClass('min-w-0', 'md:w-[150px]');
  expect(screen.getByTestId('hosts-filter-status')).toHaveClass('min-w-0', 'md:w-[130px]');
  expect(screen.getByTestId('hosts-filter-tag')).toHaveClass('min-w-0', 'w-full', 'md:w-[140px]');
  expect(screen.getByTestId('hosts-filter-expiry')).toHaveClass(
    'min-w-0',
    'w-full',
    'md:w-[140px]',
  );
  expect(screen.getByTestId('hosts-filter-sort')).toHaveClass('min-w-0', 'md:w-[150px]');
  expect(screen.getByRole('searchbox', { name: '搜索主机' }).closest('div')).toHaveClass(
    'order-1',
    'min-w-[180px]',
    'flex-1',
  );
  expect(screen.getByTestId('hosts-result-count').parentElement).toHaveClass(
    'order-4',
    'w-full',
    'justify-end',
    'md:ml-auto',
  );
  expect(screen.getByRole('button', { name: '新增主机' })).toHaveClass('max-md:size-11');
  expect(screen.getByTestId('hosts-clear-filters')).toBeInTheDocument();
});
