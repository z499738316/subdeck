import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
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
import {
  closeShellTab,
  getShellSnapshot,
  resetShellTabs,
  setSidebar,
  syncShellTab,
} from './shell-store';
import { TabsBar } from './tabs-bar';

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

function LocationProbe() {
  const location = useLocation();
  return <span data-testid="location">{`${location.pathname}${location.search}`}</span>;
}

function renderTabsBar(route: string) {
  return render(
    <MemoryRouter initialEntries={[route]}>
      <TabsBar />
      <LocationProbe />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  resetShellTabs();
  setSidebar('expanded');
});

describe('AppShell 壳骨架', () => {
  it('根节点预留侧栏偏移与移动底栏留白；内容区只承担桌面页脚留白', () => {
    renderShell();
    const content = screen.getByTestId('shell-content');
    const shellRoot = content.parentElement as HTMLElement;

    expect(shellRoot.className).toContain('lg:pl-[var(--layout-shell)]');
    expect(shellRoot.className).toContain(
      'pb-[calc(var(--layout-bottomnav)+env(safe-area-inset-bottom))]',
    );
    expect(content.className).not.toContain('layout-bottomnav');
    expect(content.className).toContain(
      'lg:pb-[calc(var(--layout-footer)+env(safe-area-inset-bottom))]',
    );
    expect(content.className).not.toContain('min-h-dvh');
    expect(content.className).not.toContain('pt-[calc(var(--layout-appbar)');

    expect(shellRoot.className).toContain('min-h-dvh');
    expect(shellRoot.className).toContain('sd-shell-backdrop');
    expect(shellRoot.className).toContain('bg-bg');
    expect(shellRoot.className).toContain('lg:pl-[var(--layout-shell)]');
    expect(screen.getByRole('link', { name: '跳到主内容' })).toHaveAttribute(
      'href',
      '#main-content',
    );
  });

  it('main 是当前标签的 tabpanel：id/role/tabIndex/aria-label，编辑器用宽内容', () => {
    const { unmount } = renderShell('/');
    const main = screen.getByRole('tabpanel');
    expect(main.tagName).toBe('DIV');
    expect(main.id).toBe('main-content');
    expect(main.tabIndex).toBe(-1);
    expect(main.getAttribute('aria-label')).toBe('资源');
    const gutter = main.firstElementChild as HTMLElement;
    expect(gutter.className).toContain('sd-page-gutter');
    expect(gutter.className).toContain('max-w-[var(--layout-content-max)]');
    unmount();

    const editor = renderShell('/r/1');
    const editorMain = screen.getByRole('tabpanel');
    expect(editorMain.getAttribute('aria-label')).toBe('资源编辑器');
    expect((editorMain.firstElementChild as HTMLElement).className).toContain(
      'max-w-[var(--layout-editor-max)]',
    );
    editor.unmount();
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
  it('使用编辑器宽容器并归到代理订阅标签', () => {
    renderShell('/subscriptions/sub-home');
    const subscriptionMain = screen.getByRole('tabpanel');
    expect(subscriptionMain.getAttribute('aria-label')).toBe('编辑代理订阅');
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
    // 02-ui §15.3：卡不是 inset-y-0 全高，几何全部由 --layout-shell-* token 决定。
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

  it('浮动卡几何走 token：left/top/bottom/width/圆角/边框/阴影/玻璃；DOM 顺序顶栏→标签→侧栏', () => {
    renderShell('/');
    const sidebar = screen.getByTestId('shell-sidebar');
    expect(sidebar.className).toContain('sd-shell-card');

    const shellRoot = screen.getByTestId('shell-content').parentElement as HTMLElement;
    const order = [...shellRoot.children].map((node) => node.getAttribute('data-testid'));
    expect(order.indexOf('shell-topbar')).toBeGreaterThanOrEqual(0);
    expect(order.indexOf('shell-topbar')).toBeLessThan(order.indexOf('shell-sidebar'));
    expect(order.indexOf('shell-tabbar')).toBeLessThan(order.indexOf('shell-sidebar'));
    expect(order.indexOf('shell-sidebar')).toBeLessThan(order.indexOf('shell-content'));

    // 品牌胶囊在顶栏，侧栏不再有品牌链接。
    const topbar = screen.getByTestId('shell-topbar');
    expect(
      within(topbar).getByRole('link', { name: '订阅控制台 Sub-Deck 首页' }),
    ).toBeInTheDocument();
    expect(within(sidebar).queryByRole('link', { name: '订阅控制台 Sub-Deck 首页' })).toBeNull();
    expect(within(sidebar).queryByText('SUB-DECK')).toBeNull();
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
    expect(topbar.className).toContain('sticky');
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
    expect(mobile.className).toContain('sticky');
    expect(mobile.className).toContain('lg:hidden');
    expect(
      within(mobile).getByRole('link', { name: '订阅控制台 Sub-Deck 首页' }),
    ).toBeInTheDocument();
    expect(within(mobile).getByText('资源')).toBeInTheDocument();
    list.unmount();

    const detail = renderShell('/profile/1');
    const mobileDetail = screen.getByTestId('mobile-topbar');
    expect(within(mobileDetail).getByRole('link', { name: '返回' })).toHaveAttribute(
      'href',
      '/aggregates',
    );
    expect(within(mobileDetail).getByText('整包编辑器')).toBeInTheDocument();
    expect(
      within(mobileDetail).queryByRole('link', { name: '订阅控制台 Sub-Deck 首页' }),
    ).toBeNull();
    detail.unmount();
  });
});

describe('AppShell 会话标签条', () => {
  it('当前路由重建标签：tablist / tab / aria-controls 关联 main', () => {
    renderShell('/settings');

    const tabbar = screen.getByTestId('shell-tabbar');
    expect(tabbar.className).toContain('sticky');
    expect(tabbar.className).toContain('h-[var(--layout-tabbar)]');
    expect(tabbar.className).toContain('z-[var(--z-tabs)]');
    const tablist = within(tabbar).getByRole('tablist', { name: '页面标签' });

    const tab = within(tablist).getByRole('tab', { name: '设置' });
    expect(tab).toHaveAttribute('aria-selected', 'true');
    expect(tab).toHaveAttribute('aria-controls', 'main-content');
    expect(tab).toHaveAttribute('href', '/settings');
    expect(within(tabbar).getByTestId('action-close-tab-settings')).toBeInTheDocument();
    expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-label', '设置');
  });

  it('关闭非当前标签不跳转；关闭当前标签回右邻，否则左邻，否则首页', () => {
    syncShellTab('/', '', '资源');
    syncShellTab('/logs', '?tab=traffic', '统计与日志');
    syncShellTab('/settings', '', '设置');
    // 重新激活中间的 /logs：右邻是 /settings，左邻是 /。
    syncShellTab('/logs', '?tab=traffic', '统计与日志');
    renderTabsBar('/logs');

    fireEvent.click(screen.getByTestId('action-close-tab-settings'));
    expect(screen.getByTestId('location')).toHaveTextContent('/logs');
    expect(screen.queryByTestId('tab-settings')).toBeNull();
    expect(screen.getByTestId('tab-logs')).toHaveAttribute('aria-selected', 'true');

    // 关闭当前标签：无右邻时落到左邻。
    fireEvent.click(screen.getByTestId('action-close-tab-logs'));
    expect(screen.getByTestId('location')).toHaveTextContent(/^\/$/);
    expect(screen.queryByTestId('tab-logs')).toBeNull();
  });

  it('关闭最后一个当前标签回到首页', () => {
    syncShellTab('/settings', '', '设置');
    renderTabsBar('/settings');

    fireEvent.click(screen.getByTestId('action-close-tab-settings'));
    expect(screen.getByTestId('location')).toHaveTextContent(/^\/$/);
    expect(getShellSnapshot().tabs).toHaveLength(0);
  });
});

describe('AppShell 标签状态与上限', () => {
  it('/stats 归并到 /logs；最多 8 个，超限淘汰最久未用的非当前标签', () => {
    syncShellTab('/logs', '?tab=traffic', '统计与日志');
    syncShellTab('/stats', '?tab=ai', '统计与日志');
    let snapshot = getShellSnapshot();
    expect(snapshot.tabs).toHaveLength(1);
    expect(snapshot.tabs[0]).toMatchObject({
      key: '/logs',
      title: '统计与日志',
      url: '/logs?tab=ai',
    });

    resetShellTabs();
    for (let index = 0; index < 8; index += 1) {
      syncShellTab(`/r/${index}`, '', `资源 ${index}`);
    }
    expect(getShellSnapshot().tabs).toHaveLength(8);
    syncShellTab('/r/8', '', '资源 8');
    snapshot = getShellSnapshot();
    const keys = snapshot.tabs.map((tab) => tab.key);
    expect(keys).toHaveLength(8);
    expect(keys).not.toContain('/r/0');
    expect(keys).toContain('/r/8');
    expect(snapshot.activeKey).toBe('/r/8');

    // 关闭不存在的标签返回首页，不抛错。
    expect(closeShellTab('/missing')).toBe('/');

    // 关闭当前标签优先落右邻。
    resetShellTabs();
    syncShellTab('/', '', '资源');
    syncShellTab('/logs', '', '统计与日志');
    syncShellTab('/settings', '', '设置');
    syncShellTab('/logs', '', '统计与日志');
    expect(closeShellTab('/logs')).toBe('/settings');
  });

  it('标签标题截断，关闭入口为 tab 内 aria-hidden 的鼠标控件（Delete 键关闭）', () => {
    syncShellTab('/r/1', '', '资源 1');
    renderTabsBar('/r/1');
    const tab = screen.getByTestId('tab-r-1');
    expect(tab.className).toContain('max-w-[200px]');
    const close = screen.getByTestId('action-close-tab-r-1');
    expect(close.tagName).toBe('SPAN');
    expect(close).toHaveAttribute('aria-hidden', 'true');
    expect(tab.contains(close)).toBe(true);
    fireEvent.keyDown(tab, { key: 'Delete' });
    expect(screen.queryByTestId('tab-r-1')).toBeNull();
  });
});

describe('AppShell 聚合标签归并', () => {
  it('聚合子路由归并为一个标签，URL 跟随当前详情地址', () => {
    syncShellTab('/aggregates', '?kind=ai', '聚合');
    syncShellTab('/aggregates/mcp/12', '', 'MCP 聚合详情');
    syncShellTab('/profile/7', '?tab=basic', '整包编辑器');
    let snapshot = getShellSnapshot();
    expect(snapshot.tabs).toHaveLength(1);
    expect(snapshot.tabs[0]).toMatchObject({
      key: '/aggregates',
      title: '整包编辑器',
      url: '/profile/7?tab=basic',
    });
    expect(snapshot.activeKey).toBe('/aggregates');

    // 尾斜杠归一化后仍是同一个标签，不重复新增。
    syncShellTab('/aggregates/', '', '聚合');
    snapshot = getShellSnapshot();
    expect(snapshot.tabs).toHaveLength(1);
    expect(snapshot.tabs[0].url).toBe('/aggregates/');
  });
});

describe('AppShell 页脚', () => {
  it('≥900 固定 40 并左偏移 shell；<900 改为内容末尾静态块（最小高 48）', () => {
    renderShell();
    const footer = screen.getByTestId('shell-footer');

    expect(footer.tagName).toBe('FOOTER');
    expect(footer).toHaveAttribute('role', 'contentinfo');
    expect(footer.className).toContain('mt-auto');
    expect(footer.className).toContain('z-[var(--z-footer)]');
    expect(footer.className).toContain('sd-chrome');
    expect(footer.className).toContain('max-lg:static');
    expect(footer.className).toContain('max-lg:min-h-[var(--layout-footer-mobile)]');
    expect(footer.className).not.toContain('max-lg:fixed');
    expect(footer.className).toContain('lg:fixed');
    expect(footer.className).toContain('lg:inset-x-0');
    expect(footer.className).toContain('lg:bottom-0');
    expect(footer.className).toContain('lg:left-[var(--layout-shell)]');
    expect(footer.className).toContain(
      'lg:h-[calc(var(--layout-footer)+env(safe-area-inset-bottom))]',
    );
    // 移动端不再给底栏留 fixed 偏移。
    expect(footer.className).not.toContain('bottom-[calc(var(--layout-bottomnav)');

    const inner = footer.firstElementChild as HTMLElement;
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
    for (const label of ['订阅控制台', 'SUB-DECK', `v${MOCK_VERSION}`]) {
      expect(within(footer).getByText(label).className).toContain('shrink-0');
    }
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
  it('侧栏与移动顶栏品牌链接的 aria-label 均包含可见文本', () => {
    renderShell();
    const links = screen.getAllByRole('link', { name: '订阅控制台 Sub-Deck 首页' });
    expect(links).toHaveLength(2);
    for (const link of links) {
      expect(link).toHaveAttribute('aria-label', '订阅控制台 Sub-Deck 首页');
    }
  });
});
