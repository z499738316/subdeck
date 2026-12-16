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
    await user.click(within(filtered).getByRole('button', { name: '清除搜索' }));
    expect(await screen.findByText('订阅 1')).toBeInTheDocument();
  });

  it('shows the existing empty state when there are no subscriptions', async () => {
    apiMocks.subscriptions.mockResolvedValue({
      data: [],
      pagination: { page: 1, pageSize: 50, total: 0, totalPages: 1, hasMore: false },
    });
    renderWithProviders(<SubscriptionsDialog open onOpenChange={() => {}} formats={[]} />, {
      route: '/aggregates',
    });
    expect(await screen.findByText('还没有代理订阅')).toBeInTheDocument();
    expect(screen.queryByTestId('subscriptions-pagination')).not.toBeInTheDocument();
  });
});
