import { beforeEach, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { queryKeys } from '@/lib/query-keys';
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
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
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

const originalLocation = window.location;

function setHttpsLocation() {
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: {
      origin: 'https://panel.example.com',
      pathname: '/deck/monitor/hosts',
      protocol: 'https:',
    },
  });
}

function restoreLocation() {
  Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
}

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.me.mockResolvedValue({ authenticated: true, version: '2.8.1' });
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

it('首次加载显示 6 张骨架与汇总骨架，工具条创建可见', async () => {
  apiMocks.hosts.mockReturnValue(new Promise(() => undefined));
  renderTab();
  expect(screen.getByTestId('hosts-loading')).toHaveAttribute('role', 'status');
  expect(screen.getAllByTestId('host-card-skeleton')).toHaveLength(6);
  expect(screen.getByTestId('hosts-summary')).toHaveAttribute('data-state', 'loading');
  expect(screen.getByRole('button', { name: '新增主机' })).toBeInTheDocument();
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
  apiMocks.hosts.mockResolvedValue(
    makeHostsResponse([host], makeSummary({ total: 2, online: 1, offline: 1 })),
  );
  renderTab('/monitor/hosts?q=zzz');
  expect(await screen.findByText('没有符合条件的主机')).toBeInTheDocument();
  expect(screen.getByText('可见 0 / 总数 2 台')).toBeInTheDocument();
  expect(screen.getByTestId('hosts-summary-online-value')).toHaveTextContent('1/2');
  expect(screen.getByTestId('hosts-summary-cpu')).toHaveTextContent('42%');
  await user.click(screen.getByRole('button', { name: '清除筛选' }));
  expect(await screen.findByTestId('host-card-1')).toBeInTheDocument();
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
  apiMocks.createHost.mockResolvedValue({ host: created });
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
  apiMocks.updateHost.mockResolvedValue({ host: updatedOther });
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
  const data = queryClient.getQueryData<{ agentLatestVersion?: string }>(queryKeys.hosts);
  expect(data?.agentLatestVersion).toBe('2.8.2');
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
    queryClient.setQueryData(queryKeys.hosts, makeHostsResponse([upgraded], summary, '2.8.2'));
  });
  await waitFor(() => expect(screen.queryByTestId('host-upgrade-notice')).not.toBeInTheDocument());
  expect(screen.getByTestId('host-agent-version')).toHaveTextContent('agent 2.8.2');
  expect(screen.getByTestId('host-card-1')).toHaveAttribute('aria-label', '主机 low，在线');
  const data = queryClient.getQueryData<{ hosts: (typeof host)[] }>(queryKeys.hosts);
  expect(data?.hosts[0]).toMatchObject({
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

it('底部复制图标：成功后 toast 复制成功并短暂显示 Check', async () => {
  setHttpsLocation();
  try {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    apiMocks.hosts.mockResolvedValue(makeHostsResponse([makeHost({ expiresAt: '2099-12-31' })]));
    apiMocks.hostInstallCommand.mockResolvedValue({
      root: 'printf token | sh',
      sudo: 'printf token | sudo sh',
      uninstall: 'sh install.sh --uninstall',
      version: '2.8.1',
    });
    renderTab();
    await screen.findByTestId('host-card-1');
    await user.click(screen.getByTestId('host-copy-install'));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('printf token | sh'));
    expect(toast.success).toHaveBeenCalledWith('复制成功');
    expect(screen.getByTestId('host-copy-install').querySelector('.text-success')).not.toBeNull();
  } finally {
    restoreLocation();
  }
});

it('底部复制图标：剪贴板拒绝时打开手动面板', async () => {
  setHttpsLocation();
  try {
    const user = userEvent.setup();
    const writeText = vi.fn().mockRejectedValue(new Error('denied'));
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    apiMocks.hosts.mockResolvedValue(makeHostsResponse([makeHost({ expiresAt: '2099-12-31' })]));
    apiMocks.hostInstallCommand.mockResolvedValue({
      root: 'printf token | sh',
      sudo: 'printf token | sudo sh',
      uninstall: 'sh install.sh --uninstall',
      version: '2.8.1',
    });
    renderTab();
    await screen.findByTestId('host-card-1');
    await user.click(screen.getByTestId('host-copy-install'));
    expect(await screen.findByTestId('dialog-host-copy-fallback')).toBeInTheDocument();
    expect(screen.getByLabelText('待复制内容')).toHaveValue('printf token | sh');
  } finally {
    restoreLocation();
  }
});
