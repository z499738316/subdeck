import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/errors';
import { toast } from '@/lib/toast';
import { renderWithProviders } from '@/test/utils';
import {
  AggregateVersionDialog,
  type AggregateVersionDialogProps,
} from './aggregate-version-dialog';

const apiMocks = vi.hoisted(() => ({
  aggregateVersions: vi.fn(),
  aggregateVersion: vi.fn(),
  aggregateVersionDiff: vi.fn(),
  restoreAggregateVersion: vi.fn(),
  aggregate: vi.fn(),
  mcpAggregations: vi.fn(),
  mcpAggregation: vi.fn(),
  mcpAggregationVersions: vi.fn(),
  mcpAggregationVersion: vi.fn(),
  mcpAggregationVersionDiff: vi.fn(),
  restoreMcpAggregationVersion: vi.fn(),
}));

const editorProps = vi.hoisted(() => ({
  current: null as Record<string, unknown> | null,
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));
vi.mock('@/components/common/lazy-code-editor', () => ({
  LazyCodeEditor: (props: Record<string, unknown>) => {
    editorProps.current = props;
    return (
      <div
        data-testid="lazy-code-editor"
        data-language={String(props.language)}
        data-readonly={String(Boolean(props.readOnly))}
        data-height={String(props.height)}
        aria-label={String(props.ariaLabel)}
      />
    );
  },
}));

const SENTINEL = 'SENTINEL-DO-NOT-ECHO-9f3a';
const OMITTED_NOTE = '版本快照超过 1 MB 上限，未保存完整快照（仅保留内容哈希与大小），无法恢复。';

type VersionItem = {
  id: number;
  versionNo: number;
  createdAt: string;
  actor: string;
  source: string;
  sourceLabel: string;
  contentBytes: number;
  contentHash: string;
  summary: unknown;
  restoredFromVersionNo: number | null;
  isCurrent: boolean;
};

function versionItem(overrides: Partial<VersionItem> = {}): VersionItem {
  return {
    id: 11,
    versionNo: 1,
    createdAt: '2026-12-01T00:00:00.000Z',
    actor: 'admin',
    source: 'manual',
    sourceLabel: '保存',
    contentBytes: 128,
    contentHash: 'hash-secret-1',
    summary: { changed: ['config'] },
    restoredFromVersionNo: null,
    isCurrent: false,
    ...overrides,
  };
}

function listPayload(
  items: VersionItem[],
  overrides: {
    page?: number;
    pageSize?: number;
    total?: number;
    totalPages?: number;
    hasMore?: boolean;
    currentVersionId?: number | null;
    currentVersionNo?: number | null;
    retention?: { count: number; days: number } | null;
  } = {},
) {
  const total = overrides.total ?? items.length;
  const page = overrides.page ?? 1;
  const pageSize = overrides.pageSize ?? 20;
  const meta: Record<string, unknown> = {
    currentVersionId:
      overrides.currentVersionId === undefined
        ? (items.find((item) => item.isCurrent)?.id ?? null)
        : overrides.currentVersionId,
    currentVersionNo:
      overrides.currentVersionNo === undefined
        ? (items.find((item) => item.isCurrent)?.versionNo ?? null)
        : overrides.currentVersionNo,
    note: '版本只保存配置快照',
  };
  if (overrides.retention !== null) {
    meta.retention = overrides.retention ?? { count: 50, days: 180 };
  }
  return {
    data: items,
    pagination: {
      page,
      pageSize,
      total,
      totalPages: overrides.totalPages ?? Math.max(1, Math.ceil(total / pageSize)),
      hasMore: overrides.hasMore ?? page < (overrides.totalPages ?? Math.ceil(total / pageSize)),
    },
    meta,
  };
}

function defaultItems(): VersionItem[] {
  return [
    versionItem({ id: 12, versionNo: 2, isCurrent: true, contentHash: 'hash-current' }),
    versionItem({ id: 11, versionNo: 1, isCurrent: false }),
  ];
}

function detailPayload(overrides: Record<string, unknown> = {}) {
  return {
    data: {
      id: 11,
      versionNo: 1,
      createdAt: '2026-12-01T00:00:00.000Z',
      actor: 'admin',
      source: 'manual',
      sourceLabel: '保存',
      contentBytes: 128,
      contentHash: 'hash-secret-1',
      summary: { changed: ['config'] },
      restoredFromVersionNo: null,
      isCurrent: false,
      contentFormat: 'json',
      content: JSON.stringify({ name: '演示', nested: true }, null, 2),
      truncated: false,
      redaction: true,
      note: '',
      ...overrides,
    },
  };
}

function diffPayload(overrides: Record<string, unknown> = {}) {
  return {
    data: {
      identical: false,
      from: {
        id: 11,
        versionNo: 1,
        createdAt: '2026-12-01T00:00:00.000Z',
        actor: 'admin',
        source: 'manual',
        sourceLabel: '保存',
        contentBytes: 10,
        contentHash: 'hash-a',
      },
      to: {
        id: 12,
        versionNo: 2,
        createdAt: '2026-12-02T00:00:00.000Z',
        actor: 'admin',
        source: 'manual',
        sourceLabel: '保存',
        contentBytes: 11,
        contentHash: 'hash-b',
      },
      fromText: '{\n  "a": 1\n}',
      toText: '{\n  "a": 2\n}',
      summary: { changed: ['config'] },
      redaction: true,
      note: '版本只保存脱敏后的快照。',
      truncated: false,
      ...overrides,
    },
  };
}

function defaults() {
  apiMocks.aggregateVersions.mockResolvedValue(listPayload(defaultItems()));
  apiMocks.aggregateVersion.mockResolvedValue(detailPayload());
  apiMocks.aggregateVersionDiff.mockResolvedValue(diffPayload());
  apiMocks.restoreAggregateVersion.mockResolvedValue({
    data: {
      aggregate: { id: 7, revision: 6 },
      version: { id: 13, versionNo: 3, source: 'restore', isCurrent: true },
      restoredFromVersionNo: 1,
    },
  });
  apiMocks.aggregate.mockResolvedValue({ data: { id: 7, name: '演示聚合', revision: 8 } });
  apiMocks.mcpAggregationVersions.mockResolvedValue(listPayload(defaultItems()));
  apiMocks.mcpAggregationVersion.mockResolvedValue(detailPayload({ versionNo: 1 }));
  apiMocks.mcpAggregationVersionDiff.mockResolvedValue(diffPayload());
  apiMocks.restoreMcpAggregationVersion.mockResolvedValue({
    data: { aggregation: { id: 9, name: '工具聚合', revision: 4 } },
  });
  apiMocks.mcpAggregation.mockResolvedValue({
    data: { aggregation: { id: 9, name: '工具聚合', revision: 4 } },
  });
}

function renderDialog(overrides: Partial<AggregateVersionDialogProps> = {}) {
  const onOpenChange = vi.fn();
  const onRestored = vi.fn();
  const view = renderWithProviders(
    <AggregateVersionDialog
      open
      onOpenChange={onOpenChange}
      scope="aggregate"
      target={{ id: 7, name: '演示聚合', revision: 5 }}
      onRestored={onRestored}
      {...overrides}
    />,
  );
  return { onOpenChange, onRestored, ...view };
}

beforeEach(() => {
  vi.clearAllMocks();
  editorProps.current = null;
  defaults();
});

async function openRestore(versionNo = 1) {
  fireEvent.click(await screen.findByRole('button', { name: `恢复 v${versionNo}` }));
  return screen.findByRole('alertdialog');
}

async function selectTwo(dialog: HTMLElement) {
  fireEvent.click(await within(dialog).findByRole('checkbox', { name: '选择 v1 用于对比' }));
  fireEvent.click(within(dialog).getByRole('checkbox', { name: '选择 v2 用于对比' }));
}

describe('通用版本弹窗 · 头部与列表状态', () => {
  it('标题使用聚合名称，保留描述，长名称可换行且不展示 contentHash', async () => {
    renderDialog({ target: { id: 7, name: '超长聚合名称'.repeat(8), revision: 5 } });
    const dialog = await screen.findByTestId('dialog-version-history');
    const title = within(dialog).getByRole('heading', {
      name: `${'超长聚合名称'.repeat(8)} 版本历史`,
    });
    expect(title.className).toContain('break-words');
    expect(
      within(dialog).getByText(
        '仅保存配置快照；访问密钥、Token 与预算不进入快照。恢复会记录为新版本。',
      ),
    ).toBeInTheDocument();
    await within(dialog).findByText('v1');
    expect(dialog.textContent).not.toContain('hash-secret-1');
    expect(dialog.textContent).not.toContain('hash-current');
  });

  it('列表加载中保留头部说明并显示指定骨架文案', () => {
    apiMocks.aggregateVersions.mockReturnValue(new Promise(() => undefined));
    renderDialog();
    const dialog = screen.getByTestId('dialog-version-history');
    expect(within(dialog).getByRole('status', { name: '正在读取版本历史' })).toBeInTheDocument();
    expect(
      within(dialog).getByText(
        '仅保存配置快照；访问密钥、Token 与预算不进入快照。恢复会记录为新版本。',
      ),
    ).toBeInTheDocument();
  });
});

describe('通用版本弹窗 · 空态与错误态', () => {
  it('空态显示固定标题与说明', async () => {
    apiMocks.aggregateVersions.mockResolvedValue(listPayload([]));
    renderDialog();
    const dialog = await screen.findByTestId('dialog-version-history');
    expect(await within(dialog).findByText('暂无历史版本')).toBeInTheDocument();
    expect(
      within(dialog).getByText('保存配置或内容变化后生成 v1；历史数据不补造版本。'),
    ).toBeInTheDocument();
  });

  it('错误态显示版本历史读取失败并可重试', async () => {
    apiMocks.aggregateVersions
      .mockRejectedValueOnce(new ApiError({ message: '列表读取失败', status: 500 }))
      .mockResolvedValue(listPayload(defaultItems()));
    renderDialog();
    const dialog = await screen.findByTestId('dialog-version-history');
    expect(await within(dialog).findByText('版本历史读取失败')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: '重试' }));
    await waitFor(() => expect(apiMocks.aggregateVersions).toHaveBeenCalledTimes(2));
    expect(await within(dialog).findByText('v1')).toBeInTheDocument();
  });

  it('概览显示总数/当前版本/保留设置，retention 缺失显示 —', async () => {
    apiMocks.aggregateVersions.mockResolvedValue(listPayload(defaultItems(), { retention: null }));
    renderDialog();
    const dialog = await screen.findByTestId('dialog-version-history');
    const overview = await within(dialog).findByTestId('version-list-overview');
    expect(overview.textContent).toContain('当前 v2 · 共 2 个');
    expect(overview.textContent).toContain('保留 — 个 / — 天');
  });
});

describe('通用版本弹窗 · 版本行与选择模型', () => {
  it('当前标记只跟随 isCurrent：当前行禁用恢复、无对比当前，不按版本号推断', async () => {
    apiMocks.aggregateVersions.mockResolvedValue(
      listPayload([
        versionItem({ id: 22, versionNo: 2, isCurrent: false }),
        versionItem({ id: 21, versionNo: 1, isCurrent: true }),
      ]),
    );
    renderDialog();
    const dialog = await screen.findByTestId('dialog-version-history');
    const row2 = await within(dialog).findByTestId('version-row-22');
    const row1 = within(dialog).getByTestId('version-row-21');
    expect(within(row2).queryByText('当前')).toBeNull();
    expect(within(row1).getByText('当前')).toBeInTheDocument();
    const currentRestore = within(row1).getByRole('button', { name: '恢复 v1' });
    expect(currentRestore).toBeDisabled();
    expect(currentRestore).toHaveAttribute('title', '当前版本，无需恢复');
    expect(within(row1).queryByRole('button', { name: /对比当前/ })).toBeNull();
    expect(within(row2).getByRole('button', { name: '恢复 v2' })).toBeEnabled();
    expect(within(row2).getByRole('button', { name: '对比当前 v2' })).toBeEnabled();
    expect(within(dialog).getAllByText('当前')).toHaveLength(1);
  });

  it('来源缺失回退、恢复自、操作者、字节数与摘要字段映射可读，不出现对象字符串', async () => {
    apiMocks.aggregateVersions.mockResolvedValue(
      listPayload([
        versionItem({
          id: 31,
          versionNo: 6,
          source: 'restore',
          sourceLabel: '',
          actor: '',
          restoredFromVersionNo: 4,
          summary: {
            changed: [
              'config',
              { field: 'ruleIds' },
              { label: '选项' },
              { field: 'members' },
              { field: 'tools' },
              { field: 'unknownKey' },
            ],
          },
          isCurrent: false,
        }),
      ]),
    );
    renderDialog();
    const dialog = await screen.findByTestId('dialog-version-history');
    const row = await within(dialog).findByTestId('version-row-31');
    expect(row.textContent).toContain('恢复');
    expect(row.textContent).toContain('恢复自 v4');
    expect(row.textContent).toContain('未知操作者');
    expect(row.textContent).toContain('变更：配置、规则成员、选项、成员 等 6 项');
    expect(row.textContent).not.toContain('[object Object]');
    expect(row.textContent).toContain('128 B');
  });
});

describe('通用版本弹窗 · 来源与摘要', () => {
  it('来源回退 manual/create 与无摘要显示配置快照', async () => {
    apiMocks.aggregateVersions.mockResolvedValue(
      listPayload([
        versionItem({
          id: 32,
          versionNo: 1,
          source: 'create',
          sourceLabel: '',
          summary: {},
          isCurrent: false,
        }),
        versionItem({
          id: 33,
          versionNo: 2,
          source: 'manual',
          sourceLabel: '',
          summary: null,
          isCurrent: true,
        }),
      ]),
    );
    renderDialog();
    const dialog = await screen.findByTestId('dialog-version-history');
    const row1 = await within(dialog).findByTestId('version-row-32');
    const row2 = within(dialog).getByTestId('version-row-33');
    expect(row1.textContent).toContain('创建');
    expect(row2.textContent).toContain('保存');
    expect(row1.textContent).toContain('配置快照');
    expect(row2.textContent).toContain('配置快照');
  });

  it('最多选 2 个，其余禁用并提示；按版本号旧→新调用 diff', async () => {
    apiMocks.aggregateVersions.mockResolvedValue(
      listPayload([
        versionItem({ id: 503, versionNo: 3, isCurrent: false }),
        versionItem({ id: 501, versionNo: 1, isCurrent: true }),
        versionItem({ id: 502, versionNo: 2, isCurrent: false }),
      ]),
    );
    renderDialog();
    const dialog = await screen.findByTestId('dialog-version-history');
    const v1 = await within(dialog).findByRole('checkbox', { name: '选择 v1 用于对比' });
    const v2 = within(dialog).getByRole('checkbox', { name: '选择 v2 用于对比' });
    const v3 = within(dialog).getByRole('checkbox', { name: '选择 v3 用于对比' });
    expect(v1).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(v3);
    expect(v3).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(v2);
    await waitFor(() => expect(apiMocks.aggregateVersionDiff).toHaveBeenCalledWith(7, 502, 503));
    expect(v1).toBeDisabled();
    expect(v1).toHaveAttribute('title', '最多对比 2 个版本');
    expect(v2).toBeEnabled();
    expect(v3).toBeEnabled();
    await within(dialog).findByText('对比 v2 → v3');
    await waitFor(() => expect(editorProps.current?.diff).toBe(diffPayload().data.fromText));
  });
});

describe('通用版本弹窗 · 查看内容与清空', () => {
  it('查看内容只选一个并加载详情；对比当前选择当前版本+该版本', async () => {
    apiMocks.aggregateVersions.mockResolvedValue(
      listPayload([
        versionItem({ id: 601, versionNo: 3, isCurrent: true }),
        versionItem({ id: 602, versionNo: 2, isCurrent: false }),
      ]),
    );
    apiMocks.aggregateVersion.mockResolvedValue(detailPayload({ id: 602, versionNo: 2 }));
    renderDialog();
    const dialog = await screen.findByTestId('dialog-version-history');
    fireEvent.click(await within(dialog).findByRole('button', { name: '查看内容 v2' }));
    await waitFor(() => expect(apiMocks.aggregateVersion).toHaveBeenCalledWith(7, 602));
    await within(dialog).findByText('敏感字段不显示原值');
    expect(within(dialog).getByText('v2 版本内容')).toBeInTheDocument();
    expect(editorProps.current?.ariaLabel).toBe('版本 v2 只读配置');
    fireEvent.click(within(dialog).getByRole('button', { name: '对比当前 v2' }));
    await waitFor(() => expect(apiMocks.aggregateVersionDiff).toHaveBeenCalledWith(7, 602, 601));
    await waitFor(() => expect(editorProps.current?.ariaLabel).toBe('版本差异（只读）'));
    expect(editorProps.current?.readOnly).toBe(true);
  });

  it('清空选择回到占位；当前版本未知时禁用对比当前', async () => {
    apiMocks.aggregateVersions.mockResolvedValue(
      listPayload([versionItem({ id: 701, versionNo: 1, isCurrent: false })], {
        currentVersionId: null,
        currentVersionNo: null,
      }),
    );
    renderDialog();
    const dialog = await screen.findByTestId('dialog-version-history');
    const compare = await within(dialog).findByRole('button', { name: '对比当前 v1' });
    expect(compare).toBeDisabled();
    expect(compare).toHaveAttribute('title', '当前版本未知');
    fireEvent.click(within(dialog).getByRole('button', { name: '查看内容 v1' }));
    await within(dialog).findByText('v1 版本内容');
    fireEvent.click(within(dialog).getByRole('button', { name: '清空选择' }));
    await waitFor(() => expect(within(dialog).queryByText('v1 版本内容')).toBeNull());
  });
});

describe('通用版本弹窗 · 分页', () => {
  it('分页 20/页使用服务端分页，切页清空选择', async () => {
    const page1 = Array.from({ length: 20 }, (_, index) =>
      versionItem({ id: 800 + index, versionNo: 30 - index, isCurrent: index === 0 }),
    );
    const page2 = [versionItem({ id: 900, versionNo: 5, isCurrent: false })];
    apiMocks.aggregateVersions.mockImplementation((_id: number, params: { page?: number }) =>
      Promise.resolve(
        params.page === 2
          ? listPayload(page2, { page: 2, total: 21, totalPages: 2, hasMore: false })
          : listPayload(page1, { page: 1, total: 21, totalPages: 2, hasMore: true }),
      ),
    );
    renderDialog();
    const dialog = await screen.findByTestId('dialog-version-history');
    expect(apiMocks.aggregateVersions).toHaveBeenCalledWith(7, { page: 1, pageSize: 20 });
    const pagination = await within(dialog).findByRole('navigation', { name: '分页' });
    expect(pagination.textContent).toContain('共 21 个');
    expect(pagination.textContent).toContain('每页 20 个');
    fireEvent.click(within(dialog).getByRole('button', { name: '查看内容 v30' }));
    await within(dialog).findByText('v30 版本内容');
    fireEvent.click(within(pagination).getByRole('button', { name: '下一页' }));
    await waitFor(() =>
      expect(apiMocks.aggregateVersions).toHaveBeenCalledWith(7, { page: 2, pageSize: 20 }),
    );
    expect(await within(dialog).findByText('v5')).toBeInTheDocument();
    expect(within(dialog).queryByText('v30 版本内容')).toBeNull();
  });
});

describe('通用版本弹窗 · 版本内容', () => {
  it('详情标题/元信息/脱敏提示/语言与 aria-label，内容不出现在 DOM 文本或敏感属主', async () => {
    apiMocks.aggregateVersion.mockResolvedValue(
      detailPayload({
        contentFormat: 'yaml',
        content: `name: demo\nsecret: ${SENTINEL}\n`,
      }),
    );
    renderDialog({ target: { id: 7, name: '整包配置', revision: 5, kind: 'profile' } });
    const dialog = await screen.findByTestId('dialog-version-history');
    fireEvent.click(await within(dialog).findByRole('button', { name: '查看内容 v1' }));
    await within(dialog).findByText('敏感字段不显示原值');
    expect(within(dialog).getByText('v1 版本内容')).toBeInTheDocument();
    const editor = within(dialog).getByTestId('lazy-code-editor');
    expect(editor).toHaveAttribute('aria-label', '版本 v1 只读配置');
    expect(editorProps.current?.language).toBe('yaml');
    expect(editorProps.current?.readOnly).toBe(true);
    expect(String(editorProps.current?.value)).toContain(SENTINEL);
    expect(document.body.textContent).not.toContain(SENTINEL);
    expect(editor.getAttribute('aria-label')).not.toContain(SENTINEL);
  });

  it('空内容显示空态', async () => {
    apiMocks.aggregateVersion.mockResolvedValueOnce(detailPayload({ content: '' }));
    renderDialog();
    const dialog = await screen.findByTestId('dialog-version-history');
    fireEvent.click(await within(dialog).findByRole('button', { name: '查看内容 v1' }));
    expect(await within(dialog).findByText('该版本没有可显示的配置内容')).toBeInTheDocument();
    expect(within(dialog).queryByTestId('lazy-code-editor')).toBeNull();
  });

  it('1 MB 省略版本：显示截断说明与空态，DOM 不含内部脱敏标记；弹窗响应式类与键盘关闭', async () => {
    const user = userEvent.setup();
    apiMocks.aggregateVersion.mockResolvedValueOnce(
      detailPayload({ content: '', truncated: true, note: OMITTED_NOTE }),
    );
    const { onOpenChange } = renderDialog();
    const dialog = await screen.findByTestId('dialog-version-history');
    expect(dialog.className).toContain('lg:max-w-[1080px]');
    fireEvent.click(await within(dialog).findByRole('button', { name: '查看内容 v1' }));
    expect(await within(dialog).findByText(OMITTED_NOTE)).toBeInTheDocument();
    expect(within(dialog).getByTestId('version-detail-truncated')).toBeInTheDocument();
    expect(within(dialog).getByText('该版本没有可显示的配置内容')).toBeInTheDocument();
    expect(dialog.innerHTML).not.toContain('⟦••••⟧');
    expect(document.body.textContent).not.toContain('⟦••••⟧');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it('截断态显示 TruncationNote', async () => {
    apiMocks.aggregateVersion.mockResolvedValueOnce(
      detailPayload({ truncated: true, note: '版本内容过大，仅显示前 200 行' }),
    );
    renderDialog();
    const dialog = await screen.findByTestId('dialog-version-history');
    fireEvent.click(await within(dialog).findByRole('button', { name: '查看内容 v1' }));
    expect(await within(dialog).findByText('版本内容过大，仅显示前 200 行')).toBeInTheDocument();
    expect(within(dialog).getByTestId('version-detail-truncated')).toBeInTheDocument();
  });
});

describe('通用版本弹窗 · 版本内容错误与截断', () => {
  it('详情 404 显示专用文案并可刷新列表', async () => {
    apiMocks.aggregateVersion.mockRejectedValue(
      new ApiError({ message: 'not found', status: 404 }),
    );
    renderDialog();
    const dialog = await screen.findByTestId('dialog-version-history');
    fireEvent.click(await within(dialog).findByRole('button', { name: '查看内容 v1' }));
    expect(
      await within(dialog).findByText('版本不存在或超过保留期，请刷新列表'),
    ).toBeInTheDocument();
    const calls = apiMocks.aggregateVersions.mock.calls.length;
    fireEvent.click(within(dialog).getByRole('button', { name: '刷新列表' }));
    await waitFor(() =>
      expect(apiMocks.aggregateVersions.mock.calls.length).toBeGreaterThan(calls),
    );
    await waitFor(() => expect(within(dialog).queryByText('v1 版本内容')).toBeNull());
  });

  it('truncated 标记配通用 note 时使用截断提示文案', async () => {
    apiMocks.aggregateVersion.mockResolvedValueOnce(
      detailPayload({
        truncated: true,
        note: '仅保存配置快照；访问密钥、Token 与预算不进入快照。恢复会记录为新版本。',
      }),
    );
    renderDialog();
    const dialog = await screen.findByTestId('dialog-version-history');
    fireEvent.click(await within(dialog).findByRole('button', { name: '查看内容 v1' }));
    expect(await within(dialog).findByText('版本内容过大，仅显示部分内容')).toBeInTheDocument();
  });

  it('详情非 404 错误显示版本内容读取失败并可重试', async () => {
    apiMocks.aggregateVersion
      .mockRejectedValueOnce(new ApiError({ message: '读取超时', status: 500 }))
      .mockResolvedValue(detailPayload());
    renderDialog();
    const dialog = await screen.findByTestId('dialog-version-history');
    fireEvent.click(await within(dialog).findByRole('button', { name: '查看内容 v1' }));
    expect(await within(dialog).findByText('版本内容读取失败')).toBeInTheDocument();
    expect(within(dialog).getByText('读取超时')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: '重试' }));
    await waitFor(() => expect(apiMocks.aggregateVersion).toHaveBeenCalledTimes(2));
    expect(await within(dialog).findByText('v1 版本内容')).toBeInTheDocument();
  });
});

describe('通用版本弹窗 · 差异对比', () => {
  it('差异标题、摘要映射、图例、编辑器与脱敏/note 展示', async () => {
    apiMocks.aggregateVersions.mockResolvedValue(
      listPayload([
        versionItem({ id: 11, versionNo: 1, isCurrent: false }),
        versionItem({ id: 12, versionNo: 2, isCurrent: true }),
      ]),
    );
    apiMocks.aggregateVersionDiff.mockResolvedValue(
      diffPayload({
        summary: {
          changed: ['config', 'ruleIds', 'options', 'rulePolicies', 'members'],
        },
        fromText: `old: ${SENTINEL}`,
        toText: `new: ${SENTINEL}`,
        note: '版本只保存脱敏快照。',
      }),
    );
    renderDialog();
    const dialog = await screen.findByTestId('dialog-version-history');
    await selectTwo(dialog);
    expect(await within(dialog).findByText('v1 → v2')).toBeInTheDocument();
    expect(
      within(dialog).getByText('字段变更：配置、规则成员、选项、规则策略 等 5 项'),
    ).toBeInTheDocument();
    expect(within(dialog).getByText('内容有差异')).toBeInTheDocument();
    expect(within(dialog).getByText('敏感字段不显示原值')).toBeInTheDocument();
    expect(within(dialog).getByText('版本只保存脱敏快照。')).toBeInTheDocument();
    expect(within(dialog).getByText('删除行带 −，新增行带 +')).toBeInTheDocument();
    expect(editorProps.current?.diff).toContain(SENTINEL);
    expect(editorProps.current?.value).toContain(SENTINEL);
    expect(editorProps.current?.language).toBe('json');
    expect(editorProps.current?.ariaLabel).toBe('版本差异（只读）');
    expect(editorProps.current?.readOnly).toBe(true);
    expect(document.body.textContent).not.toContain(SENTINEL);
  });
});

describe('通用版本弹窗 · 差异一致与加载', () => {
  it('identical=true 显示两个版本内容相同且不渲染编辑器', async () => {
    apiMocks.aggregateVersions.mockResolvedValue(
      listPayload([
        versionItem({ id: 11, versionNo: 1, isCurrent: false }),
        versionItem({ id: 12, versionNo: 2, isCurrent: true }),
      ]),
    );
    apiMocks.aggregateVersionDiff.mockResolvedValue(
      diffPayload({ identical: true, fromText: '', toText: '', summary: { changed: [] } }),
    );
    renderDialog();
    const dialog = await screen.findByTestId('dialog-version-history');
    await selectTwo(dialog);
    expect(await within(dialog).findByText('两个版本内容相同')).toBeInTheDocument();
    expect(within(dialog).getByText('配置正文没有差异。')).toBeInTheDocument();
    expect(within(dialog).getByText('内容一致')).toBeInTheDocument();
    expect(within(dialog).queryByTestId('lazy-code-editor')).toBeNull();
  });

  it('详情加载中显示正在读取版本内容', async () => {
    apiMocks.aggregateVersion.mockReturnValueOnce(new Promise(() => undefined));
    renderDialog();
    const dialog = await screen.findByTestId('dialog-version-history');
    fireEvent.click(await within(dialog).findByRole('button', { name: '查看内容 v1' }));
    expect(await within(dialog).findByText('正在读取版本内容')).toBeInTheDocument();
  });
});

describe('通用版本弹窗 · 差异空文本与错误', () => {
  it('非 identical 但文本为空显示没有可显示的文本差异和截断提示', async () => {
    apiMocks.aggregateVersions.mockResolvedValue(
      listPayload([
        versionItem({ id: 11, versionNo: 1, isCurrent: false }),
        versionItem({ id: 12, versionNo: 2, isCurrent: true }),
      ]),
    );
    apiMocks.aggregateVersionDiff.mockResolvedValue(
      diffPayload({ fromText: '', toText: '', truncated: true, note: '差异过大，已截断' }),
    );
    renderDialog();
    const dialog = await screen.findByTestId('dialog-version-history');
    await selectTwo(dialog);
    expect(await within(dialog).findByText('没有可显示的文本差异')).toBeInTheDocument();
    expect(within(dialog).getByText('差异过大，已截断')).toBeInTheDocument();
    expect(within(dialog).getByTestId('version-diff-truncated')).toBeInTheDocument();
  });

  it('差异 422 错误显示服务端文案并可重试', async () => {
    apiMocks.aggregateVersions.mockResolvedValue(
      listPayload([
        versionItem({ id: 11, versionNo: 1, isCurrent: false }),
        versionItem({ id: 12, versionNo: 2, isCurrent: true }),
      ]),
    );
    apiMocks.aggregateVersionDiff.mockRejectedValueOnce(
      new ApiError({ message: '请选择两个不同版本，且旧版本在前', status: 422 }),
    );
    renderDialog();
    const dialog = await screen.findByTestId('dialog-version-history');
    await selectTwo(dialog);
    expect(await within(dialog).findByText('版本差异读取失败')).toBeInTheDocument();
    expect(within(dialog).getByText('请选择两个不同版本，且旧版本在前')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: '重试' }));
    await waitFor(() => expect(apiMocks.aggregateVersionDiff).toHaveBeenCalledTimes(2));
    await within(dialog).findByText('v1 → v2');
  });
});

describe('通用版本弹窗 · 恢复确认与错误处理', () => {
  it('恢复确认标题、当前版本说明、必勾确认、初始焦点取消与提交 If-Match revision', async () => {
    const user = userEvent.setup();
    const { onRestored } = renderDialog();
    const confirm = await openRestore(1);
    expect(within(confirm).getByText('恢复 v1？')).toBeInTheDocument();
    expect(
      within(confirm).getByText(
        '当前版本 v2 会替换为 v1 的内容，并记录为新的恢复版本（历史版本保留）。',
      ),
    ).toBeInTheDocument();
    expect(
      within(confirm).getByText(
        '名称、公开路径、启停、到期、隐藏、访问密钥、链接 Token、预算与 MCP 成员凭据保持当前值。',
      ),
    ).toBeInTheDocument();
    expect(within(confirm).queryByText('编辑器里未保存的修改会丢失。')).toBeNull();
    const cancel = within(confirm).getByRole('button', { name: '取消' });
    await waitFor(() => expect(cancel).toHaveFocus());
    const submit = within(confirm).getByRole('button', { name: '恢复此版本' });
    expect(submit).toBeDisabled();
    await user.click(within(confirm).getByRole('checkbox'));
    expect(submit).toBeEnabled();
    await user.click(submit);
    await waitFor(() => expect(apiMocks.restoreAggregateVersion).toHaveBeenCalledWith(7, 11, 5));
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        '恢复成功',
        '当前配置更新为 v1，并记录为新的恢复版本。',
      ),
    );
    expect(onRestored).toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByText('恢复 v1？')).toBeNull());
    expect(apiMocks.aggregateVersions.mock.calls.some((call) => call[1]?.page === 1)).toBe(true);
  });

  it('draftDirty 时追加未保存修改丢失提示；当前版本缺失用当前配置', async () => {
    apiMocks.aggregateVersions.mockResolvedValue(
      listPayload([versionItem({ id: 11, versionNo: 1, isCurrent: false })], {
        currentVersionId: null,
        currentVersionNo: null,
      }),
    );
    renderDialog({ draftDirty: true });
    const confirm = await openRestore(1);
    expect(within(confirm).getByText('编辑器里未保存的修改会丢失。')).toBeInTheDocument();
    expect(
      within(confirm).getByText(
        '当前配置会替换为 v1 的内容，并记录为新的恢复版本（历史版本保留）。',
      ),
    ).toBeInTheDocument();
  });
});

describe('通用版本弹窗 · 恢复中状态', () => {
  it('恢复中禁用弹窗与行操作、不可 Esc 关闭并显示恢复中', async () => {
    let resolveRestore: (value: unknown) => void = () => undefined;
    apiMocks.restoreAggregateVersion.mockReturnValue(
      new Promise((resolve) => {
        resolveRestore = resolve;
      }),
    );
    renderDialog();
    const confirm = await openRestore(1);
    fireEvent.click(within(confirm).getByRole('checkbox'));
    fireEvent.click(within(confirm).getByRole('button', { name: '恢复此版本' }));
    expect(await within(confirm).findByRole('button', { name: /恢复中/ })).toBeDisabled();
    expect(within(confirm).getByRole('button', { name: '取消' })).toBeDisabled();
    expect(within(confirm).getByRole('checkbox')).toBeDisabled();
    const dialog = screen.getByTestId('dialog-version-history');
    expect(dialog).toHaveAttribute('aria-busy', 'true');
    expect(within(dialog).getByTestId('version-dialog-close')).toBeDisabled();
    expect(
      within(dialog).getByRole('button', { name: '查看内容 v1', hidden: true }),
    ).toBeDisabled();
    expect(
      within(dialog).getByRole('checkbox', { name: '选择 v1 用于对比', hidden: true }),
    ).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: '恢复 v1', hidden: true })).toBeDisabled();
    resolveRestore({
      data: { aggregate: { id: 7, revision: 6 }, restoredFromVersionNo: 1 },
    });
    await waitFor(() => expect(screen.queryByText('恢复 v1？')).toBeNull());
  });
});

describe('通用版本弹窗 · 恢复冲突', () => {
  it('412 冲突弹窗仅提供关闭/刷新版本，无强制恢复', async () => {
    apiMocks.restoreAggregateVersion.mockRejectedValue(
      new ApiError({ message: '版本已更新', status: 412, code: 'precondition_failed' }),
    );
    const { onRestored } = renderDialog();
    const confirm = await openRestore(1);
    fireEvent.click(within(confirm).getByRole('checkbox'));
    fireEvent.click(within(confirm).getByRole('button', { name: '恢复此版本' }));
    await waitFor(() => expect(screen.queryByText('恢复 v1？')).toBeNull());
    const conflict = await screen.findByRole('alertdialog');
    expect(within(conflict).getByText('配置在其他页面有更新')).toBeInTheDocument();
    expect(within(conflict).getByText('版本列表会刷新；请重新确认后再恢复。')).toBeInTheDocument();
    expect(within(conflict).getByRole('button', { name: '关闭' })).toBeInTheDocument();
    expect(within(conflict).getByRole('button', { name: '刷新版本' })).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('强制恢复');
    const callsBefore = apiMocks.aggregateVersions.mock.calls.length;
    fireEvent.click(within(conflict).getByRole('button', { name: '刷新版本' }));
    await waitFor(() => expect(apiMocks.aggregate).toHaveBeenCalledWith(7));
    await waitFor(() =>
      expect(apiMocks.aggregateVersions.mock.calls.length).toBeGreaterThan(callsBefore),
    );
    await waitFor(() => expect(screen.queryByText('配置在其他页面有更新')).toBeNull());
    expect(onRestored).not.toHaveBeenCalled();
    apiMocks.restoreAggregateVersion.mockResolvedValue({
      data: { aggregate: { id: 7, revision: 9 }, restoredFromVersionNo: 1 },
    });
    const reopened = await openRestore(1);
    fireEvent.click(within(reopened).getByRole('checkbox'));
    fireEvent.click(within(reopened).getByRole('button', { name: '恢复此版本' }));
    await waitFor(() =>
      expect(apiMocks.restoreAggregateVersion).toHaveBeenLastCalledWith(7, 11, 8),
    );
  });
});

describe('通用版本弹窗 · 恢复 409', () => {
  it('409 no_change 关闭确认框、刷新列表并提示内容相同', async () => {
    apiMocks.restoreAggregateVersion.mockRejectedValue(
      new ApiError({
        message: '该版本与当前内容一致，无需恢复',
        status: 409,
        code: 'no_change',
      }),
    );
    const callsBefore = apiMocks.aggregateVersions.mock.calls.length;
    renderDialog();
    const confirm = await openRestore(1);
    fireEvent.click(within(confirm).getByRole('checkbox'));
    fireEvent.click(within(confirm).getByRole('button', { name: '恢复此版本' }));
    await waitFor(() =>
      expect(toast.info).toHaveBeenCalledWith(
        '内容相同，无需恢复',
        '该版本与当前配置一致，不新增版本。',
      ),
    );
    await waitFor(() => expect(screen.queryByText('恢复 v1？')).toBeNull());
    expect(screen.queryByText('配置在其他页面有更新')).toBeNull();
    await waitFor(() =>
      expect(apiMocks.aggregateVersions.mock.calls.length).toBeGreaterThan(callsBefore),
    );
  });

  it('409 缺成员在确认框内以 role=alert 显示服务端文案并可重试/取消清错', async () => {
    apiMocks.restoreAggregateVersion.mockRejectedValue(
      new ApiError({
        message: '版本包含当前不存在的成员：A、B；补齐成员或选择其他版本后再恢复。',
        status: 409,
        code: 'missing_members',
      }),
    );
    renderDialog();
    const confirm = await openRestore(1);
    fireEvent.click(within(confirm).getByRole('checkbox'));
    fireEvent.click(within(confirm).getByRole('button', { name: '恢复此版本' }));
    const alert = await within(confirm).findByRole('alert');
    expect(alert.textContent).toContain(
      '版本包含当前不存在的成员：A、B；补齐成员或选择其他版本后再恢复。',
    );
    expect(within(confirm).getByRole('button', { name: '恢复此版本' })).toBeEnabled();
    expect(within(confirm).getByRole('button', { name: '取消' })).toBeEnabled();
    fireEvent.click(within(confirm).getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByText('恢复 v1？')).toBeNull());
  });
});

describe('通用版本弹窗 · 恢复其他错误', () => {
  it('其他错误保留确认框与勾选状态，重试成功后使用恢复返回的新 revision', async () => {
    apiMocks.restoreAggregateVersion
      .mockRejectedValueOnce(new ApiError({ message: '网络错误', status: 0 }))
      .mockResolvedValue({
        data: { aggregate: { id: 7, revision: 6 }, restoredFromVersionNo: 1 },
      });
    renderDialog();
    const confirm = await openRestore(1);
    fireEvent.click(within(confirm).getByRole('checkbox'));
    fireEvent.click(within(confirm).getByRole('button', { name: '恢复此版本' }));
    expect(await within(confirm).findByRole('alert')).toHaveTextContent('网络错误');
    expect(within(confirm).getByRole('checkbox')).toBeChecked();
    fireEvent.click(within(confirm).getByRole('button', { name: '恢复此版本' }));
    await waitFor(() => expect(apiMocks.restoreAggregateVersion).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText('恢复 v1？')).toBeNull());
    const nextConfirm = await openRestore(1);
    fireEvent.click(within(nextConfirm).getByRole('checkbox'));
    fireEvent.click(within(nextConfirm).getByRole('button', { name: '恢复此版本' }));
    await waitFor(() =>
      expect(apiMocks.restoreAggregateVersion).toHaveBeenLastCalledWith(7, 11, 6),
    );
  });
});

describe('通用版本弹窗 · MCP 聚合与关闭重置', () => {
  it('MCP 列表/详情/diff/恢复走 MCP 接口，缺 revision 时读取详情并显示正在读取当前修订', async () => {
    let resolveAggregation: (value: unknown) => void = () => undefined;
    apiMocks.mcpAggregation.mockReturnValue(
      new Promise((resolve) => {
        resolveAggregation = resolve;
      }),
    );
    apiMocks.mcpAggregationVersions.mockResolvedValue(listPayload(defaultItems()));
    renderDialog({ scope: 'mcp', target: { id: 9, name: '工具聚合' } });
    const dialog = await screen.findByTestId('dialog-version-history');
    expect(await within(dialog).findByText('正在读取当前修订')).toBeInTheDocument();
    expect(await within(dialog).findByText('v1')).toBeInTheDocument();
    const restore = await within(dialog).findByRole('button', { name: '恢复 v1' });
    expect(restore).toBeDisabled();
    expect(restore).toHaveAttribute('title', '正在读取当前修订');
    resolveAggregation({ data: { aggregation: { id: 9, name: '工具聚合', revision: 4 } } });
    await waitFor(() => expect(restore).toBeEnabled());
    fireEvent.click(restore);
    const confirm = await screen.findByRole('alertdialog');
    fireEvent.click(within(confirm).getByRole('checkbox'));
    fireEvent.click(within(confirm).getByRole('button', { name: '恢复此版本' }));
    await waitFor(() =>
      expect(apiMocks.restoreMcpAggregationVersion).toHaveBeenCalledWith(9, 11, 4),
    );
    expect(apiMocks.restoreAggregateVersion).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByText('恢复 v1？')).toBeNull());
    fireEvent.click(within(dialog).getByRole('button', { name: '查看内容 v1' }));
    await waitFor(() => expect(apiMocks.mcpAggregationVersion).toHaveBeenCalledWith(9, 11));
    expect(await within(dialog).findByText('v1 版本内容')).toBeInTheDocument();
  });

  it('MCP 版本 diff 走 MCP 接口，语言缺省回退 json', async () => {
    apiMocks.mcpAggregationVersions.mockResolvedValue(listPayload(defaultItems()));
    renderDialog({ scope: 'mcp', target: { id: 9, name: '工具聚合', revision: 4 } });
    const dialog = await screen.findByTestId('dialog-version-history');
    fireEvent.click(await within(dialog).findByRole('checkbox', { name: '选择 v1 用于对比' }));
    fireEvent.click(within(dialog).getByRole('checkbox', { name: '选择 v2 用于对比' }));
    await waitFor(() => expect(apiMocks.mcpAggregationVersionDiff).toHaveBeenCalledWith(9, 11, 12));
    await within(dialog).findByText('v1 → v2');
    expect(editorProps.current?.language).toBe('json');
    expect(apiMocks.aggregateVersionDiff).not.toHaveBeenCalled();
  });
});

describe('通用版本弹窗 · 关闭重置', () => {
  it('关闭后重置分页、选择与恢复目标；Esc 关闭弹窗', async () => {
    const user = userEvent.setup();
    const { onOpenChange, rerender } = renderDialog();
    const dialog = await screen.findByTestId('dialog-version-history');
    fireEvent.click(await within(dialog).findByRole('button', { name: '查看内容 v1' }));
    await within(dialog).findByText('v1 版本内容');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    rerender(
      <AggregateVersionDialog
        open={false}
        onOpenChange={onOpenChange}
        scope="aggregate"
        target={{ id: 7, name: '演示聚合', revision: 5 }}
      />,
    );
    expect(screen.queryByTestId('dialog-version-history')).toBeNull();
    rerender(
      <AggregateVersionDialog
        open
        onOpenChange={onOpenChange}
        scope="aggregate"
        target={{ id: 7, name: '演示聚合', revision: 5 }}
      />,
    );
    const reopened = await screen.findByTestId('dialog-version-history');
    expect(within(reopened).queryByText('v1 版本内容')).toBeNull();
    expect(await within(reopened).findByText('v1')).toBeInTheDocument();
  });
});
