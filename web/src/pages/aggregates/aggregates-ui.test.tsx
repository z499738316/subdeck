import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Aggregate } from '@/lib/api-types';
import { aggregateSecretKey, secretVault } from '@/lib/secret-vault';
import { AggregateToolbar } from './aggregate-toolbar';
import { AggregateCard } from './aggregate-card';
import { createAggregateForm } from './aggregate-model';
import { AggregateTokenField } from './aggregate-token-field';
import { ProfileBaseSection } from './profile-sections';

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

beforeEach(() => {
  roots = [];
});

afterEach(() => {
  act(() => roots.forEach((root) => root.unmount()));
  document.body.innerHTML = '';
  secretVault.clear();
});

describe('AggregateToolbar', () => {
  it('renders exactly eight type filters and reports changes', async () => {
    const onKindChange = vi.fn();
    const onSearchChange = vi.fn();
    const container = mount(
      <AggregateToolbar
        kind="all"
        counts={{
          all: 4,
          substore: 2,
          rules: 1,
          tvbox: 0,
          book_source: 0,
          ai: null,
          profile: 0,
          mcp: null,
        }}
        totals={{ total: 4, enabled: 3, protected: 2, cached: 1 }}
        search=""
        refreshing={false}
        onKindChange={onKindChange}
        onSearchChange={onSearchChange}
        onRefresh={vi.fn()}
        onCreate={vi.fn()}
      />,
    );
    const tabs = container.querySelectorAll('[role="tab"]');
    expect(tabs).toHaveLength(8);
    expect(container.textContent).toContain('聚合总数');
    expect(container.textContent).toContain('有缓存');
    expect(container.textContent).toContain('—');
    click(Array.from(tabs).find((tab) => tab.textContent?.includes('规则'))!);
    expect(onKindChange).toHaveBeenCalledWith('rules');
    const search = container.querySelector<HTMLInputElement>('#aggregate-search')!;
    typeInto(search, '节点');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 320));
    });
    expect(onSearchChange).toHaveBeenCalledWith('节点');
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
    expect(link?.textContent).toContain('编辑器');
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
    expect(container.textContent).toContain('复制公开地址（不含密钥）');
    expect(container.textContent).not.toContain('token=');
  });
});
