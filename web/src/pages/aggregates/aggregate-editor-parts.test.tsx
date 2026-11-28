import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Aggregate, AiModelEntry, Resource } from '@/lib/api-types';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { createAggregateForm } from './aggregate-model';
import { EditorBody, EditorConfirms, EditorHeader } from './aggregate-editor-parts';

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
          <EditorHeader editing={false} kind="substore" />
        </DialogContent>
      </Dialog>,
    );
    expect(screen.getByText('新建代理订阅聚合')).not.toBeNull();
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
      />,
    );
    const body = document.body.textContent ?? '';
    expect(body).toContain('公开地址');
    expect(body).toContain('/sub/sub-7k2m9q1x');
    expect(body).toContain('创建后固定，重命名和成员调整不会改变');
    expect(body).not.toContain('slug');
  });
});

describe('聚合编辑器类型只读', () => {
  it('shows a Chinese type badge and lock hint without a type selector', () => {
    render(
      <EditorBody
        form={createAggregateForm(null, 'rules')}
        patch={vi.fn()}
        existing={null}
        resources={[]}
        subscriptions={[]}
        errors={[]}
      />,
    );
    const body = document.body.textContent ?? '';
    expect(body).toContain('规则聚合');
    expect(body).toContain('类型创建后不可更改；如需换类型请取消后重新新建。');
    expect(document.querySelector('[title="rules"]')).not.toBeNull();
    expect(screen.queryByRole('radiogroup', { name: '聚合类型' })).toBeNull();
  });
});

const fileExisting = {
  ...existing,
  id: 52,
  slug: 'file-7k2m9q1x',
  name: '演示文件',
  kind: 'file',
  config: { format: 'opml', resourceIds: [1] },
  publicPath: '/opml/file-7k2m9q1x.xml',
  stats: {},
} as Aggregate;

describe('文件聚合编辑器公开链接', () => {
  it('编辑态用文件公开链接行替换通用公开地址说明', () => {
    const form = createAggregateForm(fileExisting);
    render(
      <EditorBody
        form={form}
        patch={vi.fn()}
        existing={fileExisting}
        resources={[]}
        subscriptions={[]}
        errors={[]}
      />,
    );
    const body = document.body.textContent ?? '';
    expect(body).toContain('公开链接');
    expect(body).toContain('/opml/file-7k2m9q1x.xml');
    expect(body).toContain('创建后固定，重命名和成员调整不会改变');
    expect(body).not.toContain('公开地址');
    expect(screen.getByRole('button', { name: '复制链接：演示文件' })).toBeEnabled();
  });

  it('新建态不显示假公开链接', () => {
    render(
      <EditorBody
        form={createAggregateForm(null, 'file')}
        patch={vi.fn()}
        existing={null}
        resources={[]}
        subscriptions={[]}
        errors={[]}
      />,
    );
    expect(screen.queryByText('公开链接')).toBeNull();
    expect(screen.queryByRole('button', { name: /复制链接/ })).toBeNull();
  });
});

describe('文件聚合删除确认', () => {
  it('不含隐藏订阅链接', () => {
    render(
      <EditorConfirms
        existing={fileExisting}
        closeOpen={false}
        onCloseOpenChange={vi.fn()}
        conflictOpen={false}
        onConflictOpenChange={vi.fn()}
        deleteOpen
        onDeleteOpenChange={vi.fn()}
        saving={false}
        deleting={false}
        onDiscard={vi.fn()}
        onForceSave={vi.fn()}
        onDelete={vi.fn()}
      />,
    );
    expect(screen.getByText('公开链接会立即失效，配置与缓存会被删除，且不可恢复。')).not.toBeNull();
    expect(document.body.textContent).not.toContain('隐藏订阅链接');
  });
});

function aiEntry(partial: Partial<AiModelEntry>): AiModelEntry {
  const model = partial.model ?? 'm';
  return { model, mappings: [model], enabled: true, type: '', ...partial };
}

const aiModelResource = {
  id: 61,
  slug: 'ai-61',
  name: '模型甲',
  kind: 'ai_model',
  enabled: true,
  ai: {
    auth: 'auto',
    hasKey: true,
    modelType: 'chat',
    models: [aiEntry({ model: 'chat-a', mappings: ['chat-a', 'family-chat'], type: 'chat' })],
  },
  stats: {},
} as unknown as Resource;

const aiExisting = {
  ...existing,
  id: 53,
  slug: 'ai-7k2m9q1x',
  name: '家庭 AI 聚合',
  kind: 'ai',
  config: {
    mode: 'primary_backup',
    targets: [{ resourceId: 61, model: 'chat-a', type: 'chat', priority: 20, weight: 10 }],
    scene: 'all',
  },
  publicPath: '/cc/ai-7k2m9q1x',
  stats: {},
} as Aggregate;

describe('AI 聚合编辑器 header 与主体', () => {
  it('编辑态显示实体名、256 图标座摘要与路径，正文不重复名称/类型块', () => {
    const form = createAggregateForm(aiExisting);
    render(
      <Dialog open>
        <DialogContent>
          <EditorHeader
            editing
            kind="ai"
            form={form}
            existing={aiExisting}
            resources={[aiModelResource]}
          />
          <EditorBody
            form={form}
            patch={vi.fn()}
            existing={aiExisting}
            resources={[aiModelResource]}
            subscriptions={[]}
            errors={[]}
          />
        </DialogContent>
      </Dialog>,
    );
    expect(screen.getByRole('heading', { name: '家庭 AI 聚合' })).not.toBeNull();
    expect(screen.getByText('一个地址接入多类模型；客户端用 model 选择。')).not.toBeNull();
    const summary = screen.getByTestId('ai-editor-summary');
    expect(summary.textContent).toContain('主备');
    expect(summary.textContent).toContain('1 个目标');
    expect(summary.textContent).toContain('2 个对外名');
    expect(summary.textContent).toContain('健康 1/1');
    expect(summary.textContent).toContain('/cc/ai-7k2m9q1x');
    expect(screen.getAllByLabelText(/^名称/)).toHaveLength(1);
    expect(document.body.textContent).not.toContain('类型创建后不可更改');
    expect(screen.getByRole('heading', { name: '基础' })).not.toBeNull();
    expect(screen.getByRole('heading', { name: '目标' })).not.toBeNull();
    expect(screen.getByRole('heading', { name: '访问密钥' })).not.toBeNull();
    expect(screen.getByRole('heading', { name: '预算' })).not.toBeNull();
  });
});

describe('AI 聚合编辑器 header 新建态与非 AI 类型', () => {
  it('新建态标题为新建 AI 聚合，不显示假路径，摘要健康为 —', () => {
    const form = createAggregateForm(null, 'ai');
    render(
      <Dialog open>
        <DialogContent>
          <EditorHeader editing={false} kind="ai" form={form} resources={[]} />
        </DialogContent>
      </Dialog>,
    );
    expect(screen.getByRole('heading', { name: '新建 AI 聚合' })).not.toBeNull();
    const summary = screen.getByTestId('ai-editor-summary');
    expect(summary.textContent).toContain('0 个目标');
    expect(summary.textContent).toContain('健康 —');
    expect(summary.textContent).not.toContain('/cc/');
  });

  it('非 AI 类型仍显示只读类型块与原有 header', () => {
    render(
      <Dialog open>
        <DialogContent>
          <EditorHeader editing={false} kind="file" />
          <EditorBody
            form={createAggregateForm(null, 'file')}
            patch={vi.fn()}
            resources={[]}
            subscriptions={[]}
            errors={[]}
          />
        </DialogContent>
      </Dialog>,
    );
    expect(screen.getByRole('heading', { name: '新建文件聚合' })).not.toBeNull();
    expect(document.body.textContent).toContain('类型创建后不可更改');
  });
});
