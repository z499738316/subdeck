import { describe, expect, it, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { McpServer } from '@/components/mcp/types';
import { RESOURCE_CARD_GRID_CLASS } from '@/components/common/resource-card-grid';
import type { CheckOutcome } from '@/components/mcp/check-model';
import ResourcesPage from '@/pages/resources/resources-page';
import { renderWithProviders } from '@/test/utils';
import { McpServerCard } from './server-cards';

const apiMocks = vi.hoisted(() => ({
  resources: vi.fn(),
  settings: vi.fn(),
  subscriptionChecks: vi.fn(),
  validateResources: vi.fn(),
  mcpServers: vi.fn(),
  updateMcpServer: vi.fn(),
  deleteMcpServer: vi.fn(),
  checkMcpServer: vi.fn(),
  createMcpServer: vi.fn(),
  exportMcpConfig: vi.fn(),
  mcpServerTokens: vi.fn(),
  createMcpServerToken: vi.fn(),
  mcpServerTools: vi.fn(),
  saveMcpServerTools: vi.fn(),
  resetMcpTools: vi.fn(),
  rotateMcpToken: vi.fn(),
  revokeMcpToken: vi.fn(),
  mcpTokenTools: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

function server(
  partial: Partial<McpServer> & { id: number; name: string; slug: string },
): McpServer {
  return {
    builtin: false,
    locked: false,
    transport: 'http',
    directPath: `/mcp/s/${partial.slug}`,
    url: `https://deck.example.com/mcp/s/${partial.slug}`,
    directEnabled: true,
    enabled: true,
    allowPrivate: false,
    toolCount: 4,
    tokenCount: 2,
    activeTokenCount: 1,
    expiredTokenCount: 1,
    revokedTokenCount: 0,
    health: { status: 'on', lastCheckAt: '2026-11-10T10:00:00.000Z', lastError: '' },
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
  aliasPath: '/mcp',
  aliasUrl: 'https://deck.example.com/mcp',
  availableToolCount: 21,
  exposedToolCount: 21,
  totalToolCount: 25,
  notice: '内置 MCP 固定置顶，只能启停。',
});
const github = server({ id: 2, name: 'GitHub MCP', slug: 'github-mcp', transport: 'stdio' });
const weather = server({ id: 3, name: '天气 MCP', slug: 'weather' });

/** 1 条非 MCP 资源：证明资源类型计数确实来自 api.resources，而非硬编码。 */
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
  publicPath: '/raw/r-11',
  stats: {},
};

function isSelfCall(params: unknown): boolean {
  return Boolean(
    params &&
    typeof params === 'object' &&
    !('aborted' in (params as Record<string, unknown>)) &&
    ('page' in (params as Record<string, unknown>) ||
      'pageSize' in (params as Record<string, unknown>) ||
      'q' in (params as Record<string, unknown>)),
  );
}

function respondServers(
  params: Record<string, unknown> = {},
  all: McpServer[] = [github, weather],
) {
  const q = typeof params.q === 'string' ? params.q.trim().toLowerCase() : '';
  const filtered = q
    ? all.filter(
        (item) => item.name.toLowerCase().includes(q) || item.slug.toLowerCase().includes(q),
      )
    : all;
  const page = Number(params.page ?? 1);
  const pageSize = Number(params.pageSize ?? 50);
  const offset = (page - 1) * pageSize;
  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const enabled = all.filter((item) => item.enabled).length + (builtin.enabled ? 1 : 0);
  const tools =
    all.reduce((sum, item) => sum + Number(item.toolCount ?? 0), 0) +
    Number(builtin.totalToolCount ?? builtin.toolCount ?? 0);
  return {
    data: filtered.slice(offset, offset + pageSize),
    pagination: { page, pageSize, total, totalPages, hasMore: page < totalPages },
    meta: {
      baseUrl: 'https://deck.example.com',
      urlSource: 'setting',
      publicUrlAvailable: true,
      warning: null,
      configuredInvalid: false,
      builtin,
      builtinCount: 1,
      serverCount: all.length,
      stats: { total: all.length + 1, enabled, builtin: 1, tools },
    },
  };
}

function buttonText(testId: string): string {
  return screen.getByTestId(testId).closest('button')?.textContent ?? '';
}

/** [label, value] 列表，顺序与卡片数据区一致。 */
function factsOf(testId: string): Array<[string, string]> {
  const facts = screen.getByTestId(testId);
  return Array.from(facts.querySelectorAll('div')).map((item) => [
    item.querySelector('dt')?.textContent ?? '',
    item.querySelector('dd')?.textContent ?? '',
  ]);
}

function group(total: number, enabled: number, disabled: number, thirdParty: number) {
  return { total, enabled, disabled, thirdParty };
}

function resourceStats() {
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
  };
}

function resetDefaults(): void {
  vi.clearAllMocks();
  apiMocks.resources.mockResolvedValue({
    data: [ruleResource],
    pagination: { page: 1, pageSize: 50, total: 1, totalPages: 1, hasMore: false },
    meta: { stats: resourceStats() },
  });
  apiMocks.settings.mockResolvedValue({
    data: {
      settings: {},
      publicBase: {
        baseUrl: 'https://deck.example.com',
        urlSource: 'configured',
        publicUrlAvailable: true,
        warning: null,
        configuredInvalid: false,
      },
    },
  });
  apiMocks.subscriptionChecks.mockResolvedValue({
    data: [],
    pagination: { page: 1, pageSize: 50, total: 1, totalPages: 1, hasMore: false },
    meta: {
      engineReady: true,
      summary: { total: 1 },
      lastCheckedAt: '',
      settings: { autoEnabled: false, intervalHours: 24, flowThreshold: 80, expireDays: 3 },
      auto: { enabled: false, intervalHours: 24, lastRunAt: '', nextRunAt: '', dueInSeconds: null },
      activeRun: null,
      generatedAt: '',
    },
  });
  apiMocks.validateResources.mockResolvedValue({
    data: [],
    pagination: { page: 1, pageSize: 50, total: 0, totalPages: 1, hasMore: false },
    meta: { summary: {} },
  });
  apiMocks.mcpServers.mockImplementation(async (params: Record<string, unknown> = {}) =>
    respondServers(isSelfCall(params) ? params : {}),
  );
}

describe('MCP 资源子视图·壳层', () => {
  beforeEach(resetDefaults);

  it('renders the resources shell with one h1, no back link and nine counted chips', async () => {
    renderWithProviders(<ResourcesPage />, { route: '/mcp' });
    expect(await screen.findByTestId('mcp-builtin-card')).toBeInTheDocument();

    expect(screen.getByTestId('page-resources')).toBeInTheDocument();
    expect(screen.getByTestId('page-mcp')).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('MCP 服务');
    expect(screen.queryByRole('heading', { name: '资源配置' })).toBeNull();
    expect(screen.queryByRole('link', { name: '返回资源' })).toBeNull();
    expect(
      screen.queryByText('内置与外部 MCP 服务；工具、Token、导出与检查在卡片中完成。'),
    ).toBeNull();
    // 页头不再显示计数摘要；结果数只在工具栏。
    expect(document.querySelector('.sd-scene-pill')).toBeNull();
    expect(screen.queryByText(/个 MCP · \d+ 个外部/)).toBeNull();
    expect(screen.getByTestId('filter-mcp').closest('button')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByTestId('filter-all').closest('button')).toHaveAttribute(
      'aria-pressed',
      'false',
    );

    // 「全部」只计资源(1)；代理订阅与 MCP 走各自服务端计数。
    const expected: Record<string, string> = {
      'filter-all': '全部1',
      'filter-rules': '规则1',
      'filter-tvbox_json': 'TVBox0',
      'filter-legado_book_source': '书源0',
      'filter-opml': 'OPML0',
      'filter-ai_model': 'AI 模型0',
      'filter-subscriptions': '代理订阅1',
      'filter-raw': '通用0',
      'filter-mcp': 'MCP3',
    };
    for (const [testId, text] of Object.entries(expected)) {
      expect(buttonText(testId), testId).toBe(text);
    }
  });
});

describe('MCP 资源子视图·页头与工具栏', () => {
  beforeEach(resetDefaults);

  it('keeps only the unified 新建 MCP 服务 action and hides AI generation', async () => {
    const user = userEvent.setup();
    renderWithProviders(<ResourcesPage />, { route: '/mcp' });
    await screen.findByTestId('mcp-builtin-card');

    expect(screen.queryByRole('link', { name: 'AI 生成' })).toBeNull();
    expect(screen.queryByTestId('action-new-mcp')).toBeNull();
    const create = screen.getByRole('button', { name: '新建 MCP 服务' });
    expect(create).toHaveAttribute('data-testid', 'action-new-resource');
    expect(create.textContent).toBe('');
    expect(create).toHaveAttribute('title', '新建 MCP 服务');

    await user.click(create);
    expect(await screen.findByTestId('dialog-mcp-editor')).toBeInTheDocument();
    expect(screen.getAllByText('新建 MCP 服务').length).toBeGreaterThan(0);
    // 类型页直达本类型创建：不出现资源类型选择器。
    expect(screen.queryByTestId('dialog-type-picker')).toBeNull();
  });

  it('uses the resource toolbar slots with MCP search copy and no view toggle', async () => {
    renderWithProviders(<ResourcesPage />, { route: '/mcp' });
    await screen.findByTestId('mcp-builtin-card');

    const search = screen.getByRole('searchbox', { name: '搜索 MCP' });
    expect(search).toHaveAttribute('placeholder', '搜索 MCP 名称或标识');
    const summary = screen.getByText('共 3 个 MCP（含内置）');
    expect(summary).toHaveAttribute('aria-live', 'polite');
    expect(screen.queryByTestId('view-grid')).toBeNull();
    expect(screen.queryByTestId('view-table')).toBeNull();
    expect(screen.getByTestId('action-refresh-toolbar')).toBeInTheDocument();
    expect(screen.queryByTestId('action-refresh-resources')).toBeNull();
    expect(screen.queryByTestId('validation-banner')).toBeNull();
    expect(apiMocks.validateResources).not.toHaveBeenCalled();
  });

  it('renders MCP cards with ?view=table instead of an empty table', async () => {
    renderWithProviders(<ResourcesPage />, { route: '/mcp?view=table' });
    expect(await screen.findByTestId('mcp-builtin-card')).toBeInTheDocument();
    expect(screen.getByTestId('mcp-server-card-2')).toBeInTheDocument();
    expect(screen.queryByTestId('view-table')).toBeNull();
  });

  it('filters external cards through the server query while keeping the builtin card', async () => {
    renderWithProviders(<ResourcesPage />, { route: '/mcp?q=weather' });
    expect(await screen.findByTestId('mcp-builtin-card')).toBeInTheDocument();
    expect(await screen.findByTestId('mcp-server-card-3')).toBeInTheDocument();
    expect(screen.queryByTestId('mcp-server-card-2')).toBeNull();
    expect(screen.getByRole('searchbox', { name: '搜索 MCP' })).toHaveValue('weather');
    expect(await screen.findByText('共 3 个 MCP（含内置） · 匹配 1 个')).toBeInTheDocument();
    expect(apiMocks.mcpServers).toHaveBeenCalledWith(
      { page: 1, pageSize: 50, q: 'weather' },
      expect.anything(),
    );
  });
});

describe('MCP 资源子视图·计数与状态', () => {
  beforeEach(resetDefaults);

  it('shows loading text, a dash count and no pill while MCP is pending', async () => {
    apiMocks.mcpServers.mockReturnValue(new Promise(() => {}));
    renderWithProviders(<ResourcesPage />, { route: '/mcp' });

    expect(await screen.findByText('加载中…')).toBeInTheDocument();
    await waitFor(() => expect(buttonText('filter-mcp')).toBe('MCP—'));
    expect(screen.queryByText(/个 MCP · \d+ 个外部/)).toBeNull();
    expect(buttonText('filter-rules')).toBe('规则1');
  });

  it('recovers the MCP view from a failed server query on retry', async () => {
    let failed = false;
    apiMocks.mcpServers.mockImplementation(async (params: Record<string, unknown> = {}) => {
      if (isSelfCall(params)) {
        if (!failed) {
          failed = true;
          throw new Error('boom');
        }
        return respondServers(params);
      }
      return respondServers({});
    });
    renderWithProviders(<ResourcesPage />, { route: '/mcp' });

    expect(await screen.findByText('重试')).toBeInTheDocument();
    expect(screen.queryByTestId('mcp-builtin-card')).toBeNull();

    await userEvent.setup().click(screen.getByText('重试'));
    expect(await screen.findByTestId('mcp-builtin-card')).toBeInTheDocument();
    await waitFor(() => expect(buttonText('filter-mcp')).toBe('MCP3'));
  });

  it('keeps MCP counts when the resources query fails', async () => {
    apiMocks.resources.mockRejectedValueOnce(new Error('boom'));
    renderWithProviders(<ResourcesPage />, { route: '/mcp' });

    await screen.findByTestId('mcp-builtin-card');
    await waitFor(() => expect(buttonText('filter-rules')).toBe('规则—'));
    expect(buttonText('filter-all')).toBe('全部—');
    expect(buttonText('filter-mcp')).toBe('MCP3');
  });

  it('keeps MCP counts when the subscription checks query fails', async () => {
    apiMocks.subscriptionChecks.mockRejectedValueOnce(new Error('boom'));
    renderWithProviders(<ResourcesPage />, { route: '/mcp' });

    await screen.findByTestId('mcp-builtin-card');
    await waitFor(() => expect(buttonText('filter-subscriptions')).toBe('代理订阅—'));
    expect(buttonText('filter-all')).toBe('全部1');
    expect(buttonText('filter-mcp')).toBe('MCP3');
  });
});

describe('MCP 资源子视图·搜索空态与导航', () => {
  beforeEach(resetDefaults);

  it('shows the search-empty state with clear action and keeps the builtin card', async () => {
    const user = userEvent.setup();
    renderWithProviders(<ResourcesPage />, { route: '/mcp' });
    await screen.findByTestId('mcp-builtin-card');

    await user.type(screen.getByRole('searchbox', { name: '搜索 MCP' }), 'zzz');
    expect(await screen.findByText('没有匹配的 MCP')).toBeInTheDocument();
    expect(screen.getByTestId('mcp-builtin-card')).toBeInTheDocument();
    expect(await screen.findByText('共 3 个 MCP（含内置） · 匹配 0 个')).toBeInTheDocument();

    await user.click(screen.getByText('清除搜索').closest('button') as HTMLElement);
    expect(await screen.findByTestId('mcp-server-card-2')).toBeInTheDocument();
    expect(screen.getByRole('searchbox', { name: '搜索 MCP' })).toHaveValue('');
    expect(screen.getByText('共 3 个 MCP（含内置）')).toBeInTheDocument();
  });

  it('enters the same integrated view from another resource type', async () => {
    const user = userEvent.setup();
    renderWithProviders(<ResourcesPage />, { route: '/rules' });
    await waitFor(() =>
      expect(screen.getByTestId('filter-rules').closest('button')).toHaveAttribute(
        'aria-pressed',
        'true',
      ),
    );

    await user.click(screen.getByTestId('filter-mcp').closest('button') as HTMLElement);
    expect(await screen.findByTestId('page-mcp')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('MCP 服务');
    expect(screen.getByTestId('filter-mcp').closest('button')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });
});

describe('MCP 资源子视图·卡片外框', () => {
  beforeEach(resetDefaults);

  it('内置与外部 MCP 卡共用资源卡片栅格与 CardShell 外框', async () => {
    renderWithProviders(<ResourcesPage />, { route: '/mcp' });
    await screen.findByTestId('mcp-builtin-card');
    const grid = screen.getByTestId('mcp-servers-grid');
    for (const token of RESOURCE_CARD_GRID_CLASS.split(' ')) {
      expect(grid.classList.contains(token), `栅格包含共享类 ${token}`).toBe(true);
    }
    for (const testId of ['mcp-builtin-card', 'mcp-server-card-2']) {
      const card = screen.getByTestId(testId);
      expect(card.tagName, testId).toBe('ARTICLE');
      for (const token of ['sd-card', 'sd-card-paper', '@container']) {
        expect(card.classList.contains(token), `${testId} 包含 ${token}`).toBe(true);
      }
      expect(card).toHaveAttribute('data-kind', 'mcp');
      // CardShell 直接作为 article，卡内不再有独立外框。
      expect(within(card).queryByRole('article'), testId).toBeNull();
      // 统一图标座 40。
      expect(within(card).getByTestId('icon-pod-mcp')).toHaveClass('size-10');
      // 严格 6 槽位顺序：head → identity → desc → facts → meta → actions。
      expect(
        Array.from(card.children)
          .filter((node) => node.hasAttribute('data-slot'))
          .map((node) => node.getAttribute('data-slot')),
        testId,
      ).toEqual(['head', 'identity', 'desc', 'facts', 'meta', 'actions']);
    }
  });
});

describe('MCP 资源子视图·列表与操作', () => {
  beforeEach(resetDefaults);

  it('renders the builtin card and external server cards', async () => {
    renderWithProviders(<ResourcesPage />, { route: '/mcp' });
    expect(await screen.findByTestId('mcp-builtin-card')).toBeInTheDocument();
    const external = await screen.findByTestId('mcp-server-card-2');
    expect(screen.getByText('GitHub MCP')).toBeInTheDocument();
    expect(screen.getByText('共 3 个 MCP（含内置）')).toBeInTheDocument();
    // 内置卡补「可用/暴露/总计」数据区；计数不再写在状态行。
    expect(factsOf('mcp-server-facts-0')).toEqual([
      ['可用', '21'],
      ['暴露', '21'],
      ['总计', '25'],
    ]);
    const builtin = screen.getByTestId('mcp-builtin-card');
    const builtinMeta = builtin.querySelector('[data-slot="meta"]')!;
    expect(builtinMeta.textContent).toContain('内置工具可用');
    expect(builtinMeta.textContent).not.toContain('可用 21');
    // 内置卡左操作只有配置工具/Token/导出，不渲染复制地址。
    expect(within(builtin).queryByRole('button', { name: '复制直连地址：subdeck' })).toBeNull();
    expect(within(builtin).getByRole('button', { name: '配置工具' })).toBeInTheDocument();
    expect(within(builtin).getByRole('button', { name: 'Token' })).toBeInTheDocument();
    expect(within(builtin).getByRole('button', { name: '导出' })).toBeInTheDocument();
    // 外部卡：工具/Token/直连进入数据区，启用 chip 在状态行。
    expect(factsOf('mcp-server-facts-2')).toEqual([
      ['工具', '4'],
      ['Token', '1/2'],
      ['直连', '启用'],
    ]);
    const head = external.querySelector('[data-slot="head"]')!;
    expect(head.textContent).toContain('stdio');
    expect(head.textContent).not.toContain('已启用');
    const meta = external.querySelector('[data-slot="meta"]')!;
    expect(meta.textContent).toContain('可用');
    expect(meta.textContent).not.toContain('已启用');
    // MCP 视图自行按服务端分页参数请求（不再从资源页 data.mcp 取数）。
    expect(apiMocks.mcpServers).toHaveBeenCalledWith({ page: 1, pageSize: 50 }, expect.anything());
  });
});

describe('MCP 资源子视图·筛选与空态', () => {
  beforeEach(resetDefaults);

  it('filters external cards by search while keeping the builtin card', async () => {
    const user = userEvent.setup();
    renderWithProviders(<ResourcesPage />, { route: '/mcp' });
    await screen.findByTestId('mcp-server-card-2');
    await user.type(screen.getByRole('searchbox'), 'weather');
    await waitFor(() => expect(screen.queryByTestId('mcp-server-card-2')).not.toBeInTheDocument());
    expect(await screen.findByTestId('mcp-builtin-card')).toBeInTheDocument();
    expect(await screen.findByTestId('mcp-server-card-3')).toBeInTheDocument();
    expect(await screen.findByText(/匹配 1 个/)).toBeInTheDocument();
  });

  it('keeps a single primary create action when the external list is empty', async () => {
    const empty = respondServers({}, []);
    apiMocks.mcpServers.mockResolvedValue(empty);
    renderWithProviders(<ResourcesPage />, { route: '/mcp' });
    expect(await screen.findByText('还没有外部 MCP。')).toBeInTheDocument();
    expect(screen.getByText('点击右上角 + 新建 MCP 服务。')).toBeInTheDocument();
    expect(screen.queryByText('还没有外部 MCP')).toBeNull();
    const headerCreate = screen.getAllByRole('button', { name: '新建 MCP 服务' });
    expect(headerCreate).toHaveLength(1);
    expect(headerCreate[0]).toHaveAttribute('data-testid', 'action-new-resource');
    // 空态不再提供第二个创建按钮。
    expect(screen.queryByRole('button', { name: '新建外部 MCP' })).toBeNull();
  });

  it('shows the retry error state when the list request fails', async () => {
    let failed = false;
    apiMocks.mcpServers.mockImplementation(async (params: Record<string, unknown> = {}) => {
      if (isSelfCall(params)) {
        if (!failed) {
          failed = true;
          throw new Error('boom');
        }
        return respondServers(params);
      }
      return respondServers({});
    });
    renderWithProviders(<ResourcesPage />, { route: '/mcp' });
    expect(await screen.findByText('重试')).toBeInTheDocument();
    await userEvent.setup().click(screen.getByText('重试'));
    expect(await screen.findByTestId('mcp-builtin-card')).toBeInTheDocument();
  });
});

describe('MCP 资源子视图·服务端统计', () => {
  beforeEach(resetDefaults);

  it('renders StatStrip from server meta.stats instead of summing the current page', async () => {
    renderWithProviders(<ResourcesPage />, { route: '/mcp' });
    await screen.findByTestId('mcp-builtin-card');
    expect(screen.getByTestId('stat-mcp-servers').querySelector('dd')?.textContent).toBe('3');
    expect(screen.getByTestId('stat-mcp-enabled').querySelector('dd')?.textContent).toBe('3');
    expect(screen.getByTestId('stat-mcp-builtin').querySelector('dd')?.textContent).toBe('1');
    expect(screen.getByTestId('stat-mcp-tools').querySelector('dd')?.textContent).toBe('33');
  });
});

describe('MCP 资源子视图·服务端分页', () => {
  beforeEach(resetDefaults);

  it('paginates external servers on the server while keeping the builtin card fixed', async () => {
    const user = userEvent.setup();
    const all = Array.from({ length: 60 }, (_, index) =>
      server({ id: index + 10, name: `MCP ${index + 1}`, slug: `mcp-${index + 1}` }),
    );
    apiMocks.mcpServers.mockImplementation(async (params: Record<string, unknown> = {}) => {
      if (!isSelfCall(params)) return respondServers({}, all);
      const page = Number(params.page ?? 1);
      const full = respondServers(params, all);
      const data = page === 1 ? all.slice(0, 2) : page === 2 ? all.slice(50, 52) : [];
      return {
        ...full,
        data,
        pagination: {
          page,
          pageSize: 50,
          total: all.length,
          totalPages: 2,
          hasMore: page < 2,
        },
      };
    });
    renderWithProviders(<ResourcesPage />, { route: '/mcp?page=2' });
    expect(await screen.findByTestId('mcp-builtin-card')).toBeInTheDocument();
    expect(await screen.findByTestId('mcp-server-card-60')).toBeInTheDocument();
    expect(screen.getByTestId('mcp-server-card-61')).toBeInTheDocument();
    expect(screen.queryByTestId('mcp-server-card-10')).toBeNull();
    expect(apiMocks.mcpServers).toHaveBeenCalledWith({ page: 2, pageSize: 50 }, expect.anything());
    const pagination = screen.getByTestId('mcp-servers-pagination');
    expect(pagination.textContent).toContain('共 60 个');
    expect(pagination.textContent).toContain('第 2/2 页');
    expect(pagination.textContent).toContain('每页 50 个');
    expect(screen.getByTestId('mcp-servers-pagination-next')).toBeDisabled();
    // 全量统计来自 meta.stats，不随当前页变化。
    expect(screen.getByTestId('stat-mcp-servers').querySelector('dd')?.textContent).toBe('61');
    expect(screen.getByTestId('stat-mcp-enabled').querySelector('dd')?.textContent).toBe('61');
    expect(screen.getByTestId('stat-mcp-tools').querySelector('dd')?.textContent).toBe('265');
    expect(await screen.findByText('共 61 个 MCP（含内置）')).toBeInTheDocument();

    await user.click(screen.getByTestId('mcp-servers-pagination-prev'));
    expect(await screen.findByTestId('mcp-server-card-10')).toBeInTheDocument();
    expect(apiMocks.mcpServers).toHaveBeenLastCalledWith(
      { page: 1, pageSize: 50 },
      expect.anything(),
    );
  });
});

describe('MCP 资源子视图·服务端搜索', () => {
  beforeEach(resetDefaults);

  it('resets to page 1 and searches server-side on query change', async () => {
    const user = userEvent.setup();
    const all = Array.from({ length: 60 }, (_, index) =>
      server({ id: index + 10, name: `MCP ${index + 1}`, slug: `mcp-${index + 1}` }),
    );
    apiMocks.mcpServers.mockImplementation(async (params: Record<string, unknown> = {}) => {
      if (!isSelfCall(params)) return respondServers({}, all);
      const q = typeof params.q === 'string' ? params.q : '';
      const page = Number(params.page ?? 1);
      if (q) {
        const hit = all.find((item) => item.slug === q) ?? null;
        return {
          ...respondServers(params, all),
          data: hit ? [hit] : [],
          pagination: {
            page: 1,
            pageSize: 50,
            total: hit ? 1 : 0,
            totalPages: 1,
            hasMore: false,
          },
        };
      }
      const data = page === 1 ? all.slice(0, 2) : page === 2 ? all.slice(50, 52) : [];
      return {
        ...respondServers(params, all),
        data,
        pagination: { page, pageSize: 50, total: 60, totalPages: 2, hasMore: page < 2 },
      };
    });
    renderWithProviders(<ResourcesPage />, { route: '/mcp?page=2' });
    expect(await screen.findByTestId('mcp-server-card-60')).toBeInTheDocument();

    await user.type(screen.getByRole('searchbox', { name: '搜索 MCP' }), 'mcp-55');
    await waitFor(() =>
      expect(apiMocks.mcpServers).toHaveBeenLastCalledWith(
        { page: 1, pageSize: 50, q: 'mcp-55' },
        expect.anything(),
      ),
    );
    expect(await screen.findByTestId('mcp-server-card-64')).toBeInTheDocument();
    expect(screen.queryByTestId('mcp-server-card-60')).toBeNull();
    expect(screen.getByTestId('mcp-builtin-card')).toBeInTheDocument();
    expect(await screen.findByText('共 61 个 MCP（含内置） · 匹配 1 个')).toBeInTheDocument();
    expect(screen.getByTestId('mcp-servers-pagination').textContent).toContain('共 1 个');
    expect(screen.queryByTestId('mcp-servers-pagination-next')).toBeNull();
  });
});

describe('MCP 资源子视图·加载态统计', () => {
  beforeEach(resetDefaults);

  it('shows — and loading hints for stats while the server query is pending', async () => {
    apiMocks.mcpServers.mockReturnValue(new Promise(() => {}));
    renderWithProviders(<ResourcesPage />, { route: '/mcp' });
    expect(await screen.findByTestId('mcp-servers-loading')).toBeInTheDocument();
    const stat = screen.getByTestId('stat-mcp-servers');
    expect(stat.textContent).toContain('—');
    expect(stat.textContent).toContain('加载中');
  });
});

function serverCardCallbacks() {
  return {
    onEdit: vi.fn(),
    onDelete: vi.fn(),
    onCheck: vi.fn(),
    onToggleEnabled: vi.fn(),
    onToggleDirect: vi.fn(),
    onTools: vi.fn(),
    onTokens: vi.fn(),
    onExport: vi.fn(),
  };
}

const recoveredFeedback: CheckOutcome = {
  key: 'mcp:2',
  name: 'GitHub MCP',
  status: 'on',
  toolCount: 4,
  recovered: true,
};

function renderServerCard(
  actions: ReturnType<typeof serverCardCallbacks>,
  onDismissFeedback = vi.fn(),
) {
  renderWithProviders(
    <McpServerCard
      server={github}
      actions={actions}
      checking={false}
      updating={false}
      feedback={recoveredFeedback}
      onDismissFeedback={onDismissFeedback}
    />,
  );
  return { card: screen.getByTestId('mcp-server-card-2'), onDismissFeedback };
}

describe('MCP 服务器卡片·键盘编辑入口', () => {
  it('card stays non-interactive and the edit button handles Enter/Space once', async () => {
    const user = userEvent.setup();
    const actions = serverCardCallbacks();
    const { card } = renderServerCard(actions);

    expect(card.tagName).toBe('ARTICLE');
    expect(card).not.toHaveAttribute('role');
    expect(card).not.toHaveAttribute('tabindex');
    expect(card.className).not.toContain('cursor-pointer');

    const edit = within(card).getByRole('button', { name: '编辑' });
    expect(edit).toHaveAttribute('title', '编辑 GitHub MCP');
    expect(edit.textContent).toBe('');
    expect(edit.querySelector('svg')?.getAttribute('class')).toContain('size-4');
    await user.click(edit);
    expect(actions.onEdit).toHaveBeenCalledTimes(1);

    edit.focus();
    await user.keyboard('{Enter}');
    expect(actions.onEdit).toHaveBeenCalledTimes(2);

    edit.focus();
    await user.keyboard(' ');
    expect(actions.onEdit).toHaveBeenCalledTimes(3);
  });
});

describe('MCP 服务器卡片·不误触', () => {
  it('blank area and feedback panel do not open edit; dismiss stays isolated', async () => {
    const user = userEvent.setup();
    const actions = serverCardCallbacks();
    const { card, onDismissFeedback } = renderServerCard(actions);

    await user.click(within(card).getByRole('heading', { name: 'GitHub MCP' }));
    expect(actions.onEdit).not.toHaveBeenCalled();

    await user.click(within(card).getByText('检查已恢复'));
    expect(actions.onEdit).not.toHaveBeenCalled();

    await user.click(within(card).getByRole('button', { name: '关闭检查结果' }));
    expect(onDismissFeedback).toHaveBeenCalledTimes(1);
    expect(actions.onEdit).not.toHaveBeenCalled();
  });
});

describe('MCP 资源子视图·a11y 可访问名称与 label 关联', () => {
  beforeEach(resetDefaults);

  it('通知提示「去设置」链接的可访问名称包含可见文本', async () => {
    renderWithProviders(<ResourcesPage />, { route: '/mcp' });
    await screen.findByTestId('mcp-builtin-card');
    const link = screen.getByRole('link', { name: '去设置：前往通知设置勾选 MCP 告警事件' });
    expect(link).toHaveTextContent('去设置');
  });

  it('导出弹窗格式单选通过 label 关联且可见文本包含在名称中', async () => {
    const user = userEvent.setup();
    renderWithProviders(<ResourcesPage />, { route: '/mcp' });
    const card = await screen.findByTestId('mcp-server-card-2');
    await user.click(within(card).getByRole('button', { name: '导出' }));
    const dialog = await screen.findByTestId('dialog-mcp-export');
    expect(within(dialog).getByLabelText(/Claude Code JSON/)).toHaveAttribute(
      'id',
      'mcp-export-format-claude',
    );
    const ccswitch = within(dialog).getByLabelText(/CC Switch JSON/);
    expect(ccswitch).toHaveAttribute('id', 'mcp-export-format-ccswitch');
    await user.click(within(dialog).getByText('CC Switch JSON'));
    await waitFor(() => expect(ccswitch).toBeChecked());
  });
});
