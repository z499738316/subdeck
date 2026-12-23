import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { AiModelEntry, Resource } from '@/pages/aggregates/aggregate-types';
import type { AiTargetForm } from './ai-aggregate-model';
import { AiTargetPicker } from './ai-target-picker';

function entry(partial: Partial<AiModelEntry>): AiModelEntry {
  const model = partial.model ?? 'm';
  return { model, mappings: [model], enabled: true, type: '', ...partial };
}

function resource(
  id: number,
  name: string,
  ai: Record<string, unknown>,
  overrides: Partial<Resource> = {},
): Resource {
  return {
    id,
    slug: `ai-${id}`,
    name,
    kind: 'ai_model',
    enabled: true,
    stats: {},
    ai: {
      protocol: 'anthropic',
      endpoints: [],
      model: '',
      modelType: 'chat',
      auth: 'auto',
      hasKey: true,
      ...ai,
    },
    ...overrides,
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
    models: [
      entry({ model: 'tts-x', mappings: ['tts-x'], type: 'tts' }),
      entry({ model: 'chat-b', mappings: ['chat-b'], type: 'chat' }),
    ],
  }),
  resource(
    63,
    '停用资源',
    { models: [entry({ model: 'chat-d', mappings: ['chat-d'], type: 'chat' })] },
    { enabled: false },
  ),
  resource(64, '缺 Key', {
    auth: 'auto',
    hasKey: false,
    models: [entry({ model: 'chat-k', mappings: ['chat-k'], type: 'chat' })],
  }),
  resource(65, '重复行', {
    models: [
      entry({ model: 'dup', mappings: ['dup'], type: 'chat' }),
      entry({ model: 'dup', mappings: ['dup-two'], type: 'chat' }),
    ],
  }),
  resource(66, '停用行', {
    models: [entry({ model: 'off', mappings: ['off'], type: 'chat', enabled: false })],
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

function renderPicker(
  options: {
    targets?: AiTargetForm[];
    resources?: Resource[];
    resourcesState?: { loading: boolean; error: boolean; retry: () => void };
  } = {},
) {
  const onAdd = vi.fn();
  const onOpenChange = vi.fn();
  const view = render(
    <AiTargetPicker
      open
      onOpenChange={onOpenChange}
      targets={options.targets ?? []}
      resources={options.resources ?? resources}
      resourcesState={options.resourcesState}
      onAdd={onAdd}
    />,
  );
  return { onAdd, onOpenChange, view };
}

describe('AiTargetPicker 候选与禁用原因', () => {
  it('候选按对外名展开：一个模型行 mappings=2 出两行相邻，行结构符合 02', () => {
    renderPicker();
    const dialog = screen.getByTestId('ai-target-picker');
    expect(within(dialog).getByText('添加目标')).not.toBeNull();
    expect(within(dialog).getByText('按对外名选择；一个聚合可包含多类型。')).not.toBeNull();
    const group = within(dialog).getByTestId('ai-picker-group-61');
    expect(group.textContent).toContain('模型甲');
    const chatRow = within(group).getByTestId('ai-target-option-61-chat-a-chat-chat-a');
    const familyRow = within(group).getByTestId('ai-target-option-61-chat-a-chat-family-chat');
    // 相邻：同一模型行的两个对外名依次展开。
    const options = [...group.querySelectorAll('input[type="checkbox"]')];
    expect(options.indexOf(chatRow)).toBeGreaterThanOrEqual(0);
    expect(options.indexOf(familyRow)).toBe(options.indexOf(chatRow) + 1);
    // 主标题是对外名；对外名 = 上游名时不显示副标题。
    expect(chatRow).toHaveAccessibleName('添加 模型甲 chat-a 对话');
    expect(within(chatRow.closest('label') as HTMLElement).getByText('chat-a')).not.toBeNull();
    // 对外名 ≠ 上游名时副标题显示上游模型名。
    const familyLabel = familyRow.closest('label') as HTMLElement;
    expect(familyRow).toHaveAccessibleName('添加 模型甲 family-chat 对话');
    expect(within(familyLabel).getByText('chat-a')).not.toBeNull();
    // 一行一个对外名：不再展示整行 mappings 清单。
    expect(familyLabel.textContent).not.toContain('、');
  });

  it('已添加按四元组禁用：同模型行另一对外名仍可选', () => {
    renderPicker({ targets: [target()] });
    const dialog = screen.getByTestId('ai-target-picker');
    const added = within(dialog).getByTestId('ai-target-option-61-chat-a-chat-chat-a');
    expect(added).toBeDisabled();
    expect(dialog.textContent).toContain('已添加');
    const sibling = within(dialog).getByTestId('ai-target-option-61-chat-a-chat-family-chat');
    expect(sibling).toBeEnabled();
    expect(sibling.closest('label')?.textContent).not.toContain('已添加');
  });
});

describe('AiTargetPicker 禁用原因', () => {
  it('无法唯一定位/资源停用/无密钥/模型行停用均禁用并给原因', () => {
    renderPicker();
    const dialog = screen.getByTestId('ai-target-picker');
    expect(within(dialog).getByTestId('ai-target-option-65-dup-chat-dup-row0')).toBeDisabled();
    expect(within(dialog).getByTestId('ai-target-option-65-dup-chat-dup-two-row1')).toBeDisabled();
    expect(dialog.textContent).toContain('无法唯一定位');
    expect(within(dialog).getByTestId('ai-target-option-63-chat-d-chat-chat-d')).toBeDisabled();
    expect(dialog.textContent).toContain('资源停用');
    expect(within(dialog).getByTestId('ai-target-option-64-chat-k-chat-chat-k')).toBeDisabled();
    expect(dialog.textContent).toContain('无可用密钥');
    expect(within(dialog).getByTestId('ai-target-option-66-off-chat-off')).toBeDisabled();
    expect(dialog.textContent).toContain('模型行停用');
    expect(within(dialog).getByTestId('ai-target-option-62-chat-b-chat-chat-b')).toBeEnabled();
  });
});

describe('AiTargetPicker 添加回传与取消', () => {
  it('选择多个后底部显示数量，添加回传带 mapping 与默认优先级/权重', () => {
    const { onAdd } = renderPicker();
    const dialog = screen.getByTestId('ai-target-picker');
    expect(within(dialog).getByRole('button', { name: '添加 0 个目标' })).toBeDisabled();
    fireEvent.click(within(dialog).getByTestId('ai-target-option-61-chat-a-chat-chat-a'));
    fireEvent.click(within(dialog).getByTestId('ai-target-option-62-tts-x-tts-tts-x'));
    expect(within(dialog).getByText('已选 2 个')).not.toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: '添加 2 个目标' }));
    expect(onAdd).toHaveBeenCalledWith([
      {
        resourceId: 61,
        model: 'chat-a',
        type: 'chat',
        mapping: 'chat-a',
        priority: '10',
        weight: '10',
      },
      {
        resourceId: 62,
        model: 'tts-x',
        type: 'tts',
        mapping: 'tts-x',
        priority: '10',
        weight: '10',
      },
    ]);
  });

  it('取消不调用添加', () => {
    const { onAdd, onOpenChange } = renderPicker();
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onAdd).not.toHaveBeenCalled();
  });
});

describe('AiTargetPicker 筛选与搜索', () => {
  it('类型 chips 过滤候选，390 可横滚', () => {
    renderPicker();
    const chips = screen.getByRole('group', { name: '类型筛选' });
    expect(chips.className).toContain('overflow-x-auto');
    fireEvent.click(screen.getByTestId('ai-picker-type-embedding'));
    expect(screen.getByTestId('ai-target-option-61-emb-a-embedding-emb-a')).not.toBeNull();
    expect(screen.queryByTestId('ai-target-option-61-chat-a-chat-chat-a')).toBeNull();
    fireEvent.click(screen.getByTestId('ai-picker-type-all'));
    expect(screen.getByTestId('ai-target-option-61-chat-a-chat-chat-a')).not.toBeNull();
  });

  it('搜对外名只命中该行，搜上游模型命中该行全部对外名，搜资源名命中全部', () => {
    renderPicker();
    const search = screen.getByLabelText('搜索对外名');
    // 搜一个对外名：只命中它自己。
    fireEvent.change(search, { target: { value: 'family-chat' } });
    expect(screen.getByTestId('ai-target-option-61-chat-a-chat-family-chat')).not.toBeNull();
    expect(screen.queryByTestId('ai-target-option-61-chat-a-chat-chat-a')).toBeNull();
    // 搜上游模型名：命中该行的全部对外名。
    fireEvent.change(search, { target: { value: 'chat-a' } });
    expect(screen.getByTestId('ai-target-option-61-chat-a-chat-chat-a')).not.toBeNull();
    expect(screen.getByTestId('ai-target-option-61-chat-a-chat-family-chat')).not.toBeNull();
    expect(screen.queryByTestId('ai-target-option-62-chat-b-chat-chat-b')).toBeNull();
    // 搜资源名：命中该资源的全部候选。
    fireEvent.change(search, { target: { value: '模型乙' } });
    expect(screen.getByTestId('ai-target-option-62-tts-x-tts-tts-x')).not.toBeNull();
    expect(screen.getByTestId('ai-target-option-62-chat-b-chat-chat-b')).not.toBeNull();
    expect(screen.queryByTestId('ai-target-option-61-emb-a-embedding-emb-a')).toBeNull();
    // 无结果给清屏入口。
    fireEvent.change(search, { target: { value: '不存在' } });
    expect(screen.getByText('没有匹配的对外名。')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }));
    expect(screen.getByTestId('ai-target-option-61-chat-a-chat-chat-a')).not.toBeNull();
  });
});

describe('AiTargetPicker 四态', () => {
  it('无 AI 模型资源时给空态与资源页链接，不显示候选', () => {
    renderPicker({ resources: [resource(70, '非 AI', {}, { kind: 'raw' })] });
    expect(screen.getByText('还没有 AI 模型资源。')).not.toBeNull();
    expect(screen.getByRole('link', { name: '资源页' })).toHaveAttribute('href', '#/resources');
  });

  it('加载中显示骨架', () => {
    renderPicker({
      resourcesState: { loading: true, error: false, retry: vi.fn() },
    });
    expect(screen.getByText('正在加载模型资源')).not.toBeNull();
    expect(screen.queryByRole('group', { name: '类型筛选' })).toBeNull();
  });

  it('加载失败显示错误与重试', () => {
    const retry = vi.fn();
    renderPicker({ resourcesState: { loading: false, error: true, retry } });
    expect(screen.getByText('模型资源加载失败')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(retry).toHaveBeenCalledTimes(1);
  });
});
