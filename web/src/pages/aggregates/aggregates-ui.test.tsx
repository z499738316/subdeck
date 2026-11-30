import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Aggregate, JsonObject, McpAggregation } from '@/lib/api-types';
import { RESOURCE_CARD_GRID_CLASS } from '@/components/common/resource-card-grid';
import { api } from '@/lib/api';
import { copyText } from '@/lib/copy';
import { aggregateSecretKey, secretVault } from '@/lib/secret-vault';
import { AggregateToolbar } from './aggregate-toolbar';
import { AggregateGrid } from './aggregate-grid';
import { AggregateCard } from './aggregate-card';
import { SubscriptionList } from './subscription-list';
import type { SubscriptionSummary } from './subscription-model';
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
  const node = [...container.querySelectorAll<HTMLElement>('dt, div')].find(
    (candidate) => candidate.children.length === 0 && candidate.textContent === label,
  );
  if (!node) throw new Error(`missing stat: ${label}`);
  return node.nextElementSibling?.textContent ?? '';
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
      file: 0,
      ai: 1,
      profile: 0,
      mcp: 2,
    },
    stats: { total: 6, enabled: 3, protected: 2, expired: 2 },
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
  it('renders nine aria-pressed chips with the new labels and reports kind changes', () => {
    const onKindChange = vi.fn();
    const container = mount(
      <AggregateToolbar {...toolbarProps({ kind: 'rules', onKindChange })} />,
    );
    const group = container.querySelector('[role="group"][aria-label="聚合类型筛选"]');
    expect(group).not.toBeNull();
    const chips = [...group!.querySelectorAll('button[data-testid^="filter-"]')];
    expect(chips).toHaveLength(9);
    const expected: [string, string][] = [
      ['filter-all', '全部'],
      ['filter-rules', '规则'],
      ['filter-tvbox', 'TVBox'],
      ['filter-book_source', '书源'],
      ['filter-ai', 'AI 聚合'],
      ['filter-profile', '整包配置'],
      ['filter-file', '文件'],
      ['filter-substore', '代理订阅'],
      ['filter-mcp', 'MCP 聚合'],
    ];
    expect(chips.map((chip) => chip.getAttribute('data-testid')).sort()).toEqual(
      expected.map(([testId]) => testId).sort(),
    );
    for (const [testId, label] of expected) {
      const chip = group!.querySelector(`[data-testid="${testId}"]`)!;
      expect(chip.hasAttribute('aria-pressed')).toBe(true);
      expect(chip.textContent).toContain(label);
    }
    expect(group!.querySelector('[data-testid="filter-rules"]')!.getAttribute('aria-pressed')).toBe(
      'true',
    );
    expect(group!.querySelector('[data-testid="filter-all"]')!.getAttribute('aria-pressed')).toBe(
      'false',
    );
    expect(container.querySelectorAll('[role="tab"], [role="tablist"]')).toHaveLength(0);
    expect(container.textContent).toContain('6 个结果');
    expect(group!.querySelector('[data-testid="filter-all"]')!.textContent).toContain('6');
    expect(group!.querySelector('[data-testid="filter-mcp"]')!.textContent).toContain('2');
    expect(container.textContent).not.toContain('AI 网关');
    expect(container.textContent).not.toContain('网关场景');

    click(group!.querySelector('[data-testid="filter-mcp"]')!);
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
    // 已到期 tile 在 MCP 未就绪时显示 —（AC-21）；筛选芯片本身不出现占位。
    expect(loading.querySelector('[data-testid="stat-aggregate-expired"]')?.textContent).toBe(
      '已到期—加载中',
    );
    expect(loading.textContent).not.toContain('独立页');

    const failed = mount(<AggregateToolbar {...toolbarProps({ mcpState: 'error' })} />);
    const failedChip = failed.querySelector('[data-testid="filter-mcp"]')!;
    expect(failedChip.querySelector('.num')).toBeNull();
    expect(failedChip.textContent).toBe('MCP 聚合');
    expect(failedChip.getAttribute('title')).toBe('MCP 聚合不可用');
    expect(failed.querySelector('[data-testid="stat-aggregate-expired"]')?.textContent).toBe(
      '已到期—统计不可用',
    );
    expect(failed.textContent).not.toContain('独立页');
  });

  it('fixes the search box to --layout-search-w at ≥720 and full width below', () => {
    const container = mount(<AggregateToolbar {...toolbarProps()} />);
    const wrapper = container.querySelector('#aggregate-search')?.parentElement as HTMLElement;
    expect(wrapper.className).toContain('w-full');
    expect(wrapper.className).toContain('md:w-[var(--layout-search-w)]');
    expect(wrapper.className).toContain('flex-none');
    expect(wrapper.className).toContain('md:min-w-0');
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

describe('AggregateToolbar 操作位置', () => {
  it('moves refresh/create into the search toolbar and keeps the page hero action-free', () => {
    const onRefresh = vi.fn();
    const onCreate = vi.fn();
    const container = mount(<AggregateToolbar {...toolbarProps({ onRefresh, onCreate })} />);
    const hero = container.querySelector('[data-testid="page-hero"]')!;
    expect(hero.querySelectorAll('button')).toHaveLength(0);

    const searchToolbar = container.querySelector('[role="toolbar"][aria-label="聚合搜索"]')!;
    const refresh = searchToolbar.querySelector('[data-testid="action-refresh-aggregates"]')!;
    const create = searchToolbar.querySelector('[data-testid="action-new-aggregate"]')!;
    expect(refresh).not.toBeNull();
    expect(create).not.toBeNull();
    expect(create.textContent).toBe('');
    expect(create.getAttribute('aria-label')).toBe('新建');
    expect(create.getAttribute('title')).toBe('新建');
    expect(
      refresh.compareDocumentPosition(create) & Node.DOCUMENT_POSITION_FOLLOWING,
      '刷新在新建之前',
    ).toBeTruthy();

    click(refresh);
    click(create);
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(onCreate).toHaveBeenCalledTimes(1);
  });

  it('keeps the refresh loading state in the toolbar', () => {
    const container = mount(
      <AggregateToolbar {...toolbarProps({ kind: 'ai', refreshing: true })} />,
    );
    const refresh = container.querySelector('[data-testid="action-refresh-aggregates"]')!;
    expect(refresh).toHaveAttribute('aria-busy', 'true');
    expect(refresh).toBeDisabled();
  });
});

describe('AggregateToolbar 统计口径', () => {
  it('renders four stats and the fixed explanation without a header pill', () => {
    const container = mount(<AggregateToolbar {...toolbarProps()} />);
    expect(container.querySelector('h1')?.textContent).toBe('聚合');
    expect(container.textContent).not.toContain('公开链接与访问密钥在此创建。');
    expect(container.querySelector('[role="toolbar"][aria-label="聚合筛选与统计"]')).not.toBeNull();
    expect(statValue(container, '聚合总数')).toBe('6');
    expect(statValue(container, '已发布')).toBe('3');
    expect(statValue(container, '受保护')).toBe('2');
    expect(statValue(container, '已到期')).toBe('2');
    expect(container.textContent).toContain('受保护：普通聚合按已保存密钥、MCP 按有效 Token。');
    expect(container.textContent).not.toContain('有缓存');
    expect(container.textContent).not.toContain('缓存');
    expect(container.querySelector('[role="status"]')).toBeNull();
    expect(container.querySelector('.sd-scene-pill')).toBeNull();
  });

  it('explains partial stats while MCP is loading and shows — for 已到期', () => {
    const container = mount(
      <AggregateToolbar
        {...toolbarProps({
          mcpState: 'loading',
          stats: { total: 4, enabled: 2, protected: 1, expired: 1 },
        })}
      />,
    );
    expect(statValue(container, '聚合总数')).toBe('4');
    expect(statValue(container, '已发布')).toBe('2');
    expect(statValue(container, '受保护')).toBe('1');
    // 已到期需要普通 + MCP 两路都就绪，MCP 加载中不显示假数字。
    expect(statValue(container, '已到期')).toBe('—');
    expect(container.querySelector('[role="status"]')?.textContent).toBe(
      'MCP 加载中，统计与计数未含 MCP',
    );
    expect(container.querySelector('.sd-scene-pill')).toBeNull();
    expect(container.querySelector('[data-testid="filter-mcp"] .num')).toBeNull();
  });
});

describe('AggregateToolbar 统计口径与降级', () => {
  it('ties 已到期 and the stat notice to both sources', () => {
    const loading = mount(
      <AggregateToolbar
        {...toolbarProps({
          normalState: 'loading',
          stats: { total: 2, enabled: 1, protected: 1, expired: 0 },
        })}
      />,
    );
    expect(statValue(loading, '聚合总数')).toBe('2');
    expect(statValue(loading, '已到期')).toBe('—');
    expect(loading.querySelector('[role="status"]')?.textContent).toBe(
      '普通聚合加载中，统计仅含 MCP',
    );
    expect(loading.querySelector('.sd-scene-pill')).toBeNull();

    const failed = mount(
      <AggregateToolbar
        {...toolbarProps({
          normalState: 'error',
          stats: { total: 2, enabled: 1, protected: 1, expired: 0 },
        })}
      />,
    );
    expect(statValue(failed, '聚合总数')).toBe('2');
    expect(statValue(failed, '已到期')).toBe('—');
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
          stats: { total: 0, enabled: 0, protected: 0, expired: 0 },
        })}
      />,
    );
    for (const label of ['聚合总数', '已发布', '受保护', '已到期']) {
      expect(statValue(container, label)).toBe('—');
    }
    expect(container.querySelector('[role="status"]')?.textContent).toBe('统计不可用');
    expect(container.querySelector('.sd-scene-pill')).toBeNull();
  });
});

describe('AggregateToolbar AI 分支', () => {
  it('uses the AI header/create label and swaps generic stats for the overview slot', () => {
    const container = mount(
      <AggregateToolbar
        {...toolbarProps({
          kind: 'ai',
          overview: <div data-testid="overview-slot">概览槽</div>,
        })}
      />,
    );
    expect(container.querySelector('h1')?.textContent).toBe('AI 聚合');
    expect(container.textContent).not.toContain('一个地址接入多类模型；用 model 选择。');
    expect(
      container.querySelector('[data-testid="action-new-aggregate"]')?.getAttribute('aria-label'),
    ).toBe('新建 AI 聚合');
    expect(container.querySelector('[data-testid="overview-slot"]')).not.toBeNull();
    // 2026-11-30 界面批：9 个页签统一显示 URL 提示（<720 由 CSS 隐藏）。
    expect(container.textContent).toContain('筛选与搜索会写入 URL，可直接分享。');
    expect(container.textContent).not.toContain('聚合总数');
    expect(container.textContent).not.toContain('AI 网关');
  });

  it('keeps the generic header, stats and URL note for non-AI kinds', () => {
    const container = mount(
      <AggregateToolbar
        {...toolbarProps({
          kind: 'rules',
          overview: <div data-testid="overview-slot">概览槽</div>,
        })}
      />,
    );
    expect(container.querySelector('h1')?.textContent).toBe('聚合');
    expect(container.querySelector('[data-testid="overview-slot"]')).toBeNull();
    expect(container.textContent).toContain('聚合总数');
    expect(container.textContent).toContain('筛选与搜索会写入 URL，可直接分享。');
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
    const desc = container.querySelector('[data-slot="desc"]')!;
    expect(desc.textContent).toContain('主备');
    expect(desc.className).not.toContain('line-clamp-2');
    const meta = container.querySelector('.sd-card-meta')!;
    expect(container.textContent).toContain('健康');
    expect(container.querySelector('[data-testid="card-facts-12"]')?.textContent).toContain('目标');
    expect(meta.getAttribute('title')).toContain('已发布');
    expect(meta.getAttribute('title')).toContain('更新于');
    expect(container.querySelector('[data-testid="card-facts-12"]')?.textContent).toContain('—');
    expect(meta.className).toContain('sd-card-meta');
    expect(meta.className).not.toContain('line-clamp-2');
  });
});

describe('AggregateCard 类型操作完整性', () => {
  it.each([
    ['substore', {}, 'action-formats-12'],
    ['rules', { ruleType: 'proxy' }, 'action-formats-12'],
    ['tvbox', {}, 'action-check-12'],
    ['ai', {}, 'action-access-ai-12'],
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
    for (const token of RESOURCE_CARD_GRID_CLASS.split(' ')) {
      expect(grid.classList.contains(token), `栅格包含共享类 ${token}`).toBe(true);
    }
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
  it('shows six skeletons at the shared card min height while loading', () => {
    const container = mount(
      <MemoryRouter>
        <AggregateGrid {...gridProps({ loading: true })} />
      </MemoryRouter>,
    );
    const loading = container.querySelector('[data-testid="state-loading"]')!;
    expect(loading.className).toBe(RESOURCE_CARD_GRID_CLASS);
    expect(loading.getAttribute('role')).toBe('status');
    expect(loading.getAttribute('aria-busy')).toBe('true');
    expect(loading.children).toHaveLength(6);
    for (const block of Array.from(loading.children)) {
      expect(block.className).toContain('sd-card');
      expect(block.className).not.toContain('h-[var(--sd-card-h)]');
      expect(block.className).not.toContain('min-h-[180px]');
      expect(block.className).not.toContain('md:min-h-[200px]');
      expect(block.className).not.toMatch(/h-\[(232|240)px\]/);
      // 统一骨架：严格 6 个槽位。
      expect(block.children).toHaveLength(6);
      expect(block.children[3].className).toContain('sd-card-facts');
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

it('shows empty and filtered empty states without duplicate create buttons', () => {
  const empty = mount(
    <MemoryRouter>
      <AggregateGrid {...gridProps()} />
    </MemoryRouter>,
  );
  const emptyState = empty.querySelector('[data-testid="state-empty"]')!;
  expect(emptyState).not.toBeNull();
  expect(emptyState.textContent).toContain('还没有聚合。');
  expect(emptyState.textContent).toContain('点击右上角 +，先选择类型再创建。');
  expect(emptyState.querySelectorAll('button')).toHaveLength(0);
  expect(empty.querySelector('[data-testid="action-new-aggregate"]')).toBeNull();

  const mcpEmpty = mount(
    <MemoryRouter>
      <AggregateGrid {...gridProps({ kind: 'mcp' })} />
    </MemoryRouter>,
  );
  const mcpEmptyState = mcpEmpty.querySelector('[data-testid="state-mcp-empty"]')!;
  expect(mcpEmptyState.textContent).toContain('还没有 MCP 聚合。');
  expect(mcpEmptyState.textContent).toContain('点击右上角 + 新建 MCP 聚合。');
  expect(mcpEmptyState.querySelectorAll('button')).toHaveLength(0);
  expect(mcpEmpty.querySelector('[data-testid="action-new-aggregate"]')).toBeNull();

  const onClearFilters = vi.fn();
  const panel = empty.querySelector('[data-testid="empty-state-panel"]');
  expect(panel).not.toBeNull();
  expect(panel?.className).toContain('max-w-[560px]');
  expect(panel?.className).toContain('mx-auto');
  expect(empty.querySelector('.sd-particles')).toBeNull();
  expect(mcpEmpty.querySelector('.sd-particles')).toBeNull();

  const searchedMcp = mount(
    <MemoryRouter>
      <AggregateGrid {...gridProps({ kind: 'mcp', search: '不存在' })} />
    </MemoryRouter>,
  );
  expect(searchedMcp.querySelector('[data-testid="empty-state-panel"]')).not.toBeNull();
  expect(searchedMcp.querySelector('.sd-particles')).toBeNull();

  const filtered = mount(
    <MemoryRouter>
      <AggregateGrid {...gridProps({ kind: 'rules', onClearFilters })} />
    </MemoryRouter>,
  );
  const filteredEmpty = filtered.querySelector('[data-testid="state-filtered-empty"]')!;
  expect(filteredEmpty.textContent).toContain('没有匹配的结果。');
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

const subscriptionSummary: SubscriptionSummary = {
  name: 'sub-a',
  displayName: '主要订阅',
  remark: '备注 A',
  source: 'remote',
  host: 'example.com',
  tag: ['标签一'],
  noCache: false,
  noFlow: false,
  mergeSources: '',
  processCount: 2,
  enabled: true,
  hasAccessToken: true,
  link: { slug: 'sub-a', enabled: true, hasAccessToken: true },
};

function mountSubscriptionList(
  overrides: {
    busyName?: string;
    link?: JsonObject | null;
    checks?: JsonObject[];
    subscription?: Partial<SubscriptionSummary>;
  } = {},
) {
  const noop = vi.fn();
  return mount(
    <SubscriptionList
      items={[
        {
          ...subscriptionSummary,
          ...overrides.subscription,
          link: overrides.link === undefined ? subscriptionSummary.link : overrides.link,
        },
      ]}
      checks={overrides.checks ?? []}
      busyName={overrides.busyName ?? ''}
      onEdit={noop}
      onLink={noop}
      onCheck={noop}
      onDelete={noop}
      onToggle={noop}
    />,
  );
}

function expectSubscriptionCardSlots(card: HTMLElement): void {
  expect(card.tagName).toBe('ARTICLE');
  expect(card.className).toContain('sd-card-paper');
  for (const text of ['主要订阅', 'example.com', '流程 2', '标签一', '备注 A']) {
    expect(card.textContent).toContain(text);
  }
  // 内部标识只作为路由/回调参数，不在卡片可见文字中出现。
  expect(card.textContent).not.toContain('sub-a');
  expect(card.textContent).toContain('正常');
  expect(card.textContent).toContain('TTFB 120ms');
  expect(card.querySelector('[role="switch"]')).not.toBeNull();
  for (const label of ['链接订阅 sub-a', '体检订阅 sub-a', '删除订阅 sub-a', '编辑订阅 sub-a']) {
    expect(within(card).getByRole('button', { name: label })).toBeTruthy();
  }
  // 受保护的隐藏链接触发 404 且 token 不得进 href：不渲染「打开」。
  expect(within(card).queryByRole('link', { name: '打开订阅 sub-a' })).toBeNull();
}

describe('SubscriptionList 统一卡片', () => {
  it('uses the shared grid and CardShell slots with named actions', () => {
    const container = mountSubscriptionList({
      checks: [{ name: 'sub-a', status: 'ok', statusLabel: '正常', latest: { ttfbMs: 120 } }],
    });
    const grid = container.querySelector('[data-testid="subscriptions-grid"]')!;
    for (const token of RESOURCE_CARD_GRID_CLASS.split(' ')) {
      expect(grid.classList.contains(token), `栅格包含共享类 ${token}`).toBe(true);
    }
    expectSubscriptionCardSlots(
      container.querySelector<HTMLElement>('[data-testid="subscription-card-sub-a"]')!,
    );
  });

  it('disables 体检 while busy and hides 打开 without a public link', () => {
    const container = mountSubscriptionList({ busyName: 'sub-a', link: null });
    const card = container.querySelector<HTMLElement>('[data-testid="subscription-card-sub-a"]')!;
    expect(within(card).getByRole('button', { name: '体检订阅 sub-a' })).toBeDisabled();
    expect(within(card).queryByRole('link', { name: '打开订阅 sub-a' })).toBeNull();
    expect(card.textContent).toContain('受保护');
  });

  it('本地订阅无 host 时显示「本地订阅」，不把内部标识当路径', () => {
    const noop = vi.fn();
    const container = mount(
      <SubscriptionList
        items={[
          {
            ...subscriptionSummary,
            name: 'sub-local-secret',
            displayName: '本地节点',
            source: 'local',
            host: '',
            link: null,
          },
        ]}
        checks={[]}
        busyName=""
        onEdit={noop}
        onLink={noop}
        onCheck={noop}
        onDelete={noop}
        onToggle={noop}
      />,
    );
    const card = container.querySelector<HTMLElement>(
      '[data-testid="subscription-card-sub-local-secret"]',
    )!;
    expect(card.textContent).toContain('本地节点');
    expect(card.textContent).toContain('本地订阅');
    expect(card.textContent).not.toContain('sub-local-secret');
  });
});

it('公开且启用的隐藏链接渲染 /sub/<slug>「打开」，不出现 .yaml', () => {
  const container = mountSubscriptionList({
    subscription: { hasAccessToken: false },
    link: { slug: 'sub-a', enabled: true, hasAccessToken: false },
  });
  const card = container.querySelector<HTMLElement>('[data-testid="subscription-card-sub-a"]')!;
  expect(within(card).getByRole('link', { name: '打开订阅 sub-a' })).toHaveAttribute(
    'href',
    '/sub/sub-a',
  );
  expect(card.textContent).not.toContain('.yaml');
});

it('隐藏链接停用、订阅停用或 slug 为空时不渲染「打开」', () => {
  for (const options of [
    { link: { slug: 'sub-a', enabled: false, hasAccessToken: false } },
    { subscription: { enabled: false }, link: { slug: 'sub-a', enabled: true } },
    { link: { slug: '', enabled: true, hasAccessToken: false } },
  ]) {
    const container = mountSubscriptionList(options);
    const card = container.querySelector<HTMLElement>('[data-testid="subscription-card-sub-a"]')!;
    expect(within(card).queryByRole('link', { name: '打开订阅 sub-a' })).toBeNull();
  }
});
