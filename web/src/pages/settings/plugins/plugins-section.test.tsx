import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation, useNavigate } from 'react-router-dom';
import { renderWithProviders } from '@/test/utils';
import { ApiError } from '@/lib/errors';
import SettingsPage from '../settings-page';
import { makeSettingsResponse } from '../settings-fixtures';
import { PluginsSection } from './plugins-section';
import {
  makePluginDetail,
  makePluginDetailResponse,
  makePluginList,
  makePluginSummary,
} from './plugin-fixtures';

const apiMocks = vi.hoisted(() => ({
  settings: vi.fn(),
  me: vi.fn(),
  plugins: vi.fn(),
  plugin: vi.fn(),
  installPlugin: vi.fn(),
  updatePlugin: vi.fn(),
  updatePluginBindings: vi.fn(),
  enablePlugin: vi.fn(),
  disablePlugin: vi.fn(),
  uninstallPlugin: vi.fn(),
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
  LazyCodeEditor: (props: { value: string; ariaLabel?: string }) => (
    <pre data-testid="mock-code-editor" aria-label={props.ariaLabel}>
      {props.value}
    </pre>
  ),
}));

function LocationProbe() {
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <div>
      <span data-testid="location">{`${location.pathname}${location.search}`}</span>
      <button type="button" onClick={() => navigate(-1)}>
        back
      </button>
      <button type="button" onClick={() => navigate(1)}>
        forward
      </button>
    </div>
  );
}

function renderPlugins(route = '/settings?section=plugins') {
  return renderWithProviders(
    <>
      <PluginsSection />
      <LocationProbe />
    </>,
    { route },
  );
}

const VALID_PACKAGE = {
  manifest: {
    id: 'new-plugin',
    name: '新插件',
    version: '1.0.0',
    apiVersion: 1,
    entry: 'index.mjs',
    description: '描述',
    hook: 'rules.output.transform',
  },
  source: 'export default function transform(input) { return input.content; }\n',
};

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.settings.mockResolvedValue(makeSettingsResponse());
  apiMocks.me.mockResolvedValue({
    data: {
      authenticated: true,
      initialized: true,
      version: '4.23.0-test',
      username: 'admin',
      icpNumber: '',
      policeNumber: '',
    },
  });
  apiMocks.plugins.mockResolvedValue(
    makePluginList([makePluginSummary({ id: 'demo-plugin', name: '示例插件' })]),
  );
  apiMocks.plugin.mockResolvedValue(
    makePluginDetailResponse(makePluginDetail({ id: 'demo-plugin', name: '示例插件' })),
  );
});

describe('插件分区 URL 与导航', () => {
  it('列表点击详情 push 并聚焦详情标题；返回列表 replace 移除 plugin 并聚焦对应链接', async () => {
    const user = userEvent.setup();
    renderPlugins();
    const link = await screen.findByTestId('plugin-detail-link-demo-plugin');
    await user.click(link);
    expect(await screen.findByTestId('section-plugins-detail')).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent(
      '/settings?section=plugins&plugin=demo-plugin',
    );
    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 2, name: '示例插件' })).toHaveFocus(),
    );
    await user.click(screen.getByRole('link', { name: '返回插件列表' }));
    expect(await screen.findByTestId('section-plugins')).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent('/settings?section=plugins');
    await waitFor(() => expect(screen.getByTestId('plugin-detail-link-demo-plugin')).toHaveFocus());
    expect(apiMocks.plugins).toHaveBeenCalledTimes(1);
  });

  it('浏览器后退/前进按 URL 切换列表与详情', async () => {
    const user = userEvent.setup();
    renderPlugins();
    await user.click(await screen.findByTestId('plugin-detail-link-demo-plugin'));
    expect(await screen.findByTestId('section-plugins-detail')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'back' }));
    await waitFor(() =>
      expect(screen.getByTestId('location')).toHaveTextContent('/settings?section=plugins'),
    );
    expect(await screen.findByTestId('section-plugins')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'forward' }));
    expect(await screen.findByTestId('section-plugins-detail')).toBeInTheDocument();
  });
});

describe('插件分区 URL 与导航（2）', () => {
  it('空 plugin 按列表处理并 replace 清理；未知 id 停留在详情展示不存在', async () => {
    const first = renderPlugins('/settings?section=plugins&plugin=');
    expect(await screen.findByTestId('section-plugins')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByTestId('location')).toHaveTextContent('/settings?section=plugins'),
    );
    first.unmount();

    apiMocks.plugin.mockRejectedValue(
      new ApiError({ message: '插件不存在', status: 404, code: 'plugin_not_found' }),
    );
    renderPlugins('/settings?section=plugins&plugin=unknown');
    expect(await screen.findByTestId('plugin-not-found')).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent(
      '/settings?section=plugins&plugin=unknown',
    );
  });

  it('设置页真实深链直接打开插件详情', async () => {
    renderWithProviders(
      <>
        <SettingsPage />
        <LocationProbe />
      </>,
      { route: '/settings?section=plugins&plugin=demo-plugin' },
    );
    expect(await screen.findByTestId('section-plugins-detail')).toBeInTheDocument();
    expect(await screen.findByRole('heading', { level: 2, name: '示例插件' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '插件' })).toHaveAttribute('aria-current', 'page');
  });
});

describe('插件分区安装与更新成功流转', () => {
  it('安装成功：toast、push 详情、写入详情缓存并聚焦标题', async () => {
    const user = userEvent.setup();
    apiMocks.installPlugin.mockResolvedValue(
      makePluginDetailResponse(
        makePluginDetail({ id: 'new-plugin', name: '新插件', version: '1.0.0' }),
      ),
    );
    renderPlugins();
    await user.click(await screen.findByTestId('action-install-plugin'));
    const dialog = await screen.findByTestId('dialog-plugin-install');
    fireEvent.change(within(dialog).getByTestId('field-plugin-package'), {
      target: { value: JSON.stringify(VALID_PACKAGE) },
    });
    await user.click(within(dialog).getByText('我知晓风险，继续安装'));
    await user.click(within(dialog).getByTestId('action-submit-plugin'));
    await waitFor(() =>
      expect(screen.getByTestId('location')).toHaveTextContent(
        '/settings?section=plugins&plugin=new-plugin',
      ),
    );
    expect(await screen.findByRole('heading', { level: 2, name: '新插件' })).toBeInTheDocument();
    expect(toastMocks.success).toHaveBeenCalledWith('安装成功');
    expect(apiMocks.plugin).not.toHaveBeenCalledWith('new-plugin', expect.anything());
    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 2, name: '新插件' })).toHaveFocus(),
    );
    expect(screen.queryByTestId('dialog-plugin-install')).toBeNull();
  });
});

describe('插件分区安装与更新成功流转（2）', () => {
  it('更新成功：停留详情、状态变停用、toast 带说明并聚焦更新按钮', async () => {
    const user = userEvent.setup();
    apiMocks.plugin.mockResolvedValue(
      makePluginDetailResponse(
        makePluginDetail({ id: 'demo-plugin', name: '示例插件', enabled: true, boundCount: 1 }),
      ),
    );
    apiMocks.updatePlugin.mockResolvedValue(
      makePluginDetailResponse(
        makePluginDetail({
          id: 'demo-plugin',
          name: '示例插件',
          version: '1.1.0',
          enabled: false,
          boundCount: 1,
          lastError: null,
        }),
      ),
    );
    renderPlugins('/settings?section=plugins&plugin=demo-plugin');
    await screen.findByTestId('action-update-plugin');
    await waitFor(() =>
      expect(screen.getByTestId('plugin-status-demo-plugin')).toHaveTextContent('启用'),
    );
    await user.click(screen.getByTestId('action-update-plugin'));
    const dialog = await screen.findByTestId('dialog-plugin-install');
    const textarea = within(dialog).getByTestId('field-plugin-package');
    await waitFor(() => expect((textarea as HTMLTextAreaElement).value).toContain('demo-plugin'));
    fireEvent.change(textarea, {
      target: {
        value: JSON.stringify({
          ...VALID_PACKAGE,
          manifest: { ...VALID_PACKAGE.manifest, id: 'demo-plugin', version: '1.1.0' },
        }),
      },
    });
    await user.click(within(dialog).getByText('我知晓风险，继续更新'));
    await user.click(within(dialog).getByTestId('action-submit-plugin'));
    await waitFor(() =>
      expect(toastMocks.success).toHaveBeenCalledWith('更新成功', '插件自动停用，绑定保留'),
    );
    await waitFor(() =>
      expect(screen.getByTestId('plugin-status-demo-plugin')).toHaveTextContent('停用'),
    );
    expect(screen.getByTestId('location')).toHaveTextContent(
      '/settings?section=plugins&plugin=demo-plugin',
    );
    expect(screen.queryByTestId('dialog-plugin-install')).toBeNull();
    await waitFor(() => expect(screen.getByTestId('action-update-plugin')).toHaveFocus());
  });
});
