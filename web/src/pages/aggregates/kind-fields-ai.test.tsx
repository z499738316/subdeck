import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Aggregate, AiModelEntry, Resource } from '@/pages/aggregates/aggregate-types';
import {
  createAggregateForm,
  type AggregateFormState,
  type AggregateResourcesState,
} from './aggregate-model';
import { AiFields } from './kind-fields-ai';
import type { AiTargetForm } from './ai-aggregate-model';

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

function entry(partial: Partial<AiModelEntry>): AiModelEntry {
  const model = partial.model ?? 'm';
  return { model, mappings: [model], enabled: true, type: '', ...partial };
}

function ai(partial: Record<string, unknown>): Resource['ai'] {
  return {
    protocol: 'anthropic',
    endpoints: [{ name: 'Anthropic', type: 'anthropic', path: '/v1/messages', method: 'POST' }],
    baseUrl: 'https://api.example.com',
    model: 'm',
    modelType: 'chat',
    capabilities: ['text'],
    typeConfig: {},
    limits: {},
    auth: 'auto',
    allowPrivate: false,
    thinkingPolicy: 'auto',
    hasKey: true,
    budget: {},
    pricing: {},
    ...partial,
  } as unknown as Resource['ai'];
}

function resource(id: number, name: string, overrides: Partial<Resource> = {}): Resource {
  return {
    id,
    slug: `ai-${id}`,
    name,
    kind: 'ai_model',
    ruleType: '',
    behavior: 'classical',
    format: 'text',
    interval: 0,
    description: '',
    sourceUrl: '',
    sourceAutoUpdate: false,
    sourceInterval: 0,
    sourceSyncedAt: '',
    sourceCheckedAt: '',
    sourceError: '',
    ai: ai({}),
    tvbox: null,
    enabled: true,
    revision: 1,
    createdAt: '',
    updatedAt: '',
    stats: {},
    ...overrides,
  } as Resource;
}

const multi = resource(61, '模型甲', {
  ai: ai({
    modelType: 'chat',
    models: [
      entry({ model: 'chat-a', mappings: ['chat-a', 'family-chat'], type: 'chat' }),
      entry({ model: 'emb-a', mappings: ['emb-a'], type: 'embedding' }),
    ],
  }),
});
const chatOnly = resource(62, '模型乙', {
  ai: ai({
    modelType: 'chat',
    models: [
      entry({ model: 'chat-b', mappings: ['chat-b'], type: 'chat' }),
      entry({ model: 'tts-x', mappings: ['tts-x'], type: 'tts' }),
    ],
  }),
});
const disabledResource = resource(63, '停用资源', {
  enabled: false,
  ai: ai({ models: [entry({ model: 'chat-d', mappings: ['chat-d'], type: 'chat' })] }),
});
const noKey = resource(64, '缺 Key', {
  ai: ai({
    model: 'chat-k',
    hasKey: false,
    models: [entry({ model: 'chat-k', mappings: ['chat-k'], type: 'chat' })],
  }),
});
const ambiguous = resource(65, '重复行', {
  ai: ai({
    models: [
      entry({ model: 'dup', mappings: ['dup'], type: 'chat' }),
      entry({ model: 'dup', mappings: ['dup-two'], type: 'chat' }),
    ],
  }),
});
const offRow = resource(66, '停用行', {
  ai: ai({ models: [entry({ model: 'off', mappings: ['off'], type: 'chat', enabled: false })] }),
});

const allResources = [multi, chatOnly, disabledResource, noKey, ambiguous, offRow];

function target(overrides: Partial<AiTargetForm> = {}): AiTargetForm {
  return {
    resourceId: 61,
    model: 'chat-a',
    type: 'chat',
    mapping: 'chat-a',
    priority: '20',
    weight: '10',
    ...overrides,
  };
}

function formWith(overrides: Partial<AggregateFormState> = {}): AggregateFormState {
  return { ...createAggregateForm(null, 'ai'), name: '家庭 AI 聚合', ...overrides };
}

function renderFields(
  form: AggregateFormState,
  options: {
    resources?: Resource[];
    resourcesState?: AggregateResourcesState;
    errors?: string[];
    showErrors?: boolean;
    existing?: Aggregate | null;
  } = {},
) {
  const patch = vi.fn();
  const view = render(
    <AiFields
      form={form}
      patch={patch}
      existing={options.existing}
      resources={options.resources ?? allResources}
      resourcesState={options.resourcesState}
      errors={options.errors}
      showErrors={options.showErrors}
    />,
    { wrapper },
  );
  return { patch, view };
}

function legacyAggregate(): Aggregate {
  return {
    id: 90,
    slug: 'legacy-ai',
    name: '旧聚合',
    kind: 'ai',
    config: {
      modelIds: [61, 62],
      strategy: 'weighted',
      failover: false,
      modelWeights: { 61: 50 },
      scene: 'chat',
    },
    enabled: true,
    publicPath: '/ai/legacy-ai',
    stats: {},
  } as unknown as Aggregate;
}

describe('AI 编辑器基础分区', () => {
  it('名称/模式按顺序出现，模式默认主备并给出 hint；没有默认筛选字段', () => {
    renderFields(formWith());
    expect(screen.getByLabelText(/^名称/)).toHaveValue('家庭 AI 聚合');
    const modes = screen.getByRole('radiogroup', { name: '模式' });
    expect(modes.textContent).toContain('主备');
    expect(modes.textContent).toContain('常规');
    expect(screen.getByTestId('ai-mode-primary_backup')).toBeChecked();
    expect(screen.getByText('忽略客户端模型名。按顺序第一为主，失败依次切换。')).not.toBeNull();
    expect(screen.queryByTestId('ai-default-filter')).toBeNull();
    expect(screen.queryByText('仅影响编辑时默认显示')).toBeNull();
    expect(screen.queryByText('默认筛选')).toBeNull();
    const headings = screen.getAllByRole('heading').map((node) => node.textContent);
    expect(headings.indexOf('基础')).toBeLessThan(headings.indexOf('目标'));
    expect(headings.indexOf('目标')).toBeLessThan(headings.indexOf('访问密钥'));
    expect(headings.indexOf('访问密钥')).toBeLessThan(headings.indexOf('预算'));
    expect(headings.indexOf('预算')).toBeLessThan(headings.indexOf('发布到公开链接'));
  });

  it('切换模式只修改 aiMode，不重排或清零目标', () => {
    const form = formWith({ aiTargets: [target()] });
    const { patch } = renderFields(form);
    fireEvent.click(screen.getByTestId('ai-mode-regular'));
    expect(patch).toHaveBeenCalledWith({ aiMode: 'regular' });
  });

  it('主备过滤优先级/权重陈旧错误，不出现无提示阻断；常规仍展示', () => {
    const errors = ['优先级需为 1–100 的整数', '权重需为 1–100 的整数'];
    renderFields(formWith({ aiTargets: [target({ priority: '0', weight: '200' })] }), {
      errors,
      showErrors: true,
    });
    expect(screen.queryByText('请修正以下问题')).toBeNull();
    expect(screen.queryByText('优先级需为 1–100 的整数')).toBeNull();
    renderFields(
      formWith({ aiMode: 'regular', aiTargets: [target({ priority: '0', weight: '200' })] }),
      { errors, showErrors: true },
    );
    expect(screen.getByText('请修正以下问题')).not.toBeNull();
    expect(screen.getAllByText('优先级需为 1–100 的整数').length).toBeGreaterThan(0);
  });
});

describe('AI 编辑器：主备字段与模式切换', () => {
  it('主备隐藏优先级与权重但保留值；常规显示并可编辑', () => {
    const targets = [target({ priority: '35', weight: '70' })];
    renderFields(formWith({ aiTargets: targets }));
    expect(screen.queryByTestId('ai-priority-chat-a-61-chat-a-chat-chat-a')).toBeNull();
    expect(screen.queryByTestId('ai-weight-chat-a-61-chat-a-chat-chat-a')).toBeNull();
    expect(screen.getByTestId('ai-target-row-ordered-61-chat-a-chat-chat-a')).not.toBeNull();
    renderFields(formWith({ aiTargets: targets, aiMode: 'regular' }));
    expect(screen.getByTestId('ai-priority-chat-a-61-chat-a-chat-chat-a')).toHaveValue('35');
    expect(screen.getByTestId('ai-weight-chat-a-61-chat-a-chat-chat-a')).toHaveValue('70');
  });

  it('模式切换视图跟随并播报，搜索与未保存值保留', () => {
    const { view, patch } = renderFields(formWith({ aiTargets: [target()] }));
    expect(screen.getByTestId('ai-target-list').dataset.view).toBe('ordered');
    expect(screen.getByTestId('ai-announcer').textContent).toBe('');
    const next = formWith({
      aiTargets: [target({ priority: '35', weight: '70' })],
      aiMode: 'regular',
    });
    view.rerender(
      <AiFields
        form={next}
        patch={patch}
        resources={allResources}
        errors={[]}
        showErrors={false}
      />,
    );
    expect(screen.getByTestId('ai-target-list').dataset.view).toBe('grouped');
    expect(screen.getByTestId('ai-announcer').textContent).toContain(
      '已切换为常规模式，目标按对外名分组',
    );
    expect(screen.getByTestId('ai-priority-chat-a-61-chat-a-chat-chat-a')).toHaveValue('35');
    const back = formWith({ aiTargets: [target({ priority: '35', weight: '70' })] });
    view.rerender(
      <AiFields
        form={back}
        patch={patch}
        resources={allResources}
        errors={[]}
        showErrors={false}
      />,
    );
    expect(screen.getByTestId('ai-target-list').dataset.view).toBe('ordered');
    expect(screen.getByTestId('ai-announcer').textContent).toContain(
      '已切换为主备模式，目标按顺序排列',
    );
    expect(screen.queryByTestId('ai-priority-chat-a-61-chat-a-chat-chat-a')).toBeNull();
  });
});

describe('AI 目标工作台：按对外名分组（常规）', () => {
  it('组顺序等于 targets 首次出现，每个目标只入自己的对外名组', () => {
    const form = formWith({
      aiMode: 'regular',
      aiTargets: [
        target(),
        target({ model: 'emb-a', type: 'embedding', mapping: 'emb-a', priority: '10' }),
        target({
          resourceId: 62,
          model: 'chat-b',
          mapping: 'chat-b',
          priority: '10',
          weight: '20',
        }),
      ],
    });
    renderFields(form);
    const groups = [...document.querySelectorAll<HTMLElement>('[data-testid^="ai-target-group-"]')];
    expect(groups.map((group) => group.dataset.testid)).toEqual([
      'ai-target-group-chat-a',
      'ai-target-group-emb-a',
      'ai-target-group-chat-b',
    ]);
    const chatGroup = screen.getByTestId('ai-target-group-chat-a');
    expect(within(chatGroup).getByTestId('ai-priority-chat-a-61-chat-a-chat-chat-a')).toHaveValue(
      '20',
    );
  });

  it('权重只写入当前行，失焦无同步播报', () => {
    const form = formWith({
      aiMode: 'regular',
      aiTargets: [
        target(),
        target({ model: 'emb-a', type: 'embedding', mapping: 'emb-a', priority: '10' }),
      ],
    });
    const { patch } = renderFields(form);
    const weight = screen.getByTestId('ai-weight-chat-a-61-chat-a-chat-chat-a');
    fireEvent.change(weight, { target: { value: '40' } });
    const call = patch.mock.calls.find(([next]) => Array.isArray(next.aiTargets));
    expect(call?.[0].aiTargets[0].weight).toBe('40');
    fireEvent.blur(weight);
    expect(screen.getByTestId('ai-announcer').textContent).not.toContain('已同步目标');
  });
});

describe('AI 目标工作台：全部类型与搜索', () => {
  it('目标池覆盖全部类型：混合类型目标都显示，没有默认筛选切换', () => {
    const form = formWith({
      aiMode: 'regular',
      aiTargets: [
        target(),
        target({ model: 'emb-a', type: 'embedding', mapping: 'emb-a', priority: '10' }),
        target({ resourceId: 62, model: 'chat-b', mapping: 'chat-b', priority: '10' }),
      ],
    });
    renderFields(form);
    expect(screen.getByTestId('ai-target-group-emb-a')).not.toBeNull();
    expect(screen.getByTestId('ai-target-group-chat-a')).not.toBeNull();
    expect(screen.getByText('3 / 3')).not.toBeNull();
    expect(screen.queryByRole('button', { name: '显示全部' })).toBeNull();
    expect(screen.queryByRole('button', { name: '按默认筛选' })).toBeNull();
  });

  it('搜索按对外名/资源/上游模型过滤；无结果显示清除搜索', () => {
    renderFields(
      formWith({
        aiMode: 'regular',
        aiTargets: [target(), target({ model: 'emb-a', type: 'embedding', mapping: 'emb-a' })],
      }),
    );
    const search = screen.getByTestId('ai-target-search');
    fireEvent.change(search, { target: { value: 'emb' } });
    expect(screen.queryByTestId('ai-target-group-chat-a')).toBeNull();
    expect(screen.getByTestId('ai-target-group-emb-a')).not.toBeNull();
    fireEvent.change(search, { target: { value: '不存在' } });
    expect(screen.getByTestId('ai-targets-empty').textContent).toContain('没有匹配的目标。');
    fireEvent.click(screen.getByRole('button', { name: '清除搜索' }));
    expect(screen.getByTestId('ai-target-group-chat-a')).not.toBeNull();
  });

  it('空目标显示空态且不放第二个添加按钮', () => {
    renderFields(formWith());
    expect(screen.getByTestId('ai-targets-empty').textContent).toContain('还没有目标。');
    expect(
      within(screen.getByTestId('ai-target-section')).getAllByRole('button', { name: '添加目标' }),
    ).toHaveLength(1);
  });
});

describe('AI 目标工作台：按顺序视图（主备）', () => {
  const orderedForm = formWith({
    aiTargets: [
      target(),
      target({ model: 'emb-a', type: 'embedding', mapping: 'emb-a', priority: '10' }),
      target({ resourceId: 62, model: 'chat-b', mapping: 'chat-b', priority: '10' }),
    ],
  });

  it('主备默认即按顺序，行以对外名为主标题，顺序号与列表说明沿用', () => {
    renderFields(orderedForm);
    expect(screen.getByTestId('ai-target-list').dataset.view).toBe('ordered');
    expect(screen.getByTestId('ai-target-mode-note').textContent).toBe(
      '按顺序：从上到下尝试，首个可用为主。',
    );
    const row = screen.getByTestId('ai-target-row-ordered-61-chat-a-chat-chat-a');
    expect(row.textContent).toContain('chat-a');
    expect(row.textContent).toContain('1');
    expect(screen.queryByText(/对外名（仅参考）/)).toBeNull();
  });

  it('上移/下移修改 targets 顺序并播报，首末禁用', () => {
    const { patch } = renderFields(orderedForm);
    expect(screen.getByTestId('ai-target-up-ordered-61-chat-a-chat-chat-a')).toBeDisabled();
    fireEvent.click(screen.getByTestId('ai-target-down-ordered-61-chat-a-chat-chat-a'));
    const call = patch.mock.calls.find(([next]) => Array.isArray(next.aiTargets));
    expect(call?.[0].aiTargets[0].model).toBe('emb-a');
    expect(screen.getByTestId('ai-announcer').textContent).toContain('已下移，当前第 2 个');
  });
});

describe('AI 目标工作台：主备移除与焦点', () => {
  const orderedForm = formWith({
    aiTargets: [
      target(),
      target({ model: 'emb-a', type: 'embedding', mapping: 'emb-a', priority: '10' }),
      target({ resourceId: 62, model: 'chat-b', mapping: 'chat-b', priority: '10' }),
    ],
  });

  it('移除后焦点落到下一行移除按钮并播报剩余数量', () => {
    const { patch } = renderFields(orderedForm);
    fireEvent.click(screen.getByTestId('ai-target-remove-ordered-61-chat-a-chat-chat-a'));
    const call = patch.mock.calls.find(([next]) => Array.isArray(next.aiTargets));
    expect(call?.[0].aiTargets).toHaveLength(2);
    expect(screen.getByTestId('ai-announcer').textContent).toContain('已移除目标，剩 2 个');
    expect(document.activeElement).toBe(
      screen.getByTestId('ai-target-remove-ordered-61-emb-a-embedding-emb-a'),
    );
  });

  it('移除最后一个目标后焦点回到添加目标', () => {
    renderFields(formWith({ aiTargets: [target()] }));
    fireEvent.click(screen.getByTestId('ai-target-remove-ordered-61-chat-a-chat-chat-a'));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '添加目标' }));
  });
});

describe('AI 目标工作台：失效目标', () => {
  it('失效目标置顶需要处理组，Alert 引导恢复或移除后重新添加', () => {
    const form = formWith({
      aiMode: 'regular',
      aiTargets: [
        target({ resourceId: 999 }),
        target({ resourceId: 62, model: 'chat-b', mapping: 'chat-b' }),
      ],
    });
    const { patch } = renderFields(form);
    const invalidGroup = screen.getByTestId('ai-target-invalid-group');
    expect(within(invalidGroup).getByText('需要处理')).not.toBeNull();
    expect(within(invalidGroup).getAllByText('目标已失效').length).toBeGreaterThan(0);
    expect(within(invalidGroup).getByText('资源已删除或不是 AI 模型')).not.toBeNull();
    expect(
      within(invalidGroup).getByTestId('ai-priority-needs-action-999-chat-a-chat-chat-a'),
    ).toBeDisabled();
    expect(screen.getByText('有 1 个目标需要处理')).not.toBeNull();
    expect(screen.getByText('在资源里恢复对外名，或移除后重新添加。')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '移除全部失效目标' }));
    const call = patch.mock.calls.find(([next]) => Array.isArray(next.aiTargets));
    expect(call?.[0].aiTargets).toHaveLength(1);
    expect(call?.[0].aiTargets[0].resourceId).toBe(62);
  });

  it('缺少对外名与对外名失配标记失效并显示原因', () => {
    renderFields(
      formWith({
        aiMode: 'regular',
        aiTargets: [target({ mapping: '' }), target({ mapping: 'gone-name' })],
      }),
    );
    const invalidGroup = screen.getByTestId('ai-target-invalid-group');
    expect(within(invalidGroup).getByText('缺少对外名')).not.toBeNull();
    expect(within(invalidGroup).getByText('对外名不存在于该模型行')).not.toBeNull();
    expect(screen.getByText('有 2 个目标需要处理')).not.toBeNull();
  });

  it('无法唯一定位标记失效', () => {
    renderFields(
      formWith({
        aiMode: 'regular',
        aiTargets: [target({ resourceId: 65, model: 'dup', mapping: 'dup' })],
      }),
    );
    expect(screen.getByTestId('ai-target-invalid-group').textContent).toContain('无法唯一定位');
  });
});

describe('AI 目标工作台：资源加载状态', () => {
  it('资源加载中显示骨架并禁用添加', () => {
    renderFields(formWith({ aiTargets: [target({ resourceId: 999 })] }), {
      resourcesState: { loading: true, error: false, retry: vi.fn() },
    });
    expect(screen.getAllByText('正在加载模型资源').length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: '添加目标' })).toBeDisabled();
    expect(screen.queryByTestId('ai-target-section')?.textContent).toContain('健康 —');
  });

  it('资源失败显示警告与重试，已有目标待校验，不伪造失效', () => {
    const retry = vi.fn();
    renderFields(formWith({ aiTargets: [target()] }), {
      resourcesState: { loading: false, error: true, retry },
    });
    expect(screen.getAllByText('模型资源未加载，无法校验目标。').length).toBeGreaterThan(0);
    expect(screen.queryByTestId('ai-target-invalid-group')).toBeNull();
    expect(screen.getAllByText('待校验').length).toBeGreaterThan(0);
    expect(screen.getByTestId('ai-target-section').textContent).toContain('对外名 —');
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(retry).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: '添加目标' })).toBeDisabled();
  });
});

describe('AI 目标选择器与添加流程', () => {
  it('按资源分组列出对外名候选，禁用原因可读，选择后回传带 mapping', () => {
    const { patch } = renderFields(formWith());
    fireEvent.click(screen.getByRole('button', { name: '添加目标' }));
    const dialog = screen.getByTestId('ai-target-picker');
    expect(within(dialog).getByText('按对外名选择；一个聚合可包含多类型。')).not.toBeNull();
    expect(within(dialog).getByTestId('ai-picker-group-61').textContent).toContain('模型甲');
    expect(within(dialog).getByTestId('ai-target-option-65-dup-chat-dup-row0')).toBeDisabled();
    expect(within(dialog).getByTestId('ai-target-option-63-chat-d-chat-chat-d')).toBeDisabled();
    expect(within(dialog).getByTestId('ai-target-option-64-chat-k-chat-chat-k')).toBeDisabled();
    expect(within(dialog).getByTestId('ai-target-option-66-off-chat-off')).toBeDisabled();
    fireEvent.click(within(dialog).getByTestId('ai-target-option-61-chat-a-chat-chat-a'));
    expect(within(dialog).getByText('已选 1 个')).not.toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: '添加 1 个目标' }));
    const call = patch.mock.calls.find(([next]) => Array.isArray(next.aiTargets));
    expect(call?.[0].aiTargets).toEqual([
      {
        resourceId: 61,
        model: 'chat-a',
        type: 'chat',
        mapping: 'chat-a',
        priority: '10',
        weight: '10',
      },
    ]);
    expect(screen.getByTestId('ai-announcer').textContent).toContain('已添加 1 个目标');
    expect(screen.queryByTestId('ai-target-picker')).toBeNull();
  });
});

describe('AI 编辑器密钥/预算/发布/旧配置', () => {
  it('访问密钥与预算分区存在，预算默认折叠并显示未启用', () => {
    renderFields(formWith());
    expect(screen.getByRole('heading', { name: '访问密钥' })).not.toBeNull();
    expect(screen.getByText('未启用')).not.toBeNull();
    const details = screen.getByText('展开预算设置').closest('details');
    expect(details).not.toBeNull();
    expect(details?.open).toBe(false);
  });

  it('发布开关写入 enabled，关闭后提示 404', () => {
    const { patch } = renderFields(formWith());
    expect(screen.getByText('关闭后链接返回 404。')).not.toBeNull();
    const toggle = screen.getByRole('switch', { name: '发布到公开链接' });
    expect(toggle).toBeChecked();
    fireEvent.click(toggle);
    expect(patch).toHaveBeenCalledWith({ enabled: false });
  });

  it('旧配置只读块仅在旧键存在时显示，含中文映射与零目标 warn', () => {
    const view = renderFields(formWith(), {});
    expect(screen.queryByTestId('ai-legacy-note')).toBeNull();
    view.view.unmount();
    const legacy = legacyAggregate();
    renderFields({ ...createAggregateForm(legacy), name: '旧聚合' }, { existing: legacy });
    const note = screen.getByTestId('ai-legacy-note');
    expect(note.textContent).toContain('旧版配置（只读）');
    expect(note.textContent).toContain('权重 → 常规');
    expect(note.textContent).toContain('2 个资源');
    expect(note.textContent).toContain('旧故障转移关闭已忽略；两种模式都带故障转移。');
    expect(note.textContent).not.toContain('默认筛选');
    expect(note.textContent).not.toContain('旧默认筛选');
    expect(note.textContent).not.toContain('场景');
    expect(note.textContent).not.toMatch(/#\d/);
    expect(note.textContent).toContain('旧配置未生成可用目标，请添加目标后保存。');
  });

  it('旧配置块在已有目标时不显示零目标 warn', () => {
    const legacy = legacyAggregate();
    renderFields(
      {
        ...createAggregateForm(legacy),
        name: '旧聚合',
        aiTargets: [target()],
      },
      { existing: legacy },
    );
    expect(screen.getByTestId('ai-legacy-note').textContent).not.toContain('旧配置未生成可用目标');
  });

  it('编辑态在基础分区显示固定公开地址', () => {
    const existing = { ...legacyAggregate(), publicPath: '/ai/legacy-ai' } as Aggregate;
    renderFields({ ...createAggregateForm(existing), name: '旧聚合' }, { existing });
    expect(screen.getByText('/ai/legacy-ai')).not.toBeNull();
    expect(screen.getByText(/创建后固定/)).not.toBeNull();
  });
});

describe('AI 编辑器错误汇总与焦点', () => {
  it('名称错误可点击并聚焦名称输入', () => {
    renderFields(formWith(), { errors: ['名称不能为空'], showErrors: true });
    const summary = screen.getByText('请修正以下问题').closest('[role="alert"]') as HTMLElement;
    fireEvent.click(within(summary).getByRole('button', { name: '名称不能为空' }));
    expect(document.activeElement).toBe(screen.getByLabelText(/^名称/));
  });

  it('至少一个目标错误自动聚焦并可点击定位添加目标', () => {
    renderFields(formWith(), { errors: ['请至少添加一个目标'], showErrors: true });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '添加目标' }));
    fireEvent.click(screen.getByRole('button', { name: '请至少添加一个目标' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '添加目标' }));
  });

  it('优先级/权重错误定位到对应输入', () => {
    const form = formWith({
      aiMode: 'regular',
      aiTargets: [target({ priority: '0', weight: '200' })],
    });
    renderFields(form, {
      errors: ['优先级需为 1–100 的整数', '权重需为 1–100 的整数'],
      showErrors: true,
    });
    const priority = screen.getByTestId('ai-priority-chat-a-61-chat-a-chat-chat-a');
    expect(priority).toHaveAttribute('aria-invalid', 'true');
    fireEvent.click(screen.getByRole('button', { name: '优先级需为 1–100 的整数' }));
    expect(document.activeElement).toBe(priority);
    const weight = screen.getByTestId('ai-weight-chat-a-61-chat-a-chat-chat-a');
    fireEvent.click(screen.getByRole('button', { name: '权重需为 1–100 的整数' }));
    expect(document.activeElement).toBe(weight);
  });

  it('失效目标错误定位到该行移除按钮', () => {
    renderFields(formWith({ aiMode: 'regular', aiTargets: [target({ resourceId: 999 })] }), {
      errors: ['目标 #1：资源已删除或不是 AI 模型，保存前请移除或修复'],
    });
    fireEvent.click(screen.getByRole('button', { name: /目标 #1：/ }));
    expect(document.activeElement).toBe(
      screen.getByTestId('ai-target-remove-needs-action-999-chat-a-chat-chat-a'),
    );
  });
});
