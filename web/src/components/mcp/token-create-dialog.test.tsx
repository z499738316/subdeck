import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/utils';
import { TokenCreateDialog } from '@/components/mcp/token-create-dialog';
import type { ToolEntry } from '@/components/mcp/tools-model';

const apiMocks = vi.hoisted(() => ({
  mcpServerTools: vi.fn(),
  createMcpServerToken: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

function tool(partial: Partial<ToolEntry> & { name: string }): ToolEntry {
  return {
    title: partial.name,
    label: partial.name,
    description: '',
    category: 'content',
    permission: 'read',
    risk: '',
    riskKind: '',
    riskNotes: '',
    scopes: [],
    mcpExposed: true,
    defaultEnabled: false,
    enabled: true,
    available: true,
    dependencyAvailable: true,
    unavailableReason: '',
    lastUsedAt: '',
    settingsHash: '',
    ...partial,
  };
}

const tools = [
  tool({ name: 'get__a', title: '读取 A' }),
  tool({ name: 'get__b', title: '读取 B' }),
];

const endpoint = { type: 'server' as const, id: 2, name: 'GitHub MCP' };

function renderDialog() {
  return renderWithProviders(
    <TokenCreateDialog
      open
      onOpenChange={() => {}}
      endpoint={endpoint}
      profiles={[]}
      onCreated={() => {}}
    />,
    { route: '/mcp' },
  );
}

describe('外部 Token 创建 · 工具范围', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.mcpServerTools.mockResolvedValue({ data: { tools } });
    apiMocks.createMcpServerToken.mockResolvedValue({
      data: { plaintext: 'mcp_plain_once', item: { name: 'ci' } },
    });
  });

  it('removes Profile and Scope fields and defaults to all enabled tools', async () => {
    const user = userEvent.setup();
    renderDialog();
    expect(await screen.findByRole('radio', { name: /自定义工具/ })).toBeInTheDocument();
    expect(screen.queryByRole('radiogroup', { name: 'Token Profile' })).toBeNull();
    expect(screen.queryByText('Scope')).toBeNull();
    expect(screen.getByRole('radio', { name: /全部启用的工具/ })).toBeChecked();
    expect(screen.getByText(/外部端点不使用 Profile/)).toBeInTheDocument();

    await user.type(screen.getByPlaceholderText('例如：Claude Code'), 'ci');
    await user.click(screen.getByRole('button', { name: '创建 Token' }));
    await waitFor(() =>
      expect(apiMocks.createMcpServerToken).toHaveBeenCalledWith(2, {
        name: 'ci',
        rateLimit: 60,
        expiresInDays: 365,
      }),
    );
  });

  it('blocks custom scope without tools and submits a deduped toolScope', async () => {
    const user = userEvent.setup();
    renderDialog();
    await screen.findByRole('radio', { name: /自定义工具/ });
    await user.type(screen.getByPlaceholderText('例如：Claude Code'), 'ci');
    await user.click(screen.getByRole('radio', { name: /自定义工具/ }));
    await screen.findByRole('checkbox', { name: '选择工具 get__a' });

    const create = screen.getByRole('button', { name: '创建 Token' });
    expect(create).toBeDisabled();
    expect(screen.getByText('请至少选择 1 个工具')).toBeInTheDocument();

    await user.click(screen.getByRole('checkbox', { name: '选择工具 get__a' }));
    await user.click(screen.getByRole('checkbox', { name: '选择工具 get__b' }));
    expect(create).toBeEnabled();
    await user.click(create);

    await waitFor(() =>
      expect(apiMocks.createMcpServerToken).toHaveBeenCalledWith(2, {
        name: 'ci',
        rateLimit: 60,
        expiresInDays: 365,
        toolScope: ['get__a', 'get__b'],
      }),
    );
  });
});

describe('外部 Token 创建 · 工具范围边界', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.mcpServerTools.mockResolvedValue({ data: { tools } });
    apiMocks.createMcpServerToken.mockResolvedValue({
      data: { plaintext: 'mcp_plain_once', item: { name: 'ci' } },
    });
  });

  it('disables custom scope while loading and when no tool is enabled', async () => {
    apiMocks.mcpServerTools.mockReturnValue(new Promise(() => {}));
    const first = renderDialog();
    const radio = await screen.findByRole('radio', { name: /自定义工具/ });
    expect(radio).toBeDisabled();
    expect(screen.getByText('正在读取工具列表…')).toBeInTheDocument();
    first.unmount();

    apiMocks.mcpServerTools.mockResolvedValue({ data: { tools: [] } });
    renderDialog();
    expect(await screen.findByText(/当前没有启用的工具，自定义范围不可用/)).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /自定义工具/ })).toBeDisabled();
    expect(
      screen.getByText(
        '当前没有启用的工具，「全部启用」范围目前为空；后续启用的工具会自动纳入此 Token。',
      ),
    ).toBeInTheDocument();
  });

  it('keeps all scope submittable when the tool list fails but offers retry', async () => {
    apiMocks.mcpServerTools.mockRejectedValue(new Error('boom'));
    renderDialog();
    expect(await screen.findByText('重试')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /全部启用的工具/ })).toBeChecked();
    expect(screen.getByRole('radio', { name: /自定义工具/ })).toBeDisabled();
  });
});

describe('Token 创建表单 a11y', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.mcpServerTools.mockResolvedValue({ data: { tools } });
  });

  it('工具范围单选可被 label 定位且切换生效', async () => {
    const user = userEvent.setup();
    renderDialog();
    const all = await screen.findByLabelText(/全部启用的工具/);
    expect(all).toHaveAttribute('value', 'all');
    expect(all).toBeChecked();
    const custom = screen.getByLabelText(/自定义工具/);
    await user.click(custom);
    expect(custom).toBeChecked();
    expect(all).not.toBeChecked();
  });

  it('内置端点 Profile 单选的可访问名称包含可见文本', async () => {
    renderWithProviders(
      <TokenCreateDialog
        open
        onOpenChange={() => {}}
        endpoint={{ type: 'server', id: 0, name: 'subdeck' }}
        profiles={[
          {
            key: 'readonly',
            name: '只读工具',
            description: '仅只读工具',
            readonly: true,
            toolCount: 2,
            scopes: [],
            available: true,
          },
        ]}
        onCreated={() => {}}
      />,
      { route: '/mcp' },
    );
    const profile = await screen.findByLabelText(/只读工具/);
    expect(profile).toHaveAttribute('value', 'readonly');
  });
});
