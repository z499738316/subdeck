import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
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
      version: '2.3.1',
      icpNumber: '渝ICP备00000000号-1',
      policeNumber: '渝公网安备00000000000000',
    },
  }),
  useResources: () => ({ isPending: false, isError: false, data: { items: [] } }),
  useAggregates: () => ({ isPending: false, isError: false, data: { items: [] } }),
}));

import { AppShell } from './app-shell';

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

beforeEach(() => {
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
});

describe('AppShell 壳高度模型', () => {
  it('移动端内层承担顶栏 + 页脚 + 底栏安全区留白，桌面端用 100dvh 减顶栏', () => {
    renderShell();
    const content = screen.getByTestId('shell-content');

    expect(content.className).toContain('min-h-dvh');
    expect(content.className).toContain('pt-[calc(var(--layout-appbar)+env(safe-area-inset-top))]');
    expect(content.className).toContain(
      'pb-[calc(var(--layout-footer-mobile)+var(--layout-bottomnav)+env(safe-area-inset-bottom))]',
    );
    expect(content.className).toContain('lg:min-h-[calc(100dvh-var(--layout-appbar))]');
    expect(content.className).toContain('lg:pt-0');
    expect(content.className).toContain(
      'lg:pb-[calc(var(--layout-footer)+env(safe-area-inset-bottom))]',
    );
  });

  it('设置页 ≥1024 锁定视口高度，body 不产生整页滚动', () => {
    renderShell('/settings');
    const content = screen.getByTestId('shell-content');

    expect(content.className).toContain('max-[1023px]:min-h-dvh');
    expect(content.className).toContain('min-[1024px]:h-[calc(100dvh-var(--layout-appbar))]');
    expect(content.className).toContain('min-[1024px]:min-h-0');
    expect(content.className).not.toContain('lg:min-h-[calc(100dvh-var(--layout-appbar))]');
  });

  it('main 只保留页面级间距，不重复底栏/页脚留白', () => {
    renderShell();
    const main = screen.getByRole('main');

    expect(main.className).toContain('pb-4');
    expect(main.className).toContain('lg:pb-3');
    expect(main.className).not.toContain('60px');
    expect(main.className).not.toContain('env(safe-area-inset-bottom)');
  });
});

describe('AppShell 固定页脚与底栏', () => {
  it('页脚固定在视口底部、层级低于导航/侧栏/浮层', () => {
    renderShell();
    const footer = screen.getByTestId('shell-footer');

    expect(footer.className).toContain('fixed');
    expect(footer.className).toContain('inset-x-0');
    expect(footer.className).toContain('z-[var(--z-footer)]');
    expect(footer.className).toContain(
      'bottom-[calc(var(--layout-bottomnav)+env(safe-area-inset-bottom))]',
    );
    expect(footer.className).toContain('lg:bottom-0');
    expect(footer.className).toContain('lg:left-[var(--layout-rail)]');
    expect(footer.className).toContain('xl:left-[var(--layout-sidebar)]');
    expect(footer.className).not.toContain('mt-auto');
    expect(footer.textContent).toContain('v2.3.1');
    expect(screen.getByTestId('shell-footer-icp')).toHaveAttribute(
      'href',
      'https://beian.miit.gov.cn/',
    );
    expect(screen.getByTestId('shell-footer-police')).toHaveAttribute(
      'href',
      'https://beian.mps.gov.cn/',
    );
  });

  it('底栏高度使用 layout token 与安全区', () => {
    renderShell();
    const mobileNav = screen.getByRole('navigation', { name: '移动主导航' });

    expect(mobileNav.className).toContain(
      'h-[calc(var(--layout-bottomnav)+env(safe-area-inset-bottom))]',
    );
  });
});
