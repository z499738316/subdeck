import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Resource } from '@/pages/aggregates/aggregate-types';
import { createAggregateForm } from './aggregate-model';
import { AiFields } from './kind-fields-ai';
import { BookSourceFields } from './kind-fields-book-source';
import { RulesFields } from './kind-fields-rules';
import { SubstoreFields } from './kind-fields-substore';
import { TvboxFields } from './kind-fields-tvbox';

function resource(overrides: Partial<Resource>): Resource {
  return {
    id: 1,
    slug: 'demo',
    name: '资源',
    kind: 'raw',
    ruleType: '',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    sourceUrl: '',
    sourceAutoUpdate: false,
    sourceInterval: 3600,
    sourceSyncedAt: '',
    sourceCheckedAt: '',
    sourceError: '',
    ai: null,
    tvbox: null,
    enabled: true,
    revision: 1,
    createdAt: '',
    updatedAt: '',
    stats: {},
    ...overrides,
  } as Resource;
}

const rule = resource({
  id: 11,
  slug: 'rules-7k2m9q1x',
  name: '规则甲',
  kind: 'rules',
  ruleType: 'proxy',
});
const tvbox = resource({ id: 21, slug: 'tvbox-7k2m9q1x', name: '盒子源', kind: 'tvbox_json' });
const bookSource = resource({
  id: 31,
  slug: 'booksrc-7k2m9q1x',
  name: '书源合集',
  kind: 'legado_book_source',
});
const aiModel = resource({
  id: 41,
  slug: 'ai-7k2m9q1x',
  name: '模型甲',
  kind: 'ai_model',
  ai: {
    modelType: 'chat',
    model: 'gpt-x',
    hasKey: true,
    auth: 'auto',
  } as unknown as Resource['ai'],
});

describe('资源选择器关联说明与 #id', () => {
  it('规则：按内部 ID 关联，重命名不断开成员', () => {
    const form = createAggregateForm(null);
    form.ruleIds = [11];
    render(<RulesFields form={form} patch={vi.fn()} resources={[rule]} />);
    expect(screen.getByText('按资源内部 ID 关联；重命名不会断开成员。')).not.toBeNull();
    expect(screen.getByTestId('aggregate-rules').textContent).toContain('#11');
  });

  it('TVBox：按内部 ID 关联，多仓库生成时合并', () => {
    const form = createAggregateForm(null);
    form.tvboxResourceIds = [21];
    render(<TvboxFields form={form} patch={vi.fn()} resources={[tvbox]} />);
    expect(screen.getByText('按资源内部 ID 关联；多仓库会在生成时合并。')).not.toBeNull();
    expect(screen.getByTestId('aggregate-tvbox-resources').textContent).toContain('#21');
  });

  it('TVBox 远程源开关与 label 程序化关联', () => {
    const form = createAggregateForm(null);
    form.tvboxSources = [{ name: '源甲', url: '', enabled: true }];
    render(<TvboxFields form={form} patch={vi.fn()} resources={[tvbox]} />);
    expect(screen.getByLabelText('启用')).toHaveAttribute('id', 'tvbox-source-enabled-0');
  });

  it('书源：按内部 ID 关联，重命名不影响成员', () => {
    const form = createAggregateForm(null);
    form.bookSourceMode = 'selected';
    form.bookSourceIds = [31];
    render(<BookSourceFields form={form} patch={vi.fn()} resources={[bookSource]} />);
    expect(screen.getByText('按资源内部 ID 关联；重命名不影响成员。')).not.toBeNull();
    expect(screen.getByTestId('aggregate-book-sources').textContent).toContain('#31');
  });
});

describe('AI 与 Sub-Store 关联说明', () => {
  it('AI：目标到模型行，不再按资源内部 ID 多选', () => {
    const form = createAggregateForm(null, 'ai');
    render(<AiFields form={form} patch={vi.fn()} resources={[aiModel]} />);
    expect(screen.getByTestId('ai-targets-empty').textContent).toContain('还没有目标。');
    expect(screen.queryByTestId('aggregate-ai-models')).toBeNull();
    expect(screen.queryByText('按资源内部 ID 关联；对外名改名不影响引用。')).toBeNull();
    expect(screen.getByRole('radiogroup', { name: '模式' })).not.toBeNull();
  });

  it('Sub-Store：按内部标识关联，界面只显示名称', () => {
    const form = createAggregateForm(null);
    form.subscriptions = ['sub-internal-1'];
    render(
      <SubstoreFields
        form={form}
        patch={vi.fn()}
        subscriptions={[
          {
            id: 'sub-1',
            name: 'sub-internal-1',
            displayName: '订阅甲',
            remark: '',
            source: 'remote',
            host: 'sub.example.com',
            tag: [],
            noCache: false,
            noFlow: false,
            mergeSources: '',
            processCount: 0,
            enabled: true,
            hasAccessToken: false,
            link: null,
          },
        ]}
      />,
    );
    expect(
      screen.getByText('订阅按内部标识关联，界面只显示名称；修改名称不会影响聚合。'),
    ).not.toBeNull();
    const selected = screen.getByTestId('aggregate-subscriptions-selected');
    expect(selected.textContent).toContain('订阅甲');
    expect(selected.textContent).not.toContain('sub-internal-1');
    expect(selected.textContent).not.toContain('#');
  });

  it('说明使用 12px InlineNote，390px 可换行', () => {
    const form = createAggregateForm(null);
    render(<RulesFields form={form} patch={vi.fn()} resources={[rule]} />);
    const note = screen.getByText('按资源内部 ID 关联；重命名不会断开成员。');
    expect(note.tagName).toBe('P');
    expect(note.className).toContain('text-meta');
    expect(note.className).not.toContain('truncate');
    expect(note.className).not.toContain('whitespace-nowrap');
  });
});
