import { MemoryRouter } from 'react-router-dom';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Aggregate } from '@/pages/aggregates/aggregate-types';
import { AggregateCard } from './aggregate-card';

function aggregate(overrides: Partial<Aggregate> = {}): Aggregate {
  return {
    id: 81,
    slug: 'demo-keys',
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
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-07T00:00:00Z',
    subscriptions: [],
    publicPath: '/sub/demo-keys',
    hasAccessToken: true,
    keyCount: 1,
    enabledKeyCount: 1,
    stats: {},
    ...overrides,
  } as Aggregate;
}

function renderCard(overrides: Partial<Aggregate> = {}, onKeys = vi.fn(), onVersions = vi.fn()) {
  render(
    <MemoryRouter>
      <AggregateCard
        aggregate={aggregate(overrides)}
        now={Date.parse('2026-12-08T00:00:00Z')}
        onEdit={vi.fn()}
        onFormats={vi.fn()}
        onTvboxCheck={vi.fn()}
        onAiInfo={vi.fn()}
        onKeys={onKeys}
        onVersions={onVersions}
        onDelete={vi.fn()}
        onToggle={vi.fn()}
      />
    </MemoryRouter>,
  );
  return { onKeys, onVersions };
}

describe('聚合卡访问密钥入口', () => {
  it('普通卡与 AI 卡都有钥匙入口，可访问名含聚合名', () => {
    const { onKeys } = renderCard();
    const button = screen.getByTestId('action-keys-81');
    expect(button).toHaveAccessibleName('管理访问密钥 演示聚合');
    expect(button).toHaveAttribute('title', '访问密钥');
    fireEvent.click(button);
    expect(onKeys).toHaveBeenCalledWith(expect.objectContaining({ id: 81 }));
  });

  it('订阅卡不再渲染直接复制入口，只保留密钥与格式弹窗入口', () => {
    renderCard();
    const card = screen.getByTestId('card-substore-81');
    const left = within(card)
      .getByTestId('card-actions-81')
      .querySelector('.sd-card-actions-left')!;
    expect(
      [...left.querySelectorAll('[data-testid]')].map((node) => node.getAttribute('data-testid')),
    ).toEqual(['action-keys-81', 'action-formats-81', 'action-versions-81']);
    expect(screen.queryByTestId('action-copy-81')).toBeNull();
  });

  it('AI 卡不再渲染直接复制入口，只保留密钥、接入与版本历史入口', () => {
    renderCard({ kind: 'ai', config: {} });
    const card = screen.getByTestId('card-ai-81');
    const left = within(card)
      .getByTestId('card-actions-81')
      .querySelector('.sd-card-actions-left')!;
    expect(
      [...left.querySelectorAll('[data-testid]')].map((node) => node.getAttribute('data-testid')),
    ).toEqual(['action-keys-81', 'action-access-ai-81', 'action-versions-81']);
    expect(within(card).queryByTestId('action-copy-81')).toBeNull();
  });
});

describe('聚合卡版本历史与复制入口', () => {
  it('7 类普通聚合卡片都有版本历史入口，可访问名含聚合名并触发回调', () => {
    for (const kind of [
      'substore',
      'rules',
      'tvbox',
      'book_source',
      'ai',
      'profile',
      'file',
    ] as const) {
      const onVersions = vi.fn();
      const { unmount } = render(
        <MemoryRouter>
          <AggregateCard
            aggregate={aggregate({ kind, config: kind === 'rules' ? { ruleType: 'proxy' } : {} })}
            now={Date.parse('2026-12-08T00:00:00Z')}
            onEdit={vi.fn()}
            onFormats={vi.fn()}
            onTvboxCheck={vi.fn()}
            onAiInfo={vi.fn()}
            onDelete={vi.fn()}
            onToggle={vi.fn()}
            onVersions={onVersions}
          />
        </MemoryRouter>,
      );
      const button = screen.getByTestId('action-versions-81');
      expect(button).toHaveAccessibleName('版本历史 演示聚合');
      expect(button).toHaveAttribute('title', '版本历史');
      fireEvent.click(button);
      expect(onVersions).toHaveBeenCalledWith(expect.objectContaining({ id: 81, kind }));
      unmount();
    }
  });

  it('其他类型卡片仍保留直接复制入口', () => {
    renderCard({ kind: 'rules', config: { ruleType: 'proxy' }, publicPath: '/rules/proxy/demo' });
    expect(screen.getByTestId('action-copy-81')).toHaveAccessibleName('复制受保护链接：演示聚合');
  });
});

describe('聚合卡受保护与复制禁用', () => {
  it('有启用密钥显示受保护徽标；全部停用不显示', () => {
    renderCard({ keyCount: 2, enabledKeyCount: 1 });
    expect(screen.getByTestId('card-substore-81').textContent).toContain('受保护');
  });

  it('有密钥但全部停用时显示无启用密钥并隐藏受保护徽标', () => {
    renderCard({ keyCount: 2, enabledKeyCount: 0 });
    const card = screen.getByTestId('card-substore-81');
    expect(card.textContent).not.toContain('受保护');
    expect(screen.queryByTestId('action-copy-81')).toBeNull();
    expect(card.querySelector('[data-slot="meta"]')!.textContent).toContain('无启用密钥');
  });

  it('普通聚合无密钥匿名可读，卡片状态行不提示无启用密钥', () => {
    renderCard({ keyCount: 0, enabledKeyCount: 0, hasAccessToken: false });
    const card = screen.getByTestId('card-substore-81');
    expect(card.querySelector('[data-slot="meta"]')!.textContent).not.toContain('无启用密钥');
    expect(screen.queryByTestId('action-copy-81')).toBeNull();
  });

  it('AI 聚合无启用密钥时状态行提示，且卡片不渲染直接复制', () => {
    renderCard({ kind: 'ai', config: {}, keyCount: 1, enabledKeyCount: 0, hasAccessToken: false });
    const card = screen.getByTestId('card-ai-81');
    expect(card.querySelector('[data-slot="meta"]')!.textContent).toContain('无启用密钥');
    expect(screen.queryByTestId('action-copy-81')).toBeNull();
  });
});

describe('聚合卡状态行无启用密钥提示', () => {
  it('AI 卡 note 显示「无启用密钥」并优先于无可用目标', () => {
    renderCard({ kind: 'ai', config: { mode: 'primary_backup', targets: [] }, enabledKeyCount: 0 });
    const meta = screen.getByTestId('card-ai-81').querySelector('[data-slot="meta"]')!;
    expect(meta.textContent).toContain('无启用密钥');
    expect(meta.textContent).not.toContain('无可用目标');
  });

  it('AI 聚合停用时仍显示链接不可用，不叠加无启用密钥', () => {
    renderCard({ kind: 'ai', config: {}, enabled: false, enabledKeyCount: 0 });
    const meta = screen.getByTestId('card-ai-81').querySelector('[data-slot="meta"]')!;
    expect(meta.textContent).toContain('链接不可用');
    expect(meta.textContent).not.toContain('无启用密钥');
  });
});
