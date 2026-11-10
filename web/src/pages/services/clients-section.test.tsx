import { describe, expect, it, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/utils';
import { ClientsSection } from './clients-section';

const apiMocks = vi.hoisted(() => ({
  clientStatus: vi.fn(),
  clientLabels: vi.fn(),
  saveClientLabels: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

const recent = new Date(Date.now() - 2 * 3600 * 1000).toISOString();
const old = new Date(Date.now() - 10 * 24 * 3600 * 1000).toISOString();

const labels = [
  {
    family: 'mihomo',
    defaultLabel: 'mihomo / Clash',
    label: '客厅路由',
    confirmed: true,
    customized: true,
  },
  {
    family: 'legado',
    defaultLabel: 'Legado',
    label: 'Legado',
    confirmed: false,
    customized: false,
  },
];

function statusPayload() {
  return {
    days: 7,
    updatedAt: new Date().toISOString(),
    totalRequests: 1234,
    entries: [
      {
        family: 'mihomo',
        displayName: '客厅路由',
        confirmed: true,
        requestCount: 1000,
        latestAt: recent,
        lastStatus: 200,
        statusClass: 'ok',
        targetTypes: [
          { type: 'rules', label: '规则', count: 900 },
          { type: 'subscription', label: '订阅', count: 334 },
        ],
      },
      {
        family: 'legado',
        displayName: 'Legado',
        confirmed: false,
        requestCount: 234,
        latestAt: old,
        lastStatus: 401,
        statusClass: 'auth',
        targetTypes: [],
      },
    ],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.clientStatus.mockResolvedValue(statusPayload());
  apiMocks.clientLabels.mockResolvedValue({ labels });
  apiMocks.saveClientLabels.mockResolvedValue({ labels });
});

describe('客户端接入 · 台账', () => {
  it('展示汇总、台账与状态新鲜度，且没有搜索框', async () => {
    renderWithProviders(<ClientsSection />);
    expect((await screen.findAllByText('客厅路由')).length).toBeGreaterThan(0);
    expect(screen.getByTestId('client-summary')).toHaveTextContent('近 7 天请求');
    expect(screen.getByTestId('client-summary')).toHaveTextContent('1,234');
    expect(screen.getAllByText('正常').length).toBeGreaterThan(0);
    expect(screen.getAllByText('需登录').length).toBeGreaterThan(0);
    expect(screen.getAllByText(/HTTP 401 · 失败/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/HTTP 200 · 24 小时内/).length).toBeGreaterThan(0);
    expect(screen.getAllByText('规则').length).toBeGreaterThan(0);
    expect(screen.getAllByText('订阅').length).toBeGreaterThan(0);
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
  });
});

describe('客户端接入 · 改名与状态', () => {
  it('改名需要显示名与设备确认，保存合并后的标签列表', async () => {
    const user = userEvent.setup();
    renderWithProviders(<ClientsSection />);
    const renameButtons = await screen.findAllByTestId('action-rename-client-legado');
    await user.click(renameButtons[0]!);
    expect(await screen.findByTestId('dialog-client-rename')).toBeInTheDocument();
    const input = screen.getByLabelText(/^显示名/);
    await user.clear(input);
    await user.type(input, '手机阅读');
    await user.click(screen.getByLabelText('我已确认这是自己的设备'));
    await user.click(screen.getByRole('button', { name: '保存显示名' }));
    await waitFor(() => expect(apiMocks.saveClientLabels).toHaveBeenCalledTimes(1));
    expect(apiMocks.saveClientLabels).toHaveBeenCalledWith([
      { family: 'mihomo', label: '客厅路由', confirmed: true },
      { family: 'legado', label: '手机阅读', confirmed: true },
    ]);
  });

  it('恢复默认会填回默认名称', async () => {
    const user = userEvent.setup();
    renderWithProviders(<ClientsSection />);
    const renameButtons = await screen.findAllByTestId('action-rename-client-mihomo');
    await user.click(renameButtons[0]!);
    const input = await screen.findByLabelText(/^显示名/);
    await user.click(screen.getByRole('button', { name: '恢复默认' }));
    expect(input).toHaveValue('mihomo / Clash');
  });

  it('空态提示查看资源', async () => {
    apiMocks.clientStatus.mockResolvedValue({
      days: 7,
      updatedAt: new Date().toISOString(),
      totalRequests: 0,
      entries: [],
    });
    renderWithProviders(<ClientsSection />);
    expect(await screen.findByText('还没有客户端访问记录')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '查看资源' })).toBeInTheDocument();
  });

  it('错误态可重试', async () => {
    apiMocks.clientStatus.mockRejectedValueOnce(new Error('boom'));
    renderWithProviders(<ClientsSection />);
    expect(await screen.findByTestId('state-error')).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: '重试' }));
    expect((await screen.findAllByText('客厅路由')).length).toBeGreaterThan(0);
  });

  it('切换 30 天范围会重新请求', async () => {
    const user = userEvent.setup();
    renderWithProviders(<ClientsSection />);
    await screen.findAllByText('客厅路由');
    await user.click(screen.getByRole('button', { name: '近 30 天' }));
    await waitFor(() => expect(apiMocks.clientStatus).toHaveBeenCalledWith(30));
    expect(apiMocks.clientStatus).toHaveBeenCalledWith(7);
  });
});
