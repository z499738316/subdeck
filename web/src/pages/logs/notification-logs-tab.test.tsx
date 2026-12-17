import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation, useNavigationType } from 'react-router-dom';
import { renderWithProviders } from '@/test/utils';
import { makeDeliveriesPage } from './logs-fixtures';
import { NotificationLogsTab } from './notification-logs-tab';

const apiMocks = vi.hoisted(() => ({ notificationDeliveries: vi.fn() }));
const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warn: vi.fn(),
  info: vi.fn(),
}));
const state = vi.hoisted(() => ({ total: 25 }));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({ toast: toastMocks }));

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

    expect(await screen.findByText('显示 20 / 25 条（最多 100 条）')).toBeInTheDocument();
    expect(apiMocks.notificationDeliveries).toHaveBeenCalledWith({ page: 1, pageSize: 20 });

    await user.click(screen.getByTestId('notify-show-more'));
    expect(await screen.findByText('显示 25 / 25 条（最多 100 条）')).toBeInTheDocument();
    expect(screen.queryByTestId('notify-show-more')).not.toBeInTheDocument();
    expect(apiMocks.notificationDeliveries).toHaveBeenLastCalledWith({ page: 2, pageSize: 20 });
  });

  it('数据超过 100 条时停在 100 并给出上限提示', async () => {
    const user = userEvent.setup();
    state.total = 130;
    renderWithProviders(<NotificationLogsTab />, { route: '/logs?tab=notify' });

    expect(await screen.findByText('显示 20 / 130 条（最多 100 条）')).toBeInTheDocument();
    for (let index = 0; index < 4; index += 1) {
      await user.click(screen.getByTestId('notify-show-more'));
    }
    expect(await screen.findByText('显示 100 / 130 条（最多 100 条）')).toBeInTheDocument();
    expect(screen.getByText('达到 100 条上限')).toBeInTheDocument();
    expect(screen.queryByTestId('notify-show-more')).not.toBeInTheDocument();
    expect(apiMocks.notificationDeliveries).toHaveBeenLastCalledWith({ page: 5, pageSize: 20 });
  });
});

describe('通知记录刷新与状态', () => {
  it('加载中展示骨架且刷新按钮处于 loading', () => {
    apiMocks.notificationDeliveries.mockImplementation(() => new Promise(() => {}));
    renderWithProviders(<NotificationLogsTab />, { route: '/logs?tab=notify' });

    const refresh = screen.getByRole('button', { name: /刷新/ });
    expect(refresh).toBeDisabled();
    expect(refresh).toHaveAttribute('aria-busy', 'true');
    expect(screen.getAllByTestId('mobile-skeleton-card').length).toBeGreaterThan(0);
  });

  it('刷新令牌变化后回到首屏 20 条', async () => {
    const user = userEvent.setup();
    const { rerender } = renderWithProviders(<NotificationLogsTab refreshToken={0} />, {
      route: '/logs?tab=notify',
    });
    expect(await screen.findByText('显示 20 / 25 条（最多 100 条）')).toBeInTheDocument();
    await user.click(screen.getByTestId('notify-show-more'));
    expect(await screen.findByText('显示 25 / 25 条（最多 100 条）')).toBeInTheDocument();

    rerender(<NotificationLogsTab refreshToken={1} />);
    expect(await screen.findByText('显示 20 / 25 条（最多 100 条）')).toBeInTheDocument();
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
    expect(await screen.findByText('显示 20 / 25 条（最多 100 条）')).toBeInTheDocument();
  });
});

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

function renderNotifyProbe(route: string) {
  return renderWithProviders(
    <>
      <LocationProbe />
      <NotificationLogsTab />
    </>,
    { route },
  );
}

describe('F12 通知记录范围规范化', () => {
  it('带 range 加载：清理 range 与 page、保留 sampleRange，不向接口传 range', async () => {
    renderNotifyProbe('/logs?tab=notify&range=90d&page=2&sampleRange=6h&q=x');

    expect(await screen.findByText('显示 20 / 25 条（最多 100 条）')).toBeInTheDocument();
    expect(apiMocks.notificationDeliveries).toHaveBeenCalledWith({ page: 1, pageSize: 20 });
    expect(apiMocks.notificationDeliveries).not.toHaveBeenCalledWith(
      expect.objectContaining({ range: '90d' }),
    );
    await waitFor(() => {
      const search = screen.getByTestId('location').textContent || '';
      expect(search).not.toContain('range=');
      expect(search).not.toContain('page=');
      expect(search).toContain('tab=notify');
      expect(search).toContain('sampleRange=6h');
      expect(search).toContain('q=x');
    });
    expect(toastMocks.info).toHaveBeenCalledTimes(1);
    expect(toastMocks.info).toHaveBeenCalledWith('通知记录固定查看最近 30 天，没有时间范围筛选');
    expect(screen.getByTestId('nav-type').textContent).toBe('REPLACE');
  });

  it('无 range 不清理也不提示', async () => {
    renderNotifyProbe('/logs?tab=notify&sampleRange=6h');

    expect(await screen.findByText('显示 20 / 25 条（最多 100 条）')).toBeInTheDocument();
    expect(screen.getByTestId('location').textContent).toContain('sampleRange=6h');
    expect(toastMocks.info).not.toHaveBeenCalled();
  });
});

const OUTCOME_ROWS = [
  { id: 1, result: 'sent', attempts: 1, durationMs: 120, reason: '', eventLabel: '事件 A' },
  {
    id: 2,
    result: 'success',
    attempts: 2,
    durationMs: 1249,
    reason: '旧数据',
    eventLabel: '事件 B',
  },
  {
    id: 3,
    result: 'failed',
    attempts: 3,
    durationMs: 5120,
    reason: '连接超时',
    eventLabel: '事件 C',
  },
  {
    id: 4,
    result: 'skipped',
    attempts: 0,
    durationMs: 0,
    reason: '队列已满',
    eventLabel: '事件 D',
  },
  { id: 5, result: '', reason: '服务关闭', eventLabel: '事件 E' },
  { id: 6, result: 'unexpected', attempts: 1, durationMs: 999, reason: '', eventLabel: '事件 F' },
  { id: 7, result: 'SUCCESS', attempts: 2, durationMs: 1000, reason: '', eventLabel: '事件 G' },
].map((item) => ({
  createdAt: '2026-12-07T10:00:00+08:00',
  eventType: 'resource.update',
  objectName: '对象',
  channelId: 1,
  channelName: '主渠道',
  ...item,
}));

describe('通知记录 · 结果中文映射与六列', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.notificationDeliveries.mockResolvedValue({
      data: OUTCOME_ROWS,
      pagination: {
        page: 1,
        pageSize: 20,
        total: OUTCOME_ROWS.length,
        totalPages: 1,
        hasMore: false,
      },
      meta: { retentionDays: 30 },
    });
  });

  it('六列不变，结果全部为中文，未知与空值不显示英文原值', async () => {
    renderWithProviders(<NotificationLogsTab />, { route: '/logs?tab=notify' });

    expect(await screen.findByText('显示 7 / 7 条（最多 100 条）')).toBeInTheDocument();
    expect(screen.getAllByRole('columnheader')).toHaveLength(6);
    expect(
      screen.getByText('通知记录，包含事件、对象、渠道、结果、尝试次数、耗时与原因'),
    ).toBeInTheDocument();
    expect(screen.getAllByText('成功')).toHaveLength(6);
    expect(screen.getAllByText('失败')).toHaveLength(2);
    expect(screen.getAllByText('跳过')).toHaveLength(4);
    expect(screen.getAllByText('未知')).toHaveLength(2);
    for (const raw of ['sent', 'success', 'SUCCESS', 'failed', 'skipped', 'unexpected']) {
      expect(screen.queryByText(raw)).not.toBeInTheDocument();
    }
  });
});

describe('通知记录 · 只读说明与渠道名快照', () => {
  it('工具条明确只读；渠道名快照保留，空值显示 —', async () => {
    apiMocks.notificationDeliveries.mockResolvedValue({
      data: [
        {
          id: 1,
          createdAt: '2026-12-07T10:00:00+08:00',
          eventType: 'resource.update',
          eventLabel: '资源内容变更',
          objectName: '对象 A',
          channelId: 99,
          channelName: '已删除渠道',
          result: 'sent',
          attempts: 1,
          durationMs: 120,
          reason: '',
        },
        {
          id: 2,
          createdAt: '2026-12-07T10:01:00+08:00',
          eventType: 'resource.update',
          eventLabel: '资源内容变更',
          objectName: '对象 B',
          channelId: 100,
          channelName: '',
          result: 'failed',
          attempts: 1,
          durationMs: 200,
          reason: '连接超时',
        },
      ],
      pagination: { page: 1, pageSize: 20, total: 2, totalPages: 1, hasMore: false },
      meta: { retentionDays: 30 },
    });
    renderWithProviders(<NotificationLogsTab />, { route: '/logs?tab=notify' });
    expect(await screen.findByText('显示 2 / 2 条（最多 100 条）')).toBeInTheDocument();
    expect(
      screen.getByText('最近 30 天的发送记录，只读；删除渠道不删除历史，不提供重试或测试。'),
    ).toBeInTheDocument();
    expect(screen.getAllByText('已删除渠道').length).toBeGreaterThan(0);
    expect(screen.getAllByText('—').length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: /重试/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /测试|编辑|删除/ })).toBeNull();
  });
});

describe('通知记录 · 耗时与尝试次数展示', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.notificationDeliveries.mockResolvedValue({
      data: OUTCOME_ROWS,
      pagination: {
        page: 1,
        pageSize: 20,
        total: OUTCOME_ROWS.length,
        totalPages: 1,
        hasMore: false,
      },
      meta: { retentionDays: 30 },
    });
  });

  it('展示耗时与尝试次数，原因保留完整 title', async () => {
    renderWithProviders(<NotificationLogsTab />, { route: '/logs?tab=notify' });

    expect((await screen.findAllByText('耗时 120 ms · 尝试 1 次')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('耗时 1.2 s · 尝试 2 次').length).toBeGreaterThan(0);
    expect(screen.getAllByText('耗时 5.1 s · 尝试 3 次').length).toBeGreaterThan(0);
    expect(screen.getAllByText('耗时 — · 尝试 0 次').length).toBeGreaterThan(0);
    expect(screen.getAllByText('耗时 999 ms · 尝试 1 次').length).toBeGreaterThan(0);
    expect(screen.getAllByText('耗时 1.0 s · 尝试 2 次').length).toBeGreaterThan(0);
    for (const element of screen.getAllByText('队列已满')) {
      expect(element).toHaveAttribute('title', '队列已满');
    }
    for (const element of screen.getAllByText('服务关闭')) {
      expect(element).toHaveAttribute('title', '服务关闭');
    }
  });
});

describe('通知记录 · 4.5.0 新事件标签', () => {
  it('展示服务端中文 eventLabel，不出现原始事件名', async () => {
    const events = [
      ['host_offline', '主机离线'],
      ['host_recovered', '主机恢复'],
      ['host_threshold_alert', '主机资源告警'],
      ['service_cert_expiring', '服务证书即将到期'],
      ['aggregate_expiring', '聚合即将到期'],
      ['aggregate_expired', '聚合到期'],
    ];
    apiMocks.notificationDeliveries.mockResolvedValue({
      data: events.map(([eventType, eventLabel], index) => ({
        id: index + 1,
        createdAt: '2026-12-07T10:00:00+08:00',
        eventType,
        eventLabel,
        objectName: `对象 ${index + 1}`,
        channelId: 1,
        channelName: '主渠道',
        result: 'success',
        reason: '',
        attempts: 1,
        durationMs: 10,
      })),
      pagination: { page: 1, pageSize: 20, total: 6, totalPages: 1, hasMore: false },
      meta: { retentionDays: 30 },
    });
    renderWithProviders(<NotificationLogsTab />, { route: '/logs?tab=notify' });
    for (const [, label] of events) {
      expect((await screen.findAllByText(label)).length).toBeGreaterThan(0);
    }
    for (const [eventType] of events) {
      expect(screen.queryByText(eventType)).not.toBeInTheDocument();
    }
  });
});
