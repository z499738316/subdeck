import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation } from 'react-router-dom';
import { renderWithProviders } from '@/test/utils';
import type {
  MonitorDetailResponse,
  MonitorItem,
  MonitorsResponse,
  MonitorsSummary,
} from '../monitor-types';
import ServicesTab from './services-tab';

const apiMocks = vi.hoisted(() => ({
  monitors: vi.fn(),
  monitorDetail: vi.fn(),
  monitorMetrics: vi.fn(),
  monitorTarget: vi.fn(),
  createMonitor: vi.fn(),
  updateMonitor: vi.fn(),
  deleteMonitor: vi.fn(),
  setMonitorEnabled: vi.fn(),
  statusPage: vi.fn(),
  updateStatusPage: vi.fn(),
  statusPageToken: vi.fn(),
  rotateStatusPageToken: vi.fn(),
  resetStatusPageSlug: vi.fn(),
  statusEvents: vi.fn(),
  statusEvent: vi.fn(),
  maintenanceWindows: vi.fn(),
}));

const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({ toast: toastMocks }));

const NOW = new Date(2026, 11, 3, 12, 0, 0).getTime();

function makeMonitor(overrides: Partial<MonitorItem> = {}): MonitorItem {
  return {
    id: 1,
    name: 'NAS 面板',
    group: '家庭',
    type: 'http',
    status: 'up',
    targetSummary: 'https://nas.example.com:5001',
    method: 'GET',
    expectedStatus: 200,
    intervalSeconds: 60,
    timeoutSeconds: 10,
    retries: 2,
    notifyEnabled: true,
    enabled: true,
    lastCheckedAt: new Date(NOW - 60_000).toISOString(),
    lastResponseMs: 42,
    lastErrorType: '',
    lastFailureReason: '',
    assertionCount: 0,
    assertions: null,
    maintenance: null,
    lastHttpStatus: 200,
    certExpiresAt: null,
    availability24h: 99.42,
    availability30d: 99.87,
    heartbeats: [],
    ...overrides,
  };
}

interface MonitorsFixture {
  monitors?: MonitorItem[];
  summary?: MonitorsSummary;
  pingSupported?: boolean;
  notifyMissing?: boolean;
  statusPage?: MonitorsResponse['meta']['statusPage'];
}

function makeResponse(overrides: MonitorsFixture = {}): MonitorsResponse {
  const monitors = overrides.monitors ?? [];
  return {
    data: monitors,
    pagination: {
      page: 1,
      pageSize: 200,
      total: monitors.length,
      totalPages: 1,
      hasMore: false,
    },
    meta: {
      summary: overrides.summary ?? summaryOf(monitors),
      pingSupported: overrides.pingSupported ?? true,
      notifyMissing: overrides.notifyMissing ?? false,
      statusPage: overrides.statusPage ?? {
        enabled: false,
        tokenRequired: false,
        path: '/status/abc',
        tokenHint: '',
      },
    },
  };
}

function makeDetail(monitor: MonitorItem): MonitorDetailResponse {
  return {
    ...monitor,
    chart: [],
    lastNotification: { result: 'none', detail: '', at: null },
  };
}

function summaryOf(items: MonitorItem[]): MonitorsSummary {
  const count = (status: MonitorItem['status']) =>
    items.filter((item) => item.status === status).length;
  return {
    total: items.length,
    up: count('up'),
    down: count('down'),
    paused: count('paused'),
    unsupported: count('unsupported'),
    pending: count('pending'),
    overall: count('down')
      ? 'abnormal'
      : count('pending')
        ? 'checking'
        : count('up')
          ? 'normal'
          : 'none',
  };
}

function renderTab(route = '/monitor/services') {
  return renderWithProviders(<ServicesTab active />, { route });
}

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.monitorDetail.mockResolvedValue(makeDetail(makeMonitor()));
  apiMocks.statusPage.mockResolvedValue({ data: makeResponse().meta.statusPage });
  apiMocks.statusEvents.mockResolvedValue({
    data: [],
    pagination: { page: 1, pageSize: 20, total: 0, totalPages: 0, hasMore: false },
  });
  apiMocks.maintenanceWindows.mockResolvedValue({ data: [] });
});

function LocationSearch() {
  return <output data-testid="location-search">{useLocation().search}</output>;
}

describe('服务 tab · 四态', () => {
  it('空数据：汇总 0 + 无可用监控，显示空态与可用的新增入口', async () => {
    apiMocks.monitors.mockResolvedValue(makeResponse());
    renderTab();
    expect(await screen.findByTestId('monitor-empty')).toHaveTextContent('还没有监控');
    expect(screen.getByTestId('services-summary-overall')).toHaveTextContent('整体状态无可用监控');
    expect(screen.getByTestId('services-summary-total')).toHaveTextContent('共0');
    expect(screen.getByTestId('action-create-monitor')).toBeEnabled();
  });

  it('首次加载显示汇总骨架与 6 行列表骨架，创建可用、筛选禁用', () => {
    apiMocks.monitors.mockReturnValue(new Promise(() => {}));
    renderTab();
    expect(screen.getByTestId('services-summary-skeleton')).toBeInTheDocument();
    expect(screen.getByTestId('monitor-list-skeleton')).toBeInTheDocument();
    expect(screen.getByTestId('action-create-monitor')).toBeEnabled();
    expect(screen.getByRole('combobox', { name: '分组' })).toBeDisabled();
    expect(screen.getByRole('combobox', { name: '状态' })).toBeDisabled();
  });

  it('首次失败：汇总值 —，显示监控列表加载失败与重试', async () => {
    apiMocks.monitors.mockRejectedValue(new Error('服务不可用'));
    renderTab();
    expect(await screen.findByText('监控列表加载失败')).toBeInTheDocument();
    expect(screen.getByTestId('services-summary-overall')).toHaveTextContent('—');
    expect(screen.getByTestId('services-summary-down')).toHaveTextContent('—');
    expect(screen.getByTestId('monitor-list-error')).toBeInTheDocument();
    expect(screen.getByTestId('action-create-monitor')).toBeEnabled();
  });

  it('刷新失败保留旧数据并显示 warn 横幅与最后成功时间', async () => {
    const user = userEvent.setup();
    apiMocks.monitors
      .mockResolvedValueOnce(
        makeResponse({ monitors: [makeMonitor()], summary: summaryOf([makeMonitor()]) }),
      )
      .mockRejectedValueOnce(new Error('刷新失败'));
    renderTab();
    expect(await screen.findByTestId('monitor-row-1')).toBeInTheDocument();
    await user.click(screen.getByTestId('action-refresh-monitors'));
    expect(await screen.findByTestId('services-refresh-banner')).toHaveTextContent(
      '刷新失败，数据可能不是最新',
    );
    expect(screen.getByTestId('monitor-row-1')).toBeInTheDocument();
    expect(screen.getByTestId('services-summary-strip')).toHaveAttribute('data-state', 'stale');
  });
});

describe('服务 tab · 汇总与筛选', () => {
  it('整体状态优先级：任一离线为异常，全部暂停为无可用监控', async () => {
    const down = makeMonitor({ id: 1, name: 'A', status: 'down' });
    const pending = makeMonitor({ id: 2, name: 'B', status: 'pending' });
    const up = makeMonitor({ id: 3, name: 'C', status: 'up' });
    apiMocks.monitors.mockResolvedValue(
      makeResponse({ monitors: [down, pending, up], summary: summaryOf([down, pending, up]) }),
    );
    const first = renderTab();
    expect(await screen.findByTestId('services-summary-overall')).toHaveTextContent('异常');
    first.unmount();

    const paused = makeMonitor({ id: 4, name: 'D', status: 'paused' });
    apiMocks.monitors.mockResolvedValue(
      makeResponse({ monitors: [paused], summary: summaryOf([paused]) }),
    );
    renderTab();
    expect(await screen.findByTestId('services-summary-overall')).toHaveTextContent('无可用监控');
  });

  it('筛选无结果时汇总不变，显示可见数与清除筛选', async () => {
    const user = userEvent.setup();
    const items = [makeMonitor({ id: 1 }), makeMonitor({ id: 2, name: 'OpenWrt 管理页' })];
    apiMocks.monitors.mockResolvedValue(
      makeResponse({ monitors: items, summary: summaryOf(items) }),
    );
    renderTab('/monitor/services?q=zzz');
    expect(await screen.findByTestId('monitor-filtered-empty')).toHaveTextContent(
      '没有符合条件的监控',
    );
    expect(screen.getByTestId('services-result-count')).toHaveTextContent('可见 0 / 总数 2 个');
    expect(screen.getByTestId('services-summary-up')).toHaveTextContent('正常2');
    await user.click(screen.getByRole('button', { name: '清除筛选' }));
    expect(await screen.findByTestId('monitor-row-1')).toBeInTheDocument();
    expect(screen.queryByTestId('services-result-count')).toBeNull();
  });

  it('notifyMissing 显示通知未订阅提示与去通知设置链接', async () => {
    apiMocks.monitors.mockResolvedValue(
      makeResponse({
        monitors: [makeMonitor()],
        summary: summaryOf([makeMonitor()]),
        notifyMissing: true,
      }),
    );
    renderTab();
    const notice = await screen.findByTestId('service-notify-notice');
    expect(notice).toHaveTextContent(
      '有监控开启通知，但没有任何渠道订阅「服务离线」「服务恢复」。',
    );
    expect(within(notice).getByRole('link', { name: '去通知设置' })).toHaveAttribute(
      'href',
      '/settings?section=notify',
    );
  });
});

describe('服务 tab · 事件与维护入口加载守卫（M16）', () => {
  it('首次加载中禁用并提示加载中', () => {
    apiMocks.monitors.mockReturnValue(new Promise(() => {}));
    renderTab();
    const button = screen.getByTestId('action-status-events');
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('title', '监控列表加载中');
    expect(button).toHaveAttribute('aria-label', '事件与维护');
  });

  it('首次加载失败禁用并提示读取失败', async () => {
    apiMocks.monitors.mockRejectedValue(new Error('服务不可用'));
    renderTab();
    await screen.findByText('监控列表加载失败');
    const button = screen.getByTestId('action-status-events');
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('title', '监控列表读取失败');
    expect(button).toHaveAttribute('aria-label', '事件与维护');
  });

  it('加载成功但 0 条仍可打开', async () => {
    apiMocks.monitors.mockResolvedValue(makeResponse());
    renderTab();
    await screen.findByTestId('monitor-empty');
    const button = screen.getByTestId('action-status-events');
    expect(button).toBeEnabled();
    expect(button).not.toHaveAttribute('title');
    expect(button).toHaveAttribute('aria-label', '事件与维护');
  });
});

describe('服务 tab · 上限', () => {
  it('50 项上限禁用新增并提示 title', async () => {
    const items = Array.from({ length: 50 }, (_, index) =>
      makeMonitor({ id: index + 1, name: `监控 ${index + 1}` }),
    );
    apiMocks.monitors.mockResolvedValue(
      makeResponse({ monitors: items, summary: summaryOf(items) }),
    );
    renderTab();
    const create = await screen.findByTestId('action-create-monitor');
    await waitFor(() => expect(create).toBeDisabled());
    expect(create).toHaveAttribute('title', '最多 50 个监控项');
  });
});

describe('服务 tab · 详情与操作', () => {
  it('展开详情后删除需要名称完全匹配', async () => {
    const user = userEvent.setup();
    const monitor = makeMonitor({ id: 9, name: 'MySQL 3306', status: 'down', type: 'tcp' });
    apiMocks.monitors.mockResolvedValue(
      makeResponse({ monitors: [monitor], summary: summaryOf([monitor]) }),
    );
    apiMocks.monitorDetail.mockResolvedValue(makeDetail(monitor));
    apiMocks.deleteMonitor.mockResolvedValue(undefined);
    renderTab();

    await user.click(await screen.findByTestId('monitor-expand-9'));
    expect(await screen.findByRole('region', { name: '监控详情：MySQL 3306' })).toBeInTheDocument();
    await user.click(screen.getByTestId('action-delete-detail'));

    const dialog = await screen.findByTestId('dialog-monitor-delete');
    const confirm = within(dialog).getByTestId('action-confirm-delete');
    expect(confirm).toBeDisabled();
    await user.type(within(dialog).getByTestId('field-delete-confirm'), 'mysql');
    expect(confirm).toBeDisabled();
    await user.clear(within(dialog).getByTestId('field-delete-confirm'));
    await user.type(within(dialog).getByTestId('field-delete-confirm'), 'MySQL 3306');
    expect(confirm).toBeEnabled();
    await user.click(confirm);

    await waitFor(() => expect(apiMocks.deleteMonitor).toHaveBeenCalledWith(9, 'MySQL 3306'));
    expect(toastMocks.success).toHaveBeenCalledWith('删除完成');
  });

  it('状态页开启 token 时地址遮罩，DOM 不含完整 token', async () => {
    const user = userEvent.setup();
    apiMocks.monitors.mockResolvedValue(
      makeResponse({ monitors: [makeMonitor()], summary: summaryOf([makeMonitor()]) }),
    );
    apiMocks.statusPage.mockResolvedValue({
      data: {
        enabled: true,
        tokenRequired: true,
        path: '/status/8f3c2a1b',
        tokenHint: 'st_••••1a2b',
      },
    });
    renderTab();
    await screen.findByTestId('monitor-row-1');
    await user.click(screen.getByTestId('action-status-page'));

    const dialog = await screen.findByTestId('dialog-status-page');
    await waitFor(() =>
      expect(within(dialog).getByTestId('status-page-address')).toHaveTextContent(
        '?token=••••••••',
      ),
    );
    expect(dialog.textContent).toContain('/status/8f3c2a1b');
    expect(dialog.textContent).not.toContain('st_');
    expect(apiMocks.statusPageToken).not.toHaveBeenCalled();
  });
});

it('展开详情：历史入口存在且为操作区第一个按钮', async () => {
  const user = userEvent.setup();
  const monitor = makeMonitor({ id: 9, name: 'MySQL 3306', type: 'tcp' });
  apiMocks.monitors.mockResolvedValue(
    makeResponse({ monitors: [monitor], summary: summaryOf([monitor]) }),
  );
  apiMocks.monitorDetail.mockResolvedValue(makeDetail(monitor));
  renderTab();
  await user.click(await screen.findByTestId('monitor-expand-9'));
  const region = await screen.findByRole('region', { name: '监控详情：MySQL 3306' });
  const history = within(region).getByTestId('monitor-history');
  expect(history).toHaveAttribute('aria-label', '历史：MySQL 3306');
  const actions = history.closest('.msv-detail-actions');
  expect(actions?.firstElementChild).toBe(history);
});

it('历史对话框 Esc 关闭：只关闭对话框，详情保持展开、焦点回到历史按钮', async () => {
  const user = userEvent.setup();
  const monitor = makeMonitor({ id: 9, name: 'MySQL 3306', type: 'tcp' });
  apiMocks.monitors.mockResolvedValue(
    makeResponse({ monitors: [monitor], summary: summaryOf([monitor]) }),
  );
  apiMocks.monitorDetail.mockResolvedValue(makeDetail(monitor));
  apiMocks.monitorMetrics.mockResolvedValue({
    data: {
      enabled: false,
      range: '24h',
      step: 300,
      latencyOffsetSeconds: 10,
      series: [],
    },
  });
  renderTab();
  await user.click(await screen.findByTestId('monitor-expand-9'));
  const history = await screen.findByTestId('monitor-history');
  await user.click(history);
  const dialog = await screen.findByTestId('monitor-history-dialog');
  await waitFor(() => expect(dialog).toHaveAttribute('data-state', 'disabled'));

  await user.keyboard('{Escape}');

  await waitFor(() =>
    expect(screen.queryByTestId('monitor-history-dialog')).not.toBeInTheDocument(),
  );
  expect(screen.getByTestId('monitor-detail-9')).toBeInTheDocument();
  expect(screen.getByTestId('monitor-expand-9')).toHaveAttribute('aria-expanded', 'true');
  await waitFor(() => expect(screen.getByTestId('monitor-history')).toHaveFocus());
});

it('无对话框时 Esc 仍收起详情并回焦展开按钮', async () => {
  const user = userEvent.setup();
  const monitor = makeMonitor({ id: 9, name: 'MySQL 3306', type: 'tcp' });
  apiMocks.monitors.mockResolvedValue(
    makeResponse({ monitors: [monitor], summary: summaryOf([monitor]) }),
  );
  apiMocks.monitorDetail.mockResolvedValue(makeDetail(monitor));
  renderTab();
  await user.click(await screen.findByTestId('monitor-expand-9'));
  expect(await screen.findByTestId('monitor-detail-9')).toBeInTheDocument();

  await user.keyboard('{Escape}');

  await waitFor(() => expect(screen.queryByTestId('monitor-detail-9')).not.toBeInTheDocument());
  await waitFor(() => expect(screen.getByTestId('monitor-expand-9')).toHaveFocus());
});

describe('服务 tab · 状态页限流提示（M17）', () => {
  const HINT = '每 IP 120 次/分钟；超限返回 429 与 Retry-After（等待秒数）。';

  async function openStatusDialog() {
    const monitor = makeMonitor();
    apiMocks.monitors.mockResolvedValue(
      makeResponse({ monitors: [monitor], summary: summaryOf([monitor]) }),
    );
    const user = userEvent.setup();
    renderTab();
    await screen.findByTestId('monitor-row-1');
    await user.click(screen.getByTestId('action-status-page'));
    return screen.findByTestId('dialog-status-page');
  }

  it('正常加载：底部说明区显示限流提示，Retry-After 使用等宽字体', async () => {
    const dialog = await openStatusDialog();
    const hint = await within(dialog).findByTestId('status-page-rate-limit-hint');
    expect(hint.textContent).toBe(HINT);
    expect(hint).toHaveClass('text-meta', 'text-dim');
    const code = hint.querySelector('code');
    expect(code).toHaveTextContent('Retry-After');
    expect(code).toHaveClass('font-mono');
    expect(dialog).toHaveTextContent(
      '没有监控项时状态页显示「暂无监控」；暂停与环境不支持的监控不显示。',
    );
  });

  it('加载中：提示与加载文案同时显示', async () => {
    apiMocks.statusPage.mockReturnValue(new Promise(() => {}));
    const dialog = await openStatusDialog();
    expect(await within(dialog).findByText('正在加载状态页设置…')).toBeInTheDocument();
    const hint = within(dialog).getByTestId('status-page-rate-limit-hint');
    expect(hint.textContent).toBe(HINT);
  });

  it('加载失败：提示不遮挡错误条与重试', async () => {
    apiMocks.statusPage.mockRejectedValue(new Error('服务不可用'));
    const dialog = await openStatusDialog();
    expect(await within(dialog).findByText(/状态页设置加载失败：/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: '重试' })).toBeInTheDocument();
    const hint = within(dialog).getByTestId('status-page-rate-limit-hint');
    expect(hint.textContent).toBe(HINT);
  });
});

function statusEventFixture(overrides: Record<string, unknown> = {}) {
  return {
    id: 521,
    title: '定位事件',
    status: 'investigating',
    statusLabel: '调查中',
    scopeType: 'all',
    scopeMonitorIds: [],
    scopeGroup: '',
    scopeLabel: '全部服务',
    createdAt: '2026-12-08T00:00:00.000Z',
    updatedAt: '2026-12-08T00:00:00.000Z',
    resolvedAt: null,
    updates: [
      {
        status: 'investigating',
        statusLabel: '调查中',
        note: '正在排查',
        createdAt: '2026-12-08T00:00:00.000Z',
      },
    ],
    updateCount: 1,
    latestNote: '正在排查',
    latestAt: '2026-12-08T00:00:00.000Z',
    ...overrides,
  };
}

describe('服务 tab · 事件定位地址参数（U3 / N2-S4）', () => {
  it('合法 event：打开弹窗并定位、列表去重；关闭弹窗 replace 清参', async () => {
    const user = userEvent.setup();
    const target = statusEventFixture();
    apiMocks.monitors.mockResolvedValue(
      makeResponse({ monitors: [makeMonitor()], summary: summaryOf([makeMonitor()]) }),
    );
    apiMocks.statusEvents.mockResolvedValue({
      data: [target],
      pagination: { page: 1, pageSize: 20, total: 1, totalPages: 1, hasMore: false },
    });
    apiMocks.statusEvent.mockResolvedValue({ data: target });
    renderWithProviders(
      <>
        <ServicesTab active />
        <LocationSearch />
      </>,
      { route: '/monitor/services?event=521' },
    );
    expect(await screen.findByTestId('status-event-locate-row')).toHaveTextContent('定位事件');
    expect(screen.getByTestId('location-search')).toHaveTextContent('event=521');
    expect(apiMocks.statusEvent).toHaveBeenCalledTimes(1);
    expect(apiMocks.statusEvent.mock.calls[0][0]).toBe(521);
    // 定位块默认展开进展记录；列表不重复同一事件。
    expect(screen.getByTestId('status-event-locate-row')).toHaveTextContent('正在排查');
    expect(screen.getAllByText('定位事件')).toHaveLength(1);
    // 关闭弹窗（页脚按钮）→ eventsOpen=false 且 replace 清 event 参数。
    await user.click(
      within(screen.getByTestId('dialog-status-events')).getAllByRole('button', {
        name: '关闭',
      })[0],
    );
    await waitFor(() => expect(screen.getByTestId('location-search')).toHaveTextContent(''));
    expect(screen.queryByTestId('dialog-status-events')).toBeNull();
  });
});

describe('服务 tab · 事件定位地址参数（非法 / 404 / 重新打开）', () => {
  it('非法 event（前导零等）：静默剔除且不开弹窗、不发单条请求', async () => {
    apiMocks.monitors.mockResolvedValue(makeResponse());
    renderWithProviders(
      <>
        <ServicesTab active />
        <LocationSearch />
      </>,
      { route: '/monitor/services?event=0521&q=nas' },
    );
    await waitFor(() => expect(screen.getByTestId('location-search')).toHaveTextContent('q=nas'));
    expect(screen.queryByTestId('dialog-status-events')).toBeNull();
    expect(screen.queryByTestId('status-event-locate')).toBeNull();
    expect(apiMocks.statusEvent).not.toHaveBeenCalled();
  });

  it('事件不存在（404）：弹窗内提示「事件不存在或超出保留期」，不报错', async () => {
    apiMocks.monitors.mockResolvedValue(makeResponse());
    apiMocks.statusEvent.mockRejectedValue(Object.assign(new Error('事件不存在'), { status: 404 }));
    renderWithProviders(
      <>
        <ServicesTab active />
        <LocationSearch />
      </>,
      { route: '/monitor/services?event=521' },
    );
    expect(await screen.findByTestId('status-event-locate-missing')).toHaveTextContent(
      '事件不存在或超出保留期',
    );
  });

  it('关闭后从工具条再次打开：地址无 event，普通列表无定位槽', async () => {
    const user = userEvent.setup();
    const target = statusEventFixture();
    apiMocks.monitors.mockResolvedValue(
      makeResponse({ monitors: [makeMonitor()], summary: summaryOf([makeMonitor()]) }),
    );
    apiMocks.statusEvent.mockResolvedValue({ data: target });
    renderWithProviders(
      <>
        <ServicesTab active />
        <LocationSearch />
      </>,
      { route: '/monitor/services?event=521' },
    );
    await screen.findByTestId('status-event-locate');
    await user.click(
      within(screen.getByTestId('dialog-status-events')).getAllByRole('button', {
        name: '关闭',
      })[0],
    );
    await waitFor(() => expect(screen.getByTestId('location-search')).toHaveTextContent(''));
    await user.click(screen.getByTestId('action-status-events'));
    expect(await screen.findByTestId('dialog-status-events')).toBeInTheDocument();
    expect(screen.queryByTestId('status-event-locate')).toBeNull();
    expect(screen.queryByTestId('status-event-locate-row')).toBeNull();
  });
});
