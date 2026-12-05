import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/utils';
import { makeDeliveriesPage } from './logs-fixtures';
import { NotificationLogsTab } from './notification-logs-tab';

const apiMocks = vi.hoisted(() => ({ notificationDeliveries: vi.fn() }));
const state = vi.hoisted(() => ({ total: 25 }));

vi.mock('@/lib/api', () => ({ api: apiMocks }));

function respond({ page = 1, pageSize = 20 }: { page?: number; pageSize?: number } = {}) {
  return Promise.resolve(makeDeliveriesPage(state.total, page, pageSize));
}

beforeEach(() => {
  vi.clearAllMocks();
  state.total = 25;
  apiMocks.notificationDeliveries.mockImplementation(respond);
});

describe('通知记录首屏与分页', () => {
  it('首屏请求第 1 页 20 条，显示更多按 page/pageSize 请求下一页', async () => {
    const user = userEvent.setup();
    renderWithProviders(<NotificationLogsTab />, { route: '/logs?tab=notify' });

    expect(await screen.findByText('已显示 20 / 25 条（最多 100 条）')).toBeInTheDocument();
    expect(apiMocks.notificationDeliveries).toHaveBeenCalledWith({ page: 1, pageSize: 20 });

    await user.click(screen.getByTestId('notify-show-more'));
    expect(await screen.findByText('已显示 25 / 25 条（最多 100 条）')).toBeInTheDocument();
    expect(screen.queryByTestId('notify-show-more')).not.toBeInTheDocument();
    expect(apiMocks.notificationDeliveries).toHaveBeenLastCalledWith({ page: 2, pageSize: 20 });
  });

  it('数据超过 100 条时停在 100 并给出上限提示', async () => {
    const user = userEvent.setup();
    state.total = 130;
    renderWithProviders(<NotificationLogsTab />, { route: '/logs?tab=notify' });

    expect(await screen.findByText('已显示 20 / 130 条（最多 100 条）')).toBeInTheDocument();
    for (let index = 0; index < 4; index += 1) {
      await user.click(screen.getByTestId('notify-show-more'));
    }
    expect(await screen.findByText('已显示 100 / 130 条（最多 100 条）')).toBeInTheDocument();
    expect(screen.getByText('已达到 100 条上限')).toBeInTheDocument();
    expect(screen.queryByTestId('notify-show-more')).not.toBeInTheDocument();
    expect(apiMocks.notificationDeliveries).toHaveBeenLastCalledWith({ page: 5, pageSize: 20 });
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
    state.total = 0;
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
