import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Aggregate } from '@/pages/aggregates/aggregate-types';
import { renderWithProviders } from '@/test/utils';
import { createAggregateForm } from './aggregate-model';
import { AggregateAccessKeySection } from './aggregate-access-key-section';

vi.mock('@/lib/api', () => ({
  api: {
    aggregateKeys: vi.fn(async () => ({
      data: [],
      meta: { max: 20, keyCount: 0, enabledKeyCount: 0 },
    })),
  },
}));

function existing(overrides: Partial<Aggregate> = {}): Aggregate {
  return {
    id: 51,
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
    createdAt: '',
    updatedAt: '',
    subscriptions: [],
    publicPath: '/sub/demo',
    hasAccessToken: true,
    keyCount: 1,
    enabledKeyCount: 1,
    stats: {},
    ...overrides,
  } as Aggregate;
}

describe('访问密钥分区 · 新建态', () => {
  it('普通聚合默认启用并生成 sk- 首枚密钥；关闭后提示匿名可读', () => {
    const patch = vi.fn();
    const form = createAggregateForm(null, 'substore');
    const view = renderWithProviders(<AggregateAccessKeySection form={form} patch={patch} />);
    const toggle = screen.getByRole('switch', { name: '创建后启用访问密钥' });
    expect(toggle).toBeChecked();
    const input = document.querySelector<HTMLInputElement>('input#aggregate-first-key')!;
    expect(input.value).toMatch(/^sk-[A-Za-z0-9]{48}$/);
    fireEvent.click(toggle);
    expect(patch).toHaveBeenCalledWith({
      tokenEnabled: false,
      tokenKind: 'clear',
      tokenValue: '',
    });
    view.rerender(
      <AggregateAccessKeySection
        form={{ ...form, tokenEnabled: false, tokenKind: 'clear', tokenValue: '' }}
        patch={patch}
      />,
    );
    expect(screen.getByText('公开链接匿名可读。')).not.toBeNull();
    expect(document.querySelector('input#aggregate-first-key')).toBeNull();
  });

  it('AI 聚合与整包配置强制启用，开关不可关闭', () => {
    for (const kind of ['ai', 'profile'] as const) {
      const { unmount } = renderWithProviders(
        <AggregateAccessKeySection form={createAggregateForm(null, kind)} patch={vi.fn()} />,
      );
      expect(screen.getByRole('switch', { name: '创建后启用访问密钥' })).toBeChecked();
      expect(screen.getByRole('switch', { name: '创建后启用访问密钥' })).toBeDisabled();
      unmount();
    }
  });

  it('输入首枚密钥写入 set 状态', () => {
    const patch = vi.fn();
    renderWithProviders(
      <AggregateAccessKeySection form={createAggregateForm(null, 'rules')} patch={patch} />,
    );
    fireEvent.change(document.querySelector('input#aggregate-first-key')!, {
      target: { value: 'abcdefghijklmnop' },
    });
    expect(patch).toHaveBeenCalledWith({ tokenKind: 'set', tokenValue: 'abcdefghijklmnop' });
  });
});

describe('访问密钥分区 · 编辑态', () => {
  it('渲染标题、即时生效说明与共享面板，不再有单密钥开关', async () => {
    const view = renderWithProviders(
      <AggregateAccessKeySection
        form={createAggregateForm(existing())}
        patch={vi.fn()}
        existing={existing()}
      />,
    );
    expect(screen.getByRole('heading', { name: '访问密钥' })).not.toBeNull();
    expect(screen.getByText('密钥操作立即生效，不随聚合保存。')).not.toBeNull();
    expect(screen.getByTestId('aggregate-keys-panel')).not.toBeNull();
    expect(screen.queryByRole('switch', { name: '创建后启用访问密钥' })).toBeNull();
    expect(await screen.findByTestId('keys-empty')).not.toBeNull();
    view.unmount();
  });

  it('AI 编辑器用 SectionPanel 标题承载同一分区', async () => {
    renderWithProviders(
      <AggregateAccessKeySection
        form={createAggregateForm(existing({ kind: 'ai', config: {} }))}
        patch={vi.fn()}
        existing={existing({ kind: 'ai', config: {} })}
        panel
      />,
    );
    expect(screen.getByTestId('ai-token-section')).not.toBeNull();
    expect(screen.getByRole('heading', { name: '访问密钥' })).not.toBeNull();
    await waitFor(() => expect(screen.getByTestId('aggregate-keys-panel')).not.toBeNull());
  });
});
