import { useEffect, useMemo, useState } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResourceSummary } from '@/lib/contracts/generated';
import type { ResourceAi } from '@/lib/contracts/generated';
import type { FilterCounts } from '@/lib/resource-type-filters';
import { RESOURCE_CARD_GRID_CLASS } from '@/components/common/resource-card-grid';
import type { AiEnabledFilter, AiTypeFilter } from '../list/resource-filters';
import type { ResourceCardHandlers } from '../list/resource-card';
import type { ResourceView } from '../list/constants';
import type { ResourceListPagination } from '../list/resource-list-types';
import type { ResourceListStats } from '../list/resource-counts';
import { AiModelsView } from './ai-models-view';

const apiMocks = vi.hoisted(() => ({
  createResource: vi.fn(),
}));

const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warn: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({ toast: toastMocks }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function ai(partial: Partial<ResourceAi> = {}): ResourceAi {
  return {
    protocol: 'openai',
    endpoints: [],
    baseUrl: 'https://api.example.com/v1',
    model: '',
    models: [],
    modelType: 'chat',
    capabilities: [],
    typeConfig: {},
    limits: {},
    auth: 'auto',
    allowPrivate: false,
    thinkingPolicy: 'auto',
    hasKey: true,
    budget: {
      enabled: false,
      dailyTokens: null,
      monthlyTokens: null,
      dailyCost: null,
      monthlyCost: null,
      softPercent: 80,
      hardAction: 'reject',
    },
    pricing: {
      mode: 'usage',
      expression: '',
      input: 0,
      output: 0,
      cacheWrite: 0,
      cacheRead: 0,
      request: 0,
      multiplier: 1,
      configured: false,
    },
    ...partial,
  } as ResourceAi;
}

function resource(partial: Partial<ResourceSummary> = {}): ResourceSummary {
  return {
    id: 1,
    slug: 'demo',
    name: '演示集群',
    kind: 'ai_model',
    ruleType: '',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    sourceUrl: '',
    sourceAutoUpdate: false,
    sourceInterval: 21600,
    sourceSyncedAt: '',
    sourceCheckedAt: '',
    sourceError: '',
    ai: ai(),
    tvbox: null,
    enabled: true,
    revision: 1,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-20T12:30:00.000Z',
    stats: {},
    ...partial,
  } as ResourceSummary;
}

const chatRow = {
  model: 'gpt-4o-2024',
  mappings: ['gpt-4o', 'gpt-4o-alias'],
  enabled: true,
  type: 'chat',
  endpoints: [
    { name: 'Chat', type: 'openai', path: '/v1/chat/completions', method: 'POST' as const },
  ],
};

const embeddingRow = {
  model: 'text-embedding-3-large',
  mappings: ['embed-large'],
  enabled: false,
  type: 'embedding',
  endpoints: [
    { name: 'Embeddings', type: 'embeddings', path: '/v1/embeddings', method: 'POST' as const },
  ],
};

const clusterA = resource({
  id: 11,
  slug: 'demo-cluster',
  name: 'demo-cluster',
  ai: ai({
    baseUrl: 'https://api.example.com/v1',
    hasKey: true,
    models: [chatRow, embeddingRow],
  }),
});

const clusterB = resource({
  id: 12,
  slug: 'backup-cluster',
  name: '备用集群',
  enabled: false,
  ai: ai({
    baseUrl: 'https://backup.example.com',
    hasKey: false,
    models: [
      {
        model: 'glm-4.6-upstream',
        mappings: ['glm-4.6'],
        enabled: true,
        type: 'chat',
        endpoints: [{ name: 'Anthropic', type: 'anthropic', path: '/v1/messages', method: 'POST' }],
      },
    ],
  }),
});

const ttsRow = {
  model: 'tts-1',
  mappings: ['tts-1'],
  enabled: true,
  type: 'tts',
  endpoints: [],
};

const clusterTtsReconfig = resource({
  id: 31,
  slug: 'tts-reconfig',
  name: 'TTS 待重配',
  enabled: false,
  ai: ai({ modelType: 'tts', models: [ttsRow], typeConfig: {} }),
});

const clusterTtsEnabled = resource({
  id: 32,
  slug: 'tts-legacy-enabled',
  name: 'TTS 残留启用',
  enabled: true,
  ai: ai({
    modelType: 'tts',
    models: [ttsRow],
    typeConfig: { provider: 'unknown-provider' },
  }),
});

function statsOf(partial: Partial<ResourceListStats> = {}): ResourceListStats {
  return {
    total: 2,
    enabled: 1,
    disabled: 1,
    thirdParty: 0,
    kinds: {
      rules: 0,
      tvbox_json: 0,
      legado_book_source: 0,
      opml: 0,
      raw: 0,
      ai_model: 2,
    },
    ruleTypes: { proxy: 0, replace: 0, toc: 0 },
    byKind: {
      rules: { total: 0, enabled: 0, disabled: 0, thirdParty: 0 },
      tvbox_json: { total: 0, enabled: 0, disabled: 0, thirdParty: 0 },
      legado_book_source: { total: 0, enabled: 0, disabled: 0, thirdParty: 0 },
      opml: { total: 0, enabled: 0, disabled: 0, thirdParty: 0 },
      raw: { total: 0, enabled: 0, disabled: 0, thirdParty: 0 },
      ai_model: { total: 2, enabled: 1, disabled: 1, thirdParty: 0 },
    },
    byRuleType: {
      proxy: { total: 0, enabled: 0, disabled: 0, thirdParty: 0 },
      replace: { total: 0, enabled: 0, disabled: 0, thirdParty: 0 },
      toc: { total: 0, enabled: 0, disabled: 0, thirdParty: 0 },
    },
    aiTypes: {
      chat: 2,
      embedding: 1,
      rerank: 0,
      tts: 0,
      asr: 0,
      image: 0,
      video: 0,
      moderation: 0,
    },
    aiEnabled: { all: 2, on: 1, off: 1 },
    aiModels: 2,
    aiEndpoints: 2,
    ...partial,
  };
}

function paginationOf(total: number, page = 1, pageSize = 50): ResourceListPagination {
  return { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) };
}

interface HarnessProps {
  resources: ResourceSummary[];
  counts?: FilterCounts;
  stats?: ResourceListStats | null;
  pagination?: ResourceListPagination | null;
  loading?: boolean;
  error?: unknown;
  initialType?: AiTypeFilter;
  initialEnabled?: AiEnabledFilter;
  initialQuery?: string;
  initialView?: ResourceView;
  onRetry?: () => void;
  onClearFilters?: () => void;
  onPageChange?: (page: number) => void;
  onTypeFilterChange?: (value: AiTypeFilter) => void;
  onEnabledFilterChange?: (value: AiEnabledFilter) => void;
  onQueryChange?: (value: string) => void;
}

const noop = (): void => {};

const DEFAULT_HARNESS_COUNTS: FilterCounts = {
  all: 2,
  rules: '—',
  ai_model: 2,
  subscriptions: 0,
  mcp: 3,
  raw: 0,
};

function makeHarnessHandlers(): ResourceCardHandlers {
  return {
    onToggle: vi.fn(),
    onDuplicate: vi.fn(),
    onSync: vi.fn(),
    onDelete: vi.fn(),
    onAvailability: vi.fn(),
  };
}

function useHarnessFilters(props: HarnessProps) {
  const [typeFilter, setTypeFilter] = useState<AiTypeFilter>(props.initialType ?? 'all');
  const [enabledFilter, setEnabledFilter] = useState<AiEnabledFilter>(
    props.initialEnabled ?? 'all',
  );
  const [query, setQuery] = useState(props.initialQuery ?? '');
  const [view, setView] = useState<ResourceView>(props.initialView ?? 'grid');
  const handlers = useMemo(makeHarnessHandlers, []);
  const pageInfo =
    props.pagination === undefined ? paginationOf(props.resources.length) : props.pagination;
  return {
    typeFilter,
    enabledFilter,
    query,
    view,
    handlers,
    pageInfo,
    onTypeFilterChange: (value: AiTypeFilter) => {
      setTypeFilter(value);
      props.onTypeFilterChange?.(value);
    },
    onEnabledFilterChange: (value: AiEnabledFilter) => {
      setEnabledFilter(value);
      props.onEnabledFilterChange?.(value);
    },
    onQueryChange: (value: string) => {
      setQuery(value);
      props.onQueryChange?.(value);
    },
    onClearFilters: () => {
      props.onClearFilters?.();
      setTypeFilter('all');
      setEnabledFilter('all');
      setQuery('');
    },
    onViewChange: setView,
  };
}

let lastPath = '';

function LocationProbe() {
  const location = useLocation();
  useEffect(() => {
    lastPath = location.pathname;
  }, [location.pathname]);
  return null;
}

function Harness(props: HarnessProps) {
  const filters = useHarnessFilters(props);
  return (
    <>
      <LocationProbe />
      <AiModelsView
        resources={props.resources}
        counts={props.counts ?? DEFAULT_HARNESS_COUNTS}
        stats={props.stats === undefined ? statsOf() : props.stats}
        pagination={filters.pageInfo}
        loading={props.loading ?? false}
        error={props.error ?? null}
        onRetry={props.onRetry ?? noop}
        handlers={filters.handlers}
        typeFilter={filters.typeFilter}
        enabledFilter={filters.enabledFilter}
        query={filters.query}
        onTypeFilterChange={filters.onTypeFilterChange}
        onEnabledFilterChange={filters.onEnabledFilterChange}
        onQueryChange={filters.onQueryChange}
        onClearFilters={filters.onClearFilters}
        view={filters.view}
        onViewChange={filters.onViewChange}
        onPageChange={props.onPageChange ?? noop}
      />
    </>
  );
}

let desktopMatches = true;
let container: HTMLDivElement;
let root: Root;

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

async function flush(delay = 0): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, delay));
  });
}

async function waitFor(check: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    await flush();
    if (check()) return;
  }
  throw new Error(`等待超时：${label}`);
}

async function renderView(props: HarnessProps): Promise<void> {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity }, mutations: { retry: false } },
  });
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/ai-models']}>
          <Harness {...props} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await waitFor(
    () => Boolean(container.querySelector('[data-testid="ai-models-view"]')),
    '列表页渲染',
  );
}

function element<T extends Element = HTMLElement>(testId: string): T {
  const found = container.querySelector<T>(`[data-testid="${testId}"]`);
  if (!found) throw new Error(`缺少元素：${testId}`);
  return found;
}

function query<T extends Element = HTMLElement>(testId: string): T | null {
  return container.querySelector<T>(`[data-testid="${testId}"]`);
}

function chipText(testId: string): string {
  return element(testId).closest('button')?.textContent ?? '';
}

function expectSharedGridClass(element: Element | null): void {
  expect(element).not.toBeNull();
  for (const token of RESOURCE_CARD_GRID_CLASS.split(' ')) {
    expect(element?.classList.contains(token), `栅格包含共享类 ${token}`).toBe(true);
  }
}

function expectToolbarActions(): void {
  const hero = element('page-hero');
  expect(hero.querySelectorAll('button')).toHaveLength(0);
  const toolbar = container.querySelector('[role="toolbar"]')!;
  expect(toolbar.getAttribute('aria-label')).toBe('AI 模型筛选与工具');
  const refresh = toolbar.querySelector('[data-testid="action-refresh-toolbar"]');
  const grid = toolbar.querySelector('[data-testid="view-grid"]');
  const create = toolbar.querySelector('[data-testid="action-new-resource"]');
  expect(refresh).not.toBeNull();
  expect(grid).not.toBeNull();
  expect(create).not.toBeNull();
  expect(toolbar.querySelector('[data-testid="action-refresh-resources"]')).toBeNull();
  expect(grid?.getAttribute('aria-label')).toBe('卡片视图');
  expect(create?.getAttribute('aria-label')).toBe('新建 AI 模型');
  expect(
    refresh!.compareDocumentPosition(grid!) & Node.DOCUMENT_POSITION_FOLLOWING,
    '刷新在视图切换之前',
  ).toBeTruthy();
  expect(
    grid!.compareDocumentPosition(create!) & Node.DOCUMENT_POSITION_FOLLOWING,
    '视图切换在新建之前',
  ).toBeTruthy();
}

function bodyElement<T extends Element = HTMLElement>(testId: string): T | null {
  return container.ownerDocument.querySelector<T>(`[data-testid="${testId}"]`);
}

async function click(target: Element): Promise<void> {
  await act(async () => {
    target.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await flush();
}

async function setInput(input: HTMLInputElement, value: string): Promise<void> {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  await act(async () => {
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await flush();
}

function cardIds(): string[] {
  return Array.from(container.querySelectorAll('[data-testid^="ai-cluster-card-"]')).map(
    (node) => node.getAttribute('data-testid') ?? '',
  );
}

beforeEach(() => {
  desktopMatches = true;
  lastPath = '';
  vi.spyOn(window, 'matchMedia').mockImplementation((query: string) =>
    mediaQueryList(query, query === '(min-width: 900px)' ? desktopMatches : false),
  );
  apiMocks.createResource.mockReset();
  toastMocks.success.mockReset();
  toastMocks.error.mockReset();
  toastMocks.warn.mockReset();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
  container.ownerDocument.body
    .querySelectorAll('[data-testid="dialog-new-ai-cluster"]')
    .forEach((node) => node.parentElement?.remove());
});

describe('AiModelsView · AI 模型卡片', () => {
  it('展示模型名、base host、模型数、类型 chips、Key 与更新时间', async () => {
    await renderView({ resources: [clusterA] });
    const card = element('ai-cluster-card-11');
    expect(card.tagName).toBe('ARTICLE');
    expect(card.getAttribute('aria-label')).toBe('demo-cluster AI 模型');
    expect(card.textContent).toContain('demo-cluster');
    expect(card.textContent).toContain('AI 模型');
    expect(card.textContent).toContain('api.example.com/v1');
    expect(card.textContent).toContain('2 个模型（1 启用） · 3 个对外名');
    expect(card.textContent).toContain('对话');
    expect(card.textContent).toContain('向量');
    expect(card.textContent).toContain('密钥已配置');
    expect(card.textContent).toContain('更新');
    // 统一 6 槽位 + CardIdentity（标题 h2；路径 title 只给 host+path，不带完整 baseUrl）。
    expect(
      Array.from(card.children)
        .filter((node) => node.hasAttribute('data-slot'))
        .map((node) => node.getAttribute('data-slot')),
    ).toEqual(['head', 'identity', 'desc', 'facts', 'meta', 'actions']);
    const heading = card.querySelector('h2');
    expect(heading?.textContent).toBe('demo-cluster');
    expect(heading).toHaveAttribute('title', 'demo-cluster');
    expect(card.querySelector('[data-slot="identity"] p')).toHaveAttribute(
      'title',
      'api.example.com/v1',
    );
    expect(card.querySelector('[data-testid="icon-pod-ai"]')).toHaveClass('size-10');
    // 去「已」：状态 chip 为「启用」。
    const meta = card.querySelector('[data-slot="meta"]')!;
    expect(meta.textContent).toContain('启用');
    expect(meta.textContent).not.toContain('已启用');
    expect(element('ai-clusters-grid')).toBeTruthy();
    expectSharedGridClass(query('ai-clusters-grid'));
    expect(container.textContent).toContain('1 个模型');
    const h1 = container.querySelector('h1');
    expect(h1?.textContent).toBe('AI 模型');
    expect(container.textContent).not.toContain('AI 集群');
    // 页头不再有计数/摘要胶囊，摘要只在工具栏展示结果数。
    expect(container.querySelector('.sd-scene-pill')).toBeNull();
  });

  it('类型导航常驻显示全部类型计数（未就绪段用 —）', async () => {
    await renderView({ resources: [clusterA] });
    expect(chipText('filter-all')).toBe('全部不含代理订阅与 MCP2');
    expect(chipText('filter-rules')).toBe('规则—');
    expect(chipText('filter-ai_model')).toBe('AI 模型2');
    expect(chipText('filter-subscriptions')).toBe('代理订阅0');
    expect(chipText('filter-mcp')).toBe('MCP3');
  });
});

describe('AiModelsView · 「全部」提示与缩窄态口径', () => {
  it('「全部」tab 有悬停 title 与读屏提示；非缩窄态计数不弱化且文案为「共 N 个模型」', async () => {
    await renderView({ resources: [clusterA], pagination: paginationOf(1) });
    const allChip = element('filter-all').closest('button')!;
    expect(allChip).toHaveAttribute('title', '不含代理订阅与 MCP');
    expect(allChip.querySelector('.sr-only')?.textContent).toBe('不含代理订阅与 MCP');
    expect(allChip.querySelector('.num')).toHaveClass('text-muted');
    expect(allChip.querySelector('.num')).not.toHaveClass('text-dim');
    expect(screenText('ai-models-result-count')).toBe('共 1 个模型');
    // 类型/状态 chips 同样不弱化。
    expect(element('filter-ai-type-all').closest('button')!.querySelector('.num')).toHaveClass(
      'text-muted',
    );
  });

  it('缩窄态：计数弱化且工具栏改「匹配 N 个模型」，清除筛选后恢复', async () => {
    await renderView({
      resources: [clusterA],
      pagination: paginationOf(1),
      initialQuery: 'demo',
    });
    expect(screenText('ai-models-result-count')).toBe('匹配 1 个模型');
    const allChip = element('filter-all').closest('button')!;
    expect(allChip.querySelector('.num')).toHaveClass('text-dim');
    expect(allChip.querySelector('.num')).not.toHaveClass('text-muted');
    expect(element('filter-ai-type-all').closest('button')!.querySelector('.num')).toHaveClass(
      'text-dim',
    );
    expect(element('filter-ai-enabled-all').closest('button')!.querySelector('.num')).toHaveClass(
      'text-dim',
    );
    // chip 本身仍可点击、标签不变。
    expect(allChip).toBeEnabled();
    expect(chipText('filter-all')).toBe('全部不含代理订阅与 MCP2');
  });

  it('仅类型筛选也触发缩窄态；无搜索词时同样弱化', async () => {
    await renderView({
      resources: [clusterA],
      pagination: paginationOf(1),
      initialType: 'chat',
    });
    expect(screenText('ai-models-result-count')).toBe('匹配 1 个模型');
    expect(element('filter-all').closest('button')!.querySelector('.num')).toHaveClass('text-dim');
    // 启用状态 chips 无弱化豁免：同组一起弱化。
    expect(element('filter-ai-enabled-on').closest('button')!.querySelector('.num')).toHaveClass(
      'text-dim',
    );
  });
});

describe('AiModelsView · TTS 需重新配置', () => {
  it('TTS 需重配：卡片显示 warn chip，停用时禁用 Switch，残留启用仍可关闭', async () => {
    await renderView({ resources: [clusterTtsReconfig, clusterTtsEnabled] });
    const disabledCard = element('ai-cluster-card-31');
    expect(disabledCard.textContent).toContain('停用');
    expect(disabledCard.textContent).toContain('需重新配置 provider');
    const disabledToggle = element<HTMLButtonElement>('action-toggle-31');
    expect(disabledToggle.disabled).toBe(true);
    expect(disabledToggle.getAttribute('aria-label')).toBe(
      '启用模型 TTS 待重配（需先配置 TTS 上游供应商）',
    );
    expect(disabledToggle.getAttribute('title')).toBe('需先配置 TTS 上游供应商，保存后再启用');
    const enabledCard = element('ai-cluster-card-32');
    expect(enabledCard.textContent).toContain('启用');
    expect(enabledCard.textContent).toContain('需重新配置 provider');
    expect(element<HTMLButtonElement>('action-toggle-32').disabled).toBe(false);
  });
});

describe('AiModelsView · Key 与搜索命中', () => {
  it('未配置密钥与无需鉴权的 Key 文案', async () => {
    const noKey = resource({ id: 21, name: '无 Key 模型', ai: ai({ hasKey: false }) });
    const noAuth = resource({
      id: 22,
      name: '免鉴权模型',
      ai: ai({ hasKey: true, auth: 'none' }),
    });
    await renderView({ resources: [noKey, noAuth] });
    expect(element('ai-cluster-card-21').textContent).toContain('未配置密钥');
    expect(element('ai-cluster-card-22').textContent).toContain('无需鉴权');
  });

  it('服务端按搜索词返回结果时显示「匹配上游模型：…」', async () => {
    await renderView({ resources: [clusterA], initialQuery: 'embedding-3' });
    expect(cardIds()).toEqual(['ai-cluster-card-11']);
    expect(element('ai-cluster-card-11').textContent).toContain(
      '匹配上游模型：text-embedding-3-large',
    );
    expect(container.textContent).toContain('1 个模型');
  });

  it('服务端按搜索词返回结果时显示「匹配对外名：…」', async () => {
    await renderView({ resources: [clusterA], initialQuery: 'gpt-4o-alias' });
    expect(cardIds()).toEqual(['ai-cluster-card-11']);
    expect(element('ai-cluster-card-11').textContent).toContain('匹配对外名：gpt-4o-alias');
  });
});

describe('AiModelsView · 筛选与搜索（服务端）', () => {
  it('类型筛选 chip 触发回调，不本地二次过滤服务端返回项', async () => {
    const onTypeFilterChange = vi.fn();
    await renderView({ resources: [clusterA, clusterB], onTypeFilterChange });
    expect(cardIds()).toHaveLength(2);
    await click(element('filter-ai-type-embedding'));
    expect(onTypeFilterChange).toHaveBeenCalledWith('embedding');
    expect(cardIds()).toHaveLength(2);
    expect(element('filter-ai-type-embedding').closest('button')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await click(element('filter-ai-type-all'));
    expect(onTypeFilterChange).toHaveBeenLastCalledWith('all');
  });

  it('服务端返回与筛选条件不匹配的项时仍直接渲染（不按当页重算）', async () => {
    await renderView({ resources: [clusterB], initialType: 'embedding' });
    expect(cardIds()).toEqual(['ai-cluster-card-12']);
  });

  it('启用状态筛选 chip 触发回调', async () => {
    const onEnabledFilterChange = vi.fn();
    await renderView({ resources: [clusterA, clusterB], onEnabledFilterChange });
    await click(element('filter-ai-enabled-off'));
    expect(onEnabledFilterChange).toHaveBeenCalledWith('off');
    await click(element('filter-ai-enabled-on'));
    expect(onEnabledFilterChange).toHaveBeenLastCalledWith('on');
  });

  it('搜索输入触发 onQueryChange，并更新结果匹配文案', async () => {
    const onQueryChange = vi.fn();
    await renderView({ resources: [clusterA], onQueryChange });
    const search = container.querySelector<HTMLInputElement>('#ai-cluster-search');
    expect(search).not.toBeNull();
    await setInput(search as HTMLInputElement, 'gpt-4o-2024');
    await flush(260);
    await waitFor(() => onQueryChange.mock.calls.length > 0, '搜索回调');
    expect(onQueryChange).toHaveBeenLastCalledWith('gpt-4o-2024');
    expect(container.textContent).toContain('匹配上游模型：gpt-4o-2024');
  });

  it('清除筛选留在 AI 模型页并触发清除回调', async () => {
    const onClearFilters = vi.fn();
    await renderView({
      resources: [],
      initialType: 'image',
      onClearFilters,
    });
    expect(container.textContent).toContain('没有匹配的结果。');
    await click(element('action-clear-ai-filters'));
    expect(onClearFilters).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('还没有 AI 模型。');
    expect(lastPath).toBe('/ai-models');
  });
});

describe('AiModelsView · 空/错/加载态', () => {
  it('无任何 AI 模型时显示空态，空态不放开建按钮', async () => {
    await renderView({ resources: [] });
    const empty = element('state-empty');
    expect(empty.textContent).toContain('还没有 AI 模型。');
    expect(empty.textContent).toContain('点击右上角 + 新建 AI 模型，配置上游地址与密钥。');
    expect(query('action-new-ai-cluster-empty')).toBeNull();
    expect(query('action-new-resource')).not.toBeNull();
  });

  it('只有非 AI 资源时同样进入空态', async () => {
    const raw = resource({ id: 90, kind: 'raw', name: '普通资源', ai: null });
    await renderView({ resources: [raw] });
    expect(element('state-empty').textContent).toContain('还没有 AI 模型。');
    expect(query('ai-cluster-card-90')).toBeNull();
  });

  it('筛选无结果显示「没有匹配的结果。」与清除筛选', async () => {
    await renderView({ resources: [], initialQuery: 'not-found-keyword' });
    expect(element('state-empty').textContent).toContain('没有匹配的结果。');
    expect(element('state-empty').textContent).not.toContain('还没有 AI 模型。');
    expect(element('action-clear-ai-filters').textContent).toContain('清除筛选');
  });

  it('错误态显示「AI 模型加载失败」并可重试', async () => {
    const onRetry = vi.fn();
    await renderView({ resources: [], error: new Error('boom'), onRetry });
    const state = element('state-error');
    expect(state.textContent).toContain('AI 模型加载失败');
    expect(state.textContent).not.toContain('AI 集群加载失败');
    expect(state.textContent).toContain('boom');
    const retry = Array.from(state.querySelectorAll('button')).find((node) =>
      node.textContent?.includes('重试'),
    );
    expect(retry).not.toBeUndefined();
    await click(retry as HTMLButtonElement);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('加载态显示骨架与 aria-busy', async () => {
    await renderView({ resources: [], loading: true });
    const loading = element('state-loading');
    expect(loading.getAttribute('role')).toBe('status');
    expect(loading.getAttribute('aria-busy')).toBe('true');
    expect(loading.getAttribute('aria-label')).toBe('正在加载 AI 模型');
    expect(loading.children).toHaveLength(6);
    expectSharedGridClass(loading);
    expect(container.textContent).toContain('加载中…');
  });
});

describe('AiModelsView · 服务端统计与分页', () => {
  it('统计卡与类型/状态 chips 取服务端 meta.stats，缺失维度显示 —', async () => {
    await renderView({
      resources: [clusterA],
      stats: statsOf({
        aiTypes: {
          chat: 4,
          embedding: 2,
          rerank: 0,
          tts: 1,
          asr: 0,
          image: 0,
          video: 0,
          moderation: 0,
        },
        aiEnabled: { all: 5, on: 3, off: 2 },
      }),
      pagination: paginationOf(1),
    });
    expect(element('stat-ai-clusters').textContent).toContain('5');
    expect(element('stat-ai-enabled').textContent).toContain('3');
    expect(element('stat-ai-models').textContent).toContain('2');
    expect(element('stat-ai-models').textContent).not.toContain('统计不可用');
    expect(element('stat-ai-endpoints').textContent).toContain('2');
    expect(element('stat-ai-endpoints').textContent).not.toContain('统计不可用');
    expect(chipText('filter-ai-type-all')).toBe('全部类型5');
    expect(chipText('filter-ai-type-chat')).toBe('对话4');
    expect(chipText('filter-ai-type-embedding')).toBe('向量2');
    expect(chipText('filter-ai-type-tts')).toBe('语音合成1');
    expect(chipText('filter-ai-enabled-all')).toBe('全部状态5');
    expect(chipText('filter-ai-enabled-on')).toBe('启用3');
    expect(chipText('filter-ai-enabled-off')).toBe('停用2');
    // 工具栏结果数来自服务端 pagination.total，不是 stats 总数。
    expect(screenText('ai-models-result-count')).toBe('共 1 个模型');
  });

  it('模型行/端点统计缺失时显示 — 与统计不可用', async () => {
    await renderView({
      resources: [clusterA],
      stats: statsOf({
        aiModels: undefined as unknown as number,
        aiEndpoints: undefined as unknown as number,
      }),
    });
    expect(element('stat-ai-models').textContent).toContain('—');
    expect(element('stat-ai-models').textContent).toContain('统计不可用');
    expect(element('stat-ai-endpoints').textContent).toContain('—');
    expect(element('stat-ai-endpoints').textContent).toContain('统计不可用');
  });
});

describe('AiModelsView · 统计缺失与分页', () => {
  it('stats 缺失时统计卡与 chips 全部显示 —', async () => {
    await renderView({ resources: [clusterA], stats: null });
    for (const testId of [
      'stat-ai-clusters',
      'stat-ai-models',
      'stat-ai-endpoints',
      'stat-ai-enabled',
    ]) {
      expect(element(testId).textContent).toContain('—');
    }
    expect(chipText('filter-ai-type-all')).toBe('全部类型—');
    expect(chipText('filter-ai-enabled-all')).toBe('全部状态—');
  });

  it('分页控件按服务端 total/page/totalPages 渲染并回调翻页', async () => {
    const onPageChange = vi.fn();
    await renderView({
      resources: [clusterA],
      pagination: paginationOf(120, 1),
      onPageChange,
    });
    const pagination = element('list-pagination');
    expect(pagination.textContent).toContain('共 120 个 · 第 1/3 页 · 每页 50 个');
    expect(element('list-pagination-prev')).toBeDisabled();
    await click(element('list-pagination-next'));
    expect(onPageChange).toHaveBeenCalledWith(2);
  });

  it('单页只显示计数行，不显示翻页按钮；空结果不渲染分页', async () => {
    await renderView({ resources: [clusterA], pagination: paginationOf(1, 1) });
    expect(element('list-pagination').textContent).toContain('共 1 个 · 每页 50 个');
    expect(query('list-pagination-next')).toBeNull();
    expect(query('list-pagination-prev')).toBeNull();
  });
});

function screenText(testId: string): string {
  return element(testId).textContent ?? '';
}

describe('AiModelsView · 视图切换与新建入口', () => {
  it('默认渲染卡片；≥900 且 view=table 时渲染表格', async () => {
    await renderView({ resources: [clusterA], initialView: 'table' });
    expect(query('ai-clusters-table')).not.toBeNull();
    expect(query('ai-clusters-grid')).toBeNull();
    const table = element('ai-clusters-table');
    expect(table.textContent).toContain('demo-cluster');
    expect(table.textContent).toContain('3 个对外名');
    expect(table.textContent).toContain('模型');
    expect(table.textContent).not.toContain('AI 集群');
  });

  it('<900 深链 view=table 仍回卡片、不渲染表格', async () => {
    setViewport(false);
    await renderView({ resources: [clusterA], initialView: 'table' });
    expect(query('ai-clusters-table')).toBeNull();
    expect(query('ai-clusters-grid')).not.toBeNull();
    expect(query('ai-cluster-card-11')).not.toBeNull();
  });

  it('keeps refresh/view toggle/create in the search toolbar, page hero action-free', async () => {
    await renderView({ resources: [clusterA] });
    expectToolbarActions();
  });

  it('点击统一的新建打开新建 AI 模型对话框，只含基础信息', async () => {
    await renderView({ resources: [clusterA] });
    const create = element('action-new-resource');
    expect(create.textContent).toBe('');
    expect(create).toHaveAttribute('aria-label', '新建 AI 模型');
    expect(create).toHaveAttribute('title', '新建 AI 模型');
    await click(create);
    await waitFor(() => Boolean(bodyElement('dialog-new-ai-cluster')), '新建 AI 模型对话框');
    const dialog = bodyElement('dialog-new-ai-cluster')!;
    expect(dialog.textContent).toContain('新建 AI 模型');
    expect(dialog.textContent).not.toContain('新建 AI 集群');
    expect(dialog.textContent).toContain('连接');
    expect(dialog.textContent).toContain('名称');
    expect(dialog.textContent).not.toContain('集群名称');
    expect(dialog.textContent).toContain('接口地址');
    expect(dialog.textContent).toContain('鉴权方式');
    expect(dialog.textContent).not.toContain('首个模型');
    expect(dialog.textContent).not.toContain('上游模型名');
    expect(dialog.textContent).not.toContain('原始模型');
    expect(bodyElement('field-cluster-model')).toBeNull();
    expect(bodyElement('field-cluster-mapping')).toBeNull();
    expect(bodyElement('field-cluster-modelType-chat')).toBeNull();
    expect(apiMocks.createResource).not.toHaveBeenCalled();
  });
});

describe('AiModelsView · TTS 表格状态', () => {
  it('TTS 需重配表格状态列显示完整 warn chip 与说明 title', async () => {
    await renderView({
      resources: [clusterTtsReconfig, clusterTtsEnabled],
      initialView: 'table',
    });
    const table = element('ai-clusters-table');
    expect(table.textContent).toContain('停用 · 需重新配置 provider');
    expect(table.textContent).toContain('启用 · 需重新配置 provider');
    const chips = Array.from(table.querySelectorAll('[title="打开模型编辑器配置 TTS 上游供应商"]'));
    expect(chips.length).toBeGreaterThanOrEqual(2);
    expect(table.querySelector('table')?.className).toContain('min-w-[760px]');
  });
});

async function fillAndSubmitNewModel(): Promise<Record<string, unknown>> {
  apiMocks.createResource.mockResolvedValue({ data: { resource: { id: 42 } } });
  await renderView({ resources: [clusterA] });
  await click(element('action-new-resource'));
  await waitFor(() => Boolean(bodyElement('dialog-new-ai-cluster')), '新建 AI 模型对话框');
  await setInput(bodyElement<HTMLInputElement>('field-cluster-name')!, '空模型配置');
  await setInput(
    bodyElement<HTMLInputElement>('field-cluster-baseUrl')!,
    'https://api.example.com/v1',
  );
  const keyInput =
    bodyElement('field-cluster-apiKey')?.querySelector<HTMLInputElement>('input') ?? null;
  expect(keyInput).not.toBeNull();
  await setInput(keyInput!, 'sk-test');
  const submit = Array.from(bodyElement('dialog-new-ai-cluster')!.querySelectorAll('button')).find(
    (button) => button.textContent?.includes('创建并编辑'),
  ) as HTMLButtonElement;
  await click(submit);
  await waitFor(() => apiMocks.createResource.mock.calls.length === 1, '创建请求');
  return apiMocks.createResource.mock.calls[0][0] as Record<string, unknown>;
}

describe('AiModelsView · 0 模型 AI 模型与卡片 footer', () => {
  it('创建 0 模型 AI 模型：提交基础信息后进入编辑器', async () => {
    const payload = (await fillAndSubmitNewModel()) as {
      name: string;
      kind: string;
      ai: Record<string, unknown>;
    };
    expect(payload.name).toBe('空模型配置');
    expect(payload.kind).toBe('ai_model');
    expect(payload.ai.baseUrl).toBe('https://api.example.com/v1');
    expect(payload.ai.models).toEqual([]);
    expect(payload.ai.model).toBe('');
    expect(payload.ai.endpoints).toEqual([]);
    expect(payload.ai.apiKey).toBe('sk-test');
    await waitFor(() => lastPath === '/r/42', '进入编辑器');
  });

  it('卡片 footer 右侧删除/管理为 icon-only，管理最右', async () => {
    await renderView({ resources: [clusterA] });
    const right = element('card-actions-11').querySelector('.sd-card-actions-right') as HTMLElement;
    const remove = element('action-delete-11');
    const manage = element('action-manage-cluster-11');
    expect(right.children).toHaveLength(2);
    expect(right.firstElementChild).toBe(remove);
    expect(right.lastElementChild).toBe(manage);
    expect(manage.getAttribute('aria-label')).toBe('管理模型 demo-cluster');
    expect(manage.getAttribute('title')).toBe('管理模型 demo-cluster');
    expect(manage.textContent).toBe('');
    expect(manage.querySelector('svg')?.getAttribute('class')).toContain('size-4');
    expect(remove.getAttribute('aria-label')).toBe('删除模型 demo-cluster');
    expect(remove.getAttribute('aria-label')).not.toContain('删除集群');
    expect(remove.textContent).toBe('');
  });
});

describe('AiModelsView · R6 卡片密钥', () => {
  it('baseUrl 带 ?key=SECRET 时卡片内 HTML/title/aria-label 都不带出密钥', async () => {
    const secretCluster = resource({
      id: 21,
      slug: 'secret-cluster',
      name: '密钥集群',
      ai: ai({
        baseUrl: 'https://api.example.test/v1?key=SECRET',
        hasKey: true,
        models: [chatRow],
      }),
    });
    await renderView({
      resources: [secretCluster],
      counts: { all: 1, rules: '—', ai_model: 1, subscriptions: 0, mcp: 0, raw: 0 },
    });
    const card = element('ai-cluster-card-21');
    // 可见路径与 title 只到 host+path，不含 query。
    expect(card.textContent).toContain('api.example.test/v1');
    expect(card.textContent).not.toContain('key=');
    expect(card.innerHTML).not.toContain('SECRET');
    const titles = Array.from(card.querySelectorAll('[title]')).map((node) =>
      node.getAttribute('title'),
    );
    expect(titles.length).toBeGreaterThan(0);
    for (const title of titles) expect(title).not.toContain('SECRET');
    const labels = Array.from(card.querySelectorAll('[aria-label]')).map((node) =>
      node.getAttribute('aria-label'),
    );
    for (const label of labels) expect(label).not.toContain('SECRET');
  });
});
