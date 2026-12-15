import { MemoryRouter } from 'react-router-dom';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Aggregate, Resource } from '@/pages/aggregates/aggregate-types';
import { formatDateTime } from '@/lib/format';
import { AggregateCard } from './aggregate-card';

function aggregate(overrides: Partial<Aggregate> = {}): Aggregate {
  return {
    id: 81,
    slug: 'demo-facts',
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
    subscriptions: [],
    publicPath: '/sub/demo-facts',
    stats: {},
    ...overrides,
  };
}

function tvboxResource(
  id: number,
  stats: Record<string, unknown>,
  overrides: Partial<Resource> = {},
): Resource {
  return {
    id,
    slug: `tvbox-${id}`,
    name: `TVBox 资源 ${id}`,
    kind: 'tvbox_json',
    enabled: true,
    stats,
    ...overrides,
  } as unknown as Resource;
}

function bookSourceResource(
  id: number,
  stats: Record<string, unknown>,
  overrides: Partial<Resource> = {},
): Resource {
  return {
    id,
    slug: `book-${id}`,
    name: `书源资源 ${id}`,
    kind: 'legado_book_source',
    enabled: true,
    stats,
    ...overrides,
  } as unknown as Resource;
}

function renderCard(aggregateValue: Aggregate, resources?: Resource[] | null, now?: number) {
  return render(
    <MemoryRouter>
      <AggregateCard
        aggregate={aggregateValue}
        resources={resources}
        now={now}
        onEdit={vi.fn()}
        onFormats={vi.fn()}
        onTvboxCheck={vi.fn()}
        onAiInfo={vi.fn()}
        onDelete={vi.fn()}
        onToggle={vi.fn()}
      />
    </MemoryRouter>,
  );
}

/** [label, value] 列表，顺序与卡片事实区一致。 */
function factsOf(aggregateId: number): Array<[string, string]> {
  const facts = screen.getByTestId(`card-facts-${aggregateId}`);
  return Array.from(facts.querySelectorAll('div')).map((item) => [
    item.querySelector('dt')?.textContent ?? '',
    item.querySelector('dd')?.textContent ?? '',
  ]);
}

describe('AggregateCard 代理订阅节点数事实（4.9.0）', () => {
  const statsAt = '2026-11-30T10:00:00.000Z';

  it('有最近成功统计时第二项为节点数，partial 前缀，title 给格式与时间', () => {
    renderCard(
      aggregate({
        id: 101,
        subscriptions: ['节点'],
        quality: { latest: { format: 'mihomo', nodeCount: 128, statsAt, partial: true } },
      }),
      null,
      NOW,
    );
    expect(factsOf(101)).toEqual([
      ['订阅', '1'],
      ['节点数', '部分结果 · 128'],
      ['到期', '永久'],
    ]);
    const value = screen.getByTestId('card-facts-101').querySelectorAll('dd')[1];
    expect(value?.getAttribute('title')).toBe(`mihomo · ${formatDateTime(statsAt)}`);
  });

  it('无统计摘要时回退格式事实', () => {
    renderCard(
      aggregate({
        id: 102,
        subscriptions: ['节点'],
        stats: { formats: 2 },
        quality: { latest: null, formats: [] },
      }),
      null,
      NOW,
    );
    expect(factsOf(102)).toEqual([
      ['订阅', '1'],
      ['格式', '2'],
      ['到期', '永久'],
    ]);
  });

  it('统计为 0 时显示 0，不隐藏也不回退', () => {
    renderCard(
      aggregate({
        id: 103,
        subscriptions: ['节点'],
        stats: { formats: 2 },
        quality: { latest: { format: 'singbox', nodeCount: 0, statsAt, partial: false } },
      }),
      null,
      NOW,
    );
    expect(factsOf(103)).toEqual([
      ['订阅', '1'],
      ['节点数', '0'],
      ['到期', '永久'],
    ]);
    const value = screen.getByTestId('card-facts-103').querySelectorAll('dd')[1];
    expect(value?.getAttribute('title')).toBe(`sing-box · ${formatDateTime(statsAt)}`);
  });
});

describe('AggregateCard 规则聚合事实', () => {
  it('资源数/规则数/到期，规则数优先 aggregate.ruleCount', () => {
    const view = renderCard(
      aggregate({ id: 82, kind: 'rules', ruleIds: [1, 2], ruleCount: 5, stats: { rules: 2 } }),
    );
    const card = screen.getByTestId('card-rules-82');
    expect(factsOf(82)).toEqual([
      ['资源数', '2'],
      ['规则数', '5'],
      ['到期', '永久'],
    ]);
    expect(card.textContent).toContain('代理规则');
    view.unmount();
  });

  it('使用统一 CardShell 六槽位与 CardIdentity', () => {
    renderCard(aggregate({ id: 89, kind: 'rules', ruleIds: [] }));
    const card = screen.getByTestId('card-rules-89');
    expect(card).toHaveClass('sd-card', 'sd-card-paper', '@container');
    expect(
      Array.from(card.children)
        .filter((node) => node.hasAttribute('data-slot'))
        .map((node) => node.getAttribute('data-slot')),
    ).toEqual(['head', 'identity', 'desc', 'facts', 'meta', 'actions']);
    const heading = card.querySelector('h2');
    expect(heading?.textContent).toBe('演示聚合');
    expect(heading).toHaveAttribute('title', '演示聚合');
    expect(card.querySelector('[data-slot="identity"] [data-testid^="icon-pod-"]')).toHaveClass(
      'size-10',
    );
  });

  it('缺 ruleCount 时回退 stats.rules，再缺省为 0', () => {
    const withStats = renderCard(
      aggregate({ id: 83, kind: 'rules', ruleIds: [], stats: { rules: 4 } }),
    );
    expect(factsOf(83)).toEqual([
      ['资源数', '0'],
      ['规则数', '4'],
      ['到期', '永久'],
    ]);
    withStats.unmount();
    const empty = renderCard(aggregate({ id: 84, kind: 'rules', ruleIds: [], stats: {} }));
    expect(factsOf(84)[1]).toEqual(['规则数', '0']);
    empty.unmount();
  });
});

describe('AggregateCard TVBox 聚合事实', () => {
  const tvbox = aggregate({
    id: 85,
    kind: 'tvbox',
    config: { customResourceIds: [1, 2, 3] },
    stats: { sources: 0, customResources: 3 },
  });
  const resources = [
    tvboxResource(1, { sites: 5, lives: 0 }),
    tvboxResource(2, { sites: 3, lives: 2 }),
    tvboxResource(3, { sites: 9, lives: 1 }, { enabled: false }),
  ];

  it('有成员统计时显示 站点/直播/资源，描述不再写 0 个源', () => {
    const view = renderCard(tvbox, resources);
    const card = screen.getByTestId('card-tvbox-85');
    expect(factsOf(85)).toEqual([
      ['站点', '8'],
      ['直播', '2'],
      ['资源', '2'],
    ]);
    expect(card.textContent).toContain('8 个站点 · 2 个直播 · 2 个资源');
    expect(card.textContent).not.toContain('0 个源');
    view.unmount();
  });

  it('资源未加载或无成员时回退 源/资源/到期 事实与描述（缓存文案已删除）', () => {
    const view = renderCard(tvbox, null);
    expect(factsOf(85)).toEqual([
      ['源', '0'],
      ['资源', '3'],
      ['到期', '永久'],
    ]);
    const desc = screen.getByTestId('card-tvbox-85').textContent ?? '';
    expect(desc).toContain('0 个源 · 3 个资源');
    expect(desc).not.toContain('缓存');
    expect(desc).not.toContain('待刷新');
    view.unmount();

    const noMembers = renderCard(tvbox, []);
    expect(factsOf(85)).toEqual([
      ['源', '0'],
      ['资源', '3'],
      ['到期', '永久'],
    ]);
    noMembers.unmount();
  });
});

describe('AggregateCard 书源聚合事实', () => {
  const resources = [
    bookSourceResource(1, { bookSources: 10 }),
    bookSourceResource(2, { bookSources: 7 }),
    bookSourceResource(3, { bookSources: 100 }, { enabled: false }),
  ];

  it('selected：合集/书源（按 resourceIds 汇总）/过滤', () => {
    const view = renderCard(
      aggregate({
        id: 86,
        kind: 'book_source',
        config: { mode: 'selected', resourceIds: [1, 3] },
        stats: { resources: 2 },
      }),
      resources,
    );
    expect(factsOf(86)).toEqual([
      ['合集', '2'],
      ['书源', '10'],
      ['过滤', '全部书源'],
    ]);
    view.unmount();
  });

  it('all：按全部已启用书源资源汇总；reachable 显示排除疑似失效', () => {
    const view = renderCard(
      aggregate({
        id: 87,
        kind: 'book_source',
        config: { mode: 'all', healthFilter: 'reachable' },
        stats: { resources: 3 },
      }),
      resources,
    );
    expect(factsOf(87)).toEqual([
      ['合集', '3'],
      ['书源', '17'],
      ['过滤', '排除疑似失效'],
    ]);
    view.unmount();
  });

  it('资源未加载时省略书源事实，不显示假 0', () => {
    const view = renderCard(
      aggregate({ id: 88, kind: 'book_source', config: { mode: 'all' }, stats: { resources: 0 } }),
      null,
    );
    expect(factsOf(88)).toEqual([
      ['合集', '0'],
      ['过滤', '全部书源'],
    ]);
    view.unmount();
  });
});

const NOW = Date.parse('2026-11-30T10:00:00.000Z');
const iso = (time: number) => new Date(time).toISOString();
const DAY = 86_400_000;

describe('AggregateCard 数据区「到期」（AC-20）', () => {
  it('代理订阅：订阅 / 格式 / 到期，永久显示永久', () => {
    renderCard(aggregate({ id: 91, subscriptions: ['节点'], stats: { formats: 2 } }));
    expect(factsOf(91)).toEqual([
      ['订阅', '1'],
      ['格式', '2'],
      ['到期', '永久'],
    ]);
  });

  it('有到期时显示 YYYY/MM/DD，title 给完整时刻，值用 13px 等宽数字', () => {
    const expiresAt = '2026-12-30T15:59:59.999Z';
    renderCard(aggregate({ id: 92, stats: { formats: 1 }, expiresAt }), null, NOW);
    const facts = factsOf(92);
    expect(facts[2][0]).toBe('到期');
    expect(facts[2][1]).toMatch(/^\d{4}\/\d{2}\/\d{2}$/);
    const cells = screen.getByTestId('card-facts-92').querySelectorAll('dd');
    const expiryValue = cells[2];
    expect(expiryValue.getAttribute('title')).toContain('2026/12/30');
    const span = expiryValue.querySelector('span')!;
    expect(span.className).toContain('font-mono');
    expect(span.className).toContain('text-[13px]');
    expect(span.className).toContain('tabular-nums');
  });
});

describe('AggregateCard 第一行到期徽标（AC-02）', () => {
  it('启用且未到期：类型徽标第一，warn 倒计时第二，格式徽标让位', () => {
    renderCard(
      aggregate({
        id: 93,
        kind: 'file',
        config: { format: 'opml' },
        expiresAt: iso(NOW + 30 * DAY - 1000),
      }),
      null,
      NOW,
    );
    const head = screen.getByTestId('card-file-93').querySelector('[data-slot="head"]')!;
    expect(head.textContent).toContain('文件');
    expect(head.textContent).toContain('30 天后到期');
    expect(head.textContent).not.toContain('OPML');
    expect(screen.queryByTestId('card-format-93')).toBeNull();
    expect(screen.getByTestId('card-expiry-93').getAttribute('aria-live')).toBe('off');
    expect(screen.getByTestId('card-expiry-93').getAttribute('title')).toContain('到期时间：');
  });

  it('有到期徽标时受保护压缩为类型徽标内钥匙图标 + sr-only', () => {
    renderCard(
      aggregate({
        id: 94,
        hasAccessToken: true,
        stats: { hasAccessToken: true, formats: 1 },
        expiresAt: iso(NOW + 29 * DAY),
      }),
      null,
      NOW,
    );
    const head = screen.getByTestId('card-substore-94').querySelector('[data-slot="head"]')!;
    // 头部恰好两个元素：类型徽标（含钥匙）与到期徽标。
    expect(head.children[0].children).toHaveLength(2);
    const typeBadge = head.querySelector('[title="代理订阅 · 受保护"]')!;
    expect(typeBadge).not.toBeNull();
    expect(typeBadge.querySelector('.sr-only')?.textContent).toBe('受保护');
    expect(typeBadge.querySelector('svg')).not.toBeNull();
    expect(head.textContent).toContain('29 天后到期');
    // 不再有第三个「受保护」文字徽标。
    expect(head.textContent.match(/受保护/g)).toHaveLength(1);
  });

  it('无到期徽标时完全沿用现状：受保护/格式文字徽标仍在', () => {
    const protectedCard = renderCard(
      aggregate({ id: 95, hasAccessToken: true, stats: { hasAccessToken: true } }),
      null,
      NOW,
    );
    const head = protectedCard.container.querySelector('[data-slot="head"]')!;
    // 现状：类型徽标 + 带钥匙图标的「受保护」文字徽标。
    expect(head.textContent).toContain('受保护');
    expect(head.querySelector('[title]')?.getAttribute('title')).toBe('substore');
    expect(screen.queryByTestId('card-expiry-95')).toBeNull();
    protectedCard.unmount();
  });
});

describe('AggregateCard 第一行到期徽标（AC-02）到期/停用态', () => {
  it('已到期：danger 到期停止，开关显示为关且不遮挡；订阅聚合状态为到期', () => {
    renderCard(aggregate({ id: 96, expiresAt: iso(NOW - 1000), stats: { formats: 1 } }), null, NOW);
    const badge = screen.getByTestId('card-expiry-96');
    expect(badge.textContent).toBe('到期停止');
    expect(badge.className).toContain('text-danger');
    expect(badge.getAttribute('title')).toContain('到期');
    const toggle = screen.getByTestId('card-substore-96').querySelector('[role="switch"]')!;
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(toggle.getAttribute('aria-label')).toBe('启用聚合 演示聚合');
    const meta = screen.getByTestId('card-substore-96').querySelector('[data-slot="meta"]')!;
    expect(meta.textContent).toContain('到期');
    expect(meta.textContent).not.toContain('停用');
    expect(meta.textContent).not.toContain('链接不可用');
  });

  it('停用且未到期 / 永久：不显示到期徽标', () => {
    const disabled = renderCard(
      aggregate({ id: 97, enabled: false, expiresAt: iso(NOW + DAY) }),
      null,
      NOW,
    );
    expect(screen.queryByTestId('card-expiry-97')).toBeNull();
    disabled.unmount();
    renderCard(aggregate({ id: 98 }), null, NOW);
    expect(screen.queryByTestId('card-expiry-98')).toBeNull();
  });
});

describe('AggregateCard 状态行去缓存（AC-20）', () => {
  it('启用且未到期只显示「已发布」+「更新于 …」，不再出现缓存文案', () => {
    renderCard(
      aggregate({ id: 99, cachedAt: '2026-11-11T00:00:00Z', cachedBytes: 2048 }),
      null,
      NOW,
    );
    const card = screen.getByTestId('card-substore-99');
    const meta = card.querySelector('[data-slot="meta"]')!;
    expect(meta.textContent).toContain('已发布');
    expect(meta.textContent).toContain('更新于');
    expect(meta.textContent).not.toContain('缓存');
    expect(card.textContent).not.toContain('缓存');
    expect(meta.textContent).not.toContain('链接不可用');
  });

  it('停用显示 neutral 停用 + 链接不可用', () => {
    renderCard(aggregate({ id: 100, enabled: false }), null, NOW);
    const meta = screen.getByTestId('card-substore-100').querySelector('[data-slot="meta"]')!;
    expect(meta.textContent).toContain('停用');
    expect(meta.textContent).toContain('链接不可用');
    expect(meta.textContent).not.toContain('缓存');
  });
});
