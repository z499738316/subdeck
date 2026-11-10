import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/utils';
import { makeDeliveries } from './logs-fixtures';
import { NotificationLogsTab } from './notification-logs-tab';

const apiMocks = vi.hoisted(() => ({ notificationDeliveries: vi.fn() }));

vi.mock('@/lib/api', () => ({ api: apiMocks }));

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.notificationDeliveries.mockResolvedValue({ items: makeDeliveries(25) });
});

describe('通知记录首屏与上限', () => {
  it('首屏只显示 20 条，显示更多不重复请求且上限 100', async () => {
    const user = userEvent.setup();
    renderWithProviders(<NotificationLogsTab />, { route: '/logs?tab=notify' });

    expect(await screen.findByText('已显示 20 / 25 条（最多 100 条）')).toBeInTheDocument();
    expect(apiMocks.notificationDeliveries).toHaveBeenCalledTimes(1);

    await user.click(screen.getByTestId('notify-show-more'));
    expect(await screen.findByText('已显示 25 / 25 条（最多 100 条）')).toBeInTheDocument();
    expect(screen.queryByTestId('notify-show-more')).not.toBeInTheDocument();
    expect(apiMocks.notificationDeliveries).toHaveBeenCalledTimes(1);
  });

  it('数据超过 100 条时停在 100 并给出上限提示', async () => {
    const user = userEvent.setup();
    apiMocks.notificationDeliveries.mockResolvedValue({ items: makeDeliveries(130) });
    renderWithProviders(<NotificationLogsTab />, { route: '/logs?tab=notify' });

    expect(await screen.findByText('已显示 20 / 130 条（最多 100 条）')).toBeInTheDocument();
    for (let index = 0; index < 4; index += 1) {
      await user.click(screen.getByTestId('notify-show-more'));
    }
    expect(await screen.findByText('已显示 100 / 130 条（最多 100 条）')).toBeInTheDocument();
    expect(screen.getByText('已达到 100 条上限')).toBeInTheDocument();
    expect(screen.queryByTestId('notify-show-more')).not.toBeInTheDocument();
    expect(apiMocks.notificationDeliveries).toHaveBeenCalledTimes(1);
  });
});

describe('通知记录刷新与状态', () => {
  it('刷新令牌变化后回到首屏 20 条', async () => {
    const user = userEvent.setup();
    const { rerender } = renderWithProviders(<NotificationLogsTab refreshToken={0} />, {
      route: '/logs?tab=notify',
    });
    expect(await screen.findByText('已显示 20 / 25 条（最多 100 条）')).toBeInTheDocument();
    await user.click(screen.getByTestId('notify-show-more'));
    expect(await screen.findByText('已显示 25 / 25 条（最多 100 条）')).toBeInTheDocument();

    rerender(<NotificationLogsTab refreshToken={1} />);
    expect(await screen.findByText('已显示 20 / 25 条（最多 100 条）')).toBeInTheDocument();
  });

  it('没有记录时给出空状态和设置入口', async () => {
    apiMocks.notificationDeliveries.mockResolvedValue({ items: [] });
    renderWithProviders(<NotificationLogsTab />, { route: '/logs?tab=notify' });

    expect((await screen.findAllByText('还没有发送记录')).length).toBeGreaterThan(0);
    const links = screen.getAllByRole('link', { name: '前往设置添加渠道' });
    expect(links[0]).toHaveAttribute('href', '/settings?section=notify');
  });

  it('读取失败时可重试', async () => {
    const user = userEvent.setup();
    apiMocks.notificationDeliveries.mockRejectedValueOnce(new Error('通知接口不可用'));
    renderWithProviders(<NotificationLogsTab />, { route: '/logs?tab=notify' });

    expect(await screen.findByText('无法读取通知记录')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /重试/ }));
    await waitFor(() => expect(apiMocks.notificationDeliveries).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('已显示 20 / 25 条（最多 100 条）')).toBeInTheDocument();
  });
});
