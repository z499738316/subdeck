import { MemoryRouter } from 'react-router-dom';
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Aggregate } from '@/pages/aggregates/aggregate-types';
import { AggregateCard } from './aggregate-card';

function fileAggregate(overrides: Partial<Aggregate> = {}): Aggregate {
  return {
    id: 71,
    slug: 'file-7k2m9q1x',
    name: '家庭订阅合集',
    kind: 'file',
    collection: 'default',
    config: { format: 'opml', resourceIds: [1, 2] },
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
    publicPath: '/opml/file-7k2m9q1x.xml',
    hasAccessToken: true,
    stats: { feeds: 15, hasAccessToken: true },
    ...overrides,
  };
}

function renderCard(aggregate: Aggregate) {
  return render(
    <MemoryRouter>
      <AggregateCard
        aggregate={aggregate}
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

describe('文件聚合卡片', () => {
  it('OPML 卡显示 2 个徽标、路径、合并后订阅数与复制链接，不生成接入按钮', () => {
    renderCard(fileAggregate());
    const card = screen.getByTestId('card-file-71');
    expect(card.tagName).toBe('ARTICLE');
    const head = card.firstElementChild as HTMLElement;
    expect(head.textContent).toContain('文件');
    expect(head.textContent).toContain('OPML');
    // 文件卡第二徽标位是格式徽标；受保护压缩进类型徽标（钥匙 + sr-only），头部仍 2 个。
    expect(head.textContent).toContain('受保护');
    expect(head.textContent.match(/受保护/g)).toHaveLength(1);
    const typeBadge = head.querySelector('[title="文件 · 受保护"]')!;
    expect(typeBadge).not.toBeNull();
    expect(typeBadge.querySelector('.sr-only')?.textContent).toBe('受保护');
    expect(typeBadge.parentElement?.children).toHaveLength(2);
    expect(within(card).getByTestId('card-format-71').textContent).toBe('OPML');
    expect(card.textContent).toContain('/opml/file-7k2m9q1x.xml');
    expect(card.textContent).toContain('OPML · 2 个资源 · 合并后 15 个订阅');
    expect(card.textContent).toContain('已发布');
    expect(within(card).getByRole('heading', { name: '家庭订阅合集' })).toHaveAttribute(
      'title',
      '家庭订阅合集',
    );
    expect(within(card).getByText('/opml/file-7k2m9q1x.xml')).toHaveAttribute(
      'title',
      '/opml/file-7k2m9q1x.xml',
    );
    expect(
      Array.from(card.children)
        .filter((node) => node.hasAttribute('data-slot'))
        .map((node) => node.getAttribute('data-slot')),
    ).toEqual(['head', 'identity', 'desc', 'facts', 'meta', 'actions']);
    expect(within(card).getByTestId('action-copy-71')).toHaveAccessibleName(
      '复制受保护链接：家庭订阅合集',
    );
    expect(within(card).getByTestId('action-delete-71')).toBeTruthy();
    expect(within(card).getByTestId('action-edit-71')).toBeTruthy();
    expect(card.querySelector('[data-testid^="action-connect-"]')).toBeNull();
    expect(card.querySelector('[data-testid^="action-gateway-"]')).toBeNull();
    expect(card.querySelector('[data-testid^="action-formats-"]')).toBeNull();
  });
});

describe('文件聚合卡片·其他格式与状态', () => {
  it('raw 卡显示 RAW 徽标、字节数与公开复制文案，无受保护徽标', () => {
    renderCard(
      fileAggregate({
        id: 72,
        config: { format: 'raw', resourceIds: [3] },
        publicPath: '/raw/file-8m3n0r2y.txt',
        hasAccessToken: false,
        stats: { bytes: 3481 },
      }),
    );
    const card = screen.getByTestId('card-file-72');
    expect(within(card).getByTestId('card-format-72').textContent).toBe('RAW');
    expect(card.textContent).toContain('raw · 1 个资源 · 3.4 KB');
    expect(card.textContent).not.toContain('受保护');
    expect(within(card).getByTestId('action-copy-72')).toHaveAccessibleName(
      '复制链接：家庭订阅合集',
    );
    expect(card.querySelector('[data-testid^="action-connect-"]')).toBeNull();
  });

  it('stats 缺失时描述只显示资源数，不显示假 0，也不显示受保护', () => {
    renderCard(
      fileAggregate({
        id: 73,
        hasAccessToken: false,
        stats: {},
        config: { format: 'opml', resourceIds: [] },
      }),
    );
    const card = screen.getByTestId('card-file-73');
    expect(card.textContent).toContain('OPML · 0 个资源');
    expect(card.textContent).not.toContain('合并后');
    expect(card.textContent).not.toContain('受保护');
    expect(within(card).getByTestId('action-copy-73')).toHaveAccessibleName(
      '复制链接：家庭订阅合集',
    );
  });

  it('空公开路径显示暂无公开路径', () => {
    renderCard(fileAggregate({ id: 74, publicPath: '' }));
    expect(screen.getByTestId('card-file-74').textContent).toContain('暂无公开路径');
  });

  it('停用聚合状态 chip 去「已」，已发布保留', () => {
    renderCard(fileAggregate({ id: 75, enabled: false }));
    const card = screen.getByTestId('card-file-75');
    const meta = card.querySelector('[data-slot="meta"]')!;
    expect(meta.textContent).toContain('停用');
    expect(meta.textContent).not.toContain('已停用');
  });
});

describe('文件聚合卡片·受保护标识', () => {
  it('受保护且有到期：类型徽标内钥匙 + sr-only 受保护，第二徽标为到期、格式让位', () => {
    const expiresAt = new Date(Date.now() + 7 * 86_400_000).toISOString();
    renderCard(
      fileAggregate({
        id: 76,
        expiresAt,
        config: { format: 'opml', resourceIds: [1] },
        hasAccessToken: true,
        stats: { feeds: 3, hasAccessToken: true },
      }),
    );
    const card = screen.getByTestId('card-file-76');
    const head = card.firstElementChild as HTMLElement;
    const typeBadge = head.querySelector('[title="文件 · 受保护"]')!;
    expect(typeBadge).not.toBeNull();
    expect(typeBadge.querySelector('.sr-only')?.textContent).toBe('受保护');
    expect(head.querySelector('[data-testid="card-format-76"]')).toBeNull();
    expect(within(card).getByTestId('card-expiry-76').textContent).toContain('天后到期');
    expect(typeBadge.parentElement?.children).toHaveLength(2);
  });
});
