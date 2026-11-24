import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Aggregate, McpAggregation } from '@/lib/api-types';
import { api } from '@/lib/api';
import { copyText } from '@/lib/copy';
import { aggregateSecretKey, secretVault } from '@/lib/secret-vault';
import { AggregateToolbar } from './aggregate-toolbar';
import { AggregateGrid } from './aggregate-grid';
import { AggregateCard } from './aggregate-card';
import { AiGatewayDialog } from './ai-gateway-dialog';
import { createAggregateForm } from './aggregate-model';
import { AggregateTokenField } from './aggregate-token-field';
import { BudgetFields } from './budget-fields';
import { ProfileBaseSection } from './profile-sections';
import { AggregationCard } from '@/pages/mcp/aggregations/aggregation-card';

vi.mock('@/lib/api', () => ({
  api: {
    aggregate: vi.fn(),
    updateAggregate: vi.fn(),
    resources: vi.fn(),
  },
}));
vi.mock('@/lib/copy', () => ({ copyText: vi.fn() }));
vi.mock('@/lib/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn(), dismissAll: vi.fn() },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let roots: Root[] = [];

function mount(ui: React.ReactElement) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => root.render(ui));
  roots.push(root);
  return container;
}

function mountCard(overrides: Partial<Aggregate> = {}) {
  return mount(
    <MemoryRouter>
      <AggregateCard
        aggregate={aggregate(overrides)}
        onEdit={vi.fn()}
        onWizard={vi.fn()}
        onFormats={vi.fn()}
        onTvboxCheck={vi.fn()}
        onAiInfo={vi.fn()}
        onDelete={vi.fn()}
        onToggle={vi.fn()}
      />
    </MemoryRouter>,
  );
}

function click(element: Element) {
  act(() => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
}

function typeInto(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  act(() => {
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function findButton(text: string, scope: ParentNode = document) {
  return [...scope.querySelectorAll('button')].find((button) => button.textContent?.includes(text));
}

async function findDialog(title: string) {
  return waitFor(() => {
    const dialog = [...document.querySelectorAll<HTMLElement>('[role="alertdialog"]')].find(
      (candidate) => candidate.textContent?.includes(title),
    );
    expect(dialog).toBeTruthy();
    return dialog!;
  });
}

function statValue(container: ParentNode, label: string): string {
  const node = [...container.querySelectorAll<HTMLElement>('.eyebrow')].find(
    (candidate) => candidate.textContent === label,
  );
  if (!node) throw new Error(`missing stat: ${label}`);
  return node.nextElementSibling?.querySelector('span')?.textContent ?? '';
}

function aggregate(overrides: Partial<Aggregate> = {}): Aggregate {
  return {
    id: 12,
    slug: 'demo',
    name: '演示聚合',
    kind: 'substore',
    collection: 'default',
    config: {},
    ruleIds: [],
    rulePolicies: {},
    options: {},
    enabled: true,
    hidden: false,
    revision: 1,
    cachedAt: '2026-11-11T00:00:00Z',
    createdAt: '2026-11-01T00:00:00Z',
    updatedAt: '2026-11-10T00:00:00Z',
    subscriptions: ['节点'],
    publicPath: '/sub/demo',
    stats: { hasAccessToken: true },
    ...overrides,
  };
}

function mcpAggregation(overrides: Partial<McpAggregation> = {}): McpAggregation {
  const id = overrides.id ?? 201;
  const name = overrides.name ?? '聚合 C';
  const slug = overrides.slug ?? 'demo-deck';
  return {
    id,
    name,
    slug,
    description: '演示 MCP 聚合',
    enabled: true,
    path: `/mcp/g/${slug}`,
    directPath: `/mcp/g/${slug}`,
    url: `https://deck.example.com/mcp/g/${slug}`,
    urlSource: 'setting',
    publicUrlAvailable: true,
    warning: null,
    serverCount: 2,
    enabledServerCount: 2,
    toolCount: 5,
    health: {
      status: 'on',
      lastCheckAt: '2026-11-11T00:00:00Z',
      lastError: '',
      toolCount: 5,
    },
    tokenCount: 2,
    activeTokenCount: 1,
    expiredTokenCount: 0,
    revokedTokenCount: 0,
    members: [],
    createdAt: '2026-11-01T00:00:00Z',
    updatedAt: '2026-11-10T00:00:00Z',
    ...overrides,
  };
}

beforeEach(() => {
  roots = [];
  vi.mocked(copyText).mockReset();
  vi.mocked(copyText).mockResolvedValue({ ok: true });
  vi.mocked(api.aggregate).mockReset();
  vi.mocked(api.updateAggregate).mockReset();
  vi.mocked(api.resources).mockReset();
});

afterEach(() => {
  act(() => roots.forEach((root) => root.unmount()));
  document.body.innerHTML = '';
  secretVault.clear();
});

function toolbarProps(
  overrides: Partial<React.ComponentProps<typeof AggregateToolbar>> = {},
): React.ComponentProps<typeof AggregateToolbar> {
  return {
    kind: 'all',
    counts: {
      all: 6,
      substore: 2,
      rules: 1,
      tvbox: 0,
      book_source: 0,
      ai: 1,
      profile: 0,
      mcp: 2,
    },
    stats: { total: 6, enabled: 3, protected: 2, cached: 1 },
    normalState: 'ready',
    mcpState: 'ready',
    resultCount: 6,
    search: '',
    refreshing: false,
    onKindChange: vi.fn(),
    onSearchChange: vi.fn(),
    onRefresh: vi.fn(),
    onCreate: vi.fn(),
    ...overrides,
  };
}

describe('AggregateToolbar 筛选芯片', () => {
  it('renders eight aria-pressed chips in one filter group and reports kind changes', () => {
    const onKindChange = vi.fn();
    const container = mount(
      <AggregateToolbar {...toolbarProps({ kind: 'rules', onKindChange })} />,
    );
    const group = container.querySelector('[role="group"][aria-label="聚合类型筛选"]');
    expect(group).not.toBeNull();
    const chips = [...group!.querySelectorAll('button[data-testid^="filter-"]')];
    expect(chips).toHaveLength(8);
    expect(chips.map((chip) => chip.getAttribute('data-testid'))).toEqual([
      'filter-all',
      'filter-substore',
      'filter-rules',
      'filter-tvbox',
      'filter-book_source',
      'filter-ai',
      'filter-profile',
      'filter-mcp',
    ]);
    for (const chip of chips) {
      expect(chip.hasAttribute('aria-pressed')).toBe(true);
    }
    expect(chips[2].getAttribute('aria-pressed')).toBe('true');
    expect(chips[0].getAttribute('aria-pressed')).toBe('false');
    expect(container.querySelectorAll('[role="tab"], [role="tablist"]')).toHaveLength(0);
    expect(container.textContent).toContain('6 个结果');
    expect(chips[0].textContent).toContain('6');
    expect(chips[7].textContent).toContain('2');

    click(chips[7]);
    expect(onKindChange).toHaveBeenCalledWith('mcp');
  });
});

describe('AggregateToolbar 筛选芯片交互', () => {
  it('shows the MCP count only when the MCP source is ready', () => {
    const ready = mount(<AggregateToolbar {...toolbarProps()} />);
    const readyChip = ready.querySelector('[data-testid="filter-mcp"]')!;
    expect(readyChip.querySelector('.num')?.textContent).toBe('2');
    expect(readyChip.textContent).not.toContain('—');
    expect(ready.textContent).not.toContain('独立页');

    const loading = mount(<AggregateToolbar {...toolbarProps({ mcpState: 'loading' })} />);
    const loadingChip = loading.querySelector('[data-testid="filter-mcp"]')!;
    expect(loadingChip.querySelector('.num')).toBeNull();
    expect(loadingChip.textContent).toBe('MCP 聚合');
    expect(loadingChip.getAttribute('title')).toBe('MCP 聚合加载中');
    expect(loadingChip.hasAttribute('aria-label')).toBe(false);
    expect(loading.textContent).not.toContain('—');
    expect(loading.textContent).not.toContain('独立页');

    const failed = mount(<AggregateToolbar {...toolbarProps({ mcpState: 'error' })} />);
    const failedChip = failed.querySelector('[data-testid="filter-mcp"]')!;
    expect(failedChip.querySelector('.num')).toBeNull();
    expect(failedChip.textContent).toBe('MCP 聚合');
    expect(failedChip.getAttribute('title')).toBe('MCP 聚合不可用');
    expect(failed.textContent).not.toContain('—');
    expect(failed.textContent).not.toContain('独立页');
  });

  it('debounces search input changes', async () => {
    const onSearchChange = vi.fn();
    const container = mount(<AggregateToolbar {...toolbarProps({ onSearchChange })} />);
    const search = container.querySelector<HTMLInputElement>('#aggregate-search')!;
    typeInto(search, '节点');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 320));
    });
    expect(onSearchChange).toHaveBeenCalledWith('节点');
  });

  it('shows the result count loading placeholder', () => {
    const container = mount(<AggregateToolbar {...toolbarProps({ resultCount: 'loading' })} />);
    expect(container.textContent).toContain('加载中…');
  });
});

describe('AggregateToolbar 统计口径', () => {
  it('renders four stats and the fixed explanation without a header pill', () => {
    const container = mount(<AggregateToolbar {...toolbarProps()} />);
    expect(statValue(container, '聚合总数')).toBe('6');
    expect(statValue(container, '已发布')).toBe('3');
    expect(statValue(container, '受保护')).toBe('2');
    expect(statValue(container, '有缓存')).toBe('1');
    expect(container.textContent).toContain(
      '受保护：普通聚合按已保存密钥、MCP 按有效 Token；有缓存只统计普通聚合。',
    );
    expect(container.querySelector('[role="status"]')).toBeNull();
    expect(container.querySelector('.sd-scene-pill')).toBeNull();
  });

  it('explains partial stats while MCP is loading', () => {
    const container = mount(
      <AggregateToolbar
        {...toolbarProps({
          mcpState: 'loading',
          stats: { total: 4, enabled: 2, protected: 1, cached: 1 },
        })}
      />,
    );
    expect(statValue(container, '聚合总数')).toBe('4');
    expect(statValue(container, '已发布')).toBe('2');
    expect(statValue(container, '受保护')).toBe('1');
    expect(statValue(container, '有缓存')).toBe('1');
    expect(container.querySelector('[role="status"]')?.textContent).toBe(
      'MCP 加载中，统计与计数未含 MCP',
    );
    expect(container.querySelector('.sd-scene-pill')).toBeNull();
    expect(container.querySelector('[data-testid="filter-mcp"] .num')).toBeNull();
  });
});

describe('AggregateToolbar 统计口径与降级', () => {
  it('ties cached and the stat notice to the normal source while MCP is ready', () => {
    const loading = mount(
      <AggregateToolbar
        {...toolbarProps({
          normalState: 'loading',
          stats: { total: 2, enabled: 1, protected: 1, cached: 0 },
        })}
      />,
    );
    expect(statValue(loading, '聚合总数')).toBe('2');
    expect(statValue(loading, '有缓存')).toBe('加载中');
    expect(loading.querySelector('[role="status"]')?.textContent).toBe(
      '普通聚合加载中，统计仅含 MCP',
    );
    expect(loading.querySelector('.sd-scene-pill')).toBeNull();

    const failed = mount(
      <AggregateToolbar
        {...toolbarProps({
          normalState: 'error',
          stats: { total: 2, enabled: 1, protected: 1, cached: 0 },
        })}
      />,
    );
    expect(statValue(failed, '聚合总数')).toBe('2');
    expect(statValue(failed, '有缓存')).toBe('不可用');
    expect(failed.querySelector('[role="status"]')?.textContent).toBe(
      '普通聚合不可用，统计仅含 MCP',
    );
    expect(failed.querySelector('.sd-scene-pill')).toBeNull();
  });

  it('marks every stat unavailable when both sources fail', () => {
    const container = mount(
      <AggregateToolbar
        {...toolbarProps({
          normalState: 'error',
          mcpState: 'error',
          stats: { total: 0, enabled: 0, protected: 0, cached: 0 },
        })}
      />,
    );
    for (const label of ['聚合总数', '已发布', '受保护', '有缓存']) {
      expect(statValue(container, label)).toBe('不可用');
    }
    expect(container.querySelector('[role="status"]')?.textContent).toBe('统计不可用');
    expect(container.querySelector('.sd-scene-pill')).toBeNull();
  });
});

describe('AggregateCard', () => {
  it('shows public path, protected badge and calls delete only through its own action', () => {
    const onDelete = vi.fn();
    const container = mount(
      <MemoryRouter>
        <AggregateCard
          aggregate={aggregate()}
          onEdit={vi.fn()}
          onWizard={vi.fn()}
          onFormats={vi.fn()}
          onTvboxCheck={vi.fn()}
          onAiInfo={vi.fn()}
          onDelete={onDelete}
          onToggle={vi.fn()}
        />
      </MemoryRouter>,
    );
    expect(container.querySelector('[data-testid="card-substore-12"]')).not.toBeNull();
    expect(container.textContent).toContain('/sub/demo');
    expect(container.textContent).toContain('受保护');
    expect(container.textContent).not.toContain('token=');
    click(container.querySelector('[aria-label="删除聚合 演示聚合"]')!);
    expect(onDelete).toHaveBeenCalledWith(expect.objectContaining({ id: 12 }));
  });

  it('空公开路径的 title 回退到可见文案', () => {
    const emptyPath = mountCard({ publicPath: '' });
    expect(emptyPath.textContent).toContain('暂无公开路径');
    expect(emptyPath.querySelector('[title="暂无公开路径"]')).not.toBeNull();
    expect(emptyPath.querySelector('[title=""]')).toBeNull();

    const withPath = mountCard();
    expect(withPath.querySelector('[title="/sub/demo"]')).not.toBeNull();
  });
});

describe('AggregateCard 密钥识别（N4）', () => {
  it('shows the protected badge for a non-profile aggregate whose token lives in the vault', () => {
    const existing = aggregate({ id: 21, kind: 'rules', stats: {}, ruleIds: [1] });
    secretVault.set(aggregateSecretKey(21), 'vault-secret');
    const container = mount(
      <MemoryRouter>
        <AggregateCard
          aggregate={existing}
          onEdit={vi.fn()}
          onWizard={vi.fn()}
          onFormats={vi.fn()}
          onTvboxCheck={vi.fn()}
          onAiInfo={vi.fn()}
          onDelete={vi.fn()}
          onToggle={vi.fn()}
        />
      </MemoryRouter>,
    );
    expect(container.textContent).toContain('受保护');
    expect(container.textContent).not.toContain('vault-secret');
  });

  it('does not show the protected badge when neither stats nor the vault has a token', () => {
    const container = mount(
      <MemoryRouter>
        <AggregateCard
          aggregate={aggregate({ id: 22, stats: {} })}
          onEdit={vi.fn()}
          onWizard={vi.fn()}
          onFormats={vi.fn()}
          onTvboxCheck={vi.fn()}
          onAiInfo={vi.fn()}
          onDelete={vi.fn()}
          onToggle={vi.fn()}
        />
      </MemoryRouter>,
    );
    expect(container.textContent).not.toContain('受保护');
  });
});

describe('AggregateCard 整包入口', () => {
  it('offers the profile editor link for profile aggregates', () => {
    const container = mount(
      <MemoryRouter>
        <AggregateCard
          aggregate={aggregate({ kind: 'profile', publicPath: '/profile/demo.yaml' })}
          onEdit={vi.fn()}
          onWizard={vi.fn()}
          onFormats={vi.fn()}
          onTvboxCheck={vi.fn()}
          onAiInfo={vi.fn()}
          onDelete={vi.fn()}
          onToggle={vi.fn()}
        />
      </MemoryRouter>,
    );
    const link = container.querySelector<HTMLAnchorElement>('a[href="/profile/12"]');
    expect(link).not.toBeNull();
    expect(link).toHaveAccessibleName('打开整包配置编辑器 演示聚合');
  });
});

describe('AggregateCard 统一标准卡', () => {
  it('renders the shared card shell and a bottom action row with edit last', () => {
    const container = mountCard();
    const card = container.querySelector('[data-testid="card-substore-12"]')!;
    expect(card.tagName).toBe('ARTICLE');
    expect(card.className).toContain('sd-card');
    expect(card.className).toContain('sd-card-paper');
    expect(card.className).not.toContain('min-h-[180px]');
    expect(card.className).not.toContain('md:min-h-[200px]');
    expect(card.className).not.toContain('p-4');
    expect(card.className).not.toContain('flex-wrap');
    expect(card.getAttribute('aria-label')).toBe('演示聚合 聚合');

    const actions = container.querySelector('[data-testid="card-actions-12"]')!;
    expect(actions.className).toBe('sd-card-actions');
    const left = actions.querySelector('.sd-card-actions-left')!;
    const right = actions.querySelector('.sd-card-actions-right')!;
    expect(
      [...left.querySelectorAll('[data-testid]')].map((node) => node.getAttribute('data-testid')),
    ).toEqual(['action-copy-12', 'action-connect-12', 'action-formats-12']);
    expect([...right.children].map((node) => node.getAttribute('data-testid'))).toEqual([
      'action-delete-12',
      'action-edit-12',
    ]);
    expect(right.lastElementChild).toBe(right.querySelector('[data-testid="action-edit-12"]'));
    expect(right.querySelector('[data-testid="action-delete-12"]')!.className).toContain(
      'border-danger',
    );
    expect(container.querySelector('[data-testid^="action-more-aggregate-"]')).toBeNull();
    expect(container.querySelector('[aria-label="复制受保护链接：演示聚合"]')).not.toBeNull();
  });

  it('exposes copy, delete and switch accessible names with the aggregate name', () => {
    const container = mountCard();
    expect(container.querySelector('[aria-label="复制受保护链接：演示聚合"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="删除聚合 演示聚合"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="停用聚合 演示聚合"]')).not.toBeNull();
  });

  it('uses the public copy label without a token', () => {
    const container = mountCard({ stats: {} });
    expect(container.querySelector('[aria-label="复制链接：演示聚合"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="复制受保护链接：演示聚合"]')).toBeNull();
  });
});

describe('AggregateCard 统一标准卡细节', () => {
  it('keeps the switch visible but disabled while the toggle request is running', () => {
    const container = mount(
      <MemoryRouter>
        <AggregateCard
          aggregate={aggregate()}
          toggling
          onEdit={vi.fn()}
          onWizard={vi.fn()}
          onFormats={vi.fn()}
          onTvboxCheck={vi.fn()}
          onAiInfo={vi.fn()}
          onDelete={vi.fn()}
          onToggle={vi.fn()}
        />
      </MemoryRouter>,
    );
    const toggle = container.querySelector('[role="switch"]')!;
    expect(toggle).toBeDisabled();
    expect(toggle.getAttribute('aria-label')).toBe('停用聚合 演示聚合');
    expect(container.textContent).toContain('已发布');
    expect(container.querySelector('[data-testid="card-actions-12"]')).not.toBeNull();
  });

  it('truncates long name/path with full titles and uses the single-line meta slot', () => {
    const name = '超长名称'.repeat(20);
    const publicPath = `/sub/${'a'.repeat(48)}`;
    const container = mountCard({
      kind: 'ai',
      name,
      publicPath,
      config: { modelIds: [1, 2, 3, 4], scene: 'chat' },
      stats: { models: 4, readyModels: 4 },
    });
    const heading = container.querySelector('h2')!;
    expect(heading.textContent).toBe(name);
    expect(heading.getAttribute('title')).toBe(name);
    expect(heading.className).toContain('truncate');
    const path = container.querySelector('p.font-mono')!;
    expect(path.textContent).toBe(publicPath);
    expect(path.getAttribute('title')).toBe(publicPath);
    expect(path.className).toContain('truncate');
    expect(path.className).not.toContain('break-all');
    const desc = container.querySelector('.sd-card-desc')!;
    expect(desc.textContent).toContain('个模型');
    expect(desc.className).not.toContain('line-clamp-2');
    const meta = container.querySelector('.sd-card-meta')!;
    expect(meta.textContent).toContain('·');
    expect(meta.getAttribute('title')).toContain('已发布');
    expect(meta.getAttribute('title')).toContain('更新于');
    expect(meta.getAttribute('title')).toContain('暂无缓存');
    expect(meta.className).toContain('sd-card-meta');
    expect(meta.className).not.toContain('line-clamp-2');
  });
});

describe('AggregateCard 类型操作完整性', () => {
  it.each([
    ['substore', {}, 'action-formats-12'],
    ['rules', { ruleType: 'proxy' }, 'action-formats-12'],
    ['tvbox', {}, 'action-check-12'],
    ['ai', {}, 'action-gateway-12'],
    ['profile', {}, 'action-edit-profile-12'],
  ] as const)('shows the %s type action %s', (kind, config, testId) => {
    const container = mountCard({ kind, config });
    expect(container.querySelector(`[data-testid="${testId}"]`)).not.toBeNull();
  });

  it('does not show 规则格式 for rules replace/toc aggregates', () => {
    for (const ruleType of ['replace', 'toc']) {
      const container = mountCard({ kind: 'rules', config: { ruleType } });
      expect(container.querySelector('[data-testid^="action-formats-"]')).toBeNull();
    }
  });

  it('links profile aggregates to the profile editor', () => {
    const container = mountCard({ kind: 'profile', publicPath: '/profile/demo.yaml' });
    const link = container.querySelector<HTMLAnchorElement>('a[href="/profile/12"]');
    expect(link).not.toBeNull();
    expect(link).toHaveAccessibleName('打开整包配置编辑器 演示聚合');
  });
});

function gridProps(
  overrides: Partial<React.ComponentProps<typeof AggregateGrid>> = {},
): React.ComponentProps<typeof AggregateGrid> {
  return {
    aggregates: [] as Aggregate[],
    mcpAggregations: [] as McpAggregation[],
    kind: 'all',
    search: '',
    loading: false,
    error: null,
    mcpLoading: false,
    mcpError: null,
    mcpWarning: '',
    togglingId: null,
    mcpTogglingId: null,
    checkingId: null,
    onRetry: vi.fn(),
    onRetryMcp: vi.fn(),
    onClearFilters: vi.fn(),
    onEdit: vi.fn(),
    onWizard: vi.fn(),
    onFormats: vi.fn(),
    onTvboxCheck: vi.fn(),
    onAiInfo: vi.fn(),
    onDelete: vi.fn(),
    onToggle: vi.fn(),
    onMcpEdit: vi.fn(),
    onMcpDelete: vi.fn(),
    onMcpCheck: vi.fn(),
    onMcpToggle: vi.fn(),
    onCreate: vi.fn(),
    onCreateMcp: vi.fn(),
    ...overrides,
  };
}

function gridFixtures(): Aggregate[] {
  return [
    aggregate({ id: 101 }),
    aggregate({ id: 102, kind: 'rules', config: { ruleType: 'proxy' } }),
    aggregate({ id: 103, kind: 'rules', config: { ruleType: 'replace' } }),
    aggregate({ id: 104, kind: 'tvbox', publicPath: '/tvbox/demo.json' }),
    aggregate({ id: 105, kind: 'ai', publicPath: '/cc/demo', stats: { models: 2 } }),
    aggregate({ id: 106, kind: 'profile', publicPath: '/profile/demo.yaml' }),
  ];
}

describe('AggregateGrid 统一网格', () => {
  it('uses one 1/2/3-column stretched grid with uniform card shells', () => {
    const container = mount(
      <MemoryRouter>
        <AggregateGrid {...gridProps({ aggregates: gridFixtures() })} />
      </MemoryRouter>,
    );
    const grid = container.querySelector('[data-testid="aggregates-grid"]')!;
    expect(grid.className).toBe('grid items-stretch gap-3 md:grid-cols-2 xl:grid-cols-3');
    expect(grid.children).toHaveLength(6);
    const classes = new Set<string>();
    for (const card of Array.from(grid.children)) {
      expect(card.tagName).toBe('ARTICLE');
      expect(card.className).toContain('sd-card-paper');
      expect(card.className).not.toContain('min-h-[180px]');
      expect(card.className).not.toContain('md:min-h-[200px]');
      expect(card.className).not.toContain('p-4');
      expect(card.className).not.toContain('flex-wrap');
      expect(card.className).not.toContain('col-span');
      classes.add(card.className);
    }
    expect(classes.size).toBe(1);
    expect(container.querySelectorAll('[data-testid^="action-more-aggregate-"]')).toHaveLength(0);
  });

  it('keeps one card form for 20 cards, including the old compact indices', () => {
    const items = Array.from({ length: 20 }, (_, index) =>
      aggregate({
        id: 200 + index,
        slug: `demo-${index}`,
        name: `聚合 ${index + 1}`,
        publicPath: `/sub/demo-${index}`,
      }),
    );
    const container = mount(
      <MemoryRouter>
        <AggregateGrid {...gridProps({ aggregates: items })} />
      </MemoryRouter>,
    );
    const grid = container.querySelector('[data-testid="aggregates-grid"]')!;
    expect(grid.children).toHaveLength(20);
    const classes = new Set(Array.from(grid.children).map((card) => card.className));
    expect(classes.size).toBe(1);
    for (const index of [2, 3, 8, 9]) {
      expect(grid.children[index].className).toBe(grid.children[0].className);
    }
  });
});

describe('AggregateGrid 合并视图', () => {
  it('renders normal and MCP cards together only in the merged view', () => {
    const merged = mount(
      <MemoryRouter>
        <AggregateGrid
          {...gridProps({
            aggregates: [aggregate({ id: 101 })],
            mcpAggregations: [mcpAggregation()],
          })}
        />
      </MemoryRouter>,
    );
    const mergedGrid = merged.querySelector('[data-testid="aggregates-grid"]')!;
    expect(mergedGrid.children).toHaveLength(2);
    expect(
      merged.querySelector('[data-testid="card-substore-101"]')?.getAttribute('aria-label'),
    ).toBe('演示聚合 聚合');
    expect(merged.querySelector('[data-testid="card-mcp-201"]')?.getAttribute('aria-label')).toBe(
      '聚合 C MCP 聚合',
    );

    const mcpOnly = mount(
      <MemoryRouter>
        <AggregateGrid
          {...gridProps({
            kind: 'mcp',
            aggregates: [aggregate({ id: 101 })],
            mcpAggregations: [mcpAggregation()],
          })}
        />
      </MemoryRouter>,
    );
    expect(mcpOnly.querySelector('[data-testid="card-mcp-201"]')).not.toBeNull();
    expect(mcpOnly.querySelector('[data-testid="card-substore-101"]')).toBeNull();
    expect(mcpOnly.querySelector('[data-testid="aggregates-grid"]')!.children).toHaveLength(1);

    const normalOnly = mount(
      <MemoryRouter>
        <AggregateGrid
          {...gridProps({
            kind: 'rules',
            aggregates: [aggregate({ id: 102, kind: 'rules', config: { ruleType: 'proxy' } })],
            mcpAggregations: [mcpAggregation()],
          })}
        />
      </MemoryRouter>,
    );
    expect(normalOnly.querySelector('[data-testid="card-rules-102"]')).not.toBeNull();
    expect(normalOnly.querySelector('[data-testid="card-mcp-201"]')).toBeNull();
  });
});

describe('AggregateGrid 状态', () => {
  it('shows six fixed-height skeletons in the real grid while loading', () => {
    const container = mount(
      <MemoryRouter>
        <AggregateGrid {...gridProps({ loading: true })} />
      </MemoryRouter>,
    );
    const loading = container.querySelector('[data-testid="state-loading"]')!;
    expect(loading.className).toBe('grid items-stretch gap-3 md:grid-cols-2 xl:grid-cols-3');
    expect(loading.getAttribute('role')).toBe('status');
    expect(loading.getAttribute('aria-busy')).toBe('true');
    expect(loading.children).toHaveLength(6);
    for (const block of Array.from(loading.children)) {
      expect(block.className).toContain('h-[var(--sd-card-h)]');
      expect(block.className).not.toContain('min-h-[180px]');
      expect(block.className).not.toContain('md:min-h-[200px]');
    }
    expect(container.querySelector('[data-testid="aggregates-grid"]')).toBeNull();
  });

  it('shows the same skeletons while the MCP source is loading under kind=mcp', () => {
    const container = mount(
      <MemoryRouter>
        <AggregateGrid {...gridProps({ kind: 'mcp', mcpLoading: true })} />
      </MemoryRouter>,
    );
    expect(container.querySelector('[data-testid="state-loading"]')?.children).toHaveLength(6);
  });
});

describe('AggregateGrid 错误状态', () => {
  it('shows single-source error states and retries only that source', () => {
    const onRetry = vi.fn();
    const onRetryMcp = vi.fn();
    const normal = mount(
      <MemoryRouter>
        <AggregateGrid
          {...gridProps({ kind: 'rules', error: new Error('boom'), onRetry, onRetryMcp })}
        />
      </MemoryRouter>,
    );
    expect(normal.querySelector('[data-testid="state-error"]')).not.toBeNull();
    expect(normal.querySelector('[data-testid="state-mcp-error"]')).toBeNull();
    click(findButton('重试', normal)!);
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onRetryMcp).not.toHaveBeenCalled();

    const mcp = mount(
      <MemoryRouter>
        <AggregateGrid
          {...gridProps({ kind: 'mcp', mcpError: new Error('boom'), onRetry, onRetryMcp })}
        />
      </MemoryRouter>,
    );
    expect(mcp.querySelector('[data-testid="state-mcp-error"]')).not.toBeNull();
    expect(mcp.querySelector('[data-testid="state-error"]')).toBeNull();
    click(findButton('重试', mcp)!);
    expect(onRetryMcp).toHaveBeenCalledTimes(1);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

describe('AggregateGrid 合并视图错误', () => {
  it('isolates a source error in the merged view and keeps the other source cards', () => {
    const onRetry = vi.fn();
    const onRetryMcp = vi.fn();
    const normalFailed = mount(
      <MemoryRouter>
        <AggregateGrid
          {...gridProps({
            error: new Error('boom'),
            mcpAggregations: [mcpAggregation()],
            onRetry,
            onRetryMcp,
          })}
        />
      </MemoryRouter>,
    );
    const normalInline = normalFailed.querySelector('[data-testid="error-normal-inline"]')!;
    expect(normalInline.textContent).toContain('普通聚合加载失败');
    expect(normalFailed.querySelector('[data-testid="error-mcp-inline"]')).toBeNull();
    expect(normalFailed.querySelector('[data-testid="card-mcp-201"]')).not.toBeNull();
    click(normalInline.querySelector('button')!);
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onRetryMcp).not.toHaveBeenCalled();

    const mcpFailed = mount(
      <MemoryRouter>
        <AggregateGrid
          {...gridProps({
            aggregates: [aggregate({ id: 101 })],
            mcpError: new Error('boom'),
            onRetry,
            onRetryMcp,
          })}
        />
      </MemoryRouter>,
    );
    const mcpInline = mcpFailed.querySelector('[data-testid="error-mcp-inline"]')!;
    expect(mcpInline.textContent).toContain('MCP 聚合加载失败');
    expect(mcpFailed.querySelector('[data-testid="error-normal-inline"]')).toBeNull();
    expect(mcpFailed.querySelector('[data-testid="card-substore-101"]')).not.toBeNull();
    click(mcpInline.querySelector('button')!);
    expect(onRetryMcp).toHaveBeenCalledTimes(1);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

it('shows empty and filtered empty states with their own actions', () => {
  const onCreate = vi.fn();
  const empty = mount(
    <MemoryRouter>
      <AggregateGrid {...gridProps({ onCreate })} />
    </MemoryRouter>,
  );
  expect(empty.querySelector('[data-testid="state-empty"]')).not.toBeNull();
  click(findButton('新建聚合', empty)!);
  expect(onCreate).toHaveBeenCalledTimes(1);
  const onCreateMcp = vi.fn();
  const mcpEmpty = mount(
    <MemoryRouter>
      <AggregateGrid {...gridProps({ kind: 'mcp', onCreateMcp })} />
    </MemoryRouter>,
  );
  expect(mcpEmpty.querySelector('[data-testid="state-mcp-empty"]')?.textContent).toContain(
    '还没有 MCP 聚合',
  );
  click(findButton('新建聚合', mcpEmpty)!);
  expect(onCreateMcp).toHaveBeenCalledTimes(1);
  const onClearFilters = vi.fn();
  const panel = empty.querySelector('[data-testid="empty-state-panel"]');
  expect(panel).not.toBeNull();
  expect(panel?.className).toContain('max-w-[640px]');
  expect(panel?.className).toContain('mx-auto');
  expect(panel?.parentElement?.className).toContain('justify-center');
  expect(empty.querySelector('[data-testid="state-empty"] .sd-particles')).not.toBeNull();
  expect(mcpEmpty.querySelector('[data-testid="empty-state-panel"]')).not.toBeNull();
  expect(mcpEmpty.querySelector('[data-testid="state-mcp-empty"] .sd-particles')).not.toBeNull();

  const searchedMcp = mount(
    <MemoryRouter>
      <AggregateGrid {...gridProps({ kind: 'mcp', search: '不存在' })} />
    </MemoryRouter>,
  );
  expect(searchedMcp.querySelector('[data-testid="empty-state-panel"]')).not.toBeNull();
  expect(searchedMcp.querySelector('[data-testid="state-mcp-empty"] .sd-particles')).toBeNull();

  const filtered = mount(
    <MemoryRouter>
      <AggregateGrid {...gridProps({ kind: 'rules', onClearFilters })} />
    </MemoryRouter>,
  );
  const filteredEmpty = filtered.querySelector('[data-testid="state-filtered-empty"]')!;
  expect(filteredEmpty.textContent).toContain('没有匹配的聚合');
  click(findButton('清除筛选', filtered)!);
  expect(onClearFilters).toHaveBeenCalledTimes(1);
  expect(filteredEmpty.querySelector('a[href="/aggregates"]')?.textContent).toContain(
    '查看全部聚合',
  );

  const searched = mount(
    <MemoryRouter>
      <AggregateGrid {...gridProps({ search: '不存在' })} />
    </MemoryRouter>,
  );
  expect(searched.querySelector('[data-testid="state-filtered-empty"]')).not.toBeNull();
});

describe('AggregateGrid 来源警告', () => {
  it('shows the MCP warning when the source reports one', () => {
    const container = mount(
      <MemoryRouter>
        <AggregateGrid
          {...gridProps({
            mcpAggregations: [mcpAggregation()],
            mcpWarning: 'MCP 对外地址未配置',
          })}
        />
      </MemoryRouter>,
    );
    expect(container.querySelector('[data-testid="mcp-warning"]')?.textContent).toBe(
      'MCP 对外地址未配置',
    );
  });
});

function mountMcpCard(overrides: Partial<React.ComponentProps<typeof AggregationCard>> = {}): {
  container: HTMLElement;
  callbacks: React.ComponentProps<typeof AggregationCard>['callbacks'];
} {
  const callbacks = {
    onEdit: vi.fn(),
    onDelete: vi.fn(),
    onCheck: vi.fn(),
    onToggleEnabled: vi.fn(),
  };
  const container = mount(
    <MemoryRouter>
      <AggregationCard
        aggregation={mcpAggregation()}
        checking={false}
        updating={false}
        callbacks={callbacks}
        {...overrides}
      />
    </MemoryRouter>,
  );
  return { container, callbacks };
}

describe('AggregationCard MCP 关键操作', () => {
  it('renders the MCP card shell, member summary and named actions', () => {
    const { container, callbacks } = mountMcpCard();
    const card = container.querySelector('[data-testid="card-mcp-201"]')!;
    expect(card.tagName).toBe('ARTICLE');
    expect(card.className).toContain('sd-card-paper');
    expect(card.getAttribute('aria-label')).toBe('聚合 C MCP 聚合');
    expect(container.textContent).toContain('成员 2/2 · 工具 5 · Token 1/2');
    expect(container.textContent).toContain('https://deck.example.com/mcp/g/demo-deck');
    expect(container.textContent).not.toMatch(/token=/i);
    expect(container.querySelector('[data-testid="card-actions-201"]')).not.toBeNull();

    const copy = container.querySelector('[data-testid="action-copy-201"]')!;
    expect(copy).toHaveAccessibleName(/复制聚合地址.*聚合 C/);
    const check = container.querySelector('[data-testid="action-check-201"]')!;
    expect(check).toHaveAccessibleName('检查 MCP 聚合 聚合 C');
    const manage = container.querySelector<HTMLAnchorElement>('[data-testid="action-manage-201"]')!;
    expect(manage.getAttribute('href')).toBe('/aggregates/mcp/201');
    expect(manage).toHaveAccessibleName('管理 MCP 聚合 聚合 C');
    const del = container.querySelector('[data-testid="action-delete-201"]')!;
    expect(del).toHaveAccessibleName('删除 MCP 聚合 聚合 C');
    const edit = container.querySelector('[data-testid="action-edit-201"]')!;
    expect(edit).toHaveAccessibleName('编辑 MCP 聚合 聚合 C');
    const toggle = container.querySelector('[data-testid="action-toggle-201"]')!;
    expect(toggle).toHaveAccessibleName('停用 MCP 聚合 聚合 C');

    click(check);
    expect(callbacks.onCheck).toHaveBeenCalledWith(expect.objectContaining({ id: 201 }));
    click(edit);
    expect(callbacks.onEdit).toHaveBeenCalledWith(expect.objectContaining({ id: 201 }));
    click(del);
    expect(callbacks.onDelete).toHaveBeenCalledWith(expect.objectContaining({ id: 201 }));
    click(toggle);
    expect(callbacks.onToggleEnabled).toHaveBeenCalledWith(
      expect.objectContaining({ id: 201 }),
      false,
    );
  });

  it('shows checking and updating loading states while requests run', () => {
    const checking = mountMcpCard({ checking: true }).container;
    const check = checking.querySelector('[data-testid="action-check-201"]')!;
    expect(check).toBeDisabled();
    expect(check.getAttribute('aria-busy')).toBe('true');

    const updating = mountMcpCard({ updating: true }).container;
    const toggle = updating.querySelector('[data-testid="action-toggle-201"]')!;
    expect(toggle).toBeDisabled();
  });
});

describe('AggregateTokenField', () => {
  it('detects a stored non-profile token from the vault and offers rotate/clear', () => {
    const existing = aggregate({ id: 31, kind: 'rules', stats: {}, ruleIds: [1] });
    secretVault.set(aggregateSecretKey(31), 'vault-secret');
    const container = mount(
      <AggregateTokenField
        form={createAggregateForm(existing)}
        patch={vi.fn()}
        existing={existing}
      />,
    );
    const toggle = container.querySelector('[role="switch"]')!;
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect(container.querySelector('#aggregate-token-enabled')).not.toBeNull();
    expect(container.querySelector('label[for="aggregate-token-enabled"]')).not.toBeNull();
    expect(container.textContent).toContain('已保存的访问密钥');
    expect(container.textContent).toContain('轮换');
    expect(container.textContent).toContain('清除');
    expect(container.textContent).not.toContain('未启用访问密钥');
    expect(container.textContent).not.toContain('vault-secret');
    expect(container.querySelectorAll('input')).toHaveLength(0);
  });

  it.each(['ai', 'profile'] as const)('only offers rotate for a stored forced %s token', (kind) => {
    const existing = aggregate({
      id: kind === 'ai' ? 33 : 34,
      kind,
      stats: { hasAccessToken: true },
    });
    const container = mount(
      <AggregateTokenField
        form={createAggregateForm(existing)}
        patch={vi.fn()}
        existing={existing}
      />,
    );
    expect(container.textContent).toContain('已保存的访问密钥');
    expect(container.querySelector('[role="switch"]')!.getAttribute('aria-checked')).toBe('true');
    expect(container.textContent).toContain('轮换');
    expect(container.textContent).not.toContain('清除');
  });

  it('keeps the switch off when neither stats nor the vault has a token', () => {
    const existing = aggregate({ id: 32, stats: {} });
    const container = mount(
      <AggregateTokenField
        form={createAggregateForm(existing)}
        patch={vi.fn()}
        existing={existing}
      />,
    );
    expect(container.querySelector('[role="switch"]')!.getAttribute('aria-checked')).toBe('false');
    expect(container.textContent).toContain('未启用访问密钥，公开链接不鉴权');
  });
});

describe('AggregateTokenField 复制受保护链接', () => {
  it('vault 有值时确认后复制完整 URL，不 refetch、不在 DOM 暴露明文', async () => {
    const token = 'stored-vault-token';
    const existing = aggregate({ id: 41, kind: 'rules', stats: { hasAccessToken: true } });
    secretVault.set(aggregateSecretKey(existing.id), token);
    const container = mount(
      <AggregateTokenField
        form={createAggregateForm(existing)}
        patch={vi.fn()}
        existing={existing}
      />,
    );

    click(findButton('复制受保护链接', container)!);
    const dialog = await findDialog('复制受保护的链接？');
    expect(dialog.textContent).toContain('链接包含访问密钥，请勿公开分享；完整值只写入剪贴板。');
    expect(container.innerHTML).not.toContain(token);
    expect(findButton('轮换', dialog)).toBeUndefined();

    click(findButton('复制链接', dialog)!);
    await waitFor(() => expect(copyText).toHaveBeenCalledTimes(1));
    expect(vi.mocked(copyText).mock.calls[0][0]).toContain(`/sub/demo?token=${token}`);
    expect(api.aggregate).not.toHaveBeenCalled();
  });

  it('轮换未保存时禁用复制，并提示保存后可用', () => {
    const existing = aggregate({ id: 42, kind: 'rules', stats: { hasAccessToken: true } });
    secretVault.set(aggregateSecretKey(existing.id), 'old-token');
    const form = {
      ...createAggregateForm(existing),
      tokenKind: 'set' as const,
      tokenValue: 'pending-token',
      tokenEnabled: true,
    };
    const container = mount(
      <AggregateTokenField form={form} patch={vi.fn()} existing={existing} />,
    );

    expect(container.textContent).toContain('保存后可用');
    expect(container.textContent).toContain('保存后可复制受保护链接');
    const copy = findButton('复制受保护链接', container)!;
    expect(copy).toBeDisabled();
    const input = container.querySelector<HTMLInputElement>('input[type="password"]')!;
    expect(input.value).toBe('pending-token');
    expect(container.textContent).not.toContain('pending-token');
    expect(copyText).not.toHaveBeenCalled();
  });
});

describe('AggregateTokenField 复制失败提示', () => {
  it('vault 空且 refetch 仍无 token 时阻止复制并显示原因', async () => {
    const existing = aggregate({ id: 43, kind: 'rules', stats: { hasAccessToken: true } });
    vi.mocked(api.aggregate).mockResolvedValue({} as never);
    const container = mount(
      <AggregateTokenField
        form={createAggregateForm(existing)}
        patch={vi.fn()}
        existing={existing}
      />,
    );

    click(findButton('复制受保护链接', container)!);
    await waitFor(() => {
      expect(container.textContent).toContain('无法读取访问密钥；请重试或先轮换');
    });
    expect(api.aggregate).toHaveBeenCalledTimes(1);
    expect(copyText).not.toHaveBeenCalled();
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  });
});

describe('AggregateCard 复制受保护链接', () => {
  it('vault 空时 refetch 一次，找到 token 后确认复制', async () => {
    const existing = aggregate({ id: 44, stats: { hasAccessToken: true } });
    vi.mocked(api.aggregate).mockImplementation(async () => {
      secretVault.set(aggregateSecretKey(existing.id), 'card-fetched-token');
      return {} as never;
    });
    const container = mount(
      <MemoryRouter>
        <AggregateCard
          aggregate={existing}
          onEdit={vi.fn()}
          onWizard={vi.fn()}
          onFormats={vi.fn()}
          onTvboxCheck={vi.fn()}
          onAiInfo={vi.fn()}
          onDelete={vi.fn()}
          onToggle={vi.fn()}
        />
      </MemoryRouter>,
    );

    click(container.querySelector('[data-testid="action-copy-44"]')!);
    await findDialog('复制受保护的链接？');
    expect(api.aggregate).toHaveBeenCalledTimes(1);
    const dialog = await findDialog('复制受保护的链接？');
    click(findButton('复制链接', dialog)!);
    await waitFor(() => expect(copyText).toHaveBeenCalledTimes(1));
    expect(vi.mocked(copyText).mock.calls[0][0]).toContain('/sub/demo?token=card-fetched-token');
  });

  it('vault 空且 refetch 成功仍无 token 时阻止复制，不静默降级', async () => {
    const existing = aggregate({ id: 45, stats: { hasAccessToken: true } });
    vi.mocked(api.aggregate).mockResolvedValue({} as never);
    const container = mount(
      <MemoryRouter>
        <AggregateCard
          aggregate={existing}
          onEdit={vi.fn()}
          onWizard={vi.fn()}
          onFormats={vi.fn()}
          onTvboxCheck={vi.fn()}
          onAiInfo={vi.fn()}
          onDelete={vi.fn()}
          onToggle={vi.fn()}
        />
      </MemoryRouter>,
    );

    click(container.querySelector('[data-testid="action-copy-45"]')!);
    await waitFor(() => {
      expect(container.textContent).toContain('无法读取访问密钥；请重试或先轮换');
    });
    expect(copyText).not.toHaveBeenCalled();
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  });
});

describe('AiGatewayDialog 轮换与复制拆分', () => {
  function aiAggregate(): Aggregate {
    return aggregate({
      id: 46,
      kind: 'ai',
      slug: 'demo',
      publicPath: '/cc/demo',
      config: {},
      stats: { hasAccessToken: true },
    });
  }

  it('只提供复制受保护链接与轮换；轮换不自动复制并显示一次性面板', async () => {
    secretVault.set(aggregateSecretKey(46), 'old-gateway-token');
    vi.mocked(api.updateAggregate).mockResolvedValue({} as never);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    mount(
      <QueryClientProvider client={queryClient}>
        <AiGatewayDialog open onOpenChange={vi.fn()} aggregate={aiAggregate()} />
      </QueryClientProvider>,
    );

    expect(findButton('复制受保护链接')).toBeTruthy();
    expect(findButton('轮换并复制')).toBeUndefined();
    expect(findButton('复制公开地址（不含密钥）')).toBeUndefined();

    click(findButton('轮换')!);
    const rotateDialog = await findDialog('轮换网关密钥？');
    expect(rotateDialog.textContent).toContain(
      '旧密钥立即失效，已分发链接和客户端需要更新；新密钥只显示一次。',
    );
    click(findButton('轮换密钥', rotateDialog)!);
    await waitFor(() => expect(api.updateAggregate).toHaveBeenCalledTimes(1));
    expect(copyText).not.toHaveBeenCalled();

    const newToken = String(
      (vi.mocked(api.updateAggregate).mock.calls[0][1] as { accessToken?: string }).accessToken ||
        '',
    );
    expect(newToken).not.toBe('');
    expect(document.body.innerHTML).not.toContain(newToken);
    expect(document.body.textContent).not.toContain(newToken);
    expect(document.body.textContent).toContain('新网关密钥（仅显示一次）');
    expect(findButton('复制密钥')).toBeTruthy();
    expect(findButton('复制受保护链接')).toBeTruthy();

    click(findButton('完成')!);
    const closeDialog = await findDialog('尚未复制，确定关闭？');
    click(findButton('仍然关闭', closeDialog)!);
    await waitFor(() => {
      expect(document.body.textContent).not.toContain('新网关密钥（仅显示一次）');
    });
  });
});

describe('ProfileBaseSection', () => {
  it('keeps the slug read-only and exposes the public path without a token', () => {
    const onName = vi.fn();
    const container = mount(
      <ProfileBaseSection
        aggregate={aggregate({ kind: 'profile', publicPath: '/profile/demo.yaml' })}
        name="演示聚合"
        enabled
        onName={onName}
        onEnabled={vi.fn()}
      />,
    );
    const name = container.querySelector<HTMLInputElement>('#profile-name')!;
    typeInto(name, '新名字');
    expect(onName).toHaveBeenCalledWith('新名字');
    const path = container.querySelector<HTMLInputElement>('#profile-path')!;
    expect(path.readOnly).toBe(true);
    expect(path.value).toBe('/profile/demo.yaml');
    expect(container.textContent).toContain(
      '公开路径不可修改；一次性全量迁移会将其重随机，旧链接将失效。',
    );
    expect(within(container).getByLabelText(/发布到公开链接/)).toHaveAttribute(
      'id',
      'profile-publish-enabled',
    );
    expect(container.textContent).toContain('复制公开地址（不含密钥）');
    expect(container.textContent).not.toContain('token=');
  });
});

describe('BudgetFields label 关联', () => {
  it('预算开关与硬上限动作可被 label 定位', () => {
    const container = mount(
      <BudgetFields
        value={{
          enabled: true,
          dailyTokens: '',
          monthlyTokens: '',
          dailyCost: '',
          monthlyCost: '',
          softPercent: '',
          hardAction: 'reject',
        }}
        onChange={vi.fn()}
      />,
    );
    expect(within(container).getByLabelText('启用预算')).toHaveAttribute('id', 'budget-enabled');
    expect(within(container).getByLabelText('硬上限动作')).toHaveAttribute('id', 'budget-hard');
  });
});
