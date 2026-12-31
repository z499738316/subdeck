import type { ReactElement, ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render as rtlRender, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Aggregate, AiModelEntry, Resource } from '@/pages/aggregates/aggregate-types';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { createAggregateForm } from './aggregate-model';
import { EditorBody, EditorConfirms, EditorFooter, EditorHeader } from './aggregate-editor-parts';

vi.mock('@/lib/api', () => ({
  api: {
    aggregateKeys: vi.fn(async () => ({
      data: [],
      meta: { max: 20, keyCount: 0, enabledKeyCount: 0 },
    })),
  },
}));

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

function render(ui: ReactElement) {
  return rtlRender(ui, { wrapper });
}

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
    expect(body).toContain('创建后固定，不可修改；重命名和成员调整不会改变');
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
    expect(body).toContain('创建后固定，不可修改；重命名和成员调整不会改变');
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
    targets: [
      {
        resourceId: 61,
        model: 'chat-a',
        type: 'chat',
        mapping: 'chat-a',
        priority: 20,
        weight: 10,
      },
    ],
    scene: 'all',
  },
  publicPath: '/ai/ai-7k2m9q1x',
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
    expect(screen.getByText('一个地址接入多类模型。')).not.toBeNull();
    const summary = screen.getByTestId('ai-editor-summary');
    expect(summary.textContent).toContain('主备');
    expect(summary.textContent).toContain('1 个目标');
    expect(summary.textContent).toContain('1 个对外名');
    expect(summary.textContent).toContain('健康 1/1');
    expect(summary.textContent).toContain('/ai/ai-7k2m9q1x');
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
    expect(summary.textContent).not.toContain('/ai/');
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

describe('聚合编辑器版本历史入口', () => {
  it('编辑态普通聚合与 AI 聚合都显示入口并回调，新建态不显示', () => {
    const onVersions = vi.fn();
    const form = createAggregateForm(existing);
    const { unmount } = render(
      <EditorBody
        form={form}
        patch={vi.fn()}
        existing={existing}
        resources={[]}
        subscriptions={[]}
        errors={[]}
        onVersions={onVersions}
      />,
    );
    const button = screen.getByTestId('action-editor-versions');
    expect(button).toHaveAccessibleName('版本历史 演示聚合');
    expect(button).toBeEnabled();
    fireEvent.click(button);
    expect(onVersions).toHaveBeenCalledWith(expect.objectContaining({ id: 51 }));
    unmount();

    const aiForm = createAggregateForm(aiExisting);
    const { unmount: unmountAi } = render(
      <EditorBody
        form={aiForm}
        patch={vi.fn()}
        existing={aiExisting}
        resources={[aiModelResource]}
        subscriptions={[]}
        errors={[]}
        onVersions={onVersions}
      />,
    );
    expect(screen.getByTestId('action-editor-versions')).toHaveAccessibleName(
      '版本历史 家庭 AI 聚合',
    );
    unmountAi();

    render(
      <EditorBody
        form={createAggregateForm(null, 'substore')}
        patch={vi.fn()}
        existing={null}
        resources={[]}
        subscriptions={[]}
        errors={[]}
        onVersions={onVersions}
      />,
    );
    expect(screen.queryByTestId('action-editor-versions')).toBeNull();
  });
});

describe('聚合编辑器 header 不承载版本入口', () => {
  it('EditorHeader 不承载版本入口', () => {
    render(
      <Dialog open>
        <DialogContent>
          <EditorHeader editing kind="substore" existing={existing} />
        </DialogContent>
      </Dialog>,
    );
    expect(screen.queryByTestId('action-editor-versions')).toBeNull();
  });
});

describe('有效期字段（AC-01）', () => {
  it('普通/规则/TVBox/书源/文件/整包配置编辑器共用 ExpiryField，默认永久', () => {
    for (const kind of ['substore', 'rules', 'tvbox', 'book_source', 'file', 'profile'] as const) {
      const { unmount } = render(
        <EditorBody
          form={createAggregateForm(null, kind)}
          patch={vi.fn()}
          resources={[]}
          subscriptions={[]}
          errors={[]}
        />,
      );
      expect(screen.getByRole('radiogroup', { name: '有效期' })).not.toBeNull();
      expect(screen.getByTestId('aggregate-expiry-never')).toBeChecked();
      expect(screen.getByTestId('aggregate-expiry-7')).not.toBeChecked();
      expect(screen.getByTestId('aggregate-expiry-30')).not.toBeChecked();
      expect(screen.getByTestId('aggregate-expiry-90')).not.toBeChecked();
      expect(screen.getByTestId('aggregate-expiry-365')).not.toBeChecked();
      expect(screen.getByTestId('aggregate-expiry-custom')).not.toBeChecked();
      // 永久不显示预览（只看有效期字段自身，不含其他区块的 status）。
      const section = screen.getByRole('radiogroup', { name: '有效期' }).parentElement!;
      expect(section.querySelector('[role="status"]')).toBeNull();
      unmount();
    }
  });

  it('选自定义出现日期输入与预览；过去日期追加警告；选 30 天显示预设预览', () => {
    const patch = vi.fn();
    const form = createAggregateForm(null, 'rules');
    form.name = '规则聚合';
    const { rerender } = render(
      <EditorBody form={form} patch={patch} resources={[]} subscriptions={[]} errors={[]} />,
    );
    fireEvent.click(screen.getByRole('radio', { name: '自定义' }));
    expect(patch).toHaveBeenCalledWith({ expiry: { preset: 'custom', date: '' } });

    const custom = { ...form, expiry: { preset: 'custom' as const, date: '2020-01-01' } };
    rerender(
      <EditorBody form={custom} patch={patch} resources={[]} subscriptions={[]} errors={[]} />,
    );
    const dateInput = screen.getByLabelText('自定义到期日期') as HTMLInputElement;
    expect(dateInput.type).toBe('date');
    expect(dateInput.value).toBe('2020-01-01');
    expect(screen.getByRole('status').textContent).toContain('23:59 到期');
    expect(screen.getByRole('status').textContent).toContain('该日期已过去，保存后立即停用。');

    const future = { ...form, expiry: { preset: '30' as const, date: '' } };
    rerender(
      <EditorBody form={future} patch={patch} resources={[]} subscriptions={[]} errors={[]} />,
    );
    expect(screen.queryByLabelText('自定义到期日期')).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('保存后 30 天到期');
  });
});

describe('有效期字段（AC-01）错误与 AI 位置', () => {
  it('自定义日期为空时提交后显示「请选择到期日期」（role=alert）', () => {
    const form = createAggregateForm(null, 'rules');
    form.name = '规则聚合';
    form.expiry = { preset: 'custom', date: '' };
    render(
      <EditorBody
        form={form}
        patch={vi.fn()}
        resources={[]}
        subscriptions={[]}
        errors={['请选择到期日期']}
      />,
    );
    const alerts = screen.getAllByRole('alert');
    expect(alerts.some((node) => node.textContent === '请选择到期日期')).toBe(true);
    expect(document.body.textContent).toContain('请选择到期日期');
  });

  it('AI 编辑器把有效期放在发布面板内（发布开关之上）', () => {
    const form = createAggregateForm(aiExisting);
    render(
      <Dialog open>
        <DialogContent>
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
    const group = screen.getByRole('radiogroup', { name: '有效期' });
    expect(group).not.toBeNull();
    const publishSwitch = screen.getByLabelText('发布到公开链接');
    expect(
      group.compareDocumentPosition(publishSwitch) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});

describe('保存按钮文案（02 §2.3.3）', () => {
  const footer = (editing: boolean, publish: boolean) =>
    render(
      <EditorFooter
        editing={editing}
        publish={publish}
        saving={false}
        onDelete={vi.fn()}
        onCancel={vi.fn()}
        onSave={vi.fn()}
      />,
    );

  it('编辑态发布开为「保存并发布」，发布关为「保存」', () => {
    const open = footer(true, true);
    expect(screen.getByRole('button', { name: '保存并发布' })).not.toBeNull();
    open.unmount();
    footer(true, false);
    expect(screen.getByRole('button', { name: '保存' })).not.toBeNull();
    expect(screen.queryByRole('button', { name: '保存并发布' })).toBeNull();
  });

  it('新建始终为「创建聚合」', () => {
    footer(false, true);
    expect(screen.getByRole('button', { name: '创建聚合' })).not.toBeNull();
  });
});

describe('订阅聚合节点骤降通知分区', () => {
  it('substore 编辑器在有效期与发布开关之间显示分区，默认关闭', () => {
    render(
      <EditorBody
        form={createAggregateForm(null, 'substore')}
        patch={vi.fn()}
        resources={[]}
        subscriptions={[]}
        errors={[]}
      />,
    );
    const section = screen.getByTestId('node-drop-fields');
    expect(section).not.toBeNull();
    expect(screen.getByRole('switch', { name: '节点骤降通知' })).not.toBeChecked();
    expect(screen.queryByLabelText('最少减少节点数（个）')).toBeNull();
    const expiry = screen.getByRole('radiogroup', { name: '有效期' });
    const publish = screen.getByLabelText('发布到公开链接');
    expect(expiry.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(
      section.compareDocumentPosition(publish) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('非订阅聚合编辑器不显示分区', () => {
    for (const kind of ['rules', 'tvbox', 'book_source', 'file', 'profile', 'ai'] as const) {
      const { unmount } = render(
        <EditorBody
          form={createAggregateForm(null, kind)}
          patch={vi.fn()}
          resources={[]}
          subscriptions={[]}
          errors={[]}
        />,
      );
      expect(screen.queryByTestId('node-drop-fields')).toBeNull();
      unmount();
    }
  });
});

describe('订阅聚合完整配置分区：位置与空态', () => {
  it('substore 在节点骤降之后、发布开关之前渲染分区，空态摘要与编辑按钮', () => {
    render(
      <EditorBody
        form={createAggregateForm(null, 'substore')}
        patch={vi.fn()}
        resources={[]}
        subscriptions={[]}
        errors={[]}
      />,
    );
    const section = screen.getByTestId('full-config-fields');
    expect(section.getAttribute('aria-labelledby')).toBe('full-config-title');
    expect(screen.getByRole('heading', { name: '规则配置 / 完整配置' })).not.toBeNull();
    expect(section.textContent).toContain(
      '按客户端配置通用 raw 模板；未配置的客户端访问完整配置链接返回 404。',
    );
    expect(screen.getByTestId('full-config-summary').textContent).toBe('未配置完整配置模板');
    expect(screen.getByTestId('action-full-config-edit')).toBeEnabled();
    const nodeDrop = screen.getByTestId('node-drop-fields');
    const publish = screen.getByLabelText('发布到公开链接');
    expect(
      nodeDrop.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      section.compareDocumentPosition(publish) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.queryByText(/无法识别/)).toBeNull();
  });
});

describe('订阅聚合完整配置分区：非订阅类型不渲染', () => {
  it('非订阅聚合编辑器不渲染完整配置分区', () => {
    for (const kind of ['rules', 'tvbox', 'book_source', 'file', 'profile', 'ai'] as const) {
      const { unmount } = render(
        <EditorBody
          form={createAggregateForm(null, kind)}
          patch={vi.fn()}
          resources={[]}
          subscriptions={[]}
          errors={[]}
        />,
      );
      expect(screen.queryByTestId('full-config-fields')).toBeNull();
      unmount();
    }
  });
});

describe('订阅聚合完整配置分区：摘要与未知键', () => {
  it('回显模板摘要并显示未知键警告（不回显未知键名与值）', () => {
    const withTemplates = {
      ...existing,
      config: {
        fullConfig: {
          templates: {
            loon: 'https://example.com/loon.conf',
            unknownkey: 'https://secret-unknown.example/tpl',
            mihomo: '/raw/file-a?token=hidden-token',
          },
        },
      },
    } as Aggregate;
    const form = createAggregateForm(withTemplates);
    render(
      <EditorBody
        form={form}
        patch={vi.fn()}
        existing={withTemplates}
        resources={[]}
        subscriptions={[]}
        errors={[]}
      />,
    );
    expect(screen.getByTestId('full-config-summary').textContent).toBe(
      '2 个客户端：Clash / mihomo、Loon',
    );
    expect(screen.getByText('有无法识别的客户端模板')).not.toBeNull();
    expect(screen.getByText('有 1 个模板键无法识别，保存后会移除。')).not.toBeNull();
    const body = document.body.textContent ?? '';
    expect(body).not.toContain('unknownkey');
    expect(body).not.toContain('secret-unknown.example');
  });
});

describe('订阅聚合完整配置分区：后端错误与保存中', () => {
  it('后端 422 行错误按 label 列出；保存中禁用编辑入口', () => {
    const form = createAggregateForm(null, 'substore');
    const { unmount } = render(
      <EditorBody
        form={form}
        patch={vi.fn()}
        resources={[]}
        subscriptions={[]}
        errors={['模板地址无效']}
        rowErrors={{ mihomo: '模板地址无效', loon: '地址格式无效' }}
      />,
    );
    expect(screen.getByText('完整配置模板有误')).not.toBeNull();
    expect(screen.getByText('Clash / mihomo：模板地址无效')).not.toBeNull();
    expect(screen.getByText('Loon：地址格式无效')).not.toBeNull();
    expect(screen.getByTestId('action-full-config-edit')).toBeEnabled();
    unmount();
    render(
      <EditorBody
        form={form}
        patch={vi.fn()}
        resources={[]}
        subscriptions={[]}
        errors={[]}
        saving
      />,
    );
    expect(screen.getByTestId('action-full-config-edit')).toBeDisabled();
  });
});
