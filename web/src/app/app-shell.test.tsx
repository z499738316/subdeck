import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';

vi.mock('@/hooks/use-data', () => ({
  useMe: () => ({
    isPending: false,
    isError: false,
    data: {
      authenticated: true,
      username: 'tester',
      version: '0.0.0-test', // 虚构版本：不依赖当前真实版本，断言用同值 MOCK_VERSION
      icpNumber: '渝ICP备00000000号-1',
      policeNumber: '渝公网安备00000000000000',
    },
  }),
  useResources: () => ({ isPending: false, isError: false, data: { items: [] } }),
  useAggregates: () => ({ isPending: false, isError: false, data: { items: [] } }),
}));

import { AppShell } from './app-shell';
import { setSidebar } from './shell-store';

const MOCK_VERSION = '0.0.0-test';

function mockWide(): void {
  vi.spyOn(window, 'matchMedia').mockImplementation(
    (query: string) =>
      ({
        matches: query === '(min-width: 1200px)',
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }) as unknown as MediaQueryList,
  );
}

function renderShell(route = '/') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <MemoryRouter initialEntries={[route]}>
          <AppShell />
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

/** 2.6.3：main 首子节点是装饰性内容框（无 role/aria/tabindex），框内是唯一滚动容器，页面容器在滚动容器内。 */
function expectShellContentFrame(main: HTMLElement, maxWidth: string): void {
  const frame = main.firstElementChild as HTMLElement;
  expect(frame).toHaveAttribute('data-testid', 'shell-content-frame');
  expect(frame.className).toContain('sd-shell-content-frame');
  expect(frame.className).toContain(maxWidth);
  expect(frame.className).not.toContain('w-full');
  expect(frame.className).not.toContain('mx-auto');
  expect(frame).not.toHaveAttribute('role');
  expect(frame).not.toHaveAttribute('aria-label');
  expect(frame).not.toHaveAttribute('aria-hidden');
  expect(frame).not.toHaveAttribute('tabindex');
  expect(main.querySelector('.sd-page-gutter')).toBeNull();
  expect(frame.children).toHaveLength(1);
  const scroller = frame.firstElementChild as HTMLElement;
  expect(scroller).toHaveAttribute('data-testid', 'shell-content-scroll');
  expect(scroller.className).toContain('sd-shell-scroll');
  expect(scroller).not.toHaveAttribute('role');
  expect(scroller).not.toHaveAttribute('tabindex');
  const pageEnter = scroller.firstElementChild as HTMLElement;
  expect(pageEnter.className).toContain('sd-page-enter');
  expect(pageEnter.className).toContain('flex-1');
}

beforeEach(() => {
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  setSidebar('expanded');
  delete document.documentElement.dataset.shellEditor;
});

describe('AppShell 壳骨架', () => {
  it('固定 100dvh 壳：根 overflow-hidden，内容列不留页脚 padding，滚动容器唯一', () => {
    renderShell();
    const content = screen.getByTestId('shell-content');
    const body = content.parentElement as HTMLElement;
    const shellRoot = body.parentElement as HTMLElement;

    expect(body).toHaveAttribute('data-testid', 'shell-body');
    expect(body.className).toContain('sd-shell-body');
    expect(shellRoot.className).not.toContain('lg:pl-[var(--layout-shell)]');
    expect(shellRoot.className).toContain(
      'pb-[calc(var(--layout-bottomnav)+env(safe-area-inset-bottom))]',
    );
    expect(content.className).toContain('min-w-0');
    expect(content.className).toContain('flex-1');
    expect(content.className).toContain('min-h-0');
    expect(content.className).not.toContain('layout-bottomnav');
    expect(content.className).not.toContain('lg:pb-[calc(var(--layout-footer)');
    expect(content.className).not.toContain('min-h-dvh');
    expect(content.className).not.toContain('pt-[calc(var(--layout-appbar)');

    // 2.6.3：壳根固定视口高且不产生外层滚动条；页面内容只在框内滚动。
    expect(shellRoot.className).toContain('h-dvh');
    expect(shellRoot.className).toContain('overflow-hidden');
    expect(shellRoot.className).not.toContain('min-h-dvh');
    expect(shellRoot.className).toContain('sd-shell-backdrop');
    expect(shellRoot.className).toContain('bg-bg');
    expect(screen.getAllByTestId('shell-content-scroll')).toHaveLength(1);
    expect(screen.getByRole('link', { name: '跳到主内容' })).toHaveAttribute(
      'href',
      '#main-content',
    );
  });

  it('Skip Link 聚焦 main 时阻止外层滚动', () => {
    renderShell();
    const main = screen.getByRole('main', { name: '资源' });
    const focusSpy = vi.spyOn(main, 'focus');
    fireEvent.click(screen.getByRole('link', { name: '跳到主内容' }));
    expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true });
    expect(main).toHaveFocus();
  });
});

describe('AppShell 主区域', () => {
  it('main 是内容主区域：id/tabIndex/aria-label，不再有 tabpanel 语义；编辑器用宽内容', () => {
    const { unmount } = renderShell('/');
    const main = screen.getByRole('main', { name: '资源' });
    expect(main.tagName).toBe('MAIN');
    expect(main.id).toBe('main-content');
    expect(main.tabIndex).toBe(-1);
    expect(main).not.toHaveAttribute('role');
    expect(screen.queryByRole('tabpanel')).toBeNull();
    // 2.6.6：页面 gutter 由内容框取代；框只做装饰，无 role/aria/tabindex。
    expectShellContentFrame(main, 'max-w-[var(--layout-content-max)]');
    unmount();

    const editor = renderShell('/r/1');
    const editorMain = screen.getByRole('main', { name: '资源编辑器' });
    expectShellContentFrame(editorMain, 'max-w-[var(--layout-editor-max)]');
    editor.unmount();
  });
});

describe('AppShell 编辑器与设置容器', () => {
  it('编辑器路由写 html[data-shell-editor]；离开编辑器路由后移除', () => {
    const list = renderShell('/');
    expect(document.documentElement.dataset.shellEditor).toBeUndefined();
    list.unmount();

    const editor = renderShell('/r/1');
    expect(document.documentElement.dataset.shellEditor).toBe('true');
    editor.unmount();
    expect(document.documentElement.dataset.shellEditor).toBeUndefined();

    const profile = renderShell('/profile/1');
    expect(document.documentElement.dataset.shellEditor).toBe('true');
    profile.unmount();
    expect(document.documentElement.dataset.shellEditor).toBeUndefined();
  });

  it('设置页不再由壳锁定视口高度，与普通页共用同一内容容器', () => {
    const settings = renderShell('/settings');
    const settingsClass = screen.getByTestId('shell-content').className;
    expect(settingsClass).not.toContain('min-[1024px]');
    expect(settingsClass).not.toContain('max-[1023px]');
    settings.unmount();

    renderShell('/');
    expect(screen.getByTestId('shell-content').className).toBe(settingsClass);
  });
});

describe('AppShell 订阅编辑页', () => {
  it('使用编辑器宽容器', () => {
    renderShell('/subscriptions/sub-home');
    const subscriptionMain = screen.getByRole('main', { name: '编辑代理订阅' });
    expect((subscriptionMain.firstElementChild as HTMLElement).className).toContain(
      'max-w-[var(--layout-editor-max)]',
    );
  });
});

describe('AppShell 侧栏与顶栏', () => {
  it('浮动玻璃菜单卡分 4 组、保留 6 个一级项，底部只放版本', () => {
    renderShell('/');
    const sidebar = screen.getByTestId('shell-sidebar');
    expect(sidebar.tagName).toBe('ASIDE');
    // 2.6.1 壳层 v4：卡为 body 内 sticky，几何由 --layout-shell-* token 决定。
    expect(sidebar.className).toContain('sd-shell-card');
    expect(sidebar.className).toContain('hidden');
    expect(sidebar.className).toContain('lg:flex');
    expect(sidebar.className).toMatch(/p-(3|2\.5)/);
    expect(sidebar.className).not.toContain('inset-y-0');

    const groups = within(sidebar).getAllByRole('group');
    expect(groups.map((group) => group.getAttribute('aria-label'))).toEqual([
      '资源与聚合',
      'AI',
      '运行',
      '系统',
    ]);
    for (const key of ['resources', 'aggregates', 'ai', 'services', 'logs', 'settings']) {
      expect(within(sidebar).getByTestId(`sidebar-${key}`), key).toBeInTheDocument();
    }
    expect(within(sidebar).getByText(`v${MOCK_VERSION}`)).toBeInTheDocument();
    // 主题/账号统一在顶栏，不再重复在侧栏底部。
    expect(within(sidebar).queryByRole('button', { name: /切换主题/ })).toBeNull();
  });

  it('body 内顺序为侧栏→内容；无会话标签条/tablist；品牌不再用负 margin 对齐', () => {
    renderShell('/');
    const body = screen.getByTestId('shell-body');
    const order = [...body.children].map((node) => node.getAttribute('data-testid'));
    expect(order).toEqual(['shell-sidebar', 'shell-content']);
    expect(screen.queryByTestId('shell-tabbar')).toBeNull();
    expect(screen.queryByRole('tablist', { name: '页面标签' })).toBeNull();

    // 品牌胶囊在顶栏，侧栏不再有品牌链接；负 margin 对齐已移除。
    const topbar = screen.getByTestId('shell-topbar');
    const brand = within(topbar).getByRole('link', { name: 'subdeck 首页' });
    expect(brand.className).not.toContain('-ml-');
    const sidebar = screen.getByTestId('shell-sidebar');
    expect(within(sidebar).queryByRole('link', { name: 'subdeck 首页' })).toBeNull();
    expect(within(sidebar).queryByTestId('brand-wordmark')).toBeNull();
    expect(within(sidebar).queryByTestId('brand-logo')).toBeNull();
  });

  it('顶栏通栏 + 居中 frame，内部品牌/折叠/面包屑/主题与 body 同左缘', () => {
    renderShell('/');
    const topbar = screen.getByTestId('shell-topbar');
    expect(topbar.className).not.toContain('px-4');
    expect(topbar.className).not.toContain('xl:px-6');
    const frame = topbar.firstElementChild as HTMLElement;
    expect(frame.className).toContain('sd-shell-frame');
    expect(frame.className).toContain('items-center');
    expect(within(frame).getByTestId('shell-breadcrumb')).toBeInTheDocument();
    expect(within(frame).getByTestId('sidebar-collapse')).toBeInTheDocument();
    expect(within(frame).getByRole('button', { name: /切换主题/ })).toBeInTheDocument();
  });
});

describe('AppShell 菜单内容', () => {
  it('≥1200 可展开侧栏：显示分组名、菜单描述与计数', () => {
    mockWide();
    renderShell('/');

    const sidebar = screen.getByTestId('shell-sidebar');
    expect(screen.getByTestId('sidebar-resources')).toHaveTextContent('资源');
    expect(screen.getByTestId('sidebar-aggregates')).toHaveTextContent('聚合');
    for (const label of ['资源与聚合', 'AI', '助手', '运行', '系统', '设置']) {
      expect(sidebar).toHaveTextContent(label);
    }
    // 02-ui §15.4.1：6 项中文描述（第二行）。
    for (const description of [
      '规则、TVBox、书源、AI 模型',
      '公开链接与接入',
      '对话与工具',
      '家庭服务与客户端',
      '流量、用量与审计',
      '服务、通知与外观',
    ]) {
      expect(sidebar).toHaveTextContent(description);
    }
    expect(within(sidebar).getByText(`v${MOCK_VERSION}`)).toBeInTheDocument();
    expect(document.documentElement.dataset.sidebar).toBe('expanded');
  });
});

describe('AppShell 顶栏与面包屑', () => {
  it('顶栏 64 + 面包屑 + 折叠按钮；折叠后写 data-sidebar=rail', () => {
    mockWide();
    renderShell('/');

    const topbar = screen.getByTestId('shell-topbar');
    expect(topbar.tagName).toBe('HEADER');
    // 2.6.3：顶栏是固定壳层静态行，不再 sticky。
    expect(topbar.className).not.toContain('sticky');
    expect(topbar.className).toContain('h-[var(--layout-appbar)]');
    expect(topbar.className).toContain('z-[var(--z-appbar)]');

    const breadcrumb = within(topbar).getByTestId('shell-breadcrumb');
    expect(breadcrumb.tagName).toBe('NAV');
    expect(breadcrumb).toHaveAttribute('aria-label', '面包屑');
    expect(within(breadcrumb).getByRole('link', { name: '首页' })).toHaveAttribute('href', '/');
    expect(within(breadcrumb).getByText('资源')).toHaveAttribute('aria-current', 'page');
    expect(within(topbar).getByRole('button', { name: /切换主题/ })).toBeInTheDocument();

    const collapse = screen.getByTestId('sidebar-collapse');
    expect(collapse).toHaveAttribute('aria-expanded', 'true');
    expect(collapse).toHaveAttribute('aria-controls', 'shell-sidebar');
    expect(collapse.className).toContain('hidden');
    expect(collapse.className).toContain('xl:inline-flex');

    fireEvent.click(collapse);
    expect(document.documentElement.dataset.sidebar).toBe('rail');
    expect(screen.getByTestId('sidebar-collapse')).toHaveAttribute('aria-expanded', 'false');
  });

  it('面包屑按路由给出祖先与当前项', () => {
    const cases: [string, string][] = [
      ['/rules/proxy', '首页/资源/规则/代理规则'],
      ['/aggregates?kind=ai', '首页/聚合/AI 聚合'],
      ['/settings', '首页/设置'],
      ['/logs', '首页/统计与日志'],
    ];
    for (const [route, expected] of cases) {
      const { unmount } = renderShell(route);
      expect(screen.getByTestId('shell-breadcrumb').textContent, route).toBe(expected);
      unmount();
    }
  });
});

describe('AppShell 移动顶栏', () => {
  it('移动顶栏：品牌/当前页，详情页改为返回，无壳底部品牌重复', () => {
    const list = renderShell('/');
    const mobile = screen.getByTestId('mobile-topbar');
    expect(mobile.className).not.toContain('sticky');
    expect(mobile.className).toContain('lg:hidden');
    expect(within(mobile).getByRole('link', { name: 'subdeck 首页' })).toBeInTheDocument();
    expect(within(mobile).getByText('资源')).toBeInTheDocument();
    list.unmount();

    const detail = renderShell('/profile/1');
    const mobileDetail = screen.getByTestId('mobile-topbar');
    expect(within(mobileDetail).getByRole('link', { name: '返回' })).toHaveAttribute(
      'href',
      '/aggregates',
    );
    expect(within(mobileDetail).getByText('整包编辑器')).toBeInTheDocument();
    expect(within(mobileDetail).queryByRole('link', { name: 'subdeck 首页' })).toBeNull();
    detail.unmount();
  });
});

describe('AppShell 页脚', () => {
  it('≥900 壳底静态行 48 通栏玻璃页脚；<900 常驻静态 56–72，内部居中 frame', () => {
    renderShell();
    const footer = screen.getByTestId('shell-footer');

    expect(footer.tagName).toBe('FOOTER');
    expect(footer).toHaveAttribute('role', 'contentinfo');
    expect(footer.className).toContain('mt-auto');
    expect(footer.className).toContain('z-[var(--z-footer)]');
    expect(footer.className).toContain('sd-chrome');
    expect(footer.className).not.toContain('max-lg:static');
    expect(footer.className).not.toContain('max-lg:fixed');
    expect(footer.className).toContain('max-lg:min-h-[var(--layout-footer-mobile)]');
    // 2.6.3：页脚是固定壳层末行，不再 fixed 到视口。
    expect(footer.className).not.toContain('lg:fixed');
    expect(footer.className).not.toContain('lg:inset-x-0');
    expect(footer.className).not.toContain('lg:bottom-0');
    expect(footer.className).not.toContain('lg:left-[var(--layout-shell)]');
    expect(footer.className).toContain(
      'lg:h-[calc(var(--layout-footer)+env(safe-area-inset-bottom))]',
    );
    expect(footer.className).not.toContain('bottom-[calc(var(--layout-bottomnav)');

    const inner = footer.firstElementChild as HTMLElement;
    expect(inner.className).toContain('sd-shell-frame');
    expect(inner.className).not.toContain('mx-auto');
    expect(inner.className).not.toContain('max-w-');
    expect(inner.className).not.toContain('px-4');
    expect(inner.className).toContain('h-full');
    expect(inner.className).toContain('flex-col');
    expect(inner.className).toContain('lg:flex-row');
    expect(inner.className).toContain('lg:items-center');
    expect(inner.className).toContain('lg:justify-between');
    expect(within(footer).getByTestId('shell-footer-version')).toHaveTextContent(
      `v${MOCK_VERSION}`,
    );
  });
});

describe('AppShell 页脚备案与品牌', () => {
  it('备案链接单行省略但保留全文 title/aria-label，品牌组不被压缩', () => {
    renderShell();
    const footer = screen.getByTestId('shell-footer');
    for (const [testId, value] of [
      ['shell-footer-icp', '渝ICP备00000000号-1'],
      ['shell-footer-police', '渝公网安备00000000000000'],
    ] as const) {
      const link = screen.getByTestId(testId);
      expect(link.className).toContain('min-w-0');
      expect(link.className).toContain('truncate');
      expect(link).toHaveAttribute('title', value);
      expect(link).toHaveAttribute('aria-label', value);
      expect(link).toHaveAttribute('target', '_blank');
      expect(link.getAttribute('rel')).toContain('noreferrer');
      expect(link.getAttribute('rel')).toContain('noopener');
      expect(link.textContent).toBe(value);
    }
    expect(screen.getByTestId('shell-footer-icp')).toHaveAttribute(
      'href',
      'https://beian.miit.gov.cn/',
    );
    expect(screen.getByTestId('shell-footer-police')).toHaveAttribute(
      'href',
      'https://beian.mps.gov.cn/',
    );

    const description = within(footer).getByText('本地部署 · 数据仅在服务器留存');
    expect(description.className).toContain('truncate');
    expect(description.className).toContain('min-w-0');
    expect(description.className).not.toContain('lg:shrink-0');
    expect(within(footer).getByTestId('brand-wordmark')).toHaveTextContent('subdeck');
    expect(within(footer).getByTestId('brand-wordmark').className).toContain('shrink-0');
    expect(within(footer).getByTestId('brand-logo')).toHaveAttribute('width', '20');
    expect(within(footer).getByText(`v${MOCK_VERSION}`).className).toContain('shrink-0');
  });
});

describe('AppShell 移动底栏', () => {
  it('底栏高度使用 layout token 与安全区', () => {
    renderShell();
    const mobileNav = screen.getByRole('navigation', { name: '移动主导航' });

    expect(mobileNav.className).toContain(
      'h-[calc(var(--layout-bottomnav)+env(safe-area-inset-bottom))]',
    );
    expect(mobileNav.className).toContain('lg:hidden');
  });
});

describe('壳品牌链接可访问名称', () => {
  it('移动顶栏品牌链接的 aria-label 包含可见文本', () => {
    renderShell();
    const links = screen.getAllByRole('link', { name: 'subdeck 首页' });
    expect(links).toHaveLength(2);
    for (const link of links) {
      expect(link).toHaveAttribute('aria-label', 'subdeck 首页');
    }
  });
});
