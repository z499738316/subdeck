import { describe, expect, it, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation } from 'react-router-dom';
import type { McpServerView } from '@/lib/contracts/generated';
import ResourcesPage from '@/pages/resources/resources-page';
import { RESOURCE_CARD_GRID_CLASS } from '@/components/common/resource-card-grid';
import { renderWithProviders } from '@/test/utils';

const apiMocks = vi.hoisted(() => ({
  resources: vi.fn(),
  settings: vi.fn(),
  subscriptionChecks: vi.fn(),
  validateResources: vi.fn(),
  mcpServers: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

function LocationProbe() {
  const location = useLocation();
  return <span data-testid="location">{`${location.pathname}${location.search}`}</span>;
}

function server(
  partial: Partial<McpServerView> & { id: number; name: string; slug: string },
): McpServerView {
  return {
    builtin: false,
    locked: false,
    transport: 'http',
    host: 'deck.example.com',
    path: `/mcp/s/${partial.slug}`,
    directPath: `/mcp/s/${partial.slug}`,
    url: `https://deck.example.com/mcp/s/${partial.slug}`,
    urlSource: 'request',
    publicUrlAvailable: true,
    warning: null,
    directEnabled: true,
    enabled: true,
    allowPrivate: false,
    envCount: 0,
    headerCount: 0,
    hasConfig: true,
    timeout: 30_000,
    lastCheckStatus: 'ok',
    lastCheckAt: '2026-11-10T10:00:00.000Z',
    lastError: '',
    lastErrorCode: '',
    toolCacheAt: '2026-11-10T10:00:00.000Z',
    toolCount: 4,
    tokenCount: 2,
    activeTokenCount: 1,
    expiredTokenCount: 1,
    revokedTokenCount: 0,
    health: { status: 'on', lastCheckAt: '2026-11-10T10:00:00.000Z', lastError: '', toolCount: 4 },
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...partial,
  };
}

const builtin = server({
  id: 0,
  name: 'subdeck',
  slug: 'subdeck',
  builtin: true,
  locked: true,
  directPath: '/mcp/s/subdeck',
});

const github = server({ id: 2, name: 'GitHub MCP', slug: 'github-mcp' });
const weather = server({ id: 3, name: '天气 MCP', slug: 'weather' });

const ruleResource = {
  id: 11,
  slug: 'r-11',
  name: '示例规则',
  kind: 'rules' as const,
  ruleType: '' as const,
  behavior: 'classical',
  format: 'text',
  interval: 86400,
  description: '',
  sourceUrl: '',
  sourceAutoUpdate: false,
  sourceInterval: 21600,
  sourceSyncedAt: '',
  sourceCheckedAt: '',
  sourceError: '',
  ai: null,
  tvbox: null,
  enabled: true,
  revision: 1,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  stats: {},
};

const MCP_PAGINATION = { page: 1, pageSize: 200, total: 1, totalPages: 1, hasMore: false };

const listPayload = {
  data: [github],
  pagination: MCP_PAGINATION,
  meta: {
    baseUrl: 'https://deck.example.com',
    urlSource: 'setting',
    publicUrlAvailable: true,
    warning: null,
    configuredInvalid: false,
    builtin,
    builtinCount: 1,
    serverCount: 1,
  },
};

/** 本地 2027-03-15 中午，避免时区把日期推到前后一天。 */
const EXPIRE_MS = new Date(2027, 2, 15, 12, 0, 0).getTime();

const subscriptionItem = {
  name: 'sub-home',
  displayName: '家庭订阅',
  source: 'remote',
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

const PAGINATION = { page: 1, pageSize: 200, total: 0, totalPages: 0, hasMore: false };

function checksPayload(items: unknown[], total = items.length) {
  return {
    data: items,
    pagination: { ...PAGINATION, total },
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

function chipText(testId: string): string {
  return screen.getByTestId(testId).closest('button')?.textContent ?? '';
}

function resetDefaults(): void {
  vi.clearAllMocks();
  apiMocks.resources.mockResolvedValue({
    data: [ruleResource],
    pagination: { ...PAGINATION, total: 1 },
  });
  apiMocks.settings.mockResolvedValue({ data: { settings: {} } });
  apiMocks.subscriptionChecks.mockResolvedValue(checksPayload([], 1));
  apiMocks.validateResources.mockResolvedValue({
    data: [],
    pagination: PAGINATION,
    meta: { summary: {} },
  });
  apiMocks.mcpServers.mockResolvedValue(listPayload);
}

const aiResource = {
  ...ruleResource,
  id: 21,
  slug: 'ai-all',
  name: 'AI 全部卡',
  kind: 'ai_model' as const,
  ai: {
    protocol: 'anthropic',
    endpoints: [{ type: 'anthropic', path: '/v1/messages', method: 'POST' }],
    baseUrl: 'https://api.example.com',
    model: 'glm-4.6',
    modelType: 'chat',
    capabilities: ['text'],
    typeConfig: {},
    limits: {},
    auth: 'auto',
    allowPrivate: false,
    thinkingPolicy: '',
    hasKey: true,
    budget: {},
    keyStrategy: '',
    pricing: {},
  },
};

describe('「全部」列表·MCP 纳入与统一卡片', () => {
  beforeEach(resetDefaults);

  it('renders builtin + external MCP cards inside the shared resource grid', async () => {
    renderWithProviders(<ResourcesPage />, { route: '/' });
    expect(await screen.findByTestId('mcp-builtin-card')).toBeInTheDocument();
    expect(screen.getByTestId('mcp-server-card-2')).toBeInTheDocument();
    expect(screen.getByTestId('card-rules-11')).toBeInTheDocument();

    const grid = screen.getByTestId('resources-grid');
    for (const token of RESOURCE_CARD_GRID_CLASS.split(' ')) {
      expect(grid.classList.contains(token), `栅格包含共享类 ${token}`).toBe(true);
    }
    for (const testId of ['mcp-builtin-card', 'mcp-server-card-2']) {
      const card = screen.getByTestId(testId);
      expect(card.closest('[data-testid="resources-grid"]'), testId).not.toBeNull();
      expect(card.classList.contains('sd-card'), testId).toBe(true);
      expect(card).toHaveAttribute('data-kind', 'mcp');
    }
    expect(chipText('filter-all')).toBe('全部4');
    expect(screen.getByText('3 个结果')).toBeInTheDocument();
    expect(document.querySelector('.sd-scene-pill')).toBeNull();
  });

  it('「全部」页 AI 模型卡使用 AiClusterCard，而不是通用资源卡', async () => {
    apiMocks.resources.mockResolvedValue({
      data: [ruleResource, aiResource],
      pagination: { ...PAGINATION, total: 2 },
    });
    renderWithProviders(<ResourcesPage />, { route: '/' });
    const card = await screen.findByTestId('ai-cluster-card-21');
    expect(card).toHaveAttribute('data-kind', 'ai_model');
    expect(card.textContent).toContain('1 个模型');
    expect(screen.queryByTestId('card-ai_model-21')).toBeNull();
  });

  it('filters external MCP with the same search term and hides builtin while searching', async () => {
    apiMocks.mcpServers.mockResolvedValue({
      ...listPayload,
      data: [github, weather],
      pagination: { ...MCP_PAGINATION, total: 2, totalPages: 1 },
    });
    await renderWithProviders(<ResourcesPage />, { route: '/?q=weather' });
    expect(await screen.findByTestId('mcp-server-card-3')).toBeInTheDocument();
    expect(screen.queryByTestId('mcp-server-card-2')).toBeNull();
    expect(screen.queryByTestId('mcp-builtin-card')).toBeNull();
    expect(screen.queryByTestId('state-empty')).toBeNull();
    expect(screen.getByText('1 个结果')).toBeInTheDocument();
  });
});

describe('「全部」列表·MCP 加载与失败', () => {
  it('shows an inline loading note and a dash total while MCP is pending', async () => {
    apiMocks.mcpServers.mockReturnValue(new Promise(() => {}));
    renderWithProviders(<ResourcesPage />, { route: '/' });
    expect(await screen.findByTestId('card-rules-11')).toBeInTheDocument();
    await waitFor(() => expect(chipText('filter-all')).toBe('全部—'));
    expect(await screen.findByText('MCP 服务加载中…')).toBeInTheDocument();
    expect(screen.queryByTestId('mcp-builtin-card')).toBeNull();
  });

  it('isolates MCP failures to an inline retry note', async () => {
    apiMocks.mcpServers.mockRejectedValueOnce(new Error('boom'));
    renderWithProviders(<ResourcesPage />, { route: '/' });
    expect(await screen.findByText(/MCP 服务加载失败/)).toBeInTheDocument();
    expect(screen.getByTestId('card-rules-11')).toBeInTheDocument();
    await waitFor(() => expect(chipText('filter-all')).toBe('全部—'));
  });
});

describe('「全部」列表·订阅卡与新建入口', () => {
  beforeEach(resetDefaults);

  it('订阅卡进入「全部」共享栅格，结果数与计数同步包含订阅', async () => {
    apiMocks.subscriptionChecks.mockResolvedValue(checksPayload([subscriptionItem], 1));
    renderWithProviders(<ResourcesPage />, { route: '/' });
    const card = await screen.findByTestId('subscription-card-sub-home');
    expect(card.closest('[data-testid="resources-grid"]')).not.toBeNull();
    expect(card.classList.contains('sd-card')).toBe(true);
    expect(card).toHaveAttribute('data-kind', 'subscription');
    expect(card.textContent).toContain('家庭订阅');
    expect(card.textContent).toContain('sub.example.com');
    expect(card.textContent).toContain('流量');
    expect(card.textContent).toContain('2027/03/15');
    expect(card.textContent).toContain('响应');
    expect(card.textContent).toContain('最近成功');
    expect(chipText('filter-subscriptions')).toBe('代理订阅1');
    expect(chipText('filter-all')).toBe('全部4');
    // 1 条规则 + 1 条订阅 + 2 个 MCP（内置 + GitHub）。
    expect(screen.getByText('4 个结果')).toBeInTheDocument();
  });

  it('「全部」搜索同时过滤订阅卡，计数仍为总数', async () => {
    apiMocks.subscriptionChecks.mockResolvedValue(checksPayload([subscriptionItem], 1));
    await renderWithProviders(<ResourcesPage />, { route: '/?q=家庭' });
    expect(await screen.findByTestId('subscription-card-sub-home')).toBeInTheDocument();
    expect(screen.queryByTestId('card-rules-11')).toBeNull();
    expect(screen.queryByTestId('mcp-server-card-2')).toBeNull();
    expect(screen.queryByTestId('mcp-builtin-card')).toBeNull();
    expect(chipText('filter-all')).toBe('全部4');
    expect(screen.getByText('1 个结果')).toBeInTheDocument();
  });
});

describe('「全部」列表·新建入口与订阅状态', () => {
  beforeEach(resetDefaults);

  it('「全部」页头唯一「新建」打开 8 类资源类型选择，不出现 AI 生成', async () => {
    const user = userEvent.setup();
    renderWithProviders(<ResourcesPage />, { route: '/' });
    expect(await screen.findByTestId('card-rules-11')).toBeInTheDocument();
    const creates = screen.getAllByTestId('action-new-resource');
    expect(creates).toHaveLength(1);
    expect(creates[0].textContent).toBe('');
    expect(creates[0]).toHaveAttribute('aria-label', '新建');
    expect(creates[0]).toHaveAttribute('title', '新建');
    expect(screen.queryByRole('link', { name: 'AI 生成' })).toBeNull();

    await user.click(creates[0]);
    const picker = await screen.findByTestId('dialog-type-picker');
    expect(within(picker).getByText('新建资源')).toBeInTheDocument();
    expect(within(picker).getByText('选择类型后创建；类型创建后不可更改。')).toBeInTheDocument();
    const optionIds = Array.from(picker.querySelectorAll('[data-testid^="type-option-"]')).map(
      (node) => node.getAttribute('data-testid'),
    );
    expect(optionIds).toEqual([
      'type-option-rules',
      'type-option-tvbox_json',
      'type-option-legado_book_source',
      'type-option-opml',
      'type-option-raw',
      'type-option-ai_model',
      'type-option-mcp',
      'type-option-subscriptions',
    ]);
  });

  it('「全部」选择规则后打开规则创建（无类型选择器）', async () => {
    const user = userEvent.setup();
    renderWithProviders(<ResourcesPage />, { route: '/' });
    await screen.findByTestId('card-rules-11');
    await user.click(screen.getByTestId('action-new-resource'));
    await screen.findByTestId('dialog-type-picker');
    await user.click(screen.getByTestId('type-option-rules'));
    expect(await screen.findByTestId('dialog-new-resource')).toBeInTheDocument();
    expect(screen.getByText('新建规则')).toBeInTheDocument();
    expect(screen.queryByTestId('dialog-type-picker')).toBeNull();
  });

  it('「全部」选择 AI 模型打开新建 AI 模型对话框', async () => {
    const user = userEvent.setup();
    renderWithProviders(<ResourcesPage />, { route: '/' });
    await screen.findByTestId('card-rules-11');
    await user.click(screen.getByTestId('action-new-resource'));
    await screen.findByTestId('dialog-type-picker');
    await user.click(screen.getByTestId('type-option-ai_model'));
    expect(await screen.findByTestId('dialog-new-ai-cluster')).toBeInTheDocument();
    expect(screen.getByText('新建 AI 模型')).toBeInTheDocument();
  });
});

describe('「全部」列表·跳转型创建与内联状态', () => {
  beforeEach(resetDefaults);

  it('「全部」选择 MCP 跳转 /mcp 并自动打开 MCP 创建', async () => {
    const user = userEvent.setup();
    renderWithProviders(<ResourcesPage />, { route: '/' });
    await screen.findByTestId('card-rules-11');
    await user.click(screen.getByTestId('action-new-resource'));
    await screen.findByTestId('dialog-type-picker');
    await user.click(screen.getByTestId('type-option-mcp'));
    expect(await screen.findByTestId('dialog-mcp-editor')).toBeInTheDocument();
    expect(screen.getAllByText('新建 MCP 服务').length).toBeGreaterThan(0);
  });

  it('「全部」选择代理订阅跳转 /subscriptions/new 独立页面', async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <>
        <ResourcesPage />
        <LocationProbe />
      </>,
      { route: '/' },
    );
    await screen.findByTestId('card-rules-11');
    await user.click(screen.getByTestId('action-new-resource'));
    await screen.findByTestId('dialog-type-picker');
    await user.click(screen.getByTestId('type-option-subscriptions'));
    await waitFor(() =>
      expect(screen.getByTestId('location').textContent).toBe('/subscriptions/new'),
    );
    expect(screen.queryByTestId('sheet-subscription')).toBeNull();
  });

  it('订阅加载中与失败在「全部」内联提示，不阻塞资源卡', async () => {
    apiMocks.subscriptionChecks.mockReturnValue(new Promise(() => {}));
    renderWithProviders(<ResourcesPage />, { route: '/' });
    expect(await screen.findByTestId('card-rules-11')).toBeInTheDocument();
    expect(await screen.findByText('订阅加载中…')).toBeInTheDocument();
    await waitFor(() => expect(chipText('filter-all')).toBe('全部—'));
    expect(chipText('filter-subscriptions')).toBe('代理订阅—');
  });

  it('订阅读取失败时显示内联重试', async () => {
    apiMocks.subscriptionChecks.mockRejectedValueOnce(new Error('sub-down'));
    renderWithProviders(<ResourcesPage />, { route: '/' });
    expect(await screen.findByText(/订阅加载失败/)).toBeInTheDocument();
    expect(screen.getByText(/sub-down/)).toBeInTheDocument();
    expect(screen.getByTestId('card-rules-11')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();
  });
});

describe('「全部」列表·R6 AI 卡密钥不外露', () => {
  beforeEach(resetDefaults);

  it('AI 卡在 baseUrl 带 ?key=SECRET 时 HTML/title/aria-label 都不带出密钥', async () => {
    const secretResource = {
      ...aiResource,
      id: 22,
      slug: 'ai-secret',
      name: 'AI 密钥卡',
      ai: { ...aiResource.ai, baseUrl: 'https://api.example.test/v1?key=SECRET' },
    };
    apiMocks.resources.mockResolvedValue({
      data: [secretResource],
      pagination: { ...PAGINATION, total: 1 },
    });
    renderWithProviders(<ResourcesPage />, { route: '/' });
    const card = await screen.findByTestId('ai-cluster-card-22');
    expect(card.textContent).toContain('api.example.test/v1');
    expect(card.textContent).not.toContain('key=');
    expect(card.innerHTML).not.toContain('SECRET');
    const titles = Array.from(card.querySelectorAll('[title]')).map((node) =>
      node.getAttribute('title'),
    );
    expect(titles.length).toBeGreaterThan(0);
    for (const title of titles) expect(title).not.toContain('SECRET');
    const labels = Array.from(card.querySelectorAll('[aria-label]')).map((node) =>
      node.getAttribute('aria-label'),
    );
    for (const label of labels) expect(label).not.toContain('SECRET');
  });
});
