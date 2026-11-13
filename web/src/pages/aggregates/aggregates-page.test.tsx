import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation } from 'react-router-dom';
import type { Aggregate, McpAggregation, McpAggregationListResponse } from '@/lib/api-types';
import { secretVault } from '@/lib/secret-vault';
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
    cachedBytes: 2048,
    ...overrides,
  };
}

function mcpAggregation(overrides: Partial<McpAggregation> = {}): McpAggregation {
  const id = overrides.id ?? 201;
  const name = overrides.name ?? 'MCP 聚合 C';
  const slug = overrides.slug ?? 'demo-deck';
  return {
    id,
    name,
    slug,
    description: '演示 MCP 聚合',
    enabled: true,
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
      stats: {},
      cachedBytes: 0,
      publicPath: '/rules/demo-b',
      subscriptions: [],
    }),
  ];
}

function mcpItems(): McpAggregation[] {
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
      health: { status: 'idle', lastCheckAt: '', lastError: '' },
    }),
  ];
}

function aggregatesPayload(items: Aggregate[] = normalItems()) {
  return { items, formats: [] };
}

function mcpPayload(
  items: McpAggregation[] = mcpItems(),
  overrides: Partial<McpAggregationListResponse> = {},
): McpAggregationListResponse {
  return {
    items,
    baseUrl: 'https://deck.example.com',
    urlSource: 'setting',
    publicUrlAvailable: true,
    warning: null,
    configuredInvalid: false,
    aggregationCount: items.length,
    ...overrides,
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
  const node = [...document.querySelectorAll<HTMLElement>('.eyebrow')].find(
    (candidate) => candidate.textContent === label,
  );
  if (!node) throw new Error(`missing stat: ${label}`);
  return node.nextElementSibling?.querySelector('span')?.textContent ?? '';
}

beforeEach(() => {
  vi.clearAllMocks();
  secretVault.clear();
  apiMocks.aggregates.mockResolvedValue(aggregatesPayload());
  apiMocks.mcpAggregations.mockResolvedValue(mcpPayload());
  apiMocks.subscriptions.mockResolvedValue({ items: [] });
  apiMocks.resources.mockResolvedValue({ items: [] });
  apiMocks.substoreOverview.mockResolvedValue({
    configured: true,
    reachable: true,
    collections: ['default'],
    subscriptions: [],
    error: '',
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
  it('renders normal and MCP cards together on /aggregates', async () => {
    renderPage();
    expect(await screen.findByTestId('card-substore-101')).toBeInTheDocument();
    expect(await screen.findByTestId('card-rules-102')).toBeInTheDocument();
    expect(await screen.findByTestId('card-mcp-201')).toBeInTheDocument();
    expect(await screen.findByTestId('card-mcp-202')).toBeInTheDocument();
    expect(screen.getByTestId('card-mcp-201')).toHaveAttribute('aria-label', 'MCP 聚合 C MCP 聚合');
    expect(screen.getByTestId('card-substore-101')).toHaveAttribute('aria-label', '聚合 A 聚合');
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

describe('聚合列表页筛选与搜索', () => {
  it('matches the MCP name, slug and description through the URL query', async () => {
    renderPage('/aggregates?q=demo-deck');
    expect(await screen.findByTestId('card-mcp-201')).toBeInTheDocument();
    expect(screen.queryByTestId('card-mcp-202')).not.toBeInTheDocument();
    expect(screen.queryByTestId('card-substore-101')).not.toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent('q=demo-deck');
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
    expect(await screen.findByTestId('card-mcp-201')).toBeInTheDocument();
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
    renderPage();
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
    renderPage();
    const card = await screen.findByTestId('card-mcp-201');
    const copy = within(card).getByTestId('action-copy-201');
    expect(copy).toBeDisabled();
    expect(copy).toHaveAttribute('title', '对外地址未配置');
    expect(screen.getByTestId('action-copy-202')).toBeDisabled();
  });
});

describe('聚合列表页双源错误隔离', () => {
  it('keeps normal cards and offers a scoped retry when the MCP source fails', async () => {
    const user = userEvent.setup();
    apiMocks.mcpAggregations.mockRejectedValueOnce(new Error('boom'));
    renderPage();
    expect(await screen.findByTestId('card-substore-101')).toBeInTheDocument();
    const inline = await screen.findByTestId('error-mcp-inline');
    expect(inline).toHaveTextContent('MCP 聚合加载失败');
    expect(screen.queryByTestId('error-normal-inline')).not.toBeInTheDocument();
    expect(screen.queryByTestId('card-mcp-201')).not.toBeInTheDocument();

    apiMocks.mcpAggregations.mockResolvedValue(mcpPayload());
    await user.click(within(inline).getByRole('button', { name: '重试' }));
    await waitFor(() => expect(apiMocks.mcpAggregations).toHaveBeenCalledTimes(2));
    expect(apiMocks.aggregates).toHaveBeenCalledTimes(1);
    expect(await screen.findByTestId('card-mcp-201')).toBeInTheDocument();
  });

  it('keeps MCP cards and offers a scoped retry when the normal source fails', async () => {
    const user = userEvent.setup();
    apiMocks.aggregates.mockRejectedValueOnce(new Error('boom'));
    renderPage();
    expect(await screen.findByTestId('card-mcp-201')).toBeInTheDocument();
    const inline = await screen.findByTestId('error-normal-inline');
    expect(inline).toHaveTextContent('普通聚合加载失败');
    expect(screen.queryByTestId('error-mcp-inline')).not.toBeInTheDocument();
    expect(screen.queryByTestId('card-substore-101')).not.toBeInTheDocument();

    apiMocks.aggregates.mockResolvedValue(aggregatesPayload());
    await user.click(within(inline).getByRole('button', { name: '重试' }));
    await waitFor(() => expect(apiMocks.aggregates).toHaveBeenCalledTimes(2));
    expect(apiMocks.mcpAggregations).toHaveBeenCalledTimes(1);
    expect(await screen.findByTestId('card-substore-101')).toBeInTheDocument();
  });
});

describe('聚合列表页唯一创建入口', () => {
  it('opens the MCP editor in place without navigating to /aggregates/mcp', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByTestId('card-mcp-201');
    expect(screen.getAllByRole('button', { name: '新建聚合' })).toHaveLength(1);

    await user.click(screen.getByRole('button', { name: '新建聚合' }));
    const editor = await screen.findByTestId('dialog-aggregate');
    await user.click(within(editor).getByRole('button', { name: /MCP 聚合/ }));

    expect(await screen.findByTestId('dialog-mcp-aggregate-editor')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByTestId('dialog-aggregate')).not.toBeInTheDocument());
    expect(screen.getByTestId('location').textContent).toBe('/aggregates');
    expect(screen.getByTestId('location').textContent).not.toContain('/aggregates/mcp');
  });

  it('switches to kind=mcp in the URL after creating an MCP aggregation', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByTestId('card-mcp-201');
    await user.click(screen.getByRole('button', { name: '新建聚合' }));
    const editor = await screen.findByTestId('dialog-aggregate');
    await user.click(within(editor).getByRole('button', { name: /MCP 聚合/ }));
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
    renderPage();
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
  it('counts MCP tokens as protected and keeps cached on normal aggregates', async () => {
    renderPage();
    await screen.findByTestId('card-mcp-201');
    expect(statValue('聚合总数')).toBe('4');
    expect(statValue('已发布')).toBe('2');
    expect(statValue('受保护')).toBe('2');
    expect(statValue('有缓存')).toBe('1');
    expect(screen.getByTestId('page-aggregates').querySelectorAll('.sd-scene-pill')).toHaveLength(
      0,
    );
  });

  it('drops MCP protected count when no MCP token is active', async () => {
    apiMocks.mcpAggregations.mockResolvedValue(
      mcpPayload(mcpItems().map((item) => ({ ...item, activeTokenCount: 0 }))),
    );
    renderPage();
    await screen.findByTestId('card-mcp-201');
    expect(statValue('受保护')).toBe('1');
    expect(statValue('有缓存')).toBe('1');
  });
});
