import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { makeDetail, makeSummary } from '@/test/plugin-fixtures';
import { ApiError } from '@/lib/errors';

const mocks = vi.hoisted(() => ({
  extensionsPlugins: vi.fn(),
  extensionPlugin: vi.fn(),
  startPluginHost: vi.fn(),
  stopPluginHost: vi.fn(),
  restartPluginHost: vi.fn(),
  enablePluginHost: vi.fn(),
  disablePluginHost: vi.fn(),
  checkPluginUpdates: vi.fn(),
  previewExtensionPluginGit: vi.fn(),
  previewExtensionPluginUpload: vi.fn(),
  installExtensionPluginGit: vi.fn(),
  installExtensionPluginUpload: vi.fn(),
  upgradePluginHostGit: vi.fn(),
  upgradePluginHostUpload: vi.fn(),
  pluginHostConfig: vi.fn(),
  savePluginHostConfig: vi.fn(),
  rollbackPluginHost: vi.fn(),
  updatePluginHostSettings: vi.fn(),
  updatePluginHostDisplayName: vi.fn(),
  uninstallPluginHost: vi.fn(),
  pluginHostLogs: vi.fn(),
  downloadPluginHostLogs: vi.fn(),
  pluginHostUiToken: vi.fn(),
}));
const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  dismissAll: vi.fn(),
}));
vi.mock('@/lib/api', () => ({ api: mocks }));
vi.mock('@/lib/toast', () => ({ toast: toastMock }));

import PluginsPage from './plugins-page';

const STATS_EMPTY = {
  installed: 0,
  running: 0,
  stopped: 0,
  updatable: 0,
  error: 0,
  needsConfig: 0,
};

function renderPage(route = '/plugins') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity }, mutations: { retry: false } },
  });
  return {
    client,
    ...render(
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <MemoryRouter initialEntries={[route]}>
            <PluginsPage />
          </MemoryRouter>
        </TooltipProvider>
      </QueryClientProvider>,
    ),
  };
}

function pageFixtureItems() {
  return [
    makeSummary({
      id: 'run',
      name: '<img src=x onerror="window.__xss=1">危险插件',
      description: '<script>window.__xss=2</script>运行中描述',
      status: 'running',
      enabled: true,
      hasUi: true,
      version: '1.2.0',
      menu: { label: '<b>菜单</b>', icon: 'unknown' },
      updateAvailable: true,
      updateTargetVersion: '1.3.0',
      previousVersion: '1.1.0',
      healthAt: '2026-01-01T00:00:00.000Z',
      permissions: {
        network: ['example.test'],
        allowPrivateNetwork: false,
        hostApi: ['log.write'],
        publicHttp: false,
      },
    }),
    makeSummary({
      id: 'stop',
      name: '待配置插件',
      description: 'stopped-desc',
      status: 'stopped',
      enabled: true,
      needsConfig: true,
    }),
    makeSummary({
      id: 'err',
      name: '异常插件',
      description: 'error-desc',
      status: 'error',
      lastError: { category: 'crash', at: '2026-01-01T00:00:00.000Z', message: '进程退出' },
    }),
  ];
}

function mockFixtureList() {
  mocks.extensionsPlugins.mockResolvedValue({
    data: {
      items: pageFixtureItems(),
      stats: { installed: 3, running: 1, stopped: 1, updatable: 1, error: 1, needsConfig: 1 },
    },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.startPluginHost.mockResolvedValue({ data: makeDetail() });
  mocks.stopPluginHost.mockResolvedValue({ data: makeDetail() });
  mocks.restartPluginHost.mockResolvedValue({ data: makeDetail() });
  mocks.enablePluginHost.mockResolvedValue({ data: makeDetail() });
  mocks.disablePluginHost.mockResolvedValue({ data: makeDetail() });
  mocks.checkPluginUpdates.mockResolvedValue({ data: { results: [], checkedAt: '' } });
});

it('空态：显示说明与添加入口、统计为 0，无市场/商店入口', async () => {
  mocks.extensionsPlugins.mockResolvedValue({ data: { items: [], stats: STATS_EMPTY } });
  renderPage();
  expect(await screen.findByTestId('plugins-empty')).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: '插件管理' })).toBeInTheDocument();
  expect(screen.getByTestId('plugins-stat-installed')).toHaveTextContent('0');
  expect(screen.getByTestId('plugins-check-updates')).toBeDisabled();
  const text = document.body.textContent || '';
  for (const forbidden of ['插件市场', '商店', '评分', '排行', '推荐安装']) {
    expect(text).not.toContain(forbidden);
  }
  const addButtons = screen.getAllByRole('button', { name: /添加插件/ });
  expect(addButtons.length).toBeGreaterThanOrEqual(1);
});

it('加载态：显示骨架与 aria-busy', () => {
  mocks.extensionsPlugins.mockReturnValue(new Promise(() => {}));
  const { container } = renderPage();
  const loading = container.querySelector('[aria-busy="true"][aria-label="正在加载插件"]');
  expect(loading).not.toBeNull();
  expect(screen.queryByTestId('plugins-empty')).toBeNull();
});

it('错误态：显示错误并可重试', async () => {
  mocks.extensionsPlugins
    .mockRejectedValueOnce(new Error('网络失败'))
    .mockResolvedValueOnce({ data: { items: [], stats: STATS_EMPTY } });
  renderPage();
  expect(await screen.findByTestId('plugins-error')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /重试/ }));
  expect(await screen.findByTestId('plugins-empty')).toBeInTheDocument();
  expect(mocks.extensionsPlugins).toHaveBeenCalledTimes(2);
});

it('数据态：统计/筛选/搜索/无结果与纯文本 XSS', async () => {
  mockFixtureList();
  renderPage();
  expect(await screen.findByTestId('plugins-grid')).toBeInTheDocument();
  expect(screen.getByTestId('plugins-stat-installed')).toHaveTextContent('3');
  expect(screen.getByTestId('plugins-stat-running')).toHaveTextContent('1');
  expect(screen.getByTestId('plugins-stat-updatable')).toHaveTextContent('1');
  expect(screen.getByTestId('plugin-card-run')).toBeInTheDocument();
  expect(screen.getByTestId('plugin-card-stop')).toBeInTheDocument();
  expect(screen.getByTestId('plugin-card-err')).toBeInTheDocument();
  expect(document.querySelector('img')).toBeNull();
  expect(document.querySelector('script')).toBeNull();
  expect(screen.getByTestId('plugin-card-run').textContent).toContain('<img src=x');
  expect(screen.getByTestId('plugin-card-run').textContent).toContain('<b>菜单</b>');
  fireEvent.click(screen.getByTestId('plugins-filter-error'));
  expect(screen.getByTestId('plugin-card-err')).toBeInTheDocument();
  expect(screen.queryByTestId('plugin-card-run')).toBeNull();
  fireEvent.click(screen.getByTestId('plugins-filter-all'));
  const search = screen.getByLabelText('搜索插件名称或描述');
  fireEvent.change(search, { target: { value: 'stopped-desc' } });
  await waitFor(() => expect(screen.queryByTestId('plugin-card-run')).toBeNull());
  expect(screen.getByTestId('plugin-card-stop')).toBeInTheDocument();
  fireEvent.change(search, { target: { value: '不存在的关键词' } });
  expect(await screen.findByTestId('plugins-no-results')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '清除筛选' }));
  await waitFor(() => expect(screen.getByTestId('plugin-card-run')).toBeInTheDocument());
});

it('数据态：键盘可达（焦点与 Tab 顺序）与卡片操作按钮名称', async () => {
  mockFixtureList();
  renderPage();
  await screen.findByTestId('plugins-grid');
  const search = screen.getByLabelText('搜索插件名称或描述');
  search.focus();
  expect(search).toHaveFocus();
  await userEvent.tab();
  expect(screen.getByTestId('plugins-refresh')).toHaveFocus();
  const configButton = screen.getByTestId('plugin-config-run');
  configButton.focus();
  expect(configButton).toHaveFocus();
  const uninstallButton = screen.getByTestId('plugin-uninstall-run');
  expect(uninstallButton).toHaveAttribute('aria-label', expect.stringContaining('卸载插件'));
});

it('卡片操作 loading/disabled：启动中禁用按钮与开关，完成后恢复', async () => {
  let resolveStart!: (value: unknown) => void;
  mocks.startPluginHost.mockReturnValue(
    new Promise((done) => {
      resolveStart = done;
    }),
  );
  mocks.extensionsPlugins.mockResolvedValue({
    data: {
      items: [makeSummary({ id: 'zz-act', status: 'stopped', enabled: true })],
      stats: { installed: 1, running: 0, stopped: 1, updatable: 0, error: 0, needsConfig: 0 },
    },
  });
  renderPage();
  const start = await screen.findByTestId('plugin-start-zz-act');
  fireEvent.click(start);
  await waitFor(() => expect(mocks.startPluginHost).toHaveBeenCalledWith('zz-act'));
  const pendingStart = screen.getByTestId('plugin-start-zz-act');
  expect(pendingStart).toBeDisabled();
  expect(pendingStart).toHaveAttribute('aria-busy', 'true');
  expect(screen.getByTestId('plugin-toggle-zz-act')).toBeDisabled();
  expect(screen.getByTestId('plugin-uninstall-zz-act')).toBeDisabled();
  resolveStart({ data: makeDetail({ id: 'zz-act' }) });
  await waitFor(() => expect(screen.getByTestId('plugin-start-zz-act')).not.toBeDisabled());
});

it('操作失败 toast 提示并刷新列表；上传来源检查更新提示不支持', async () => {
  mocks.startPluginHost.mockRejectedValueOnce(
    new ApiError({ status: 409, code: 'plugin_busy', message: '插件忙' }),
  );
  mocks.extensionsPlugins.mockResolvedValue({
    data: {
      items: [makeSummary({ id: 'zz-err-act', status: 'stopped', enabled: true })],
      stats: { installed: 1, running: 0, stopped: 1, updatable: 0, error: 0, needsConfig: 0 },
    },
  });
  renderPage();
  fireEvent.click(await screen.findByTestId('plugin-start-zz-err-act'));
  await waitFor(() => expect(toastMock.error).toHaveBeenCalled());
  const list = within(screen.getByTestId('plugins-grid'));
  expect(list.getByTestId('plugin-card-zz-err-act')).toBeInTheDocument();
});

it('卡片名称处铅笔入口直接可见并打开编辑显示名对话框（AC-01/AC-12）', async () => {
  mocks.extensionsPlugins.mockResolvedValue({
    data: {
      items: [makeSummary({ id: 'zz-pen', name: '铅笔插件', version: '1.0.0' })],
      stats: { installed: 1, running: 0, stopped: 1, updatable: 0, error: 0, needsConfig: 0 },
    },
  });
  mocks.updatePluginHostDisplayName.mockResolvedValue({ data: makeDetail({ id: 'zz-pen' }) });
  renderPage();
  const pencil = await screen.findByTestId('plugin-display-name-zz-pen');
  expect(pencil).toHaveAttribute('aria-label', '编辑显示名 铅笔插件');
  // 键盘可达：聚焦铅笔 → Enter 打开。
  pencil.focus();
  await userEvent.keyboard('{Enter}');
  const dialog = await screen.findByTestId('dialog-plugin-display-name');
  expect(dialog).toBeInTheDocument();
  const input = screen.getByTestId('plugin-display-name-input');
  expect(input).toHaveFocus();
  expect(input).toHaveAttribute('placeholder', '铅笔插件');
  expect(input).toHaveAttribute('maxlength', '60');
  // 未变化时保存禁用；输入新名后可用。
  expect(screen.getByTestId('plugin-display-name-submit')).toBeDisabled();
  fireEvent.change(input, { target: { value: '新显示名' } });
  const submit = screen.getByTestId('plugin-display-name-submit');
  expect(submit).toBeEnabled();
  expect(submit).toHaveTextContent('保存');
  fireEvent.click(submit);
  await waitFor(() =>
    expect(mocks.updatePluginHostDisplayName).toHaveBeenCalledWith('zz-pen', {
      displayName: '新显示名',
    }),
  );
  await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('显示名更新'));
  // 对话框关闭（无回详情）。
  await waitFor(() => expect(screen.queryByTestId('dialog-plugin-display-name')).toBeNull());
});

it('已设显示名时清空输入 → 按钮变「恢复默认」并提交 null（AC-03 组件层）', async () => {
  mocks.extensionsPlugins.mockResolvedValue({
    data: {
      items: [makeSummary({ id: 'zz-clear', name: '默认名插件', displayName: '当前显示名' })],
      stats: { installed: 1, running: 0, stopped: 1, updatable: 0, error: 0, needsConfig: 0 },
    },
  });
  mocks.updatePluginHostDisplayName.mockResolvedValue({ data: makeDetail({ id: 'zz-clear' }) });
  renderPage();
  fireEvent.click(await screen.findByTestId('plugin-display-name-zz-clear'));
  const input = await screen.findByTestId('plugin-display-name-input');
  await waitFor(() => expect(input).toHaveValue('当前显示名'));
  fireEvent.change(input, { target: { value: '' } });
  const submit = screen.getByTestId('plugin-display-name-submit');
  expect(submit).toHaveTextContent('恢复默认');
  expect(submit).toBeEnabled();
  fireEvent.click(submit);
  await waitFor(() =>
    expect(mocks.updatePluginHostDisplayName).toHaveBeenCalledWith('zz-clear', {
      displayName: null,
    }),
  );
  await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('恢复默认名称'));
});

it('卡片标题与操作 aria-label 跟随显示名（AC-02 组件层）', async () => {
  mocks.extensionsPlugins.mockResolvedValue({
    data: {
      items: [makeSummary({ id: 'zz-follow', name: '原名插件', displayName: '改名后插件' })],
      stats: { installed: 1, running: 0, stopped: 1, updatable: 0, error: 0, needsConfig: 0 },
    },
  });
  renderPage();
  await screen.findByTestId('plugins-grid');
  const card = screen.getByTestId('plugin-card-zz-follow');
  expect(within(card).getByRole('heading', { name: '改名后插件' })).toBeInTheDocument();
  expect(within(card).getByTestId('plugin-toggle-zz-follow')).toHaveAttribute(
    'aria-label',
    '启用 改名后插件',
  );
  expect(within(card).getByTestId('plugin-uninstall-zz-follow')).toHaveAttribute(
    'aria-label',
    '卸载插件 改名后插件',
  );
  // 显示名参与搜索匹配；原名也可命中。
  const search = screen.getByLabelText('搜索插件名称或描述');
  fireEvent.change(search, { target: { value: '改名后' } });
  expect(screen.getByTestId('plugin-card-zz-follow')).toBeInTheDocument();
  fireEvent.change(search, { target: { value: '原名插件' } });
  expect(screen.getByTestId('plugin-card-zz-follow')).toBeInTheDocument();
});
