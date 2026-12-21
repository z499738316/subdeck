import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { ApiError } from '@/lib/errors';
import { makeDetail, makePreview, makeSummary } from '@/test/plugin-fixtures';
import { PUBLIC_HTTP_RISK_TEXT } from './plugin-ui-model';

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
const raceControl = vi.hoisted(() => ({
  nextFieldMount: null as (() => void) | null,
}));
vi.mock('@/lib/api', () => ({ api: mocks }));
vi.mock('@/lib/toast', () => ({ toast: toastMock }));
vi.mock('./plugin-config-fields', async (importOriginal) => {
  const actual = await importOriginal<typeof ConfigFieldsModule>();
  const React = await import('react');
  const SchemaField = (props: Parameters<typeof actual.SchemaField>[0]) => {
    React.useLayoutEffect(() => {
      const next = raceControl.nextFieldMount;
      raceControl.nextFieldMount = null;
      next?.();
    });
    return React.createElement(actual.SchemaField, props);
  };
  return { ...actual, SchemaField };
});

import type * as ConfigFieldsModule from './plugin-config-fields';
import { PluginAddDialog } from './plugin-add-dialog';
import { PluginConfigDialog } from './plugin-config-dialog';
import { PluginDetailDialog } from './plugin-detail-dialog';
import { PluginRollbackDialog } from './plugin-rollback-dialog';
import { PluginUninstallDialog } from './plugin-uninstall-dialog';
import { PluginUpgradeDialog } from './plugin-upgrade-dialog';

function renderWithProviders(ui: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <MemoryRouter initialEntries={['/plugins']}>{ui}</MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  raceControl.nextFieldMount = null;
  mocks.pluginHostUiToken.mockResolvedValue({
    data: { token: 'tok-123', expiresAt: '2026-01-01T00:05:00.000Z' },
  });
  mocks.updatePluginHostSettings.mockResolvedValue({ data: makeDetail() });
  mocks.checkPluginUpdates.mockResolvedValue({
    data: {
      results: [makePreviewCheck()],
      checkedAt: '2026-01-01T00:00:00.000Z',
    },
  });
});

function makePreviewCheck() {
  return {
    pluginId: 'demo-plugin',
    sourceKind: 'git' as const,
    updateAvailable: true,
    currentVersion: '1.0.0',
    targetVersion: '1.1.0',
    targetCommit: 'c'.repeat(40),
    targetRef: 'main',
    permissionAdded: {
      networkAdded: ['new.example.test'],
      hostApiAdded: ['storage.kv', 'subscriptions.content.write'],
      allowPrivateNetworkAdded: false,
      publicHttpAdded: false,
      hasAdded: true,
    },
    dataVersionChange: { from: 1, to: 2, needsMigrate: true },
    needsMigrate: true,
    checkedAt: '2026-01-01T00:00:00.000Z',
  };
}

const configData = {
  schema: [
    { key: 'name', label: '名称', type: 'string', required: true },
    { key: 'token', label: '令牌', type: 'password', required: true },
  ],
  values: { name: '' },
  secrets: { token: { isSet: true } },
  configReload: 'restart',
};

it('字段错误汇总与首错聚焦；密码仅显示已设置并可清除/保存并重启', async () => {
  mocks.pluginHostConfig.mockResolvedValue({ data: configData });
  mocks.savePluginHostConfig.mockRejectedValueOnce(
    new ApiError({
      status: 422,
      code: 'validation_failed',
      message: '请求参数校验未通过',
      fieldErrors: [{ path: 'body.values.name', message: '名称必填' }],
    }),
  );
  const onOpenChange = vi.fn();
  renderWithProviders(
    <PluginConfigDialog
      open
      onOpenChange={onOpenChange}
      pluginId="demo-plugin"
      pluginName="演示插件"
      enabled
    />,
  );
  const nameInput = await screen.findByTestId('plugin-config-name');
  expect(screen.getByText('已设置')).toBeInTheDocument();
  expect(screen.queryByDisplayValue('secret')).toBeNull();
  fireEvent.click(screen.getByTestId('plugin-config-save'));
  await waitFor(() => expect(mocks.savePluginHostConfig).toHaveBeenCalledTimes(1));
  expect(mocks.savePluginHostConfig.mock.calls[0][1]).toEqual({ values: {} });
  expect((await screen.findAllByText('名称必填')).length).toBeGreaterThanOrEqual(1);
  await waitFor(() => expect(nameInput).toHaveFocus());

  fireEvent.click(screen.getByTestId('plugin-config-clear-token'));
  expect(screen.getByText('保存后将清除该字段')).toBeInTheDocument();
  mocks.savePluginHostConfig.mockResolvedValueOnce({ data: configData });
  fireEvent.change(nameInput, { target: { value: 'demo' } });
  fireEvent.click(screen.getByTestId('plugin-config-save-restart'));
  await waitFor(() => expect(mocks.savePluginHostConfig).toHaveBeenCalledTimes(2));
  expect(mocks.savePluginHostConfig.mock.calls[1][1]).toEqual({
    values: { name: 'demo', token: null },
    restart: true,
  });
  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  expect(toastMock.success).toHaveBeenCalledWith('配置保存成功，插件重启成功', undefined);
});

it('B-L2-01 回归：配置字段渲染同一提交内立即点击保存仍提交当前表单值', async () => {
  mocks.pluginHostConfig.mockResolvedValue({ data: configData });
  mocks.savePluginHostConfig.mockResolvedValue({ data: configData });
  const onOpenChange = vi.fn();
  raceControl.nextFieldMount = () => {
    const save = document.querySelector<HTMLButtonElement>('[data-testid="plugin-config-save"]');
    expect(save).not.toBeNull();
    expect(save?.disabled).toBe(false);
    save?.click();
  };
  renderWithProviders(
    <PluginConfigDialog
      open
      onOpenChange={onOpenChange}
      pluginId="demo-plugin"
      pluginName="演示插件"
      enabled
    />,
  );
  await waitFor(() =>
    expect(mocks.savePluginHostConfig).toHaveBeenCalledWith('demo-plugin', { values: {} }),
  );
  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  expect(toastMock.error).not.toHaveBeenCalled();
});

it('B-L2-01 回归：配置字段渲染同一提交内立即点击保存并重启仍提交当前表单值与 restart', async () => {
  mocks.pluginHostConfig.mockResolvedValue({ data: configData });
  mocks.savePluginHostConfig.mockResolvedValue({ data: configData });
  const onOpenChange = vi.fn();
  raceControl.nextFieldMount = () => {
    const save = document.querySelector<HTMLButtonElement>(
      '[data-testid="plugin-config-save-restart"]',
    );
    expect(save).not.toBeNull();
    expect(save?.disabled).toBe(false);
    save?.click();
  };
  renderWithProviders(
    <PluginConfigDialog
      open
      onOpenChange={onOpenChange}
      pluginId="demo-plugin"
      pluginName="演示插件"
      enabled
    />,
  );
  await waitFor(() =>
    expect(mocks.savePluginHostConfig).toHaveBeenCalledWith('demo-plugin', {
      values: {},
      restart: true,
    }),
  );
  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  expect(toastMock.success).toHaveBeenCalledWith('配置保存成功，插件重启成功', undefined);
});

it('live 配置提示立即生效且不显示保存并重启按钮', async () => {
  mocks.pluginHostConfig.mockResolvedValue({
    data: { ...configData, configReload: 'live' },
  });
  renderWithProviders(
    <PluginConfigDialog
      open
      onOpenChange={vi.fn()}
      pluginId="demo-plugin"
      pluginName="演示插件"
      enabled={false}
    />,
  );
  await screen.findByTestId('plugin-config-name');
  expect(screen.getByText('保存后立即生效。')).toBeInTheDocument();
  expect(screen.queryByTestId('plugin-config-save-restart')).toBeNull();
});

it('Git 预览展示清单/权限/风险，确认风险后可安装；失败展示错误面板', async () => {
  mocks.previewExtensionPluginGit.mockResolvedValueOnce({ data: makePreview() });
  const onOpenChange = vi.fn();
  renderWithProviders(<PluginAddDialog open onOpenChange={onOpenChange} onResult={vi.fn()} />);
  const url = screen.getByTestId('plugin-repo-url');
  fireEvent.change(url, { target: { value: 'https://github.com/example/demo' } });
  fireEvent.click(screen.getByTestId('plugin-preview'));
  expect(await screen.findByText('演示插件')).toBeInTheDocument();
  expect(
    screen.getByText('路径 plugins/demo-plugin @ main · commit ' + 'b'.repeat(40)),
  ).toBeInTheDocument();
  expect(screen.getByText('写日志')).toBeInTheDocument();
  expect(screen.getByRole('note')).toHaveTextContent('仅安装可信插件');
  const submit = screen.getByTestId('plugin-install-submit');
  expect(submit).toBeDisabled();
  fireEvent.click(screen.getByTestId('plugin-ack-risk'));
  expect(submit).not.toBeDisabled();

  mocks.installExtensionPluginGit.mockRejectedValueOnce(
    new ApiError({
      status: 422,
      code: 'invalid_package',
      message: '插件包无效',
      fieldErrors: [{ path: 'body.repoUrl', message: '仓库地址无效' }],
    }),
  );
  fireEvent.click(submit);
  expect(await screen.findByTestId('plugin-preview-error')).toHaveTextContent('插件包无效');
  expect(mocks.previewExtensionPluginGit).toHaveBeenCalledWith({
    sourceKind: 'git',
    repoUrl: 'https://github.com/example/demo',
  });
});

it('上传来源：非支持扩展名显示字段错误且不允许预览', async () => {
  renderWithProviders(<PluginAddDialog open onOpenChange={vi.fn()} onResult={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: '上传插件包' }));
  const input = screen.getByTestId('plugin-upload-input');
  const badFile = new File(['x'], 'evil.exe', { type: 'application/octet-stream' });
  fireEvent.change(input, { target: { files: [badFile] } });
  expect(await screen.findByText('仅支持 zip、tar、tar.gz、tgz 插件包')).toBeInTheDocument();
  expect(screen.getByTestId('plugin-preview')).toBeDisabled();
});

it('升级弹窗：新增权限与 dataVersion 迁移提示、默认备份、确认升级请求字段', async () => {
  mocks.upgradePluginHostGit.mockResolvedValueOnce({
    data: makeDetail({ id: 'demo-plugin', version: '1.1.0' }),
  });
  const onOpenChange = vi.fn();
  renderWithProviders(
    <PluginUpgradeDialog
      open
      onOpenChange={onOpenChange}
      pluginId="demo-plugin"
      pluginName="演示插件"
    />,
  );
  expect(await screen.findByText(/新版本新增以下权限/)).toBeInTheDocument();
  expect(screen.getByText(/写入代理订阅内容与来源/)).toBeInTheDocument();
  expect(screen.getByText('可修改公开订阅输出，请确认插件可信')).toBeInTheDocument();
  expect(screen.getByText(/升级前强制创建数据快照/)).toBeInTheDocument();
  const confirm = screen.getByRole('button', { name: '确认升级' });
  expect(confirm).toBeDisabled();
  fireEvent.click(screen.getByText('我已知晓新增权限，确认升级'));
  expect(confirm).not.toBeDisabled();
  fireEvent.click(confirm);
  await waitFor(() => expect(mocks.upgradePluginHostGit).toHaveBeenCalledTimes(1));
  expect(mocks.upgradePluginHostGit.mock.calls[0][1]).toMatchObject({
    sourceKind: 'git',
    expectedCommit: 'c'.repeat(40),
    acknowledgeRisk: true,
    acknowledgePermissions: true,
    preUpgradeBackup: true,
  });
});

it('升级弹窗：新增 publicHttp 权限展示公共 HTTP 路由与公网暴露风险并需重新确认', async () => {
  mocks.checkPluginUpdates.mockResolvedValueOnce({
    data: {
      results: [
        {
          ...makePreviewCheck(),
          permissionAdded: {
            networkAdded: [],
            hostApiAdded: [],
            allowPrivateNetworkAdded: false,
            publicHttpAdded: true,
            hasAdded: true,
          },
        },
      ],
      checkedAt: '2026-01-01T00:00:00.000Z',
    },
  });
  renderWithProviders(
    <PluginUpgradeDialog
      open
      onOpenChange={vi.fn()}
      pluginId="demo-plugin"
      pluginName="演示插件"
    />,
  );
  expect(await screen.findByText(/新版本新增以下权限/)).toHaveTextContent('公共 HTTP 路由');
  expect(screen.getByText(PUBLIC_HTTP_RISK_TEXT)).toBeInTheDocument();
  const confirm = screen.getByRole('button', { name: '确认升级' });
  expect(confirm).toBeDisabled();
  fireEvent.click(screen.getByText('我已知晓新增权限，确认升级'));
  expect(confirm).not.toBeDisabled();
});

it('卸载：名称不匹配显示字段错误；勾选删除数据提示不可恢复；正确名称提交 deleteData', async () => {
  const plugin = makeSummary({ id: 'zz-uninstall', name: '待卸载插件' });
  mocks.uninstallPluginHost
    .mockRejectedValueOnce(
      new ApiError({
        status: 422,
        code: 'invalid_params',
        message: '插件名称不匹配',
        fieldErrors: [{ path: 'body.confirmName', message: '插件名称不匹配' }],
      }),
    )
    .mockResolvedValueOnce({ data: undefined });
  const onOpenChange = vi.fn();
  renderWithProviders(<PluginUninstallDialog open onOpenChange={onOpenChange} plugin={plugin} />);
  const input = screen.getByTestId('plugin-uninstall-name');
  fireEvent.change(input, { target: { value: 'wrong' } });
  fireEvent.click(screen.getByRole('button', { name: '卸载插件' }));
  expect(await screen.findByText('插件名称不匹配')).toBeInTheDocument();
  expect(onOpenChange).not.toHaveBeenCalled();
  fireEvent.click(screen.getByTestId('plugin-uninstall-delete-data'));
  expect(screen.getByRole('note')).toHaveTextContent('不可恢复');
  fireEvent.change(input, { target: { value: '待卸载插件' } });
  expect(screen.getByRole('button', { name: '卸载并删除数据' })).not.toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: '卸载并删除数据' }));
  await waitFor(() =>
    expect(mocks.uninstallPluginHost).toHaveBeenLastCalledWith('zz-uninstall', {
      confirmName: '待卸载插件',
      deleteData: true,
    }),
  );
  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
});

it('卸载确认提示名以当前显示名为准（AC-10 组件层）', () => {
  const plugin = makeSummary({
    id: 'zz-uninstall-named',
    name: 'manifest 原名',
    displayName: '改名后的插件',
  });
  renderWithProviders(<PluginUninstallDialog open onOpenChange={vi.fn()} plugin={plugin} />);
  expect(screen.getByText('请输入 改名后的插件')).toBeInTheDocument();
  expect(screen.getByText(/插件「改名后的插件」v/)).toBeInTheDocument();
});

it('回滚：dataVersion 降低需二次确认数据丢失，确认后携带 acknowledgeDataLoss', async () => {
  mocks.extensionPlugin.mockResolvedValue({
    data: makeDetail({
      id: 'demo-plugin',
      currentVersion: '2.0.0',
      previousVersion: '1.0.0',
    }),
  });
  mocks.rollbackPluginHost
    .mockRejectedValueOnce(
      new ApiError({
        status: 409,
        code: 'data_loss_confirmation',
        message: '回滚会恢复升级前数据快照',
        details: { requiresDataLossConfirm: true },
      }),
    )
    .mockResolvedValueOnce({ data: makeDetail({ id: 'demo-plugin', version: '1.0.0' }) });
  const onOpenChange = vi.fn();
  renderWithProviders(
    <PluginRollbackDialog
      open
      onOpenChange={onOpenChange}
      pluginId="demo-plugin"
      pluginName="演示插件"
    />,
  );
  const initialConfirm = await screen.findByRole('button', { name: '确认回滚' });
  fireEvent.click(initialConfirm);
  expect(await screen.findByText(/回滚会恢复升级前的数据快照/)).toBeInTheDocument();
  const confirmBtn = await screen.findByRole('button', { name: '确认回滚并恢复数据' });
  expect(confirmBtn).toBeDisabled();
  fireEvent.click(screen.getByLabelText('我知晓升级后的数据将丢失'));
  expect(confirmBtn).not.toBeDisabled();
  fireEvent.click(confirmBtn);
  await waitFor(() => expect(mocks.rollbackPluginHost).toHaveBeenCalledTimes(2));
  expect(mocks.rollbackPluginHost.mock.calls[1][1]).toEqual({
    acknowledgeDataLoss: true,
    acknowledgeRisk: true,
  });
  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
});

it('详情「概况」显示名行：未设为 manifest 名 +「默认」、已设为显示名 +「原名 …」，均带「编辑」入口（AC-02/AC-12）', async () => {
  const onEditDisplayName = vi.fn();
  mocks.extensionPlugin.mockResolvedValue({
    data: makeDetail({ id: 'zz-detail-dn', name: '原名插件', displayName: null }),
  });
  const first = renderWithProviders(
    <PluginDetailDialog
      open
      onOpenChange={vi.fn()}
      pluginId="zz-detail-dn"
      pluginName="原名插件"
      onEditDisplayName={onEditDisplayName}
    />,
  );
  const row = await screen.findByTestId('plugin-detail-display-name');
  expect(row).toHaveTextContent('原名插件');
  expect(row).toHaveTextContent('默认');
  const edit = screen.getByTestId('plugin-detail-display-name-edit');
  expect(edit).toHaveAttribute('aria-label', '编辑显示名');
  fireEvent.click(edit);
  expect(onEditDisplayName).toHaveBeenCalled();
  first.unmount();

  mocks.extensionPlugin.mockResolvedValue({
    data: makeDetail({ id: 'zz-detail-dn2', name: '原名插件', displayName: '自定义显示名' }),
  });
  renderWithProviders(
    <PluginDetailDialog
      open
      onOpenChange={vi.fn()}
      pluginId="zz-detail-dn2"
      pluginName="自定义显示名"
      onEditDisplayName={onEditDisplayName}
    />,
  );
  const row2 = await screen.findByTestId('plugin-detail-display-name');
  expect(row2).toHaveTextContent('自定义显示名');
  expect(row2).toHaveTextContent('原名 原名插件');
});
