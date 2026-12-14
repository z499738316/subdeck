import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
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
  state: { initialized: true, loginPending: false, mfaChallenge: null as string | null },
}));

vi.mock('@/hooks/use-data', () => ({
  useMe: () => ({
    isPending: false,
    isError: false,
    refetch: vi.fn(),
    data: {
      data: {
        authenticated: false,
        initialized: mocks.state.initialized,
        icpNumber: '渝ICP备00000000号-1',
        policeNumber: '渝公网安备00000000000000',
        version: '0.0.0-test',
      },
    },
  }),
}));
vi.mock('./use-auth-mutations', () => ({
  toPath: (hash: string | null) =>
    !hash || !hash.startsWith('#/') || hash.startsWith('#/login') ? '/' : hash.slice(1),
  useAuthMutations: () => ({
    loginMutation: { isPending: mocks.state.loginPending, mutate: mocks.loginMutate },
    setupMutation: { isPending: false, mutate: mocks.setupMutate },
    mfaMutation: { isPending: false, mutate: mocks.mfaMutate },
    mfaChallenge: mocks.state.mfaChallenge,
    clearMfa: mocks.clearMfa,
  }),
}));

import LoginPage from './login-page';

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.state.initialized = true;
  mocks.state.loginPending = false;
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

describe('登录页两步验证', () => {
  it('挑战存在时只显示验证码表单，提交调用 mfaMutation', async () => {
    mocks.state.mfaChallenge = 'challenge-1';
    const user = userEvent.setup();
    renderPage();

    expect(screen.getByRole('heading', { name: '两步验证' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '登录' })).toBeNull();
    const input = screen.getByTestId('field-login-mfa-code');
    await user.type(input, '123456');
    await user.click(screen.getByRole('button', { name: '验证并登录' }));
    expect(mocks.mfaMutate).toHaveBeenCalledWith({ challenge: 'challenge-1', code: '123456' });
  });

  it('返回重新登录会调用 clearMfa', async () => {
    mocks.state.mfaChallenge = 'challenge-2';
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole('button', { name: '返回重新登录' }));
    expect(mocks.clearMfa).toHaveBeenCalled();
  });
});
