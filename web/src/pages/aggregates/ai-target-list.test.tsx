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
    mapping: 'chat-a',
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
  target({ model: 'emb-a', type: 'embedding', mapping: 'emb-a' }),
  target({ resourceId: 62, model: 'chat-b', mapping: 'chat-b' }),
];

const regularForm = formWith({ aiMode: 'regular', aiTargets: threeTargets });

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
      'ai-target-row-ordered-61-chat-a-chat-chat-a',
      'ai-target-row-ordered-61-emb-a-embedding-emb-a',
      'ai-target-row-ordered-62-chat-b-chat-chat-b',
    ]);
    expect(screen.queryByTestId('ai-target-view-grouped')).toBeNull();
    expect(screen.queryByTestId('ai-target-view-ordered')).toBeNull();
    expect(screen.queryByRole('radiogroup', { name: '目标视图' })).toBeNull();
    expect(document.querySelectorAll('[data-testid^="ai-priority-"]')).toHaveLength(0);
    expect(document.querySelectorAll('[data-testid^="ai-weight-"]')).toHaveLength(0);
    expect(screen.getByTestId('ai-target-up-ordered-61-chat-a-chat-chat-a')).toBeDisabled();
    expect(screen.getByTestId('ai-target-down-ordered-62-chat-b-chat-chat-b')).toBeDisabled();
    const header = screen.getByTestId('ai-target-column-header');
    expect(header.dataset.mode).toBe('primary_backup');
    expect(header.textContent).not.toContain('优先级');
    expect(header.textContent).not.toContain('权重');
  });

  it('主备行以对外名为主标题，上游名不同才显示；无参考行与「同一目标」', () => {
    renderList(formWith({ aiTargets: [target(), target({ mapping: 'family-chat' })] }));
    const first = screen.getByTestId('ai-target-row-ordered-61-chat-a-chat-chat-a');
    expect(first.textContent).toContain('chat-a');
    expect(first.textContent).toContain('模型甲');
    // 对外名 = 上游名：不重复显示上游名。
    expect(first.textContent).not.toContain('对外名（仅参考）');
    expect(screen.queryByText('同一目标')).toBeNull();
    const second = screen.getByTestId('ai-target-row-ordered-61-chat-a-chat-family-chat');
    // 对外名 ≠ 上游名：副标题显示上游模型名。
    expect(second.textContent).toContain('family-chat');
    expect(second.textContent).toContain('chat-a');
    // 无障碍名称统一为「移除目标 {对外名}，{资源名} {上游模型名}」。
    expect(
      screen.getByTestId('ai-target-remove-ordered-61-chat-a-chat-chat-a'),
    ).toHaveAccessibleName('移除目标 chat-a，模型甲 chat-a');
    expect(
      screen.getByTestId('ai-target-remove-ordered-61-chat-a-chat-family-chat'),
    ).toHaveAccessibleName('移除目标 family-chat，模型甲 chat-a');
  });
});

describe('AiTargetList 主备：移动与搜索', () => {
  it('上移/下移改 targets 顺序并播报；首末按钮禁用', () => {
    const { patch, onAnnounce } = renderList(formWith({ aiTargets: threeTargets }));
    fireEvent.click(screen.getByTestId('ai-target-up-ordered-61-chat-a-chat-chat-a'));
    expect(patch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('ai-target-down-ordered-61-chat-a-chat-chat-a'));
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
    const up = screen.getByTestId('ai-target-up-ordered-61-emb-a-embedding-emb-a');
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
    fireEvent.click(screen.getByTestId('ai-target-remove-ordered-61-chat-a-chat-chat-a'));
    expect(patch.mock.calls[0][0].aiTargets).toHaveLength(2);
    expect(onAnnounce).toHaveBeenCalledWith('已移除目标，剩 2 个');
    expect(document.activeElement).toBe(
      screen.getByTestId('ai-target-remove-ordered-61-emb-a-embedding-emb-a'),
    );
  });

  it('移除最后一个目标后焦点回到添加目标按钮', () => {
    renderList(formWith({ aiTargets: [target()] }));
    fireEvent.click(screen.getByTestId('ai-target-remove-ordered-61-chat-a-chat-chat-a'));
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
          target({ resourceId: 62, model: 'chat-b', mapping: 'chat-b' }),
        ],
      }),
    );
    expect(screen.queryByTestId('ai-target-invalid-group')).toBeNull();
    expect(screen.getByText('资源已删除或不是 AI 模型')).not.toBeNull();
    expect(screen.getByTestId('ai-target-remove-ordered-999-chat-a-chat-chat-a')).toBeEnabled();
    const rows = [
      ...document.querySelectorAll<HTMLElement>('[data-testid^="ai-target-row-ordered-"]'),
    ];
    expect(rows.map((row) => row.dataset.testid)).toEqual([
      'ai-target-row-ordered-61-chat-a-chat-chat-a',
      'ai-target-row-ordered-999-chat-a-chat-chat-a',
      'ai-target-row-ordered-62-chat-b-chat-chat-b',
    ]);
  });
});

describe('AiTargetList 常规：按对外名分组视图', () => {
  it('分组视图按目标对外名分组，每目标只出现一次', () => {
    renderList(regularForm);
    const list = screen.getByTestId('ai-target-list');
    expect(list.dataset.view).toBe('grouped');
    expect(list.dataset.mode).toBe('regular');
    expect(screen.getByTestId('ai-target-mode-note').textContent).toBe(
      '按对外名分组；组内按优先级、权重。',
    );
    const groups = [...document.querySelectorAll<HTMLElement>('[data-testid^="ai-target-group-"]')];
    expect(groups.map((group) => group.dataset.testid)).toEqual([
      'ai-target-group-chat-a',
      'ai-target-group-emb-a',
      'ai-target-group-chat-b',
    ]);
    expect(screen.getByText('3 / 3')).not.toBeNull();
    expect(screen.getByText('健康 3/3')).not.toBeNull();
    expect(document.querySelectorAll('[data-testid^="ai-target-up-"]')).toHaveLength(0);
    expect(document.querySelectorAll('[data-testid^="ai-target-down-"]')).toHaveLength(0);
    expect(screen.getByTestId('ai-priority-chat-a-61-chat-a-chat-chat-a')).toHaveValue('10');
    expect(screen.getByTestId('ai-weight-chat-a-61-chat-a-chat-chat-a')).toHaveValue('10');
    expect(screen.getByTestId('ai-target-column-header').textContent).toContain('优先级');
    expect(screen.getByTestId('ai-target-column-header').textContent).toContain('权重');
    expect(screen.queryByTestId('ai-target-view-ordered')).toBeNull();
  });

  it('正常组内行不显示对外名（组头即对外名），移除按钮名称不含「（所有对外名）」', () => {
    renderList(regularForm);
    const chatGroup = screen.getByTestId('ai-target-group-chat-a');
    expect(within(chatGroup).getByText('chat-a')).not.toBeNull(); // 组头
    const row = within(chatGroup).getByTestId('ai-target-row-chat-a-61-chat-a-chat-chat-a');
    // 行主标题是资源名；对外名不重复出现在行内。
    expect(within(row).getByText('模型甲')).not.toBeNull();
    expect(within(row).queryByText('chat-a')).toBeNull();
    const remove = screen.getByTestId('ai-target-remove-chat-a-61-chat-a-chat-chat-a');
    expect(remove).toHaveAccessibleName('移除目标 chat-a，模型甲 chat-a');
    expect(remove.getAttribute('aria-label')).not.toContain('（所有对外名）');
    expect(screen.queryByText('同一目标')).toBeNull();
  });
});

describe('AiTargetList 常规：优先级与权重编辑', () => {
  it('优先级与权重每行独立编辑，互不同步且失焦不播报', () => {
    const form = formWith({
      aiMode: 'regular',
      aiTargets: [
        target({ priority: '20', weight: '10' }),
        target({ mapping: 'family-chat', priority: '10', weight: '10' }),
      ],
    });
    const { patch, onAnnounce } = renderList(form);
    const priority = screen.getByTestId('ai-priority-chat-a-61-chat-a-chat-chat-a');
    fireEvent.change(priority, { target: { value: '40' } });
    const call = patch.mock.calls.find(([next]) => Array.isArray(next.aiTargets));
    expect(call?.[0].aiTargets[0].priority).toBe('40');
    expect(call?.[0].aiTargets[1].priority).toBe('10');
    const sibling = screen.getByTestId('ai-priority-family-chat-61-chat-a-chat-family-chat');
    expect(sibling).toHaveValue('10');
    fireEvent.blur(screen.getByTestId('ai-weight-chat-a-61-chat-a-chat-chat-a'));
    expect(onAnnounce).not.toHaveBeenCalled();
    expect(onAnnounce).not.toHaveBeenCalledWith('已同步目标');
  });
});

describe('AiTargetList 常规：失效目标', () => {
  it('失效目标置顶需要处理组，行内显示对外名，优先级/权重禁用且可移除', () => {
    renderList(formWith({ aiMode: 'regular', aiTargets: [target(), target({ resourceId: 999 })] }));
    const invalid = screen.getByTestId('ai-target-invalid-group');
    expect(within(invalid).getByText('需要处理')).not.toBeNull();
    expect(within(invalid).getByText('1 个目标需处理')).not.toBeNull();
    // 「需要处理」区内的行必须自带对外名。
    expect(within(invalid).getByText('chat-a')).not.toBeNull();
    expect(
      within(invalid).getByTestId('ai-priority-needs-action-999-chat-a-chat-chat-a'),
    ).toBeDisabled();
    expect(
      within(invalid).getByTestId('ai-target-remove-needs-action-999-chat-a-chat-chat-a'),
    ).toBeEnabled();
    const sections = [
      ...document.querySelectorAll<HTMLElement>(
        '[data-testid^="ai-target-group-"], [data-testid="ai-target-invalid-group"]',
      ),
    ];
    expect(sections[0]?.dataset.testid).toBe('ai-target-invalid-group');
  });

  it('缺少对外名与对外名失配两种失效显示新原因文案', () => {
    renderList(
      formWith({
        aiMode: 'regular',
        aiTargets: [target({ mapping: '' }), target({ mapping: 'gone-name' })],
      }),
    );
    const invalid = screen.getByTestId('ai-target-invalid-group');
    expect(within(invalid).getByText('缺少对外名')).not.toBeNull();
    expect(within(invalid).getByText('对外名不存在于该模型行')).not.toBeNull();
    // 缺对外名的主标题显示「—」。
    const emptyRow = within(invalid).getByTestId('ai-target-row-needs-action-61-chat-a-chat-');
    expect(within(emptyRow).getByText('—')).not.toBeNull();
    expect(within(invalid).getAllByText('目标已失效').length).toBe(2);
  });
});

describe('AiTargetList 搜索、空态与加载', () => {
  it('搜索命中对外名/资源名或上游模型，空结果可清除', () => {
    renderList(
      formWith({
        aiTargets: [target(), target({ model: 'emb-a', type: 'embedding', mapping: 'emb-a' })],
      }),
    );
    fireEvent.change(screen.getByTestId('ai-target-search'), { target: { value: '模型乙' } });
    expect(screen.getByTestId('ai-targets-empty').textContent).toContain('没有匹配的目标。');
    fireEvent.click(screen.getByRole('button', { name: '清除搜索' }));
    expect(screen.getByTestId('ai-target-row-ordered-61-chat-a-chat-chat-a')).not.toBeNull();
    fireEvent.change(screen.getByTestId('ai-target-search'), { target: { value: 'emb-a' } });
    expect(screen.getByTestId('ai-target-row-ordered-61-emb-a-embedding-emb-a')).not.toBeNull();
    expect(screen.queryByTestId('ai-target-row-ordered-61-chat-a-chat-chat-a')).toBeNull();
  });

  it('无目标显示说明且不放第二个添加按钮', () => {
    renderList(formWith({ aiTargets: [] }));
    const empty = screen.getByTestId('ai-targets-empty');
    expect(empty.textContent).toContain('还没有目标。');
    expect(empty.textContent).toContain('通过「添加目标」选择对外名。');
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
    expect(screen.getByTestId('ai-priority-chat-a-61-chat-a-chat-chat-a')).toHaveValue('10');
    expect(document.querySelectorAll('[data-testid^="ai-target-up-"]')).toHaveLength(0);
    rerender(formWith({ aiTargets: threeTargets }));
    expect(screen.getByTestId('ai-target-list').dataset.view).toBe('ordered');
    expect(screen.getByTestId('ai-target-search')).toHaveValue('chat');
    expect(screen.getByTestId('ai-target-down-ordered-61-chat-a-chat-chat-a')).not.toBeNull();
    view.unmount();
  });
});
