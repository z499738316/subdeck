import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  createMemoryRouter,
  RouterProvider,
  useNavigationType,
  type InitialEntry,
} from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/errors';
import { toast } from '@/lib/toast';
import SubscriptionEditorPage from './subscription-editor-page';

const apiMocks = vi.hoisted(() => ({
  subscription: vi.fn(),
  updateSubscription: vi.fn(),
  createSubscription: vi.fn(),
  previewSubscription: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

const detail = {
  id: 'sub-home',
  name: 'sub-home',
  displayName: '家庭订阅',
  remark: '',
  source: 'remote',
  host: 'sub.example.com',
  tag: [],
  noCache: false,
  noFlow: false,
  mergeSources: '',
  processCount: 0,
  process: [],
  enabled: true,
  hasAccessToken: false,
  link: null,
  url: 'https://example.com/sub',
  ua: '',
  subUserinfo: '',
};

/** 路由探针：记录进入列表时的导航类型（POP = navigate(-1)，REPLACE = 无来路回退）。 */
function ListProbe() {
  const navigationType = useNavigationType();
  return (
    <div data-testid="subscriptions-list" data-navigation-type={navigationType}>
      列表
    </div>
  );
}

function renderPage(
  route: string,
  initialEntries: InitialEntry[] = [route],
  initialIndex?: number,
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const router = createMemoryRouter(
    [
      { path: '/subscriptions', element: <ListProbe /> },
      { path: '/subscriptions/new', element: <SubscriptionEditorPage /> },
      { path: '/subscriptions/:id', element: <SubscriptionEditorPage /> },
    ],
    {
      initialEntries,
      ...(initialIndex === undefined ? {} : { initialIndex }),
    },
  );
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

function visibleNameInput() {
  return screen.getByLabelText(/^名称/);
}

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.subscription.mockResolvedValue({ data: detail });
  apiMocks.updateSubscription.mockResolvedValue({ data: { subscription: detail } });
  apiMocks.createSubscription.mockResolvedValue({
    data: { subscription: { ...detail, id: 'sub-new', name: 'new-sub' } },
  });
  apiMocks.previewSubscription.mockResolvedValue({
    data: { originalCount: 2, processedCount: 1 },
  });
});

describe('代理订阅编辑独立页', () => {
  it('按路由 ID 加载详情，渲染页面编辑器而不是 Sheet', async () => {
    renderPage('/subscriptions/sub-home');
    expect(await screen.findByTestId('page-subscription')).toBeInTheDocument();
    expect(screen.queryByTestId('sheet-subscription')).toBeNull();
    expect(screen.getByRole('heading', { name: '编辑代理订阅' })).toBeInTheDocument();
    await waitFor(() => expect(apiMocks.subscription).toHaveBeenCalledWith('sub-home'));
    await waitFor(() => expect(visibleNameInput()).toHaveValue('家庭订阅'));
    expect(screen.queryByLabelText(/内部名称/)).toBeNull();
    expect(screen.getByText('启用')).toBeInTheDocument();
  });

  it('新建路由为空表单，内部标识随机生成且不出现在界面', async () => {
    renderPage('/subscriptions/new');
    expect(await screen.findByTestId('page-subscription')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '新建代理订阅' })).toBeInTheDocument();
    expect(visibleNameInput()).toHaveValue('');
    expect(screen.queryByLabelText(/内部名称/)).toBeNull();
    expect(screen.queryByText(/^sub-/)).toBeNull();
    expect(screen.queryByTestId('sheet-subscription')).toBeNull();
    expect(apiMocks.subscription).not.toHaveBeenCalled();
  });
});

describe('代理订阅编辑页保存', () => {
  it('保存编辑后回到订阅列表，更新不提交不可变 name', async () => {
    const user = userEvent.setup();
    const router = renderPage('/subscriptions/sub-home');
    await screen.findByTestId('page-subscription');
    await waitFor(() => expect(visibleNameInput()).toHaveValue('家庭订阅'));
    await user.clear(visibleNameInput());
    await user.type(visibleNameInput(), '新名称');
    await user.click(screen.getByTestId('action-save-subscription'));
    await waitFor(() => expect(apiMocks.updateSubscription).toHaveBeenCalledTimes(1));
    expect(apiMocks.updateSubscription.mock.calls[0][0]).toBe('sub-home');
    expect(apiMocks.updateSubscription.mock.calls[0][1]).toMatchObject({
      displayName: '新名称',
    });
    expect(apiMocks.updateSubscription.mock.calls[0][1]).not.toHaveProperty('name');
    await waitFor(() => expect(router.state.location.pathname).toBe('/subscriptions'));
    expect(await screen.findByTestId('subscriptions-list')).toBeInTheDocument();
  });

  it('创建保存后收敛为服务端 ID 的编辑地址，内部标识随机且名称来自用户输入', async () => {
    const user = userEvent.setup();
    apiMocks.subscription.mockImplementation(async (id: string) => ({
      data: { ...detail, id, displayName: '新订阅' },
    }));
    const router = renderPage('/subscriptions/new');
    await screen.findByTestId('page-subscription');
    await user.type(visibleNameInput(), '新订阅');
    await user.click(screen.getByRole('tab', { name: '来源' }));
    await user.type(screen.getByLabelText(/订阅地址/), 'https://example.com/sub');
    await user.click(screen.getByTestId('action-save-subscription'));
    await waitFor(() => expect(apiMocks.createSubscription).toHaveBeenCalledTimes(1));
    const payload = apiMocks.createSubscription.mock.calls[0][0];
    expect(payload.displayName).toBe('新订阅');
    expect(String(payload.name)).toMatch(/^sub-[A-Za-z0-9_-]{12,16}$/);
    expect(payload.url).toBe('https://example.com/sub');
    await waitFor(() => expect(router.state.location.pathname).toBe('/subscriptions/sub-new'));
    expect(await screen.findByRole('heading', { name: '编辑代理订阅' })).toBeInTheDocument();
  });
});

it('回读合并详情并保存完整 payload 与优先级', async () => {
  const user = userEvent.setup();
  apiMocks.subscription.mockResolvedValue({
    data: {
      ...detail,
      id: 'sub-merge',
      name: 'sub-merge',
      displayName: '合并订阅',
      source: 'remote',
      mergeSources: 'localFirst',
      url: 'https://example.com/remote',
      content: 'proxies:\n  - name: local',
      process: [{ type: 'rename', value: 'x' }],
      processCount: 1,
    },
  });
  renderPage('/subscriptions/sub-merge');
  await screen.findByTestId('page-subscription');
  await waitFor(() => expect(screen.getByTitle('合并来源 · 本地优先')).toBeInTheDocument());
  expect(screen.getByText('合并')).toBeInTheDocument();
  await user.click(screen.getByRole('tab', { name: '来源' }));
  expect(screen.getByRole('radio', { name: '合并来源' })).toHaveAttribute('aria-checked', 'true');
  expect(screen.getByLabelText(/订阅地址/)).toHaveValue('https://example.com/remote');
  expect(screen.getByLabelText(/本地内容/)).toHaveValue('proxies:\n  - name: local');
  expect(screen.getByRole('radio', { name: '本地优先' })).toHaveAttribute('aria-checked', 'true');
  await user.click(screen.getByRole('radio', { name: '远程优先' }));
  await user.click(screen.getByTestId('action-save-subscription'));
  await waitFor(() => expect(apiMocks.updateSubscription).toHaveBeenCalledTimes(1));
  expect(apiMocks.updateSubscription.mock.calls[0][1]).toMatchObject({
    source: 'remote',
    mergeSources: 'remoteFirst',
    url: 'https://example.com/remote',
    content: 'proxies:\n  - name: local',
    displayName: '合并订阅',
    process: [{ type: 'rename', value: 'x' }],
  });
});

it('切换来源保留两侧字段、实时更新徽标并合并保存', async () => {
  const user = userEvent.setup();
  apiMocks.subscription.mockResolvedValue({
    data: {
      ...detail,
      id: 'sub-switch',
      name: 'sub-switch',
      displayName: '切换订阅',
      source: 'remote',
      mergeSources: '',
      url: 'https://example.com/remote',
      content: 'proxies: []',
    },
  });
  renderPage('/subscriptions/sub-switch');
  await screen.findByTestId('page-subscription');
  await waitFor(() => expect(screen.getByText('远程')).toBeInTheDocument());
  await user.click(screen.getByRole('tab', { name: '来源' }));
  expect(
    screen.getByText('本地内容已保留（11 字符），切换到「合并来源」可用。'),
  ).toBeInTheDocument();
  await user.click(screen.getByRole('radio', { name: '合并来源' }));
  expect(screen.getByTitle('合并来源 · 本地优先')).toBeInTheDocument();
  expect(screen.getByRole('radio', { name: '本地优先' })).toHaveAttribute('aria-checked', 'true');
  expect(screen.getByLabelText(/订阅地址/)).toHaveValue('https://example.com/remote');
  expect(screen.getByLabelText(/本地内容/)).toHaveValue('proxies: []');
  await user.click(screen.getByTestId('action-save-subscription'));
  await waitFor(() => expect(apiMocks.updateSubscription).toHaveBeenCalledTimes(1));
  expect(apiMocks.updateSubscription.mock.calls[0][1]).toMatchObject({
    source: 'remote',
    mergeSources: 'localFirst',
    url: 'https://example.com/remote',
    content: 'proxies: []',
  });
});

it('合并校验失败就近+汇总展示、不发请求并聚焦首个错误字段', async () => {
  const user = userEvent.setup();
  renderPage('/subscriptions/new');
  await screen.findByTestId('page-subscription');
  await user.type(visibleNameInput(), '新订阅');
  await user.click(screen.getByRole('tab', { name: '来源' }));
  await user.click(screen.getByRole('radio', { name: '合并来源' }));
  await user.click(screen.getByTestId('action-save-subscription'));
  expect(apiMocks.createSubscription).not.toHaveBeenCalled();
  expect(screen.getByText('请修正以下问题')).toBeInTheDocument();
  for (const message of ['合并来源必须填写订阅地址', '合并来源必须填写本地内容']) {
    expect(screen.getAllByText(message).length).toBeGreaterThanOrEqual(2);
  }
  const urlInput = screen.getByLabelText(/订阅地址/);
  expect(urlInput).toHaveAttribute('aria-invalid', 'true');
  await waitFor(() => expect(urlInput).toHaveFocus());
  await user.type(urlInput, 'https://example.com/sub');
  await user.click(screen.getByTestId('action-save-subscription'));
  expect(apiMocks.createSubscription).not.toHaveBeenCalled();
  const contentInput = screen.getByLabelText(/本地内容/);
  await waitFor(() => expect(contentInput).toHaveFocus());
  fireEvent.change(contentInput, { target: { value: 'proxies: []' } });
  await user.click(screen.getByTestId('action-save-subscription'));
  await waitFor(() => expect(apiMocks.createSubscription).toHaveBeenCalledTimes(1));
  expect(apiMocks.createSubscription.mock.calls[0][0]).toMatchObject({
    displayName: '新订阅',
    source: 'remote',
    mergeSources: 'localFirst',
    url: 'https://example.com/sub',
    content: 'proxies: []',
  });
});

it('预览解析与保存共用校验和合并 payload，失败不发请求', async () => {
  const user = userEvent.setup();
  renderPage('/subscriptions/new');
  await screen.findByTestId('page-subscription');
  await user.type(visibleNameInput(), '新订阅');
  await user.click(screen.getByRole('tab', { name: '来源' }));
  await user.click(screen.getByRole('radio', { name: '合并来源' }));
  await user.type(screen.getByLabelText(/订阅地址/), 'https://example.com/remote');
  await user.click(screen.getByRole('button', { name: '预览解析' }));
  expect(apiMocks.previewSubscription).not.toHaveBeenCalled();
  expect(screen.getAllByText('合并来源必须填写本地内容').length).toBeGreaterThanOrEqual(2);
  fireEvent.change(screen.getByLabelText(/本地内容/), { target: { value: 'proxies: []' } });
  await user.click(screen.getByRole('radio', { name: '远程优先' }));
  await user.click(screen.getByRole('button', { name: '预览解析' }));
  await waitFor(() => expect(apiMocks.previewSubscription).toHaveBeenCalledTimes(1));
  const payload = apiMocks.previewSubscription.mock.calls[0][0];
  expect(payload).toMatchObject({
    source: 'remote',
    mergeSources: 'remoteFirst',
    url: 'https://example.com/remote',
    content: 'proxies: []',
  });
  expect(payload).not.toHaveProperty('accessToken');
  expect(payload).not.toHaveProperty('clearAccessToken');
  expect(await screen.findByText('解析完成：原始 2 个，处理后 1 个节点。')).toBeInTheDocument();
});

it('本地保留 URL 时不显示地址字段但提示保留，切回合并后带回原值', async () => {
  const user = userEvent.setup();
  apiMocks.subscription.mockResolvedValue({
    data: {
      ...detail,
      id: 'sub-local',
      name: 'sub-local',
      displayName: '本地订阅',
      source: 'local',
      mergeSources: '',
      url: 'https://example.com/preserved',
      content: 'proxies: []',
    },
  });
  renderPage('/subscriptions/sub-local');
  await screen.findByTestId('page-subscription');
  await waitFor(() => expect(screen.getByTitle('本地内容')).toBeInTheDocument());
  await user.click(screen.getByRole('tab', { name: '来源' }));
  expect(screen.queryByLabelText(/订阅地址/)).toBeNull();
  expect(screen.getByLabelText(/本地内容/)).toHaveValue('proxies: []');
  expect(
    screen.getByText('订阅地址已保留，切换到「远程订阅」或「合并来源」可用。'),
  ).toBeInTheDocument();
  await user.click(screen.getByRole('radio', { name: '合并来源' }));
  expect(screen.getByLabelText(/订阅地址/)).toHaveValue('https://example.com/preserved');
  expect(screen.getByLabelText(/本地内容/)).toHaveValue('proxies: []');
  await user.click(screen.getByTestId('action-save-subscription'));
  await waitFor(() => expect(apiMocks.updateSubscription).toHaveBeenCalledTimes(1));
  expect(apiMocks.updateSubscription.mock.calls[0][1]).toMatchObject({
    source: 'remote',
    mergeSources: 'localFirst',
    url: 'https://example.com/preserved',
    content: 'proxies: []',
  });
});

it('新建合并订阅保存后回读详情保留两侧与优先级', async () => {
  const user = userEvent.setup();
  apiMocks.subscription.mockImplementation(async (id: string) => ({
    data: {
      ...detail,
      id,
      name: 'sub-merged-new',
      displayName: '合并新订阅',
      source: 'remote',
      mergeSources: 'remoteFirst',
      url: 'https://example.com/remote',
      content: 'proxies: []',
    },
  }));
  apiMocks.createSubscription.mockResolvedValue({
    data: {
      subscription: {
        ...detail,
        id: 'sub-merged-new',
        name: 'sub-merged-new',
        displayName: '合并新订阅',
        source: 'remote',
        mergeSources: 'remoteFirst',
      },
    },
  });
  const router = renderPage('/subscriptions/new');
  await screen.findByTestId('page-subscription');
  await user.type(visibleNameInput(), '合并新订阅');
  await user.click(screen.getByRole('tab', { name: '来源' }));
  await user.click(screen.getByRole('radio', { name: '合并来源' }));
  await user.click(screen.getByRole('radio', { name: '远程优先' }));
  await user.type(screen.getByLabelText(/订阅地址/), 'https://example.com/remote');
  fireEvent.change(screen.getByLabelText(/本地内容/), { target: { value: 'proxies: []' } });
  await user.click(screen.getByTestId('action-save-subscription'));
  await waitFor(() => expect(router.state.location.pathname).toBe('/subscriptions/sub-merged-new'));
  expect(await screen.findByRole('heading', { name: '编辑代理订阅' })).toBeInTheDocument();
  await waitFor(() => expect(screen.getByTitle('合并来源 · 远程优先')).toBeInTheDocument());
  await user.click(screen.getByRole('tab', { name: '来源' }));
  expect(screen.getByLabelText(/订阅地址/)).toHaveValue('https://example.com/remote');
  expect(screen.getByLabelText(/本地内容/)).toHaveValue('proxies: []');
  expect(screen.getByRole('radio', { name: '远程优先' })).toHaveAttribute('aria-checked', 'true');
});

it('本地保留 URL 被服务端拒绝时显示服务端错误且不跳转', async () => {
  const user = userEvent.setup();
  apiMocks.subscription.mockResolvedValue({
    data: {
      ...detail,
      id: 'sub-local',
      name: 'sub-local',
      displayName: '本地订阅',
      source: 'local',
      mergeSources: '',
      url: 'https://preserved.example.com/sub',
      content: 'proxies: []',
    },
  });
  apiMocks.updateSubscription.mockRejectedValue(
    new ApiError({
      message: '请求参数校验未通过',
      status: 422,
      code: 'validation_failed',
      fieldErrors: [{ path: 'body.url', message: '订阅地址第 1 行指向内网地址，已阻止' }],
    }),
  );
  const router = renderPage('/subscriptions/sub-local');
  await screen.findByTestId('page-subscription');
  await waitFor(() => expect(screen.getByTitle('本地内容')).toBeInTheDocument());
  await user.type(visibleNameInput(), ' ');
  await user.click(screen.getByRole('tab', { name: '来源' }));
  await waitFor(() => expect(screen.getByLabelText(/本地内容/)).toHaveValue('proxies: []'));
  await user.click(screen.getByTestId('action-save-subscription'));
  await waitFor(() => expect(apiMocks.updateSubscription).toHaveBeenCalledTimes(1));
  expect(await screen.findByText('订阅地址第 1 行指向内网地址，已阻止')).toBeInTheDocument();
  expect(router.state.location.pathname).toBe('/subscriptions/sub-local');
});

describe('代理订阅访问密钥文案与边界（独立页）', () => {
  it('提示统一 16–128，无一次性链接文案，15 字符不发请求而 16 字符通过', async () => {
    const user = userEvent.setup();
    renderPage('/subscriptions/new');
    await screen.findByTestId('page-subscription');
    expect(screen.getByText('16–128 个字符；关闭开关会在保存时清除。')).toBeInTheDocument();
    expect(screen.getByText(/保存后仅显示掩码，请先复制保存。/)).toBeInTheDocument();
    expect(screen.getByText(/16–128 个字符；丢失只能重新生成并保存。/)).toBeInTheDocument();
    expect(screen.queryByText(/(^|[^1])6–128/)).toBeNull();
    expect(screen.queryByText(/一次性链接|一次性面板/)).toBeNull();
    await user.type(visibleNameInput(), '新订阅');
    const tokenInput = document.querySelector(
      '[data-subscription-token-input] input',
    ) as HTMLInputElement;
    await user.clear(tokenInput);
    await user.type(tokenInput, 'a'.repeat(15));
    await user.click(screen.getByRole('tab', { name: '来源' }));
    await user.type(screen.getByLabelText(/订阅地址/), 'https://example.com/sub');
    await user.click(screen.getByTestId('action-save-subscription'));
    expect(apiMocks.createSubscription).not.toHaveBeenCalled();
    expect(screen.getAllByText('访问密钥需为 16–128 个字符').length).toBeGreaterThanOrEqual(1);
    await waitFor(() => expect(tokenInput).toHaveFocus());
    await user.clear(tokenInput);
    await user.type(tokenInput, 'a'.repeat(16));
    await user.click(screen.getByRole('tab', { name: '来源' }));
    await user.click(screen.getByTestId('action-save-subscription'));
    await waitFor(() => expect(apiMocks.createSubscription).toHaveBeenCalledTimes(1));
  });

  it('已存密钥提示不可回显与重新生成，不出现一次性文案', async () => {
    apiMocks.subscription.mockResolvedValue({
      data: { ...detail, id: 'sub-stored', name: 'sub-stored', hasAccessToken: true },
    });
    renderPage('/subscriptions/sub-stored');
    await screen.findByTestId('page-subscription');
    await waitFor(() =>
      expect(screen.getByText('密钥不可回显；丢失只能重新生成并保存。')).toBeInTheDocument(),
    );
    expect(screen.queryByText(/(^|[^1])6–128/)).toBeNull();
    expect(screen.queryByText(/一次性链接|一次性面板/)).toBeNull();
  });
});

describe('代理订阅编辑页守卫与错误态', () => {
  it('取消时对未保存修改二次确认', async () => {
    const user = userEvent.setup();
    const router = renderPage('/subscriptions/sub-home');
    await screen.findByTestId('page-subscription');
    await waitFor(() => expect(visibleNameInput()).toHaveValue('家庭订阅'));
    await user.type(visibleNameInput(), '改一下');
    await user.click(screen.getByTestId('action-cancel-subscription'));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain('放弃未保存的修改？');
    await user.click(screen.getByRole('button', { name: '放弃修改' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/subscriptions'));
  });

  it('返回列表同样受未保存修改守卫保护', async () => {
    const user = userEvent.setup();
    const router = renderPage('/subscriptions/sub-home');
    await screen.findByTestId('page-subscription');
    await waitFor(() => expect(visibleNameInput()).toHaveValue('家庭订阅'));
    await user.type(visibleNameInput(), '改一下');
    await user.click(screen.getByTestId('action-back'));
    expect(await screen.findByText('有未保存的修改')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '继续编辑' }));
    expect(router.state.location.pathname).toBe('/subscriptions/sub-home');
    await user.click(screen.getByTestId('action-back'));
    await user.click(await screen.findByRole('button', { name: '放弃修改' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/subscriptions'));
  });

  it('订阅不存在时显示错误页并可返回列表', async () => {
    const user = userEvent.setup();
    apiMocks.subscription.mockRejectedValue(
      new ApiError({ message: '订阅「missing」不存在', status: 404, code: 'not_found' }),
    );
    const router = renderPage('/subscriptions/missing');
    expect(await screen.findByText('代理订阅不存在')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '返回代理订阅' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/subscriptions'));
  });
});

describe('代理订阅编辑页返回', () => {
  it('返回按钮的 href 固定为 /subscriptions', async () => {
    renderPage('/subscriptions/sub-home');
    await screen.findByTestId('page-subscription');
    expect(screen.getByTestId('action-back')).toHaveAttribute('href', '/subscriptions');
  });

  it('有来路时返回 POP 回来时列表', async () => {
    const user = userEvent.setup();
    const router = renderPage(
      '/subscriptions/sub-home',
      [
        '/subscriptions',
        {
          pathname: '/subscriptions/sub-home',
          state: { from: { pathname: '/subscriptions', search: '' } },
        },
      ],
      1,
    );
    await screen.findByTestId('page-subscription');
    await waitFor(() => expect(visibleNameInput()).toHaveValue('家庭订阅'));
    await user.click(screen.getByTestId('action-back'));
    const list = await screen.findByTestId('subscriptions-list');
    expect(router.state.location.pathname).toBe('/subscriptions');
    expect(list).toHaveAttribute('data-navigation-type', 'POP');
  });

  it('来路不合法时按无来路回 /subscriptions', async () => {
    const user = userEvent.setup();
    const router = renderPage(
      '/subscriptions/sub-home',
      [
        '/subscriptions',
        {
          pathname: '/subscriptions/sub-home',
          state: { from: { pathname: '//evil.example', search: '' } },
        },
      ],
      1,
    );
    await screen.findByTestId('page-subscription');
    await waitFor(() => expect(visibleNameInput()).toHaveValue('家庭订阅'));
    await user.click(screen.getByTestId('action-back'));
    const list = await screen.findByTestId('subscriptions-list');
    expect(router.state.location.pathname).toBe('/subscriptions');
    // 来路被白名单拒绝后不 POP（否则会回到不可信的上一条），按无来路 REPLACE 回静态 fallback。
    expect(list).toHaveAttribute('data-navigation-type', 'REPLACE');
  });
});

describe('代理订阅编辑页 503 降级（R22）', () => {
  it('保存 503 显示未保存 Alert，保留表单，点重试保存成功后恢复', async () => {
    const user = userEvent.setup();
    apiMocks.updateSubscription.mockRejectedValueOnce(
      new ApiError({
        message: '订阅引擎不可达，修改未保存',
        status: 503,
        code: 'unavailable',
      }),
    );
    const router = renderPage('/subscriptions/sub-home');
    await screen.findByTestId('page-subscription');
    await waitFor(() => expect(visibleNameInput()).toHaveValue('家庭订阅'));
    await user.clear(visibleNameInput());
    await user.type(visibleNameInput(), '待重试名称');
    await user.click(screen.getByTestId('action-save-subscription'));

    expect(await screen.findByText('订阅引擎不可达，修改未保存')).toBeInTheDocument();
    expect(
      screen.getByText('请检查订阅引擎或稍后重新保存；当前表单内容保留。'),
    ).toBeInTheDocument();
    expect(visibleNameInput()).toHaveValue('待重试名称');
    expect(router.state.location.pathname).toBe('/subscriptions/sub-home');

    apiMocks.updateSubscription.mockResolvedValueOnce({ data: { subscription: detail } });
    await user.click(screen.getByTestId('action-retry-save-subscription'));
    await waitFor(() => expect(apiMocks.updateSubscription).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(router.state.location.pathname).toBe('/subscriptions'));
  });
});

describe('代理订阅编辑页 503 降级 · 新建/详情/预览（R22）', () => {
  it('新建保存 503 使用创建未保存标题且不写缓存', async () => {
    const user = userEvent.setup();
    apiMocks.createSubscription.mockRejectedValueOnce(
      new ApiError({ message: '订阅引擎不可达，修改未保存', status: 503, code: 'unavailable' }),
    );
    const router = renderPage('/subscriptions/new');
    await screen.findByTestId('page-subscription');
    await user.type(visibleNameInput(), '新订阅');
    await user.click(screen.getByRole('tab', { name: '来源' }));
    await user.type(screen.getByLabelText(/订阅地址/), 'https://example.com/sub');
    await user.click(screen.getByTestId('action-save-subscription'));
    expect(await screen.findByText('订阅引擎不可达，创建未保存')).toBeInTheDocument();
    expect(visibleNameInput()).toHaveValue('新订阅');
    expect(router.state.location.pathname).toBe('/subscriptions/new');
  });

  it('详情加载 503 显示订阅引擎不可用与重试/返回', async () => {
    apiMocks.subscription.mockRejectedValueOnce(
      new ApiError({ message: '订阅引擎尚未启动', status: 503, code: 'unavailable' }),
    );
    renderPage('/subscriptions/sub-home');
    expect(await screen.findByText('订阅引擎不可用')).toBeInTheDocument();
    expect(
      screen.getByText('暂时无法读取订阅详情；启停与删除仍可在列表操作。'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '返回代理订阅' })).toBeInTheDocument();
  });

  it('预览解析 503 提示固定文案且保留表单', async () => {
    const user = userEvent.setup();
    apiMocks.previewSubscription.mockRejectedValueOnce(
      new ApiError({ message: '订阅引擎尚未启动', status: 503, code: 'unavailable' }),
    );
    renderPage('/subscriptions/sub-home');
    await screen.findByTestId('page-subscription');
    await waitFor(() => expect(visibleNameInput()).toHaveValue('家庭订阅'));
    await user.click(screen.getByRole('tab', { name: '来源' }));
    await user.click(screen.getByRole('button', { name: '预览解析' }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('预览失败', '订阅引擎不可用，请稍后重试。'),
    );
    expect(screen.getByText('订阅引擎不可用，请稍后重试。')).toBeInTheDocument();
    expect(visibleNameInput()).toHaveValue('家庭订阅');
  });
});

describe('代理订阅编辑页 502 降级 · 新建/详情/预览（R22）', () => {
  it('详情加载 502/upstream_error 同样显示订阅引擎不可用', async () => {
    apiMocks.subscription.mockRejectedValueOnce(
      new ApiError({ message: '订阅引擎返回异常', status: 502, code: 'upstream_error' }),
    );
    renderPage('/subscriptions/sub-home');
    expect(await screen.findByText('订阅引擎不可用')).toBeInTheDocument();
    expect(
      screen.getByText('暂时无法读取订阅详情；启停与删除仍可在列表操作。'),
    ).toBeInTheDocument();
  });

  it('预览解析 502/upstream_error 同样提示固定降级文案', async () => {
    const user = userEvent.setup();
    apiMocks.previewSubscription.mockRejectedValueOnce(
      new ApiError({ message: '订阅引擎返回异常', status: 502, code: 'upstream_error' }),
    );
    renderPage('/subscriptions/sub-home');
    await screen.findByTestId('page-subscription');
    await waitFor(() => expect(visibleNameInput()).toHaveValue('家庭订阅'));
    await user.click(screen.getByRole('tab', { name: '来源' }));
    await user.click(screen.getByRole('button', { name: '预览解析' }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('预览失败', '订阅引擎不可用，请稍后重试。'),
    );
    expect(screen.getByText('订阅引擎不可用，请稍后重试。')).toBeInTheDocument();
  });

  it('新建保存 502/upstream_error 同样使用创建未保存标题', async () => {
    const user = userEvent.setup();
    apiMocks.createSubscription.mockRejectedValueOnce(
      new ApiError({ message: '订阅引擎返回异常', status: 502, code: 'upstream_error' }),
    );
    renderPage('/subscriptions/new');
    await screen.findByTestId('page-subscription');
    await user.type(visibleNameInput(), '新订阅');
    await user.click(screen.getByRole('tab', { name: '来源' }));
    await user.type(screen.getByLabelText(/订阅地址/), 'https://example.com/sub');
    await user.click(screen.getByTestId('action-save-subscription'));
    expect(await screen.findByText('订阅引擎不可达，创建未保存')).toBeInTheDocument();
    expect(visibleNameInput()).toHaveValue('新订阅');
  });
});
