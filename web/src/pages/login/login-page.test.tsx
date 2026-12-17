import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/*
 * DEV-only 一键登录：Vitest 的 import.meta.env.DEV 为 true，可稳定断言 DEV 分支。
 * 生产构建是否移除凭据/按钮由 `build:web` 后的 grep 证据覆盖（03-dev.md）。
 */
const DEV_USERNAME = 'admin';
const DEV_PASSWORD = 'subdeck-dev-2026';

const mocks = vi.hoisted(() => ({
  loginMutate: vi.fn(),
  setupMutate: vi.fn(),
  mfaMutate: vi.fn(),
  clearMfa: vi.fn(),
  refetch: vi.fn(),
  authProps: null as Record<string, unknown> | null,
  state: {
    initialized: true,
    authenticated: false,
    isPending: false,
    isError: false,
    loginPending: false,
    setupPending: false,
    mfaPending: false,
    mfaChallenge: null as string | null,
  },
}));

vi.mock('@/hooks/use-data', () => ({
  useMe: () => ({
    isPending: mocks.state.isPending,
    isError: mocks.state.isError,
    refetch: mocks.refetch,
    data:
      mocks.state.isPending || mocks.state.isError
        ? undefined
        : {
            data: {
              authenticated: mocks.state.authenticated,
              initialized: mocks.state.initialized,
              icpNumber: '渝ICP备00000000号-1',
              policeNumber: '渝公网安备00000000000000',
              version: '0.0.0-test',
            },
          },
  }),
}));

vi.mock('./use-auth-mutations', async (importOriginal) => {
  const actual = await importOriginal<{
    toPath: (hash: string | null) => string;
    useAuthMutations: (props: Record<string, unknown>) => unknown;
  }>();
  return {
    ...actual,
    useAuthMutations: (props: Record<string, unknown>) => {
      mocks.authProps = props;
      return {
        loginMutation: { isPending: mocks.state.loginPending, mutate: mocks.loginMutate },
        setupMutation: { isPending: mocks.state.setupPending, mutate: mocks.setupMutate },
        mfaMutation: { isPending: mocks.state.mfaPending, mutate: mocks.mfaMutate },
        mfaChallenge: mocks.state.mfaChallenge,
        clearMfa: mocks.clearMfa,
      };
    },
  };
});

import LoginPage from './login-page';

function newClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

function pageTree(client: QueryClient) {
  return (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/login']}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/r/7" element={<p>target-page</p>} />
          <Route path="*" element={<p>fallback-page</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

function renderPage(client = newClient()) {
  return render(pageTree(client));
}

function stubFinePointer() {
  vi.spyOn(window, 'matchMedia').mockReturnValue({
    matches: true,
    media: '(pointer: fine)',
  } as unknown as MediaQueryList);
}

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  localStorage.clear();
  mocks.authProps = null;
  mocks.state.initialized = true;
  mocks.state.authenticated = false;
  mocks.state.isPending = false;
  mocks.state.isError = false;
  mocks.state.loginPending = false;
  mocks.state.setupPending = false;
  mocks.state.mfaPending = false;
  mocks.state.mfaChallenge = null;
});

describe('登录页 2.6.0 分栏壳与静态品牌', () => {
  it('≥900 左右分栏：左品牌面板 + 右 440 表单卡，移动端单列', () => {
    renderPage();

    const brand = screen.getByTestId('login-brand-panel');
    expect(brand.tagName).toBe('ASIDE');
    expect(brand.className).toContain('hidden');
    expect(brand.className).toContain('lg:flex');
    expect(brand.className).toContain('bg-brand-bg');
    expect(brand).toHaveAttribute('data-tone', 'dark');
    expect(within(brand).getByTestId('brand-wordmark')).toHaveTextContent('subdeck');
    expect(within(brand).getByTestId('brand-wordmark')).toHaveAttribute('data-size', '2xl');
    expect(within(brand).getByTestId('brand-logo')).toHaveAttribute('width', '40');
    expect(within(brand).queryByText('SUB-DECK')).toBeNull();
    expect(within(brand).getByText('v0.0.0-test')).toBeInTheDocument();
    expect(within(brand).getByText('本地部署')).toBeInTheDocument();
    expect(within(brand).getByText('数据只在服务器')).toBeInTheDocument();
    expect(within(brand).getByText('subdeck 自托管')).toBeInTheDocument();

    const main = screen.getByRole('main');
    expect(main.className).toContain('lg:grid-cols-[minmax(380px,min(46%,720px))_minmax(0,1fr)]');

    const heading = screen.getByRole('heading', { level: 1, name: '登录' });
    const card = heading.closest('.shadow-modal') as HTMLElement;
    expect(card).not.toBeNull();
    expect(card.className).toContain('rounded-xl');
    expect(card.className).toContain('bg-surface');
    expect(card.className).toContain('border-border-soft');
    expect(heading.closest('section')?.className).toContain('max-w-[var(--layout-auth-card)]');
    // 品牌说明 16px 只出现在桌面品牌面板，不再在表单卡里重复品牌。
    expect(document.querySelectorAll('.text-body-lg')).toHaveLength(1);
    expect(within(card).queryByTestId('brand-wordmark')).toBeNull();
  });

  it('不套应用壳：主题菜单在右上角，页脚静态保留版本与备案', () => {
    renderPage();
    for (const id of ['shell-sidebar', 'shell-tabbar', 'shell-topbar']) {
      expect(screen.queryByTestId(id), id).toBeNull();
    }
    expect(screen.getByRole('button', { name: /切换主题/ })).toBeInTheDocument();

    const footer = screen.getByRole('contentinfo');
    expect(footer.className).toContain('min-h-[var(--layout-footer-mobile)]');
    expect(footer.className).toContain('lg:min-h-[var(--layout-footer)]');
    expect(footer.className).not.toContain('fixed');
    expect(within(footer).getByText('v0.0.0-test')).toBeInTheDocument();
    expect(within(footer).getByRole('link', { name: /渝ICP备00000000号-1/ })).toHaveAttribute(
      'href',
      'https://beian.miit.gov.cn/',
    );
    expect(within(footer).getByRole('link', { name: /渝公网安备00000000000000/ })).toHaveAttribute(
      'href',
      'https://beian.mps.gov.cn/',
    );
  });
});

describe('登录页品牌面与标题（2.6.5）', () => {
  it('登录页挂载时窗口标题为 登录 · subdeck', () => {
    renderPage();
    expect(document.title).toBe('登录 · subdeck');
  });

  it('移动品牌条：32 logo + 18 字标、dark tone，无旧副行', () => {
    renderPage();
    const bars = screen
      .getAllByTestId('brand-wordmark')
      .map((node) => node.closest('header'))
      .filter((node): node is HTMLElement => node !== null);
    expect(bars).toHaveLength(1);
    expect(bars[0]).toHaveAttribute('data-tone', 'dark');
    expect(bars[0].className).toContain('lg:hidden');
    expect(within(bars[0]).getByTestId('brand-logo')).toHaveAttribute('width', '32');
    expect(within(bars[0]).getByTestId('brand-wordmark')).toHaveAttribute('data-size', 'lg');
    expect(within(bars[0]).queryByText('SUB-DECK')).toBeNull();
  });

  it('不再渲染粒子/canvas 等环境特效', () => {
    const { container } = renderPage();
    expect(container.querySelector('canvas')).toBeNull();
    expect(container.querySelector('[class*="particle"], [class*="spotlight"]')).toBeNull();
  });
});

describe('登录页 DEV 一键登录', () => {
  it('DEV 预填管理员凭据且不自动提交，密码不以明文展示', () => {
    renderPage();

    expect(screen.getByLabelText('账号')).toHaveValue(DEV_USERNAME);
    const password = screen.getByLabelText('密码');
    expect(password).toHaveValue(DEV_PASSWORD);
    expect(password).toHaveAttribute('type', 'password');
    expect(screen.queryByText(DEV_PASSWORD)).not.toBeInTheDocument();
    expect(mocks.loginMutate).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /开发环境一键登录/ })).toBeEnabled();
  });

  it('点击一键登录走同一登录回调并带上 DEV 凭据', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByRole('button', { name: /开发环境一键登录/ }));

    expect(mocks.loginMutate).toHaveBeenCalledTimes(1);
    expect(mocks.loginMutate).toHaveBeenCalledWith({
      username: DEV_USERNAME,
      password: DEV_PASSWORD,
    });
  });

  it('登录进行中禁用一键登录按钮', () => {
    mocks.state.loginPending = true;
    renderPage();

    expect(screen.getByRole('button', { name: /开发环境一键登录/ })).toBeDisabled();
  });

  it('初始化（setup）模式不显示一键登录', () => {
    mocks.state.initialized = false;
    renderPage();

    expect(screen.queryByRole('button', { name: /开发环境一键登录/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '初始化并进入' })).toBeInTheDocument();
  });
});

describe('F8 初始化/登录两态（服务端状态唯一决定）', () => {
  it('未初始化：只显示初始化表单，无切换链接与 DEV 登录', () => {
    mocks.state.initialized = false;
    renderPage();

    expect(screen.getByRole('heading', { level: 1, name: '初始化管理员' })).toBeInTheDocument();
    expect(screen.getByText('首次部署，请创建管理员账号。')).toBeInTheDocument();
    expect(screen.getByLabelText('管理员账号')).toBeInTheDocument();
    expect(screen.getByLabelText('密码')).toBeInTheDocument();
    expect(screen.getByLabelText('确认密码')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '初始化并进入' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '登录' })).toBeNull();
    expect(screen.queryByLabelText('账号')).toBeNull();
    expect(screen.queryByRole('button', { name: /开发环境一键登录/ })).toBeNull();
    expect(screen.queryByText('已有管理员？返回登录')).toBeNull();
    expect(screen.queryByText('首次部署？初始化管理员')).toBeNull();
    expect(mocks.authProps).not.toHaveProperty('setSetupMode');
  });

  it('初始化表单保持本地校验与提交', async () => {
    mocks.state.initialized = false;
    const user = userEvent.setup();
    renderPage();

    await user.type(screen.getByLabelText('管理员账号'), 'admin');
    await user.type(screen.getByLabelText('密码'), 'secret1');
    await user.type(screen.getByLabelText('确认密码'), 'secret2');
    await user.click(screen.getByRole('button', { name: '初始化并进入' }));
    expect(screen.getByText('两次输入的密码不一致')).toBeInTheDocument();
    expect(mocks.setupMutate).not.toHaveBeenCalled();

    await user.clear(screen.getByLabelText('确认密码'));
    await user.type(screen.getByLabelText('确认密码'), 'secret1');
    await user.click(screen.getByRole('button', { name: '初始化并进入' }));
    expect(mocks.setupMutate).toHaveBeenCalledWith({
      username: 'admin',
      password: 'secret1',
      confirmPassword: 'secret1',
    });
  });

  it('已初始化：只显示登录表单，无初始化切换链接', () => {
    renderPage();

    expect(screen.getByRole('heading', { level: 1, name: '登录' })).toBeInTheDocument();
    expect(screen.getByText('使用管理员账号登录。')).toBeInTheDocument();
    expect(screen.getByLabelText('账号')).toBeInTheDocument();
    expect(screen.getByLabelText('密码')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '初始化管理员' })).toBeNull();
    expect(screen.queryByLabelText('管理员账号')).toBeNull();
    expect(screen.queryByText('已有管理员？返回登录')).toBeNull();
    expect(screen.queryByText('首次部署？初始化管理员')).toBeNull();
    expect(screen.getByRole('button', { name: /开发环境一键登录/ })).toBeInTheDocument();
  });
});

describe('F8 状态刷新、加载错误与跳转', () => {
  it('服务端 initialized 更新后自动从初始化切到登录', () => {
    mocks.state.initialized = false;
    const client = newClient();
    const view = renderPage(client);
    expect(screen.getByRole('heading', { name: '初始化管理员' })).toBeInTheDocument();

    mocks.state.initialized = true;
    view.rerender(pageTree(client));
    expect(screen.getByRole('heading', { name: '登录' })).toBeInTheDocument();
    expect(screen.queryByText('首次部署，请创建管理员账号。')).toBeNull();
  });

  it('me 加载中显示 BootSplash，失败显示不可用并可重试', async () => {
    mocks.state.isPending = true;
    const { unmount } = renderPage();
    expect(screen.getByText('正在启动 subdeck')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '登录' })).toBeNull();
    unmount();

    mocks.state.isPending = false;
    mocks.state.isError = true;
    const user = userEvent.setup();
    renderPage();
    expect(screen.getByRole('heading', { name: '无法连接 subdeck' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '重试' }));
    expect(mocks.refetch).toHaveBeenCalledTimes(1);
  });

  it('已登录按安全返回地址跳转，登录页返回地址回落首页', () => {
    sessionStorage.setItem('subdeck:return-hash', '#/r/7?token=secret');
    mocks.state.authenticated = true;
    const first = renderPage();
    expect(screen.getByText('target-page')).toBeInTheDocument();
    first.unmount();

    sessionStorage.setItem('subdeck:return-hash', '#/login');
    renderPage();
    expect(screen.getByText('fallback-page')).toBeInTheDocument();
  });

  it('桌面精细指针下初始化与登录账号输入自动聚焦', () => {
    stubFinePointer();
    mocks.state.initialized = false;
    const first = renderPage();
    expect(document.activeElement).toBe(screen.getByLabelText('管理员账号'));
    first.unmount();

    mocks.state.initialized = true;
    renderPage();
    expect(document.activeElement).toBe(screen.getByLabelText('账号'));
  });
});

describe('F9 登录页两步验证', () => {
  it('挑战存在时只显示验证码表单，文本键盘可提交恢复码', async () => {
    mocks.state.mfaChallenge = 'challenge-1';
    const user = userEvent.setup();
    renderPage();

    expect(screen.getByRole('heading', { name: '两步验证' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '登录' })).toBeNull();
    expect(screen.getByText('6 位数字或恢复码')).toBeInTheDocument();
    const input = screen.getByLabelText('验证码');
    expect(input).toBe(screen.getByTestId('field-login-mfa-code'));
    expect(input).toHaveAttribute('id', 'login-mfa-code');
    expect(input).toHaveAttribute('type', 'text');
    expect(input).toHaveAttribute('inputmode', 'text');
    expect(input).toHaveAttribute('autocomplete', 'one-time-code');
    expect(input).toHaveAttribute('maxlength', '20');
    expect(input).toHaveAttribute('spellcheck', 'false');

    await user.type(input, 'ABCD-EFGH-IJKL-MNOP');
    expect(input).toHaveValue('ABCD-EFGH-IJKL-MNOP');
    await user.click(screen.getByRole('button', { name: '验证并登录' }));
    expect(mocks.mfaMutate).toHaveBeenCalledWith({
      challenge: 'challenge-1',
      code: 'ABCD-EFGH-IJKL-MNOP',
    });
  });

  it('6 位数字 TOTP 正常提交', async () => {
    mocks.state.mfaChallenge = 'challenge-totp';
    const user = userEvent.setup();
    renderPage();

    await user.type(screen.getByLabelText('验证码'), '123456');
    await user.click(screen.getByRole('button', { name: '验证并登录' }));
    expect(mocks.mfaMutate).toHaveBeenCalledWith({
      challenge: 'challenge-totp',
      code: '123456',
    });
  });

  it('返回重新登录会调用 clearMfa', async () => {
    mocks.state.mfaChallenge = 'challenge-2';
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole('button', { name: '返回重新登录' }));
    expect(mocks.clearMfa).toHaveBeenCalled();
  });
});
