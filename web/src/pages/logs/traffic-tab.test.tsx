import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation, useNavigationType } from 'react-router-dom';
import { renderWithProviders } from '@/test/utils';
import { makeTraffic } from './logs-fixtures';
import { TrafficTab } from './traffic-tab';

const apiMocks = vi.hoisted(() => ({ trafficStats: vi.fn() }));
const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warn: vi.fn(),
  info: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({ toast: toastMocks }));

function LocationProbe() {
  const location = useLocation();
  const navigationType = useNavigationType();
  return (
    <div>
      <output data-testid="location">{location.search}</output>
      <output data-testid="nav-type">{navigationType}</output>
    </div>
  );
}

function renderTab(route: string) {
  return renderWithProviders(
    <>
      <LocationProbe />
      <TrafficTab />
    </>,
    { route },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.trafficStats.mockImplementation((params: { range?: string } = {}) =>
    Promise.resolve(makeTraffic({ range: params.range ?? '24h' })),
  );
});

describe('流量统计 tab', () => {
  it('展示文字摘要、图表数据表与热门目标', async () => {
    const user = userEvent.setup();
    renderWithProviders(<TrafficTab />, { route: '/logs?range=7d' });

    expect(await screen.findByText(/7 天内共 1,200 次/)).toBeInTheDocument();
    expect(screen.getByText(/峰值 800 次（01:00）/)).toBeInTheDocument();
    expect(screen.getByText(/总计 400 KB/)).toBeInTheDocument();
    expect(screen.getByText('请求总数')).toBeInTheDocument();
    expect(screen.getAllByText('主订阅').length).toBeGreaterThan(0);
    expect(screen.getByTestId('traffic-targets')).toBeInTheDocument();

    const requestsPanel = within(screen.getByTestId('chart-requests'));
    await user.click(requestsPanel.getByRole('button', { name: '数据表' }));
    expect(requestsPanel.getByRole('table')).toHaveTextContent('00:00');
    expect(requestsPanel.getByRole('table')).toHaveTextContent('400');

    const trafficPanel = within(screen.getByTestId('chart-traffic'));
    await user.click(trafficPanel.getByRole('button', { name: '数据表' }));
    expect(trafficPanel.getByRole('table')).toHaveTextContent('204800');
  });

  it('切换范围写入 range 并重新请求', async () => {
    const user = userEvent.setup();
    renderWithProviders(<TrafficTab />, { route: '/logs' });
    await waitFor(() => expect(apiMocks.trafficStats).toHaveBeenCalledWith({ range: '24h' }));

    await user.click(screen.getByRole('button', { name: '30 天' }));
    await waitFor(() => expect(apiMocks.trafficStats).toHaveBeenCalledWith({ range: '30d' }));
  });

  it('没有时间序列时图表给出空状态', async () => {
    apiMocks.trafficStats.mockResolvedValue(makeTraffic({ series: [] }));
    renderWithProviders(<TrafficTab />, { route: '/logs' });

    await screen.findByText('请求总数');
    expect(screen.getAllByTestId('chart-empty')).toHaveLength(2);
  });

  it('加载中展示状态，失败后可重试', async () => {
    const user = userEvent.setup();
    apiMocks.trafficStats.mockRejectedValueOnce(new Error('统计接口不可用'));
    renderWithProviders(<TrafficTab />, { route: '/logs' });

    expect(screen.getByRole('status', { name: '正在读取流量统计' })).toBeInTheDocument();
    expect(await screen.findByText('流量统计加载失败')).toBeInTheDocument();
    expect(screen.getByText('统计接口不可用')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /重试/ }));
    await waitFor(() => expect(apiMocks.trafficStats).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('请求总数')).toBeInTheDocument();
  });
});

describe('F12 流量范围规范化', () => {
  it('直接带不支持的 range：以 24h 请求、replace 清理并保留其他参数', async () => {
    renderTab('/logs?tab=traffic&range=90d&page=3&q=x&sampleRange=6h');

    await waitFor(() =>
      expect(toastMocks.info).toHaveBeenCalledWith(
        '该页签不支持原时间范围',
        '使用默认范围：24 小时',
      ),
    );
    await waitFor(() =>
      expect(apiMocks.trafficStats).toHaveBeenCalledWith(expect.objectContaining({ range: '24h' })),
    );
    expect(apiMocks.trafficStats).not.toHaveBeenCalledWith(
      expect.objectContaining({ range: '90d' }),
    );
    expect(screen.getByRole('button', { name: '24 小时' })).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => {
      const search = screen.getByTestId('location').textContent || '';
      expect(search).not.toContain('range=');
      expect(search).not.toContain('page=');
      expect(search).toContain('q=x');
      expect(search).toContain('sampleRange=6h');
    });
    expect(screen.getByTestId('nav-type').textContent).toBe('REPLACE');
    expect(toastMocks.info).toHaveBeenCalledTimes(1);
  });

  it('合法显式 range 保留原值且不提示', async () => {
    renderTab('/logs?tab=traffic&range=7d&page=3&q=x');

    await waitFor(() => expect(apiMocks.trafficStats).toHaveBeenCalledWith({ range: '7d' }));
    expect(screen.getByTestId('location').textContent).toContain('range=7d');
    expect(screen.getByTestId('location').textContent).toContain('page=3');
    expect(screen.getByRole('button', { name: '7 天' })).toHaveAttribute('aria-pressed', 'true');
    expect(toastMocks.info).not.toHaveBeenCalled();
  });
});
