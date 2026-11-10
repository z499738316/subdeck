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

describe('ResourcesPageList states', () => {
  it('renders eight skeleton cards while loading', async () => {
    const container = await renderList({ loading: true });
    const loading = container.querySelector('[data-testid="state-loading"]');
    expect(loading).not.toBeNull();
    expect(loading?.children).toHaveLength(8);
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
  });

  it('renders the filtered empty state with clear action', async () => {
    const container = await renderList({ query: 'zzz' });
    expect(container.textContent).toContain('没有匹配的资源');
    expect(container.textContent).toContain('清除筛选');
  });
});

describe('ResourcesPageList views', () => {
  it('renders cards in grid view', async () => {
    const container = await renderList({ items: [resource] });
    const card = container.querySelector('[data-testid="card-raw-101"]');
    expect(card).not.toBeNull();
    expect(card?.textContent).toContain('演示配置');
    expect(card?.textContent).toContain('/raw/demo.txt');
  });

  it('renders the data table in table view', async () => {
    const container = await renderList({ items: [resource], view: 'table' });
    expect(container.querySelector('[data-testid="resource-table"]')).not.toBeNull();
    expect(container.textContent).toContain('演示配置');
  });
});
