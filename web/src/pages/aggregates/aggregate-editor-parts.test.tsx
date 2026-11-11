import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Aggregate } from '@/lib/api-types';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { createAggregateForm } from './aggregate-model';
import { EditorBody, EditorHeader } from './aggregate-editor-parts';

const existing = {
  id: 51,
  slug: 'sub-7k2m9q1x',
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
  cachedAt: '',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-02T00:00:00.000Z',
  subscriptions: [],
  publicPath: '/sub/sub-7k2m9q1x',
  stats: {},
} as Aggregate;

describe('聚合编辑器公开地址文案', () => {
  it('新建说明为保存后自动生成公开地址，不承诺固定链接', () => {
    render(
      <Dialog open>
        <DialogContent>
          <EditorHeader editing={false} />
        </DialogContent>
      </Dialog>,
    );
    expect(screen.getByText(/保存后自动生成公开地址/)).not.toBeNull();
    expect(screen.queryByText(/保存后生成固定公开链接/)).toBeNull();
  });

  it('既有聚合说明公开地址创建后固定，重命名和成员调整不会改变', () => {
    const form = createAggregateForm(existing);
    render(
      <EditorBody
        form={form}
        patch={vi.fn()}
        existing={existing}
        resources={[]}
        subscriptions={[]}
        errors={[]}
        onKindChange={vi.fn()}
        onMcp={vi.fn()}
      />,
    );
    const body = document.body.textContent ?? '';
    expect(body).toContain('公开地址');
    expect(body).toContain('/sub/sub-7k2m9q1x');
    expect(body).toContain('创建后固定，重命名和成员调整不会改变');
    expect(body).not.toContain('slug');
  });
});
