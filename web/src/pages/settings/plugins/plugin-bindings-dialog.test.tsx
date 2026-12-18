import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/utils';
import { ApiError } from '@/lib/errors';
import { queryKeys } from '@/lib/query-keys';
import { PluginBindingsDialog } from './plugin-bindings-dialog';
import { makeAggregatePage, makePluginDetail, makePluginDetailResponse } from './plugin-fixtures';

const apiMocks = vi.hoisted(() => ({
  aggregates: vi.fn(),
  updatePluginBindings: vi.fn(),
}));
const toastMocks = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({ toast: toastMocks }));

function renderBindingsDialog(
  options: {
    plugin?: ReturnType<typeof makePluginDetail>;
    enabled?: boolean;
    bindings?: Array<{
      aggregateId: number;
      name: string;
      ruleType: 'proxy' | 'replace' | 'toc';
      enabled: boolean;
    }>;
  } = {},
) {
  const bindings = options.bindings ?? [];
  const plugin =
    options.plugin ??
    makePluginDetail({
      enabled: options.enabled ?? false,
      boundCount: bindings.length,
      bindings,
    });
  const onOpenChange = vi.fn();
  const onSaved = vi.fn();
  const onNotFound = vi.fn();
  const view = renderWithProviders(
    <PluginBindingsDialog
      open
      plugin={plugin}
      onOpenChange={onOpenChange}
      onSaved={onSaved}
      onNotFound={onNotFound}
    />,
  );
  return { ...view, plugin, onOpenChange, onSaved, onNotFound };
}

function binding(
  aggregateId: number,
  overrides: Partial<{
    name: string;
    ruleType: 'proxy' | 'replace' | 'toc';
    enabled: boolean;
  }> = {},
) {
  return {
    aggregateId,
    name: `聚合 ${aggregateId}`,
    ruleType: 'proxy' as const,
    enabled: true,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.aggregates.mockResolvedValue(makeAggregatePage([]));
  apiMocks.updatePluginBindings.mockImplementation(
    async (id: string, input: { aggregateIds: number[] }) =>
      makePluginDetailResponse(
        makePluginDetail({ id, enabled: false, boundCount: input.aggregateIds.length }),
      ),
  );
});

describe('绑定规则聚合对话框：状态与列表', () => {
  it('加载态、错误重试与空态', async () => {
    const user = userEvent.setup();
    let resolvePage!: (value: ReturnType<typeof makeAggregatePage>) => void;
    apiMocks.aggregates.mockReturnValueOnce(
      new Promise((resolve) => {
        resolvePage = resolve;
      }),
    );
    const first = renderBindingsDialog();
    expect(screen.getByText('正在读取规则聚合')).toBeInTheDocument();
    resolvePage(makeAggregatePage([]));
    expect(await screen.findByText('没有规则聚合')).toBeInTheDocument();
    expect(screen.getByText('先在聚合页创建规则聚合，再回来绑定。')).toBeInTheDocument();
    first.unmount();

    apiMocks.aggregates.mockRejectedValueOnce(new ApiError({ message: '加载失败', status: 500 }));
    renderBindingsDialog();
    expect(await screen.findByText('规则聚合读取失败')).toBeInTheDocument();
    apiMocks.aggregates.mockResolvedValueOnce(makeAggregatePage([{ id: 1, name: '规则一' }]));
    await user.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByText('规则一')).toBeInTheDocument();
  });

  it('行展示名称/规则类型/状态/#id；选中初始自绑定；无变化禁用保存', async () => {
    apiMocks.aggregates.mockResolvedValue(
      makeAggregatePage([
        { id: 1, name: '代理规则聚合', ruleType: 'proxy', enabled: true },
        { id: 2, name: '净化聚合', ruleType: 'replace', enabled: false },
        { id: 3, name: '目录聚合', ruleType: 'tocrule', enabled: true },
      ]),
    );
    const { onOpenChange } = renderBindingsDialog({
      bindings: [binding(1, { name: '代理规则聚合' })],
    });
    const row1 = await screen.findByTestId('plugin-binding-checkbox-1');
    expect(row1).toHaveAttribute('data-state', 'checked');
    const list = screen.getByRole('list', { name: '规则聚合列表' });
    expect(within(list).getByText('代理规则聚合')).toBeInTheDocument();
    expect(within(list).getByText('代理规则')).toBeInTheDocument();
    expect(within(list).getByText('书源净化')).toBeInTheDocument();
    expect(within(list).getByText('书源目录')).toBeInTheDocument();
    expect(await screen.findByText('选中 1/100')).toBeInTheDocument();
    const save = screen.getByTestId('action-save-bindings');
    expect(save).toBeDisabled();
    expect(save).toHaveAttribute('title', '绑定未变化');
    const dialog = screen.getByTestId('dialog-plugin-bindings');
    expect(dialog).toHaveTextContent('仅列出规则聚合；每个聚合只能绑定一个插件，最多 100 个。');
    expect(dialog.textContent).not.toMatch(/已(启用|停用|禁用)/);
    expect(dialog.textContent).not.toContain('已选择');
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});

describe('绑定规则聚合对话框：状态与列表（2）', () => {
  it('搜索防抖回到第 1 页；翻页保留跨页选择', async () => {
    const user = userEvent.setup();
    apiMocks.aggregates.mockImplementation(async (params: { q?: string; page?: number }) => {
      if (params.q) return makeAggregatePage([]);
      if (params.page === 2) {
        return makeAggregatePage([{ id: 51, name: '第二页聚合' }], {
          page: 2,
          total: 120,
          totalPages: 3,
        });
      }
      return makeAggregatePage(
        [
          { id: 1, name: '第一页聚合' },
          { id: 2, name: '第一页另一个' },
        ],
        { page: 1, total: 120, totalPages: 3 },
      );
    });
    renderBindingsDialog();
    expect(await screen.findByText('第一页聚合')).toBeInTheDocument();
    await user.click(screen.getByTestId('plugin-binding-checkbox-1'));
    expect(await screen.findByText('选中 1/100')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '下一页' }));
    expect(await screen.findByText('第二页聚合')).toBeInTheDocument();
    await user.click(screen.getByTestId('plugin-binding-checkbox-51'));
    expect(await screen.findByText('选中 2/100')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '上一页' }));
    expect(await screen.findByText('第一页聚合')).toBeInTheDocument();
    expect(screen.getByTestId('plugin-binding-checkbox-1')).toHaveAttribute(
      'data-state',
      'checked',
    );
    expect(screen.getByText('选中 2/100')).toBeInTheDocument();

    await user.type(screen.getByRole('searchbox', { name: '搜索规则聚合' }), 'alpha');
    await waitFor(() =>
      expect(apiMocks.aggregates).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'rules', q: 'alpha', page: 1, pageSize: 50 }),
        expect.anything(),
      ),
    );
    expect(await screen.findByText('没有匹配的规则聚合')).toBeInTheDocument();
    expect(screen.getByText('选中 2/100')).toBeInTheDocument();
  });
});

describe('绑定规则聚合对话框：状态与列表（3）', () => {
  it('达到 100 上限：未选项禁用并提示，取消已选项后恢复', async () => {
    const user = userEvent.setup();
    const bindings = Array.from({ length: 100 }, (_, index) =>
      binding(index + 1, { name: `聚合 ${index + 1}` }),
    );
    apiMocks.aggregates.mockResolvedValue(
      makeAggregatePage([
        { id: 1, name: '聚合 1' },
        { id: 101, name: '新聚合' },
      ]),
    );
    renderBindingsDialog({ bindings });
    expect(await screen.findByText('选中 100/100')).toBeInTheDocument();
    expect(await screen.findByText('新聚合')).toBeInTheDocument();
    expect(screen.getByText('达到 100 个绑定上限；取消部分选择后再添加。')).toBeInTheDocument();
    expect(screen.getByTestId('plugin-binding-checkbox-101')).toBeDisabled();
    expect(screen.getByTestId('plugin-binding-checkbox-1')).toBeEnabled();
    await user.click(screen.getByTestId('plugin-binding-checkbox-1'));
    expect(await screen.findByText('选中 99/100')).toBeInTheDocument();
    expect(screen.queryByText('达到 100 个绑定上限；取消部分选择后再添加。')).toBeNull();
    expect(screen.getByTestId('plugin-binding-checkbox-101')).toBeEnabled();
    expect(screen.getByTestId('plugin-binding-checkbox-1')).toHaveAttribute(
      'data-state',
      'unchecked',
    );
  });
});

describe('绑定规则聚合对话框：保存流程', () => {
  it('未启用直接保存：升序去重请求体、成功 toast 与回调', async () => {
    const user = userEvent.setup();
    apiMocks.aggregates.mockResolvedValue(
      makeAggregatePage([
        { id: 1, name: '聚合 1' },
        { id: 2, name: '聚合 2' },
        { id: 3, name: '聚合 3' },
      ]),
    );
    const updated = makePluginDetail({
      enabled: false,
      boundCount: 3,
      bindings: [binding(1), binding(2), binding(3)],
    });
    apiMocks.updatePluginBindings.mockResolvedValueOnce(makePluginDetailResponse(updated));
    const { onOpenChange, onSaved, queryClient } = renderBindingsDialog({
      bindings: [binding(3), binding(1)],
    });
    await screen.findByText('聚合 2');
    expect(await screen.findByText('选中 2/100')).toBeInTheDocument();
    await user.click(screen.getByTestId('plugin-binding-checkbox-2'));
    await user.click(screen.getByTestId('action-save-bindings'));
    await waitFor(() => expect(apiMocks.updatePluginBindings).toHaveBeenCalledTimes(1));
    expect(apiMocks.updatePluginBindings).toHaveBeenCalledWith('demo-plugin', {
      aggregateIds: [1, 2, 3],
    });
    await waitFor(() => expect(toastMocks.success).toHaveBeenCalledWith('绑定保存成功'));
    expect(onSaved).toHaveBeenCalled();
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(queryClient.getQueryData(queryKeys.plugin('demo-plugin'))).toEqual({
      data: updated,
    });
  });
});

describe('绑定规则聚合对话框：保存流程（2）', () => {
  it('启用中保存先二次确认：取消初始焦点、保留选择；清空绑定有额外说明', async () => {
    const user = userEvent.setup();
    apiMocks.aggregates.mockResolvedValue(
      makeAggregatePage([
        { id: 1, name: '聚合 1' },
        { id: 2, name: '聚合 2' },
      ]),
    );
    const { onSaved } = renderBindingsDialog({
      enabled: true,
      bindings: [binding(1)],
    });
    await screen.findByText('聚合 2');
    expect(screen.getByTestId('dialog-plugin-bindings')).toHaveTextContent(
      '插件启用中，保存绑定会立即影响公开输出。',
    );
    await user.click(screen.getByTestId('plugin-binding-checkbox-2'));
    await user.click(screen.getByTestId('action-save-bindings'));
    let confirm = await screen.findByRole('alertdialog');
    expect(confirm).toHaveAccessibleName('保存绑定？');
    expect(confirm).toHaveTextContent('插件当前启用；保存后后续公开请求立即按新绑定转换。');
    expect(within(confirm).getByRole('button', { name: '取消' })).toHaveFocus();
    await user.click(within(confirm).getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(screen.getByTestId('plugin-binding-checkbox-2')).toHaveAttribute(
      'data-state',
      'checked',
    );
    expect(apiMocks.updatePluginBindings).not.toHaveBeenCalled();

    await user.click(screen.getByTestId('plugin-binding-checkbox-2'));
    await user.click(screen.getByTestId('plugin-binding-checkbox-1'));
    await user.click(screen.getByTestId('action-save-bindings'));
    confirm = await screen.findByRole('alertdialog');
    expect(confirm).toHaveTextContent('清空绑定后公开输出保持原文，插件保持启用。');
    apiMocks.updatePluginBindings.mockResolvedValueOnce(
      makePluginDetailResponse(makePluginDetail({ enabled: true, boundCount: 0, bindings: [] })),
    );
    await user.click(within(confirm).getByRole('button', { name: '保存绑定' }));
    await waitFor(() =>
      expect(apiMocks.updatePluginBindings).toHaveBeenCalledWith('demo-plugin', {
        aggregateIds: [],
      }),
    );
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(toastMocks.success).toHaveBeenCalledWith('绑定保存成功');
  });
});

describe('绑定规则聚合对话框：保存流程（3）', () => {
  it('409 冲突：关闭确认框、保留选择、顶部错误聚焦', async () => {
    const user = userEvent.setup();
    apiMocks.aggregates.mockResolvedValue(
      makeAggregatePage([
        { id: 1, name: '聚合 1' },
        { id: 2, name: '聚合 2' },
      ]),
    );
    apiMocks.updatePluginBindings.mockRejectedValue(
      new ApiError({
        message: '冲突',
        status: 409,
        code: 'plugin_aggregate_conflict',
      }),
    );
    renderBindingsDialog({ enabled: true, bindings: [binding(1)] });
    await screen.findByText('聚合 2');
    await user.click(screen.getByTestId('plugin-binding-checkbox-2'));
    await user.click(screen.getByTestId('action-save-bindings'));
    const confirm = await screen.findByRole('alertdialog');
    await user.click(within(confirm).getByRole('button', { name: '保存绑定' }));
    const error = await screen.findByTestId('plugin-bindings-error');
    expect(error).toHaveTextContent(
      '所选聚合中存在其他插件的绑定；每个聚合只能绑定一个插件，请调整后重试。',
    );
    expect(error).toHaveFocus();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getByTestId('plugin-binding-checkbox-2')).toHaveAttribute(
      'data-state',
      'checked',
    );
    expect(screen.getByText('选中 2/100')).toBeInTheDocument();
  });
});

describe('绑定规则聚合对话框：保存流程（4）', () => {
  it.each([
    [
      '422 字段错误',
      new ApiError({
        message: '校验失败',
        status: 422,
        code: 'validation_failed',
        fieldErrors: [{ path: 'body.aggregateIds', message: '数量超限' }],
      }),
      '绑定：数量超限',
    ],
    [
      '429 限流',
      new ApiError({ message: '频繁', status: 429, code: 'rate_limited', retryAfterSeconds: 4 }),
      '操作过于频繁，请 4 秒后重试',
    ],
    [
      '404 不存在',
      new ApiError({ message: '不存在', status: 404, code: 'plugin_not_found' }),
      '插件不存在，可能在其他页面删除',
    ],
  ])('保存错误映射：%s', async (_name, error, expected) => {
    const user = userEvent.setup();
    apiMocks.aggregates.mockResolvedValue(makeAggregatePage([{ id: 1, name: '聚合 1' }]));
    apiMocks.updatePluginBindings.mockRejectedValueOnce(error);
    const { onNotFound } = renderBindingsDialog();
    await screen.findByText('聚合 1');
    await user.click(screen.getByTestId('plugin-binding-checkbox-1'));
    await user.click(screen.getByTestId('action-save-bindings'));
    expect(await screen.findByText(expected)).toBeInTheDocument();
    if (expected.startsWith('插件不存在')) expect(onNotFound).toHaveBeenCalled();
  });
});

describe('绑定规则聚合对话框：保存流程（5）', () => {
  it('保存中禁用取消/关闭并显示保存中', async () => {
    const user = userEvent.setup();
    let resolveSave!: (value: unknown) => void;
    apiMocks.aggregates.mockResolvedValue(makeAggregatePage([{ id: 1, name: '聚合 1' }]));
    apiMocks.updatePluginBindings.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveSave = resolve;
      }),
    );
    const { onOpenChange } = renderBindingsDialog();
    await screen.findByText('聚合 1');
    await user.click(screen.getByTestId('plugin-binding-checkbox-1'));
    await user.click(screen.getByTestId('action-save-bindings'));
    await waitFor(() => expect(apiMocks.updatePluginBindings).toHaveBeenCalled());
    expect(screen.getByTestId('action-save-bindings')).toHaveTextContent('保存中');
    expect(screen.queryByRole('button', { name: '关闭' })).toBeNull();
    expect(screen.getByRole('button', { name: '取消' })).toBeDisabled();
    await user.keyboard('{Escape}');
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    resolveSave(
      makePluginDetailResponse(makePluginDetail({ boundCount: 1, bindings: [binding(1)] })),
    );
  });
});
