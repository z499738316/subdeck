import { MemoryRouter } from 'react-router-dom';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Aggregate, Resource } from '@/lib/api-types';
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

function renderCard(aggregateValue: Aggregate, resources?: Resource[] | null) {
  return render(
    <MemoryRouter>
      <AggregateCard
        aggregate={aggregateValue}
        resources={resources}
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

/** [label, value] 列表，顺序与卡片事实区一致。 */
function factsOf(aggregateId: number): Array<[string, string]> {
  const facts = screen.getByTestId(`card-facts-${aggregateId}`);
  return Array.from(facts.querySelectorAll('div')).map((item) => [
    item.querySelector('dt')?.textContent ?? '',
    item.querySelector('dd')?.textContent ?? '',
  ]);
}

describe('AggregateCard 规则聚合事实', () => {
  it('资源数/规则数/缓存，规则数优先 aggregate.ruleCount', () => {
    const view = renderCard(
      aggregate({ id: 82, kind: 'rules', ruleIds: [1, 2], ruleCount: 5, stats: { rules: 2 } }),
    );
    const card = screen.getByTestId('card-rules-82');
    expect(factsOf(82)).toEqual([
      ['资源数', '2'],
      ['规则数', '5'],
      ['缓存', '正常'],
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
      ['缓存', '正常'],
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

  it('资源未加载或无成员时回退 源/资源/缓存 事实与旧描述', () => {
    const view = renderCard(tvbox, null);
    expect(factsOf(85)).toEqual([
      ['源', '0'],
      ['资源', '3'],
      ['缓存', '正常'],
    ]);
    expect(screen.getByTestId('card-tvbox-85').textContent).toContain(
      '0 个源 · 3 个资源 · 缓存正常',
    );
    view.unmount();

    const noMembers = renderCard(tvbox, []);
    expect(factsOf(85)).toEqual([
      ['源', '0'],
      ['资源', '3'],
      ['缓存', '正常'],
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
