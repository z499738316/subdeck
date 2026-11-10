import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import type { McpAggregation } from '@/lib/api-types';
import { renderWithProviders } from '@/test/utils';
import McpAggregationDetailPage from '../mcp-aggregation-detail-page';

const apiMocks = vi.hoisted(() => ({
  mcpAggregation: vi.fn(),
  updateMcpAggregation: vi.fn(),
  deleteMcpAggregation: vi.fn(),
  checkMcpAggregation: vi.fn(),
  checkMcpAggregationServer: vi.fn(),
  updateMcpAggregationServer: vi.fn(),
  addMcpAggregationServer: vi.fn(),
  removeMcpAggregationServer: vi.fn(),
  mcpAggregationTools: vi.fn(),
  saveMcpAggregationTools: vi.fn(),
  mcpAggregationTokens: vi.fn(),
  createMcpAggregationToken: vi.fn(),
  rotateMcpToken: vi.fn(),
  revokeMcpToken: vi.fn(),
  exportMcpConfig: vi.fn(),
  mcpTokenTools: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

const member = {
  serverId: 7,
  id: 7,
  aggregationId: 1,
  name: 'GitHub',
  slug: 'github',
  transport: 'stdio',
  enabled: true,
  envKeys: ['GITHUB_TOKEN'],
  headerKeys: [],
  envCount: 1,
  headerCount: 0,
  timeout: 60,
  lastCheckStatus: 'on',
  lastCheckAt: '2026-11-10T10:00:00.000Z',
  lastError: '',
  health: { status: 'on', lastCheckAt: '2026-11-10T10:00:00.000Z', lastError: '', toolCount: 3 },
  toolCount: 3,
};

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
    members: [member],
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...partial,
  };
}

function detailPayload() {
  return { aggregation: aggregation() };
}

function renderDetail(route = '/aggregates/mcp/1') {
  return renderWithProviders(
    <Routes>
      <Route path="/aggregates/mcp" element={<div data-testid="aggregation-list-page" />} />
      <Route path="/aggregates/mcp/:id" element={<McpAggregationDetailPage />} />
    </Routes>,
    { route },
  );
}

describe('aggregation detail rendering', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.mcpAggregation.mockResolvedValue(detailPayload());
  });

  it('renders the endpoint, summary and member prefix', async () => {
    renderDetail();
    expect(await screen.findByTestId('mcp-member-row-7')).toBeInTheDocument();
    expect(screen.getAllByText('工具聚合').length).toBeGreaterThan(0);
    expect(screen.getByText('https://deck.example.com/mcp/g/tools')).toBeInTheDocument();
    expect(screen.getByTestId('mcp-member-row-7')).toBeInTheDocument();
    expect(screen.getByText(/工具前缀 github__/)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/token=/i);
  });

  it('returns to the list when the aggregation is missing', async () => {
    apiMocks.mcpAggregation.mockRejectedValue(
      Object.assign(new Error('not found'), { status: 404 }),
    );
    renderDetail();
    expect(await screen.findByTestId('aggregation-list-page')).toBeInTheDocument();
  });
});

describe('aggregation detail member actions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.mcpAggregation.mockResolvedValue(detailPayload());
    apiMocks.addMcpAggregationServer.mockResolvedValue({ server: { name: 'Weather' } });
    apiMocks.updateMcpAggregationServer.mockResolvedValue({ server: { name: 'GitHub' } });
    apiMocks.removeMcpAggregationServer.mockResolvedValue({ ok: true });
    apiMocks.checkMcpAggregationServer.mockResolvedValue({
      result: { status: 'on', toolCount: 3 },
    });
  });

  it('creates a member inline without an existing-resource selector', async () => {
    const user = userEvent.setup();
    renderDetail();
    await screen.findByTestId('mcp-member-row-7');
    await user.click(screen.getByRole('button', { name: '添加 MCP' }));
    const dialog = await screen.findByTestId('dialog-mcp-member-editor');
    expect(within(dialog).getByText(/不支持选择已有资源/)).toBeInTheDocument();
    expect(within(dialog).queryByRole('combobox', { name: /已有资源/ })).not.toBeInTheDocument();
    await user.type(within(dialog).getByLabelText(/名称/), 'Weather');
    await user.type(within(dialog).getByLabelText(/命令/), 'npx');
    await user.click(within(dialog).getByRole('button', { name: '添加成员' }));
    await waitFor(() =>
      expect(apiMocks.addMcpAggregationServer).toHaveBeenCalledWith(
        1,
        expect.objectContaining({
          name: 'Weather',
          slug: 'weather',
          transport: 'stdio',
          command: 'npx',
        }),
      ),
    );
  });

  it('toggles and checks a member', async () => {
    const user = userEvent.setup();
    renderDetail();
    const row = await screen.findByTestId('mcp-member-row-7');
    await user.click(within(row).getByRole('switch', { name: '启用成员 GitHub' }));
    await waitFor(() =>
      expect(apiMocks.updateMcpAggregationServer).toHaveBeenCalledWith(1, 7, { enabled: false }),
    );
    await user.click(within(row).getByRole('button', { name: '检查' }));
    await waitFor(() => expect(apiMocks.checkMcpAggregationServer).toHaveBeenCalledWith(1, 7));
  });

  it('confirms before deleting a member', async () => {
    const user = userEvent.setup();
    renderDetail();
    await screen.findByTestId('mcp-member-row-7');
    await user.click(screen.getByRole('button', { name: '删除成员 GitHub' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('checkbox'));
    await user.click(within(dialog).getByRole('button', { name: '删除成员' }));
    await waitFor(() => expect(apiMocks.removeMcpAggregationServer).toHaveBeenCalledWith(1, 7));
  });
});

describe('aggregation detail page actions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.mcpAggregation.mockResolvedValue(detailPayload());
    apiMocks.updateMcpAggregation.mockResolvedValue(detailPayload());
    apiMocks.deleteMcpAggregation.mockResolvedValue({ ok: true });
    apiMocks.checkMcpAggregation.mockResolvedValue({
      results: [{ result: { status: 'on', toolCount: 3 } }],
    });
  });

  it('checks and edits the aggregation', async () => {
    const user = userEvent.setup();
    renderDetail();
    await screen.findByTestId('mcp-member-row-7');
    await user.click(screen.getByRole('button', { name: '检查聚合' }));
    await waitFor(() => expect(apiMocks.checkMcpAggregation).toHaveBeenCalledWith(1));
    await user.click(screen.getAllByRole('button', { name: '编辑' })[0]);
    const dialog = await screen.findByTestId('dialog-mcp-aggregate-editor');
    expect(within(dialog).getByLabelText(/名称/)).toHaveValue('工具聚合');
  });

  it('confirms before deleting the aggregation', async () => {
    const user = userEvent.setup();
    renderDetail();
    await screen.findByTestId('mcp-member-row-7');
    await user.click(screen.getByRole('button', { name: '删除聚合' }));
    const dialog = await screen.findByRole('alertdialog');
    const confirm = within(dialog).getByRole('button', { name: '删除聚合' });
    expect(confirm).toBeDisabled();
    await user.click(within(dialog).getByRole('checkbox'));
    await user.click(confirm);
    await waitFor(() => expect(apiMocks.deleteMcpAggregation).toHaveBeenCalledWith(1));
    expect(await screen.findByTestId('aggregation-list-page')).toBeInTheDocument();
  });
});
