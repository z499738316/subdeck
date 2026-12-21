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

function mockRenamedMenuItems(): void {
  mocks.extensionsPlugins.mockResolvedValue({
    data: {
      items: [
        makeSummary({
          id: 'zz-b',
          name: 'B 插件',
          displayName: '乙名显示',
          enabled: true,
          hasUi: true,
          menu: { label: 'B 菜单', icon: 'server' },
        }),
        makeSummary({
          id: 'zz-a',
          name: 'A 插件',
          enabled: true,
          hasUi: true,
          menu: { label: '甲名菜单', icon: 'server' },
        }),
        makeSummary({
          id: 'zz-tie',
          name: 'C 插件',
          displayName: '同名显示',
          enabled: true,
          hasUi: true,
          menu: { label: '同名', icon: 'server' },
        }),
        makeSummary({
          id: 'zz-tie-b',
          name: 'D 插件',
          displayName: '同名显示',
          enabled: true,
          hasUi: true,
          menu: { label: '同名', icon: 'server' },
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

it('只显示 enabled 且有 menu+ui 的插件并纯文本渲染标签（排序键见显示名用例）', async () => {
  mockPluginMenuItems();
  renderNav();
  expect(await screen.findByTestId('sidebar-plugin-zz-a')).toBeInTheDocument();
  const group = extensionGroup();
  expect(within(group).getByTestId('sidebar-plugins')).toHaveAttribute('href', '/plugins');
  const labels = within(group)
    .getAllByRole('link')
    .map((link) => link.textContent || '');
  expect(labels.some((text) => text.includes('A 菜单'))).toBe(true);
  expect(labels.some((text) => text.includes('<b>B 菜单</b>'))).toBe(true);
  expect(labels.some((text) => text.includes('隐藏菜单'))).toBe(false);
  expect(labels.some((text) => text.includes('无UI菜单'))).toBe(false);
  expect(group.querySelector('b')).toBeNull();
});

it('显示名跟随：菜单文字与排序键取 displayName（无显示名回 menu.label，再回 name），同名按 id', async () => {
  mockRenamedMenuItems();
  renderNav();
  await screen.findByTestId('sidebar-plugin-zz-tie');
  const group = extensionGroup();
  const links = within(group).getAllByRole('link');
  const tokens = links.map((link) => link.textContent || '');
  const yi = tokens.findIndex((text) => text.includes('乙名显示'));
  const jia = tokens.findIndex((text) => text.includes('甲名菜单'));
  const tieIndexes = tokens.reduce<number[]>(
    (acc, text, index) => (text.includes('同名显示') ? [...acc, index] : acc),
    [],
  );
  expect(yi).toBeGreaterThanOrEqual(0);
  expect(jia).toBeGreaterThanOrEqual(0);
  // 「甲名菜单」(jia3) 按显示名 zh-CN 排序在「乙名显示」(yi3) 之前。
  expect(jia).toBeLessThan(yi);
  // 同显示名 tie 按插件 id：zz-tie 在 zz-tie-b 之前。
  expect(tieIndexes.length).toBe(2);
  expect(tieIndexes[0]).toBeLessThan(tieIndexes[1]);
  // 无显示名的 zz-a：文字回 menu.label「甲名菜单」；有显示名的 zz-b：文字为「乙名显示」。
  expect(screen.getByTestId('sidebar-plugin-zz-b').textContent).toContain('乙名显示');
  expect(screen.getByTestId('sidebar-plugin-zz-b').getAttribute('title')).toBe('乙名显示');
});

it('无显示名时菜单名与 title 回 menu.label（清空恢复默认同口径）', async () => {
  mocks.extensionsPlugins.mockResolvedValue({
    data: {
      items: [
        makeSummary({
          id: 'zz-a',
          name: 'A 插件',
          displayName: null,
          enabled: true,
          hasUi: true,
          menu: { label: 'A 菜单', icon: 'server' },
        }),
      ],
      stats: { installed: 1, running: 0, stopped: 1, updatable: 0, error: 0, needsConfig: 0 },
    },
  });
  renderNav();
  const link = await screen.findByTestId('sidebar-plugin-zz-a');
  expect(link.textContent).toContain('A 菜单');
  expect(link.getAttribute('title')).toBe('A 菜单');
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
