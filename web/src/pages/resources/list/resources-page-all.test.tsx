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

function group(total: number, enabled: number, disabled: number, thirdParty: number) {
  return { total, enabled, disabled, thirdParty };
}

function statsOf(partial: Record<string, unknown> = {}) {
  return {
    total: 1,
    enabled: 1,
    disabled: 0,
    thirdParty: 0,
    kinds: { rules: 1, tvbox_json: 0, legado_book_source: 0, opml: 0, raw: 0, ai_model: 0 },
    ruleTypes: { proxy: 0, replace: 0, toc: 0 },
    byKind: {
      rules: group(1, 1, 0, 0),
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
    ...partial,
  };
}

const PAGE_50 = { page: 1, pageSize: 50, total: 1, totalPages: 1, hasMore: false };

function resourcesPayload(
  data: unknown[] = [ruleResource],
  options: { total?: number; stats?: Record<string, unknown> } = {},
) {
  const total = options.total ?? data.length;
  return {
    data,
    pagination: { ...PAGE_50, total, totalPages: Math.max(1, Math.ceil(total / 50)) },
    meta: { stats: statsOf(options.stats) },
  };
}

const MCP_PAGINATION = { page: 1, pageSize: 50, total: 1, totalPages: 1, hasMore: false };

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
    stats: { total: 2, enabled: 2, builtin: 1, tools: 8 },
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

const PAGINATION = { page: 1, pageSize: 50, total: 0, totalPages: 1, hasMore: false };

function checksPayload(items: unknown[], total = items.length) {
  return {
    data: items,
    pagination: { ...PAGINATION, total, totalPages: Math.max(1, Math.ceil(total / 50)) },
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
  apiMocks.resources.mockResolvedValue(resourcesPayload());
  apiMocks.settings.mockResolvedValue({ data: { settings: {} } });
  apiMocks.subscriptionChecks.mockResolvedValue(checksPayload([], 1));
  apiMocks.validateResources.mockResolvedValue({
    data: [],
    pagination: { ...PAGINATION, pageSize: 5 },
    meta: { summary: { resources: 0, clean: 0, withIssues: 0, errors: 0, warnings: 0 } },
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
    thinkingPolicy: 'auto',
    hasKey: true,
    budget: {},
    pricing: {},
  },
};

describe('「全部」列表·只渲染资源卡与服务端计数', () => {
  beforeEach(resetDefaults);

  it('renders only resource cards; subscription/MCP are not mixed into the grid', async () => {
    apiMocks.subscriptionChecks.mockResolvedValue(checksPayload([subscriptionItem], 1));
    renderWithProviders(<ResourcesPage />, { route: '/' });
    expect(await screen.findByTestId('card-rules-11')).toBeInTheDocument();

    const grid = screen.getByTestId('resources-grid');
    for (const token of RESOURCE_CARD_GRID_CLASS.split(' ')) {
      expect(grid.classList.contains(token), `栅格包含共享类 ${token}`).toBe(true);
    }
    expect(screen.queryByTestId('mcp-builtin-card')).toBeNull();
    expect(screen.queryByTestId('mcp-server-card-2')).toBeNull();
    expect(screen.queryByTestId('subscription-card-sub-home')).toBeNull();
    expect(screen.queryByTestId('resources-extra-grid')).toBeNull();
    // 「全部」= 资源总数；订阅/MCP 各自标签取各自服务端计数。
    expect(chipText('filter-all')).toBe('全部不含代理订阅与 MCP1');
    expect(chipText('filter-subscriptions')).toBe('代理订阅1');
    expect(chipText('filter-mcp')).toBe('MCP2');
    expect(screen.getByText('共 1 个结果')).toBeInTheDocument();
    expect(document.querySelector('.sd-scene-pill')).toBeNull();
  });

  it('统计与类型 chips 取服务端 meta.stats，而非当页数组', async () => {
    apiMocks.resources.mockResolvedValue(
      resourcesPayload([ruleResource], {
        total: 1,
        stats: {
          total: 7,
          enabled: 5,
          disabled: 2,
          kinds: { rules: 3, tvbox_json: 2, legado_book_source: 1, opml: 0, raw: 1, ai_model: 0 },
        },
      }),
    );
    renderWithProviders(<ResourcesPage />, { route: '/' });
    expect(await screen.findByTestId('card-rules-11')).toBeInTheDocument();
    expect(screen.getByTestId('stat-resource-total').textContent).toContain('7');
    expect(screen.getByTestId('stat-resource-enabled').textContent).toContain('5');
    expect(screen.getByTestId('stat-resource-disabled').textContent).toContain('2');
    expect(chipText('filter-all')).toBe('全部不含代理订阅与 MCP7');
    expect(chipText('filter-rules')).toBe('规则3');
    expect(chipText('filter-tvbox_json')).toBe('TVBox2');
    expect(chipText('filter-legado_book_source')).toBe('书源1');
    expect(chipText('filter-raw')).toBe('通用1');
    // 工具栏计数来自 pagination.total（当前查询匹配总数），不是 stats.total。
    expect(screen.getByText('共 1 个结果')).toBeInTheDocument();
  });
});

describe('「全部」列表·类型页服务端分组统计', () => {
  beforeEach(resetDefaults);

  it('类型页统计卡取 byKind 分组全量计数，不显示统计不可用', async () => {
    apiMocks.resources.mockResolvedValue(
      resourcesPayload([], {
        total: 0,
        stats: {
          total: 7,
          enabled: 4,
          disabled: 3,
          thirdParty: 2,
          kinds: { rules: 3, tvbox_json: 2, legado_book_source: 1, opml: 0, raw: 1, ai_model: 0 },
          byKind: {
            rules: group(3, 2, 1, 1),
            tvbox_json: group(2, 2, 0, 1),
            legado_book_source: group(1, 0, 1, 0),
            opml: group(0, 0, 0, 0),
            raw: group(1, 0, 1, 0),
            ai_model: group(0, 0, 0, 0),
          },
        },
      }),
    );
    renderWithProviders(<ResourcesPage />, { route: '/tvbox' });
    await waitFor(() =>
      expect(screen.getByTestId('stat-resource-type').textContent).toContain('2'),
    );
    expect(screen.getByTestId('stat-resource-type').textContent).toContain('TVBox');
    expect(screen.getByTestId('stat-resource-enabled').textContent).toContain('2');
    expect(screen.getByTestId('stat-resource-disabled').textContent).toContain('0');
    expect(screen.getByTestId('stat-resource-third-party').textContent).toContain('1');
    expect(screen.getByTestId('stat-grid').textContent).not.toContain('统计不可用');
    expect(apiMocks.resources).toHaveBeenCalledWith(
      expect.objectContaining({ page: 1, pageSize: 50, kind: 'tvbox_json' }),
      expect.anything(),
    );
  });
});

describe('「全部」列表·AI 卡与服务端搜索', () => {
  beforeEach(resetDefaults);

  it('「全部」页 AI 模型卡使用 AiClusterCard，而不是通用资源卡', async () => {
    apiMocks.resources.mockResolvedValue(
      resourcesPayload([ruleResource, aiResource], { total: 2 }),
    );
    renderWithProviders(<ResourcesPage />, { route: '/' });
    const card = await screen.findByTestId('ai-cluster-card-21');
    expect(card).toHaveAttribute('data-kind', 'ai_model');
    expect(card.textContent).toContain('1 个模型');
    expect(screen.queryByTestId('card-ai_model-21')).toBeNull();
  });

  it('搜索 q 交给服务端：列表只按服务端响应渲染，不渲染 MCP 卡', async () => {
    apiMocks.resources.mockResolvedValue(resourcesPayload([]));
    await renderWithProviders(<ResourcesPage />, { route: '/?q=weather' });
    expect(await screen.findByTestId('state-empty')).toBeInTheDocument();
    expect(screen.queryByTestId('mcp-server-card-3')).toBeNull();
    expect(screen.queryByTestId('mcp-builtin-card')).toBeNull();
    expect(apiMocks.resources).toHaveBeenCalledWith(
      expect.objectContaining({ page: 1, pageSize: 50, q: 'weather' }),
      expect.anything(),
    );
    // 搜索词非空为缩窄态（裁决二）：措辞改为「匹配 N 个结果」。
    expect(screen.getByText('匹配 0 个结果')).toBeInTheDocument();
  });
});

describe('「全部」列表·MCP 计数加载与失败', () => {
  beforeEach(resetDefaults);

  it('shows a dash MCP count while pending without blocking resource cards', async () => {
    apiMocks.mcpServers.mockReturnValue(new Promise(() => {}));
    renderWithProviders(<ResourcesPage />, { route: '/' });
    expect(await screen.findByTestId('card-rules-11')).toBeInTheDocument();
    await waitFor(() => expect(chipText('filter-mcp')).toBe('MCP—'));
    expect(screen.queryByText('MCP 服务加载中…')).toBeNull();
    expect(chipText('filter-all')).toBe('全部不含代理订阅与 MCP1');
  });

  it('isolates MCP failures to a dash count without blocking resources', async () => {
    apiMocks.mcpServers.mockRejectedValueOnce(new Error('boom'));
    renderWithProviders(<ResourcesPage />, { route: '/' });
    expect(await screen.findByTestId('card-rules-11')).toBeInTheDocument();
    await waitFor(() => expect(chipText('filter-mcp')).toBe('MCP—'));
    expect(screen.queryByText(/MCP 服务加载失败/)).toBeNull();
    expect(chipText('filter-all')).toBe('全部不含代理订阅与 MCP1');
  });
});

describe('「全部」列表·订阅不在混排列表内', () => {
  beforeEach(resetDefaults);

  it('订阅命中搜索也不混入「全部」栅格，计数仍为订阅全量 summary', async () => {
    apiMocks.resources.mockResolvedValue(resourcesPayload([]));
    apiMocks.subscriptionChecks.mockResolvedValue(checksPayload([subscriptionItem], 1));
    renderWithProviders(<ResourcesPage />, { route: '/?q=家庭' });
    const empty = await screen.findByTestId('state-empty');
    expect(empty.textContent).toContain('没有匹配的结果。');
    expect(screen.queryByTestId('subscription-card-sub-home')).toBeNull();
    expect(chipText('filter-subscriptions')).toBe('代理订阅1');
    expect(screen.getByText('匹配 0 个结果')).toBeInTheDocument();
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
});

describe('「全部」列表·类型选择与订阅状态', () => {
  beforeEach(resetDefaults);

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

  it('订阅读取失败时计数显示 —，不阻塞资源卡', async () => {
    apiMocks.subscriptionChecks.mockRejectedValueOnce(new Error('sub-down'));
    renderWithProviders(<ResourcesPage />, { route: '/' });
    expect(await screen.findByTestId('card-rules-11')).toBeInTheDocument();
    await waitFor(() => expect(chipText('filter-subscriptions')).toBe('代理订阅—'));
    expect(screen.queryByText(/订阅加载失败/)).toBeNull();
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
    apiMocks.resources.mockResolvedValue(resourcesPayload([secretResource]));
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

describe('「全部」列表·口径提示与缩窄态（裁决二）', () => {
  beforeEach(resetDefaults);

  it('「全部」tab 有悬停 title 与读屏描述；非缩窄态计数不弱化且文案为「共 N 个结果」', async () => {
    renderWithProviders(<ResourcesPage />, { route: '/' });
    expect(await screen.findByTestId('card-rules-11')).toBeInTheDocument();
    const allChip = screen.getByTestId('filter-all').closest('button')!;
    expect(allChip).toHaveAttribute('title', '不含代理订阅与 MCP');
    expect(allChip.querySelector('.sr-only')?.textContent).toBe('不含代理订阅与 MCP');
    expect(allChip).toHaveAttribute('aria-describedby', 'resource-type-nav-all-hint');
    const count = allChip.querySelector('.num');
    expect(count).toHaveClass('text-muted');
    expect(count).not.toHaveClass('text-dim');
    expect(screen.getByText('共 1 个结果')).toBeInTheDocument();
    // 主 tab 之外的其他 chip 无提示。
    expect(screen.getByTestId('filter-rules').closest('button')).not.toHaveAttribute('title');
  });

  it('搜索词非空为缩窄态：tab 计数弱化、工具栏改「匹配 N 个结果」，清除后恢复', async () => {
    const { unmount } = renderWithProviders(<ResourcesPage />, { route: '/?q=示例' });
    expect(await screen.findByTestId('card-rules-11')).toBeInTheDocument();
    const allChip = screen.getByTestId('filter-all').closest('button')!;
    expect(allChip.querySelector('.num')).toHaveClass('text-dim');
    expect(allChip.querySelector('.num')).not.toHaveClass('text-muted');
    expect(allChip).toHaveAttribute('title', '不含代理订阅与 MCP');
    expect(screen.getByText('匹配 1 个结果')).toBeInTheDocument();
    unmount();

    // 清除搜索词后恢复非缩窄态。
    renderWithProviders(<ResourcesPage />, { route: '/' });
    expect(await screen.findByTestId('card-rules-11')).toBeInTheDocument();
    const chip = screen.getByTestId('filter-all').closest('button')!;
    expect(chip.querySelector('.num')).toHaveClass('text-muted');
    expect(chip.querySelector('.num')).not.toHaveClass('text-dim');
    expect(screen.getByText('共 1 个结果')).toBeInTheDocument();
  });

  it('规则子类型筛选同为缩窄态：计数弱化且工具栏改「匹配 N 个结果」', async () => {
    renderWithProviders(<ResourcesPage />, { route: '/rules/proxy' });
    expect(await screen.findByTestId('card-rules-11')).toBeInTheDocument();
    expect(screen.getByTestId('filter-all').closest('button')!.querySelector('.num')).toHaveClass(
      'text-dim',
    );
    expect(screen.getByText('匹配 1 个结果')).toBeInTheDocument();
  });
});
