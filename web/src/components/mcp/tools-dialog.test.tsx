import { act, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/utils';
import { McpToolsDialog } from '@/components/mcp/tools-dialog';
import { resetEndpointTools } from '@/components/mcp/endpoint';
import type { McpEndpointRef } from '@/components/mcp/types';
import type { ToolEntry } from '@/components/mcp/tools-model';
import { ApiError } from '@/lib/errors';

const apiMocks = vi.hoisted(() => ({
  mcpServerTools: vi.fn(),
  mcpAggregationTools: vi.fn(),
  saveMcpServerTools: vi.fn(),
  saveMcpAggregationTools: vi.fn(),
  resetMcpTools: vi.fn(),
}));

const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warn: vi.fn(),
  info: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({ toast: toastMocks }));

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

function renderDialog(
  target: McpEndpointRef = endpoint,
  onOpenChange: (open: boolean) => void = () => {},
) {
  return renderWithProviders(
    <McpToolsDialog open onOpenChange={onOpenChange} endpoint={target} />,
    { route: '/mcp' },
  );
}

describe('MCP 工具弹窗 · 分组与过滤', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.mcpServerTools.mockResolvedValue({
      data: { server: { enabled: true }, tools, categories: [] },
    });
    apiMocks.mcpAggregationTools.mockResolvedValue({
      data: { server: { enabled: true }, tools, categories: [] },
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
    expect(screen.getByLabelText(/切换分组 get（启用 1\/2）/)).toHaveAttribute(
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

    await user.click(screen.getByLabelText(/切换分组 get（启用 1\/2）/));
    await waitFor(() =>
      expect(screen.getByLabelText(/切换分组 get（启用 2\/2）/)).toBeInTheDocument(),
    );
    expect(screen.getByRole('checkbox', { name: '启用工具 get__b' })).toBeChecked();
    await user.click(screen.getByLabelText(/切换分组 get（启用 2\/2）/));
    await waitFor(() =>
      expect(screen.getByLabelText(/切换分组 get（启用 0\/2）/)).toBeInTheDocument(),
    );
  });
});

describe('MCP 工具弹窗 · 筛选结果操作', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.mcpServerTools.mockResolvedValue({
      data: { server: { enabled: true }, tools, categories: [] },
    });
    apiMocks.mcpAggregationTools.mockResolvedValue({
      data: { server: { enabled: true }, tools, categories: [] },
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
    expect(await screen.findByText('共 4 个工具 · 启用 2 · 不可用 0')).toBeInTheDocument();
  });
});

describe('MCP 工具弹窗 · 只读预设与试调用入口', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.mcpServerTools.mockResolvedValue({
      data: { server: { enabled: true }, tools, categories: [] },
    });
    apiMocks.mcpAggregationTools.mockResolvedValue({
      data: { server: { enabled: true }, tools, categories: [] },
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
      data: { server: { enabled: true }, tools, categories: [] },
    });
    apiMocks.mcpAggregationTools.mockResolvedValue({
      data: { server: { enabled: true }, tools, categories: [] },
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
      data: { server: { enabled: true }, tools, categories: [] },
    });
  });

  it('「仅显示启用」复选框可被 label 定位', async () => {
    renderDialog();
    const onlyEnabled = await screen.findByLabelText('仅显示启用');
    expect(onlyEnabled).toHaveAttribute('id', 'mcp-tools-only-enabled');
    expect(onlyEnabled).toHaveAttribute('role', 'checkbox');
  });
});

const RESET_TOOLS: ToolEntry[] = [
  tool({ name: 'update__c', enabled: true, defaultEnabled: false }),
  tool({ name: 'get__a', enabled: false, defaultEnabled: true }),
  tool({ name: 'plain', enabled: false, defaultEnabled: false }),
];

const RESET_TOOLS_DEFAULT: ToolEntry[] = [
  tool({ name: 'update__c', enabled: false, defaultEnabled: false }),
  tool({ name: 'get__a', enabled: true, defaultEnabled: true }),
  tool({ name: 'plain', enabled: false, defaultEnabled: false }),
];

function serverPayload(list: ToolEntry[]) {
  return { data: { server: { enabled: true }, tools: list, categories: [] } };
}

const AGG_TOOLS: ToolEntry[] = [
  tool({
    name: 'gh__list',
    finalName: 'gh__list',
    toolName: 'list',
    serverId: 3,
    serverName: 'GitHub',
    enabled: true,
    defaultEnabled: false,
  }),
  tool({
    name: 'gh__get',
    finalName: 'gh__get',
    toolName: 'get',
    serverId: 3,
    serverName: 'GitHub',
    enabled: false,
    defaultEnabled: true,
  }),
];

const AGG_TOOLS_DEFAULT: ToolEntry[] = [
  tool({
    name: 'gh__list',
    finalName: 'gh__list',
    toolName: 'list',
    serverId: 3,
    serverName: 'GitHub',
    enabled: false,
    defaultEnabled: false,
  }),
  tool({
    name: 'gh__get',
    finalName: 'gh__get',
    toolName: 'get',
    serverId: 3,
    serverName: 'GitHub',
    enabled: true,
    defaultEnabled: true,
  }),
];

function prepareResetMocks() {
  vi.clearAllMocks();
  apiMocks.saveMcpServerTools.mockReset();
  apiMocks.saveMcpAggregationTools.mockReset();
  apiMocks.resetMcpTools.mockReset();
  apiMocks.saveMcpServerTools.mockResolvedValue({ data: { warnings: [] } });
  apiMocks.saveMcpAggregationTools.mockResolvedValue({ data: { warnings: [] } });
  apiMocks.resetMcpTools.mockResolvedValue({ data: {} });
}

beforeEach(prepareResetMocks);

function footerCloseButton() {
  return screen
    .getAllByRole('button', { name: '关闭' })
    .find((button) => button.textContent === '关闭');
}

it('外部 server：确认后按默认值落库、刷新 saved，重开仍为默认且保存按钮禁用', async () => {
  let serverTools = RESET_TOOLS;
  apiMocks.mcpServerTools.mockImplementation(async () => serverPayload(serverTools));
  const onOpenChange = vi.fn();
  const user = userEvent.setup();
  const view = renderDialog(endpoint, onOpenChange);
  await screen.findByText('共 3 个工具 · 启用 1 · 不可用 0');

  await user.click(screen.getByRole('button', { name: '恢复默认' }));
  const confirm = await screen.findByRole('alertdialog');
  expect(within(confirm).getByText('恢复默认工具开关？')).toBeInTheDocument();
  expect(
    within(confirm).getByText(
      '全部工具开关将恢复默认并立即保存，保存后通知已连接客户端；当前未保存的修改会丢弃。',
    ),
  ).toBeInTheDocument();

  serverTools = RESET_TOOLS_DEFAULT;
  await user.click(within(confirm).getByRole('button', { name: '恢复默认并保存' }));
  await waitFor(() =>
    expect(apiMocks.saveMcpServerTools).toHaveBeenCalledWith(2, {
      tools: { update__c: false, get__a: true },
    }),
  );
  await waitFor(() =>
    expect(toastMocks.success).toHaveBeenCalledWith(
      '工具开关已恢复默认',
      '已保存并通知已连接客户端',
    ),
  );
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  await waitFor(() =>
    expect(screen.getByRole('checkbox', { name: '启用工具 get__a' })).toBeChecked(),
  );
  expect(screen.getByRole('checkbox', { name: '启用工具 update__c' })).not.toBeChecked();
  await waitFor(() => expect(screen.getByRole('button', { name: '保存工具开关' })).toBeDisabled());

  const closeButton = footerCloseButton();
  expect(closeButton).toBeTruthy();
  await user.click(closeButton as HTMLElement);
  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  expect(screen.queryByRole('alertdialog')).toBeNull();

  view.unmount();
  const reopened = renderDialog(endpoint, onOpenChange);
  await waitFor(() =>
    expect(screen.getByRole('checkbox', { name: '启用工具 get__a' })).toBeChecked(),
  );
  expect(screen.getByRole('checkbox', { name: '启用工具 update__c' })).not.toBeChecked();
  expect(screen.getByRole('button', { name: '保存工具开关' })).toBeDisabled();
  reopened.unmount();
});

it('恢复默认忽略搜索筛选，按全部可见工具计算默认值', async () => {
  let serverTools = RESET_TOOLS;
  apiMocks.mcpServerTools.mockImplementation(async () => serverPayload(serverTools));
  const user = userEvent.setup();
  renderDialog();
  await screen.findByText('共 3 个工具 · 启用 1 · 不可用 0');
  await user.type(screen.getByRole('searchbox'), 'get__a');
  await waitFor(() => expect(screen.getByText('当前显示 1')).toBeInTheDocument());

  await user.click(screen.getByRole('button', { name: '恢复默认' }));
  const confirm = await screen.findByRole('alertdialog');
  serverTools = RESET_TOOLS_DEFAULT;
  await user.click(within(confirm).getByRole('button', { name: '恢复默认并保存' }));

  await waitFor(() =>
    expect(apiMocks.saveMcpServerTools).toHaveBeenCalledWith(2, {
      tools: { update__c: false, get__a: true },
    }),
  );
});

it('非内置聚合：调用聚合 tools 保存接口，payload 携带 serverId/toolName/enabled', async () => {
  const aggregationEndpoint: McpEndpointRef = { type: 'aggregation', id: 9, name: '聚合 MCP' };
  let aggregatedTools: ToolEntry[] = AGG_TOOLS;
  apiMocks.mcpAggregationTools.mockImplementation(async () => serverPayload(aggregatedTools));
  const user = userEvent.setup();
  renderDialog(aggregationEndpoint);
  await screen.findByText('共 2 个工具 · 启用 1 · 不可用 0');

  await user.click(screen.getByRole('button', { name: '恢复默认' }));
  const confirm = await screen.findByRole('alertdialog');
  expect(
    within(confirm).getByText(
      '全部工具开关将恢复默认并立即保存，保存后通知已连接客户端；当前未保存的修改会丢弃。',
    ),
  ).toBeInTheDocument();
  aggregatedTools = AGG_TOOLS_DEFAULT;
  await user.click(within(confirm).getByRole('button', { name: '恢复默认并保存' }));

  await waitFor(() =>
    expect(apiMocks.saveMcpAggregationTools).toHaveBeenCalledWith(9, {
      tools: [
        { serverId: 3, toolName: 'list', enabled: false },
        { serverId: 3, toolName: 'get', enabled: true },
      ],
    }),
  );
  expect(apiMocks.saveMcpServerTools).not.toHaveBeenCalled();
  expect(apiMocks.resetMcpTools).not.toHaveBeenCalled();
  await waitFor(() =>
    expect(toastMocks.success).toHaveBeenCalledWith(
      '工具开关已恢复默认',
      '已保存并通知已连接客户端',
    ),
  );
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
});

it('无差异时不发保存请求，仅对齐 draft/saved 并提示已为默认', async () => {
  apiMocks.mcpServerTools.mockResolvedValue(serverPayload(RESET_TOOLS_DEFAULT));
  const user = userEvent.setup();
  renderDialog();
  await screen.findByText('共 3 个工具 · 启用 1 · 不可用 0');
  await user.click(screen.getByRole('checkbox', { name: '启用工具 plain' }));
  expect(screen.getByRole('button', { name: '保存工具开关' })).toBeEnabled();

  await user.click(screen.getByRole('button', { name: '恢复默认' }));
  const confirm = await screen.findByRole('alertdialog');
  await user.click(within(confirm).getByRole('button', { name: '恢复默认并保存' }));

  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  expect(apiMocks.saveMcpServerTools).not.toHaveBeenCalled();
  expect(apiMocks.saveMcpAggregationTools).not.toHaveBeenCalled();
  expect(toastMocks.success).toHaveBeenCalledWith('工具已为默认值');
  expect(screen.getByRole('checkbox', { name: '启用工具 plain' })).not.toBeChecked();
  expect(screen.getByRole('button', { name: '保存工具开关' })).toBeDisabled();
});

it('请求失败时弹窗保持打开并显示错误，draft/saved 不变，可重试成功', async () => {
  let serverTools = RESET_TOOLS;
  apiMocks.mcpServerTools.mockImplementation(async () => serverPayload(serverTools));
  let rejectSave!: (error: unknown) => void;
  apiMocks.saveMcpServerTools.mockReturnValue(
    new Promise((_resolve, reject) => {
      rejectSave = reject;
    }),
  );
  const user = userEvent.setup();
  renderDialog();
  await screen.findByText('共 3 个工具 · 启用 1 · 不可用 0');
  await user.click(screen.getByRole('checkbox', { name: '启用工具 plain' }));

  await user.click(screen.getByRole('button', { name: '恢复默认' }));
  const confirm = await screen.findByRole('alertdialog');
  await user.click(within(confirm).getByRole('button', { name: '恢复默认并保存' }));
  await waitFor(() =>
    expect(within(confirm).getByRole('button', { name: '处理中…' })).toBeDisabled(),
  );
  expect(within(confirm).getByRole('button', { name: '取消' })).toBeDisabled();
  expect(screen.getByRole('button', { name: '保存工具开关', hidden: true })).toBeDisabled();

  await act(async () => {
    rejectSave(new ApiError({ message: '网络错误', status: 0 }));
  });
  await waitFor(() =>
    expect(within(confirm).getByRole('alert')).toHaveTextContent('恢复默认失败：网络错误'),
  );
  expect(within(confirm).getByRole('button', { name: '恢复默认并保存' })).toBeEnabled();
  expect(within(confirm).getByRole('button', { name: '取消' })).toBeEnabled();
  expect(toastMocks.success).not.toHaveBeenCalled();
  expect(screen.getByLabelText('启用工具 update__c')).toBeChecked();
  expect(screen.getByLabelText('启用工具 get__a')).not.toBeChecked();
  expect(screen.getByLabelText('启用工具 plain')).toBeChecked();
  expect(screen.getByRole('button', { name: '保存工具开关', hidden: true })).toBeEnabled();

  serverTools = RESET_TOOLS_DEFAULT;
  apiMocks.saveMcpServerTools.mockResolvedValue({ data: {} });
  await user.click(within(confirm).getByRole('button', { name: '恢复默认并保存' }));
  await waitFor(() => expect(apiMocks.saveMcpServerTools).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  await waitFor(() =>
    expect(toastMocks.success).toHaveBeenCalledWith(
      '工具开关已恢复默认',
      '已保存并通知已连接客户端',
    ),
  );
});

it('取消确认不改 draft/saved 且不发请求', async () => {
  apiMocks.mcpServerTools.mockResolvedValue(serverPayload(RESET_TOOLS));
  const user = userEvent.setup();
  renderDialog();
  await screen.findByText('共 3 个工具 · 启用 1 · 不可用 0');
  const getA = screen.getByRole('checkbox', { name: '启用工具 get__a' });
  await user.click(getA);
  expect(getA).toBeChecked();

  await user.click(screen.getByRole('button', { name: '恢复默认' }));
  const confirm = await screen.findByRole('alertdialog');
  await user.click(within(confirm).getByRole('button', { name: '取消' }));

  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  expect(apiMocks.saveMcpServerTools).not.toHaveBeenCalled();
  expect(apiMocks.resetMcpTools).not.toHaveBeenCalled();
  expect(screen.getByRole('checkbox', { name: '启用工具 get__a' })).toBeChecked();
  expect(screen.getByRole('checkbox', { name: '启用工具 update__c' })).toBeChecked();
  expect(screen.getByRole('button', { name: '保存工具开关' })).toBeEnabled();
});

it('保存按钮随 dirty 启用/禁用，未保存关闭仍弹放弃确认', async () => {
  apiMocks.mcpServerTools.mockResolvedValue(serverPayload(RESET_TOOLS));
  const onOpenChange = vi.fn();
  const user = userEvent.setup();
  renderDialog(endpoint, onOpenChange);
  await screen.findByText('共 3 个工具 · 启用 1 · 不可用 0');
  expect(screen.getByRole('button', { name: '保存工具开关' })).toBeDisabled();

  await user.click(screen.getByRole('checkbox', { name: '启用工具 plain' }));
  expect(screen.getByRole('button', { name: '保存工具开关' })).toBeEnabled();
  await user.click(footerCloseButton() as HTMLElement);
  const discard = await screen.findByRole('alertdialog');
  expect(within(discard).getByText('放弃未保存的工具开关？')).toBeInTheDocument();
  await user.click(within(discard).getByRole('button', { name: '取消' }));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  expect(onOpenChange).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: '保存工具开关' })).toBeEnabled();

  await user.click(footerCloseButton() as HTMLElement);
  const discardAgain = await screen.findByRole('alertdialog');
  await user.click(within(discardAgain).getByRole('button', { name: '放弃并关闭' }));
  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  expect(screen.getByRole('button', { name: '保存工具开关' })).toBeDisabled();
});

it('内置端点保留立即 reset 文案与行为，成功后 refetch', async () => {
  const builtinEndpoint: McpEndpointRef = { type: 'server', id: 0, name: 'subdeck' };
  const builtinTools = [tool({ name: 'builtin_a', enabled: true, defaultEnabled: false })];
  apiMocks.mcpServerTools.mockResolvedValue(serverPayload(builtinTools));
  const user = userEvent.setup();
  renderDialog(builtinEndpoint);
  await screen.findByText('共 1 个工具 · 启用 1 · 不可用 0');

  await user.click(screen.getByRole('button', { name: '恢复默认' }));
  const confirm = await screen.findByRole('alertdialog');
  expect(
    within(confirm).getByText(
      '内置 MCP 的全部工具开关会立即恢复默认并通知已连接客户端；此操作不可撤销。',
    ),
  ).toBeInTheDocument();
  await user.click(within(confirm).getByRole('button', { name: '恢复默认' }));

  await waitFor(() => expect(apiMocks.resetMcpTools).toHaveBeenCalledTimes(1));
  expect(apiMocks.saveMcpServerTools).not.toHaveBeenCalled();
  expect(apiMocks.saveMcpAggregationTools).not.toHaveBeenCalled();
  await waitFor(() => expect(toastMocks.success).toHaveBeenCalledWith('已恢复默认工具开关'));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  await waitFor(() => expect(apiMocks.mcpServerTools.mock.calls.length).toBeGreaterThanOrEqual(2));
});

describe('MCP 恢复默认端点边界', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('resetEndpointTools 仅内置端点调用服务端 reset，非内置不再静默成功', async () => {
    await expect(resetEndpointTools({ type: 'server', id: 2, name: '外部 MCP' })).rejects.toThrow(
      '仅内置',
    );
    await expect(
      resetEndpointTools({ type: 'aggregation', id: 9, name: '聚合 MCP' }),
    ).rejects.toThrow('仅内置');
    expect(apiMocks.resetMcpTools).not.toHaveBeenCalled();
    await resetEndpointTools({ type: 'server', id: 0, name: 'subdeck' });
    expect(apiMocks.resetMcpTools).toHaveBeenCalledTimes(1);
  });
});
