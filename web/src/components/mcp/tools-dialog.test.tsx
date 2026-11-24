import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/utils';
import { McpToolsDialog } from '@/components/mcp/tools-dialog';
import type { ToolEntry } from '@/components/mcp/tools-model';

const apiMocks = vi.hoisted(() => ({
  mcpServerTools: vi.fn(),
  mcpAggregationTools: vi.fn(),
  saveMcpServerTools: vi.fn(),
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
    enabled: false,
    available: true,
    dependencyAvailable: true,
    unavailableReason: '',
    lastUsedAt: '',
    settingsHash: '',
    ...partial,
  };
}

const tools = [
  tool({ name: 'update__c', enabled: true }),
  tool({ name: 'get__b' }),
  tool({ name: 'plain' }),
  tool({ name: 'get__a', enabled: true, annotations: { readOnlyHint: true } }),
];

const endpoint = { type: 'server' as const, id: 2, name: 'GitHub MCP' };

function renderDialog() {
  return renderWithProviders(<McpToolsDialog open onOpenChange={() => {}} endpoint={endpoint} />, {
    route: '/mcp',
  });
}

describe('MCP 工具弹窗 · 分组与过滤', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.mcpServerTools.mockResolvedValue({
      server: { enabled: true },
      tools,
      categories: [],
    });
    apiMocks.mcpAggregationTools.mockResolvedValue({
      server: { enabled: true },
      tools,
      categories: [],
    });
  });

  it('renders prefix groups sorted with 其他 last', async () => {
    renderDialog();
    const getLabel = await screen.findByLabelText('get');
    const updateLabel = screen.getByLabelText('update');
    const otherLabel = screen.getByLabelText('其他');
    expect(
      getLabel.compareDocumentPosition(updateLabel) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      updateLabel.compareDocumentPosition(otherLabel) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getByLabelText(/切换分组 get（已启用 1\/2）/)).toHaveAttribute(
      'aria-checked',
      'mixed',
    );
  });

  it('toggles the entire group even when a filter hides members', async () => {
    const user = userEvent.setup();
    renderDialog();
    await screen.findByLabelText('get');
    await user.type(screen.getByRole('searchbox'), 'get__b');
    await waitFor(() => expect(screen.getByText('当前显示 1')).toBeInTheDocument());

    await user.click(screen.getByLabelText(/切换分组 get（已启用 1\/2）/));
    await waitFor(() =>
      expect(screen.getByLabelText(/切换分组 get（已启用 2\/2）/)).toBeInTheDocument(),
    );
    expect(screen.getByRole('checkbox', { name: '启用工具 get__b' })).toBeChecked();
    await user.click(screen.getByLabelText(/切换分组 get（已启用 2\/2）/));
    await waitFor(() =>
      expect(screen.getByLabelText(/切换分组 get（已启用 0\/2）/)).toBeInTheDocument(),
    );
  });
});

describe('MCP 工具弹窗 · 筛选结果操作', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.mcpServerTools.mockResolvedValue({
      server: { enabled: true },
      tools,
      categories: [],
    });
    apiMocks.mcpAggregationTools.mockResolvedValue({
      server: { enabled: true },
      tools,
      categories: [],
    });
  });

  it('select-all result only changes visible tools', async () => {
    const user = userEvent.setup();
    renderDialog();
    await screen.findByLabelText('get');
    await user.type(screen.getByRole('searchbox'), 'get__b');
    await waitFor(() => expect(screen.getByText('当前显示 1')).toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: '全选当前筛选结果' }));

    expect(screen.getByRole('checkbox', { name: '启用工具 get__b' })).toBeChecked();
    await user.clear(screen.getByRole('searchbox'));
    await waitFor(() =>
      expect(screen.getByRole('checkbox', { name: '启用工具 get__a' })).toBeChecked(),
    );
    expect(screen.getByRole('checkbox', { name: '启用工具 update__c' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: '启用工具 plain' })).not.toBeChecked();
  });

  it('shows the no-match state and clears filters', async () => {
    const user = userEvent.setup();
    renderDialog();
    await screen.findByLabelText('get');
    await user.type(screen.getByRole('searchbox'), 'zzz');
    expect(await screen.findByText('没有匹配的工具')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '清除筛选' }));
    expect(await screen.findByText('共 4 个工具 · 已启用 2 · 不可用 0')).toBeInTheDocument();
  });
});

describe('MCP 工具弹窗 · 只读预设与试调用入口', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.mcpServerTools.mockResolvedValue({
      server: { enabled: true },
      tools,
      categories: [],
    });
    apiMocks.mcpAggregationTools.mockResolvedValue({
      server: { enabled: true },
      tools,
      categories: [],
    });
  });

  it('applies the read-only preset and can undo it', async () => {
    const user = userEvent.setup();
    renderDialog();
    await screen.findByLabelText('get');
    await user.click(screen.getByRole('button', { name: '只读预设' }));

    expect(
      await screen.findByText('已选 2 个，其中上游只读 1 个、推断只读 1 个（需复核）。'),
    ).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: '启用工具 get__a' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: '启用工具 get__b' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: '启用工具 update__c' })).not.toBeChecked();
    expect(screen.getByText('推断只读不是安全保证，请复核后再保存。')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '撤销预设' }));
    expect(screen.getByRole('checkbox', { name: '启用工具 update__c' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: '启用工具 get__b' })).not.toBeChecked();
    expect(screen.queryByText(/已选 2 个，其中上游只读/)).toBeNull();
  });
});

describe('MCP 工具弹窗 · 试调用入口', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.mcpServerTools.mockResolvedValue({
      server: { enabled: true },
      tools,
      categories: [],
    });
    apiMocks.mcpAggregationTools.mockResolvedValue({
      server: { enabled: true },
      tools,
      categories: [],
    });
  });

  it('offers test call only for saved enabled tools', async () => {
    const user = userEvent.setup();
    renderDialog();
    await screen.findByLabelText('get');
    expect(screen.getByRole('button', { name: '试调用 get__a' })).toBeEnabled();

    await user.click(screen.getByRole('checkbox', { name: '启用工具 get__b' }));
    expect(screen.getByRole('button', { name: '试调用 get__b' })).toBeDisabled();
    expect(screen.getByText('保存后可试调用')).toBeInTheDocument();
  });

  it('has no test-call entry for builtin endpoints', async () => {
    renderWithProviders(
      <McpToolsDialog
        open
        onOpenChange={() => {}}
        endpoint={{ type: 'server', id: 0, name: 'subdeck' }}
      />,
    );
    await screen.findByLabelText('content');
    expect(screen.queryByRole('button', { name: /试调用/ })).toBeNull();
  });

  it('has no test-call entry for aggregation endpoints', async () => {
    renderWithProviders(
      <McpToolsDialog
        open
        onOpenChange={() => {}}
        endpoint={{ type: 'aggregation', id: 9, name: '聚合' }}
      />,
    );
    expect(await screen.findByText(/成员工具默认关闭/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /试调用/ })).toBeNull();
  });
});

describe('工具弹窗 label 关联', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.mcpServerTools.mockResolvedValue({
      server: { enabled: true },
      tools,
      categories: [],
    });
  });

  it('「仅显示已启用」复选框可被 label 定位', async () => {
    renderDialog();
    const onlyEnabled = await screen.findByLabelText('仅显示已启用');
    expect(onlyEnabled).toHaveAttribute('id', 'mcp-tools-only-enabled');
    expect(onlyEnabled).toHaveAttribute('role', 'checkbox');
  });
});
