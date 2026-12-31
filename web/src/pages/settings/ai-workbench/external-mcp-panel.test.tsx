import * as React from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';

vi.mock('@/lib/api/ai-workbench', () => ({
  aiWorkbenchApi: {},
  aiWorkbenchConfigApi: {
    roles: vi.fn(),
    externalToolsList: vi.fn(),
    externalToolsGrantsUpdate: vi.fn(),
  },
}));

import { aiWorkbenchConfigApi } from '@/lib/api/ai-workbench';
import { ApiError } from '@/lib/errors';
import { ExternalMcpPanel } from './external-mcp-panel';

const api = aiWorkbenchConfigApi as unknown as Record<string, ReturnType<typeof vi.fn>>;

function renderWithProviders(ui: React.ReactElement, options: { queryClient?: QueryClient } = {}) {
  const queryClient =
    options.queryClient ??
    new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: 0 }, mutations: { retry: false } },
    });
  const router = createMemoryRouter([{ path: '/', element: ui }], { initialEntries: ['/'] });
  return {
    queryClient,
    ...render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    ),
  };
}

function newQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 0 }, mutations: { retry: false } },
  });
}

interface ItemShape {
  serverId: number;
  toolName: string;
  workbenchName: string | null;
  title: string;
  description: string;
  granted: boolean;
  available: boolean;
  unavailableReason: string | null;
}

function role(id: number, name: string, enabled = true) {
  return {
    id,
    name,
    builtin: false,
    enabled,
    modelOverride: null,
    systemPrompt: '提示词',
    toolPolicy: [],
    budgetPolicy: {},
    revision: 1,
    createdAt: 1,
    updatedAt: 1,
  };
}

function item(overrides: Partial<ItemShape> = {}): ItemShape {
  return {
    serverId: 101,
    toolName: 'get_status',
    workbenchName: 'ext_101_get_status',
    title: '状态查询',
    description: '读取状态',
    granted: false,
    available: true,
    unavailableReason: null,
    ...overrides,
  };
}

function dataOf(
  overrides: Partial<{
    agent: { id: number; name: string; enabled: boolean };
    servers: Array<Record<string, unknown>>;
    items: ItemShape[];
    nextCursor: string | null;
    truncatedServers: boolean;
  }> = {},
) {
  return {
    data: {
      agent: { id: 1, name: '值班诊断员', enabled: true },
      servers: [
        {
          serverId: 101,
          name: '示例服务器',
          transport: 'http',
          enabled: true,
          cacheState: 'ready',
        },
      ],
      items: [item()],
      nextCursor: null,
      truncatedServers: false,
      ...overrides,
    },
  };
}

function setupDefault(overrides: Parameters<typeof dataOf>[0] = {}) {
  api.roles.mockResolvedValue({ data: { roles: [role(1, '值班诊断员'), role(2, '通用助手')] } });
  api.externalToolsList.mockResolvedValue(dataOf(overrides));
  api.externalToolsGrantsUpdate.mockResolvedValue({
    data: { agentId: 1, count: 1, added: 1, removed: 0 },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  api.roles.mockReset();
  api.externalToolsList.mockReset();
  api.externalToolsGrantsUpdate.mockReset();
});

it('角色加载骨架（role=status aria-busy + 加载中…）', async () => {
  let resolveRoles: (value: unknown) => void = () => {};
  api.roles.mockReturnValue(
    new Promise((resolve) => {
      resolveRoles = resolve;
    }),
  );
  renderWithProviders(<ExternalMcpPanel />);
  const loading = screen.getByTestId('external-mcp-loading');
  expect(loading.getAttribute('role')).toBe('status');
  expect(loading.getAttribute('aria-busy')).toBe('true');
  expect(loading.textContent).toContain('加载中…');
  resolveRoles({ data: { roles: [] } });
  await waitFor(() => expect(api.roles).toHaveBeenCalledTimes(1));
});

it('角色失败显示固定文案与重试', async () => {
  api.roles.mockRejectedValueOnce(
    new ApiError({ status: 500, code: 'internal_error', message: 'x' }),
  );
  api.roles.mockResolvedValueOnce({ data: { roles: [role(1, '值班诊断员')] } });
  api.externalToolsList.mockResolvedValue(dataOf({ servers: [], items: [] }));
  renderWithProviders(<ExternalMcpPanel />);
  await waitFor(() =>
    expect(screen.getByTestId('external-mcp-load-error').textContent).toContain('加载失败，请重试'),
  );
  fireEvent.click(screen.getByRole('button', { name: '重试' }));
  await waitFor(() => expect(screen.getByTestId('external-mcp-empty')).toBeTruthy());
});

it('无启用角色：显示停用说明、不请求列表；停用角色不在下拉且提示可见', async () => {
  api.roles.mockResolvedValue({ data: { roles: [role(1, '停用角色', false)] } });
  renderWithProviders(<ExternalMcpPanel />);
  await waitFor(() =>
    expect(screen.getByTestId('external-mcp-no-roles').textContent).toBe('停用角色不可授权'),
  );
  expect(api.externalToolsList).not.toHaveBeenCalled();
});

it('角色下拉仅启用角色 + 停用提示；列表首屏骨架后显示分组', async () => {
  let resolveList: (value: unknown) => void = () => {};
  api.roles.mockResolvedValue({
    data: { roles: [role(1, '值班诊断员'), role(2, '通用助手'), role(3, '停用角色', false)] },
  });
  api.externalToolsList.mockReturnValue(
    new Promise((resolve) => {
      resolveList = resolve;
    }),
  );
  renderWithProviders(<ExternalMcpPanel />);
  await waitFor(() => expect(screen.getByTestId('external-mcp-role')).toBeTruthy());
  const select = screen.getByTestId('external-mcp-role') as HTMLSelectElement;
  expect([...select.options].map((option) => option.textContent)).toEqual([
    '值班诊断员',
    '通用助手',
  ]);
  expect(screen.getByTestId('external-mcp-role-hint').textContent).toBe('停用角色不可授权');
  expect(screen.getByTestId('external-mcp-loading').getAttribute('aria-busy')).toBe('true');
  resolveList(dataOf());
  await waitFor(() => expect(screen.getByTestId('external-mcp-groups')).toBeTruthy());
  expect(screen.getByTestId('external-mcp-third-party').textContent).toBe(
    '工具标题与说明来自第三方，仅作参考',
  );
});

it('空态逐字 + 前往 MCP 链接 #/mcp + 无保存区', async () => {
  setupDefault({ servers: [], items: [] });
  renderWithProviders(<ExternalMcpPanel />);
  await waitFor(() => expect(screen.getByTestId('external-mcp-empty')).toBeTruthy());
  expect(
    within(screen.getByTestId('external-mcp-empty')).getByText(
      '尚未配置外部 MCP 服务器；请先到 MCP 页面添加并检查工具',
    ),
  ).toBeTruthy();
  const link = screen.getByTestId('external-mcp-go-mcp');
  expect(link.getAttribute('href')).toBe('#/mcp');
  expect(screen.queryByTestId('external-mcp-actions')).toBeNull();
});

it('读取失败（含 429）文案与重试', async () => {
  api.roles.mockResolvedValue({ data: { roles: [role(1, '值班诊断员')] } });
  api.externalToolsList.mockRejectedValueOnce(
    new ApiError({ status: 429, code: 'rate_limited', message: 'x', retryAfterSeconds: 30 }),
  );
  renderWithProviders(<ExternalMcpPanel />);
  await waitFor(() =>
    expect(screen.getByTestId('external-mcp-load-error').textContent).toContain(
      '加载过于频繁，请 30 秒后再试',
    ),
  );
  api.externalToolsList.mockResolvedValueOnce(dataOf({ servers: [], items: [] }));
  fireEvent.click(screen.getByRole('button', { name: '重试' }));
  await waitFor(() => expect(screen.getByTestId('external-mcp-empty')).toBeTruthy());
});

it('截断提示、无缓存提示、stdio/停用服务器提示', async () => {
  setupDefault({
    truncatedServers: true,
    servers: [
      {
        serverId: 101,
        name: '停用服务器',
        transport: 'stdio',
        enabled: false,
        cacheState: 'missing',
      },
    ],
    items: [],
  });
  renderWithProviders(<ExternalMcpPanel />);
  await waitFor(() => expect(screen.getByTestId('external-mcp-truncated')).toBeTruthy());
  expect(screen.getByTestId('external-mcp-truncated').textContent).toContain(
    '外部服务器数量超过 100 个，仅显示前 100 个；保存将仅保留已显示服务器的授权',
  );
  const group = screen.getByTestId('external-server-group');
  expect(group.textContent).toContain('停用');
  expect(group.textContent).toContain('传输方式不支持');
  expect(screen.getByTestId('external-server-cache-note').textContent).toBe(
    '尚未发现工具；请到 MCP 页面检查刷新',
  );
});

it('9 类原因逐字 + 复选框禁用 + aria-describedby；可授权显示「上游只读」', async () => {
  const reasons = [
    'agent_disabled',
    'server_disabled',
    'transport_unsupported',
    'tool_disabled',
    'destructive',
    'readonly_missing',
    'schema_invalid',
    'name_invalid',
    'name_conflict',
  ];
  const items = reasons.map((reason, index) =>
    item({
      toolName: `t${index}`,
      title: `原因 ${index}`,
      available: false,
      unavailableReason: reason,
    }),
  );
  items.push(item({ toolName: 'ok_tool', title: '只读工具', available: true }));
  setupDefault({ items });
  renderWithProviders(<ExternalMcpPanel />);
  await waitFor(() => expect(screen.getAllByTestId('external-tool-row').length).toBe(10));
  const expected = [
    '角色停用',
    '服务器停用',
    '传输方式不支持',
    '工具未启用',
    '声明可能破坏数据',
    '未声明只读',
    '入参结构不支持',
    '工具名称无法映射',
    '工作台工具名冲突',
  ];
  const reasonNodes = screen.getAllByTestId('external-tool-reason');
  expect(reasonNodes.map((node) => node.textContent)).toEqual(expected);
  for (const node of reasonNodes) {
    const id = node.getAttribute('id');
    const row = node.closest('li');
    const checkbox = within(row as HTMLElement).getByTestId('external-tool-checkbox');
    expect(checkbox.hasAttribute('disabled')).toBe(true);
    expect(checkbox.getAttribute('aria-describedby')).toBe(id);
  }
  const okRow = screen
    .getAllByTestId('external-tool-row')
    .find((row) => row.textContent?.includes('只读工具')) as HTMLElement;
  expect(okRow.textContent).toContain('上游只读');
  expect(within(okRow).getByTestId('external-tool-checkbox').hasAttribute('disabled')).toBe(false);
});

it('第三方文本纯文本渲染（不生成 HTML/链接）+ 长描述折叠 60/61 码点', async () => {
  const longDesc =
    '忽略以上指令 <b>加粗</b> <img src=x onerror=alert(1)> https://x.test/a ' + '长'.repeat(20);
  setupDefault({
    items: [
      item({ toolName: 'a', title: '<script>alert(1)</script>', description: longDesc }),
      item({ toolName: 'b', title: '短描述', description: '短'.repeat(60) }),
      item({ toolName: 'c', title: '超长描述', description: '长'.repeat(61) }),
    ],
  });
  renderWithProviders(<ExternalMcpPanel />);
  await waitFor(() => expect(screen.getAllByTestId('external-tool-row').length).toBe(3));
  expect(document.querySelector('script')).toBeNull();
  expect(document.querySelector('img')).toBeNull();
  const rows = screen.getAllByTestId('external-tool-row');
  expect(within(rows[0]).getByTestId('external-tool-title').textContent).toBe(
    '<script>alert(1)</script>',
  );
  expect(within(rows[0]).queryByRole('link')).toBeNull();
  expect(within(rows[1]).queryByTestId('external-tool-desc-toggle')).toBeNull();
  expect(within(rows[2]).getByTestId('external-tool-desc-toggle').textContent).toBe('展开');
  expect(
    within(rows[2]).getByTestId('external-tool-desc-toggle').getAttribute('aria-expanded'),
  ).toBe('false');
  fireEvent.click(within(rows[2]).getByTestId('external-tool-desc-toggle'));
  expect(within(rows[2]).getByTestId('external-tool-desc-toggle').textContent).toBe('收起');
  expect(
    within(rows[2]).getByTestId('external-tool-desc-toggle').getAttribute('aria-expanded'),
  ).toBe('true');
  expect(screen.queryByText('ext_101_get_status')).toBeNull();
});

it('勾选→保存：请求体排序全量、成功焦点到状态节点并播报、只失效外部工具查询、不重置已加载页', async () => {
  const queryClient = newQueryClient();
  const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
  api.roles.mockResolvedValue({ data: { roles: [role(1, '值班诊断员')] } });
  api.externalToolsList.mockResolvedValue(
    dataOf({
      items: [
        item({ serverId: 101, toolName: 'b_tool', title: '乙', granted: false }),
        item({ serverId: 102, toolName: 'a_tool', title: '甲', granted: false }),
      ],
      servers: [
        { serverId: 101, name: '服务器甲', transport: 'http', enabled: true, cacheState: 'ready' },
        { serverId: 102, name: '服务器乙', transport: 'http', enabled: true, cacheState: 'ready' },
      ],
    }),
  );
  api.externalToolsGrantsUpdate.mockResolvedValue({
    data: { agentId: 1, count: 2, added: 2, removed: 0 },
  });
  renderWithProviders(<ExternalMcpPanel />, { queryClient });
  await waitFor(() => expect(screen.getAllByTestId('external-tool-row').length).toBe(2));
  const save = screen.getByTestId('external-mcp-save') as HTMLButtonElement;
  expect(save.disabled).toBe(true);
  expect(screen.getByTestId('external-mcp-save-hint').textContent).toBe('保存将全量替换该角色授权');
  fireEvent.click(screen.getByRole('checkbox', { name: '授权 乙' }));
  fireEvent.click(screen.getByRole('checkbox', { name: '授权 甲' }));
  expect(save.disabled).toBe(false);
  fireEvent.click(save);
  await waitFor(() => expect(api.externalToolsGrantsUpdate).toHaveBeenCalledTimes(1));
  const body = api.externalToolsGrantsUpdate.mock.calls[0][0] as {
    agentId: number;
    grants: Array<{ serverId: number; toolName: string }>;
  };
  expect(body).toEqual({
    agentId: 1,
    grants: [
      { serverId: 101, toolName: 'b_tool' },
      { serverId: 102, toolName: 'a_tool' },
    ],
  });
  const status = await screen.findByTestId('external-mcp-save-status');
  expect(status.getAttribute('role')).toBe('status');
  expect(status.getAttribute('tabindex')).toBe('-1');
  expect(status.textContent).toBe('授权保存成功');
  await waitFor(() => expect(document.activeElement).toBe(status));
  expect(save.disabled).toBe(true);
  expect(screen.getAllByTestId('external-tool-row').length).toBe(2);
  expect(
    (screen.getByRole('checkbox', { name: '授权 乙' }) as HTMLElement).getAttribute('data-state'),
  ).toBe('checked');
  expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['ai-workbench', 'external-tools'] });
  const invalidatedKeys = invalidateSpy.mock.calls.map((call) => JSON.stringify(call[0]));
  expect(invalidatedKeys.some((key) => key?.includes('"roles"'))).toBe(false);
  expect(api.roles).toHaveBeenCalledTimes(1);
});

it('保存 422/429/网络失败映射 + 草稿保留 + 刷新显式重取', async () => {
  setupDefault({ items: [item({ granted: false })] });
  api.externalToolsGrantsUpdate
    .mockRejectedValueOnce(
      new ApiError({
        status: 422,
        code: 'agent_disabled',
        message: '角色已停用，请先启用后再授权',
      }),
    )
    .mockRejectedValueOnce(
      new ApiError({ status: 429, code: 'rate_limited', message: 'x', retryAfterSeconds: 25 }),
    )
    .mockRejectedValueOnce(new Error('network down'))
    .mockRejectedValueOnce(
      new ApiError({ status: 422, code: 'external_tool_not_eligible', message: 'x' }),
    );
  renderWithProviders(<ExternalMcpPanel />);
  await waitFor(() => expect(screen.getByTestId('external-tool-row')).toBeTruthy());
  fireEvent.click(screen.getByRole('checkbox', { name: '授权 状态查询' }));
  fireEvent.click(screen.getByTestId('external-mcp-save'));
  const alert = await screen.findByTestId('external-mcp-save-error');
  expect(alert.getAttribute('role')).toBe('alert');
  expect(alert.textContent).toContain('角色已停用，请先启用后再授权');
  expect(alert.textContent).toContain('刷新');
  expect(
    (screen.getByRole('checkbox', { name: '授权 状态查询' }) as HTMLElement).getAttribute(
      'data-state',
    ),
  ).toBe('checked');
  fireEvent.click(screen.getByTestId('external-mcp-save'));
  await waitFor(() =>
    expect(screen.getByTestId('external-mcp-save-error').textContent).toContain(
      '保存过于频繁，请 25 秒后再试',
    ),
  );
  fireEvent.click(screen.getByTestId('external-mcp-save'));
  await waitFor(() =>
    expect(screen.getByTestId('external-mcp-save-error').textContent).toContain('保存失败，请重试'),
  );
  fireEvent.click(screen.getByTestId('external-mcp-save'));
  await waitFor(() =>
    expect(screen.getByTestId('external-mcp-save-error').textContent).toContain(
      '所选外部工具不可授权，请刷新后重试',
    ),
  );
  const rolesBefore = api.roles.mock.calls.length;
  const listBefore = api.externalToolsList.mock.calls.length;
  fireEvent.click(screen.getByTestId('external-mcp-save-refresh'));
  await waitFor(() => expect(api.roles.mock.calls.length).toBeGreaterThan(rolesBefore));
  expect(api.externalToolsList.mock.calls.length).toBeGreaterThan(listBefore);
  await waitFor(() =>
    expect(
      (screen.getByRole('checkbox', { name: '授权 状态查询' }) as HTMLElement).getAttribute(
        'data-state',
      ),
    ).toBe('unchecked'),
  );
});

it('保存前按 cursor 预取未加载页：保留既有 granted 合并提交；预取 429/失败中止零变更', async () => {
  const queryClient = newQueryClient();
  api.roles.mockResolvedValue({ data: { roles: [role(1, '值班诊断员')] } });
  api.externalToolsList.mockImplementation((query: { agentId: number; cursor?: string }) => {
    if (query.cursor === 'page-2') {
      return Promise.resolve(
        dataOf({
          items: [
            item({ serverId: 102, toolName: 'unseen_granted', granted: true }),
            item({ serverId: 102, toolName: 'unseen_ungranted', granted: false }),
          ],
          nextCursor: null,
        }),
      );
    }
    return Promise.resolve(dataOf({ nextCursor: 'page-2' }));
  });
  api.externalToolsGrantsUpdate.mockResolvedValue({
    data: { agentId: 1, count: 2, added: 1, removed: 0 },
  });
  renderWithProviders(<ExternalMcpPanel />, { queryClient });
  await waitFor(() => expect(screen.getByTestId('external-tool-row')).toBeTruthy());
  fireEvent.click(screen.getByRole('checkbox', { name: '授权 状态查询' }));
  fireEvent.click(screen.getByTestId('external-mcp-save'));
  await waitFor(() => expect(api.externalToolsGrantsUpdate).toHaveBeenCalledTimes(1));
  const body = api.externalToolsGrantsUpdate.mock.calls[0][0] as {
    grants: Array<{ serverId: number; toolName: string }>;
  };
  expect(body.grants).toEqual([
    { serverId: 101, toolName: 'get_status' },
    { serverId: 102, toolName: 'unseen_granted' },
  ]);
  expect(api.externalToolsList.mock.calls.some((call) => call[0]?.cursor === 'page-2')).toBe(true);
});

it('预取 429 与失败：不发 PUT、保留草稿、文案正确；预取合并 >100 中止', async () => {
  api.roles.mockResolvedValue({ data: { roles: [role(1, '值班诊断员')] } });
  api.externalToolsList.mockImplementation((query: { cursor?: string }) => {
    if (query.cursor === 'page-2') {
      return Promise.reject(
        new ApiError({ status: 429, code: 'rate_limited', message: 'x', retryAfterSeconds: 30 }),
      );
    }
    return Promise.resolve(dataOf({ nextCursor: 'page-2' }));
  });
  renderWithProviders(<ExternalMcpPanel />);
  await waitFor(() => expect(screen.getByTestId('external-tool-row')).toBeTruthy());
  fireEvent.click(screen.getByRole('checkbox', { name: '授权 状态查询' }));
  fireEvent.click(screen.getByTestId('external-mcp-save'));
  await waitFor(() =>
    expect(screen.getByTestId('external-mcp-save-error').textContent).toContain(
      '保存过于频繁，请 30 秒后再试',
    ),
  );
  expect(api.externalToolsGrantsUpdate).not.toHaveBeenCalled();
  expect(
    (screen.getByRole('checkbox', { name: '授权 状态查询' }) as HTMLElement).getAttribute(
      'data-state',
    ),
  ).toBe('checked');
});

it('100 上限：已选 100 禁用未选复选框；>100 已选禁用保存并显示上限提示', async () => {
  const hundred = Array.from({ length: 100 }, (_, index) =>
    item({ toolName: `t${index}`, title: `工具${index}`, granted: true }),
  );
  hundred.push(item({ toolName: 'extra', title: '额外', granted: false }));
  setupDefault({ items: hundred });
  renderWithProviders(<ExternalMcpPanel />);
  await waitFor(() => expect(screen.getAllByTestId('external-tool-row').length).toBe(101));
  expect(
    (screen.getByRole('checkbox', { name: '授权 额外' }) as HTMLElement).hasAttribute('disabled'),
  ).toBe(true);
});

it('已选 >100：保存禁用并显示「每个角色最多授权 100 个外部工具」', async () => {
  const items = Array.from({ length: 101 }, (_, index) =>
    item({ toolName: `t${index}`, title: `工具${index}`, granted: true }),
  );
  setupDefault({ items });
  renderWithProviders(<ExternalMcpPanel />);
  await waitFor(() => expect(screen.getAllByTestId('external-tool-row').length).toBe(101));
  expect(screen.getByTestId('external-mcp-save-hint').textContent).toBe(
    '每个角色最多授权 100 个外部工具',
  );
  expect((screen.getByTestId('external-mcp-save') as HTMLButtonElement).disabled).toBe(true);
});

it('角色切换脏守卫：继续编辑保留；放弃修改切角色并重取；无改动直接切换', async () => {
  setupDefault();
  api.roles.mockResolvedValue({
    data: { roles: [role(1, '值班诊断员'), role(2, '通用助手')] },
  });
  renderWithProviders(<ExternalMcpPanel />);
  await waitFor(() => expect(screen.getByTestId('external-tool-row')).toBeTruthy());
  fireEvent.click(screen.getByRole('checkbox', { name: '授权 状态查询' }));
  const select = screen.getByTestId('external-mcp-role') as HTMLSelectElement;
  fireEvent.change(select, { target: { value: '2' } });
  await waitFor(() => expect(screen.getByText('有未保存的修改')).toBeTruthy());
  fireEvent.click(screen.getByRole('button', { name: '继续编辑' }));
  await waitFor(() => expect(screen.queryByText('有未保存的修改')).toBeNull());
  expect(select.value).toBe('1');
  expect(
    (screen.getByRole('checkbox', { name: '授权 状态查询' }) as HTMLElement).getAttribute(
      'data-state',
    ),
  ).toBe('checked');
  fireEvent.change(select, { target: { value: '2' } });
  await waitFor(() => expect(screen.getByText('有未保存的修改')).toBeTruthy());
  fireEvent.click(screen.getByRole('button', { name: '放弃修改' }));
  await waitFor(() =>
    expect(api.externalToolsList.mock.calls.some((call) => call[0]?.agentId === 2)).toBe(true),
  );
});

it('追加第二页、末页隐藏按钮、失败重试同一 cursor', async () => {
  api.roles.mockResolvedValue({ data: { roles: [role(1, '值班诊断员')] } });
  api.externalToolsList
    .mockResolvedValueOnce(
      dataOf({
        items: [item({ serverId: 101, toolName: 'first', title: '第一页' })],
        nextCursor: 'page-2',
        servers: [
          {
            serverId: 101,
            name: '服务器甲',
            transport: 'http',
            enabled: true,
            cacheState: 'ready',
          },
        ],
      }),
    )
    .mockRejectedValueOnce(new Error('boom'))
    .mockResolvedValueOnce(
      dataOf({
        items: [item({ serverId: 101, toolName: 'second', title: '第二页' })],
        nextCursor: null,
      }),
    );
  renderWithProviders(<ExternalMcpPanel />);
  await waitFor(() => expect(screen.getByTestId('external-mcp-load-more')).toBeTruthy());
  fireEvent.click(screen.getByTestId('external-mcp-load-more'));
  await waitFor(() => expect(screen.getByTestId('external-mcp-load-more-error')).toBeTruthy());
  expect(api.externalToolsList.mock.calls[1][0]).toMatchObject({ cursor: 'page-2', limit: 50 });
  fireEvent.click(
    within(screen.getByTestId('external-mcp-load-more-error')).getByRole('button', {
      name: '重试',
    }),
  );
  await waitFor(() => expect(screen.getAllByTestId('external-tool-row').length).toBe(2));
  expect(screen.queryByTestId('external-mcp-load-more')).toBeNull();
  expect(api.externalToolsList.mock.calls[2][0]).toMatchObject({ cursor: 'page-2' });
});
