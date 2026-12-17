import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResourceSummary } from '@/lib/contracts/generated';
import { RESOURCE_CARD_GRID_CLASS } from '@/components/common/resource-card-grid';
import { ResourcesPageList } from './resources-page-list';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let desktopMatches = true;

function mediaQueryList(query: string, matches: boolean): MediaQueryList {
  return {
    matches,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  } as unknown as MediaQueryList;
}

function setViewport(desktop: boolean): void {
  desktopMatches = desktop;
}

beforeEach(() => {
  desktopMatches = true;
  vi.spyOn(window, 'matchMedia').mockImplementation((query: string) =>
    mediaQueryList(query, query === '(min-width: 900px)' ? desktopMatches : false),
  );
});

function expectSharedGridClass(element: Element | null): void {
  expect(element).not.toBeNull();
  for (const token of RESOURCE_CARD_GRID_CLASS.split(' ')) {
    expect(element?.classList.contains(token), `栅格包含共享类 ${token}`).toBe(true);
  }
}

type ListProps = Parameters<typeof ResourcesPageList>[0];

const resource: ResourceSummary = {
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
  stats: {},
};

function baseProps(): ListProps {
  return {
    filter: 'all',
    query: '',
    aiType: 'all',
    items: [],
    loading: false,
    error: null,
    view: 'grid',
    handlers: {
      onToggle: vi.fn(),
      onDuplicate: vi.fn(),
      onSync: vi.fn(),
      onDelete: vi.fn(),
      onAvailability: vi.fn(),
    },
    onRetry: vi.fn(),
    onClear: vi.fn(),
    onPageChange: vi.fn(),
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
  expectSharedGridClass(loading);
  expect(loading?.className).toContain('md:grid-cols-2');
  expect(loading?.className).toContain('xl:grid-cols-3');
  expect(loading?.className).not.toContain('grid-cols-12');
  expect(loading?.getAttribute('role')).toBe('status');
  expect(loading?.getAttribute('aria-busy')).toBe('true');
  expect(loading?.getAttribute('aria-label')).toBe('正在加载资源');
  for (const skeleton of Array.from(loading?.children ?? [])) {
    expect(skeleton.className).toContain('sd-card');
    expect(skeleton.className).not.toContain('min-h-[180px]');
    expect(skeleton.className).not.toContain('md:min-h-[200px]');
    expect(skeleton.getAttribute('aria-hidden')).toBe('true');
    // 严格 6 槽：头 / 标识 / 描述 / 数据 / 状态 / 操作。
    expect(skeleton.children).toHaveLength(6);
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

it('renders the first-resource empty state without a duplicate create button', async () => {
  const container = await renderList();
  expect(container.querySelector('[data-testid="state-empty"]')).not.toBeNull();
  expect(container.textContent).toContain('还没有资源。');
  expect(container.textContent).toContain('点击右上角 + 新建资源。');
  expect(container.querySelector('[data-testid="action-create-first-resource"]')).toBeNull();
  expect(container.querySelector('[data-testid="state-empty"] .sd-particles')).toBeNull();
  const panel = container.querySelector('[data-testid="empty-state-panel"]');
  expect(panel).not.toBeNull();
  expect(panel?.className).toContain('max-w-[560px]');
  expect(panel?.className).toContain('mx-auto');
  expect(panel?.parentElement?.getAttribute('data-testid')).toBe('state-empty');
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
  expect(container.textContent).toContain('没有匹配的结果。');
  expect(container.textContent).toContain('清除筛选');
});

it('空态不渲染重复新建入口，指引右上角 + 新建', async () => {
  const container = await renderList();
  expect(container.querySelector('[data-testid="action-create-first-resource"]')).toBeNull();
  expect(container.textContent).not.toContain('新建第一条资源');
  expect(container.textContent).toContain('点击右上角 + 新建资源。');

  const filtered = await renderList({ query: 'zzz' });
  expect(filtered.textContent).toContain('清除筛选');
  expect(filtered.querySelector('[data-testid="action-create-first-resource"]')).toBeNull();
});

it('成功且有数据时在列表下方渲染统一分页控件', async () => {
  const onPageChange = vi.fn();
  const container = await renderList({
    items: [resource],
    pagination: { page: 1, pageSize: 50, total: 120, totalPages: 3 },
    onPageChange,
  });
  const nav = container.querySelector('[data-testid="list-pagination"]');
  expect(nav).not.toBeNull();
  expect(nav?.textContent).toContain('共 120 个 · 第 1/3 页 · 每页 50 个');
  expect(container.querySelector('[data-testid="list-pagination-prev"]')).toBeDisabled();
  const next = container.querySelector<HTMLButtonElement>('[data-testid="list-pagination-next"]');
  expect(next).not.toBeNull();
  expect(next).toBeEnabled();
  await act(async () => {
    next?.click();
  });
  expect(onPageChange).toHaveBeenCalledWith(2);
});

it('单页只显示计数行，末页禁用下一页，上一页可返回', async () => {
  const single = await renderList({
    items: [resource],
    pagination: { page: 1, pageSize: 50, total: 3, totalPages: 1 },
  });
  const nav = single.querySelector('[data-testid="list-pagination"]');
  expect(nav?.textContent).toContain('共 3 个 · 每页 50 个');
  expect(nav?.textContent).not.toContain('第 1/1 页');
  expect(single.querySelector('[data-testid="list-pagination-prev"]')).toBeNull();
  expect(single.querySelector('[data-testid="list-pagination-next"]')).toBeNull();
  while (mounted.length) mounted.pop()?.();

  const onPageChange = vi.fn();
  const last = await renderList({
    items: [resource],
    pagination: { page: 3, pageSize: 50, total: 120, totalPages: 3 },
    onPageChange,
  });
  const prev = last.querySelector<HTMLButtonElement>('[data-testid="list-pagination-prev"]');
  expect(last.querySelector('[data-testid="list-pagination-next"]')).toBeDisabled();
  expect(prev).toBeEnabled();
  await act(async () => {
    prev?.click();
  });
  expect(onPageChange).toHaveBeenCalledWith(2);
});

it('加载/错误/空态不渲染分页控件', async () => {
  const pagination = { page: 1, pageSize: 50, total: 120, totalPages: 3 };
  const loading = await renderList({ loading: true, pagination });
  expect(loading.querySelector('[data-testid="list-pagination"]')).toBeNull();
  while (mounted.length) mounted.pop()?.();

  const error = await renderList({ error: new Error('boom'), pagination });
  expect(error.querySelector('[data-testid="list-pagination"]')).toBeNull();
  while (mounted.length) mounted.pop()?.();

  const empty = await renderList({ pagination: { ...pagination, total: 0, totalPages: 1 } });
  expect(empty.querySelector('[data-testid="list-pagination"]')).toBeNull();
});

describe('ResourcesPageList views', () => {
  it('renders cards in grid view', async () => {
    const container = await renderList({ items: [resource] });
    const card = container.querySelector('[data-testid="card-raw-101"]');
    expect(card).not.toBeNull();
    expect(card?.textContent).toContain('演示配置');
    expect(card?.textContent).toContain('自定义 · RAW');
    expect(card?.textContent).not.toContain('/raw/demo.txt');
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
      expectSharedGridClass(grid);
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

describe('ResourcesPageList <900 强制卡片栅格', () => {
  it('forces the card grid when view=table below 900px', async () => {
    setViewport(false);
    const container = await renderList({ items: [resource], view: 'table' });
    expect(container.querySelector('[data-testid="resource-table"]')).toBeNull();
    const grid = container.querySelector('[data-testid="resources-grid"]');
    expectSharedGridClass(grid);
    expect(container.querySelector('[data-testid="card-raw-101"]')).not.toBeNull();
  });

  it('uses the grid skeleton below 900px even when view=table', async () => {
    setViewport(false);
    const container = await renderList({ loading: true, view: 'table' });
    const loading = container.querySelector('[data-testid="state-loading"]');
    expect(loading).not.toBeNull();
    expect(loading?.children).toHaveLength(6);
    expectSharedGridClass(loading);
    expect(container.querySelector('[data-testid="resources-table-skeleton"]')).toBeNull();
    expect(container.querySelector('[data-testid="resource-table"]')).toBeNull();
  });
});

describe('ResourcesPageList 表格地址列', () => {
  it('AI 行显示主机名+路径，可见文字与 title 都不带参数；空地址显示未填写接口地址', async () => {
    const aiBase: ResourceSummary = {
      ...resource,
      id: 401,
      slug: 'ai-address',
      name: 'AI 地址',
      kind: 'ai_model',
      ai: {
        baseUrl: 'https://user:pw@api.example.com/v1?key=secret#frag',
        modelType: 'chat',
        models: [],
      },
    };
    const emptyAi: ResourceSummary = {
      ...resource,
      id: 402,
      slug: 'ai-address-empty',
      name: 'AI 空地址',
      kind: 'ai_model',
      ai: { baseUrl: '', modelType: 'chat', models: [] },
    };
    const container = await renderList({ items: [aiBase, emptyAi], view: 'table' });
    const address = container.querySelector('[title="api.example.com/v1"]');
    expect(address).not.toBeNull();
    expect(address?.textContent).toBe('api.example.com/v1');
    expect(container.querySelector('[title="未填写接口地址"]')).not.toBeNull();
    expect(container.textContent).not.toContain('?key=');
    expect(container.textContent).not.toContain('user:pw');
    expect(container.textContent).not.toContain('https://');
  });
});

describe('ResourcesPageList AI 卡片统计', () => {
  it('「全部」页 AI 模型使用 AiClusterCard，而不是通用 ResourceCard', async () => {
    const aiBase: ResourceSummary = {
      ...resource,
      kind: 'ai_model',
      id: 201,
      slug: 'ai-one',
      name: 'AI 单模型',
      ai: {
        protocol: 'anthropic',
        endpoints: [{ type: 'anthropic', path: '/v1/messages', method: 'POST' }],
        baseUrl: 'https://api.example.com',
        model: 'glm-4.6',
        modelType: 'chat',
        typeConfig: {},
        limits: {},
        auth: 'auto',
        thinkingPolicy: 'auto',
        hasKey: true,
        pricing: {},
      },
    };
    const multi = {
      ...aiBase,
      id: 202,
      slug: 'ai-multi',
      name: 'AI 多模型',
      ai: {
        ...aiBase.ai,
        models: [
          { model: 'glm-4.6', type: 'chat', enabled: true },
          { model: 'text-embedding-3', type: 'embedding', enabled: true },
        ],
      },
    };
    const container = await renderList({ items: [aiBase, multi] as never });
    expect(container.querySelector('[data-testid="card-ai_model-201"]')).toBeNull();
    expect(container.querySelector('[data-testid="card-ai_model-202"]')).toBeNull();
    const one = container.querySelector('[data-testid="ai-cluster-card-201"]');
    const two = container.querySelector('[data-testid="ai-cluster-card-202"]');
    expect(one).not.toBeNull();
    expect(two).not.toBeNull();
    expect(one?.textContent).toContain('1 个模型');
    expect(one?.textContent).toContain('1 个对外名');
    expect(two?.textContent).toContain('2 个模型');
    expect(two?.textContent).toContain('2 个对外名');
    expect(two?.textContent).not.toContain('0 个模型');
  });
});

describe('ResourcesPageList 刷新失败', () => {
  it('已有缓存数据时保留卡片并显示刷新失败横幅', async () => {
    const container = await renderList({ items: [resource], refreshFailed: true });
    const banner = container.querySelector('[data-testid="resources-refresh-error"]');
    expect(banner).not.toBeNull();
    expect(banner?.textContent).toContain('数据可能不是最新');
    expect(container.textContent).toContain('演示配置');
  });

  it('首次加载失败时只显示错误态，不显示刷新失败横幅', async () => {
    const container = await renderList({ error: new Error('boom') });
    expect(container.querySelector('[data-testid="state-error"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="resources-refresh-error"]')).toBeNull();
  });
});

describe('ResourcesPageList 表格同步入口', () => {
  it('表格视图有来源的行显示同步按钮，无来源的行不渲染', async () => {
    const withSource = {
      ...resource,
      id: 303,
      sourceUrl: 'https://upstream.example/demo.txt',
    };
    const container = await renderList({ items: [withSource], view: 'table' });
    const sync = container.querySelector('[data-testid="action-sync-resource-303"]');
    expect(sync).not.toBeNull();
    expect(sync?.getAttribute('aria-label')).toBe('同步 演示配置');
    expect(sync?.getAttribute('title')).toBe('同步');
    expect(container.querySelector('[data-testid="action-sync-resource-101"]')).toBeNull();

    const plain = await renderList({ items: [resource], view: 'table' });
    expect(plain.querySelector('[data-testid="action-sync-resource-101"]')).toBeNull();
  });
});
