import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { ApiError } from '@/lib/errors';
import { makeDetail } from '@/test/plugin-fixtures';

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
const copyMock = vi.hoisted(() => vi.fn().mockResolvedValue({ ok: true }));
vi.mock('@/lib/api', () => ({ api: mocks }));
vi.mock('@/lib/toast', () => ({ toast: toastMock }));
vi.mock('@/lib/copy', () => ({ copyText: copyMock }));

import { PluginDetailDialog } from './plugin-detail-dialog';
import { PluginLogsDialog } from './plugin-logs-dialog';
import PluginPage from './plugin-page';
import { PluginFrame } from './plugin-frame';

function renderWith(ui: React.ReactElement, route = '/plugins') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <MemoryRouter initialEntries={[route]}>{ui}</MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

const LOG_ENTRIES = [
  {
    time: '2026-01-01T00:00:00.000Z',
    level: 'info',
    source: 'stdout',
    message: 'first line',
  },
  {
    time: '2026-01-01T00:00:01.000Z',
    level: 'error',
    source: 'stderr',
    message: '<img src=x onerror="window.__logXss=1"> 错误行',
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  copyMock.mockResolvedValue({ ok: true });
  mocks.pluginHostLogs.mockResolvedValue({ data: { items: LOG_ENTRIES } });
  mocks.pluginHostUiToken.mockResolvedValue({
    data: { token: 'frame-token', expiresAt: '2026-01-01T00:05:00.000Z' },
  });
  globalThis.fetch = vi.fn().mockResolvedValue(
    new Response('<html><body>plugin</body></html>', {
      status: 200,
      headers: { 'content-type': 'text/html' },
    }),
  ) as unknown as typeof fetch;
  if (!URL.createObjectURL) {
    URL.createObjectURL = vi.fn(() => 'blob:mock');
    URL.revokeObjectURL = vi.fn();
  }
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

it('列表纯文本渲染、级别筛选、复制与下载', async () => {
  mocks.downloadPluginHostLogs.mockResolvedValue({
    blob: new Blob(['log']),
    filename: 'demo-logs.txt',
  });
  renderWith(
    <PluginLogsDialog open onOpenChange={vi.fn()} pluginId="demo" pluginName="演示插件" />,
  );
  expect(await screen.findByText('first line')).toBeInTheDocument();
  expect(document.querySelector('img')).toBeNull();
  expect(screen.getByText(/<img src=x/)).toBeInTheDocument();
  expect(mocks.pluginHostLogs).toHaveBeenCalledWith('demo', { limit: 200 }, expect.anything());
  fireEvent.click(screen.getByTestId('plugin-log-level-error'));
  await waitFor(() =>
    expect(mocks.pluginHostLogs).toHaveBeenCalledWith(
      'demo',
      { level: 'error', limit: 200 },
      expect.anything(),
    ),
  );
  await waitFor(() => expect(screen.getByTestId('plugin-log-copy')).not.toBeDisabled());
  fireEvent.click(screen.getByTestId('plugin-log-copy'));
  await waitFor(() => expect(copyMock).toHaveBeenCalled());
  expect(copyMock.mock.calls[0][0]).toContain('first line');
  expect(copyMock.mock.calls[0][0]).toContain('错误行');
  expect(toastMock.success).toHaveBeenCalledWith('日志复制成功', '共 2 条');
  await waitFor(() => expect(screen.getByTestId('plugin-log-download')).not.toBeDisabled());
  fireEvent.click(screen.getByTestId('plugin-log-download'));
  await waitFor(() => expect(mocks.downloadPluginHostLogs).toHaveBeenCalledWith('demo'));
});

it('空态与错误重试', async () => {
  mocks.pluginHostLogs.mockResolvedValueOnce({ data: { items: [] } });
  const { unmount } = renderWith(
    <PluginLogsDialog open onOpenChange={vi.fn()} pluginId="demo" pluginName="演示插件" />,
  );
  expect(await screen.findByText('暂无日志')).toBeInTheDocument();
  expect(screen.getByTestId('plugin-log-copy')).toBeDisabled();
  unmount();

  mocks.pluginHostLogs
    .mockRejectedValueOnce(new ApiError({ status: 500, code: 'internal', message: '日志读取失败' }))
    .mockResolvedValueOnce({ data: { items: LOG_ENTRIES } });
  renderWith(
    <PluginLogsDialog open onOpenChange={vi.fn()} pluginId="demo" pluginName="演示插件" />,
  );
  expect((await screen.findAllByText('日志读取失败')).length).toBeGreaterThanOrEqual(1);
  fireEvent.click(screen.getByRole('button', { name: /重试/ }));
  expect(await screen.findByText('first line')).toBeInTheDocument();
});

it('占用为 null 时显示占位；上传来源禁用自动更新；自动重启开关可保存', async () => {
  mocks.extensionPlugin.mockResolvedValue({
    data: makeDetail({
      id: 'demo',
      name: '演示插件',
      dataBytes: null,
      logBytes: null,
      sourceKind: 'upload',
      autoUpdate: false,
      autoRestart: false,
    }),
  });
  mocks.updatePluginHostSettings.mockResolvedValue({
    data: makeDetail({ id: 'demo', autoRestart: true }),
  });
  renderWith(
    <PluginDetailDialog open onOpenChange={vi.fn()} pluginId="demo" pluginName="演示插件" />,
  );
  expect(await screen.findByText('数据占用')).toBeInTheDocument();
  const dataFact = screen.getByText('数据目录').parentElement as HTMLElement;
  expect(dataFact).toHaveTextContent('—');
  expect(screen.getByTestId('plugin-detail-auto-update')).toBeDisabled();
  fireEvent.click(screen.getByTestId('plugin-detail-auto-restart'));
  await waitFor(() =>
    expect(mocks.updatePluginHostSettings).toHaveBeenCalledWith('demo', { autoRestart: true }),
  );
});

it('Git 来源自动更新开关可用并提交 autoUpdate', async () => {
  mocks.extensionPlugin.mockResolvedValue({
    data: makeDetail({
      id: 'demo',
      name: '演示插件',
      sourceKind: 'git',
      autoUpdate: false,
      source: {
        sourceKind: 'git',
        repoUrl: 'https://github.com/example/demo',
        path: 'plugins/demo',
        ref: 'main',
        commit: 'c'.repeat(40),
      },
    }),
  });
  mocks.updatePluginHostSettings.mockResolvedValue({
    data: makeDetail({ id: 'demo', sourceKind: 'git', autoUpdate: true }),
  });
  renderWith(
    <PluginDetailDialog open onOpenChange={vi.fn()} pluginId="demo" pluginName="演示插件" />,
  );
  const toggle = await screen.findByTestId('plugin-detail-auto-update');
  expect(toggle).not.toBeDisabled();
  fireEvent.click(toggle);
  await waitFor(() =>
    expect(mocks.updatePluginHostSettings).toHaveBeenCalledWith('demo', { autoUpdate: true }),
  );
});

function renderPage() {
  return renderWith(
    <Routes>
      <Route path="/plugins/:pluginId" element={<PluginPage />} />
    </Routes>,
    '/plugins/demo',
  );
}

it.each([
  ['disabled', makeDetail({ enabled: false, status: 'stopped' }), 'plugin-page-disabled'],
  ['stopped', makeDetail({ enabled: true, status: 'stopped' }), 'plugin-page-stopped'],
  [
    'error',
    makeDetail({
      enabled: true,
      status: 'error',
      lastError: { category: 'crash', at: '2026-01-01T00:00:00.000Z', message: '进程退出' },
    }),
    'plugin-page-error',
  ],
  [
    'transition',
    makeDetail({ enabled: true, status: 'updating', operation: 'dependencies' }),
    'plugin-page-transition',
  ],
  [
    'no-ui',
    makeDetail({ enabled: true, status: 'running', hasUi: false, uiEntry: null }),
    'plugin-page-no-ui',
  ],
])('状态 %s 显示对应可读提示与去管理入口', async (_label, detail, testId) => {
  mocks.extensionPlugin.mockResolvedValue({ data: detail });
  renderPage();
  expect(await screen.findByTestId(testId)).toBeInTheDocument();
  expect(screen.getByRole('link', { name: '去插件管理' })).toHaveAttribute('href', '/plugins');
  expect(document.querySelector('iframe')).toBeNull();
});

it('未找到（404）显示未找到状态；运行中带 ui 渲染 iframe 且 sandbox/query 正确', async () => {
  mocks.extensionPlugin.mockRejectedValueOnce(
    new ApiError({ status: 404, code: 'not_found', message: '插件不存在' }) as never,
  );
  const first = renderPage();
  expect(await screen.findByTestId('plugin-page-missing')).toBeInTheDocument();
  first.unmount();

  mocks.extensionPlugin.mockResolvedValue({
    data: makeDetail({
      id: 'demo',
      name: '演示<插件>',
      enabled: true,
      status: 'running',
      hasUi: true,
      uiEntry: 'ui/index.html',
    }),
  });
  renderPage();
  const frame = (await screen.findByTestId('plugin-frame-demo')) as HTMLIFrameElement;
  expect(frame.getAttribute('sandbox')).toBe(
    'allow-scripts allow-forms allow-modals allow-downloads',
  );
  expect(frame.getAttribute('sandbox')).not.toContain('allow-same-origin');
  const src = frame.getAttribute('src') || '';
  expect(src).toContain('/plugin-ui/demo/ui/index.html?');
  const query = new URLSearchParams(src.split('?')[1]);
  expect(query.get('theme')).toBe('dark');
  expect(query.get('pluginId')).toBe('demo');
  expect(query.get('embedded')).toBe('1');
  expect(query.get('nonce')).toMatch(/^[0-9a-f]{32}$/);
  expect(src.toLowerCase()).not.toContain('token');
});

function dispatchFrameMessage(source: Window, data: unknown, origin = 'null'): void {
  window.dispatchEvent(new MessageEvent('message', { data, origin, source }));
}

function countTokenPosts(spy: { mock: { calls: unknown[][] } }): number {
  return spy.mock.calls.filter((call) =>
    String((call[0] as { type?: string })?.type || '').includes('token'),
  ).length;
}

async function renderFrameForHandshake(): Promise<{
  frame: HTMLIFrameElement;
  nonce: string;
  contentWindow: Window;
}> {
  renderWith(
    <PluginFrame
      pluginId="demo"
      pluginName="演示插件"
      uiEntry="ui/index.html"
      theme="light"
      onNotReady={vi.fn()}
    />,
  );
  const frame = (await screen.findByTestId('plugin-frame-demo')) as HTMLIFrameElement;
  const src = frame.getAttribute('src') || '';
  const nonce = new URLSearchParams(src.split('?')[1]).get('nonce') || '';
  expect(nonce).toMatch(/^[0-9a-f]{32}$/);
  await waitFor(() => expect(mocks.pluginHostUiToken).toHaveBeenCalledTimes(1));
  return { frame, nonce, contentWindow: frame.contentWindow as Window };
}

function initSessionKey(postSpy: { mock: { calls: unknown[][] } }): string {
  const initCall = postSpy.mock.calls.find((call) => {
    const data = call[0] as { type?: string; payload?: { sessionKey?: string } };
    return data?.type === 'subdeck:init';
  });
  expect(initCall).toBeTruthy();
  const key = (initCall?.[0] as { payload?: { sessionKey?: string } }).payload?.sessionKey || '';
  expect(key).toMatch(/^[0-9a-f]{32}$/);
  return key;
}

function countPosts(spy: { mock: { calls: unknown[][] } }, type: string): number {
  return spy.mock.calls.filter((call) => (call[0] as { type?: string })?.type === type).length;
}

it('iframe DOM 解析阶段（load 前）ready/token-request 一律忽略，不握手不签发 token', async () => {
  const { frame, nonce, contentWindow } = await renderFrameForHandshake();
  const postSpy = vi.spyOn(contentWindow, 'postMessage');
  // 首文档未握手即自导航后的新文档在 load 前发带 nonce 的 ready/token-request：不得握手或签发 token。
  dispatchFrameMessage(contentWindow, { source: 'plugin', type: 'subdeck:ready', nonce });
  dispatchFrameMessage(contentWindow, {
    source: 'plugin',
    type: 'subdeck:token-request',
    nonce,
    sessionKey: 'f'.repeat(32),
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(postSpy).not.toHaveBeenCalled();
  expect(mocks.pluginHostUiToken).toHaveBeenCalledTimes(1);
  // 即使随后 load，也不补发/不因预加载 ready 完成握手。
  fireEvent.load(frame);
  dispatchFrameMessage(contentWindow, {
    source: 'plugin',
    type: 'subdeck:token-request',
    nonce,
    sessionKey: 'f'.repeat(32),
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(postSpy).not.toHaveBeenCalled();
  expect(mocks.pluginHostUiToken).toHaveBeenCalledTimes(1);
  const badMessages: Array<[unknown, string]> = [
    [{ source: 'plugin', type: 'subdeck:ready' }, 'null'],
    [{ source: 'plugin', type: 'subdeck:ready', nonce: 'f'.repeat(32) }, 'null'],
    [{ source: 'plugin', type: 'subdeck:ready', nonce }, 'https://evil.example'],
  ];
  for (const [data, origin] of badMessages) dispatchFrameMessage(contentWindow, data, origin);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(postSpy).not.toHaveBeenCalled();
});

it('iframe 握手：ready 下发会话密钥不交付 token；请求须携带匹配 sessionKey', async () => {
  const { frame, nonce, contentWindow } = await renderFrameForHandshake();
  const postSpy = vi.spyOn(contentWindow, 'postMessage');
  fireEvent.load(frame);
  dispatchFrameMessage(contentWindow, { source: 'plugin', type: 'subdeck:ready', nonce });
  await waitFor(() => expect(countPosts(postSpy, 'subdeck:init')).toBe(1));
  const sessionKey = initSessionKey(postSpy);
  expect(countTokenPosts(postSpy)).toBe(0);
  expect(mocks.pluginHostUiToken).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(countPosts(postSpy, 'subdeck:theme')).toBeGreaterThanOrEqual(2));
  const themeCount = countPosts(postSpy, 'subdeck:theme');
  // 重复 ready 不重发 init/不重签。
  dispatchFrameMessage(contentWindow, { source: 'plugin', type: 'subdeck:ready', nonce });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(countPosts(postSpy, 'subdeck:init')).toBe(1);
  // 只带 URL nonce 或错误 sessionKey 的请求均忽略，不产生新 ui-token 请求。
  for (const data of [
    { source: 'plugin', type: 'subdeck:token-request', nonce },
    { source: 'plugin', type: 'subdeck:token-request', nonce, sessionKey: 'e'.repeat(32) },
    { source: 'plugin', type: 'subdeck:theme-request', nonce },
    { source: 'plugin', type: 'subdeck:theme-request', nonce, sessionKey: 'e'.repeat(32) },
  ]) {
    dispatchFrameMessage(contentWindow, data);
  }
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(mocks.pluginHostUiToken).toHaveBeenCalledTimes(1);
  expect(countTokenPosts(postSpy)).toBe(0);
  expect(countPosts(postSpy, 'subdeck:theme')).toBe(themeCount);
  dispatchFrameMessage(contentWindow, {
    source: 'plugin',
    type: 'subdeck:theme-request',
    nonce,
    sessionKey,
  });
  await waitFor(() => expect(countPosts(postSpy, 'subdeck:theme')).toBe(themeCount + 1));
  dispatchFrameMessage(contentWindow, {
    source: 'plugin',
    type: 'subdeck:token-request',
    nonce,
    sessionKey,
  });
  await waitFor(() => expect(mocks.pluginHostUiToken).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(countTokenPosts(postSpy)).toBe(1));
});

it('iframe 文档导航后锁定会话：即使携带 URL nonce 也不再握手/交付或重签 token', async () => {
  const { frame, nonce, contentWindow } = await renderFrameForHandshake();
  const postSpy = vi.spyOn(contentWindow, 'postMessage');
  fireEvent.load(frame);
  dispatchFrameMessage(contentWindow, { source: 'plugin', type: 'subdeck:ready', nonce });
  await waitFor(() => expect(initSessionKey(postSpy)).toBeTruthy());
  const sessionKey = initSessionKey(postSpy);
  dispatchFrameMessage(contentWindow, {
    source: 'plugin',
    type: 'subdeck:token-request',
    nonce,
    sessionKey,
  });
  await waitFor(() => expect(countTokenPosts(postSpy)).toBe(1));
  expect(mocks.pluginHostUiToken).toHaveBeenCalledTimes(2);
  // 文档导航：第二次 load 锁定会话，旧 sessionKey 也失效。
  fireEvent.load(frame);
  dispatchFrameMessage(contentWindow, { source: 'plugin', type: 'subdeck:ready', nonce });
  dispatchFrameMessage(contentWindow, {
    source: 'plugin',
    type: 'subdeck:token-request',
    nonce,
    sessionKey,
  });
  dispatchFrameMessage(contentWindow, {
    source: 'plugin',
    type: 'subdeck:token-request',
    nonce,
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(mocks.pluginHostUiToken).toHaveBeenCalledTimes(2);
  expect(countTokenPosts(postSpy)).toBe(1);
});
