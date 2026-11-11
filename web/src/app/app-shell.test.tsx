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
      version: '1.34.1',
      icpNumber: '',
      policeNumber: '',
    },
  }),
  useResources: () => ({ isPending: false, isError: false, data: { items: [] } }),
  useAggregates: () => ({ isPending: false, isError: false, data: { items: [] } }),
}));

import { AppShell } from './app-shell';

function renderShell() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <MemoryRouter initialEntries={['/']}>
          <AppShell />
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

describe('AppShell 壳高度模型', () => {
  beforeEach(() => {
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  });

  it('移动端内层承担顶栏 + 底栏安全区留白，桌面端用 100dvh 减顶栏', () => {
    renderShell();
    const content = screen.getByTestId('shell-content');

    expect(content.className).toContain('min-h-dvh');
    expect(content.className).toContain('pt-[calc(var(--layout-appbar)+env(safe-area-inset-top))]');
    expect(content.className).toContain(
      'pb-[calc(var(--layout-bottomnav)+env(safe-area-inset-bottom))]',
    );
    expect(content.className).toContain('lg:min-h-[calc(100dvh-var(--layout-appbar))]');
    expect(content.className).toContain('lg:pt-0');
    expect(content.className).toContain('lg:pb-0');
  });

  it('main 不再重复底栏留白，只保留页面级 16px', () => {
    renderShell();
    const main = screen.getByRole('main');

    expect(main.className).toContain('pb-4');
    expect(main.className).toContain('lg:pb-0');
    expect(main.className).not.toContain('60px');
    expect(main.className).not.toContain('env(safe-area-inset-bottom)');
  });

  it('页脚贴内容末端并保留 footer 最小高度', () => {
    renderShell();
    const footer = document.querySelector('footer');

    expect(footer).not.toBeNull();
    expect(footer?.className).toContain('mt-auto');
    expect(footer?.className).toContain('min-h-[var(--layout-footer)]');
  });

  it('底栏高度使用 layout token 与安全区', () => {
    renderShell();
    const mobileNav = screen.getByRole('navigation', { name: '移动主导航' });

    expect(mobileNav.className).toContain(
      'h-[calc(var(--layout-bottomnav)+env(safe-area-inset-bottom))]',
    );
  });
});
