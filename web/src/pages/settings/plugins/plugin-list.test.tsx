import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation } from 'react-router-dom';
import { renderWithProviders } from '@/test/utils';
import { ApiError } from '@/lib/errors';
import { formatDateTime } from '@/lib/format';
import { queryKeys } from '@/lib/query-keys';
import { PluginList, type PluginListFocus } from './plugin-list';
import { makePluginList, makePluginSummary } from './plugin-fixtures';

const apiMocks = vi.hoisted(() => ({ plugins: vi.fn() }));
vi.mock('@/lib/api', () => ({ api: apiMocks }));

function LocationProbe() {
  const location = useLocation();
  return <span data-testid="location">{`${location.pathname}${location.search}`}</span>;
}

function renderList(
  options: {
    pendingFocus?: PluginListFocus;
    onFocusHandled?: () => void;
    onDetailClick?: (id: string) => void;
  } = {},
) {
  const onInstall = vi.fn();
  const onInstallOfficial = vi.fn();
  const onFocusHandled = options.onFocusHandled ?? vi.fn();
  const view = renderWithProviders(
    <>
      <PluginList
        onInstall={onInstall}
        onInstallOfficial={onInstallOfficial}
        onDetailClick={options.onDetailClick}
        pendingFocus={options.pendingFocus ?? null}
        onFocusHandled={onFocusHandled}
      />
      <LocationProbe />
    </>,
    { route: '/settings?section=plugins' },
  );
  return { ...view, onInstall, onInstallOfficial, onFocusHandled };
}

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.plugins.mockResolvedValue(makePluginList([]));
});

describe('插件列表', () => {
  it('加载中显示骨架与 —/20；空态无按钮且提供官方示例范围说明', async () => {
    let resolveList!: (value: ReturnType<typeof makePluginList>) => void;
    apiMocks.plugins.mockReturnValue(
      new Promise((resolve) => {
        resolveList = resolve;
      }),
    );
    renderList();
    expect(screen.getByText('正在读取插件')).toBeInTheDocument();
    expect(screen.getByTestId('panel-plugins')).toHaveTextContent('—/20');
    expect(screen.getByTestId('action-install-plugin')).toBeEnabled();
    expect(screen.getByTestId('action-install-official-example')).toBeEnabled();
    resolveList(makePluginList([]));
    const empty = await screen.findByTestId('plugin-empty-state');
    expect(empty).toHaveTextContent('没有插件');
    expect(within(empty).queryByRole('button')).toBeNull();
    expect(screen.getByTestId('panel-plugins')).toHaveTextContent('0/20');
    const panelText = screen.getByTestId('panel-plugins').textContent ?? '';
    expect(panelText).toContain('纯文本代理规则（proxy-list + text/plain）');
    expect(panelText).toContain('YAML、sing-box、AdGuard、Legado 原样返回');
    expect(panelText).toContain('每个规则聚合最多绑定一个插件');
  });

  it('读取失败显示错误与重试；有缓存刷新失败用 InlineError 保留列表', async () => {
    const user = userEvent.setup();
    apiMocks.plugins.mockRejectedValueOnce(new ApiError({ message: '服务不可用', status: 500 }));
    const { queryClient } = renderList();
    expect(await screen.findByText('插件读取失败')).toBeInTheDocument();
    apiMocks.plugins.mockResolvedValueOnce(makePluginList([makePluginSummary()]));
    await user.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByTestId('plugin-list')).toBeInTheDocument();

    apiMocks.plugins.mockRejectedValueOnce(new ApiError({ message: '刷新失败', status: 500 }));
    await queryClient.invalidateQueries({ queryKey: queryKeys.pluginsList });
    expect(await screen.findByText('插件列表刷新失败，显示上次数据')).toBeInTheDocument();
    expect(screen.getByTestId('plugin-list')).toBeInTheDocument();
    expect(screen.getByTestId('plugin-row-demo-plugin')).toBeInTheDocument();
  });
});

describe('插件列表（2）', () => {
  it('行字段完整展示，状态不靠颜色且不暴露原始枚举/实现细节', async () => {
    const at = '2026-01-03T04:05:00.000Z';
    apiMocks.plugins.mockResolvedValue(
      makePluginList([
        makePluginSummary({
          id: 'auto-one',
          name: '自动停用插件',
          version: '2.0.0',
          enabled: false,
          autoDisabled: true,
          boundCount: 2,
          lastError: { category: 'timeout', at },
        }),
        makePluginSummary({
          id: 'zero-effect',
          name: '无绑定启用',
          enabled: true,
          boundCount: 0,
        }),
      ]),
    );
    renderList();
    const list = await screen.findByTestId('plugin-list');
    const autoRow = within(screen.getByTestId('plugin-row-auto-one'));
    expect(autoRow.getByText('自动停用插件')).toBeInTheDocument();
    expect(autoRow.getByText('自动停用')).toBeInTheDocument();
    expect(autoRow.getByText('auto-one')).toBeInTheDocument();
    expect(autoRow.getByText('v2.0.0')).toBeInTheDocument();
    expect(autoRow.getByText('规则输出转换')).toHaveAttribute('title', 'rules.output.transform');
    expect(autoRow.getByText(`${'执行超时'} · ${formatDateTime(at)}`)).toBeInTheDocument();
    expect(autoRow.getByText('2')).toBeInTheDocument();
    expect(autoRow.getByTestId('plugin-detail-link-auto-one')).toHaveAttribute(
      'aria-label',
      '查看插件「自动停用插件」详情',
    );
    const zeroRow = within(screen.getByTestId('plugin-row-zero-effect'));
    expect(zeroRow.getByText('启用')).toBeInTheDocument();
    expect(zeroRow.getByText('0 · 无公开效果')).toBeInTheDocument();
    const text = list.textContent ?? '';
    expect(text).not.toMatch(/已(启用|停用|禁用)/);
    expect(text).not.toContain('timeout');
    expect(text).not.toContain('失败次数');
    expect(text).not.toContain('10 分钟');
    expect(text).not.toContain('60 秒');
    expect(text).not.toContain('限频');
    expect(within(list).getAllByRole('link')).toHaveLength(2);
  });
});

describe('插件列表（3）', () => {
  it('达到 20 个上限禁用两个安装按钮并显示提示', async () => {
    const items = Array.from({ length: 20 }, (_, index) =>
      makePluginSummary({ id: `plugin-${index}`, name: `插件 ${index}` }),
    );
    apiMocks.plugins.mockResolvedValue(makePluginList(items));
    renderList();
    expect(await screen.findByTestId('plugin-list')).toBeInTheDocument();
    expect(screen.getByTestId('panel-plugins')).toHaveTextContent('20/20');
    expect(screen.getByTestId('action-install-plugin')).toBeDisabled();
    expect(screen.getByTestId('action-install-official-example')).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent('达到 20 个插件上限');
  });

  it('详情链接写入 plugin 参数并通知点击', async () => {
    const user = userEvent.setup();
    const onDetailClick = vi.fn();
    apiMocks.plugins.mockResolvedValue(
      makePluginList([makePluginSummary({ id: 'demo-plugin', name: '示例' })]),
    );
    renderList({ onDetailClick });
    await user.click(await screen.findByTestId('plugin-detail-link-demo-plugin'));
    expect(screen.getByTestId('location')).toHaveTextContent(
      '/settings?section=plugins&plugin=demo-plugin',
    );
    expect(onDetailClick).toHaveBeenCalledWith('demo-plugin');
  });
});

describe('插件列表（4）', () => {
  it('返回列表聚焦对应详情链接，链接缺失时回退聚焦列表标题', async () => {
    apiMocks.plugins.mockResolvedValue(
      makePluginList([makePluginSummary({ id: 'demo-plugin', name: '示例' })]),
    );
    const onFocusHandled = vi.fn();
    const first = renderList({
      pendingFocus: { kind: 'link', id: 'demo-plugin' },
      onFocusHandled,
    });
    await waitFor(() => expect(screen.getByTestId('plugin-detail-link-demo-plugin')).toHaveFocus());
    expect(onFocusHandled).toHaveBeenCalled();
    first.unmount();

    const onMissingHandled = vi.fn();
    const second = renderList({
      pendingFocus: { kind: 'link', id: 'missing' },
      onFocusHandled: onMissingHandled,
    });
    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 2, name: '插件' })).toHaveFocus(),
    );
    second.unmount();

    const onTitleHandled = vi.fn();
    renderList({ pendingFocus: { kind: 'title' }, onFocusHandled: onTitleHandled });
    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 2, name: '插件' })).toHaveFocus(),
    );
    expect(onTitleHandled).toHaveBeenCalled();
  });

  it('点击安装按钮触发分区操作回调', async () => {
    const user = userEvent.setup();
    const { onInstall, onInstallOfficial } = renderList();
    await user.click(await screen.findByTestId('action-install-plugin'));
    await user.click(screen.getByTestId('action-install-official-example'));
    expect(onInstall).toHaveBeenCalledTimes(1);
    expect(onInstallOfficial).toHaveBeenCalledTimes(1);
  });
});
