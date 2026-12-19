import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { makeSummary } from '@/test/plugin-fixtures';

const mocks = vi.hoisted(() => ({ extensionsPlugins: vi.fn() }));
vi.mock('@/lib/api', () => ({ api: mocks }));

import { ShellNav } from './shell-nav';

function renderNav() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <MemoryRouter initialEntries={['/']}>
          <ShellNav
            counts={{
              resources: '1',
              aggregates: '2',
              resourcesFailed: false,
              aggregatesFailed: false,
            }}
            expanded
          />
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

function mockPluginMenuItems(): void {
  mocks.extensionsPlugins.mockResolvedValue({
    data: {
      items: [
        makeSummary({
          id: 'zz-b',
          name: 'B 插件',
          enabled: true,
          hasUi: true,
          menu: { label: '<b>B 菜单</b>', icon: 'unknown' },
        }),
        makeSummary({
          id: 'zz-a',
          name: 'A 插件',
          enabled: true,
          hasUi: true,
          menu: { label: 'A 菜单', icon: 'server' },
        }),
        makeSummary({
          id: 'zz-disabled',
          name: '已禁用',
          enabled: false,
          hasUi: true,
          menu: { label: '隐藏菜单', icon: 'server' },
        }),
        makeSummary({
          id: 'zz-noui',
          name: '无 UI',
          enabled: true,
          hasUi: false,
          menu: { label: '无UI菜单', icon: 'server' },
        }),
      ],
      stats: { installed: 4, running: 0, stopped: 4, updatable: 0, error: 0, needsConfig: 0 },
    },
  });
}

function extensionGroup(): HTMLElement {
  return screen
    .getAllByTestId('sidebar-group')
    .find((node) => node.getAttribute('aria-label') === '扩展') as HTMLElement;
}

it('只显示 enabled 且有 menu+ui 的插件，按名称排序并纯文本渲染标签', async () => {
  mockPluginMenuItems();
  renderNav();
  expect(await screen.findByTestId('sidebar-plugin-zz-a')).toBeInTheDocument();
  const group = extensionGroup();
  expect(within(group).getByTestId('sidebar-plugins')).toHaveAttribute('href', '/plugins');
  const links = within(group).getAllByRole('link');
  const labels = links.map((link) => link.textContent || '');
  expect(labels.some((text) => text.includes('A 菜单'))).toBe(true);
  expect(labels.some((text) => text.includes('<b>B 菜单</b>'))).toBe(true);
  expect(labels.some((text) => text.includes('隐藏菜单'))).toBe(false);
  expect(labels.some((text) => text.includes('无UI菜单'))).toBe(false);
  expect(links.findIndex((link) => link.textContent?.includes('A 菜单'))).toBeLessThan(
    links.findIndex((link) => link.textContent?.includes('B 菜单')),
  );
  expect(group.querySelector('b')).toBeNull();
});

it('菜单样式复用原生一级菜单类，未知图标回退 puzzle', async () => {
  mockPluginMenuItems();
  renderNav();
  await screen.findByTestId('sidebar-plugin-zz-a');
  expect(screen.getByTestId('sidebar-resources').className).toContain('sd-nav-item');
  expect(screen.getByTestId('sidebar-plugin-zz-a').className).toContain('sd-nav-item');
  const unknownIcon = screen.getByTestId('sidebar-plugin-zz-b').querySelector('svg');
  const knownIcon = screen.getByTestId('sidebar-plugin-zz-a').querySelector('svg');
  expect(unknownIcon?.getAttribute('class')).toContain('lucide-puzzle');
  expect(knownIcon?.getAttribute('class')).toContain('lucide-server');
});
