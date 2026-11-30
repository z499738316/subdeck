import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  createMemoryRouter,
  RouterProvider,
  useNavigationType,
  type InitialEntry,
} from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/errors';
import { copyText } from '@/lib/copy';
import SubscriptionEditorPage from './subscription-editor-page';

const apiMocks = vi.hoisted(() => ({
  subscription: vi.fn(),
  updateSubscription: vi.fn(),
  createSubscription: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/copy', () => ({ copyText: vi.fn() }));
vi.mock('@/lib/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

const detail = {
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
      { path: '/subscriptions/:name', element: <SubscriptionEditorPage /> },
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
  apiMocks.subscription.mockResolvedValue({ subscription: detail });
  apiMocks.updateSubscription.mockResolvedValue({ subscription: detail });
  apiMocks.createSubscription.mockResolvedValue({ subscription: { name: 'new-sub' } });
  vi.mocked(copyText).mockResolvedValue({ ok: true });
});

describe('代理订阅编辑独立页', () => {
  it('按路由名称加载详情，渲染页面编辑器而不是 Sheet', async () => {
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
  it('保存编辑后回到订阅列表', async () => {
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
      name: 'sub-home',
      displayName: '新名称',
    });
    await waitFor(() => expect(router.state.location.pathname).toBe('/subscriptions'));
    expect(await screen.findByTestId('subscriptions-list')).toBeInTheDocument();
  });

  it('创建保存后回到订阅列表，内部标识随机且名称来自用户输入', async () => {
    const user = userEvent.setup();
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
    await waitFor(() => expect(router.state.location.pathname).toBe('/subscriptions'));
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
    apiMocks.subscription.mockRejectedValue(new ApiError('订阅「missing」不存在', 404));
    const router = renderPage('/subscriptions/missing');
    expect(await screen.findByText('代理订阅不存在')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '返回代理订阅' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/subscriptions'));
  });
});

describe('代理订阅编辑页一次性链接保存', () => {
  it('创建返回一次性链接后留在编辑页并收敛为编辑地址，不自动弹确认', async () => {
    const user = userEvent.setup();
    apiMocks.subscription.mockImplementation(async (name: string) => ({
      subscription: { ...detail, name, displayName: 'new-sub' },
    }));
    apiMocks.createSubscription.mockResolvedValue({
      subscription: { name: 'new-sub' },
      oneTimeLink: 'https://deck.example.com/sub/new-sub?token=one-time',
    });
    const router = renderPage('/subscriptions/new');
    await screen.findByTestId('page-subscription');
    await user.type(visibleNameInput(), 'new-sub');
    await user.click(screen.getByRole('tab', { name: '来源' }));
    await user.type(screen.getByLabelText(/订阅地址/), 'https://example.com/sub');
    await user.click(screen.getByTestId('action-save-subscription'));
    expect(await screen.findByText('一次性订阅链接')).toBeInTheDocument();
    await waitFor(() => expect(router.state.location.pathname).toBe('/subscriptions/new-sub'));
    expect(await screen.findByRole('heading', { name: '编辑代理订阅' })).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(
      screen.getByText('仅显示一次，关闭后无法再次查看，请立即复制保存。'),
    ).toBeInTheDocument();
    expect(
      screen.queryByText('包含访问密钥，关闭后不再显示；请立即复制。'),
    ).not.toBeInTheDocument();
    expect(screen.queryByTestId('sheet-subscription')).toBeNull();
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

describe('代理订阅编辑页一次性链接返回守卫', () => {
  async function saveNewWithOneTimeLink() {
    const user = userEvent.setup();
    apiMocks.subscription.mockImplementation(async (name: string) => ({
      subscription: { ...detail, name, displayName: 'new-sub' },
    }));
    apiMocks.createSubscription.mockResolvedValue({
      subscription: { name: 'new-sub' },
      oneTimeLink: 'https://deck.example.com/sub/new-sub?token=one-time',
    });
    const router = renderPage('/subscriptions/new');
    await screen.findByTestId('page-subscription');
    await user.type(visibleNameInput(), 'new-sub');
    await user.click(screen.getByRole('tab', { name: '来源' }));
    await user.type(screen.getByLabelText(/订阅地址/), 'https://example.com/sub');
    await user.click(screen.getByTestId('action-save-subscription'));
    await waitFor(() => expect(router.state.location.pathname).toBe('/subscriptions/new-sub'));
    expect(await screen.findByText('一次性订阅链接')).toBeInTheDocument();
    return { router, user };
  }

  it('未复制点返回：弹一次性链接警告，「留下」留在编辑页，链接仍在', async () => {
    const { router, user } = await saveNewWithOneTimeLink();
    await user.click(screen.getByTestId('action-back'));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain('一次性链接尚未复制，确定离开？');
    expect(dialog.textContent).toContain(
      '离开后链接会从内存清除，无法再次查看；未保存的修改也会丢失。',
    );
    const stay = within(dialog).getByRole('button', { name: '留下' });
    expect(stay).toHaveFocus();
    await user.click(stay);
    expect(router.state.location.pathname).toBe('/subscriptions/new-sub');
    expect(screen.getByText('一次性订阅链接')).toBeInTheDocument();
  });

  it('未复制点返回后选「离开」回列表', async () => {
    const { router, user } = await saveNewWithOneTimeLink();
    await user.click(screen.getByTestId('action-back'));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: '离开' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/subscriptions'));
    expect(await screen.findByTestId('subscriptions-list')).toBeInTheDocument();
  });

  it('复制后点返回：不弹确认，直接回列表', async () => {
    const { router, user } = await saveNewWithOneTimeLink();
    await user.click(screen.getByRole('button', { name: '复制链接' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '已复制' })).toBeInTheDocument());
    await user.click(screen.getByTestId('action-back'));
    await waitFor(() => expect(router.state.location.pathname).toBe('/subscriptions'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(await screen.findByTestId('subscriptions-list')).toBeInTheDocument();
  });
});
