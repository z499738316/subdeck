import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/utils';
import { SubscriptionsDialog } from './subscriptions-dialog';

const apiMocks = vi.hoisted(() => ({
  substoreOverview: vi.fn(),
  subscriptions: vi.fn(),
  subscriptionChecks: vi.fn(),
  setSubscriptionEnabled: vi.fn(),
  deleteSubscription: vi.fn(),
  createSubscription: vi.fn(),
  updateSubscription: vi.fn(),
  subscription: vi.fn(),
  previewSubscription: vi.fn(),
  subscriptionLink: vi.fn(),
  createCheckRun: vi.fn(),
  checkRun: vi.fn(),
  cancelCheckRun: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

function subscriptionItem(index: number) {
  return {
    id: `sub_${index}`,
    name: `sub-${index}`,
    displayName: `订阅 ${index}`,
    remark: '',
    source: 'remote',
    host: `sub${index}.example.com`,
    tag: [],
    noCache: false,
    noFlow: false,
    mergeSources: '',
    processCount: 1,
    enabled: true,
    link: null,
    hasAccessToken: false,
  };
}

function checksPayload(items: unknown[] = [], total = items.length) {
  return {
    data: items,
    pagination: { page: 1, pageSize: 200, total, totalPages: 1, hasMore: false },
    meta: {
      engineReady: true,
      summary: { total },
      lastCheckedAt: '',
      settings: { autoEnabled: false, intervalHours: 24, flowThreshold: 80, expireDays: 3 },
      auto: { enabled: false, intervalHours: 24, lastRunAt: '', nextRunAt: '', dueInSeconds: null },
      activeRun: null,
      generatedAt: '',
    },
  };
}

function mockSubscriptionsByPage() {
  apiMocks.subscriptions.mockImplementation(async (params: Record<string, unknown> = {}) => {
    const page = Number(params.page ?? 1);
    const q = typeof params.q === 'string' ? params.q : '';
    if (q) {
      return {
        data: q === 'sub-2' ? [subscriptionItem(2)] : [],
        pagination: {
          page: 1,
          pageSize: 50,
          total: q === 'sub-2' ? 1 : 0,
          totalPages: 1,
          hasMore: false,
        },
      };
    }
    return {
      data: page === 1 ? [subscriptionItem(1)] : [subscriptionItem(2)],
      pagination: { page, pageSize: 50, total: 60, totalPages: 2, hasMore: page < 2 },
    };
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.subscriptions.mockReset();
  apiMocks.substoreOverview.mockResolvedValue({
    data: { configured: true, reachable: true, error: '', collections: [], subscriptions: [] },
  });
  apiMocks.subscriptionChecks.mockResolvedValue(checksPayload());
});

describe('SubscriptionsDialog 服务端分页/搜索', () => {
  it('paginates and searches subscriptions on the server with reset page and empty state', async () => {
    const user = userEvent.setup();
    mockSubscriptionsByPage();
    renderWithProviders(<SubscriptionsDialog open onOpenChange={() => {}} formats={[]} />, {
      route: '/aggregates',
    });
    expect(await screen.findByText('订阅 1')).toBeInTheDocument();
    expect(apiMocks.subscriptions).toHaveBeenCalledWith({ page: 1, pageSize: 50 });
    const pagination = screen.getByTestId('subscriptions-pagination');
    expect(pagination.textContent).toContain('共 60 个');
    expect(pagination.textContent).toContain('第 1/2 页');
    expect(pagination.textContent).toContain('每页 50 个');

    await user.click(screen.getByTestId('subscriptions-pagination-next'));
    expect(await screen.findByText('订阅 2')).toBeInTheDocument();
    expect(apiMocks.subscriptions).toHaveBeenLastCalledWith({ page: 2, pageSize: 50 });

    const searchbox = screen.getByRole('searchbox', { name: '搜索订阅' });
    await user.type(searchbox, 'sub-2');
    await waitFor(() =>
      expect(apiMocks.subscriptions).toHaveBeenLastCalledWith({
        page: 1,
        pageSize: 50,
        q: 'sub-2',
      }),
    );
    expect((await screen.findAllByText('订阅 2')).length).toBeGreaterThan(0);

    await user.clear(searchbox);
    await user.type(searchbox, 'zzz');
    const filtered = await screen.findByTestId('subscriptions-filtered-empty');
    expect(filtered).toHaveTextContent('没有匹配的代理订阅。');
    expect(within(filtered).queryByRole('button', { name: '新建订阅' })).not.toBeInTheDocument();
    expect(within(filtered).getByRole('button', { name: '清除搜索' })).toBeInTheDocument();
    const toolbar = screen.getByText(/共 0 个订阅；密钥保存后不再显示。/).parentElement!;
    expect(within(toolbar).getAllByRole('button', { name: '新建订阅' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: '新建订阅' })).toHaveLength(1);
    await user.click(within(filtered).getByRole('button', { name: '清除搜索' }));
    expect(await screen.findByText('订阅 1')).toBeInTheDocument();
  });
});

describe('SubscriptionsDialog 空态单入口', () => {
  it('shows exactly one create entry in the truly empty state and opens the editor once', async () => {
    const user = userEvent.setup();
    apiMocks.subscriptions.mockResolvedValue({
      data: [],
      pagination: { page: 1, pageSize: 50, total: 0, totalPages: 1, hasMore: false },
    });
    renderWithProviders(<SubscriptionsDialog open onOpenChange={() => {}} formats={[]} />, {
      route: '/aggregates',
    });
    expect(await screen.findByText('还没有代理订阅')).toBeInTheDocument();
    const toolbar = screen.getByText(/共 0 个订阅；密钥保存后不再显示。/).parentElement!;
    expect(within(toolbar).queryByRole('button', { name: '新建订阅' })).not.toBeInTheDocument();
    expect(within(toolbar).getByRole('button', { name: '体检概览' })).toBeInTheDocument();
    expect(within(toolbar).getByRole('button', { name: '刷新' })).toBeInTheDocument();
    const createButtons = screen.getAllByRole('button', { name: '新建订阅' });
    expect(createButtons).toHaveLength(1);
    expect(screen.queryByTestId('subscriptions-pagination')).not.toBeInTheDocument();
    await user.click(createButtons[0]);
    expect(await screen.findByTestId('sheet-subscription')).toBeInTheDocument();
    expect(screen.getAllByTestId('sheet-subscription')).toHaveLength(1);
    expect(screen.getByRole('heading', { name: '新建代理订阅' })).toBeInTheDocument();
  });

  it('keeps a single toolbar create while loading', async () => {
    apiMocks.subscriptions.mockReturnValue(new Promise(() => undefined));
    renderWithProviders(<SubscriptionsDialog open onOpenChange={() => {}} formats={[]} />, {
      route: '/aggregates',
    });
    const loading = await screen.findByTestId('state-loading');
    expect(loading).toHaveAttribute('aria-label', '正在加载代理订阅');
    expect(screen.getAllByRole('button', { name: '新建订阅' })).toHaveLength(1);
    expect(screen.queryByText('还没有代理订阅')).not.toBeInTheDocument();
    expect(screen.queryByTestId('subscriptions-filtered-empty')).not.toBeInTheDocument();
  });

  it('keeps a single toolbar create on request error', async () => {
    apiMocks.subscriptions.mockRejectedValue(new Error('订阅加载失败'));
    renderWithProviders(<SubscriptionsDialog open onOpenChange={() => {}} formats={[]} />, {
      route: '/aggregates',
    });
    expect(await screen.findByText('订阅加载失败')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: '新建订阅' })).toHaveLength(1);
    expect(screen.queryByText('还没有代理订阅')).not.toBeInTheDocument();
  });
});

describe('SubscriptionsDialog 引擎错误', () => {
  it('keeps a single toolbar create on engine error', async () => {
    apiMocks.substoreOverview.mockResolvedValue({
      data: {
        configured: true,
        reachable: false,
        error: '订阅引擎不可达',
        collections: [],
        subscriptions: [],
      },
    });
    apiMocks.subscriptions.mockResolvedValue({
      data: [],
      pagination: { page: 1, pageSize: 50, total: 0, totalPages: 1, hasMore: false },
    });
    renderWithProviders(<SubscriptionsDialog open onOpenChange={() => {}} formats={[]} />, {
      route: '/aggregates',
    });
    expect(await screen.findByText('订阅引擎不可达')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '重试' })).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: '新建订阅' })).toHaveLength(1);
    expect(screen.queryByText('还没有代理订阅')).not.toBeInTheDocument();
  });
});
