import { beforeEach, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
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
