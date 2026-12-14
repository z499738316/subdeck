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

function tokenList(tokens: McpToken[]): McpTokenListResponse {
  const summary = { active: 0, expired: 0, revoked: 0 };
  for (const token of tokens) {
    const status =
      token.status === 'revoked' ? 'revoked' : token.status === 'expired' ? 'expired' : 'active';
    summary[status as keyof typeof summary] += 1;
  }
  return {
    data: tokens,
    pagination: { page: 1, pageSize: 200, total: tokens.length, totalPages: 1, hasMore: false },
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

describe('MCP token dialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.mcpServerTokens.mockResolvedValue(tokenList([activeToken]));
    apiMocks.revokeMcpToken.mockResolvedValue({ ok: true });
  });

  it('requires the last-active-token checkbox before revoking', async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <McpTokenDialog
        open
        onOpenChange={() => {}}
        endpoint={{ type: 'server', id: 2, name: 'GitHub MCP' }}
      />,
      { route: '/mcp' },
    );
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

  it('does not ask for the extra checkbox when another active token remains', async () => {
    apiMocks.mcpServerTokens.mockResolvedValue(
      tokenList([activeToken, { ...activeToken, id: 12, name: '备用 Token' }]),
    );
    const user = userEvent.setup();
    renderWithProviders(
      <McpTokenDialog
        open
        onOpenChange={() => {}}
        endpoint={{ type: 'server', id: 2, name: 'GitHub MCP' }}
      />,
      { route: '/mcp' },
    );
    expect((await screen.findAllByText('CI Token')).length).toBeGreaterThan(0);
    await user.click(screen.getAllByRole('button', { name: '撤销 Token' })[0]);
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).queryByRole('checkbox')).not.toBeInTheDocument();
  });
});
