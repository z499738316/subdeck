import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { McpAggregation, McpTokenListResponse } from '@/lib/api-types';
import { renderWithProviders } from '@/test/utils';
import McpAggregationsPage from '../mcp-aggregations-page';

const apiMocks = vi.hoisted(() => ({
  mcpAggregations: vi.fn(),
  createMcpAggregation: vi.fn(),
  updateMcpAggregation: vi.fn(),
  deleteMcpAggregation: vi.fn(),
  checkMcpAggregation: vi.fn(),
  mcpAggregationTokens: vi.fn(),
  createMcpAggregationToken: vi.fn(),
  rotateMcpToken: vi.fn(),
  revokeMcpToken: vi.fn(),
  mcpTokenTools: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

function aggregation(partial: Partial<McpAggregation> = {}): McpAggregation {
  return {
    id: 1,
    name: '工具聚合',
    slug: 'tools',
    description: '团队工具',
    enabled: true,
    path: '/mcp/g/tools',
    directPath: '/mcp/g/tools',
    url: 'https://deck.example.com/mcp/g/tools',
    urlSource: 'setting',
    publicUrlAvailable: true,
    warning: null,
    serverCount: 1,
    enabledServerCount: 1,
    toolCount: 3,
    health: {
      status: 'on',
      lastCheckAt: '2026-11-10T10:00:00.000Z',
      lastError: '',
      toolCount: 3,
    },
    tokenCount: 1,
    activeTokenCount: 1,
    expiredTokenCount: 0,
    revokedTokenCount: 0,
    members: [],
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...partial,
  };
}

const items = [
  aggregation(),
  aggregation({
    id: 2,
    name: '天气聚合',
    slug: 'weather',
    description: 'forecast',
    path: '/mcp/g/weather',
    url: 'https://deck.example.com/mcp/g/weather',
  }),
];

function listPayload(list = items) {
  return {
    items: list,
    baseUrl: 'https://deck.example.com',
    urlSource: 'setting',
    publicUrlAvailable: true,
    warning: null,
    configuredInvalid: false,
    aggregationCount: list.length,
  };
}

const activeToken = {
  id: 11,
  name: 'CI Token',
  prefix: 'mcp_abcd',
  profile: 'readonly',
  status: 'active',
  createdAt: '2026-11-01T00:00:00.000Z',
};

function tokenList(): McpTokenListResponse {
  return {
    items: [activeToken],
    summary: { active: 1, expired: 0, revoked: 0 },
    endpointType: 'aggregation',
    endpointId: 1,
    profiles: [
      {
        key: 'readonly',
        name: '只读',
        description: '',
        readonly: true,
        toolCount: 3,
        scopes: ['read'],
        available: true,
      },
    ],
  };
}

function renderList() {
  return renderWithProviders(<McpAggregationsPage />, { route: '/aggregates/mcp' });
}

describe('aggregation list states', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.mcpAggregations.mockResolvedValue(listPayload());
    apiMocks.mcpAggregationTokens.mockResolvedValue(tokenList());
  });

  it('shows the loading state before the list resolves', async () => {
    let resolveList: (value: unknown) => void = () => {};
    apiMocks.mcpAggregations.mockReturnValue(
      new Promise((resolve) => {
        resolveList = resolve;
      }),
    );
    renderList();
    expect(screen.getByRole('status')).toBeInTheDocument();
    resolveList(listPayload());
    expect(await screen.findByTestId('mcp-aggregation-card-1')).toBeInTheDocument();
  });

  it('shows the empty state and create entry', async () => {
    apiMocks.mcpAggregations.mockResolvedValue(listPayload([]));
    renderList();
    expect(await screen.findByText('还没有 MCP 聚合')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: '新建聚合' }).length).toBeGreaterThan(0);
  });

  it('shows the retry error state and recovers', async () => {
    apiMocks.mcpAggregations.mockRejectedValueOnce(new Error('boom'));
    renderList();
    expect(await screen.findByText('重试')).toBeInTheDocument();
    apiMocks.mcpAggregations.mockResolvedValue(listPayload());
    await userEvent.setup().click(screen.getByText('重试'));
    expect(await screen.findByTestId('mcp-aggregation-card-1')).toBeInTheDocument();
  });

  it('filters cards and keeps the public URL token-free', async () => {
    const user = userEvent.setup();
    renderList();
    await screen.findByTestId('mcp-aggregation-card-1');
    expect(screen.getByText('https://deck.example.com/mcp/g/tools')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/token=/i);
    await user.type(screen.getByRole('searchbox'), 'weather');
    await waitFor(() =>
      expect(screen.queryByTestId('mcp-aggregation-card-1')).not.toBeInTheDocument(),
    );
    expect(screen.getByTestId('mcp-aggregation-card-2')).toBeInTheDocument();
    expect(await screen.findByText(/筛选出 1 个/)).toBeInTheDocument();
  });
});

describe('aggregation list mutations', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.mcpAggregations.mockResolvedValue(listPayload());
    apiMocks.createMcpAggregation.mockResolvedValue({ aggregation: aggregation({ id: 3 }) });
    apiMocks.updateMcpAggregation.mockResolvedValue({ aggregation: aggregation() });
    apiMocks.deleteMcpAggregation.mockResolvedValue({ ok: true });
  });

  it('creates an aggregation from the dialog', async () => {
    const user = userEvent.setup();
    renderList();
    await screen.findByTestId('mcp-aggregation-card-1');
    await user.click(screen.getAllByRole('button', { name: '新建聚合' })[0]);
    const dialog = await screen.findByTestId('dialog-mcp-aggregate-editor');
    await user.type(within(dialog).getByLabelText(/名称/), 'Team Tools');
    expect(within(dialog).getByLabelText(/slug/)).toHaveValue('team-tools');
    await user.click(within(dialog).getByRole('button', { name: '创建聚合' }));
    await waitFor(() =>
      expect(apiMocks.createMcpAggregation).toHaveBeenCalledWith({
        name: 'Team Tools',
        slug: 'team-tools',
        description: '',
        enabled: true,
      }),
    );
  });

  it('edits an existing aggregation', async () => {
    const user = userEvent.setup();
    renderList();
    await screen.findByTestId('mcp-aggregation-card-1');
    await user.click(screen.getAllByRole('button', { name: '编辑' })[0]);
    const dialog = await screen.findByTestId('dialog-mcp-aggregate-editor');
    const name = within(dialog).getByLabelText(/名称/);
    await user.clear(name);
    await user.type(name, '新名字');
    await user.click(within(dialog).getByRole('button', { name: '保存修改' }));
    await waitFor(() =>
      expect(apiMocks.updateMcpAggregation).toHaveBeenCalledWith(
        1,
        expect.objectContaining({ name: '新名字', slug: 'tools', enabled: true }),
      ),
    );
  });

  it('requires confirmation before deleting an aggregation', async () => {
    const user = userEvent.setup();
    renderList();
    await screen.findByTestId('mcp-aggregation-card-1');
    await user.click(screen.getByRole('button', { name: '删除聚合 工具聚合' }));
    const dialog = await screen.findByRole('alertdialog');
    const confirm = within(dialog).getByRole('button', { name: '删除聚合' });
    expect(confirm).toBeDisabled();
    await user.click(within(dialog).getByRole('checkbox'));
    await user.click(confirm);
    await waitFor(() => expect(apiMocks.deleteMcpAggregation).toHaveBeenCalledWith(1));
  });
});

describe('aggregation token entry', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.mcpAggregations.mockResolvedValue(listPayload());
    apiMocks.mcpAggregationTokens.mockResolvedValue(tokenList());
    apiMocks.revokeMcpToken.mockResolvedValue({ ok: true });
  });

  it('opens the token dialog and strongly confirms revoking the last token', async () => {
    const user = userEvent.setup();
    renderList();
    await screen.findByTestId('mcp-aggregation-card-1');
    await user.click(screen.getAllByRole('button', { name: 'Token' })[0]);
    expect(await screen.findByTestId('dialog-mcp-token')).toBeInTheDocument();
    expect((await screen.findAllByText('CI Token')).length).toBeGreaterThan(0);
    await user.click(screen.getAllByRole('button', { name: '撤销 Token' })[0]);
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('我了解端点将无可用 Token')).toBeInTheDocument();
    const confirm = within(dialog).getByRole('button', { name: '撤销 Token' });
    expect(confirm).toBeDisabled();
    await user.click(within(dialog).getByRole('checkbox'));
    expect(confirm).toBeEnabled();
    await user.click(confirm);
    await waitFor(() => expect(apiMocks.revokeMcpToken).toHaveBeenCalledWith(11));
  });
});
