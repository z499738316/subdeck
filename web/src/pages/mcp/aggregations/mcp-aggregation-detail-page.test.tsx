import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes, useLocation } from 'react-router-dom';
import type { McpAggregation } from '@/components/mcp/types';
import { localDateValue } from '@/pages/aggregates/aggregate-expiry-model';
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
  mcpAggregationVersions: vi.fn(),
  mcpAggregationVersion: vi.fn(),
  mcpAggregationVersionDiff: vi.fn(),
  restoreMcpAggregationVersion: vi.fn(),
  aggregateVersions: vi.fn(),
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
  transport: 'stdio' as const,
  host: '',
  enabled: true,
  allowPrivate: false,
  envKeys: ['GITHUB_TOKEN'],
  headerKeys: [],
  envCount: 1,
  headerCount: 0,
  timeout: 60,
  lastCheckStatus: 'on',
  lastCheckAt: '2026-11-10T10:00:00.000Z',
  lastError: '',
  lastErrorCode: '',
  health: { status: 'on', lastCheckAt: '2026-11-10T10:00:00.000Z', lastError: '', toolCount: 3 },
  toolCount: 3,
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
};

function aggregation(partial: Partial<McpAggregation> = {}): McpAggregation {
  return {
    id: 1,
    name: '工具聚合',
    slug: 'tools',
    description: '团队工具',
    enabled: true,
    expiresAt: null,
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
    revision: 1,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...partial,
  };
}

function detailPayload() {
  return { data: { aggregation: aggregation() } };
}

function AggregatesListStub() {
  const location = useLocation();
  return (
    <div
      data-testid="aggregates-page"
      data-pathname={location.pathname}
      data-search={location.search}
    />
  );
}

function renderDetail(route = '/aggregates/mcp/1') {
  return renderWithProviders(
    <Routes>
      <Route path="/aggregates" element={<AggregatesListStub />} />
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
    expect(screen.getByLabelText('启用')).toHaveAttribute('id', 'aggregation-enabled');
    expect(screen.getByText('https://deck.example.com/mcp/g/tools')).toBeInTheDocument();
    expect(screen.getByTestId('mcp-member-row-7')).toBeInTheDocument();
    expect(screen.getByText(/工具前缀 github__/)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/token=/i);
  });

  it('returns to the aggregates list filtered to MCP when the aggregation is missing', async () => {
    apiMocks.mcpAggregation.mockRejectedValue(
      Object.assign(new Error('not found'), { status: 404 }),
    );
    renderDetail();
    const list = await screen.findByTestId('aggregates-page');
    expect(list).toHaveAttribute('data-pathname', '/aggregates');
    expect(list).toHaveAttribute('data-search', '?kind=mcp');
  });

  it('returns to the aggregates list when the id is invalid', async () => {
    renderDetail('/aggregates/mcp/not-a-number');
    const list = await screen.findByTestId('aggregates-page');
    expect(list).toHaveAttribute('data-pathname', '/aggregates');
    expect(list).toHaveAttribute('data-search', '?kind=mcp');
    expect(apiMocks.mcpAggregation).not.toHaveBeenCalled();
  });

  it('links back to the aggregates list filtered to MCP', async () => {
    renderDetail();
    await screen.findByTestId('mcp-member-row-7');
    const back = screen.getByRole('link', { name: '返回聚合' });
    expect(back).toHaveAttribute('href', '/aggregates?kind=mcp');
  });
});

describe('aggregation detail warning', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('normalizes an object warning and disables copy for a relative address', async () => {
    const warning = {
      code: 'public_url_unavailable',
      message: '无法生成绝对地址，请使用相对路径或配置对外地址',
    };
    apiMocks.mcpAggregation.mockResolvedValue({
      data: {
        aggregation: aggregation({
          url: '/mcp/g/tools',
          urlSource: 'relative',
          publicUrlAvailable: false,
          warning,
        }),
      },
    });
    renderDetail();
    expect(await screen.findByTestId('mcp-member-row-7')).toBeInTheDocument();
    expect(screen.getAllByText(warning.message).length).toBeGreaterThan(0);
    expect(document.body.textContent).not.toContain('[object Object]');

    const copyButtons = screen.getAllByRole('button', { name: /复制聚合地址/ });
    expect(copyButtons.length).toBeGreaterThan(0);
    for (const button of copyButtons) {
      expect(button).toBeDisabled();
      expect(button).toHaveAttribute('title', '对外地址未配置');
    }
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

function mockPageActionApis() {
  apiMocks.mcpAggregation.mockResolvedValue(detailPayload());
  apiMocks.updateMcpAggregation.mockResolvedValue(detailPayload());
  apiMocks.deleteMcpAggregation.mockResolvedValue({ ok: true });
  apiMocks.checkMcpAggregation.mockResolvedValue({
    data: { results: [{ result: { status: 'on', toolCount: 3 } }] },
  });
  apiMocks.mcpAggregationTokens.mockResolvedValue({
    data: [],
    pagination: { page: 1, pageSize: 50, total: 0, totalPages: 1, hasMore: false },
    meta: {
      summary: { active: 0, expired: 0, revoked: 0 },
      endpointType: 'aggregation',
      endpointId: 1,
      profiles: [],
    },
  });
  apiMocks.mcpAggregationTools.mockResolvedValue({ data: { tools: [] } });
  apiMocks.exportMcpConfig.mockResolvedValue({
    data: {
      format: 'claude',
      serverCount: 0,
      variables: [],
      content: { mcpServers: {} },
    },
  });
}

function versionItem(overrides: Record<string, unknown> = {}) {
  return {
    id: 11,
    versionNo: 1,
    createdAt: '2026-12-01T00:00:00.000Z',
    actor: 'admin',
    source: 'manual',
    sourceLabel: '保存',
    contentBytes: 100,
    contentHash: 'hash-1',
    summary: { changed: ['description'] },
    restoredFromVersionNo: null,
    isCurrent: false,
    ...overrides,
  };
}

function versionList(items: Array<Record<string, unknown>>) {
  const current = items.find((item) => item.isCurrent === true);
  return {
    data: items,
    pagination: {
      page: 1,
      pageSize: 20,
      total: items.length,
      totalPages: 1,
      hasMore: false,
    },
    meta: {
      currentVersionId: current?.id ?? null,
      currentVersionNo: current?.versionNo ?? null,
      retention: { count: 50, days: 180 },
      note: '版本只保存配置快照',
    },
  };
}

function mockVersionApis() {
  apiMocks.mcpAggregationVersions.mockResolvedValue(
    versionList([
      versionItem({ id: 12, versionNo: 2, isCurrent: true }),
      versionItem({ id: 11, versionNo: 1, isCurrent: false }),
    ]),
  );
  apiMocks.mcpAggregationVersion.mockResolvedValue({
    data: {
      ...versionItem({ id: 11 }),
      contentFormat: 'json',
      content: '{"description":"old"}',
      truncated: false,
      redaction: true,
      note: '',
    },
  });
  apiMocks.mcpAggregationVersionDiff.mockResolvedValue({
    data: {
      identical: true,
      from: versionItem({ id: 11 }),
      to: versionItem({ id: 12, versionNo: 2 }),
      fromText: '',
      toText: '',
      summary: { changed: [] },
      redaction: true,
      note: '',
      truncated: false,
    },
  });
  apiMocks.restoreMcpAggregationVersion.mockResolvedValue({
    data: { aggregation: { id: 1, revision: 2 }, restoredFromVersionNo: 1 },
  });
}

describe('aggregation detail page actions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPageActionApis();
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

  it('opens the token manager dialog', async () => {
    const user = userEvent.setup();
    renderDetail();
    await screen.findByTestId('mcp-member-row-7');
    await user.click(screen.getByRole('button', { name: 'Token 管理' }));
    expect(await screen.findByTestId('dialog-mcp-token')).toBeInTheDocument();
  });
});

describe('aggregation detail page expiry', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPageActionApis();
  });

  it('edits the expiry in the MCP editor and submits an absolute ISO', async () => {
    const user = userEvent.setup();
    renderDetail();
    await screen.findByTestId('mcp-member-row-7');
    await user.click(screen.getAllByRole('button', { name: '编辑' })[0]);
    const dialog = await screen.findByTestId('dialog-mcp-aggregate-editor');
    expect(within(dialog).getByRole('radiogroup', { name: '有效期' })).toBeInTheDocument();
    expect(within(dialog).getByTestId('mcp-aggregate-expiry-never')).toBeChecked();
    expect(within(dialog).getByTestId('mcp-aggregate-expiry-30')).not.toBeChecked();

    await user.click(within(dialog).getByRole('radio', { name: '30 天' }));
    expect(within(dialog).getByRole('status').textContent).toBe('保存后 30 天到期');
    await user.click(within(dialog).getByRole('button', { name: '保存并发布' }));

    await waitFor(() => expect(apiMocks.updateMcpAggregation).toHaveBeenCalledTimes(1));
    const payload = apiMocks.updateMcpAggregation.mock.calls[0][1] as Record<string, unknown>;
    expect(typeof payload.expiresAt).toBe('string');
    const delta = Date.parse(String(payload.expiresAt)) - Date.now();
    expect(delta).toBeGreaterThan(29.9 * 86_400_000);
    expect(delta).toBeLessThanOrEqual(30 * 86_400_000 + 1000);
  });

  it('shows the saved expiry backfilled as a custom local date', async () => {
    const user = userEvent.setup();
    apiMocks.mcpAggregation.mockResolvedValue({
      data: { aggregation: aggregation({ expiresAt: '2026-12-30T15:59:59.999Z' }) },
    });
    renderDetail();
    await screen.findByTestId('mcp-member-row-7');
    await user.click(screen.getAllByRole('button', { name: '编辑' })[0]);
    const dialog = await screen.findByTestId('dialog-mcp-aggregate-editor');
    expect(within(dialog).getByTestId('mcp-aggregate-expiry-custom')).toBeChecked();
    const input = within(dialog).getByLabelText('自定义到期日期') as HTMLInputElement;
    expect(input.value).toBe(localDateValue(Date.parse('2026-12-30T15:59:59.999Z')));
  });

  it('opens the tools dialog', async () => {
    const user = userEvent.setup();
    renderDetail();
    await screen.findByTestId('mcp-member-row-7');
    await user.click(screen.getByRole('button', { name: '配置工具' }));
    expect(await screen.findByTestId('dialog-mcp-tools')).toBeInTheDocument();
  });
});

describe('aggregation detail version history', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPageActionApis();
    mockVersionApis();
  });

  it('页头版本历史入口打开 MCP 版本弹窗并查看版本内容', async () => {
    const user = userEvent.setup();
    renderDetail();
    await screen.findByTestId('mcp-member-row-7');
    const entry = screen.getByTestId('action-mcp-versions');
    expect(entry).toHaveAccessibleName('版本历史');
    await user.click(entry);
    const dialog = await screen.findByTestId('dialog-version-history');
    expect(within(dialog).getByRole('heading', { name: '工具聚合 版本历史' })).toBeInTheDocument();
    await waitFor(() =>
      expect(apiMocks.mcpAggregationVersions).toHaveBeenCalledWith(1, {
        page: 1,
        pageSize: 20,
      }),
    );
    await user.click(await within(dialog).findByRole('button', { name: '查看内容 v1' }));
    await waitFor(() => expect(apiMocks.mcpAggregationVersion).toHaveBeenCalledWith(1, 11));
    expect(await within(dialog).findByText('v1 版本内容')).toBeInTheDocument();
    expect(apiMocks.aggregateVersions).not.toHaveBeenCalled();
  });

  it('MCP 详情恢复成功后刷新详情与列表', async () => {
    const user = userEvent.setup();
    renderDetail();
    await screen.findByTestId('mcp-member-row-7');
    await user.click(screen.getByTestId('action-mcp-versions'));
    const dialog = await screen.findByTestId('dialog-version-history');
    await user.click(await within(dialog).findByRole('button', { name: '恢复 v1' }));
    const confirm = await screen.findByRole('alertdialog');
    await user.click(within(confirm).getByRole('checkbox'));
    await user.click(within(confirm).getByRole('button', { name: '恢复此版本' }));
    await waitFor(() =>
      expect(apiMocks.restoreMcpAggregationVersion).toHaveBeenCalledWith(1, 11, 1),
    );
    await waitFor(() => expect(apiMocks.mcpAggregation.mock.calls.length).toBeGreaterThan(1));
  });
});

describe('aggregation detail page export and delete', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPageActionApis();
  });

  it('opens the export dialog', async () => {
    const user = userEvent.setup();
    renderDetail();
    await screen.findByTestId('mcp-member-row-7');
    await user.click(screen.getByRole('button', { name: '导出' }));
    expect(await screen.findByTestId('dialog-mcp-export')).toBeInTheDocument();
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
    const list = await screen.findByTestId('aggregates-page');
    expect(list).toHaveAttribute('data-pathname', '/aggregates');
    expect(list).toHaveAttribute('data-search', '?kind=mcp');
  });
});
