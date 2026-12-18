import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation } from 'react-router-dom';
import { renderWithProviders } from '@/test/utils';
import { ApiError } from '@/lib/errors';
import { formatBytes, formatDateTime } from '@/lib/format';
import { queryKeys } from '@/lib/query-keys';
import { PluginsSection } from './plugins-section';
import {
  makeAggregatePage,
  makePluginDetail,
  makePluginDetailResponse,
  makePluginList,
} from './plugin-fixtures';

const apiMocks = vi.hoisted(() => ({
  plugins: vi.fn(),
  plugin: vi.fn(),
  aggregates: vi.fn(),
  enablePlugin: vi.fn(),
  disablePlugin: vi.fn(),
  uninstallPlugin: vi.fn(),
  installPlugin: vi.fn(),
  updatePlugin: vi.fn(),
  updatePluginBindings: vi.fn(),
  testPlugin: vi.fn(),
  pluginOfficialExample: vi.fn(),
}));
const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  dismissAll: vi.fn(),
}));
vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({ toast: toastMocks }));
vi.mock('@/components/common/lazy-code-editor', () => ({
  LazyCodeEditor: (props: {
    value: string;
    diff?: string;
    language?: string;
    readOnly?: boolean;
    ariaLabel?: string;
    height?: unknown;
  }) => (
    <pre
      data-testid="mock-code-editor"
      data-language={props.language ?? ''}
      data-readonly={String(Boolean(props.readOnly))}
      data-diff={props.diff ?? ''}
      aria-label={props.ariaLabel}
    >
      {props.value}
    </pre>
  ),
}));

const ROUTE = '/settings?section=plugins&plugin=demo-plugin';

function LocationProbe() {
  const location = useLocation();
  return <span data-testid="location">{`${location.pathname}${location.search}`}</span>;
}

function renderSection(route = ROUTE) {
  return renderWithProviders(
    <>
      <PluginsSection />
      <LocationProbe />
    </>,
    { route },
  );
}

const AT = '2026-01-02T09:30:00.000Z';
const binding = {
  aggregateId: 1,
  name: '代理聚合',
  ruleType: 'proxy' as const,
  enabled: true,
};

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.plugins.mockResolvedValue(makePluginList([]));
  apiMocks.plugin.mockResolvedValue(makePluginDetailResponse(makePluginDetail()));
});

function makeRichDetail() {
  return makePluginDetail({
    id: 'demo-plugin',
    name: '示例插件',
    version: '1.2.3',
    description: '<b>纯文本描述</b>',
    source: 'export default function transform(input) { return "<script>alert(1)</script>"; }\n',
    sourceBytes: 2048,
    boundCount: 3,
    bindings: [
      { aggregateId: 1, name: '代理聚合', ruleType: 'proxy', enabled: true },
      { aggregateId: 2, name: '净化聚合', ruleType: 'replace', enabled: false },
      { aggregateId: 3, name: '目录聚合', ruleType: 'toc', enabled: true },
    ],
    updatedAt: '2026-01-05T01:02:00.000Z',
  });
}

function expectSourcePanel() {
  const source = screen.getByTestId('plugin-source-editor');
  expect(source.className).toContain('focus-within:outline-2');
  const editor = within(source).getByTestId('mock-code-editor');
  expect(editor).toHaveTextContent('<script>alert(1)</script>');
  expect(editor).toHaveAttribute('data-language', 'text');
  expect(editor).toHaveAttribute('data-readonly', 'true');
  expect(editor).toHaveAttribute('aria-label', '插件「示例插件」源码（只读）');
  expect(screen.getByTestId('panel-plugin-source')).toHaveTextContent(
    `index.mjs · ${formatBytes(2048)} · 只读`,
  );
  expect(source.querySelector('script')).toBeNull();
}

function expectBindingsPanel() {
  const bindings = screen.getByTestId('panel-plugin-bindings');
  expect(bindings).toHaveTextContent('3/100');
  expect(bindings).toHaveTextContent('代理聚合');
  expect(bindings).toHaveTextContent('代理规则');
  expect(bindings).toHaveTextContent('净化聚合');
  expect(bindings).toHaveTextContent('书源净化');
  expect(bindings).toHaveTextContent('目录聚合');
  expect(bindings).toHaveTextContent('书源目录');
  expect(bindings).toHaveTextContent('#1');
  expect(bindings.textContent).not.toMatch(/已(启用|停用|禁用)/);
  expect(screen.getByTestId('action-edit-bindings')).toHaveTextContent('编辑绑定');
}

describe('插件详情：概览、源码与状态', () => {
  it('加载中保留返回链接；成功后展示 manifest 全字段、描述与源码纯文本', async () => {
    let resolveDetail!: (value: ReturnType<typeof makePluginDetailResponse>) => void;
    apiMocks.plugin.mockReturnValue(
      new Promise((resolve) => {
        resolveDetail = resolve;
      }),
    );
    const detail = makeRichDetail();
    renderSection();
    expect(screen.getByTestId('section-plugins-detail')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '返回插件列表' })).toBeInTheDocument();
    expect(screen.getByText('正在读取插件详情')).toBeInTheDocument();

    resolveDetail(makePluginDetailResponse(detail));
    expect(await screen.findByRole('heading', { level: 2, name: '示例插件' })).toBeInTheDocument();
    const overview = screen.getByTestId('panel-plugin-detail');
    expect(overview).toHaveTextContent('demo-plugin');
    expect(overview).toHaveTextContent('v1.2.3');
    expect(overview).toHaveTextContent('规则输出转换（rules.output.transform）');
    expect(overview).toHaveTextContent('接口版本');
    expect(overview).toHaveTextContent('index.mjs');
    expect(overview).toHaveTextContent(formatBytes(2048));
    expect(overview).toHaveTextContent(formatDateTime(detail.createdAt));
    expect(overview).toHaveTextContent(formatDateTime(detail.updatedAt));
    expect(overview).toHaveTextContent('<b>纯文本描述</b>');
    expect(overview.querySelector('b')).toBeNull();
    expect(screen.queryByTestId('plugin-official-example-note')).toBeNull();
    expect(screen.getByTestId('plugin-status-demo-plugin')).toHaveTextContent('停用');
    expectSourcePanel();
    expectBindingsPanel();
  });
});

describe('插件详情：概览、源码与状态（2）', () => {
  it('404 显示插件不存在且停留在详情路由；返回列表移除 plugin', async () => {
    const user = userEvent.setup();
    apiMocks.plugin.mockRejectedValue(
      new ApiError({ message: '插件不存在', status: 404, code: 'plugin_not_found' }),
    );
    renderSection('/settings?section=plugins&plugin=missing');
    const notFound = await screen.findByTestId('plugin-not-found');
    expect(notFound).toHaveTextContent('插件不存在');
    expect(notFound).toHaveTextContent('插件可能在其他页面删除；请返回列表查看。');
    expect(screen.getByTestId('location')).toHaveTextContent(
      '/settings?section=plugins&plugin=missing',
    );
    await user.click(screen.getByRole('link', { name: '返回插件列表' }));
    expect(await screen.findByTestId('plugin-empty-state')).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent('/settings?section=plugins');
  });

  it('500 显示详情读取失败并可重试；有缓存时刷新失败显示 InlineError', async () => {
    const user = userEvent.setup();
    apiMocks.plugin.mockRejectedValueOnce(new ApiError({ message: '服务异常', status: 500 }));
    const { queryClient } = renderSection();
    expect(await screen.findByText('插件详情读取失败')).toBeInTheDocument();
    apiMocks.plugin.mockResolvedValueOnce(
      makePluginDetailResponse(makePluginDetail({ name: '恢复详情' })),
    );
    await user.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByRole('heading', { level: 2, name: '恢复详情' })).toBeInTheDocument();

    apiMocks.plugin.mockRejectedValueOnce(new ApiError({ message: '刷新异常', status: 500 }));
    await queryClient.invalidateQueries({ queryKey: queryKeys.plugin('demo-plugin') });
    expect(await screen.findByText('插件详情刷新失败，显示上次数据')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: '恢复详情' })).toBeInTheDocument();
  });
});

describe('插件详情：概览、源码与状态（3）', () => {
  it('自动停用横幅与最近错误只展示安全中文类别与时间；无绑定禁用原因可见', async () => {
    apiMocks.plugin.mockResolvedValue(
      makePluginDetailResponse(
        makePluginDetail({
          enabled: false,
          autoDisabled: true,
          boundCount: 0,
          lastError: { category: 'timeout', at: AT },
        }),
      ),
    );
    renderSection();
    const banner = await screen.findByTestId('plugin-auto-disabled-banner');
    expect(banner).toHaveTextContent('自动停用');
    expect(banner).toHaveTextContent(
      `连续失败后自动停用，公开输出保持原文。最近错误：执行超时（${formatDateTime(AT)}）。`,
    );
    expect(banner).toHaveTextContent('检查源码并试运行后重新启用。');
    expect(screen.queryByTestId('plugin-last-error')).toBeNull();
    const enable = screen.getByTestId('action-enable-plugin');
    expect(enable).toHaveTextContent('重新启用');
    expect(enable).toBeDisabled();
    expect(enable).toHaveAttribute('title', '先绑定至少一个规则聚合再启用');
    expect(
      screen.getByText('先绑定至少一个规则聚合，再启用；未启用时公开输出保持原文。'),
    ).toBeInTheDocument();
    const text = screen.getByTestId('section-plugins-detail').textContent ?? '';
    expect(text).not.toContain('timeout');
    expect(text).not.toContain('失败次数');
    expect(text).not.toContain('10 分钟');
    expect(text).not.toContain('60 秒');
    expect(text).not.toContain('限频');
    expect(text).not.toMatch(/已(启用|停用|禁用)/);
  });
});

describe('插件详情：概览、源码与状态（4）', () => {
  it('人工停用保留最近错误；启用但 0 绑定显示无公开效果提示', async () => {
    apiMocks.plugin.mockResolvedValue(
      makePluginDetailResponse(
        makePluginDetail({
          enabled: false,
          autoDisabled: false,
          boundCount: 0,
          lastError: { category: 'crash', at: AT },
        }),
      ),
    );
    const first = renderSection();
    expect(await screen.findByTestId('plugin-last-error')).toHaveTextContent(
      `最近错误：执行崩溃 · ${formatDateTime(AT)}`,
    );
    expect(screen.queryByTestId('plugin-auto-disabled-banner')).toBeNull();
    expect(screen.getByTestId('action-enable-plugin')).toHaveTextContent('启用');
    first.unmount();

    apiMocks.plugin.mockResolvedValue(
      makePluginDetailResponse(
        makePluginDetail({ enabled: true, autoDisabled: false, boundCount: 0 }),
      ),
    );
    renderSection();
    expect(await screen.findByText('启用但没有绑定，公开输出保持原文。')).toBeInTheDocument();
    expect(screen.getByTestId('action-disable-plugin')).toBeInTheDocument();
    expect(screen.queryByTestId('action-enable-plugin')).toBeNull();
  });

  it('官方示例详情展示纯文本代理规则范围说明', async () => {
    apiMocks.plugin.mockResolvedValue(
      makePluginDetailResponse(
        makePluginDetail({ id: 'rules-append-example', name: '规则追加示例' }),
      ),
    );
    renderSection('/settings?section=plugins&plugin=rules-append-example');
    const note = await screen.findByTestId('plugin-official-example-note');
    expect(note).toHaveTextContent(
      '仅纯文本代理规则（proxy-list + text/plain）追加两条示例规则；YAML、sing-box、AdGuard、Legado 原样返回。',
    );
  });
});

describe('插件详情：概览、源码与状态（5）', () => {
  it('未绑定规则聚合显示空态与绑定聚合按钮', async () => {
    apiMocks.plugin.mockResolvedValue(
      makePluginDetailResponse(makePluginDetail({ boundCount: 0, bindings: [] })),
    );
    renderSection();
    expect(await screen.findByTestId('plugin-bindings-empty')).toHaveTextContent('未绑定规则聚合');
    expect(screen.getByTestId('plugin-bindings-empty')).toHaveTextContent(
      '绑定规则聚合并启用后，公开输出按插件转换。',
    );
    expect(screen.getByTestId('action-edit-bindings')).toHaveTextContent('绑定聚合');
    expect(screen.getByTestId('panel-plugin-bindings')).toHaveTextContent('0/100');
  });
});

describe('插件详情：启停、重新启用与卸载确认', () => {
  it('启用需勾选风险，确认后发送 acknowledgeRisk 并更新详情缓存', async () => {
    const user = userEvent.setup();
    apiMocks.plugin.mockResolvedValue(
      makePluginDetailResponse(
        makePluginDetail({ enabled: false, boundCount: 1, bindings: [binding] }),
      ),
    );
    apiMocks.enablePlugin.mockResolvedValue(
      makePluginDetailResponse(
        makePluginDetail({ enabled: true, boundCount: 1, bindings: [binding] }),
      ),
    );
    const { queryClient } = renderSection();
    await screen.findByTestId('plugin-status-demo-plugin');
    await user.click(screen.getByTestId('action-enable-plugin'));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveAccessibleName('启用插件？');
    expect(dialog).toHaveTextContent(
      '插件「示例插件」启用后，绑定规则聚合的公开输出按插件转换。插件运行第三方代码，请只启用可信来源。',
    );
    const cancel = within(dialog).getByRole('button', { name: '取消' });
    expect(cancel).toHaveFocus();
    const confirm = within(dialog).getByRole('button', { name: '启用' });
    expect(confirm).toBeDisabled();
    await user.click(within(dialog).getByRole('checkbox'));
    await waitFor(() => expect(confirm).toBeEnabled());
    await user.click(confirm);
    await waitFor(() =>
      expect(apiMocks.enablePlugin).toHaveBeenCalledWith('demo-plugin', {
        acknowledgeRisk: true,
      }),
    );
    await waitFor(() => expect(toastMocks.success).toHaveBeenCalledWith('启用成功'));
    await waitFor(() =>
      expect(screen.getByTestId('plugin-status-demo-plugin')).toHaveTextContent('启用'),
    );
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(
      queryClient.getQueryData<ReturnType<typeof makePluginDetailResponse>>(
        queryKeys.plugin('demo-plugin'),
      )?.data.enabled,
    ).toBe(true);
  });
});

describe('插件详情：启停、重新启用与卸载确认（2）', () => {
  it('启用并发 409 无绑定：错误显示在确认框内', async () => {
    const user = userEvent.setup();
    apiMocks.plugin.mockResolvedValue(
      makePluginDetailResponse(
        makePluginDetail({ enabled: false, boundCount: 1, bindings: [binding] }),
      ),
    );
    apiMocks.enablePlugin.mockRejectedValue(
      new ApiError({ message: '无绑定', status: 409, code: 'plugin_no_bindings' }),
    );
    renderSection();
    await screen.findByTestId('plugin-status-demo-plugin');
    await user.click(screen.getByTestId('action-enable-plugin'));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('checkbox'));
    await user.click(within(dialog).getByRole('button', { name: '启用' }));
    expect(await within(dialog).findByText('先绑定至少一个规则聚合再启用')).toBeInTheDocument();
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(toastMocks.success).not.toHaveBeenCalled();
  });
});

describe('插件详情：启停、重新启用与卸载确认（3）', () => {
  it('重新启用文案不同，成功后清零横幅与最近错误', async () => {
    const user = userEvent.setup();
    const autoDetail = makePluginDetail({
      enabled: false,
      autoDisabled: true,
      boundCount: 1,
      bindings: [binding],
      lastError: { category: 'timeout', at: AT },
    });
    apiMocks.plugin.mockResolvedValue(makePluginDetailResponse(autoDetail));
    apiMocks.enablePlugin.mockResolvedValue(
      makePluginDetailResponse(
        makePluginDetail({
          enabled: true,
          autoDisabled: false,
          boundCount: 1,
          bindings: [binding],
          lastError: null,
        }),
      ),
    );
    renderSection();
    expect(await screen.findByTestId('plugin-auto-disabled-banner')).toBeInTheDocument();
    const enable = screen.getByTestId('action-enable-plugin');
    expect(enable).toHaveTextContent('重新启用');
    await user.click(enable);
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveAccessibleName('重新启用插件？');
    expect(dialog).toHaveTextContent(
      '插件「示例插件」处于自动停用；重新启用会清零失败状态与最近错误，公开输出恢复按插件转换。请先确认源码可信。',
    );
    expect(dialog).toHaveTextContent('我知晓风险，重新启用');
    const confirm = within(dialog).getByRole('button', { name: '重新启用' });
    expect(confirm).toBeDisabled();
    await user.click(within(dialog).getByRole('checkbox'));
    await user.click(confirm);
    await waitFor(() => expect(apiMocks.enablePlugin).toHaveBeenCalled());
    await waitFor(() => expect(toastMocks.success).toHaveBeenCalledWith('启用成功'));
    await waitFor(() =>
      expect(screen.getByTestId('plugin-status-demo-plugin')).toHaveTextContent('启用'),
    );
    expect(screen.queryByTestId('plugin-auto-disabled-banner')).toBeNull();
    expect(screen.queryByTestId('plugin-last-error')).toBeNull();
  });
});

describe('插件详情：启停、重新启用与卸载确认（4）', () => {
  it('停用确认无需风险勾选，成功后状态变停用', async () => {
    const user = userEvent.setup();
    apiMocks.plugin.mockResolvedValue(
      makePluginDetailResponse(
        makePluginDetail({ enabled: true, boundCount: 1, bindings: [binding] }),
      ),
    );
    apiMocks.disablePlugin.mockResolvedValue(
      makePluginDetailResponse(
        makePluginDetail({
          enabled: false,
          boundCount: 1,
          bindings: [binding],
          lastError: { category: 'runner_error', at: AT },
        }),
      ),
    );
    renderSection();
    await screen.findByTestId('plugin-status-demo-plugin');
    await user.click(screen.getByTestId('action-disable-plugin'));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveAccessibleName('停用插件？');
    expect(dialog).toHaveTextContent(
      '插件「示例插件」停用后，公开请求立即回退原文；绑定与最近错误保留。',
    );
    expect(within(dialog).queryByRole('checkbox')).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: '停用' }));
    await waitFor(() => expect(apiMocks.disablePlugin).toHaveBeenCalledWith('demo-plugin'));
    await waitFor(() => expect(toastMocks.success).toHaveBeenCalledWith('停用成功'));
    await waitFor(() =>
      expect(screen.getByTestId('plugin-status-demo-plugin')).toHaveTextContent('停用'),
    );
    expect(await screen.findByTestId('plugin-last-error')).toHaveTextContent(
      `最近错误：运行器异常 · ${formatDateTime(AT)}`,
    );
  });
});

describe('插件详情：启停、重新启用与卸载确认（5）', () => {
  it('卸载危险确认显示精确绑定数、取消为初始焦点；成功后 replace 回列表并聚焦标题', async () => {
    const user = userEvent.setup();
    const detail = makePluginDetail({
      enabled: false,
      boundCount: 2,
      bindings: [binding, { aggregateId: 2, name: '净化聚合', ruleType: 'replace', enabled: true }],
    });
    apiMocks.plugin.mockResolvedValue(makePluginDetailResponse(detail));
    apiMocks.uninstallPlugin.mockResolvedValue(undefined);
    const { queryClient } = renderSection();
    await screen.findByTestId('plugin-status-demo-plugin');
    await user.click(screen.getByTestId('action-uninstall-plugin'));
    let dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveAccessibleName('卸载插件？');
    expect(dialog).toHaveTextContent(
      '删除插件「示例插件」和全部 2 个聚合绑定，无法恢复；绑定聚合的公开输出恢复原文。',
    );
    expect(within(dialog).getByRole('button', { name: '取消' })).toHaveFocus();
    await user.click(within(dialog).getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(apiMocks.uninstallPlugin).not.toHaveBeenCalled();

    await user.click(screen.getByTestId('action-uninstall-plugin'));
    dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: '卸载插件' }));
    await waitFor(() => expect(apiMocks.uninstallPlugin).toHaveBeenCalledWith('demo-plugin'));
    await waitFor(() => expect(toastMocks.success).toHaveBeenCalledWith('卸载成功'));
    expect(await screen.findByTestId('section-plugins')).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent('/settings?section=plugins');
    await waitFor(() =>
      expect(queryClient.getQueryData(queryKeys.plugin('demo-plugin'))).toBeUndefined(),
    );
    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 2, name: '插件' })).toHaveFocus(),
    );
  });

  it('0 绑定时卸载说明不含绑定数量', async () => {
    const user = userEvent.setup();
    renderSection();
    await screen.findByTestId('plugin-status-demo-plugin');
    await user.click(screen.getByTestId('action-uninstall-plugin'));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('删除插件「示例插件」，无法恢复。');
    expect(dialog.textContent).not.toContain('聚合绑定');
  });
});

describe('插件详情：绑定保存回写', () => {
  it('保存绑定成功更新详情、显示新绑定数并聚焦编辑按钮', async () => {
    const user = userEvent.setup();
    const detail = makePluginDetail({ enabled: false, boundCount: 1, bindings: [binding] });
    apiMocks.plugin.mockResolvedValue(makePluginDetailResponse(detail));
    apiMocks.aggregates.mockResolvedValue(
      makeAggregatePage([
        { id: 1, name: '聚合 1' },
        { id: 2, name: '聚合 2' },
      ]),
    );
    const updated = makePluginDetail({
      enabled: false,
      boundCount: 2,
      bindings: [binding, { aggregateId: 2, name: '聚合 2', ruleType: 'replace', enabled: true }],
    });
    apiMocks.updatePluginBindings.mockResolvedValue(makePluginDetailResponse(updated));
    const { queryClient } = renderSection();
    await screen.findByTestId('plugin-status-demo-plugin');
    await user.click(screen.getByTestId('action-edit-bindings'));
    await screen.findByText('聚合 2');
    await user.click(screen.getByTestId('plugin-binding-checkbox-2'));
    await user.click(screen.getByTestId('action-save-bindings'));
    await waitFor(() =>
      expect(apiMocks.updatePluginBindings).toHaveBeenCalledWith('demo-plugin', {
        aggregateIds: [1, 2],
      }),
    );
    await waitFor(() => expect(toastMocks.success).toHaveBeenCalledWith('绑定保存成功'));
    await waitFor(() =>
      expect(screen.getByTestId('panel-plugin-bindings')).toHaveTextContent('2/100'),
    );
    await waitFor(() => expect(screen.getByTestId('action-edit-bindings')).toHaveFocus());
    expect(queryClient.getQueryData(queryKeys.plugin('demo-plugin'))).toEqual({ data: updated });
  });
});
