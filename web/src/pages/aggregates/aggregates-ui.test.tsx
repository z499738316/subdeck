import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Aggregate, JsonObject } from '@/pages/aggregates/aggregate-types';
import type { AggregateKeyView, McpAggregationView } from '@/lib/contracts/generated';
import { RESOURCE_CARD_GRID_CLASS } from '@/components/common/resource-card-grid';
import { api } from '@/lib/api';
import { copyText } from '@/lib/copy';
import { toast } from '@/lib/toast';
import { renderWithProviders } from '@/test/utils';
import { AggregateToolbar } from './aggregate-toolbar';
import { AggregateGrid } from './aggregate-grid';
import { AggregateCard } from './aggregate-card';
import { SubscriptionList } from './subscription-list';
import type { SubscriptionSummary } from './subscription-model';
import { BudgetFields } from './budget-fields';
import { ProfileBaseSection } from './profile-sections';
import { AggregationCard } from '@/pages/mcp/aggregations/aggregation-card';

vi.mock('@/lib/api', () => ({
  api: {
    aggregate: vi.fn(),
    aggregateLink: vi.fn(),
    updateAggregate: vi.fn(),
    resources: vi.fn(),
    aggregateKeys: vi.fn(),
    createAggregateKey: vi.fn(),
    updateAggregateKey: vi.fn(),
    setAggregateKeyEnabled: vi.fn(),
    rotateAggregateKey: vi.fn(),
    deleteAggregateKey: vi.fn(),
    copyAggregateKeyLink: vi.fn(),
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

function mountCard(overrides: Partial<Aggregate> = {}, onSpeedTest?: (a: Aggregate) => void) {
  return mount(
    <MemoryRouter>
      <AggregateCard
        aggregate={aggregate(overrides)}
        onEdit={vi.fn()}
        onFormats={vi.fn()}
        onTvboxCheck={vi.fn()}
        onAiInfo={vi.fn()}
        onDelete={vi.fn()}
        onToggle={vi.fn()}
        onSpeedTest={onSpeedTest}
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
    hasAccessToken: true,
    stats: { hasAccessToken: true },
    ...overrides,
  };
}

function mcpAggregation(overrides: Partial<McpAggregationView> = {}): McpAggregationView {
  const id = overrides.id ?? 201;
  const name = overrides.name ?? '聚合 C';
  const slug = overrides.slug ?? 'demo-deck';
  return {
    id,
    name,
    slug,
    description: '演示 MCP 聚合',
    enabled: true,
    expiresAt: null,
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
    revision: 1,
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
  vi.mocked(api.aggregateKeys).mockReset();
  vi.mocked(api.createAggregateKey).mockReset();
  vi.mocked(api.updateAggregateKey).mockReset();
  vi.mocked(api.setAggregateKeyEnabled).mockReset();
  vi.mocked(api.rotateAggregateKey).mockReset();
  vi.mocked(api.deleteAggregateKey).mockReset();
  vi.mocked(api.copyAggregateKeyLink).mockReset();
  vi.mocked(api.aggregateKeys).mockResolvedValue(profileKeysPayload([profileKeyView()]));
  vi.mocked(api.createAggregateKey).mockResolvedValue({
    data: {
      key: profileKeyView({ id: 2, name: '平板' }),
      secret: 'sk-new-profile-secret',
      url: '',
    },
  });
  vi.mocked(api.updateAggregateKey).mockResolvedValue({ data: { key: profileKeyView() } });
  vi.mocked(api.setAggregateKeyEnabled).mockResolvedValue({ data: { key: profileKeyView() } });
  vi.mocked(api.rotateAggregateKey).mockResolvedValue({
    data: { key: profileKeyView(), secret: 'sk-rotated-profile-secret', url: '' },
  });
  vi.mocked(api.deleteAggregateKey).mockResolvedValue(undefined);
  vi.mocked(api.copyAggregateKeyLink).mockResolvedValue({
    data: { url: 'https://deck.example.com/profile/demo.yaml?token=profile-secret-token' },
  });
});

afterEach(() => {
  cleanup();
  act(() => roots.forEach((root) => root.unmount()));
  document.body.innerHTML = '';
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
    expect(container.textContent).toContain('共 6 个结果');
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
    expect(loadingChip.querySelector('.num')?.textContent).toBe('—');
    expect(loadingChip.textContent).toBe('MCP 聚合—');
    expect(loadingChip.getAttribute('title')).toBe('MCP 聚合加载中');
    expect(loadingChip.hasAttribute('aria-label')).toBe(false);
    // 四项统计都需要普通 + MCP：任一来源未就绪时全部显示 — 与加载提示。
    for (const key of ['aggregate-total', 'aggregate-enabled', 'aggregate-protected']) {
      expect(loading.querySelector(`[data-testid="stat-${key}"]`)?.textContent).toContain('—');
      expect(loading.querySelector(`[data-testid="stat-${key}"]`)?.textContent).toContain('加载中');
    }
    expect(loading.querySelector('[data-testid="stat-aggregate-expired"]')?.textContent).toBe(
      '已到期—加载中',
    );
    expect(loading.textContent).not.toContain('独立页');

    const failed = mount(<AggregateToolbar {...toolbarProps({ mcpState: 'error' })} />);
    const failedChip = failed.querySelector('[data-testid="filter-mcp"]')!;
    expect(failedChip.querySelector('.num')?.textContent).toBe('—');
    expect(failedChip.textContent).toBe('MCP 聚合—');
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

describe('AggregateToolbar 「全部」chip 提示三态（AC-04 / K6）', () => {
  it('ready 态 title 为「不含 MCP 聚合」并经 aria-describedby 读屏；加载中/不可用态回落既有提示', () => {
    const ready = mount(<AggregateToolbar {...toolbarProps()} />);
    const readyChip = ready.querySelector('[data-testid="filter-all"]')!;
    expect(readyChip.getAttribute('title')).toBe('不含 MCP 聚合');
    expect(readyChip.getAttribute('aria-describedby')).toBe('aggregate-kind-all-hint');
    expect(document.getElementById('aggregate-kind-all-hint')?.textContent).toBe('不含 MCP 聚合');

    // 普通聚合加载中：「全部」chip 的既有加载提示不得被口径提示覆盖。
    const loading = mount(<AggregateToolbar {...toolbarProps({ normalState: 'loading' })} />);
    expect(loading.querySelector('[data-testid="filter-all"]')!.getAttribute('title')).toBe(
      '普通聚合加载中',
    );
    expect(loading.querySelector('[data-testid="filter-rules"]')!.getAttribute('title')).toBe(
      '普通聚合加载中',
    );

    // 普通聚合不可用：同上回落既有不可用提示。
    const failed = mount(<AggregateToolbar {...toolbarProps({ normalState: 'error' })} />);
    expect(failed.querySelector('[data-testid="filter-all"]')!.getAttribute('title')).toBe(
      '普通聚合不可用',
    );

    // MCP 侧未就绪不影响「全部」chip（它取普通聚合状态）：title 仍为口径提示。
    const mcpLoading = mount(<AggregateToolbar {...toolbarProps({ mcpState: 'loading' })} />);
    expect(mcpLoading.querySelector('[data-testid="filter-all"]')!.getAttribute('title')).toBe(
      '不含 MCP 聚合',
    );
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

  it('shows — for all stats while MCP is loading and explains the notice', () => {
    const container = mount(
      <AggregateToolbar
        {...toolbarProps({
          mcpState: 'loading',
          stats: { total: 4, enabled: 2, protected: 1, expired: 1 },
        })}
      />,
    );
    for (const label of ['聚合总数', '已发布', '受保护', '已到期']) {
      expect(statValue(container, label)).toBe('—');
    }
    expect(container.querySelector('[role="status"]')?.textContent).toBe(
      'MCP 加载中，统计暂不可用',
    );
    expect(container.querySelector('.sd-scene-pill')).toBeNull();
    expect(container.querySelector('[data-testid="filter-mcp"] .num')?.textContent).toBe('—');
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
    for (const label of ['聚合总数', '已发布', '受保护', '已到期']) {
      expect(statValue(loading, label)).toBe('—');
    }
    expect(loading.querySelector('[role="status"]')?.textContent).toBe(
      '普通聚合加载中，统计暂不可用',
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
    for (const label of ['聚合总数', '已发布', '受保护', '已到期']) {
      expect(statValue(failed, label)).toBe('—');
    }
    expect(failed.querySelector('[role="status"]')?.textContent).toBe(
      '普通聚合不可用，统计暂不可用',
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
  it('shows the protected badge when the server reports hasAccessToken', () => {
    const existing = aggregate({ id: 21, kind: 'rules', hasAccessToken: true, ruleIds: [1] });
    const container = mount(
      <MemoryRouter>
        <AggregateCard
          aggregate={existing}
          onEdit={vi.fn()}
          onFormats={vi.fn()}
          onTvboxCheck={vi.fn()}
          onAiInfo={vi.fn()}
          onDelete={vi.fn()}
          onToggle={vi.fn()}
        />
      </MemoryRouter>,
    );
    expect(container.textContent).toContain('受保护');
    expect(container.textContent).not.toContain('token=');
  });

  it('does not show the protected badge without hasAccessToken', () => {
    const container = mount(
      <MemoryRouter>
        <AggregateCard
          aggregate={aggregate({ id: 22, hasAccessToken: false })}
          onEdit={vi.fn()}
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
  it('hides the speedtest action when no handler is wired or the aggregate is not a subscription', () => {
    expect(mountCard().querySelector('[data-testid="action-speed-12"]')).toBeNull();
    const rules = mountCard({ kind: 'rules' }, vi.fn());
    expect(rules.querySelector('[data-testid="action-speed-12"]')).toBeNull();
  });

  it('wires the speedtest action for subscription aggregates and opens the link dialog', () => {
    const onSpeedTest = vi.fn();
    const container = mountCard({}, onSpeedTest);
    const button = container.querySelector<HTMLButtonElement>('[data-testid="action-speed-12"]');
    expect(button).not.toBeNull();
    expect(button).toHaveAccessibleName('测速 演示聚合');
    click(button!);
    expect(onSpeedTest).toHaveBeenCalledTimes(1);
  });

  it('offers the profile editor link for profile aggregates', () => {
    const container = mount(
      <MemoryRouter>
        <AggregateCard
          aggregate={aggregate({ kind: 'profile', publicPath: '/profile/demo.yaml' })}
          onEdit={vi.fn()}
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
    const container = mountCard({}, vi.fn());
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
      // 02-ui §8：订阅聚合左侧操作 3 → 4（密钥/格式/测速/版本历史）。
    ).toEqual(['action-keys-12', 'action-formats-12', 'action-speed-12', 'action-versions-12']);
    expect([...right.children].map((node) => node.getAttribute('data-testid'))).toEqual([
      'action-delete-12',
      'action-edit-12',
    ]);
    expect(right.lastElementChild).toBe(right.querySelector('[data-testid="action-edit-12"]'));
    expect(right.querySelector('[data-testid="action-delete-12"]')!.className).toContain(
      'border-danger',
    );
    expect(container.querySelector('[data-testid^="action-more-aggregate-"]')).toBeNull();
    // 订阅卡改用格式弹窗选择类型，不再提供卡片直接复制。
    expect(container.querySelector('[aria-label="复制受保护链接：演示聚合"]')).toBeNull();
  });

  it('exposes delete and switch accessible names with the aggregate name', () => {
    const container = mountCard();
    expect(container.querySelector('[aria-label="删除聚合 演示聚合"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="停用聚合 演示聚合"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="复制受保护链接：演示聚合"]')).toBeNull();
  });

  it('keeps the copy accessible names on non-subscription cards', () => {
    const protectedCard = mountCard({ kind: 'rules', config: { ruleType: 'proxy' } });
    expect(protectedCard.querySelector('[aria-label="复制受保护链接：演示聚合"]')).not.toBeNull();
    const publicCard = mountCard({
      kind: 'rules',
      config: { ruleType: 'proxy' },
      hasAccessToken: false,
      stats: {},
    });
    expect(publicCard.querySelector('[aria-label="复制链接：演示聚合"]')).not.toBeNull();
    expect(publicCard.querySelector('[aria-label="复制受保护链接：演示聚合"]')).toBeNull();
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
    mcpAggregations: [] as McpAggregationView[],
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
    onFormats: vi.fn(),
    onTvboxCheck: vi.fn(),
    onAiInfo: vi.fn(),
    onKeys: vi.fn(),
    onDelete: vi.fn(),
    onToggle: vi.fn(),
    onMcpEdit: vi.fn(),
    onMcpDelete: vi.fn(),
    onMcpCheck: vi.fn(),
    onMcpToggle: vi.fn(),
    ...overrides,
  };
}

function mountGrid(overrides: Partial<React.ComponentProps<typeof AggregateGrid>> = {}) {
  return mount(
    <MemoryRouter>
      <AggregateGrid {...gridProps(overrides)} />
    </MemoryRouter>,
  );
}

function gridFixtures(): Aggregate[] {
  return [
    aggregate({ id: 101 }),
    aggregate({ id: 102, kind: 'rules', config: { ruleType: 'proxy' } }),
    aggregate({ id: 103, kind: 'rules', config: { ruleType: 'replace' } }),
    aggregate({ id: 104, kind: 'tvbox', publicPath: '/tvbox/demo.json' }),
    aggregate({ id: 105, kind: 'ai', publicPath: '/ai/demo', stats: { models: 2 } }),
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

describe('AggregateGrid 版本历史入口', () => {
  it('普通卡片与 MCP 卡片都把版本历史入口回调透传给页面', () => {
    const onVersions = vi.fn();
    const container = mount(
      <MemoryRouter>
        <AggregateGrid
          {...gridProps({
            aggregates: [aggregate({ id: 101 })],
            onVersions,
          })}
        />
      </MemoryRouter>,
    );
    click(container.querySelector('[data-testid="action-versions-101"]')!);
    expect(onVersions).toHaveBeenCalledWith(expect.objectContaining({ id: 101 }));

    const onMcpVersions = vi.fn();
    const mcpContainer = mount(
      <MemoryRouter>
        <AggregateGrid
          {...gridProps({
            kind: 'mcp',
            mcpAggregations: [mcpAggregation()],
            onMcpVersions,
          })}
        />
      </MemoryRouter>,
    );
    const versions = mcpContainer.querySelector('[data-testid="action-versions-201"]')!;
    expect(versions).toHaveAccessibleName('版本历史 聚合 C');
    click(versions);
    expect(onMcpVersions).toHaveBeenCalledWith(expect.objectContaining({ id: 201 }));
  });
});

describe('AggregateGrid 合并视图', () => {
  it('renders only normal cards in the all view and MCP cards only in the MCP view', () => {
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
    expect(mergedGrid.children).toHaveLength(1);
    expect(
      merged.querySelector('[data-testid="card-substore-101"]')?.getAttribute('aria-label'),
    ).toBe('演示聚合 聚合');
    expect(merged.querySelector('[data-testid="card-mcp-201"]')).toBeNull();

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
  it('does not merge MCP errors into the all view and keeps single-source errors scoped', () => {
    const onRetry = vi.fn();
    const onRetryMcp = vi.fn();
    const allView = mountGrid({
      aggregates: [aggregate({ id: 101 })],
      mcpError: new Error('boom'),
      onRetry,
      onRetryMcp,
    });
    expect(allView.querySelector('[data-testid="card-substore-101"]')).not.toBeNull();
    expect(allView.querySelector('[data-testid="state-mcp-error"]')).toBeNull();
    expect(allView.querySelector('[data-testid="error-mcp-inline"]')).toBeNull();
    expect(allView.querySelector('[data-testid="error-normal-inline"]')).toBeNull();

    const mcpFailed = mountGrid({
      kind: 'mcp',
      aggregates: [aggregate({ id: 101 })],
      mcpAggregations: [mcpAggregation()],
      mcpError: new Error('boom'),
      onRetry,
      onRetryMcp,
    });
    const mcpError = mcpFailed.querySelector('[data-testid="state-mcp-error"]')!;
    expect(mcpError).not.toBeNull();
    expect(mcpFailed.querySelector('[data-testid="aggregates-grid"]')).toBeNull();
    click(mcpError.querySelector('button')!);
    expect(onRetryMcp).toHaveBeenCalledTimes(1);
    expect(onRetry).not.toHaveBeenCalled();

    const normalFailed = mountGrid({
      error: new Error('boom'),
      mcpAggregations: [mcpAggregation()],
      onRetry,
      onRetryMcp,
    });
    const normalError = normalFailed.querySelector('[data-testid="state-error"]')!;
    expect(normalError).not.toBeNull();
    expect(normalFailed.querySelector('[data-testid="state-mcp-error"]')).toBeNull();
    click(normalError.querySelector('button')!);
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onRetryMcp).toHaveBeenCalledTimes(1);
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
            kind: 'mcp',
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
    onVersions: vi.fn(),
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
    const versions = container.querySelector('[data-testid="action-versions-201"]')!;
    expect(versions).toHaveAccessibleName('版本历史 聚合 C');
    expect(versions).toHaveAttribute('title', '版本历史');
    const leftActionIds = [
      ...container.querySelector('.sd-card-actions-left')!.querySelectorAll('[data-testid]'),
    ].map((node) => node.getAttribute('data-testid'));
    expect(leftActionIds).toEqual([
      'action-copy-201',
      'action-check-201',
      'action-manage-201',
      'action-versions-201',
    ]);
    const toggle = container.querySelector('[data-testid="action-toggle-201"]')!;
    expect(toggle).toHaveAccessibleName('停用 MCP 聚合 聚合 C');

    click(check);
    expect(callbacks.onCheck).toHaveBeenCalledWith(expect.objectContaining({ id: 201 }));
    click(edit);
    expect(callbacks.onEdit).toHaveBeenCalledWith(expect.objectContaining({ id: 201 }));
    click(del);
    expect(callbacks.onDelete).toHaveBeenCalledWith(expect.objectContaining({ id: 201 }));
    click(versions);
    expect(callbacks.onVersions).toHaveBeenCalledWith(expect.objectContaining({ id: 201 }));
    click(toggle);
    expect(callbacks.onToggleEnabled).toHaveBeenCalledWith(
      expect.objectContaining({ id: 201 }),
      false,
    );
  });
});

describe('AggregationCard MCP 加载状态', () => {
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

describe('AggregateCard 复制公开链接', () => {
  it('confirms then copies the server-generated URL for non-subscription cards', async () => {
    const existing = aggregate({
      id: 44,
      kind: 'rules',
      config: { ruleType: 'proxy' },
      publicPath: '/rules/proxy/demo',
      hasAccessToken: true,
    });
    vi.mocked(api.aggregateLink).mockResolvedValue({
      data: {
        url: 'https://deck.example.com/rules/proxy/demo?token=card-fetched-token',
        publicPath: '/rules/proxy/demo',
        kind: 'rules',
        hasAccessToken: true,
      },
    });
    const container = mount(
      <MemoryRouter>
        <AggregateCard
          aggregate={existing}
          onEdit={vi.fn()}
          onFormats={vi.fn()}
          onTvboxCheck={vi.fn()}
          onAiInfo={vi.fn()}
          onDelete={vi.fn()}
          onToggle={vi.fn()}
        />
      </MemoryRouter>,
    );
    click(container.querySelector('[data-testid="action-copy-44"]')!);
    const dialog = await findDialog('复制受保护的链接？');
    click(findButton('复制链接', dialog)!);
    await waitFor(() => expect(copyText).toHaveBeenCalledTimes(1));
    expect(api.aggregateLink).toHaveBeenCalledWith(44, {});
    expect(vi.mocked(copyText).mock.calls[0][0]).toContain(
      '/rules/proxy/demo?token=card-fetched-token',
    );
  });

  it('does not render a direct copy action on subscription cards', () => {
    const container = mountCard({ id: 45 });
    expect(container.querySelector('[data-testid="action-copy-45"]')).toBeNull();
  });
});

describe('AggregateGrid 分页', () => {
  it('renders ListPagination only when pagination total > 0 and delegates page changes', () => {
    const onPageChange = vi.fn();
    const withPagination = mountGrid({
      aggregates: [aggregate({ id: 101 })],
      pagination: { total: 120, page: 2, pageSize: 50, pageCount: 3 },
      onPageChange,
    });
    const pagination = withPagination.querySelector('[data-testid="list-pagination"]')!;
    expect(pagination).not.toBeNull();
    expect(pagination.textContent).toContain('共 120 个');
    expect(pagination.textContent).toContain('第 2/3 页');
    click(withPagination.querySelector('[data-testid="list-pagination-next"]')!);
    expect(onPageChange).toHaveBeenCalledWith(3);
    click(withPagination.querySelector('[data-testid="list-pagination-prev"]')!);
    expect(onPageChange).toHaveBeenCalledWith(1);

    const single = mountGrid({
      aggregates: [aggregate({ id: 101 })],
      pagination: { total: 1, page: 1, pageSize: 50, pageCount: 1 },
      onPageChange,
    });
    expect(single.querySelector('[data-testid="list-pagination"]')).not.toBeNull();
    expect(single.querySelector('[data-testid="list-pagination-next"]')).toBeNull();

    const empty = mountGrid({
      pagination: { total: 0, page: 1, pageSize: 50, pageCount: 1 },
      onPageChange,
    });
    expect(empty.querySelector('[data-testid="list-pagination"]')).toBeNull();
  });

  it('shows skeletons instead of empty state while an out-of-range page recovers', () => {
    const container = mountGrid({
      kind: 'mcp',
      mcpLoading: false,
      pagination: { total: 10, page: 3, pageSize: 50, pageCount: 1 },
      onPageChange: vi.fn(),
    });
    expect(container.querySelector('[data-testid="state-loading"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="state-mcp-empty"]')).toBeNull();
    expect(container.querySelector('[data-testid="list-pagination"]')).toBeNull();
  });
});

function profileKeyView(overrides: Partial<AggregateKeyView> = {}): AggregateKeyView {
  return {
    id: 1,
    name: '手机',
    remark: '',
    mask: 'sk-…abcd',
    enabled: true,
    isLegacy: false,
    lastUsedAt: null,
    requestCount: 0,
    createdAt: '2026-12-01T12:00:00Z',
    quota: null,
    budget: null,
    ...overrides,
  };
}

function profileKeysPayload(keys: AggregateKeyView[]) {
  return {
    data: keys,
    meta: {
      max: 20,
      keyCount: keys.length,
      enabledKeyCount: keys.filter((item) => item.enabled).length,
    },
  };
}

function profileAggregate(overrides: Partial<Aggregate> = {}): Aggregate {
  return aggregate({
    kind: 'profile',
    publicPath: '/profile/demo.yaml',
    hasAccessToken: true,
    keyCount: 1,
    enabledKeyCount: 1,
    ...overrides,
  });
}

describe('ProfileBaseSection 真实密钥面板', () => {
  it('renders the real keys panel in order and keeps the public path token-free', async () => {
    const onName = vi.fn();
    vi.mocked(api.aggregateKeys).mockResolvedValue(
      profileKeysPayload([
        profileKeyView(),
        profileKeyView({ id: 2, name: '平板', enabled: false }),
      ]),
    );
    const { container } = renderWithProviders(
      <ProfileBaseSection
        aggregate={profileAggregate({ keyCount: 2, enabledKeyCount: 1 })}
        name="演示聚合"
        enabled
        onName={onName}
        onEnabled={vi.fn()}
      />,
    );
    await within(container).findByTestId('keys-list');
    const name = container.querySelector<HTMLInputElement>('#profile-name')!;
    typeInto(name, '新名字');
    expect(onName).toHaveBeenCalledWith('新名字');
    const path = container.querySelector<HTMLInputElement>('#profile-path')!;
    expect(path.readOnly).toBe(true);
    expect(path.value).toBe('/profile/demo.yaml');
    expect(path.value).not.toContain('token=');
    expect(container.textContent).toContain(
      '公开路径创建后固定，不可修改；一次性全量迁移会重新生成，旧链接失效。',
    );
    expect(within(container).getByLabelText(/发布到公开链接/)).toHaveAttribute(
      'id',
      'profile-publish-enabled',
    );
    const section = within(container).getByTestId('profile-access-keys');
    expect(section.textContent).toContain('访问密钥');
    expect(section.textContent).toContain('整包配置必须启用');
    expect(section.textContent).toContain('密钥操作立即生效，不随整包保存。');
    expect(section.querySelector('[data-testid="aggregate-keys-panel"]')).toHaveAttribute(
      'data-mode',
      'inline',
    );
    expect(within(section).getByTestId('key-name-1')).toHaveTextContent('手机');
    for (const id of ['keys-create', 'key-toggle-1', 'key-copy-1', 'key-edit-1', 'key-rotate-1']) {
      expect(within(section).getByTestId(id)).toBeInTheDocument();
    }
    expect(within(section).getByTestId('key-delete-2')).toBeInTheDocument();
    expect(container.textContent).not.toContain('请在聚合编辑器轮换或重新生成');
    expect(screen.queryByRole('button', { name: '复制公开地址（不含密钥）' })).toBeNull();
    expect(container.textContent).not.toContain('token=');
  });
});

describe('ProfileBaseSection 分区顺序与禁用状态', () => {
  it('orders name/path, access keys, publish toggle, and default template', async () => {
    const { container } = renderWithProviders(
      <ProfileBaseSection
        aggregate={profileAggregate()}
        name="演示聚合"
        enabled
        onName={vi.fn()}
        onEnabled={vi.fn()}
      />,
    );
    await within(container).findByTestId('keys-list');
    const precedes = (first: Node, second: Node) =>
      Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);
    const name = container.querySelector('#profile-name')!;
    const keys = within(container).getByTestId('profile-access-keys');
    const publish = container.querySelector('#profile-publish-enabled')!;
    const template = within(container).getByText('默认模板');
    expect(precedes(name, keys)).toBe(true);
    expect(precedes(keys, publish)).toBe(true);
    expect(precedes(publish, template)).toBe(true);
  });

  it('shows the no-enabled-key alert and disables row copy with a reason', async () => {
    vi.mocked(api.aggregateKeys).mockResolvedValue(
      profileKeysPayload([profileKeyView({ enabled: false })]),
    );
    const { container } = renderWithProviders(
      <ProfileBaseSection
        aggregate={profileAggregate({ keyCount: 1, enabledKeyCount: 0 })}
        name="演示聚合"
        enabled
        onName={vi.fn()}
        onEnabled={vi.fn()}
      />,
    );
    const alert = await screen.findByTestId('keys-none-enabled');
    expect(alert.textContent).toContain('没有启用的密钥，公开链接不可用。');
    const copy = screen.getByTestId('key-copy-1');
    expect(copy).toBeDisabled();
    expect(copy).toHaveAttribute('title', '启用密钥后可复制');
    const reasonId = copy.getAttribute('aria-describedby')!;
    expect(document.getElementById(reasonId)?.textContent).toBe('启用密钥后可复制');
    expect(container.textContent).not.toContain('token=');
  });
});

describe('ProfileBaseSection 受保护复制', () => {
  it('requires confirmation before copying and cancel does nothing', async () => {
    const onName = vi.fn();
    const onEnabled = vi.fn();
    renderWithProviders(
      <ProfileBaseSection
        aggregate={profileAggregate()}
        name="演示聚合"
        enabled
        onName={onName}
        onEnabled={onEnabled}
      />,
    );
    fireEvent.click(await screen.findByTestId('key-copy-1'));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain('复制受保护的链接？');
    expect(dialog.textContent).toContain('链接包含访问密钥，请勿公开分享；复制会写入审计。');
    expect(api.copyAggregateKeyLink).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(api.copyAggregateKeyLink).not.toHaveBeenCalled();
    expect(copyText).not.toHaveBeenCalled();
    expect(onName).not.toHaveBeenCalled();
    expect(onEnabled).not.toHaveBeenCalled();
  });

  it('confirms with sensitive copy and keeps the protected token out of the DOM', async () => {
    const onName = vi.fn();
    const onEnabled = vi.fn();
    const { container } = renderWithProviders(
      <ProfileBaseSection
        aggregate={profileAggregate()}
        name="演示聚合"
        enabled
        onName={onName}
        onEnabled={onEnabled}
      />,
    );
    fireEvent.click(await screen.findByTestId('key-copy-1'));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '复制链接' }));
    await waitFor(() => expect(api.copyAggregateKeyLink).toHaveBeenCalledWith(12, 1, {}));
    expect(copyText).toHaveBeenCalledWith(
      'https://deck.example.com/profile/demo.yaml?token=profile-secret-token',
      { sensitive: true },
    );
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(toast.success).toHaveBeenCalledWith('复制成功');
    expect(document.body.textContent).not.toContain('profile-secret-token');
    expect(container.textContent).not.toContain('token=');
    expect(onName).not.toHaveBeenCalled();
    expect(onEnabled).not.toHaveBeenCalled();
  });
});

describe('ProfileBaseSection 空态与密钥操作', () => {
  it('shows the profile-specific keys empty state', async () => {
    vi.mocked(api.aggregateKeys).mockResolvedValue(profileKeysPayload([]));
    renderWithProviders(
      <ProfileBaseSection
        aggregate={profileAggregate({ keyCount: 0, enabledKeyCount: 0, hasAccessToken: false })}
        name="演示聚合"
        enabled
        onName={vi.fn()}
        onEnabled={vi.fn()}
      />,
    );
    const empty = await screen.findByTestId('keys-empty');
    expect(empty.textContent).toContain('未配置密钥，公开链接不可用');
    expect(empty.textContent).toContain('新建密钥后链接恢复。');
  });

  it('runs key operations through panel APIs without touching profile draft callbacks', async () => {
    const onName = vi.fn();
    const onEnabled = vi.fn();
    renderWithProviders(
      <ProfileBaseSection
        aggregate={profileAggregate()}
        name="演示聚合"
        enabled
        onName={onName}
        onEnabled={onEnabled}
      />,
    );
    fireEvent.click(await screen.findByTestId('key-toggle-1'));
    const disableDialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(disableDialog).getByRole('button', { name: '停用密钥' }));
    await waitFor(() => expect(api.setAggregateKeyEnabled).toHaveBeenCalledWith(12, 1, false));
    fireEvent.click(screen.getByTestId('keys-create'));
    const createDialog = await screen.findByTestId('dialog-key-create');
    fireEvent.change(within(createDialog).getByLabelText(/^名称/), { target: { value: '平板' } });
    fireEvent.click(within(createDialog).getByRole('button', { name: '创建密钥' }));
    await waitFor(() =>
      expect(api.createAggregateKey).toHaveBeenCalledWith(12, {
        name: '平板',
        remark: '',
        value: undefined,
      }),
    );
    expect(await screen.findByTestId('dialog-key-secret')).toBeInTheDocument();
    expect(onName).not.toHaveBeenCalled();
    expect(onEnabled).not.toHaveBeenCalled();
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
  id: 'sub-1',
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
  link: { id: 1, slug: 'sub-a', name: 'sub-a', publicPath: '/sub/sub-a' },
};

function mountSubscriptionList(
  overrides: {
    busyName?: string;
    link?: SubscriptionSummary['link'];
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

it('远程/本地/合并徽标与路径区分，合并在描述保留优先级', () => {
  const remote = mountSubscriptionList({});
  const remoteCard = remote.querySelector<HTMLElement>('[data-testid="subscription-card-sub-a"]')!;
  expect(within(remoteCard).getByText('远程')).toBeTruthy();
  expect(remoteCard.textContent).toContain('example.com');

  const local = mountSubscriptionList({
    subscription: {
      name: 'sub-local',
      displayName: '本地节点',
      source: 'local',
      host: 'local.example.com',
    },
  });
  const localCard = local.querySelector<HTMLElement>(
    '[data-testid="subscription-card-sub-local"]',
  )!;
  expect(within(localCard).getByText('本地')).toBeTruthy();
  expect(localCard.textContent).toContain('本地订阅');
  expect(localCard.textContent).not.toContain('远程');

  const merged = mountSubscriptionList({
    subscription: {
      name: 'sub-merge',
      displayName: '合并节点',
      source: 'remote',
      mergeSources: 'remoteFirst',
      host: 'merge.example.com',
    },
  });
  const mergedCard = merged.querySelector<HTMLElement>(
    '[data-testid="subscription-card-sub-merge"]',
  )!;
  expect(within(mergedCard).getByText('合并')).toBeTruthy();
  expect(mergedCard.textContent).toContain('合并来源（远程优先）');
  expect(mergedCard.textContent).toContain('merge.example.com');
});

it('合并无 host 时路径显示「合并来源」并保留优先级', () => {
  const container = mountSubscriptionList({
    subscription: {
      name: 'sub-merge',
      displayName: '合并节点',
      source: 'remote',
      mergeSources: 'localFirst',
      host: '',
    },
  });
  const card = container.querySelector<HTMLElement>('[data-testid="subscription-card-sub-merge"]')!;
  expect(card.textContent).toContain('合并来源（本地优先）');
  expect(card.textContent).toContain('合并来源');
});

it('公开且启用的隐藏链接用服务端 publicPath 渲染「打开」，不出现 .yaml', () => {
  const container = mountSubscriptionList({
    subscription: { hasAccessToken: false },
    link: { id: 1, slug: 'sub-a', name: 'sub-a', publicPath: '/sub/sub-a' },
  });
  const card = container.querySelector<HTMLElement>('[data-testid="subscription-card-sub-a"]')!;
  expect(within(card).getByRole('link', { name: '打开订阅 sub-a' })).toHaveAttribute(
    'href',
    '/sub/sub-a',
  );
  expect(card.textContent).not.toContain('.yaml');
});

it('订阅停用、无链接或空 publicPath 时不渲染「打开」', () => {
  for (const options of [
    { link: null },
    { subscription: { enabled: false } },
    { link: { id: 1, slug: 'sub-a', name: 'sub-a', publicPath: '' } },
  ]) {
    const container = mountSubscriptionList(options);
    const card = container.querySelector<HTMLElement>('[data-testid="subscription-card-sub-a"]')!;
    expect(within(card).queryByRole('link', { name: '打开订阅 sub-a' })).toBeNull();
  }
});

describe('AggregateToolbar 口径提示与缩窄态（裁决二）', () => {
  it('「全部」chip 有悬停 title 与读屏提示；非缩窄态计数不弱化且文案为「共 N 个结果」', () => {
    const container = mount(<AggregateToolbar {...toolbarProps()} />);
    const allChip = container.querySelector('[data-testid="filter-all"]')!;
    expect(allChip.getAttribute('title')).toBe('不含 MCP 聚合');
    expect(allChip.querySelector('.sr-only')?.textContent).toBe('不含 MCP 聚合');
    expect(allChip.querySelector('.num')).toHaveClass('text-muted');
    expect(allChip.querySelector('.num')).not.toHaveClass('text-dim');
    expect(container.textContent).toContain('共 6 个结果');
    expect(container.textContent).not.toContain('匹配 6 个结果');
  });

  it('搜索词非空为缩窄态：chip 计数弱化、工具栏改「匹配 N 个结果」，空格搜索不触发', () => {
    const narrowed = mount(<AggregateToolbar {...toolbarProps({ search: '演示' })} />);
    const allChip = narrowed.querySelector('[data-testid="filter-all"]')!;
    expect(allChip.querySelector('.num')).toHaveClass('text-dim');
    expect(allChip.querySelector('.num')).not.toHaveClass('text-muted');
    expect(
      narrowed.querySelector('[data-testid="filter-rules"]')!.querySelector('.num'),
    ).toHaveClass('text-dim');
    expect(narrowed.textContent).toContain('匹配 6 个结果');
    expect(narrowed.textContent).not.toContain('共 6 个结果');

    const blank = mount(<AggregateToolbar {...toolbarProps({ search: '   ' })} />);
    expect(blank.querySelector('[data-testid="filter-all"]')!.querySelector('.num')).toHaveClass(
      'text-muted',
    );
    expect(blank.textContent).toContain('共 6 个结果');
  });

  it('加载中/不可用结果数不因缩窄态改变', () => {
    const loading = mount(
      <AggregateToolbar {...toolbarProps({ search: '演示', resultCount: 'loading' })} />,
    );
    expect(loading.textContent).toContain('加载中…');
    const unavailable = mount(
      <AggregateToolbar {...toolbarProps({ search: '演示', resultCount: 'unavailable' })} />,
    );
    expect(unavailable.textContent).toContain('— 个结果');
  });
});
