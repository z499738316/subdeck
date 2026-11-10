import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/utils';
import { makeTraffic } from './logs-fixtures';
import { TrafficTab } from './traffic-tab';

const apiMocks = vi.hoisted(() => ({ trafficStats: vi.fn() }));

vi.mock('@/lib/api', () => ({ api: apiMocks }));

describe('流量统计 tab', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.trafficStats.mockImplementation((params: { range?: string } = {}) =>
      Promise.resolve(makeTraffic({ range: params.range ?? '24h' })),
    );
  });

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
