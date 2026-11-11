import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Aggregate } from '@/lib/api-types';
import { api } from '@/lib/api';
import { copyText } from '@/lib/copy';
import { aggregateSecretKey, secretVault } from '@/lib/secret-vault';
import { AggregateToolbar } from './aggregate-toolbar';
import { AggregateCard } from './aggregate-card';
import { AiGatewayDialog } from './ai-gateway-dialog';
import { createAggregateForm } from './aggregate-model';
import { AggregateTokenField } from './aggregate-token-field';
import { ProfileBaseSection } from './profile-sections';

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

    click(findButton('复制受保护链接', container)!);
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

    click(findButton('复制受保护链接', container)!);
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
    expect(container.textContent).toContain('复制公开地址（不含密钥）');
    expect(container.textContent).not.toContain('token=');
  });
});
