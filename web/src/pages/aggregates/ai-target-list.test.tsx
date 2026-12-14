import * as React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { AiModelEntry, Resource } from '@/pages/aggregates/aggregate-types';
import { createAggregateForm, type AggregateFormState } from './aggregate-model';
import { AiTargetList } from './ai-target-list';
import { aiEditorResolutions } from './ai-target-resolutions';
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

const threeTargets = [
  target(),
  target({ model: 'emb-a', type: 'embedding' }),
  target({ resourceId: 62, model: 'chat-b' }),
];

function renderList(
  form: AggregateFormState,
  options: { loading?: boolean; known?: boolean; onAnnounce?: (message: string) => void } = {},
) {
  const patch = vi.fn();
  const onAnnounce = options.onAnnounce ?? vi.fn();
  const addRef = React.createRef<HTMLButtonElement>();
  const tree = (next: AggregateFormState) => (
    <div>
      <button ref={addRef} type="button">
        添加目标
      </button>
      <AiTargetList
        form={next}
        patch={patch}
        resolutions={aiEditorResolutions(next.aiTargets, resources, options.known !== false)}
        known={options.known !== false}
        loading={Boolean(options.loading)}
        showErrors={false}
        onAnnounce={onAnnounce as (message: string) => void}
        addButtonRef={addRef}
      />
    </div>
  );
  const view = render(tree(form));
  return {
    patch,
    onAnnounce,
    view,
    rerender: (next: AggregateFormState) => view.rerender(tree(next)),
  };
}

describe('AiTargetList 主备：只有按顺序视图', () => {
  it('默认主备渲染顺序列表、无视图切换、无优先级/权重', () => {
    renderList(formWith({ aiTargets: threeTargets }));
    const list = screen.getByTestId('ai-target-list');
    expect(list.dataset.view).toBe('ordered');
    expect(list.dataset.mode).toBe('primary_backup');
    expect(screen.getByTestId('ai-target-mode-note').textContent).toBe(
      '按顺序：从上到下尝试，首个可用为主。',
    );
    const rows = [
      ...document.querySelectorAll<HTMLElement>('[data-testid^="ai-target-row-ordered-"]'),
    ];
    expect(rows.map((row) => row.dataset.testid)).toEqual([
      'ai-target-row-ordered-61-chat-a-chat',
      'ai-target-row-ordered-61-emb-a-embedding',
      'ai-target-row-ordered-62-chat-b-chat',
    ]);
    expect(screen.queryByTestId('ai-target-view-grouped')).toBeNull();
    expect(screen.queryByTestId('ai-target-view-ordered')).toBeNull();
    expect(screen.queryByRole('radiogroup', { name: '目标视图' })).toBeNull();
    expect(document.querySelectorAll('[data-testid^="ai-priority-"]')).toHaveLength(0);
    expect(document.querySelectorAll('[data-testid^="ai-weight-"]')).toHaveLength(0);
    expect(screen.getByTestId('ai-target-up-ordered-61-chat-a-chat')).toBeDisabled();
    expect(screen.getByTestId('ai-target-down-ordered-62-chat-b-chat')).toBeDisabled();
    const header = screen.getByTestId('ai-target-column-header');
    expect(header.dataset.mode).toBe('primary_backup');
    expect(header.textContent).not.toContain('优先级');
    expect(header.textContent).not.toContain('权重');
  });

  it('对外名作为只读参考显示且不出现「同一目标」', () => {
    renderList(formWith({ aiTargets: [target()] }));
    expect(screen.getByText(/对外名（仅参考）：chat-a、family-chat/)).not.toBeNull();
    expect(screen.queryByText('同一目标')).toBeNull();
  });
});

describe('AiTargetList 主备：移动与搜索', () => {
  it('上移/下移改 targets 顺序并播报；首末按钮禁用', () => {
    const { patch, onAnnounce } = renderList(formWith({ aiTargets: threeTargets }));
    fireEvent.click(screen.getByTestId('ai-target-up-ordered-61-chat-a-chat'));
    expect(patch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('ai-target-down-ordered-61-chat-a-chat'));
    expect(patch.mock.calls[0][0].aiTargets[0].model).toBe('emb-a');
    expect(onAnnounce).toHaveBeenCalledWith('已下移，当前第 2 个');
  });

  it('搜索过滤后按真实下标判断首末，中间目标仍可上移', () => {
    const { patch, onAnnounce } = renderList(formWith({ aiTargets: threeTargets }));
    fireEvent.change(screen.getByTestId('ai-target-search'), { target: { value: 'chat-b' } });
    expect(screen.getByText('1 / 3')).not.toBeNull();
    fireEvent.change(screen.getByTestId('ai-target-search'), {
      target: { value: 'emb-a' },
    });
    const up = screen.getByTestId('ai-target-up-ordered-61-emb-a-embedding');
    expect(up).toBeEnabled();
    fireEvent.click(up);
    expect(patch.mock.calls[0][0].aiTargets[0].model).toBe('emb-a');
    expect(onAnnounce).toHaveBeenCalledWith('已上移，当前第 1 个');
  });

  it('切换播报由 kind-fields 负责；列表不再有视图切换播报', () => {
    const { onAnnounce } = renderList(formWith({ aiTargets: threeTargets }));
    expect(onAnnounce).not.toHaveBeenCalled();
  });

  it('移除后播报剩余数量并把焦点交给下一行移除按钮', () => {
    const { patch, onAnnounce } = renderList(formWith({ aiTargets: threeTargets }));
    fireEvent.click(screen.getByTestId('ai-target-remove-ordered-61-chat-a-chat'));
    expect(patch.mock.calls[0][0].aiTargets).toHaveLength(2);
    expect(onAnnounce).toHaveBeenCalledWith('已移除目标，剩 2 个');
    expect(document.activeElement).toBe(
      screen.getByTestId('ai-target-remove-ordered-61-emb-a-embedding'),
    );
  });

  it('移除最后一个目标后焦点回到添加目标按钮', () => {
    renderList(formWith({ aiTargets: [target()] }));
    fireEvent.click(screen.getByTestId('ai-target-remove-ordered-61-chat-a-chat'));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '添加目标' }));
  });
});

describe('AiTargetList 主备：失效目标', () => {
  it('失效目标留在原顺序位置并显示原因，无分组且移除可用', () => {
    renderList(
      formWith({
        aiTargets: [
          target(),
          target({ resourceId: 999 }),
          target({ resourceId: 62, model: 'chat-b' }),
        ],
      }),
    );
    expect(screen.queryByTestId('ai-target-invalid-group')).toBeNull();
    expect(screen.getByText('资源已删除或不是 AI 模型')).not.toBeNull();
    expect(screen.getByTestId('ai-target-remove-ordered-999-chat-a-chat')).toBeEnabled();
    const rows = [
      ...document.querySelectorAll<HTMLElement>('[data-testid^="ai-target-row-ordered-"]'),
    ];
    expect(rows.map((row) => row.dataset.testid)).toEqual([
      'ai-target-row-ordered-61-chat-a-chat',
      'ai-target-row-ordered-999-chat-a-chat',
      'ai-target-row-ordered-62-chat-b-chat',
    ]);
  });
});

describe('AiTargetList 常规：只有按对外名分组视图', () => {
  const regularForm = formWith({ aiMode: 'regular', aiTargets: threeTargets });

  it('分组视图显示优先级/权重、无上下移动与视图切换', () => {
    renderList(regularForm);
    const list = screen.getByTestId('ai-target-list');
    expect(list.dataset.view).toBe('grouped');
    expect(list.dataset.mode).toBe('regular');
    expect(screen.getByTestId('ai-target-mode-note').textContent).toBe(
      '按对外名分组；组内按优先级、权重。',
    );
    expect(screen.getByTestId('ai-target-group-chat-a')).not.toBeNull();
    expect(screen.getByTestId('ai-target-group-family-chat')).not.toBeNull();
    expect(screen.getByTestId('ai-target-group-emb-a')).not.toBeNull();
    expect(screen.getByText('3 / 3')).not.toBeNull();
    expect(screen.getByText('健康 3/3')).not.toBeNull();
    expect(document.querySelectorAll('[data-testid^="ai-target-up-"]')).toHaveLength(0);
    expect(document.querySelectorAll('[data-testid^="ai-target-down-"]')).toHaveLength(0);
    expect(screen.getByTestId('ai-priority-chat-a-61-chat-a-chat')).toHaveValue('10');
    expect(screen.getByTestId('ai-weight-chat-a-61-chat-a-chat')).toHaveValue('10');
    expect(screen.getByTestId('ai-target-column-header').textContent).toContain('优先级');
    expect(screen.getByTestId('ai-target-column-header').textContent).toContain('权重');
    expect(screen.queryByTestId('ai-target-view-ordered')).toBeNull();
  });

  it('同一目标出现在多组并标「同一目标」，移除 label 说明所有对外名', () => {
    renderList(regularForm);
    expect(screen.getAllByText('同一目标')).toHaveLength(2);
    const remove = screen.getByTestId('ai-target-remove-chat-a-61-chat-a-chat');
    expect(remove.getAttribute('aria-label')).toContain('（所有对外名）');
    expect(screen.queryByText(/对外名（仅参考）/)).toBeNull();
  });

  it('权重失焦在重复目标下标「同一目标」后播报已同步', () => {
    const { onAnnounce } = renderList(regularForm);
    fireEvent.blur(screen.getByTestId('ai-weight-chat-a-61-chat-a-chat'));
    expect(onAnnounce).toHaveBeenCalledWith('已同步目标');
  });

  it('失效目标置顶需要处理组，优先级/权重禁用且可移除', () => {
    renderList(formWith({ aiMode: 'regular', aiTargets: [target(), target({ resourceId: 999 })] }));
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

describe('AiTargetList 搜索、空态与加载', () => {
  it('搜索命中资源名或上游模型，空结果可清除', () => {
    renderList(formWith({ aiTargets: [target(), target({ model: 'emb-a', type: 'embedding' })] }));
    fireEvent.change(screen.getByTestId('ai-target-search'), { target: { value: '模型乙' } });
    expect(screen.getByTestId('ai-targets-empty').textContent).toContain('没有匹配的目标。');
    fireEvent.click(screen.getByRole('button', { name: '清除搜索' }));
    expect(screen.getByTestId('ai-target-row-ordered-61-chat-a-chat')).not.toBeNull();
  });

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
});

describe('AiTargetList 模式切换', () => {
  it('视图立即跟随模式，搜索词/顺序/优先级值均保留', () => {
    const { view, rerender } = renderList(formWith({ aiTargets: threeTargets }));
    const search = screen.getByTestId('ai-target-search');
    fireEvent.change(search, { target: { value: 'chat' } });
    expect(screen.getByText('2 / 3')).not.toBeNull();
    rerender(formWith({ aiMode: 'regular', aiTargets: threeTargets }));
    expect(screen.getByTestId('ai-target-list').dataset.view).toBe('grouped');
    expect(screen.getByTestId('ai-target-search')).toHaveValue('chat');
    expect(screen.getByTestId('ai-priority-chat-a-61-chat-a-chat')).toHaveValue('10');
    expect(document.querySelectorAll('[data-testid^="ai-target-up-"]')).toHaveLength(0);
    rerender(formWith({ aiTargets: threeTargets }));
    expect(screen.getByTestId('ai-target-list').dataset.view).toBe('ordered');
    expect(screen.getByTestId('ai-target-search')).toHaveValue('chat');
    expect(screen.getByTestId('ai-target-down-ordered-61-chat-a-chat')).not.toBeNull();
    view.unmount();
  });
});
