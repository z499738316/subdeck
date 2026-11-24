import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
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

const MOCK_VERSION = '0.0.0-test';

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
    expect(footer.textContent).toContain(`v${MOCK_VERSION}`);
    expect(screen.getByTestId('shell-footer-icp')).toHaveAttribute(
      'href',
      'https://beian.miit.gov.cn/',
    );
    expect(screen.getByTestId('shell-footer-police')).toHaveAttribute(
      'href',
      'https://beian.mps.gov.cn/',
    );
  });
});

describe('AppShell 页脚固定高度与超长备案号', () => {
  it('页脚高度固定 56/40，不再由备案号内容撑高', () => {
    renderShell();
    const footer = screen.getByTestId('shell-footer');

    expect(footer.className).toContain('h-[var(--layout-footer-mobile)]');
    expect(footer.className).toContain(
      'lg:h-[calc(var(--layout-footer)+env(safe-area-inset-bottom))]',
    );
    expect(footer.className).not.toContain('min-h-[');
    const inner = footer.firstElementChild as HTMLElement;
    expect(inner.className).toContain('h-full');
    expect(inner.className).toContain('flex-col');
    expect(inner.className).toContain('lg:flex-row');
    expect(inner.className).toContain('lg:items-center');
  });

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
    const description = within(footer).getByText('本地部署 · 数据仅在服务器留存');
    expect(description.className).toContain('truncate');
    expect(description.className).toContain('lg:shrink-0');
    for (const label of ['订阅控制台', 'Sub-Deck', `v${MOCK_VERSION}`]) {
      expect(within(footer).getByText(label).className).toContain('shrink-0');
    }
  });
});

describe('AppShell 底栏高度', () => {
  it('底栏高度使用 layout token 与安全区', () => {
    renderShell();
    const mobileNav = screen.getByRole('navigation', { name: '移动主导航' });

    expect(mobileNav.className).toContain(
      'h-[calc(var(--layout-bottomnav)+env(safe-area-inset-bottom))]',
    );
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
