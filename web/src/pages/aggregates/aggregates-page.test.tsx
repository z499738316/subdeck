import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation } from 'react-router-dom';
import type { Aggregate, AiModelEntry, Resource } from '@/pages/aggregates/aggregate-types';
import type { MCP_AGGREGATION_LIST_RESPONSE, McpAggregationView } from '@/lib/contracts/generated';
import { renderWithProviders } from '@/test/utils';
import AggregatesPage from './aggregates-page';

const apiMocks = vi.hoisted(() => ({
  aggregates: vi.fn(),
  mcpAggregations: vi.fn(),
  subscriptions: vi.fn(),
  resources: vi.fn(),
  substoreOverview: vi.fn(),
  createMcpAggregation: vi.fn(),
  updateMcpAggregation: vi.fn(),
  deleteMcpAggregation: vi.fn(),
  checkMcpAggregation: vi.fn(),
  aggregateVersions: vi.fn(),
  aggregateVersion: vi.fn(),
  aggregateVersionDiff: vi.fn(),
  restoreAggregateVersion: vi.fn(),
  aggregate: vi.fn(),
  mcpAggregation: vi.fn(),
  mcpAggregationVersions: vi.fn(),
  mcpAggregationVersion: vi.fn(),
  mcpAggregationVersionDiff: vi.fn(),
  restoreMcpAggregationVersion: vi.fn(),
  aggregateKeys: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

function aggregate(overrides: Partial<Aggregate> = {}): Aggregate {
  return {
    id: 101,
    slug: 'demo-a',
    name: '聚合 A',
    kind: 'substore',
    collection: 'default',
    config: {},
    ruleIds: [],
    rulePolicies: {},
    options: {},
    enabled: true,
    hidden: false,
    revision: 1,
    cachedAt: '2026-11-11T00:00:00Z',
    createdAt: '2026-11-01T00:00:00Z',
    updatedAt: '2026-11-10T00:00:00Z',
    subscriptions: ['节点'],
    publicPath: '/sub/demo-a',
    stats: { hasAccessToken: true },
    hasAccessToken: true,
    cachedBytes: 2048,
    ...overrides,
  };
}

function mcpAggregation(overrides: Partial<McpAggregationView> = {}): McpAggregationView {
  const id = overrides.id ?? 201;
  const name = overrides.name ?? 'MCP 聚合 C';
  const slug = overrides.slug ?? 'demo-deck';
  return {
    id,
    name,
    slug,
    description: '演示 MCP 聚合',
    enabled: true,
    expiresAt: null,
    path: `/mcp/g/${slug}`,
    directPath: `/mcp/g/${slug}`,
    url: `https://deck.example.com/mcp/g/${slug}`,
    urlSource: 'setting',
    publicUrlAvailable: true,
    warning: null,
    serverCount: 2,
    enabledServerCount: 2,
    toolCount: 5,
    health: {
      status: 'on',
      lastCheckAt: '2026-11-11T00:00:00Z',
      lastError: '',
      toolCount: 5,
    },
    tokenCount: 2,
    activeTokenCount: 1,
    expiredTokenCount: 0,
    revokedTokenCount: 0,
    members: [],
    revision: 1,
    createdAt: '2026-11-01T00:00:00Z',
    updatedAt: '2026-11-10T00:00:00Z',
    ...overrides,
  };
}

function normalItems(): Aggregate[] {
  return [
    aggregate({ id: 101 }),
    aggregate({
      id: 102,
      slug: 'demo-b',
      name: '聚合 B',
      kind: 'rules',
      config: { ruleType: 'proxy' },
      ruleIds: [1],
      enabled: false,
      hasAccessToken: false,
      stats: {},
      cachedBytes: 0,
      expiresAt: '2026-11-01T00:00:00Z',
      publicPath: '/rules/demo-b',
      subscriptions: [],
    }),
  ];
}

function mcpItems(): McpAggregationView[] {
  return [
    mcpAggregation(),
    mcpAggregation({
      id: 202,
      name: 'MCP 聚合 D',
      slug: 'demo-mcp-d',
      enabled: false,
      serverCount: 1,
      enabledServerCount: 0,
      toolCount: 0,
      tokenCount: 0,
      activeTokenCount: 0,
      expiresAt: '2026-11-02T00:00:00Z',
      health: { status: 'idle', lastCheckAt: '', lastError: '', toolCount: 0 },
    }),
  ];
}

function aiEntry(partial: Partial<AiModelEntry>): AiModelEntry {
  const model = partial.model ?? 'gpt-4o';
  return { model, mappings: [model], enabled: true, type: 'chat', ...partial };
}

function aiResource(): Resource {
  return {
    id: 301,
    slug: 'ai-301',
    name: 'AI 资源 301',
    kind: 'ai_model',
    ruleType: '',
    behavior: 'classical',
    format: 'text',
    interval: 0,
    description: '',
    sourceUrl: '',
    sourceAutoUpdate: false,
    sourceInterval: 0,
    sourceSyncedAt: '',
    sourceCheckedAt: '',
    sourceError: '',
    ai: {
      protocol: 'openai',
      endpoints: [],
      baseUrl: 'https://api.example.com',
      model: 'gpt-4o',
      models: [
        aiEntry({ model: 'gpt-4o', mappings: ['gpt-4o', 'chat-fast'], type: 'chat' }),
        aiEntry({ model: 'embed-x', mappings: ['emb-x'], type: 'embedding' }),
      ],
      modelType: 'chat',
      capabilities: [],
      typeConfig: {},
      limits: {},
      auth: 'bearer',
      allowPrivate: false,
      thinkingPolicy: 'auto',
      hasKey: true,
      budget: {},
      pricing: {},
    },
    tvbox: null,
    enabled: true,
    revision: 1,
    createdAt: '',
    updatedAt: '',
    stats: {},
  } as unknown as Resource;
}

function aiAggregate(overrides: Partial<Aggregate> = {}): Aggregate {
  return {
    id: 301,
    slug: 'demo-ai',
    name: '家庭 AI 聚合',
    kind: 'ai',
    collection: 'default',
    config: {
      mode: 'primary_backup',
      scene: 'all',
      targets: [
        {
          resourceId: 301,
          model: 'gpt-4o',
          type: 'chat',
          mapping: 'gpt-4o',
          priority: 10,
          weight: 10,
        },
        {
          resourceId: 301,
          model: 'embed-x',
          type: 'embedding',
          mapping: 'emb-x',
          priority: 10,
          weight: 10,
        },
      ],
    },
    ruleIds: [],
    rulePolicies: {},
    options: {},
    enabled: true,
    hidden: false,
    revision: 1,
    cachedAt: '',
    createdAt: '2026-11-01T00:00:00Z',
    updatedAt: '2026-11-10T00:00:00Z',
    subscriptions: [],
    publicPath: '/ai/demo-ai',
    hasAccessToken: true,
    stats: { hasAccessToken: true },
    ...overrides,
  };
}

function computeNormalStats(items: Aggregate[]) {
  const now = Date.now();
  const kinds: Record<string, number> = {};
  let enabled = 0;
  let protectedCount = 0;
  let expired = 0;
  for (const item of items) {
    kinds[item.kind] = (kinds[item.kind] ?? 0) + 1;
    const timestamp = item.expiresAt ? Date.parse(item.expiresAt) : NaN;
    const isExpired = Number.isFinite(timestamp) && timestamp <= now;
    if (isExpired) expired += 1;
    if (item.enabled && !isExpired) enabled += 1;
    if (item.hasAccessToken) protectedCount += 1;
  }
  return { total: items.length, enabled, protected: protectedCount, expired, kinds };
}

function computeMcpStats(items: McpAggregationView[]) {
  const now = Date.now();
  let enabled = 0;
  let expired = 0;
  let protectedCount = 0;
  for (const item of items) {
    const timestamp = item.expiresAt ? Date.parse(item.expiresAt) : NaN;
    const isExpired = Number.isFinite(timestamp) && timestamp <= now;
    if (isExpired) expired += 1;
    if (item.enabled && !isExpired) enabled += 1;
    if (Number(item.activeTokenCount) > 0) protectedCount += 1;
  }
  return { total: items.length, enabled, expired, protected: protectedCount };
}

function paginationOf(total: number, params: Record<string, unknown>) {
  const page = Number(params.page ?? 1);
  const pageSize = Number(params.pageSize ?? 50);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  return { page, pageSize, total, totalPages, hasMore: page < totalPages };
}

function matchesNormal(item: Aggregate, params: Record<string, unknown>) {
  const kind = typeof params.kind === 'string' ? params.kind : undefined;
  if (kind && item.kind !== kind) return false;
  const q = typeof params.q === 'string' ? params.q.trim().toLowerCase() : '';
  if (!q) return true;
  return [item.name, item.slug, item.publicPath, ...item.subscriptions]
    .join(' ')
    .toLowerCase()
    .includes(q);
}

function respondNormal(items: Aggregate[], params: Record<string, unknown> = {}) {
  const filtered = items.filter((item) => matchesNormal(item, params));
  const page = Number(params.page ?? 1);
  const pageSize = Number(params.pageSize ?? 50);
  const offset = (page - 1) * pageSize;
  return {
    data: filtered.slice(offset, offset + pageSize),
    pagination: paginationOf(filtered.length, params),
    meta: { formats: [], stats: computeNormalStats(items) },
  };
}

function respondMcp(items: McpAggregationView[], params: Record<string, unknown> = {}) {
  const q = typeof params.q === 'string' ? params.q.trim().toLowerCase() : '';
  const filtered = q
    ? items.filter((item) =>
        [item.name, item.slug, item.description].join(' ').toLowerCase().includes(q),
      )
    : items;
  const page = Number(params.page ?? 1);
  const pageSize = Number(params.pageSize ?? 50);
  const offset = (page - 1) * pageSize;
  return {
    data: filtered.slice(offset, offset + pageSize),
    pagination: paginationOf(filtered.length, params),
    meta: {
      baseUrl: 'https://deck.example.com',
      urlSource: 'setting',
      publicUrlAvailable: true,
      warning: null,
      configuredInvalid: false,
      aggregationCount: items.length,
      stats: computeMcpStats(items),
    },
  };
}

function mockLists(normal: Aggregate[] = normalItems(), mcp: McpAggregationView[] = mcpItems()) {
  apiMocks.aggregates.mockImplementation(async (params: Record<string, unknown> = {}) =>
    respondNormal(normal, params),
  );
  apiMocks.mcpAggregations.mockImplementation(async (params: Record<string, unknown> = {}) =>
    respondMcp(mcp, params),
  );
}

function aggregatesPayload(items: Aggregate[] = normalItems()) {
  return {
    data: items,
    pagination: { page: 1, pageSize: 50, total: items.length, totalPages: 1, hasMore: false },
    meta: { formats: [], stats: computeNormalStats(items) },
  };
}

function mcpPayload(
  items: McpAggregationView[] = mcpItems(),
  overrides: Partial<MCP_AGGREGATION_LIST_RESPONSE['meta']> = {},
): MCP_AGGREGATION_LIST_RESPONSE {
  return {
    data: items,
    pagination: { page: 1, pageSize: 50, total: items.length, totalPages: 1, hasMore: false },
    meta: {
      baseUrl: 'https://deck.example.com',
      urlSource: 'setting',
      publicUrlAvailable: true,
      warning: null,
      configuredInvalid: false,
      aggregationCount: items.length,
      ...overrides,
      stats: overrides.stats ?? computeMcpStats(items),
    },
  };
}

function LocationProbe() {
  const location = useLocation();
  return (
    <output data-testid="location">
      {location.pathname}
      {location.search}
      {location.hash}
    </output>
  );
}

function renderPage(route = '/aggregates') {
  return renderWithProviders(
    <>
      <AggregatesPage />
      <LocationProbe />
    </>,
    { route },
  );
}

function statValue(label: string): string {
  const toolbar = screen.getByRole('toolbar', { name: '聚合筛选与统计' });
  const node = within(toolbar).getByText(label);
  return node.nextElementSibling?.textContent ?? '';
}

function versionListPayload(items: Array<Record<string, unknown>>) {
  const current = items.find((item) => item.isCurrent === true);
  return {
    data: items,
    pagination: {
      page: 1,
      pageSize: 20,
      total: items.length,
      totalPages: Math.max(1, Math.ceil(items.length / 20)),
      hasMore: false,
    },
    meta: {
      currentVersionId: current?.id ?? null,
      currentVersionNo: current?.versionNo ?? null,
      retention: { count: 50, days: 180 },
      note: '版本只保存配置快照',
    },
  };
}

function versionItem(overrides: Record<string, unknown> = {}) {
  return {
    id: 501,
    versionNo: 1,
    createdAt: '2026-12-01T00:00:00.000Z',
    actor: 'admin',
    source: 'manual',
    sourceLabel: '保存',
    contentBytes: 100,
    contentHash: 'hash-1',
    summary: { changed: ['config'] },
    restoredFromVersionNo: null,
    isCurrent: false,
    ...overrides,
  };
}

function mockAggregateVersionApis() {
  apiMocks.aggregateVersions.mockResolvedValue(
    versionListPayload([
      versionItem({ id: 502, versionNo: 2, isCurrent: true }),
      versionItem({ id: 501, versionNo: 1, isCurrent: false }),
    ]),
  );
  apiMocks.aggregateVersion.mockResolvedValue({
    data: {
      ...versionItem(),
      contentFormat: 'json',
      content: '{}',
      truncated: false,
      redaction: true,
      note: '',
    },
  });
  apiMocks.aggregateVersionDiff.mockResolvedValue({
    data: {
      identical: false,
      from: versionItem(),
      to: versionItem({ id: 502, versionNo: 2 }),
      fromText: '{}',
      toText: '{"a":1}',
      summary: { changed: ['config'] },
      redaction: true,
      note: '',
      truncated: false,
    },
  });
  apiMocks.restoreAggregateVersion.mockResolvedValue({
    data: { aggregate: { id: 101, revision: 2 }, restoredFromVersionNo: 1 },
  });
  apiMocks.aggregate.mockResolvedValue({ data: aggregate({ revision: 2 }) });
}

function mockMcpVersionApis() {
  apiMocks.mcpAggregationVersions.mockResolvedValue(
    versionListPayload([versionItem({ id: 601, versionNo: 1, isCurrent: true })]),
  );
  apiMocks.mcpAggregationVersion.mockResolvedValue({
    data: {
      ...versionItem({ id: 601 }),
      contentFormat: 'json',
      content: '{}',
      truncated: false,
      redaction: true,
      note: '',
    },
  });
  apiMocks.mcpAggregationVersionDiff.mockResolvedValue({
    data: {
      identical: true,
      from: versionItem({ id: 601 }),
      to: versionItem({ id: 601 }),
      fromText: '',
      toText: '',
      summary: { changed: [] },
      redaction: true,
      note: '',
      truncated: false,
    },
  });
  apiMocks.restoreMcpAggregationVersion.mockResolvedValue({
    data: { aggregation: { id: 201, revision: 2 } },
  });
  apiMocks.mcpAggregation.mockResolvedValue({
    data: { aggregation: mcpAggregation({ revision: 2 }) },
  });
}

function mockVersionApis() {
  mockAggregateVersionApis();
  mockMcpVersionApis();
  apiMocks.aggregateKeys.mockResolvedValue({
    data: [],
    meta: { max: 20, keyCount: 0, enabledKeyCount: 0 },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockLists();
  mockVersionApis();
  apiMocks.subscriptions.mockResolvedValue({
    data: [],
    pagination: { page: 1, pageSize: 50, total: 0, totalPages: 1, hasMore: false },
  });
  apiMocks.resources.mockResolvedValue({
    data: [],
    pagination: { page: 1, pageSize: 50, total: 0, totalPages: 1, hasMore: false },
  });
  apiMocks.substoreOverview.mockResolvedValue({
    data: [],
    pagination: { page: 1, pageSize: 50, total: 0, totalPages: 1, hasMore: false },
    meta: {
      engineReady: true,
      summary: {},
      lastCheckedAt: '',
      settings: { autoEnabled: false, intervalHours: 24, flowThreshold: 80, expireDays: 7 },
      auto: { enabled: false, intervalHours: 24, lastRunAt: '', nextRunAt: '', dueInSeconds: null },
      activeRun: null,
      generatedAt: '',
    },
  });
  apiMocks.createMcpAggregation.mockResolvedValue({
    aggregation: mcpAggregation({ id: 203, name: 'MCP 聚合 E', slug: 'demo-e' }),
  });
  apiMocks.updateMcpAggregation.mockResolvedValue({
    aggregation: mcpAggregation(),
  });
  apiMocks.deleteMcpAggregation.mockResolvedValue({ ok: true });
  apiMocks.checkMcpAggregation.mockResolvedValue({ results: [] });
});

describe('聚合列表页双源渲染', () => {
  it('renders only normal cards on /aggregates without mixing MCP', async () => {
    renderPage();
    expect(await screen.findByTestId('card-substore-101')).toBeInTheDocument();
    expect(await screen.findByTestId('card-rules-102')).toBeInTheDocument();
    expect(screen.queryByTestId('card-mcp-201')).not.toBeInTheDocument();
    expect(screen.queryByTestId('card-mcp-202')).not.toBeInTheDocument();
    expect(screen.getByTestId('card-substore-101')).toHaveAttribute('aria-label', '聚合 A 聚合');
    // 「全部」给普通聚合传入分页/搜索参数；MCP 仅用 pageSize=1 轻量取全量统计。
    expect(apiMocks.aggregates).toHaveBeenCalledWith({ page: 1, pageSize: 50 }, expect.anything());
    expect(apiMocks.mcpAggregations).toHaveBeenCalledWith(
      { page: 1, pageSize: 1 },
      expect.anything(),
    );
  });

  it('shows only MCP cards on /aggregates?kind=mcp', async () => {
    renderPage('/aggregates?kind=mcp');
    expect(await screen.findByTestId('card-mcp-201')).toBeInTheDocument();
    expect(screen.getByTestId('card-mcp-202')).toBeInTheDocument();
    expect(screen.queryByTestId('card-substore-101')).not.toBeInTheDocument();
    expect(screen.queryByTestId('card-rules-102')).not.toBeInTheDocument();
    expect(screen.getByTestId('filter-mcp')).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('聚合列表页页头与工具条', () => {
  it('renders the compact page header, four stats and the new chip labels', async () => {
    renderPage();
    await screen.findByTestId('card-substore-101');

    expect(screen.getByRole('heading', { name: '聚合' })).toBeInTheDocument();
    expect(screen.queryByText('公开链接与访问密钥在此创建。')).toBeNull();

    const toolbar = screen.getByRole('toolbar', { name: '聚合筛选与统计' });
    for (const label of ['聚合总数', '已发布', '受保护', '已到期']) {
      expect(within(toolbar).getByText(label)).toBeInTheDocument();
    }
    expect(within(toolbar).getByTestId('filter-ai')).toHaveTextContent('AI 聚合');
    expect(toolbar.textContent).not.toContain('AI 网关');
    expect(toolbar.textContent).not.toContain('网关场景');
  });
});

describe('聚合列表页筛选与搜索', () => {
  it('matches the MCP name, slug and description through the server query', async () => {
    renderPage('/aggregates?kind=mcp&q=demo-deck');
    expect(await screen.findByTestId('card-mcp-201')).toBeInTheDocument();
    expect(screen.queryByTestId('card-mcp-202')).not.toBeInTheDocument();
    expect(screen.queryByTestId('card-substore-101')).not.toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent('q=demo-deck');
    expect(apiMocks.mcpAggregations).toHaveBeenCalledWith(
      { page: 1, pageSize: 50, q: 'demo-deck' },
      expect.anything(),
    );
  });

  it('shows the filtered empty state and clears filters back to all cards', async () => {
    const user = userEvent.setup();
    renderPage('/aggregates?q=不存在的聚合');
    expect(await screen.findByTestId('state-filtered-empty')).toBeInTheDocument();
    expect(screen.queryByTestId('card-mcp-201')).not.toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent('q=');

    await user.click(
      within(screen.getByTestId('state-filtered-empty')).getByRole('button', { name: '清除筛选' }),
    );
    expect(await screen.findByTestId('card-substore-101')).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent('/aggregates');
    expect(screen.getByTestId('location').textContent).not.toContain('q=');
  });
});

describe('聚合列表页公开地址 warning', () => {
  const warning = {
    code: 'public_url_unavailable',
    message: '无法生成绝对地址，请使用相对路径或配置对外地址',
  };

  it('renders an object warning once above the grid and never inside the cards', async () => {
    apiMocks.mcpAggregations.mockResolvedValue(
      mcpPayload(
        mcpItems().map((item) => ({
          ...item,
          warning,
          publicUrlAvailable: false,
          urlSource: 'relative',
          url: item.path,
        })),
        { warning, publicUrlAvailable: false, urlSource: 'relative' },
      ),
    );
    renderPage('/aggregates?kind=mcp');
    const card = await screen.findByTestId('card-mcp-201');
    const banners = screen.getAllByTestId('mcp-warning');
    expect(banners).toHaveLength(1);
    expect(banners[0]).toHaveTextContent(warning.message);
    expect(card.textContent).not.toContain(warning.message);
    expect(card.textContent).not.toContain('[object Object]');
    expect(document.body.textContent).not.toContain('[object Object]');
    expect(within(card).getByText('/mcp/g/demo-deck')).toHaveAttribute('title', '/mcp/g/demo-deck');
  });

  it('disables the card copy action when only a relative address is available', async () => {
    apiMocks.mcpAggregations.mockResolvedValue(
      mcpPayload(
        mcpItems().map((item) => ({
          ...item,
          publicUrlAvailable: false,
          urlSource: 'relative',
          url: item.path,
        })),
        { publicUrlAvailable: false, urlSource: 'relative' },
      ),
    );
    renderPage('/aggregates?kind=mcp');
    const card = await screen.findByTestId('card-mcp-201');
    const copy = within(card).getByTestId('action-copy-201');
    expect(copy).toBeDisabled();
    expect(copy).toHaveAttribute('title', '对外地址未配置');
    expect(screen.getByTestId('action-copy-202')).toBeDisabled();
  });
});

describe('聚合列表页双源错误隔离', () => {
  it('keeps normal cards when MCP stats fail in the all view without merged error bars', async () => {
    apiMocks.mcpAggregations.mockRejectedValueOnce(new Error('boom'));
    renderPage();
    expect(await screen.findByTestId('card-substore-101')).toBeInTheDocument();
    expect(screen.queryByTestId('error-mcp-inline')).not.toBeInTheDocument();
    expect(screen.queryByTestId('state-mcp-error')).not.toBeInTheDocument();
    expect(await screen.findByText('MCP 不可用，统计暂不可用')).toBeInTheDocument();
    expect(statValue('聚合总数')).toBe('—');
    expect(apiMocks.mcpAggregations).toHaveBeenCalledTimes(1);
  });

  it('shows and retries the MCP error state only in the MCP view', async () => {
    const user = userEvent.setup();
    apiMocks.mcpAggregations.mockRejectedValueOnce(new Error('boom'));
    renderPage('/aggregates?kind=mcp');
    expect(await screen.findByTestId('state-mcp-error')).toBeInTheDocument();
    expect(screen.queryByTestId('state-error')).not.toBeInTheDocument();
    expect(screen.queryByTestId('card-mcp-201')).not.toBeInTheDocument();

    await user.click(
      within(screen.getByTestId('state-mcp-error')).getByRole('button', { name: '重试' }),
    );
    expect(await screen.findByTestId('card-mcp-201')).toBeInTheDocument();
    expect(apiMocks.mcpAggregations).toHaveBeenCalledTimes(2);
  });

  it('keeps MCP view returning cards when the normal stats source fails', async () => {
    apiMocks.aggregates.mockRejectedValueOnce(new Error('boom'));
    renderPage('/aggregates?kind=mcp');
    expect(await screen.findByTestId('card-mcp-201')).toBeInTheDocument();
    expect(screen.queryByTestId('state-error')).not.toBeInTheDocument();
    expect(await screen.findByText('普通聚合不可用，统计暂不可用')).toBeInTheDocument();
  });

  it('shows and retries the normal error state in the all view', async () => {
    const user = userEvent.setup();
    apiMocks.aggregates.mockRejectedValueOnce(new Error('boom'));
    renderPage();
    expect(await screen.findByTestId('state-error')).toBeInTheDocument();
    expect(screen.queryByTestId('state-mcp-error')).not.toBeInTheDocument();
    expect(screen.queryByTestId('card-substore-101')).not.toBeInTheDocument();

    await user.click(
      within(screen.getByTestId('state-error')).getByRole('button', { name: '重试' }),
    );
    expect(await screen.findByTestId('card-substore-101')).toBeInTheDocument();
    expect(apiMocks.aggregates).toHaveBeenCalledTimes(2);
    expect(apiMocks.mcpAggregations).toHaveBeenCalledTimes(1);
  });
});

function expectSixTypePicker(picker: HTMLElement) {
  expect(within(picker).getByText('新建聚合')).toBeInTheDocument();
  expect(within(picker).getByText('选择类型后创建；类型创建后不可更改。')).toBeInTheDocument();
  const optionIds = [...picker.querySelectorAll('[data-testid^="type-option-"]')]
    .map((node) => node.getAttribute('data-testid'))
    .sort();
  expect(optionIds).toEqual(
    ['rules', 'tvbox', 'book_source', 'ai', 'profile', 'file']
      .map((kind) => `type-option-${kind}`)
      .sort(),
  );
  for (const label of ['规则聚合', 'TVBox 聚合', '书源聚合', 'AI 聚合', '整包配置', '文件聚合']) {
    expect(within(picker).getByText(label)).toBeInTheDocument();
  }
  expect(picker.textContent).not.toContain('AI 网关');
  expect(within(picker).queryByTestId('type-option-mcp')).not.toBeInTheDocument();
  expect(within(picker).queryByTestId('type-option-substore')).not.toBeInTheDocument();
}

function expectLockedRulesEditor(editor: HTMLElement) {
  expect(within(editor).getByText('新建规则聚合')).toBeInTheDocument();
  expect(within(editor).getByText('规则聚合')).toBeInTheDocument();
  expect(within(editor).getByText(/类型创建后不可更改/)).toBeInTheDocument();
  expect(within(editor).queryByRole('radiogroup', { name: '聚合类型' })).not.toBeInTheDocument();
}

describe('聚合列表页唯一创建入口', () => {
  it('opens the six-type picker from the only create action and enters the chosen editor', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByTestId('card-substore-101');
    expect(screen.getAllByTestId('action-new-aggregate')).toHaveLength(1);
    expect(screen.getByTestId('action-new-aggregate')).toHaveAttribute('aria-label', '新建');
    expect(screen.getByTestId('action-new-aggregate').textContent).toBe('');

    await user.click(screen.getByTestId('action-new-aggregate'));
    const picker = await screen.findByTestId('dialog-type-picker');
    expectSixTypePicker(picker);
    expect(screen.queryByTestId('dialog-aggregate')).not.toBeInTheDocument();

    await user.click(within(picker).getByTestId('type-option-rules'));
    const editor = await screen.findByTestId('dialog-aggregate');
    await waitFor(() => expect(screen.queryByTestId('dialog-type-picker')).not.toBeInTheDocument());
    expectLockedRulesEditor(editor);
    expect(screen.getByTestId('location').textContent).toBe('/aggregates');
  });

  it('opens the MCP editor in place from the MCP type page without navigating', async () => {
    const user = userEvent.setup();
    renderPage('/aggregates?kind=mcp');
    await screen.findByTestId('card-mcp-201');
    expect(screen.getByTestId('filter-mcp')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('action-new-aggregate')).toHaveAttribute(
      'aria-label',
      '新建 MCP 聚合',
    );

    await user.click(screen.getByTestId('action-new-aggregate'));
    expect(await screen.findByTestId('dialog-mcp-aggregate-editor')).toBeInTheDocument();
    expect(screen.queryByTestId('dialog-aggregate')).not.toBeInTheDocument();
    expect(screen.queryByTestId('dialog-type-picker')).not.toBeInTheDocument();
    expect(screen.getByTestId('location').textContent).toBe('/aggregates?kind=mcp');
    expect(screen.getByTestId('location').textContent).not.toContain('/aggregates/mcp/');
  });

  it('keeps kind=mcp after creating an MCP aggregation', async () => {
    const user = userEvent.setup();
    renderPage('/aggregates?kind=mcp');
    await screen.findByTestId('card-mcp-201');
    await user.click(screen.getByTestId('action-new-aggregate'));
    const mcpEditor = await screen.findByTestId('dialog-mcp-aggregate-editor');

    await user.type(within(mcpEditor).getByPlaceholderText('例如：团队工具聚合'), 'MCP 聚合 E');
    await user.click(within(mcpEditor).getByRole('button', { name: '创建聚合' }));

    await waitFor(() => expect(apiMocks.createMcpAggregation).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('kind=mcp'));
    expect(screen.getByTestId('location')).not.toHaveTextContent('/aggregates/mcp');
    expect(screen.queryByTestId('card-substore-101')).not.toBeInTheDocument();
    expect(await screen.findByTestId('card-mcp-201')).toBeInTheDocument();
  });
});

describe('聚合列表页 MCP 删除确认', () => {
  it('asks for confirmation with member/token counts and does not delete on cancel', async () => {
    const user = userEvent.setup();
    renderPage('/aggregates?kind=mcp');
    await screen.findByTestId('card-mcp-201');

    await user.click(screen.getByTestId('action-delete-201'));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('删除 MCP 聚合？')).toBeInTheDocument();
    expect(dialog).toHaveTextContent('2 个成员、2 个 Token');
    expect(dialog).toHaveTextContent('此操作不可恢复');
    expect(dialog).toHaveTextContent('我了解公开地址立即失效且成员与 Token 全部删除');
    expect(within(dialog).getByRole('button', { name: '删除聚合' })).toBeDisabled();

    await user.click(within(dialog).getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(apiMocks.deleteMcpAggregation).not.toHaveBeenCalled();
  });
});

describe('聚合列表页统计口径', () => {
  it('counts 已到期 across normal and MCP by expiresAt without waiting for enabled rewrite', async () => {
    renderPage();
    await screen.findByTestId('card-substore-101');
    expect(statValue('聚合总数')).toBe('4');
    expect(statValue('已发布')).toBe('2');
    expect(statValue('受保护')).toBe('2');
    // 102（普通）与 202（MCP）都已到期：一处停用、一处后台尚未改写 enabled 也计入。
    expect(statValue('已到期')).toBe('2');
    expect(screen.getByTestId('page-aggregates').textContent).not.toContain('有缓存');
    expect(screen.getByTestId('page-aggregates').querySelectorAll('.sd-scene-pill')).toHaveLength(
      0,
    );
  });

  it('counts an expired but still-enabled aggregate and drops MCP protected count', async () => {
    apiMocks.aggregates.mockResolvedValue(
      aggregatesPayload([
        aggregate({ id: 101, expiresAt: '2026-11-03T00:00:00Z' }),
        ...normalItems().slice(1),
      ]),
    );
    apiMocks.mcpAggregations.mockResolvedValue(
      mcpPayload(mcpItems().map((item) => ({ ...item, activeTokenCount: 0 }))),
    );
    renderPage();
    await screen.findByTestId('card-substore-101');
    expect(statValue('受保护')).toBe('1');
    expect(statValue('已到期')).toBe('3');
    // 已过期但 enabled=true：卡片第一行显示到期停止，开关按关渲染，状态为到期。
    const card = screen.getByTestId('card-substore-101');
    expect(within(card).getByTestId('card-expiry-101').textContent).toBe('到期停止');
    expect(within(card).getByRole('switch')).not.toBeChecked();
    expect(card.textContent).toContain('到期');
    expect(card.textContent).not.toContain('链接不可用');
  });
});

function renderAiPage(route = '/aggregates?kind=ai') {
  apiMocks.aggregates.mockResolvedValue(aggregatesPayload([aiAggregate()]));
  apiMocks.resources.mockResolvedValue({
    data: [aiResource()],
    pagination: { page: 1, pageSize: 50, total: 1, totalPages: 1, hasMore: false },
  });
  return renderPage(route);
}

describe('AI 聚合页（kind=ai）', () => {
  it('uses the AI header and overview, hides generic stats/URL note, renders AI cards', async () => {
    renderAiPage();
    expect(await screen.findByTestId('card-ai-301')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'AI 聚合' })).toBeInTheDocument();
    expect(screen.queryByText('一个地址接入多类模型；用 model 选择。')).toBeNull();
    expect(screen.getByTestId('action-new-aggregate')).toHaveAttribute(
      'aria-label',
      '新建 AI 聚合',
    );
    // 2026-11-30 界面批：9 个页签统一显示 URL 提示（<720 由 CSS 隐藏）。
    expect(screen.getByText('筛选与搜索会写入 URL，可直接分享。')).toBeInTheDocument();
    expect(screen.queryByText('聚合总数')).toBeNull();

    const overview = await screen.findByTestId('ai-aggregates-overview');
    await waitFor(() =>
      expect(within(overview).getByTestId('ai-overview-targets')).toHaveTextContent('2'),
    );
    // 方案 B：对外名按有效目标 mapping 去重（gpt-4o、emb-x），行 mappings 的 chat-fast 未添加不计数。
    expect(within(overview).getByTestId('ai-overview-names')).toHaveTextContent('2');
    expect(within(overview).getByTestId('ai-overview-health')).toHaveTextContent('2/2');
    expect(overview.textContent).toContain('覆盖：对话 1 · 向量 1');

    const card = screen.getByTestId('card-ai-301');
    // 统一骨架：描述两行（描述 + 模式），目标/对外名/健康在数据区一行 3 格。
    const desc = card.querySelector('[data-slot="desc"]')!;
    expect(desc.textContent).toContain('主备');
    const facts = card.querySelector('[data-testid="card-facts-301"]')!;
    expect(facts.textContent).toContain('目标');
    expect(facts.textContent).toContain('对外名');
    expect(facts.textContent).toContain('健康');
    expect(facts.textContent).toContain('2/2');
    expect(card.textContent).toContain('AI 聚合');
    expect(card.textContent).toContain('受保护');
    expect(within(card).getByTestId('action-access-ai-301')).toBeInTheDocument();
    expect(within(card).queryByTestId('action-connect-301')).toBeNull();
    expect(within(card).queryByTestId('action-gateway-301')).toBeNull();
  });

  it('shows the AI filtered empty state from the server search without stale cards', async () => {
    mockLists([aiAggregate()], mcpItems());
    apiMocks.resources.mockResolvedValue({
      data: [aiResource()],
      pagination: { page: 1, pageSize: 50, total: 1, totalPages: 1, hasMore: false },
    });
    renderPage('/aggregates?kind=ai&q=不存在的聚合');
    expect(await screen.findByTestId('state-filtered-empty')).toHaveTextContent(
      '没有匹配的 AI 聚合。',
    );
    expect(screen.queryByTestId('card-ai-301')).not.toBeInTheDocument();
    expect(screen.queryByTestId('ai-aggregates-overview')).not.toBeInTheDocument();
    expect(apiMocks.aggregates).toHaveBeenCalledWith(
      { page: 1, pageSize: 50, kind: 'ai', q: '不存在的聚合' },
      expect.anything(),
    );
  });
});

describe('AI 聚合页状态与接入', () => {
  it('shows the AI empty state without a duplicate create action or overview', async () => {
    apiMocks.aggregates.mockResolvedValue(aggregatesPayload([]));
    renderPage('/aggregates?kind=ai');
    const empty = await screen.findByTestId('state-ai-empty');
    expect(empty.textContent).toContain('还没有 AI 聚合。');
    expect(empty.textContent).toContain('点击右上角 + 新建 AI 聚合。');
    expect(empty.querySelectorAll('button')).toHaveLength(0);
    expect(screen.queryByTestId('ai-aggregates-overview')).toBeNull();
  });

  it('hides the overview while the aggregate query fails and shows the list error', async () => {
    apiMocks.aggregates.mockRejectedValue(new Error('boom'));
    apiMocks.resources.mockResolvedValue({
      data: [aiResource()],
      pagination: { page: 1, pageSize: 50, total: 1, totalPages: 1, hasMore: false },
    });
    renderPage('/aggregates?kind=ai');
    expect(await screen.findByTestId('state-error')).toBeInTheDocument();
    expect(screen.queryByTestId('ai-aggregates-overview')).toBeNull();
  });

  it('opens the access dialog from the AI card with the loaded resources', async () => {
    const user = userEvent.setup();
    renderAiPage();
    await screen.findByTestId('card-ai-301');
    await user.click(screen.getByTestId('action-access-ai-301'));
    const dialog = await screen.findByTestId('ai-access-dialog');
    expect(dialog.textContent).toContain('AI 聚合接入');
    expect(dialog.textContent).toContain('家庭 AI 聚合');
    expect(dialog.textContent).toContain('/ai/demo-ai/v1');
    // 方案 B：接入弹窗只列已添加为目标 mapping（chat-fast 未添加，不展示）。
    expect(dialog.textContent).not.toContain('chat-fast');
    expect(dialog.textContent).not.toContain('AI 网关');
  });
});

describe('聚合列表页新建入口随筛选直达', () => {
  it('kind=file 时新建直接进入文件表单，编辑器内无类型选择器', async () => {
    const user = userEvent.setup();
    renderPage('/aggregates?kind=file');
    expect(await screen.findByTestId('filter-file')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('action-new-aggregate')).toHaveAttribute(
      'aria-label',
      '新建文件聚合',
    );
    await user.click(screen.getByTestId('action-new-aggregate'));
    const editor = await screen.findByTestId('dialog-aggregate');
    expect(screen.queryByTestId('dialog-type-picker')).not.toBeInTheDocument();
    expect(within(editor).getByRole('heading', { name: '新建文件聚合' })).toBeInTheDocument();
    expect(within(editor).getByRole('radiogroup', { name: '文件格式' })).toBeInTheDocument();
    expect(within(editor).getByText(/类型创建后不可更改/)).toBeInTheDocument();
    expect(within(editor).queryByRole('radiogroup', { name: '聚合类型' })).not.toBeInTheDocument();
  });

  it('全部筛选先选类型，选择书源后打开书源编辑器', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByTestId('card-substore-101');
    await user.click(screen.getByTestId('action-new-aggregate'));
    const picker = await screen.findByTestId('dialog-type-picker');
    await user.click(within(picker).getByTestId('type-option-book_source'));
    const editor = await screen.findByTestId('dialog-aggregate');
    expect(within(editor).getByRole('heading', { name: '新建书源聚合' })).toBeInTheDocument();
    expect(within(editor).queryByRole('radiogroup', { name: '聚合类型' })).not.toBeInTheDocument();
  });

  it('kind=substore 类型页直接打开代理订阅聚合创建', async () => {
    const user = userEvent.setup();
    renderPage('/aggregates?kind=substore');
    expect(await screen.findByTestId('filter-substore')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('action-new-aggregate')).toHaveAttribute(
      'aria-label',
      '新建代理订阅聚合',
    );
    await user.click(screen.getByTestId('action-new-aggregate'));
    const editor = await screen.findByTestId('dialog-aggregate');
    expect(screen.queryByTestId('dialog-type-picker')).not.toBeInTheDocument();
    expect(within(editor).getByRole('heading', { name: '新建代理订阅聚合' })).toBeInTheDocument();
  });
});

function manyNormal(count: number): Aggregate[] {
  return Array.from({ length: count }, (_, index) =>
    aggregate({
      id: 500 + index,
      slug: `page-${index + 1}`,
      name: `分页聚合 ${index + 1}`,
      kind: index % 2 === 0 ? 'substore' : 'rules',
      hasAccessToken: false,
      stats: {},
    }),
  );
}

describe('聚合列表页服务端分页与搜索', () => {
  it('requests the URL page from the server and paginates without拉全量', async () => {
    const user = userEvent.setup();
    mockLists(manyNormal(60));
    renderPage('/aggregates?page=2');
    expect(await screen.findByTestId('card-substore-550')).toBeInTheDocument();
    expect(screen.queryByTestId('card-substore-500')).not.toBeInTheDocument();
    expect(apiMocks.aggregates).toHaveBeenCalledWith({ page: 2, pageSize: 50 }, expect.anything());
    const pagination = screen.getByTestId('list-pagination');
    expect(pagination.textContent).toContain('共 60 个');
    expect(pagination.textContent).toContain('第 2/2 页');
    expect(pagination.textContent).toContain('每页 50 个');
    expect(screen.getByTestId('list-pagination-next')).toBeDisabled();
    await user.click(screen.getByTestId('list-pagination-prev'));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/aggregates'));
    expect(await screen.findByTestId('card-substore-500')).toBeInTheDocument();
    expect(apiMocks.aggregates).toHaveBeenLastCalledWith(
      { page: 1, pageSize: 50 },
      expect.anything(),
    );
  });
});

describe('聚合列表页服务端筛选与搜索', () => {
  it('filters and searches on the server, resets page on kind/search changes and clears filters', async () => {
    const user = userEvent.setup();
    const all = manyNormal(60);
    // 保持服务端 total/pagination 语义，同时限制渲染卡片数量避免 jsdom 负载过高。
    apiMocks.aggregates.mockImplementation(async (params: Record<string, unknown> = {}) => {
      const full = respondNormal(all, params);
      return { ...full, data: full.data.slice(0, 2) };
    });
    renderPage('/aggregates?page=2');
    expect(await screen.findByTestId('card-substore-550')).toBeInTheDocument();
    expect(apiMocks.aggregates).toHaveBeenLastCalledWith(
      { page: 2, pageSize: 50 },
      expect.anything(),
    );

    await user.click(screen.getByTestId('filter-rules'));
    await waitFor(() => expect(screen.getByTestId('location').textContent).not.toContain('page='));
    expect(screen.getByTestId('location')).toHaveTextContent('kind=rules');
    expect(apiMocks.aggregates).toHaveBeenLastCalledWith(
      { page: 1, pageSize: 50, kind: 'rules' },
      expect.anything(),
    );
    expect(await screen.findByTestId('list-pagination')).toHaveTextContent('共 30 个');

    await user.click(screen.getByTestId('filter-all'));
    const searchbox = screen.getByRole('searchbox');
    await user.type(searchbox, 'page-58');
    await waitFor(() =>
      expect(apiMocks.aggregates).toHaveBeenLastCalledWith(
        { page: 1, pageSize: 50, q: 'page-58' },
        expect.anything(),
      ),
    );
    expect(await screen.findByTestId('card-rules-557')).toBeInTheDocument();
    expect(screen.getByTestId('list-pagination').textContent).toContain('共 1 个');
    expect(screen.getByTestId('list-pagination').textContent).toContain('每页 50 个');
    expect(screen.queryByTestId('list-pagination-next')).not.toBeInTheDocument();

    await user.clear(searchbox);
    await user.type(searchbox, 'zzz');
    const filtered = await screen.findByTestId('state-filtered-empty');
    expect(filtered).toHaveTextContent('没有匹配的结果。');
    await user.click(within(filtered).getByRole('button', { name: '清除筛选' }));
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/aggregates'));
    expect(await screen.findByTestId('card-substore-500')).toBeInTheDocument();
  });
});

describe('聚合列表页版本历史入口', () => {
  it('普通聚合卡片打开同一通用弹窗并加载 20/页列表', async () => {
    const user = userEvent.setup();
    renderPage();
    const card = await screen.findByTestId('card-substore-101');
    await user.click(within(card).getByTestId('action-versions-101'));
    const dialog = await screen.findByTestId('dialog-version-history');
    expect(within(dialog).getByRole('heading', { name: '聚合 A 版本历史' })).toBeInTheDocument();
    await waitFor(() =>
      expect(apiMocks.aggregateVersions).toHaveBeenCalledWith(101, { page: 1, pageSize: 20 }),
    );
    expect(await within(dialog).findByText('v2')).toBeInTheDocument();
  });

  it('MCP 聚合卡片打开同一弹窗并走 MCP 版本接口', async () => {
    const user = userEvent.setup();
    renderPage('/aggregates?kind=mcp');
    const card = await screen.findByTestId('card-mcp-201');
    await user.click(within(card).getByTestId('action-versions-201'));
    const dialog = await screen.findByTestId('dialog-version-history');
    expect(
      within(dialog).getByRole('heading', { name: 'MCP 聚合 C 版本历史' }),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(apiMocks.mcpAggregationVersions).toHaveBeenCalledWith(201, {
        page: 1,
        pageSize: 20,
      }),
    );
    expect(apiMocks.aggregateVersions).not.toHaveBeenCalled();
    expect(apiMocks.mcpAggregation).not.toHaveBeenCalled();
  });

  it('编辑弹窗打开版本历史传递 draftDirty，恢复成功后关闭编辑弹窗', async () => {
    const user = userEvent.setup();
    renderPage();
    const card = await screen.findByTestId('card-substore-101');
    await user.click(within(card).getByTestId('action-edit-101'));
    const editor = await screen.findByTestId('dialog-aggregate');
    const nameInput = within(editor).getByLabelText(/名称/) as HTMLInputElement;
    await user.type(nameInput, '改');
    await user.click(within(editor).getByTestId('action-editor-versions'));
    const dialog = await screen.findByTestId('dialog-version-history');
    expect(within(dialog).getByRole('heading', { name: '聚合 A 版本历史' })).toBeInTheDocument();
    await within(dialog).findByRole('button', { name: '恢复 v1' });
    await user.click(within(dialog).getByRole('button', { name: '恢复 v1' }));
    const confirm = await screen.findByRole('alertdialog');
    expect(within(confirm).getByText('编辑器里未保存的修改会丢失。')).toBeInTheDocument();
    await user.click(within(confirm).getByRole('checkbox'));
    await user.click(within(confirm).getByRole('button', { name: '恢复此版本' }));
    await waitFor(() => expect(apiMocks.restoreAggregateVersion).toHaveBeenCalledWith(101, 501, 1));
    await waitFor(() => expect(screen.queryByTestId('dialog-aggregate')).toBeNull());
    expect(screen.getByTestId('dialog-version-history')).toBeInTheDocument();
  });
});

describe('聚合列表页服务端统计与页码恢复', () => {
  it('uses server meta.stats for chips and top stats and keeps all count normal-only', async () => {
    mockLists(manyNormal(60));
    renderPage('/aggregates?page=2');
    expect(await screen.findByTestId('card-substore-550')).toBeInTheDocument();
    // 当前页只有 10 条，但统计与计数取全量 60 条。
    expect(statValue('聚合总数')).toBe('62');
    expect(statValue('已发布')).toBe('61');
    expect(statValue('受保护')).toBe('1');
    expect(screen.getByTestId('filter-all').textContent).toBe('全部不含 MCP 聚合60');
    expect(screen.getByTestId('filter-substore').textContent).toBe('代理订阅30');
    expect(screen.getByTestId('filter-mcp').textContent).toBe('MCP 聚合2');
    const toolbar = screen.getByRole('toolbar', { name: '聚合搜索' });
    expect(within(toolbar).getByText('共 60 个结果')).toBeInTheDocument();
  });

  it('recovers an out-of-range page to the last page and removes page when total is zero', async () => {
    mockLists(manyNormal(60));
    renderPage('/aggregates?page=5');
    expect(await screen.findByTestId('card-substore-550')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('page=2'));
    expect(apiMocks.aggregates).toHaveBeenLastCalledWith(
      { page: 2, pageSize: 50 },
      expect.anything(),
    );

    mockLists([]);
    renderPage('/aggregates?page=3');
    const empties = await screen.findAllByTestId('state-empty');
    expect(empties.length).toBeGreaterThan(0);
    await waitFor(() => {
      const locations = screen.getAllByTestId('location');
      expect(locations.some((node) => node.textContent === '/aggregates')).toBe(true);
    });
  });

  it('shows — for all stats and chips while either source is loading or failed', async () => {
    apiMocks.mcpAggregations.mockReturnValue(new Promise(() => {}));
    renderPage();
    expect(await screen.findByTestId('card-substore-101')).toBeInTheDocument();
    expect(statValue('聚合总数')).toBe('—');
    expect(statValue('已发布')).toBe('—');
    expect(statValue('受保护')).toBe('—');
    expect(statValue('已到期')).toBe('—');
    expect(screen.getByTestId('filter-all').textContent).toBe('全部不含 MCP 聚合2');
    expect(screen.getByTestId('filter-mcp').textContent).toBe('MCP 聚合—');
    expect(screen.getByTestId('filter-mcp').getAttribute('title')).toBe('MCP 聚合加载中');
    expect(screen.getByText('MCP 加载中，统计暂不可用')).toBeInTheDocument();
  });
});
