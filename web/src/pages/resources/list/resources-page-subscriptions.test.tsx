import { describe, expect, it, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { useLocation } from 'react-router-dom';
import userEvent from '@testing-library/user-event';
import ResourcesPage from '@/pages/resources/resources-page';
import { RESOURCE_CARD_GRID_CLASS } from '@/components/common/resource-card-grid';
import { renderWithProviders } from '@/test/utils';
import { toast } from '@/lib/toast';

const apiMocks = vi.hoisted(() => ({
  resources: vi.fn(),
  settings: vi.fn(),
  subscriptionChecks: vi.fn(),
  validateResources: vi.fn(),
  mcpServers: vi.fn(),
  createSubscription: vi.fn(),
  subscription: vi.fn(),
  setSubscriptionEnabled: vi.fn(),
  runSubscriptionCheck: vi.fn(),
  deleteSubscription: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

/** 本地 2027-03-15 中午，避免时区把日期推到前后一天。 */
const EXPIRE_MS = new Date(2027, 2, 15, 12, 0, 0).getTime();

const subscriptionItem = {
  subscriptionId: 'sub_01home',
  name: 'sub-home',
  displayName: '家庭订阅',
  source: 'remote',
  mergeSources: '',
  host: 'sub.example.com',
  enabled: true,
  status: 'ok',
  statusLabel: '正常',
  checkState: 'ok',
  attention: { any: false, flowHit: false, expireHit: false, reasons: [] },
  traffic: { noFlow: false, present: true, used: 1024, total: 2048, percent: 50, stale: false },
  expire: {
    known: true,
    expired: false,
    daysLeft: 12,
    noExpiry: false,
    stale: false,
    value: EXPIRE_MS,
  },
  ttfb: { recent: 120, median: 120, sampleCount: 3 },
  lastSuccessAt: new Date(Date.now() - 3_600_000).toISOString(),
  latest: null,
};

const PAGINATION = { page: 1, pageSize: 50, total: 0, totalPages: 1, hasMore: false };

function group(total: number, enabled: number, disabled: number, thirdParty: number) {
  return { total, enabled, disabled, thirdParty };
}

function statsOf() {
  return {
    total: 0,
    enabled: 0,
    disabled: 0,
    thirdParty: 0,
    kinds: {
      rules: 0,
      tvbox_json: 0,
      legado_book_source: 0,
      opml: 0,
      raw: 0,
      ai_model: 0,
    },
    ruleTypes: { proxy: 0, replace: 0, toc: 0 },
    byKind: {
      rules: group(0, 0, 0, 0),
      tvbox_json: group(0, 0, 0, 0),
      legado_book_source: group(0, 0, 0, 0),
      opml: group(0, 0, 0, 0),
      raw: group(0, 0, 0, 0),
      ai_model: group(0, 0, 0, 0),
    },
    byRuleType: {
      proxy: group(0, 0, 0, 0),
      replace: group(0, 0, 0, 0),
      toc: group(0, 0, 0, 0),
    },
    aiTypes: {
      chat: 0,
      embedding: 0,
      rerank: 0,
      tts: 0,
      asr: 0,
      image: 0,
      video: 0,
      moderation: 0,
    },
    aiEnabled: { all: 0, on: 0, off: 0 },
  };
}

interface ChecksPagination {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

function checksPayloadOf(
  items: unknown[],
  summary: Record<string, number> = { total: items.length },
  pagination: ChecksPagination = {
    page: 1,
    pageSize: 50,
    total: items.length,
    totalPages: Math.max(1, Math.ceil(items.length / 50)),
  },
) {
  return {
    data: items,
    pagination: { ...pagination, hasMore: pagination.page < pagination.totalPages },
    meta: {
      engineReady: true,
      summary,
      lastCheckedAt: '2026-11-26T08:00:00.000Z',
      settings: { autoEnabled: false, intervalHours: 24, flowThreshold: 80, expireDays: 3 },
      auto: { enabled: false, intervalHours: 24, lastRunAt: '', nextRunAt: '', dueInSeconds: null },
      activeRun: null,
      generatedAt: '2026-11-26T08:00:00.000Z',
    },
  };
}

function matchesSubscriptionQuery(item: typeof subscriptionItem, query: string): boolean {
  const keyword = query.trim().toLowerCase();
  if (!keyword) return true;
  return [item.displayName, item.name, item.host].some((value) =>
    value.toLowerCase().includes(keyword),
  );
}

function mockSubscriptionList(
  items: Array<typeof subscriptionItem>,
  summary: Record<string, number> = { total: items.length },
): void {
  apiMocks.subscriptionChecks.mockImplementation((params: Record<string, unknown> = {}) => {
    const page = typeof params.page === 'number' ? params.page : 1;
    const pageSize = typeof params.pageSize === 'number' ? params.pageSize : 50;
    const q = typeof params.q === 'string' ? params.q : '';
    const filtered = items.filter((item) => matchesSubscriptionQuery(item, q));
    const start = (page - 1) * pageSize;
    return Promise.resolve(
      checksPayloadOf(filtered.slice(start, start + pageSize), summary, {
        page,
        pageSize,
        total: filtered.length,
        totalPages: Math.max(1, Math.ceil(filtered.length / pageSize)),
      }),
    );
  });
}

const checksPayload = checksPayloadOf([subscriptionItem], { total: 1, ok: 1 });

function resetDefaults(): void {
  vi.clearAllMocks();
  apiMocks.resources.mockResolvedValue({
    data: [],
    pagination: { ...PAGINATION, total: 0 },
    meta: { stats: statsOf() },
  });
  apiMocks.settings.mockResolvedValue({ data: { settings: {} } });
  apiMocks.subscriptionChecks.mockResolvedValue(checksPayload);
  apiMocks.validateResources.mockResolvedValue({
    data: [],
    pagination: PAGINATION,
    meta: { summary: {} },
  });
  apiMocks.mcpServers.mockResolvedValue({
    data: [],
    pagination: { ...PAGINATION, total: 0 },
    meta: {
      baseUrl: 'https://deck.example.com',
      urlSource: 'setting',
      publicUrlAvailable: true,
      warning: null,
      configuredInvalid: false,
      builtin: undefined,
      builtinCount: 0,
      serverCount: 0,
      stats: { total: 0, enabled: 0, builtin: 0, tools: 0 },
    },
  });
  apiMocks.createSubscription.mockResolvedValue({
    data: { subscription: { name: 'new-sub' } },
  });
  apiMocks.subscription.mockResolvedValue({
    data: {
      id: 'sub-home',
      name: 'sub-home',
      displayName: '家庭订阅',
      source: 'remote',
      host: 'sub.example.com',
      enabled: true,
      hasAccessToken: false,
      processCount: 0,
    },
  });
  apiMocks.setSubscriptionEnabled.mockResolvedValue({ data: { subscription: {} } });
  apiMocks.runSubscriptionCheck.mockResolvedValue({
    data: { id: 'run-1', status: 'queued', progress: { percent: 0 } },
  });
  apiMocks.deleteSubscription.mockResolvedValue({ engineSyncPending: false });
}

function LocationProbe() {
  const location = useLocation();
  return <span data-testid="location">{`${location.pathname}${location.search}`}</span>;
}

function renderSubscriptions(route: string) {
  return renderWithProviders(
    <>
      <ResourcesPage />
      <LocationProbe />
    </>,
    { route },
  );
}

function expectSharedGridClass(element: Element | null): void {
  expect(element).not.toBeNull();
  for (const token of RESOURCE_CARD_GRID_CLASS.split(' ')) {
    expect(element?.classList.contains(token), `栅格包含共享类 ${token}`).toBe(true);
  }
}

/** 订阅卡 footer：启停在卡头，体检/删除/编辑直接可点；不再跳聚合或体检页。 */
function expectSubscriptionCardActions(card: HTMLElement): void {
  const check = within(card).getByRole('button', { name: '体检订阅 家庭订阅' });
  expect(check.getAttribute('title')).toBe('体检');
  expect(check.querySelector('svg')?.getAttribute('class')).toContain('size-4');
  expect(within(card).getByRole('button', { name: '删除订阅 家庭订阅' })).toBeInTheDocument();
  const edit = within(card).getByRole('link', { name: '编辑订阅 家庭订阅' });
  expect(edit).toHaveAttribute('href', '/subscriptions/sub_01home');
  const toggle = within(card).getByRole('switch', { name: '停用订阅 家庭订阅' });
  expect(toggle).toHaveAttribute('aria-checked', 'true');
  expect(within(card).queryByRole('link', { name: /管理订阅|查看订阅体检/ })).toBeNull();
}

describe('/subscriptions 订阅卡', () => {
  beforeEach(resetDefaults);

  it('顶部渲染订阅卡，显示流量/到期日期/响应/最近成功，与资源卡同栅格', async () => {
    renderSubscriptions('/subscriptions');
    const cards = await screen.findByTestId('subscriptions-cards-grid');
    const card = screen.getByTestId('subscription-card-sub-home');
    expectSharedGridClass(cards);
    expect(cards.contains(card)).toBe(true);
    expect(card.classList.contains('sd-card')).toBe(true);
    expect(card).toHaveAttribute('data-kind', 'subscription');
    expect(card.textContent).toContain('家庭订阅');
    expect(card.textContent).toContain('sub.example.com');
    expect(card.textContent).toContain('1.0 KB / 2.0 KB · 50.0%');
    expect(card.textContent).toContain('2027/03/15');
    expect(card.textContent).toContain('120 ms');
    expect(card.textContent).toContain('最近成功');
    expect(card.textContent).toContain('正常');

    const facts = screen.getByTestId('subscription-facts-sub-home');
    expect(within(facts).getByText('流量')).toBeInTheDocument();
    expect(within(facts).getByText('到期')).toBeInTheDocument();
    expect(within(facts).getByText('响应')).toBeInTheDocument();
    expect(within(facts).getByText('2027/03/15')).toHaveAttribute('title', '12 天后到期');
    // 旧下方面板/表格不再渲染，信息只在卡片与顶部统计。
    expect(screen.queryByTestId('subscription-checks-panel')).toBeNull();
    expect(screen.queryByTestId('subscription-checks-table')).toBeNull();
    expect(screen.queryByText('代理订阅体检')).toBeNull();

    expectSubscriptionCardActions(card);
  });

  it('本地订阅无 host 时显示「本地订阅」，不展示内部标识', async () => {
    apiMocks.subscriptionChecks.mockResolvedValue(
      checksPayloadOf(
        [
          {
            ...subscriptionItem,
            name: 'local-secret',
            displayName: '本地节点',
            source: 'local',
            host: '',
          },
        ],
        { total: 1, ok: 1 },
      ),
    );
    renderSubscriptions('/subscriptions');
    const card = await screen.findByTestId('subscription-card-local-secret');
    expect(card.textContent).toContain('本地节点');
    expect(card.textContent).toContain('本地订阅');
    expect(card.textContent).not.toContain('local-secret');
  });
});

describe('/subscriptions 三态来源（本地/合并）', () => {
  beforeEach(resetDefaults);

  it('本地保留 host/URL 时仍显示本地徽标与「本地订阅」', async () => {
    apiMocks.subscriptionChecks.mockResolvedValue(
      checksPayloadOf(
        [
          {
            ...subscriptionItem,
            name: 'local-secret',
            displayName: '本地节点',
            source: 'local',
            host: 'local.example.com',
          },
        ],
        { total: 1, ok: 1 },
      ),
    );
    renderSubscriptions('/subscriptions');
    const card = await screen.findByTestId('subscription-card-local-secret');
    expect(within(card).getByText('本地')).toBeInTheDocument();
    expect(card.textContent).toContain('本地订阅');
    expect(card.textContent).not.toContain('远程');
  });

  it('合并订阅显示合并徽标、优先级描述与 host 路径', async () => {
    apiMocks.subscriptionChecks.mockResolvedValue(
      checksPayloadOf(
        [
          {
            ...subscriptionItem,
            name: 'merged',
            displayName: '合并订阅',
            source: 'remote',
            mergeSources: 'remoteFirst',
            host: 'merge.example.com',
          },
        ],
        { total: 1, ok: 1 },
      ),
    );
    renderSubscriptions('/subscriptions');
    const card = await screen.findByTestId('subscription-card-merged');
    expect(within(card).getByText('合并')).toBeInTheDocument();
    expect(card.textContent).toContain('合并来源（远程优先）');
    expect(card.textContent).toContain('merge.example.com');
  });
});

describe('/subscriptions 合并无 host 路径', () => {
  beforeEach(resetDefaults);

  it('合并无 host 时路径显示「合并来源」并保留优先级', async () => {
    apiMocks.subscriptionChecks.mockResolvedValue(
      checksPayloadOf(
        [
          {
            ...subscriptionItem,
            name: 'merged',
            displayName: '合并订阅',
            source: 'remote',
            mergeSources: 'localFirst',
            host: '',
          },
        ],
        { total: 1, ok: 1 },
      ),
    );
    renderSubscriptions('/subscriptions');
    const card = await screen.findByTestId('subscription-card-merged');
    expect(card.textContent).toContain('合并来源（本地优先）');
    expect(card.textContent).toContain('合并来源');
  });
});

describe('/subscriptions 新建入口', () => {
  beforeEach(resetDefaults);

  it('页头唯一新建入口进入 /subscriptions/new 独立页面', async () => {
    const user = userEvent.setup();
    renderSubscriptions('/subscriptions');
    await screen.findByTestId('subscription-card-sub-home');
    expect(screen.queryByRole('link', { name: 'AI 生成' })).toBeNull();
    const creates = screen.getAllByTestId('action-new-resource');
    expect(creates).toHaveLength(1);
    expect(creates[0].textContent).toBe('');
    expect(creates[0]).toHaveAttribute('aria-label', '新建代理订阅');
    expect(creates[0]).toHaveAttribute('title', '新建代理订阅');
    await user.click(creates[0]);
    await waitFor(() =>
      expect(screen.getByTestId('location').textContent).toBe('/subscriptions/new'),
    );
    expect(screen.queryByTestId('sheet-subscription')).toBeNull();
    // 类型页直达本类型创建：不出现资源类型选择器。
    expect(screen.queryByTestId('dialog-type-picker')).toBeNull();
  });

  it('?new=1 规范化到 /subscriptions/new 页面', async () => {
    renderSubscriptions('/subscriptions?new=1');
    await waitFor(() =>
      expect(screen.getByTestId('location').textContent).toBe('/subscriptions/new'),
    );
    expect(screen.queryByTestId('sheet-subscription')).toBeNull();
  });
});

const secondItem = {
  ...subscriptionItem,
  subscriptionId: 'sub_02office',
  name: 'sub-office',
  displayName: '办公室订阅',
  host: 'office.example.net',
};

function withTwoItems(): void {
  mockSubscriptionList([subscriptionItem, secondItem], { total: 2, ok: 2 });
}

describe('/subscriptions 搜索', () => {
  beforeEach(resetDefaults);

  it('搜索行提供名称/host 过滤与结果数，创建仍在右侧', async () => {
    withTwoItems();
    renderSubscriptions('/subscriptions');
    expect(await screen.findByTestId('subscription-card-sub-home')).toBeInTheDocument();
    expect(screen.getByTestId('subscription-card-sub-office')).toBeInTheDocument();
    expect(screen.getByRole('searchbox', { name: '搜索代理订阅' })).toHaveAttribute(
      'placeholder',
      '搜索名称或 host',
    );
    expect(screen.getByText('共 2 个订阅')).toBeInTheDocument();
    expect(screen.getAllByTestId('action-new-resource')).toHaveLength(1);
    expect(screen.getByTestId('action-refresh-toolbar')).toBeInTheDocument();
    expect(apiMocks.subscriptionChecks).toHaveBeenCalledWith(
      expect.objectContaining({ page: 1, pageSize: 50 }),
    );
  });

  it('按名称过滤由服务端搜索返回并同步结果数', async () => {
    withTwoItems();
    renderSubscriptions('/subscriptions?q=办公室');
    expect(await screen.findByTestId('subscription-card-sub-office')).toBeInTheDocument();
    expect(screen.queryByTestId('subscription-card-sub-home')).toBeNull();
    expect(screen.getByText('共 1 个订阅')).toBeInTheDocument();
    // 统计条「订阅」取全量 summary，不随搜索结果缩小。
    expect(screen.getByTestId('stat-subscriptions-total').textContent).toContain('2');
    expect(apiMocks.subscriptionChecks).toHaveBeenCalledWith(
      expect.objectContaining({ page: 1, pageSize: 50, q: '办公室' }),
    );
  });
});

describe('/subscriptions 搜索·内部名与空态', () => {
  beforeEach(resetDefaults);

  it('按内部名称与 host 同样命中', async () => {
    withTwoItems();
    const first = renderSubscriptions('/subscriptions?q=sub-home');
    expect(await screen.findByTestId('subscription-card-sub-home')).toBeInTheDocument();
    expect(screen.queryByTestId('subscription-card-sub-office')).toBeNull();
    first.unmount();

    const second = renderSubscriptions('/subscriptions?q=office.example.net');
    expect(await screen.findByTestId('subscription-card-sub-office')).toBeInTheDocument();
    expect(screen.queryByTestId('subscription-card-sub-home')).toBeNull();
    second.unmount();
  });

  it('搜索无命中显示明确空态，清除搜索恢复全部卡片且不重复创建入口', async () => {
    const user = userEvent.setup();
    withTwoItems();
    renderSubscriptions('/subscriptions?q=no-such-sub');
    const empty = await screen.findByTestId('state-filtered-empty');
    expect(empty.textContent).toContain('没有匹配的代理订阅。');
    expect(screen.queryByTestId('subscriptions-cards-grid')).toBeNull();
    expect(screen.queryByTestId('empty-state-panel')).toBeNull();
    expect(screen.getAllByTestId('action-new-resource')).toHaveLength(1);

    await user.click(screen.getByTestId('action-clear-subscription-search'));
    expect(await screen.findByTestId('subscription-card-sub-home')).toBeInTheDocument();
    expect(screen.getByTestId('subscription-card-sub-office')).toBeInTheDocument();
    expect(screen.queryByTestId('state-filtered-empty')).toBeNull();
  });
});

describe('/subscriptions 服务端分页与统计', () => {
  beforeEach(resetDefaults);

  it('统计条总数/启用/异常取 meta.summary 全量计数，节点显示 —', async () => {
    mockSubscriptionList([subscriptionItem], { total: 9, enabled: 7, attention: 2 });
    renderSubscriptions('/subscriptions');
    expect(await screen.findByTestId('subscription-card-sub-home')).toBeInTheDocument();
    expect(screen.getByTestId('stat-subscriptions-total').textContent).toContain('9');
    expect(screen.getByTestId('stat-subscriptions-attention').textContent).toContain('2');
    expect(screen.getByTestId('stat-subscriptions-enabled').textContent).toContain('7');
    expect(screen.getByTestId('stat-subscriptions-enabled').textContent).not.toContain(
      '统计不可用',
    );
    expect(screen.getByTestId('stat-subscriptions-nodes').textContent).toContain('—');
  });

  it('summary 缺少 enabled 时启用显示 — 与统计不可用', async () => {
    mockSubscriptionList([subscriptionItem], { total: 9, attention: 2 });
    renderSubscriptions('/subscriptions');
    expect(await screen.findByTestId('subscription-card-sub-home')).toBeInTheDocument();
    expect(screen.getByTestId('stat-subscriptions-enabled').textContent).toContain('—');
    expect(screen.getByTestId('stat-subscriptions-enabled').textContent).toContain('统计不可用');
  });
});

describe('/subscriptions 翻页与统计', () => {
  beforeEach(resetDefaults);

  it('翻页写入 URL page 并向服务端请求对应页', async () => {
    const user = userEvent.setup();
    apiMocks.subscriptionChecks.mockImplementation((params: Record<string, unknown> = {}) => {
      const page = typeof params.page === 'number' ? params.page : 1;
      const item = {
        ...subscriptionItem,
        subscriptionId: `sub_0${page}`,
        name: `sub-${page}`,
        displayName: `订阅${page}`,
        host: `sub${page}.example.com`,
      };
      return Promise.resolve(
        checksPayloadOf(
          [item],
          { total: 120, attention: 2 },
          {
            page,
            pageSize: 50,
            total: 120,
            totalPages: 3,
          },
        ),
      );
    });
    renderSubscriptions('/subscriptions');
    expect(await screen.findByTestId('subscription-card-sub-1')).toBeInTheDocument();
    const pagination = screen.getByTestId('list-pagination');
    expect(pagination.textContent).toContain('共 120 个 · 第 1/3 页 · 每页 50 个');
    expect(screen.getByTestId('list-pagination-prev')).toBeDisabled();
    expect(screen.getByText('共 120 个订阅')).toBeInTheDocument();

    await user.click(screen.getByTestId('list-pagination-next'));
    expect(await screen.findByTestId('subscription-card-sub-2')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByTestId('location').textContent).toBe('/subscriptions?page=2'),
    );
    expect(apiMocks.subscriptionChecks).toHaveBeenCalledWith(
      expect.objectContaining({ page: 2, pageSize: 50 }),
    );
  });
});

describe('/subscriptions 越界页恢复', () => {
  beforeEach(resetDefaults);

  it('越界页自动回末页并重新请求，不显示空态', async () => {
    apiMocks.subscriptionChecks.mockImplementation((params: Record<string, unknown> = {}) => {
      const page = typeof params.page === 'number' ? params.page : 1;
      const item = {
        ...subscriptionItem,
        subscriptionId: `sub_0${page}`,
        name: `sub-${page}`,
        displayName: `订阅${page}`,
      };
      return Promise.resolve(
        checksPayloadOf(
          page > 3 ? [] : [item],
          { total: 120 },
          {
            page,
            pageSize: 50,
            total: 120,
            totalPages: 3,
          },
        ),
      );
    });
    renderSubscriptions('/subscriptions?page=5');
    expect(await screen.findByTestId('subscription-card-sub-3')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByTestId('location').textContent).toBe('/subscriptions?page=3'),
    );
  });
});

describe('/subscriptions 空态与搜索重置', () => {
  beforeEach(resetDefaults);

  it('空集合时删除 page 并显示无订阅空态', async () => {
    apiMocks.subscriptionChecks.mockImplementation(() =>
      Promise.resolve(
        checksPayloadOf(
          [],
          { total: 0 },
          {
            page: 1,
            pageSize: 50,
            total: 0,
            totalPages: 1,
          },
        ),
      ),
    );
    renderSubscriptions('/subscriptions?page=5');
    await waitFor(() => {
      expect(screen.getByTestId('location').textContent).toBe('/subscriptions');
      expect(screen.getByTestId('state-empty')).toBeInTheDocument();
      expect(screen.getByText('暂无代理订阅。')).toBeInTheDocument();
    });
    expect(apiMocks.subscriptionChecks).toHaveBeenCalledWith(
      expect.objectContaining({ page: 5, pageSize: 50 }),
    );
    expect(apiMocks.subscriptionChecks).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 1, pageSize: 50 }),
    );
  });

  it('搜索变化删除 URL page 并从第 1 页重新查询', async () => {
    const user = userEvent.setup();
    mockSubscriptionList([subscriptionItem, secondItem], { total: 2 });
    renderSubscriptions('/subscriptions?page=2');
    expect(await screen.findByTestId('subscription-card-sub-home')).toBeInTheDocument();
    const search = screen.getByRole('searchbox', { name: '搜索代理订阅' });
    await user.type(search, '家庭');
    await waitFor(
      () =>
        expect(screen.getByTestId('location').textContent).toBe(
          '/subscriptions?q=%E5%AE%B6%E5%BA%AD',
        ),
      { timeout: 2000 },
    );
    await waitFor(() =>
      expect(apiMocks.subscriptionChecks).toHaveBeenCalledWith(
        expect.objectContaining({ page: 1, pageSize: 50, q: '家庭' }),
      ),
    );
  });
});

describe('/subscriptions 卡片直连操作', () => {
  beforeEach(resetDefaults);

  it('卡头开关停用订阅并刷新订阅体检数据', async () => {
    const user = userEvent.setup();
    renderSubscriptions('/subscriptions');
    const card = await screen.findByTestId('subscription-card-sub-home');
    const before = apiMocks.subscriptionChecks.mock.calls.length;
    await user.click(within(card).getByRole('switch', { name: '停用订阅 家庭订阅' }));
    await waitFor(() =>
      expect(apiMocks.setSubscriptionEnabled).toHaveBeenCalledWith('sub_01home', false),
    );
    await waitFor(() =>
      expect(apiMocks.subscriptionChecks.mock.calls.length).toBeGreaterThan(before),
    );
    expect(apiMocks.deleteSubscription).not.toHaveBeenCalled();
  });

  it('启停请求进行中开关禁用并标记 aria-busy', async () => {
    const user = userEvent.setup();
    let resolveToggle!: (value: unknown) => void;
    apiMocks.setSubscriptionEnabled.mockReturnValue(
      new Promise((resolve) => {
        resolveToggle = resolve;
      }),
    );
    renderSubscriptions('/subscriptions');
    const card = await screen.findByTestId('subscription-card-sub-home');
    const toggle = within(card).getByRole('switch', { name: '停用订阅 家庭订阅' });
    await user.click(toggle);
    await waitFor(() => expect(toggle).toBeDisabled());
    expect(toggle).toHaveAttribute('aria-busy', 'true');
    resolveToggle({ ok: true });
    await waitFor(() => expect(toggle).toBeEnabled());
  });
});

describe('/subscriptions 卡片体检、编辑与删除', () => {
  beforeEach(resetDefaults);

  it('体检按钮直接运行体检并刷新订阅数据', async () => {
    const user = userEvent.setup();
    renderSubscriptions('/subscriptions');
    const card = await screen.findByTestId('subscription-card-sub-home');
    const before = apiMocks.subscriptionChecks.mock.calls.length;
    await user.click(within(card).getByRole('button', { name: '体检订阅 家庭订阅' }));
    await waitFor(() => expect(apiMocks.runSubscriptionCheck).toHaveBeenCalledWith('sub_01home'));
    await waitFor(() =>
      expect(apiMocks.subscriptionChecks.mock.calls.length).toBeGreaterThan(before),
    );
  });

  it('编辑跳转到独立编辑页面，不再打开 Sheet', async () => {
    const user = userEvent.setup();
    renderSubscriptions('/subscriptions');
    const card = await screen.findByTestId('subscription-card-sub-home');
    await user.click(within(card).getByRole('link', { name: '编辑订阅 家庭订阅' }));
    await waitFor(() =>
      expect(screen.getByTestId('location').textContent).toBe('/subscriptions/sub_01home'),
    );
    expect(screen.queryByTestId('sheet-subscription')).toBeNull();
    expect(apiMocks.subscription).not.toHaveBeenCalled();
  });

  it('删除先确认，确认后调用删除并关闭确认框', async () => {
    const user = userEvent.setup();
    renderSubscriptions('/subscriptions');
    const card = await screen.findByTestId('subscription-card-sub-home');
    await user.click(within(card).getByRole('button', { name: '删除订阅 家庭订阅' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain('删除订阅「家庭订阅」？');
    await user.click(within(dialog).getByRole('button', { name: '删除订阅' }));
    await waitFor(() => expect(apiMocks.deleteSubscription).toHaveBeenCalledWith('sub_01home'));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });
});

describe('/subscriptions 刷新', () => {
  beforeEach(resetDefaults);

  it('页面刷新按钮重新查询订阅体检数据', async () => {
    const user = userEvent.setup();
    renderSubscriptions('/subscriptions');
    await screen.findByTestId('subscription-card-sub-home');
    const before = apiMocks.subscriptionChecks.mock.calls.length;
    await user.click(screen.getByTestId('action-refresh-toolbar'));
    await waitFor(() =>
      expect(apiMocks.subscriptionChecks.mock.calls.length).toBeGreaterThan(before),
    );
  });
});

describe('/subscriptions 加载、失败与空态', () => {
  beforeEach(resetDefaults);

  it('加载中显示卡片骨架，失败显示错误与重试，不渲染下方面板', async () => {
    apiMocks.subscriptionChecks.mockReturnValue(new Promise(() => {}));
    const view = renderSubscriptions('/subscriptions');
    const loading = await screen.findByTestId('state-loading');
    expect(loading.getAttribute('aria-busy')).toBe('true');
    expect(loading.getAttribute('aria-label')).toBe('正在加载代理订阅');
    expect(screen.queryByTestId('state-empty')).toBeNull();
    view.unmount();

    apiMocks.subscriptionChecks.mockReset();
    apiMocks.subscriptionChecks.mockRejectedValue(new Error('sub-down'));
    renderSubscriptions('/subscriptions');
    expect(await screen.findByText('代理订阅加载失败')).toBeInTheDocument();
    expect(screen.getByText(/sub-down/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();
    expect(screen.queryByText('代理订阅体检')).toBeNull();
  });

  it('空列表显示页面内空态，不出现第二个创建入口', async () => {
    apiMocks.subscriptionChecks.mockResolvedValue(checksPayloadOf([], { total: 0 }));
    renderSubscriptions('/subscriptions');
    expect(await screen.findByTestId('state-empty')).toBeInTheDocument();
    expect(screen.getByText('暂无代理订阅。')).toBeInTheDocument();
    expect(
      screen.getByText('点击右上角 + 新建代理订阅；卡片上可启停、体检、编辑或删除。'),
    ).toBeInTheDocument();
    expect(screen.queryByTestId('subscriptions-cards-grid')).toBeNull();
    expect(screen.queryByTestId('subscription-checks-table')).toBeNull();
    expect(screen.getAllByTestId('action-new-resource')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: '新建订阅' })).toBeNull();
    expect(screen.getByRole('link', { name: '前往聚合配置' })).toHaveAttribute(
      'href',
      '/aggregates?kind=substore',
    );
  });
});

describe('/subscriptions 引擎不可用降级与信号（R22）', () => {
  beforeEach(resetDefaults);

  it('engineReady=false 且已有列表时显示引擎横幅与设置链接，卡片字段保留', async () => {
    apiMocks.subscriptionChecks.mockResolvedValue({
      ...checksPayload,
      meta: { ...checksPayload.meta, engineReady: false },
    });
    renderSubscriptions('/subscriptions');
    const card = await screen.findByTestId('subscription-card-sub-home');
    expect(screen.getByText('订阅引擎不可用')).toBeInTheDocument();
    expect(screen.getByText('启停与删除只在本地生效；编辑需等引擎恢复。')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '去设置检查' })).toHaveAttribute(
      'href',
      '/settings?section=service',
    );
    expect(within(card).getByText('家庭订阅')).toBeInTheDocument();
    expect(within(card).getByText(/sub\.example\.com/)).toBeInTheDocument();
  });

  it('启停返回本地降级 warning 时显示 warn 提示并按响应更新卡片启用状态', async () => {
    const user = userEvent.setup();
    apiMocks.setSubscriptionEnabled.mockResolvedValueOnce({
      data: { subscription: { enabled: false }, warnings: ['engine_unavailable_local_only'] },
    });
    renderSubscriptions('/subscriptions');
    const card = await screen.findByTestId('subscription-card-sub-home');
    await user.click(within(card).getByRole('switch', { name: '停用订阅 家庭订阅' }));
    await waitFor(() =>
      expect(toast.warn).toHaveBeenCalledWith('订阅停用', '启停状态只在本地生效，引擎恢复后同步'),
    );
    await waitFor(() =>
      expect(within(card).getByRole('switch', { name: '启用订阅 家庭订阅' })).toHaveAttribute(
        'aria-checked',
        'false',
      ),
    );
  });

  it('删除返回待清理信号时提示引擎恢复后清理引擎副本', async () => {
    const user = userEvent.setup();
    apiMocks.deleteSubscription.mockResolvedValueOnce({ engineSyncPending: true });
    renderSubscriptions('/subscriptions');
    const card = await screen.findByTestId('subscription-card-sub-home');
    await user.click(within(card).getByRole('button', { name: '删除订阅 家庭订阅' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain(
      '本地配置、隐藏公开链接与体检历史会删除，并从聚合与整包配置移除；引擎恢复后再清理引擎副本。',
    );
    await user.click(within(dialog).getByRole('button', { name: '删除订阅' }));
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('订阅删除成功', '引擎恢复后清理引擎副本'),
    );
  });
});
