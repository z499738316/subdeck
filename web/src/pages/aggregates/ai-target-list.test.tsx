import * as React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { AiModelEntry, Resource } from '@/lib/api-types';
import { createAggregateForm, type AggregateFormState } from './aggregate-model';
import { AiTargetList, aiEditorResolutions } from './ai-target-list';
import type { AiTargetForm } from './ai-aggregate-model';

function entry(partial: Partial<AiModelEntry>): AiModelEntry {
  const model = partial.model ?? 'm';
  return { model, mappings: [model], enabled: true, type: '', ...partial };
}

function resource(id: number, name: string, ai: Record<string, unknown>): Resource {
  return {
    id,
    slug: `ai-${id}`,
    name,
    kind: 'ai_model',
    enabled: true,
    ai: {
      protocol: 'anthropic',
      endpoints: [],
      model: '',
      modelType: 'chat',
      auth: 'auto',
      hasKey: true,
      ...ai,
    },
    stats: {},
  } as unknown as Resource;
}

const resources = [
  resource(61, '模型甲', {
    models: [
      entry({ model: 'chat-a', mappings: ['chat-a', 'family-chat'], type: 'chat' }),
      entry({ model: 'emb-a', mappings: ['emb-a'], type: 'embedding' }),
    ],
  }),
  resource(62, '模型乙', {
    models: [entry({ model: 'chat-b', mappings: ['chat-b'], type: 'chat' })],
  }),
  resource(63, '停用模型', {
    models: [entry({ model: 'chat-c', mappings: ['chat-c'], type: 'chat' })],
  }),
];

function target(overrides: Partial<AiTargetForm> = {}): AiTargetForm {
  return {
    resourceId: 61,
    model: 'chat-a',
    type: 'chat',
    priority: '10',
    weight: '10',
    ...overrides,
  };
}

function formWith(overrides: Partial<AggregateFormState> = {}): AggregateFormState {
  return { ...createAggregateForm(null, 'ai'), aiTargets: [target()], ...overrides };
}

function renderList(
  form: AggregateFormState,
  options: { loading?: boolean; known?: boolean } = {},
) {
  const resolutions = aiEditorResolutions(form.aiTargets, resources, options.known !== false);
  const patch = vi.fn();
  const onAnnounce = vi.fn();
  const addRef = React.createRef<HTMLButtonElement>();
  const view = render(
    <div>
      <button ref={addRef} type="button">
        添加目标
      </button>
      <AiTargetList
        form={form}
        patch={patch}
        resolutions={resolutions}
        known={options.known !== false}
        loading={Boolean(options.loading)}
        showErrors={false}
        onAnnounce={onAnnounce}
        addButtonRef={addRef}
      />
    </div>,
  );
  return { patch, onAnnounce, view };
}

describe('AiTargetList 分组视图', () => {
  it('默认按对外名分组，组头显示类型/数量/健康，工具行显示过滤计数', () => {
    renderList(
      formWith({
        aiTargets: [
          target(),
          target({ model: 'emb-a', type: 'embedding' }),
          target({ resourceId: 62, model: 'chat-b' }),
        ],
      }),
    );
    expect(screen.getByTestId('ai-target-group-chat-a')).not.toBeNull();
    expect(screen.getByTestId('ai-target-group-family-chat')).not.toBeNull();
    expect(screen.getByTestId('ai-target-group-emb-a')).not.toBeNull();
    const group = screen.getByTestId('ai-target-group-chat-a');
    expect(group.textContent).toContain('1 个目标');
    expect(group.textContent).toContain('健康 1/1');
    expect(screen.getByText('3 / 3')).not.toBeNull();
    expect(screen.getByText('健康 3/3')).not.toBeNull();
    expect(screen.getByText('顺序在「按顺序」视图调整')).not.toBeNull();
  });

  it('同一目标出现在多个对外名组并标「同一目标」', () => {
    renderList(orderedForm);
    expect(screen.getAllByText('同一目标')).toHaveLength(2);
    expect(screen.getByTestId('ai-target-row-chat-a-61-chat-a-chat')).not.toBeNull();
    expect(screen.getByTestId('ai-target-row-family-chat-61-chat-a-chat')).not.toBeNull();
  });

  it('目标池覆盖全部类型：不按类型过滤，也没有默认筛选切换', () => {
    renderList(
      formWith({
        aiTargets: [target(), target({ model: 'emb-a', type: 'embedding' })],
      }),
    );
    expect(screen.getByTestId('ai-target-group-chat-a')).not.toBeNull();
    expect(screen.getByTestId('ai-target-group-emb-a')).not.toBeNull();
    expect(screen.getByText('2 / 2')).not.toBeNull();
    expect(screen.queryByRole('button', { name: '显示全部' })).toBeNull();
    expect(screen.queryByRole('button', { name: '按默认筛选' })).toBeNull();
  });

  it('搜索命中资源名或上游模型，空结果可清除', () => {
    renderList(formWith({ aiTargets: [target(), target({ model: 'emb-a', type: 'embedding' })] }));
    fireEvent.change(screen.getByTestId('ai-target-search'), { target: { value: '模型乙' } });
    expect(screen.getByTestId('ai-targets-empty').textContent).toContain('没有匹配的目标。');
    fireEvent.click(screen.getByRole('button', { name: '清除搜索' }));
    expect(screen.getByTestId('ai-target-group-chat-a')).not.toBeNull();
  });
});

const orderedForm = formWith({
  aiTargets: [
    target(),
    target({ model: 'emb-a', type: 'embedding' }),
    target({ resourceId: 62, model: 'chat-b' }),
  ],
});

function toOrdered() {
  fireEvent.click(screen.getByTestId('ai-target-view-ordered'));
}

describe('AiTargetList 顺序视图', () => {
  it('切换播报，展示提示与按 targets 顺序的行', () => {
    const { onAnnounce } = renderList(orderedForm);
    toOrdered();
    expect(onAnnounce).toHaveBeenCalledWith('已切换到按顺序视图');
    expect(screen.getByText('顺序决定同优先级先后；不改优先级。')).not.toBeNull();
    const rows = [
      ...document.querySelectorAll<HTMLElement>('[data-testid^="ai-target-row-ordered-"]'),
    ];
    expect(rows.map((row) => row.dataset.testid)).toEqual([
      'ai-target-row-ordered-61-chat-a-chat',
      'ai-target-row-ordered-61-emb-a-embedding',
      'ai-target-row-ordered-62-chat-b-chat',
    ]);
  });

  it('上移/下移改 targets 顺序并播报；首末按钮禁用', () => {
    const { patch, onAnnounce } = renderList(orderedForm);
    toOrdered();
    expect(screen.getByTestId('ai-target-up-ordered-61-chat-a-chat')).toBeDisabled();
    expect(screen.getByTestId('ai-target-down-ordered-62-chat-b-chat')).toBeDisabled();
    fireEvent.click(screen.getByTestId('ai-target-down-ordered-61-chat-a-chat'));
    expect(patch.mock.calls[0][0].aiTargets[0].model).toBe('emb-a');
    expect(onAnnounce).toHaveBeenCalledWith('已下移，当前第 2 个');
  });
});

describe('AiTargetList 顺序视图：移除与同步', () => {
  it('移除后播报剩余数量并把焦点交给下一行同位置按钮', () => {
    const { patch, onAnnounce } = renderList(orderedForm);
    toOrdered();
    fireEvent.click(screen.getByTestId('ai-target-remove-ordered-61-chat-a-chat'));
    expect(patch.mock.calls[0][0].aiTargets).toHaveLength(2);
    expect(onAnnounce).toHaveBeenCalledWith('已移除目标，剩 2 个');
    expect(document.activeElement).toBe(
      screen.getByTestId('ai-target-remove-ordered-61-emb-a-embedding'),
    );
  });

  it('移除最后一个目标后焦点回到添加目标按钮', () => {
    renderList(formWith({ aiTargets: [target()] }));
    toOrdered();
    fireEvent.click(screen.getByTestId('ai-target-remove-ordered-61-chat-a-chat'));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '添加目标' }));
  });

  it('权重失焦在重复目标下标「同一目标」后播报已同步', () => {
    const { onAnnounce } = renderList(formWith({ aiMode: 'regular', aiTargets: [target()] }));
    const weight = screen.getByTestId('ai-weight-chat-a-61-chat-a-chat');
    fireEvent.blur(weight);
    expect(onAnnounce).toHaveBeenCalledWith('已同步目标');
  });
});

describe('AiTargetList 空态/加载/失效', () => {
  it('无目标显示说明且不放第二个添加按钮', () => {
    renderList(formWith({ aiTargets: [] }));
    expect(screen.getByTestId('ai-targets-empty').textContent).toContain('还没有目标。');
    expect(screen.getAllByRole('button', { name: '添加目标' })).toHaveLength(1);
  });

  it('加载中显示骨架', () => {
    renderList(formWith(), { loading: true });
    expect(screen.getByText('正在加载模型资源')).not.toBeNull();
    expect(screen.queryByTestId('ai-target-list')).toBeNull();
  });

  it('资源未知时目标显示待校验且不进入失效组', () => {
    renderList(formWith({ aiTargets: [target({ resourceId: 999 })] }), { known: false });
    expect(screen.queryByTestId('ai-target-invalid-group')).toBeNull();
    expect(screen.getAllByText('待校验').length).toBeGreaterThan(0);
    expect(screen.getAllByText('健康 —').length).toBeGreaterThan(0);
  });

  it('失效目标置顶需要处理组，优先级输入禁用且保留移除', () => {
    renderList(formWith({ aiTargets: [target({ resourceId: 999 }), target()] }));
    const invalid = screen.getByTestId('ai-target-invalid-group');
    expect(within(invalid).getByText('需要处理')).not.toBeNull();
    expect(within(invalid).getByText('1 个目标需处理')).not.toBeNull();
    expect(within(invalid).getByTestId('ai-priority-needs-action-999-chat-a-chat')).toBeDisabled();
    expect(
      within(invalid).getByTestId('ai-target-remove-needs-action-999-chat-a-chat'),
    ).toBeEnabled();
    const sections = [
      ...document.querySelectorAll<HTMLElement>(
        '[data-testid^="ai-target-group-"], [data-testid="ai-target-invalid-group"]',
      ),
    ];
    expect(sections[0]?.dataset.testid).toBe('ai-target-invalid-group');
  });
});
