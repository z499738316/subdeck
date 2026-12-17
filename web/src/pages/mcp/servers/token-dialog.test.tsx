import { describe, expect, it, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { McpToken, McpTokenListResponse } from '@/components/mcp/types';
import { renderWithProviders } from '@/test/utils';
import { McpTokenDialog } from '@/components/mcp/token-dialog';

const apiMocks = vi.hoisted(() => ({
  mcpServerTokens: vi.fn(),
  createMcpServerToken: vi.fn(),
  rotateMcpToken: vi.fn(),
  revokeMcpToken: vi.fn(),
  mcpTokenTools: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

const profiles = [
  {
    key: 'readonly',
    name: '只读',
    description: '',
    readonly: true,
    toolCount: 12,
    scopes: ['read'],
    available: true,
  },
];

function tokenList(
  tokens: McpToken[],
  options: {
    summary?: { active: number; expired: number; revoked: number };
    page?: number;
    total?: number;
    totalPages?: number;
  } = {},
): McpTokenListResponse {
  const summary = options.summary ?? { active: 0, expired: 0, revoked: 0 };
  if (!options.summary) {
    for (const token of tokens) {
      const status =
        token.status === 'revoked' ? 'revoked' : token.status === 'expired' ? 'expired' : 'active';
      summary[status as keyof typeof summary] += 1;
    }
  }
  const page = options.page ?? 1;
  const total = options.total ?? tokens.length;
  const totalPages = options.totalPages ?? Math.max(1, Math.ceil(total / 50));
  return {
    data: tokens,
    pagination: { page, pageSize: 50, total, totalPages, hasMore: page < totalPages },
    meta: { summary, endpointType: 'resource', endpointId: 2, profiles },
  } as unknown as McpTokenListResponse;
}

const activeToken = {
  id: 11,
  name: 'CI Token',
  prefix: 'mcp_abcd',
  profile: 'readonly',
  status: 'active',
  scope: 'read',
  rateLimit: 60,
  createdAt: '2026-11-01T00:00:00.000Z',
  expiresAt: '',
  lastUsedAt: '',
};

function renderTokenDialog() {
  return renderWithProviders(
    <McpTokenDialog
      open
      onOpenChange={() => {}}
      endpoint={{ type: 'server', id: 2, name: 'GitHub MCP' }}
    />,
    { route: '/mcp' },
  );
}

function mockTokenPaging() {
  const tokens = [
    { ...activeToken, id: 100, name: 'Token 1' },
    { ...activeToken, id: 101, name: 'Token 2' },
  ];
  const secondPage = [
    { ...activeToken, id: 200, name: 'Token 3' },
    { ...activeToken, id: 201, name: 'Token 4' },
  ];
  apiMocks.mcpServerTokens.mockImplementation(
    async (_id: number, params: Record<string, unknown> = {}) => {
      const page = Number(params.page ?? 1);
      const q = typeof params.q === 'string' ? params.q : '';
      if (q) return tokenList([], { summary: { active: 100, expired: 0, revoked: 0 }, total: 0 });
      const items = page === 1 ? tokens : secondPage;
      return tokenList(items, {
        summary: { active: 100, expired: 0, revoked: 0 },
        page,
        total: 100,
        totalPages: 2,
      });
    },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.mcpServerTokens.mockResolvedValue(tokenList([activeToken]));
  apiMocks.revokeMcpToken.mockResolvedValue({ ok: true });
});

describe('MCP token dialog', () => {
  it('requires the last-active-token checkbox before revoking', async () => {
    const user = userEvent.setup();
    renderTokenDialog();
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

  it('does not ask for the extra checkbox when the server summary has another active token', async () => {
    apiMocks.mcpServerTokens.mockResolvedValue(
      tokenList([activeToken], {
        summary: { active: 2, expired: 0, revoked: 0 },
        total: 51,
        totalPages: 2,
      }),
    );
    const user = userEvent.setup();
    renderTokenDialog();
    expect((await screen.findAllByText('CI Token')).length).toBeGreaterThan(0);
    await user.click(screen.getAllByRole('button', { name: '撤销 Token' })[0]);
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).queryByRole('checkbox')).not.toBeInTheDocument();
  });
});

describe('MCP token dialog·分页与搜索', () => {
  it('shows server-side pagination and resets to page 1 while searching', async () => {
    mockTokenPaging();
    const user = userEvent.setup();
    renderTokenDialog();
    expect((await screen.findAllByText('Token 1')).length).toBeGreaterThan(0);
    expect(apiMocks.mcpServerTokens).toHaveBeenCalledWith(2, { page: 1, pageSize: 50 });
    const pagination = await screen.findByTestId('mcp-tokens-pagination');
    expect(pagination.textContent).toContain('共 100 个');
    expect(pagination.textContent).toContain('第 1/2 页');
    expect(pagination.textContent).toContain('每页 50 个');

    await user.click(screen.getByTestId('mcp-tokens-pagination-next'));
    expect((await screen.findAllByText('Token 3')).length).toBeGreaterThan(0);
    expect(apiMocks.mcpServerTokens).toHaveBeenLastCalledWith(2, { page: 2, pageSize: 50 });
    expect(screen.queryAllByText('Token 1')).toHaveLength(0);
    expect(screen.getByTestId('mcp-tokens-pagination').textContent).toContain('第 2/2 页');

    await user.type(screen.getByRole('searchbox', { name: '搜索 Token' }), 'zzz');
    await waitFor(() =>
      expect(apiMocks.mcpServerTokens).toHaveBeenLastCalledWith(2, {
        page: 1,
        pageSize: 50,
        q: 'zzz',
      }),
    );
    expect(await screen.findByTestId('token-filtered-empty')).toHaveTextContent(
      '没有匹配的 Token。',
    );
    await user.click(
      within(screen.getByTestId('token-filtered-empty')).getByRole('button', { name: '清除搜索' }),
    );
    expect(apiMocks.mcpServerTokens).toHaveBeenCalledWith(2, { page: 1, pageSize: 50 });
    expect((await screen.findAllByText('Token 1')).length).toBeGreaterThan(0);
    expect(screen.getByTestId('mcp-tokens-pagination').textContent).toContain('第 1/2 页');
  });
});

describe('MCP token dialog·空态与越界恢复', () => {
  it('shows the existing empty state without pagination when there are no tokens', async () => {
    apiMocks.mcpServerTokens.mockResolvedValue(
      tokenList([], { summary: { active: 0, expired: 0, revoked: 0 } }),
    );
    renderTokenDialog();
    expect(
      (await screen.findAllByText('还没有 Token，创建后客户端才能接入。')).length,
    ).toBeGreaterThan(0);
    expect(screen.queryByTestId('mcp-tokens-pagination')).not.toBeInTheDocument();
  });

  it('recovers to page 1 when a page becomes out of range', async () => {
    apiMocks.mcpServerTokens.mockImplementation(
      async (_id: number, params: Record<string, unknown> = {}) => {
        const page = Number(params.page ?? 1);
        if (page === 2) {
          return tokenList([], {
            summary: { active: 50, expired: 0, revoked: 0 },
            page: 2,
            total: 50,
            totalPages: 1,
          });
        }
        return tokenList([activeToken], {
          summary: { active: 51, expired: 0, revoked: 0 },
          page: 1,
          total: 51,
          totalPages: 2,
        });
      },
    );
    const user = userEvent.setup();
    renderTokenDialog();
    expect((await screen.findAllByText('CI Token')).length).toBeGreaterThan(0);
    await user.click(screen.getByTestId('mcp-tokens-pagination-next'));
    expect(apiMocks.mcpServerTokens).toHaveBeenCalledWith(2, { page: 2, pageSize: 50 });
    expect((await screen.findAllByText('CI Token')).length).toBeGreaterThan(0);
    await waitFor(() =>
      expect(screen.getByTestId('mcp-tokens-pagination').textContent).toContain('第 1/2 页'),
    );
  });
});

describe('MCP token dialog·摘要卡', () => {
  it('uses full server summary for summary cards even when the page has fewer tokens', async () => {
    apiMocks.mcpServerTokens.mockResolvedValue(
      tokenList([activeToken], {
        summary: { active: 5, expired: 2, revoked: 3 },
        total: 10,
        totalPages: 1,
      }),
    );
    renderTokenDialog();
    expect(await screen.findAllByText('CI Token')).not.toHaveLength(0);
    const summary = screen.getByTestId('mcp-token-summary');
    expect(within(summary).getByText('可用').nextElementSibling?.textContent).toBe('5');
    expect(within(summary).getByText('过期').nextElementSibling?.textContent).toBe('2');
    expect(within(summary).getByText('撤销').nextElementSibling?.textContent).toBe('3');
  });
});
