import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/utils';
import { ApiError } from '@/lib/errors';
import { PluginInstallDialog, type PluginInstallDialogProps } from './plugin-install-dialog';
import { makeOfficialExample, makePluginDetail, makePluginDetailResponse } from './plugin-fixtures';

const apiMocks = vi.hoisted(() => ({
  installPlugin: vi.fn(),
  updatePlugin: vi.fn(),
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

const VALID_PACKAGE = {
  manifest: {
    id: 'demo-plugin',
    name: '示例插件',
    version: '1.0.0',
    apiVersion: 1,
    entry: 'index.mjs',
    description: '示例描述',
    hook: 'rules.output.transform',
  },
  source: 'export default function transform(input) { return input.content; }\n',
};

function renderDialog(
  props: Partial<PluginInstallDialogProps> & Pick<PluginInstallDialogProps, 'mode'>,
) {
  const onOpenChange = props.onOpenChange ?? vi.fn();
  const onInstalled = props.onInstalled ?? vi.fn();
  const onUpdated = props.onUpdated ?? vi.fn();
  renderWithProviders(
    <PluginInstallDialog
      open
      mode={props.mode}
      plugin={props.plugin}
      onOpenChange={onOpenChange}
      onInstalled={onInstalled}
      onUpdated={onUpdated}
      onNotFound={props.onNotFound}
    />,
  );
  return { onOpenChange, onInstalled, onUpdated };
}

async function fillValidPackage(user: ReturnType<typeof userEvent.setup>) {
  fireEvent.change(screen.getByTestId('field-plugin-package'), {
    target: { value: JSON.stringify(VALID_PACKAGE) },
  });
  await user.click(screen.getByText('我知晓风险，继续安装'));
}

function validationError(fieldErrors: Array<{ path: string; message: string }>) {
  return new ApiError({
    message: '插件参数校验未通过',
    status: 422,
    code: 'validation_failed',
    fieldErrors,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.pluginOfficialExample.mockResolvedValue(makeOfficialExample());
});

describe('安装插件对话框：文件与包预检', () => {
  it('选择文件读取 JSON、同文件可重选、超 1 MiB 拦截、读取失败提示', async () => {
    const user = userEvent.setup();
    renderDialog({ mode: 'install' });
    const input = screen.getByTestId('plugin-package-file-input') as HTMLInputElement;
    const textarea = screen.getByTestId('field-plugin-package') as HTMLTextAreaElement;
    const first = new File([JSON.stringify(VALID_PACKAGE)], 'demo.json', {
      type: 'application/json',
    });
    await user.upload(input, first);
    expect(await screen.findByText(/文件：demo\.json/)).toBeInTheDocument();
    expect(textarea.value).toBe(JSON.stringify(VALID_PACKAGE));
    expect(input.value).toBe('');
    expect(await screen.findByTestId('plugin-package-summary')).toHaveTextContent('示例插件');

    const second = { ...VALID_PACKAGE, manifest: { ...VALID_PACKAGE.manifest, name: '第二版' } };
    const secondFile = new File([JSON.stringify(second)], 'demo.json', {
      type: 'application/json',
    });
    await user.upload(input, secondFile);
    await waitFor(() => expect(textarea.value).toContain('第二版'));
    expect(await screen.findByTestId('plugin-package-summary')).toHaveTextContent('第二版');

    const big = new File(['x'.repeat(1048577)], 'big.json', { type: 'application/json' });
    await user.upload(input, big);
    expect(await screen.findByText('文件超过 1 MiB 上限')).toBeInTheDocument();
    expect(textarea.value).toBe('');
    expect(screen.queryByTestId('plugin-package-summary')).toBeNull();
    expect(screen.getByTestId('action-submit-plugin')).toBeDisabled();

    const bad = new File(['{}'], 'bad.json', { type: 'application/json' });
    Object.defineProperty(bad, 'text', {
      value: vi.fn().mockRejectedValue(new Error('read failed')),
    });
    await user.upload(input, bad);
    expect(await screen.findByText('文件读取失败，请重试')).toBeInTheDocument();
  });
});

describe('安装插件对话框：文件与包预检（2）', () => {
  it('粘贴预检：空/非 JSON/缺 manifest/超过 1 MiB 与摘要、source 超限标注', async () => {
    renderDialog({ mode: 'install' });
    const textarea = screen.getByTestId('field-plugin-package');
    const submit = screen.getByTestId('action-submit-plugin');
    expect(submit).toBeDisabled();
    expect(screen.queryByTestId('plugin-package-summary')).toBeNull();

    fireEvent.change(textarea, { target: { value: '{bad' } });
    expect(screen.getByText('包内容不是有效 JSON')).toBeInTheDocument();
    expect(screen.queryByTestId('plugin-package-summary')).toBeNull();

    fireEvent.change(textarea, { target: { value: '[]' } });
    expect(screen.getByText('包内容缺少 manifest')).toBeInTheDocument();

    fireEvent.change(textarea, { target: { value: JSON.stringify(VALID_PACKAGE) } });
    const summary = screen.getByTestId('plugin-package-summary');
    expect(summary).toHaveTextContent('示例插件');
    expect(summary).toHaveTextContent('demo-plugin');
    expect(summary).toHaveTextContent('1.0.0');
    expect(summary).toHaveTextContent('规则输出转换（rules.output.transform）');
    expect(summary).toHaveTextContent('示例描述');

    const bigSource = {
      ...VALID_PACKAGE,
      source: 'x'.repeat(262145),
    };
    fireEvent.change(textarea, { target: { value: JSON.stringify(bigSource) } });
    expect(screen.getByTestId('plugin-package-summary')).toHaveTextContent('超过 256 KiB 上限');

    fireEvent.change(textarea, {
      target: { value: `${JSON.stringify(VALID_PACKAGE)}${' '.repeat(1048576)}` },
    });
    expect(screen.getByText('包内容超过 1 MiB 上限')).toBeInTheDocument();
    expect(screen.queryByTestId('plugin-package-summary')).toBeNull();
  });
});

describe('安装插件对话框：风险确认与提交', () => {
  it('未勾选风险禁用提交；勾选后发送完整包体并保留未知键', async () => {
    const user = userEvent.setup();
    apiMocks.installPlugin.mockResolvedValue(
      makePluginDetailResponse(makePluginDetail({ id: 'demo-plugin' })),
    );
    const { onInstalled } = renderDialog({ mode: 'install' });
    const pkg = { ...VALID_PACKAGE, acknowledgeRisk: false, unknownKey: 'kept' };
    fireEvent.change(screen.getByTestId('field-plugin-package'), {
      target: { value: JSON.stringify(pkg) },
    });
    const submit = screen.getByTestId('action-submit-plugin');
    expect(submit).toBeDisabled();
    expect(submit).toHaveAttribute('title', '请先勾选风险确认');
    expect(screen.getByTestId('dialog-plugin-install')).toHaveTextContent(
      '插件运行第三方代码，会改写绑定规则聚合的公开输出。隔离环境不能访问网络、文件或密钥；请只安装可信来源，风险自担。',
    );

    await user.click(screen.getByText('我知晓风险，继续安装'));
    expect(submit).toBeEnabled();
    await user.click(submit);
    await waitFor(() => expect(apiMocks.installPlugin).toHaveBeenCalledTimes(1));
    expect(apiMocks.installPlugin).toHaveBeenCalledWith({
      ...VALID_PACKAGE,
      acknowledgeRisk: true,
      unknownKey: 'kept',
    });
    await waitFor(() => expect(onInstalled).toHaveBeenCalled());
    expect(toastMocks.success).toHaveBeenCalledWith('安装成功');
  });
});

describe('安装插件对话框：风险确认与提交（2）', () => {
  it('422 字段错误按中文标签展示并聚焦摘要，保留表单内容', async () => {
    const user = userEvent.setup();
    apiMocks.installPlugin.mockRejectedValue(
      validationError([
        { path: 'body.manifest.id', message: '格式错误' },
        { path: 'body.manifest.name', message: '过长' },
        { path: 'body.manifest.extra', message: '不支持的字段' },
      ]),
    );
    renderDialog({ mode: 'install' });
    await fillValidPackage(user);
    await user.click(screen.getByTestId('action-submit-plugin'));
    expect(await screen.findByText('请修正以下 3 项')).toBeInTheDocument();
    const dialog = screen.getByTestId('dialog-plugin-install');
    expect(dialog).toHaveTextContent('插件 ID：格式错误');
    expect(dialog).toHaveTextContent('名称：过长');
    expect(dialog).toHaveTextContent('其他参数：不支持的字段');
    expect(dialog.textContent).not.toContain('body.manifest.id');
    const summary = screen.getByText('请修正以下 3 项').closest('[role="alert"]');
    expect(summary).toHaveFocus();
    expect(screen.getByTestId('field-plugin-package')).toHaveValue(JSON.stringify(VALID_PACKAGE));
    expect(screen.getByTestId('action-submit-plugin')).toBeEnabled();
  });
});

describe('安装插件对话框：固定错误文案', () => {
  it.each([
    [
      'plugin_exists',
      new ApiError({ message: 'x', status: 409, code: 'plugin_exists' }),
      '同 ID 插件存在，可在详情中更新',
    ],
    [
      'plugin_limit_reached',
      new ApiError({ message: 'x', status: 409, code: 'plugin_limit_reached' }),
      '插件数量达到 20 个上限，请先卸载不用的插件',
    ],
    [
      'payload_too_large',
      new ApiError({ message: 'x', status: 413, code: 'payload_too_large' }),
      '包内容超过 1 MiB 上限',
    ],
    [
      'unsupported_media_type',
      new ApiError({ message: 'x', status: 415, code: 'unsupported_media_type' }),
      '仅支持 JSON 包',
    ],
    [
      'rate_limited',
      new ApiError({ message: 'x', status: 429, code: 'rate_limited', retryAfterSeconds: 9 }),
      '操作过于频繁，请 9 秒后重试',
    ],
  ])('固定错误文案 %s', async (_name, error, expected) => {
    const user = userEvent.setup();
    apiMocks.installPlugin.mockRejectedValue(error);
    renderDialog({ mode: 'install' });
    await fillValidPackage(user);
    await user.click(screen.getByTestId('action-submit-plugin'));
    expect(await screen.findByText(expected)).toBeInTheDocument();
    expect(screen.getByTestId('field-plugin-package')).toHaveValue(JSON.stringify(VALID_PACKAGE));
  });
});

describe('安装插件对话框：风险确认与提交（3）', () => {
  it('提交中隐藏关闭按钮、禁用取消并阻止 Esc 关闭', async () => {
    const user = userEvent.setup();
    let resolveInstall!: (value: unknown) => void;
    apiMocks.installPlugin.mockReturnValue(
      new Promise((resolve) => {
        resolveInstall = resolve;
      }),
    );
    const { onOpenChange } = renderDialog({ mode: 'install' });
    await fillValidPackage(user);
    await user.click(screen.getByTestId('action-submit-plugin'));
    await waitFor(() => expect(apiMocks.installPlugin).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: '关闭' })).toBeNull();
    expect(screen.getByRole('button', { name: '取消' })).toBeDisabled();
    expect(screen.getByTestId('action-submit-plugin')).toHaveTextContent('安装中…');
    await user.keyboard('{Escape}');
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    resolveInstall(makePluginDetailResponse(makePluginDetail()));
  });
});

describe('官方示例与更新对话框', () => {
  it('官方示例：范围说明、加载态、预填、风险未勾选与提交', async () => {
    const user = userEvent.setup();
    let resolveOfficial!: (value: ReturnType<typeof makeOfficialExample>) => void;
    apiMocks.pluginOfficialExample.mockReturnValue(
      new Promise((resolve) => {
        resolveOfficial = resolve;
      }),
    );
    apiMocks.installPlugin.mockResolvedValue(
      makePluginDetailResponse(makePluginDetail({ id: 'rules-append-example' })),
    );
    const { onInstalled } = renderDialog({ mode: 'official' });
    const note = await screen.findByTestId('plugin-install-official-note');
    expect(note).toHaveAttribute('role', 'note');
    expect(note).toHaveTextContent(
      '仅纯文本代理规则（proxy-list + text/plain）追加两条示例规则；YAML、sing-box、AdGuard、Legado 原样返回。',
    );
    expect(screen.getByText('正在读取官方示例')).toBeInTheDocument();
    expect(screen.getByTestId('action-submit-plugin')).toBeDisabled();
    resolveOfficial(makeOfficialExample());
    const textarea = (await screen.findByTestId('field-plugin-package')) as HTMLTextAreaElement;
    await waitFor(() => expect(textarea.value).toContain('rules-append-example'));
    expect(textarea.value).toContain('规则追加示例');
    expect(screen.getByTestId('plugin-package-summary')).toHaveTextContent('规则追加示例');
    expect(screen.getByTestId('field-plugin-risk-ack')).toHaveAttribute('data-state', 'unchecked');
    expect(screen.getByTestId('action-submit-plugin')).toBeDisabled();
    expect(screen.getByTestId('dialog-plugin-install')).toHaveTextContent('官方示例预填在下方');
    await user.click(screen.getByText('我知晓风险，继续安装'));
    await user.click(screen.getByTestId('action-submit-plugin'));
    await waitFor(() => expect(apiMocks.installPlugin).toHaveBeenCalled());
    const body = apiMocks.installPlugin.mock.calls[0][0];
    expect(body.manifest.id).toBe('rules-append-example');
    expect(body.acknowledgeRisk).toBe(true);
    await waitFor(() => expect(onInstalled).toHaveBeenCalled());
    expect(toastMocks.success).toHaveBeenCalledWith('安装成功');
  });

  it('官方示例读取失败可重试', async () => {
    const user = userEvent.setup();
    apiMocks.pluginOfficialExample
      .mockRejectedValueOnce(new ApiError({ message: '读取失败', status: 500 }))
      .mockResolvedValueOnce(makeOfficialExample());
    renderDialog({ mode: 'official' });
    expect(await screen.findByText('官方示例读取失败')).toBeInTheDocument();
    expect(screen.getByTestId('action-submit-plugin')).toBeDisabled();
    await user.click(screen.getByRole('button', { name: '重试' }));
    await waitFor(() =>
      expect((screen.getByTestId('field-plugin-package') as HTMLTextAreaElement).value).toContain(
        'rules-append-example',
      ),
    );
    expect(screen.getByTestId('plugin-package-summary')).toHaveTextContent('规则追加示例');
  });
});

describe('官方示例与更新对话框（2）', () => {
  it('更新：预填当前包、自动停用警告、风险确认、请求体与成功 toast', async () => {
    const user = userEvent.setup();
    const plugin = makePluginDetail({
      id: 'demo-plugin',
      name: '示例插件',
      version: '1.2.3',
      description: '旧描述',
      source: 'old source\n',
      boundCount: 2,
    });
    const updated = { ...plugin, version: '1.3.0', enabled: false, lastError: null };
    apiMocks.updatePlugin.mockResolvedValue(makePluginDetailResponse(updated));
    const { onUpdated } = renderDialog({ mode: 'update', plugin });
    const dialog = screen.getByTestId('dialog-plugin-install');
    expect(dialog).toHaveTextContent(
      '修改包内容并提交；插件 ID 不可修改。更新后自动停用，保留现有绑定。',
    );
    expect(dialog).toHaveTextContent('更新后插件自动停用，保留现有绑定；重新启用后生效。');
    const textarea = screen.getByTestId('field-plugin-package') as HTMLTextAreaElement;
    await waitFor(() => expect(textarea.value).toContain('"version": "1.2.3"'));
    expect(textarea.value).toContain('old source');
    expect(textarea.value).toContain('"id": "demo-plugin"');
    expect(screen.getByTestId('action-submit-plugin')).toHaveTextContent('更新');

    fireEvent.change(textarea, {
      target: {
        value: JSON.stringify({
          ...VALID_PACKAGE,
          manifest: { ...VALID_PACKAGE.manifest, version: '1.3.0' },
        }),
      },
    });
    await user.click(screen.getByText('我知晓风险，继续更新'));
    await user.click(screen.getByTestId('action-submit-plugin'));
    await waitFor(() => expect(apiMocks.updatePlugin).toHaveBeenCalled());
    expect(apiMocks.updatePlugin).toHaveBeenCalledWith('demo-plugin', {
      manifest: { ...VALID_PACKAGE.manifest, version: '1.3.0' },
      source: VALID_PACKAGE.source,
      acknowledgeRisk: true,
    });
    await waitFor(() =>
      expect(toastMocks.success).toHaveBeenCalledWith('更新成功', '插件自动停用，绑定保留'),
    );
    expect(onUpdated).toHaveBeenCalledWith(updated);
  });
});

describe('官方示例与更新对话框（3）', () => {
  it('更新 404 显示固定文案并触发刷新回调', async () => {
    const user = userEvent.setup();
    const plugin = makePluginDetail();
    const onNotFound = vi.fn();
    apiMocks.updatePlugin.mockRejectedValue(
      new ApiError({ message: 'not found', status: 404, code: 'plugin_not_found' }),
    );
    renderDialog({ mode: 'update', plugin, onNotFound });
    await waitFor(() =>
      expect((screen.getByTestId('field-plugin-package') as HTMLTextAreaElement).value).toContain(
        'demo-plugin',
      ),
    );
    await user.click(screen.getByText('我知晓风险，继续更新'));
    await user.click(screen.getByTestId('action-submit-plugin'));
    expect(await screen.findByText('插件不存在，可能在其他页面删除')).toBeInTheDocument();
    expect(onNotFound).toHaveBeenCalled();
  });
});
