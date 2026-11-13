import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Resource } from '@/lib/api-types';
import { ResourcesPageList } from './resources-page-list';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type ListProps = Parameters<typeof ResourcesPageList>[0];

const resource = {
  id: 101,
  slug: 'demo',
  name: '演示配置',
  kind: 'raw',
  ruleType: '',
  description: '测试用通用文件',
  sourceUrl: '',
  sourceAutoUpdate: false,
  sourceError: '',
  ai: null,
  tvbox: null,
  enabled: true,
  revision: 1,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-02T00:00:00.000Z',
  publicPath: '/raw/demo.txt',
  stats: {},
} as unknown as Resource;

function baseProps(): ListProps {
  return {
    filter: 'all',
    query: '',
    aiType: 'all',
    items: [],
    loading: false,
    error: null,
    view: 'grid',
    baseUrl: 'https://example.com',
    handlers: {
      onToggle: vi.fn(),
      onDuplicate: vi.fn(),
      onSync: vi.fn(),
      onDelete: vi.fn(),
      onAvailability: vi.fn(),
      onAccess: vi.fn(),
    },
    onRetry: vi.fn(),
    onClear: vi.fn(),
    onCreate: vi.fn(),
  };
}

const mounted: (() => void)[] = [];

async function renderList(overrides: Partial<ListProps> = {}) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <MemoryRouter>
        <ResourcesPageList {...baseProps()} {...overrides} />
      </MemoryRouter>,
    );
  });
  mounted.push(() => {
    act(() => root.unmount());
    container.remove();
  });
  return container;
}

afterEach(() => {
  while (mounted.length) mounted.pop()?.();
});

it('renders six uniform skeleton cards while loading', async () => {
  const container = await renderList({ loading: true });
  const loading = container.querySelector('[data-testid="state-loading"]');
  expect(loading).not.toBeNull();
  expect(loading?.children).toHaveLength(6);
  expect(loading?.className).toContain('md:grid-cols-2');
  expect(loading?.className).toContain('xl:grid-cols-3');
  expect(loading?.className).not.toContain('grid-cols-12');
  expect(loading?.getAttribute('role')).toBe('status');
  expect(loading?.getAttribute('aria-busy')).toBe('true');
  expect(loading?.getAttribute('aria-label')).toBe('正在加载资源');
  for (const skeleton of Array.from(loading?.children ?? [])) {
    expect(skeleton.className).toContain('h-[var(--sd-card-h)]');
    expect(skeleton.className).not.toContain('min-h-[180px]');
    expect(skeleton.className).not.toContain('md:min-h-[200px]');
    expect(skeleton.getAttribute('aria-hidden')).toBe('true');
  }
});

it('renders the segmented error state with retry', async () => {
  const props = baseProps();
  const container = await renderList({
    error: new Error('boom'),
    onRetry: props.onRetry,
  });
  expect(container.querySelector('[data-testid="state-error"]')).not.toBeNull();
  expect(container.textContent).toContain('资源加载失败');
  expect(container.textContent).toContain('boom');
});

it('renders the first-resource empty state when nothing exists', async () => {
  const container = await renderList();
  expect(container.querySelector('[data-testid="state-empty"]')).not.toBeNull();
  expect(container.textContent).toContain('还没有资源');
  expect(container.querySelector('[data-testid="action-create-first-resource"]')).not.toBeNull();
  expect(container.querySelector('[data-testid="state-empty"] .sd-particles')).not.toBeNull();
  const panel = container.querySelector('[data-testid="empty-state-panel"]');
  expect(panel).not.toBeNull();
  expect(panel?.className).toContain('max-w-[640px]');
  expect(panel?.className).toContain('mx-auto');
  expect(panel?.parentElement?.className).toContain('justify-center');
});

it('renders a table skeleton instead of grid skeletons in table view', async () => {
  const container = await renderList({ loading: true, view: 'table' });
  expect(container.querySelector('[data-testid="state-loading"]')).toBeNull();
  expect(container.querySelector('[data-testid="resources-grid"]')).toBeNull();
  expect(container.querySelectorAll('[data-testid="card-raw-101"]')).toHaveLength(0);
  const skeleton = container.querySelector('[data-testid="resources-table-skeleton"]');
  expect(skeleton).not.toBeNull();
  expect(skeleton?.getAttribute('role')).toBe('status');
  expect(skeleton?.getAttribute('aria-busy')).toBe('true');
  expect(skeleton?.getAttribute('aria-label')).toBe('正在加载资源');
  expect(skeleton?.querySelector('[data-testid="resource-table"]')).not.toBeNull();
  expect(skeleton?.querySelector('table')).not.toBeNull();
  expect(skeleton?.querySelectorAll('tbody tr')).toHaveLength(5);
  expect(skeleton?.querySelectorAll('td [aria-hidden="true"]').length).toBeGreaterThan(0);
});

it('renders the filtered empty state with clear action', async () => {
  const container = await renderList({ query: 'zzz' });
  expect(container.textContent).toContain('没有匹配的资源');
  expect(container.textContent).toContain('清除筛选');
});

describe('ResourcesPageList views', () => {
  it('renders cards in grid view', async () => {
    const container = await renderList({ items: [resource] });
    const card = container.querySelector('[data-testid="card-raw-101"]');
    expect(card).not.toBeNull();
    expect(card?.textContent).toContain('演示配置');
    expect(card?.textContent).toContain('/raw/demo.txt');
  });

  it('uses an equal-width 1/2/3 column grid and renders every card as an article', async () => {
    for (const count of [3, 6, 20]) {
      const container = await renderList({
        items: Array.from({ length: count }, (_, index) => ({
          ...resource,
          id: 101 + index,
          name: `资源-${index}`,
          slug: `demo-${index}`,
        })) as never,
      });
      const grid = container.querySelector('[data-testid="resources-grid"]');
      expect(grid).not.toBeNull();
      expect(grid?.className).toContain('grid');
      expect(grid?.className).toContain('items-stretch');
      expect(grid?.className).toContain('md:grid-cols-2');
      expect(grid?.className).toContain('xl:grid-cols-3');
      expect(grid?.className).not.toContain('grid-cols-12');
      const articles = grid?.querySelectorAll('article') ?? [];
      expect(articles, `${count} 卡全部为 article`).toHaveLength(count);
      for (const article of Array.from(articles)) {
        expect(article.className).not.toContain('col-span');
        expect(article.className).toContain('sd-card');
        expect(article.className).toContain('sd-card-paper');
        expect(article.className).not.toContain('min-h-[180px]');
        expect(article.className).not.toContain('md:min-h-[200px]');
      }
      while (mounted.length) mounted.pop()?.();
    }
  });

  it('renders the data table in table view', async () => {
    const container = await renderList({ items: [resource], view: 'table' });
    expect(container.querySelector('[data-testid="resource-table"]')).not.toBeNull();
    expect(container.textContent).toContain('演示配置');
  });
});
