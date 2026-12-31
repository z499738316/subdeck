/**
 * 角色管理面板与回答反馈子视图单测（Phase 4 批 5，02-ui §3.1 / §3.5 / §4.1–4.3 / §5.1–5.4）：
 * 列表三态与计数、新建 / 编辑 / 删除、客户端校验、422 fieldErrors、409 分支与 CAS
 * 重新加载、停用确认文案、脏表单守卫、反馈筛选 / 空态 / 分页 / 纯文本渲染 / 查看差评联动。
 */
import { beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/utils';

vi.mock('@/lib/api/ai-workbench', () => ({
  aiWorkbenchApi: { capabilities: vi.fn(), feedbackList: vi.fn() },
  aiWorkbenchConfigApi: {
    roles: vi.fn(),
    roleCreate: vi.fn(),
    roleUpdate: vi.fn(),
    roleDelete: vi.fn(),
  },
}));

import { aiWorkbenchApi, aiWorkbenchConfigApi } from '@/lib/api/ai-workbench';
import { ApiError } from '@/lib/errors';
import { BUDGET_FIELDS, formatDateTimeShort } from '@/lib/ai-workbench-labels';
import type {
  AiWorkbenchCapabilityListResponse,
  AiWorkbenchFeedbackItem,
  AiWorkbenchFeedbackSummary,
  AiWorkbenchRoleItem,
} from '@/lib/contracts/generated';
import { RolesPanel } from './roles-panel';

const api = aiWorkbenchApi as unknown as Record<string, ReturnType<typeof vi.fn>>;
const configApi = aiWorkbenchConfigApi as unknown as Record<string, ReturnType<typeof vi.fn>>;

const NAME_HINT = '不能用纯数字编号；与内置角色形近或全半角不同的名称不做限制，请自行区分';
const TOOLS_NOTE =
  '取消勾选只影响本角色的策略；内置角色的预设工具可能在下次启动被补回，想彻底停用请到写能力开关停用';

type CapabilityItem = AiWorkbenchCapabilityListResponse['data'][number];

function role(overrides: Partial<AiWorkbenchRoleItem> = {}): AiWorkbenchRoleItem {
  return {
    id: 1,
    name: '通用助手',
    builtin: true,
    enabled: true,
    modelOverride: null,
    systemPrompt: '系统提示词',
    toolPolicy: [],
    budgetPolicy: {},
    revision: 1,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function builtinRoles(): AiWorkbenchRoleItem[] {
  return [
    role({ id: 1, name: '值班诊断员' }),
    role({ id: 2, name: '通用助手' }),
    role({ id: 3, name: '安全审计员' }),
  ];
}

function summary(overrides: Partial<AiWorkbenchFeedbackSummary> = {}): AiWorkbenchFeedbackSummary {
  return { totals: { up: 0, down: 0 }, byRole: [], byModel: [], ...overrides };
}

function page(
  data: AiWorkbenchFeedbackItem[] = [],
  nextCursor: number | null = null,
  feedbackSummary: AiWorkbenchFeedbackSummary = summary(),
): {
  data: AiWorkbenchFeedbackItem[];
  nextCursor: number | null;
  summary: AiWorkbenchFeedbackSummary;
} {
  return { data, nextCursor, summary: feedbackSummary };
}

function item(overrides: Partial<AiWorkbenchFeedbackItem> = {}): AiWorkbenchFeedbackItem {
  return {
    messageId: 1,
    conversationId: 12,
    conversationTitle: '订阅 403 排查',
    runId: 1,
    rating: 'down',
    reasons: ['inaccurate'],
    note: '',
    createdAt: Date.UTC(2026, 11, 30, 1, 12),
    questionExcerpt: '问题摘录',
    answerExcerpt: '回答摘录',
    agent: { id: 2, name: '通用助手' },
    model: 'gpt-test',
    ...overrides,
  };
}

function cap(overrides: Partial<CapabilityItem> = {}): CapabilityItem {
  return {
    toolName: 'search_knowledge',
    operationId: 'op',
    method: 'GET',
    path: '/x',
    description: '说明文字',
    descriptionOverride: null,
    risk: 'read',
    elevated: false,
    enabled: true,
    stale: false,
    source: 'tool',
    roleVisibility: [],
    updatedAt: 0,
    ...overrides,
  };
}

function clickSave(): void {
  fireEvent.click(screen.getByTestId('role-form-save'));
}

function fillRequired(name: string, prompt: string): void {
  fireEvent.change(screen.getByTestId('role-form-name'), { target: { value: name } });
  fireEvent.change(screen.getByTestId('role-form-prompt'), { target: { value: prompt } });
}

async function renderPanel(roles: AiWorkbenchRoleItem[] = builtinRoles()) {
  configApi.roles.mockResolvedValue({ data: { roles } });
  const view = renderWithProviders(<RolesPanel />);
  await screen.findByTestId('role-list');
  return view;
}

async function openCreate(): Promise<void> {
  fireEvent.click(screen.getByTestId('role-create'));
  await screen.findByTestId('role-dialog');
}

async function openFeedbackTab(): Promise<ReturnType<typeof userEvent.setup>> {
  const user = userEvent.setup();
  await user.click(screen.getByRole('tab', { name: '回答反馈' }));
  await screen.findByTestId('feedback-view');
  return user;
}

function feedbackFixtures(): {
  fbSummary: AiWorkbenchFeedbackSummary;
  first: AiWorkbenchFeedbackItem;
  second: AiWorkbenchFeedbackItem;
} {
  return {
    fbSummary: summary({
      totals: { up: 2, down: 1 },
      byRole: [
        { agentId: 1, agentName: '通用助手', up: 2, down: 1 },
        { agentId: null, agentName: '', up: 0, down: 0 },
        { agentId: 99, agentName: '旧角色', up: 0, down: 1 },
      ],
    }),
    first: item({
      messageId: 5,
      conversationId: 12,
      conversationTitle: '<b>订阅 403 排查</b>',
      rating: 'down',
      reasons: ['inaccurate', 'irrelevant'],
      note: '<script>alert(1)</script>\n第二行',
      agent: { id: 1, name: '通用助手' },
      model: 'gpt-x',
    }),
    second: item({
      messageId: 4,
      conversationId: 13,
      conversationTitle: '',
      rating: 'up',
      reasons: [],
      note: '',
      agent: { id: null, name: '' },
      model: '',
    }),
  };
}

async function openFeedbackWithItems(
  fbSummary: AiWorkbenchFeedbackSummary,
  items: AiWorkbenchFeedbackItem[],
): Promise<HTMLElement[]> {
  api.feedbackList.mockResolvedValue(page(items, null, fbSummary));
  await renderPanel();
  await openFeedbackTab();
  return screen.findAllByTestId('feedback-item');
}

beforeEach(() => {
  vi.clearAllMocks();
  configApi.roles.mockResolvedValue({ data: { roles: builtinRoles() } });
  api.feedbackList.mockResolvedValue(page());
  api.capabilities.mockResolvedValue({ data: [] });
  configApi.roleCreate.mockResolvedValue({ data: role({ id: 9, name: '新角色', builtin: false }) });
  configApi.roleUpdate.mockResolvedValue({ data: builtinRoles()[0] });
  configApi.roleDelete.mockResolvedValue(undefined);
});

it('加载骨架 3 行；成功后摘要 / 内置无删除 / 计数取 summary.byRole', async () => {
  let resolveRoles: (value: unknown) => void = () => {};
  configApi.roles.mockReturnValue(new Promise((resolve) => (resolveRoles = resolve)));
  api.feedbackList.mockResolvedValue(
    page(
      [],
      null,
      summary({
        totals: { up: 3, down: 1 },
        byRole: [{ agentId: 1, agentName: '值班诊断员', up: 3, down: 1 }],
      }),
    ),
  );
  const { container } = renderWithProviders(<RolesPanel />);
  expect(container.querySelectorAll('.sd-skeleton.h-14')).toHaveLength(3);
  expect(screen.getByTestId('role-create')).toBeEnabled();
  resolveRoles({
    data: {
      roles: [
        role({ id: 1, name: '值班诊断员', toolPolicy: ['a', 'b'] }),
        role({
          id: 4,
          name: '预算管家',
          builtin: false,
          modelOverride: 'gpt-x',
          toolPolicy: ['a'],
          budgetPolicy: { rounds: 10, durationSeconds: 300 },
        }),
      ],
    },
  });
  const rows = await screen.findAllByTestId('role-row');
  expect(rows).toHaveLength(2);
  expect(within(rows[0]).getByText('2 个工具 · 用全局模型 · 预算默认')).toBeInTheDocument();
  expect(within(rows[1]).getByText('1 个工具 · gpt-x · 轮次 10 · 时长 300 秒')).toBeInTheDocument();
  expect(within(rows[0]).queryByTestId('role-delete')).toBeNull();
  expect(within(rows[1]).getByTestId('role-delete')).toBeInTheDocument();
  expect(screen.queryByTestId('roles-custom-empty')).toBeNull();
  await waitFor(() => expect(within(rows[0]).getByLabelText('赞 3，踩 1')).toBeInTheDocument());
  expect(within(rows[1]).getByLabelText('赞 0，踩 0')).toBeInTheDocument();
});

it('仅内置角色时显示「还没有自定义角色」；列表为空显示角色列表为空', async () => {
  const view = await renderPanel();
  expect(screen.getByTestId('roles-custom-empty')).toHaveTextContent('还没有自定义角色');
  view.unmount();
  configApi.roles.mockResolvedValue({ data: { roles: [] } });
  renderWithProviders(<RolesPanel />);
  await waitFor(() => expect(screen.getByText('角色列表为空')).toBeInTheDocument());
});

it('读取失败显示 InlineError 并可重试；汇总失败计数显示 —', async () => {
  configApi.roles
    .mockRejectedValueOnce(new Error('boom'))
    .mockResolvedValue({ data: { roles: builtinRoles() } });
  api.feedbackList.mockRejectedValue(new Error('nope'));
  renderWithProviders(<RolesPanel />);
  const error = await screen.findByTestId('roles-error');
  expect(error).toHaveTextContent('角色列表读取失败');
  expect(screen.getByTestId('role-create')).toBeEnabled();
  fireEvent.click(within(error).getByRole('button', { name: '重试' }));
  await screen.findAllByTestId('role-row');
  expect(configApi.roles).toHaveBeenCalledTimes(2);
  expect(screen.getAllByLabelText('赞 —，踩 —').length).toBeGreaterThan(0);
});

it('新建：固定提示逐字、工具只列只读并按标注展示、筛选与提交体', async () => {
  api.capabilities.mockResolvedValue({
    data: [
      cap({ toolName: 'search_knowledge', description: '知识检索说明' }),
      cap({ toolName: 'get_config', description: '读取配置', enabled: false, stale: true }),
      cap({ toolName: 'write_thing', description: '写能力', risk: 'write' }),
    ],
  });
  await renderPanel();
  await openCreate();
  expect(
    screen.getByText('自定义角色不参与关键词自动匹配；在对话里说「用 角色名 视角」即可点名'),
  ).toBeInTheDocument();
  expect(screen.getByText(NAME_HINT)).toBeInTheDocument();
  expect(screen.getByText(TOOLS_NOTE)).toBeInTheDocument();
  await waitFor(() =>
    expect(screen.getByRole('checkbox', { name: 'search_knowledge' })).toBeInTheDocument(),
  );
  expect(screen.queryByRole('checkbox', { name: 'write_thing' })).toBeNull();
  const group = screen.getByRole('group', { name: '工具' });
  expect(within(group).getByText('未启用')).toBeInTheDocument();
  expect(within(group).getByText('需重新确认')).toBeInTheDocument();
  fireEvent.change(screen.getByTestId('role-form-tool-filter'), { target: { value: 'config' } });
  expect(screen.queryByRole('checkbox', { name: 'search_knowledge' })).toBeNull();
  fireEvent.click(screen.getByRole('checkbox', { name: 'get_config' }));
  fillRequired('预算助手', '你是预算助手');
  configApi.roleCreate.mockResolvedValue({
    data: role({ id: 9, name: '预算助手', builtin: false }),
  });
  clickSave();
  await waitFor(() => expect(configApi.roleCreate).toHaveBeenCalledTimes(1));
  expect(configApi.roleCreate.mock.calls[0][0]).toEqual({
    name: '预算助手',
    systemPrompt: '你是预算助手',
    modelOverride: null,
    toolPolicy: ['get_config'],
    enabled: true,
  });
  await waitFor(() => expect(screen.getByTestId('roles-status')).toHaveTextContent('角色保存成功'));
  expect(screen.queryByTestId('role-dialog')).toBeNull();
});

it('工具策略：不存在的能力名置顶未勾选 disabled 并标注不存在；内置角色名称只读', async () => {
  const custom = role({
    id: 4,
    name: '预算管家',
    builtin: false,
    toolPolicy: ['ghost_tool', 'get_config'],
  });
  api.capabilities.mockResolvedValue({
    data: [
      cap({ toolName: 'get_config', description: '读取配置' }),
      cap({ toolName: 'search_knowledge', description: '知识检索' }),
    ],
  });
  const view = await renderPanel([...builtinRoles(), custom]);
  fireEvent.click(screen.getByRole('button', { name: '编辑角色「预算管家」' }));
  await screen.findByTestId('role-dialog');
  await waitFor(() => expect(screen.getByRole('group', { name: '工具' })).toBeInTheDocument());
  const boxes = within(screen.getByRole('group', { name: '工具' })).getAllByRole('checkbox');
  expect(boxes.map((box) => box.getAttribute('aria-label'))).toEqual([
    'ghost_tool',
    'get_config',
    'search_knowledge',
  ]);
  expect(boxes[0]).toBeDisabled();
  expect(boxes[0]).not.toBeChecked();
  expect(screen.getByText('不存在')).toBeInTheDocument();
  expect(boxes[1]).toBeChecked();
  view.unmount();
  await renderPanel();
  fireEvent.click(screen.getByRole('button', { name: '编辑角色「通用助手」' }));
  await screen.findByTestId('role-dialog');
  expect(screen.getByText('内置角色不能改名')).toBeInTheDocument();
  expect(screen.getByText('修改后下一运行生效')).toBeInTheDocument();
  const nameInput = screen.getByTestId('role-form-name') as HTMLInputElement;
  expect(nameInput).toHaveAttribute('readonly');
  expect(nameInput.value).toBe('通用助手');
});

it('客户端零请求拦截：必填、纯数字名称、预算超范围', async () => {
  await renderPanel();
  await openCreate();
  clickSave();
  expect(screen.getByTestId('role-form-name-error')).toHaveTextContent('角色名称需为 2–64 个字符');
  expect(screen.getByTestId('role-form-prompt-error')).toHaveTextContent(
    '提示词长度需在 1–8000 个字符',
  );
  expect(configApi.roleCreate).not.toHaveBeenCalled();
  fillRequired('123', '提示词');
  fireEvent.change(screen.getByTestId('role-form-budget-rounds'), { target: { value: '51' } });
  clickSave();
  expect(screen.getByTestId('role-form-name-error')).toHaveTextContent('角色名称不能是纯数字编号');
  expect(screen.getByTestId('role-form-budgetPolicy-error')).toHaveTextContent(
    '预算参数超出允许范围',
  );
  expect(configApi.roleCreate).not.toHaveBeenCalled();
});

it('422 fieldErrors 逐字段显示；无 fieldErrors 显示顶部 alert', async () => {
  await renderPanel();
  await openCreate();
  fillRequired('预算助手', '提示词');
  configApi.roleCreate.mockRejectedValueOnce(
    new ApiError({
      status: 422,
      code: 'validation_failed',
      message: '请求参数校验未通过',
      fieldErrors: [
        { path: 'body.name', message: '角色名称不能包含密钥或令牌样式的内容' },
        { path: 'body.modelOverride', message: '模型名不能包含密钥或令牌样式的内容' },
        { path: 'body.toolPolicy', message: '工具策略只能包含只读工具' },
        { path: 'body.budgetPolicy.rounds', message: '预算参数超出允许范围' },
      ],
    }),
  );
  clickSave();
  await waitFor(() =>
    expect(screen.getByTestId('role-form-name-error')).toHaveTextContent(
      '角色名称不能包含密钥或令牌样式的内容',
    ),
  );
  expect(screen.getByTestId('role-form-model-error')).toHaveTextContent(
    '模型名不能包含密钥或令牌样式的内容',
  );
  expect(screen.getByTestId('role-form-toolPolicy-error')).toHaveTextContent(
    '工具策略只能包含只读工具',
  );
  expect(screen.getByTestId('role-form-budgetPolicy-error')).toHaveTextContent(
    '预算参数超出允许范围',
  );
  configApi.roleCreate.mockRejectedValueOnce(
    new ApiError({ status: 422, code: 'validation_failed', message: '至少提供一个修改字段' }),
  );
  clickSave();
  await waitFor(() =>
    expect(screen.getByTestId('role-form-alert')).toHaveTextContent('至少提供一个修改字段'),
  );
});

it('409 可见性残留显示在名称字段下且无重新加载；表单内容保留', async () => {
  await renderPanel();
  await openCreate();
  fillRequired('E名称', '提示词');
  configApi.roleCreate.mockRejectedValueOnce(
    new ApiError({
      status: 409,
      code: 'agent_visibility_residue',
      message: '该名称仍有能力可见性残留，请先在能力面板清理',
    }),
  );
  clickSave();
  await waitFor(() =>
    expect(screen.getByTestId('role-form-name-error')).toHaveTextContent(
      '该名称仍有能力可见性残留，请先在能力面板清理',
    ),
  );
  expect(screen.queryByTestId('role-conflict-reload')).toBeNull();
  expect(screen.getByTestId('role-dialog')).toBeInTheDocument();
  expect((screen.getByTestId('role-form-name') as HTMLInputElement).value).toBe('E名称');
});

it('409 名称重复与最后启用角色分别显示在名称 / 启用字段下', async () => {
  const custom = role({ id: 4, name: '预算管家', builtin: false });
  await renderPanel([...builtinRoles(), custom]);
  fireEvent.click(screen.getByRole('button', { name: '编辑角色「预算管家」' }));
  await screen.findByTestId('role-dialog');
  fireEvent.change(screen.getByTestId('role-form-name'), { target: { value: '新名字' } });
  configApi.roleUpdate.mockRejectedValueOnce(
    new ApiError({ status: 409, code: 'agent_name_conflict', message: '角色名称已被使用' }),
  );
  clickSave();
  await waitFor(() =>
    expect(screen.getByTestId('role-form-name-error')).toHaveTextContent('角色名称已被使用'),
  );
  fireEvent.click(screen.getByTestId('role-form-enabled'));
  configApi.roleUpdate.mockRejectedValueOnce(
    new ApiError({ status: 409, code: 'agent_last_enabled', message: '至少保留一个启用的角色' }),
  );
  clickSave();
  await waitFor(() =>
    expect(screen.getByTestId('role-form-enabled-error')).toHaveTextContent(
      '至少保留一个启用的角色',
    ),
  );
});

it('409 revision_conflict：保留输入，重新加载更新 revision 基线后再保存', async () => {
  const custom = role({
    id: 4,
    name: '预算管家',
    builtin: false,
    revision: 2,
    systemPrompt: '旧提示词',
  });
  configApi.roles
    .mockResolvedValueOnce({ data: { roles: [...builtinRoles(), custom] } })
    .mockResolvedValueOnce({ data: { roles: [...builtinRoles(), { ...custom, revision: 7 }] } })
    .mockResolvedValue({ data: { roles: [...builtinRoles(), { ...custom, revision: 7 }] } });
  renderWithProviders(<RolesPanel />);
  await screen.findAllByTestId('role-row');
  fireEvent.click(screen.getByRole('button', { name: '编辑角色「预算管家」' }));
  await screen.findByTestId('role-dialog');
  fireEvent.change(screen.getByTestId('role-form-prompt'), { target: { value: '新提示词' } });
  configApi.roleUpdate.mockRejectedValueOnce(
    new ApiError({
      status: 409,
      code: 'revision_conflict',
      message: '角色在此期间被修改，请刷新后重试',
    }),
  );
  clickSave();
  await waitFor(() =>
    expect(screen.getByTestId('role-conflict')).toHaveTextContent(
      '角色在此期间被修改，请刷新后重试',
    ),
  );
  fireEvent.click(screen.getByTestId('role-conflict-reload'));
  await waitFor(() =>
    expect(screen.getByTestId('role-conflict-reloaded')).toHaveTextContent(
      '重新加载完成，请核对后保存',
    ),
  );
  expect((screen.getByTestId('role-form-prompt') as HTMLTextAreaElement).value).toBe('新提示词');
  await waitFor(() => expect(screen.getByTestId('role-form-save')).toHaveFocus());
  configApi.roleUpdate.mockResolvedValueOnce({
    data: { ...custom, revision: 8, systemPrompt: '新提示词' },
  });
  clickSave();
  await waitFor(() => expect(configApi.roleUpdate).toHaveBeenCalledTimes(2));
  expect(configApi.roleUpdate.mock.calls[1][1]).toMatchObject({
    expectedRevision: 7,
    systemPrompt: '新提示词',
  });
  await waitFor(() => expect(screen.getByTestId('roles-status')).toHaveTextContent('角色保存成功'));
});

it('重新加载发现角色不存在：关闭弹窗并显示「角色不存在」', async () => {
  const custom = role({ id: 4, name: '预算管家', builtin: false, revision: 2 });
  configApi.roles
    .mockResolvedValueOnce({ data: { roles: [...builtinRoles(), custom] } })
    .mockResolvedValue({ data: { roles: builtinRoles() } });
  renderWithProviders(<RolesPanel />);
  await screen.findAllByTestId('role-row');
  fireEvent.click(screen.getByRole('button', { name: '编辑角色「预算管家」' }));
  await screen.findByTestId('role-dialog');
  fireEvent.change(screen.getByTestId('role-form-prompt'), { target: { value: '改' } });
  configApi.roleUpdate.mockRejectedValueOnce(
    new ApiError({
      status: 409,
      code: 'revision_conflict',
      message: '角色在此期间被修改，请刷新后重试',
    }),
  );
  clickSave();
  await screen.findByTestId('role-conflict-reload');
  fireEvent.click(screen.getByTestId('role-conflict-reload'));
  await waitFor(() => expect(screen.getByTestId('roles-status')).toHaveTextContent('角色不存在'));
  expect(screen.queryByTestId('role-dialog')).toBeNull();
});

it('更新无变化（2xx 且 revision 未变）显示「角色没有变化」', async () => {
  const custom = role({
    id: 4,
    name: '预算管家',
    builtin: false,
    revision: 2,
    systemPrompt: '旧提示词',
  });
  await renderPanel([...builtinRoles(), custom]);
  fireEvent.click(screen.getByRole('button', { name: '编辑角色「预算管家」' }));
  await screen.findByTestId('role-dialog');
  configApi.roleUpdate.mockResolvedValueOnce({ data: custom });
  clickSave();
  await waitFor(() => expect(configApi.roleUpdate).toHaveBeenCalledTimes(1));
  expect(configApi.roleUpdate.mock.calls[0][1]).toEqual({
    expectedRevision: 2,
    systemPrompt: '旧提示词',
  });
  await waitFor(() => expect(screen.getByTestId('roles-status')).toHaveTextContent('角色没有变化'));
  expect(screen.queryByTestId('role-dialog')).toBeNull();
});

it('保存 429 显示「保存太频繁，稍后再试」；404 关闭弹窗并显示「角色不存在」', async () => {
  const custom = role({ id: 4, name: '预算管家', builtin: false });
  await renderPanel([...builtinRoles(), custom]);
  fireEvent.click(screen.getByRole('button', { name: '编辑角色「预算管家」' }));
  await screen.findByTestId('role-dialog');
  fireEvent.change(screen.getByTestId('role-form-prompt'), { target: { value: '改' } });
  configApi.roleUpdate.mockRejectedValueOnce(
    new ApiError({ status: 429, code: 'rate_limited', message: 'too many' }),
  );
  clickSave();
  await waitFor(() =>
    expect(screen.getByTestId('role-form-alert')).toHaveTextContent('保存太频繁，稍后再试'),
  );
  expect(screen.getByTestId('role-dialog')).toBeInTheDocument();
  configApi.roleUpdate.mockRejectedValueOnce(
    new ApiError({ status: 404, code: 'not_found', message: '角色不存在' }),
  );
  clickSave();
  await waitFor(() => expect(screen.getByTestId('roles-status')).toHaveTextContent('角色不存在'));
  expect(screen.queryByTestId('role-dialog')).toBeNull();
});

it('脏表单取消先弹「有未保存的修改」；继续编辑保留，放弃修改关闭', async () => {
  const custom = role({ id: 4, name: '预算管家', builtin: false });
  await renderPanel([...builtinRoles(), custom]);
  fireEvent.click(screen.getByRole('button', { name: '编辑角色「预算管家」' }));
  await screen.findByTestId('role-dialog');
  fireEvent.change(screen.getByTestId('role-form-prompt'), { target: { value: '改动' } });
  fireEvent.click(screen.getByRole('button', { name: '取消' }));
  await screen.findByText('有未保存的修改');
  expect(screen.getByTestId('role-dialog')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '继续编辑' }));
  await waitFor(() => expect(screen.queryByText('有未保存的修改')).toBeNull());
  expect((screen.getByTestId('role-form-prompt') as HTMLTextAreaElement).value).toBe('改动');
  fireEvent.click(screen.getByRole('button', { name: '取消' }));
  await screen.findByText('有未保存的修改');
  fireEvent.click(screen.getByRole('button', { name: '放弃修改' }));
  await waitFor(() => expect(screen.queryByTestId('role-dialog')).toBeNull());
});

it('编辑弹窗内停用值班诊断员：行内 warn 说明 + 确认框后再提交', async () => {
  await renderPanel();
  fireEvent.click(screen.getByRole('button', { name: '编辑角色「值班诊断员」' }));
  await screen.findByTestId('role-dialog');
  fireEvent.click(screen.getByTestId('role-form-enabled'));
  expect(
    screen.getByText('未指定角色的事件触发器会跳过该角色，改用通用助手；在途运行不受影响。'),
  ).toBeInTheDocument();
  clickSave();
  expect(configApi.roleUpdate).not.toHaveBeenCalled();
  await screen.findByText('停用「值班诊断员」？');
  configApi.roleUpdate.mockResolvedValueOnce({
    data: role({ id: 1, name: '值班诊断员', enabled: false, revision: 2 }),
  });
  fireEvent.click(screen.getByRole('button', { name: '停用' }));
  await waitFor(() => expect(configApi.roleUpdate).toHaveBeenCalledTimes(1));
  expect(configApi.roleUpdate.mock.calls[0][1]).toEqual({ expectedRevision: 1, enabled: false });
  await waitFor(() => expect(screen.getByTestId('roles-status')).toHaveTextContent('角色保存成功'));
});

it('停用值班诊断员 / 通用助手先确认，正文按角色拆分；取消零请求，确认后提交', async () => {
  await renderPanel();
  fireEvent.click(screen.getByLabelText('启用「值班诊断员」'));
  await screen.findByTestId('role-toggle-confirm');
  expect(screen.getByText('停用「值班诊断员」？')).toBeInTheDocument();
  expect(
    screen.getByText('未指定角色的事件触发器会跳过该角色，改用通用助手；在途运行不受影响。'),
  ).toBeInTheDocument();
  expect(configApi.roleUpdate).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '取消' }));
  await waitFor(() => expect(screen.queryByTestId('role-toggle-confirm')).toBeNull());
  expect(screen.getByLabelText('启用「值班诊断员」')).toHaveAttribute('aria-checked', 'true');
  fireEvent.click(screen.getByLabelText('启用「通用助手」'));
  await screen.findByTestId('role-toggle-confirm');
  expect(screen.getByText('停用「通用助手」？')).toBeInTheDocument();
  expect(screen.getByText('未指定角色的触发器将不再运行；在途运行不受影响。')).toBeInTheDocument();
  configApi.roleUpdate.mockResolvedValueOnce({
    data: role({ id: 2, name: '通用助手', enabled: false, revision: 2 }),
  });
  fireEvent.click(screen.getByTestId('role-confirm-accept'));
  await waitFor(() => expect(configApi.roleUpdate).toHaveBeenCalledTimes(1));
  expect(configApi.roleUpdate.mock.calls[0]).toEqual([2, { expectedRevision: 1, enabled: false }]);
  await waitFor(() =>
    expect(screen.getByLabelText('启用「通用助手」')).toHaveAttribute('aria-checked', 'false'),
  );
});

it('普通角色行内停用直接提交不弹确认', async () => {
  const custom = role({ id: 4, name: '预算管家', builtin: false });
  await renderPanel([...builtinRoles(), custom]);
  configApi.roleUpdate.mockResolvedValueOnce({ data: { ...custom, enabled: false, revision: 2 } });
  fireEvent.click(screen.getByLabelText('启用「预算管家」'));
  await waitFor(() => expect(configApi.roleUpdate).toHaveBeenCalledTimes(1));
  expect(screen.queryByTestId('role-toggle-confirm')).toBeNull();
  await waitFor(() =>
    expect(screen.getByLabelText('启用「预算管家」')).toHaveAttribute('aria-checked', 'false'),
  );
});

it('确认框内 409 agent_last_enabled 保持框；409 revision_conflict 提供重新加载', async () => {
  await renderPanel();
  fireEvent.click(screen.getByLabelText('启用「通用助手」'));
  await screen.findByTestId('role-toggle-confirm');
  configApi.roleUpdate.mockRejectedValueOnce(
    new ApiError({ status: 409, code: 'agent_last_enabled', message: '至少保留一个启用的角色' }),
  );
  fireEvent.click(screen.getByTestId('role-confirm-accept'));
  await waitFor(() =>
    expect(screen.getByTestId('role-confirm-error')).toHaveTextContent('至少保留一个启用的角色'),
  );
  expect(screen.getByTestId('role-toggle-confirm')).toBeInTheDocument();
  configApi.roleUpdate.mockRejectedValueOnce(
    new ApiError({
      status: 409,
      code: 'revision_conflict',
      message: '角色在此期间被修改，请刷新后重试',
    }),
  );
  fireEvent.click(screen.getByTestId('role-confirm-accept'));
  await waitFor(() => expect(screen.getByTestId('role-confirm-reload')).toBeInTheDocument());
  expect(screen.getByTestId('role-confirm-error')).toHaveTextContent(
    '角色在此期间被修改，请刷新后重试',
  );
  fireEvent.click(screen.getByTestId('role-confirm-reload'));
  await waitFor(() => expect(screen.queryByTestId('role-toggle-confirm')).toBeNull());
  expect(configApi.roles.mock.calls.length).toBeGreaterThanOrEqual(2);
});

it('删除自定义角色：确认框 → 409 agent_in_use 框内提示 → 204 显示角色删除成功', async () => {
  const custom = role({ id: 4, name: '预算管家', builtin: false });
  await renderPanel([...builtinRoles(), custom]);
  fireEvent.click(screen.getByRole('button', { name: '删除角色「预算管家」' }));
  await screen.findByTestId('role-delete-dialog');
  expect(screen.getByText('删除角色「预算管家」？')).toBeInTheDocument();
  expect(screen.getByText('删除后无法恢复；历史运行保留，但不再显示角色名。')).toBeInTheDocument();
  configApi.roleDelete.mockRejectedValueOnce(
    new ApiError({
      status: 409,
      code: 'agent_in_use',
      message: '有触发器正在使用该角色，请先修改触发器',
    }),
  );
  fireEvent.click(screen.getByTestId('role-confirm-accept'));
  await waitFor(() =>
    expect(screen.getByTestId('role-confirm-error')).toHaveTextContent(
      '有触发器正在使用该角色，请先修改触发器',
    ),
  );
  expect(screen.getByTestId('role-delete-dialog')).toBeInTheDocument();
  configApi.roles.mockResolvedValue({ data: { roles: builtinRoles() } });
  configApi.roleDelete.mockResolvedValueOnce(undefined);
  fireEvent.click(screen.getByTestId('role-confirm-accept'));
  await waitFor(() => expect(screen.getByTestId('roles-status')).toHaveTextContent('角色删除成功'));
  await waitFor(() => expect(screen.queryByTestId('role-delete-dialog')).toBeNull());
  expect(configApi.roleDelete).toHaveBeenCalledWith(4);
});

it('弱提示、计数与角色下拉：agentId 为 null 不入下拉，已删除角色带后缀', async () => {
  const { fbSummary, first, second } = feedbackFixtures();
  const items = await openFeedbackWithItems(fbSummary, [first, second]);
  expect(items).toHaveLength(2);
  expect(screen.getByTestId('feedback-redacted-hint')).toHaveTextContent(
    '摘录中的链接、地址与密钥样式替换为占位',
  );
  expect(screen.getByTestId('feedback-rating-all')).toHaveTextContent('全部 3');
  expect(screen.getByTestId('feedback-rating-up')).toHaveTextContent('赞 2');
  expect(screen.getByTestId('feedback-rating-down')).toHaveTextContent('踩 1');
  const select = screen.getByTestId('feedback-role-filter');
  expect(
    within(select)
      .getAllByRole('option')
      .map((opt) => opt.textContent),
  ).toEqual(['全部角色', '通用助手', '旧角色（已删除角色）']);
  expect(api.feedbackList).toHaveBeenCalledTimes(1);
});

it('反馈条目纯文本渲染：标题/备注结构字符不成元素、原因顿号、空快照兜底与打开对话链接', async () => {
  const { fbSummary, first, second } = feedbackFixtures();
  const items = await openFeedbackWithItems(fbSummary, [first, second]);
  expect(within(items[0]).getByText('对话 #12 · <b>订阅 403 排查</b>')).toBeInTheDocument();
  expect(items[0].querySelector('b')).toBeNull();
  expect(within(items[0]).getByText(formatDateTimeShort(first.createdAt))).toBeInTheDocument();
  expect(within(items[0]).getByTestId('feedback-reasons')).toHaveTextContent(
    '原因：不准确、答非所问',
  );
  expect(within(items[0]).getByTestId('feedback-note').textContent).toBe(
    '<script>alert(1)</script>\n第二行',
  );
  expect(items[0].querySelector('script')).toBeNull();
  expect(within(items[0]).getByText('通用助手')).toBeInTheDocument();
  expect(within(items[0]).getByText('gpt-x')).toBeInTheDocument();
  expect(within(items[1]).getByText('对话 #13')).toBeInTheDocument();
  expect(within(items[1]).getByText('未知角色')).toBeInTheDocument();
  expect(within(items[1]).getByText('—')).toBeInTheDocument();
  expect(within(items[0]).getByRole('link', { name: '打开对话' })).toHaveAttribute(
    'href',
    '#/ai?conversation=12',
  );
});

it('加载更多按游标追加；加载更多失败保留列表并显示行内重试', async () => {
  const first = item({ messageId: 10, conversationTitle: '第一页' });
  const second = item({ messageId: 5, conversationTitle: '第二页' });
  api.feedbackList.mockImplementation((query: Record<string, unknown>) =>
    Promise.resolve(query.cursor === 5 ? page([second], null) : page([first], 5)),
  );
  await renderPanel();
  await openFeedbackTab();
  await screen.findByText('对话 #12 · 第一页');
  api.feedbackList.mockImplementation((query: Record<string, unknown>) =>
    query.cursor === 5 ? Promise.reject(new Error('boom')) : Promise.resolve(page([first], 5)),
  );
  fireEvent.click(screen.getByTestId('feedback-load-more'));
  await screen.findByTestId('feedback-load-more-error');
  expect(screen.getByText('对话 #12 · 第一页')).toBeInTheDocument();
  expect(api.feedbackList).toHaveBeenCalledWith(expect.objectContaining({ cursor: 5, limit: 20 }));
  api.feedbackList.mockImplementation((query: Record<string, unknown>) =>
    Promise.resolve(query.cursor === 5 ? page([second], null) : page([first], 5)),
  );
  fireEvent.click(
    within(screen.getByTestId('feedback-load-more-error')).getByRole('button', { name: '重试' }),
  );
  await screen.findByText('对话 #12 · 第二页');
  expect(screen.getByText('对话 #12 · 第一页')).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByTestId('feedback-load-more')).toBeNull());
});

it('无筛选空态「还没有反馈」；有筛选空态「没有符合条件的反馈」+ 清除筛选', async () => {
  api.feedbackList.mockResolvedValue(page());
  await renderPanel();
  const user = await openFeedbackTab();
  await screen.findByTestId('feedback-empty');
  expect(screen.getByTestId('feedback-empty')).toHaveTextContent('还没有反馈');
  await user.click(screen.getByTestId('feedback-rating-up'));
  await screen.findByTestId('feedback-empty-filtered');
  expect(screen.getByText('没有符合条件的反馈')).toBeInTheDocument();
  expect(api.feedbackList).toHaveBeenCalledWith(
    expect.objectContaining({ rating: 'up', limit: 20 }),
  );
  await user.click(screen.getByTestId('feedback-clear-filters'));
  await screen.findByTestId('feedback-empty');
  expect(screen.getByTestId('feedback-rating-all')).toHaveAttribute('aria-pressed', 'true');
});

it('筛选查询失败显示 InlineError「反馈读取失败」并可重试', async () => {
  api.feedbackList.mockResolvedValue(page([], null));
  await renderPanel();
  const user = await openFeedbackTab();
  await screen.findByTestId('feedback-empty');
  api.feedbackList.mockRejectedValueOnce(new Error('boom'));
  await user.click(screen.getByTestId('feedback-rating-down'));
  const error = await screen.findByTestId('feedback-error');
  expect(error).toHaveTextContent('反馈读取失败');
  api.feedbackList.mockResolvedValueOnce(page([item({ conversationTitle: '重试成功' })], null));
  await user.click(within(error).getByRole('button', { name: '重试' }));
  await screen.findByText('对话 #12 · 重试成功');
});

it('角色行「查看差评」切到回答反馈页签并筛选踩 + 角色，焦点落在页签', async () => {
  const custom = role({ id: 4, name: '预算管家', builtin: false });
  configApi.roles.mockResolvedValue({ data: { roles: [...builtinRoles(), custom] } });
  api.feedbackList.mockImplementation((query: Record<string, unknown>) => {
    if (query.rating === 'down' && query.agentId === 4) {
      return Promise.resolve(
        page(
          [item({ conversationTitle: '差评对话', agent: { id: 4, name: '预算管家' } })],
          null,
          summary({
            totals: { up: 0, down: 1 },
            byRole: [{ agentId: 4, agentName: '预算管家', up: 0, down: 1 }],
          }),
        ),
      );
    }
    return Promise.resolve(page([], null));
  });
  renderWithProviders(<RolesPanel />);
  await screen.findAllByTestId('role-row');
  fireEvent.click(screen.getByRole('button', { name: '查看差评「预算管家」' }));
  const tab = await screen.findByRole('tab', { name: '回答反馈' });
  await waitFor(() => expect(tab).toHaveAttribute('data-state', 'active'));
  await waitFor(() => expect(tab).toHaveFocus());
  await waitFor(() =>
    expect(api.feedbackList).toHaveBeenCalledWith(
      expect.objectContaining({ rating: 'down', agentId: 4, limit: 20 }),
    ),
  );
  await screen.findByText('对话 #12 · 差评对话');
  expect(screen.getByTestId('feedback-rating-down')).toHaveAttribute('aria-pressed', 'true');
  expect((screen.getByTestId('feedback-role-filter') as HTMLSelectElement).value).toBe('4');
  expect(screen.getByTestId('feedback-redacted-hint')).toBeInTheDocument();
});

it('预算范围提示同步：四维 1–50 / 1–200 / 1–1800 / 1–1000000，日/月不变', async () => {
  const byKey = new Map(BUDGET_FIELDS.map((item) => [item.key, item]));
  expect(byKey.get('rounds')).toMatchObject({ hint: '1–50', min: 1, max: 50 });
  expect(byKey.get('toolCalls')).toMatchObject({ hint: '1–200', min: 1, max: 200 });
  expect(byKey.get('durationSeconds')).toMatchObject({ hint: '1–1800', min: 1, max: 1800 });
  expect(byKey.get('maxTokens')).toMatchObject({ hint: '1–1000000', min: 1, max: 1000000 });
  expect(byKey.get('dailyTokens')).toMatchObject({ hint: '0–1000000000', min: 0, max: 1000000000 });
  expect(byKey.get('monthlyTokens')).toMatchObject({
    hint: '0–1000000000',
    min: 0,
    max: 1000000000,
  });
  await renderPanel();
  await openCreate();
  expect(screen.getByText('1–50')).toBeInTheDocument();
  expect(screen.getByText('1–200')).toBeInTheDocument();
  expect(screen.getByText('1–1800')).toBeInTheDocument();
  expect(screen.getByText('1–1000000')).toBeInTheDocument();
  expect(screen.getAllByText('0–1000000000')).toHaveLength(2);
});

it('预算边界值 50/200/1800/1000000 进入创建请求体；越界 51/201/1801/1000001 拦截', async () => {
  await renderPanel();
  await openCreate();
  fillRequired('边界预算角色', '提示词');
  for (const [key, value] of [
    ['rounds', '50'],
    ['toolCalls', '200'],
    ['durationSeconds', '1800'],
    ['maxTokens', '1000000'],
  ] as const) {
    fireEvent.change(screen.getByTestId(`role-form-budget-${key}`), { target: { value } });
  }
  clickSave();
  await waitFor(() => expect(configApi.roleCreate).toHaveBeenCalledTimes(1));
  expect(configApi.roleCreate.mock.calls[0][0]).toMatchObject({
    budgetPolicy: { rounds: 50, toolCalls: 200, durationSeconds: 1800, maxTokens: 1000000 },
  });
  await waitFor(() => expect(screen.queryByTestId('role-dialog')).toBeNull());
  await openCreate();
  fillRequired('越界预算角色', '提示词');
  const cases: Array<[string, string]> = [
    ['rounds', '51'],
    ['toolCalls', '201'],
    ['durationSeconds', '1801'],
    ['maxTokens', '1000001'],
  ];
  for (const [key, value] of cases) {
    fireEvent.change(screen.getByTestId(`role-form-budget-${key}`), { target: { value } });
    clickSave();
    expect(screen.getByTestId('role-form-budgetPolicy-error')).toHaveTextContent(
      '预算参数超出允许范围',
    );
    expect(configApi.roleCreate).toHaveBeenCalledTimes(1);
    fireEvent.change(screen.getByTestId(`role-form-budget-${key}`), { target: { value: '' } });
  }
});
