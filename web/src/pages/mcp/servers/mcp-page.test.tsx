import { describe, expect, it, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { McpServer } from '@/lib/api-types';
import { renderWithProviders } from '@/test/utils';
import McpPage from '../mcp-page';

const apiMocks = vi.hoisted(() => ({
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
  availableToolCount: 20,
  exposedToolCount: 12,
  totalToolCount: 26,
  notice: '内置 MCP 固定置顶，只能启停。',
});
const github = server({ id: 2, name: 'GitHub MCP', slug: 'github-mcp', transport: 'stdio' });
const weather = server({ id: 3, name: '天气 MCP', slug: 'weather' });

const listPayload = {
  items: [builtin, github, weather],
  baseUrl: 'https://deck.example.com',
  urlSource: 'setting',
  publicUrlAvailable: true,
  warning: null,
  configuredInvalid: false,
  builtin,
};

describe('MCP server page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.mcpServers.mockResolvedValue(listPayload);
  });

  it('renders the builtin card and external server cards', async () => {
    renderWithProviders(<McpPage />, { route: '/mcp' });
    expect(await screen.findByTestId('mcp-builtin-card')).toBeInTheDocument();
    expect(await screen.findByTestId('mcp-server-card-2')).toBeInTheDocument();
    expect(screen.getByText('GitHub MCP')).toBeInTheDocument();
    expect(screen.getByText('共 3 个 MCP（含内置）')).toBeInTheDocument();
    expect(screen.getByText(/可用 20 \/ 暴露 12/)).toBeInTheDocument();
  });

  it('filters external cards by search while keeping the builtin card', async () => {
    const user = userEvent.setup();
    renderWithProviders(<McpPage />, { route: '/mcp' });
    await screen.findByTestId('mcp-server-card-2');
    await user.type(screen.getByRole('searchbox'), 'weather');
    await waitFor(() => expect(screen.queryByTestId('mcp-server-card-2')).not.toBeInTheDocument());
    expect(screen.getByTestId('mcp-server-card-3')).toBeInTheDocument();
    expect(screen.getByTestId('mcp-builtin-card')).toBeInTheDocument();
    expect(await screen.findByText(/筛选出 1 个/)).toBeInTheDocument();
  });

  it('opens the editor dialog from the create button', async () => {
    const user = userEvent.setup();
    renderWithProviders(<McpPage />, { route: '/mcp' });
    await screen.findByTestId('mcp-builtin-card');
    await user.click(screen.getByRole('button', { name: '新建 MCP' }));
    expect(await screen.findByTestId('dialog-mcp-editor')).toBeInTheDocument();
    expect(screen.getByText('新建 MCP 服务器')).toBeInTheDocument();
  });

  it('keeps a single primary create action when the external list is empty', async () => {
    apiMocks.mcpServers.mockResolvedValue({ ...listPayload, items: [builtin], builtin });
    renderWithProviders(<McpPage />, { route: '/mcp' });
    expect(await screen.findByText('还没有外部 MCP')).toBeInTheDocument();
    const headerCreate = screen.getAllByRole('button', { name: '新建 MCP' });
    expect(headerCreate).toHaveLength(1);
    expect(headerCreate[0]).toHaveClass('bg-accent-fill');
    expect(screen.getByRole('button', { name: '新建外部 MCP' })).not.toHaveClass('bg-accent-fill');
  });

  it('shows the retry error state when the list request fails', async () => {
    apiMocks.mcpServers.mockRejectedValueOnce(new Error('boom'));
    renderWithProviders(<McpPage />, { route: '/mcp' });
    expect(await screen.findByText('重试')).toBeInTheDocument();
    apiMocks.mcpServers.mockResolvedValue(listPayload);
    await userEvent.setup().click(screen.getByText('重试'));
    expect(await screen.findByTestId('mcp-builtin-card')).toBeInTheDocument();
  });
});

describe('MCP 资源子视图导航', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.mcpServers.mockResolvedValue(listPayload);
  });

  it('keeps a single page header and the shared resource type nav with MCP active', async () => {
    renderWithProviders(<McpPage />, { route: '/mcp' });
    await screen.findByTestId('mcp-builtin-card');
    expect(screen.getByRole('link', { name: '返回资源' })).toHaveAttribute('href', '/');
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 1, name: 'MCP 服务' })).toBeInTheDocument();
    expect(screen.getAllByRole('group', { name: '资源类型筛选' })).toHaveLength(1);
    expect(screen.getByTestId('filter-mcp').closest('button')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByTestId('filter-all').closest('button')).toHaveAttribute(
      'aria-pressed',
      'false',
    );
  });

  it('does not render counts in the MCP page resource type nav', async () => {
    renderWithProviders(<McpPage />, { route: '/mcp' });
    await screen.findByTestId('mcp-builtin-card');
    expect(screen.getByTestId('filter-mcp').closest('button')?.textContent).toBe('MCP');
    expect(screen.getByTestId('filter-all').closest('button')?.textContent).toBe('全部');
  });

  it('keeps the back link and resource type nav on the error state', async () => {
    apiMocks.mcpServers.mockRejectedValueOnce(new Error('boom'));
    renderWithProviders(<McpPage />, { route: '/mcp' });
    expect(await screen.findByText('重试')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '返回资源' })).toHaveAttribute('href', '/');
    expect(screen.getAllByRole('group', { name: '资源类型筛选' })).toHaveLength(1);
    expect(screen.getByTestId('filter-mcp').closest('button')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('heading', { level: 1, name: 'MCP 服务' })).toBeInTheDocument();
  });
});
