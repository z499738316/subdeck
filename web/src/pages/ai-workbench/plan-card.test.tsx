import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/utils';
import { ApiError } from '@/lib/errors';

const apiMocks = vi.hoisted(() => ({
  runPlanGet: vi.fn(),
  runPlanApprove: vi.fn(),
}));
vi.mock('@/lib/api/ai-workbench', () => ({
  aiWorkbenchApi: apiMocks,
  PLAN_APPROVE_TIMEOUT_MS: 180_000,
}));

import { RunPlanSection } from './plan-card';
import type { AiWorkbenchPlanView, AiWorkbenchRunView } from '@/lib/contracts/generated';
import type { ProposalView } from './workbench-model';
import type { useProposalActions } from './use-proposal-actions';

type PlanStep = AiWorkbenchPlanView['steps'][number];

function stepNo(n: number, overrides: Partial<PlanStep> = {}): PlanStep {
  return {
    stepNo: n,
    proposalId: 100 + n,
    number: `PB-00010${n}`,
    toolName: 'create_trigger',
    title: `步骤 ${n} 标题`,
    status: 'pending',
    statusLabel: '待确认',
    kind: 'create',
    risk: 'write',
    elevated: false,
    requiresConfirm: false,
    hasRefs: false,
    dependsOnStep: null,
    dryRunDeferred: false,
    retryable: false,
    summary: `摘要 ${n}`,
    ...overrides,
  };
}

function plan(overrides: Partial<AiWorkbenchPlanView> = {}): AiWorkbenchPlanView {
  return {
    runId: 9,
    seq: 1,
    status: 'stopped',
    statusLabel: '停于第 2 步',
    stepCount: 3,
    executedCount: 1,
    canApproveAll: false,
    blockedReason: 'stopped_at_step',
    retryableStep: 2,
    steps: [
      stepNo(1, { toolName: 'create_status_event', status: 'completed', statusLabel: '完成' }),
      stepNo(2, {
        toolName: 'create_trigger',
        status: 'failed',
        statusLabel: '执行失败',
        kind: 'create',
        retryable: true,
        elevated: true,
        requiresConfirm: true,
        title: '新建触发器「每日巡检」',
      }),
      stepNo(3, {
        toolName: 'create_output',
        status: 'awaiting_approval',
        statusLabel: '待审批',
        hasRefs: true,
        dependsOnStep: 1,
        dryRunDeferred: true,
        title: '新建产出「复盘」',
      }),
    ],
    ...overrides,
  };
}

function proposalRow(step: ReturnType<typeof stepNo>): Record<string, unknown> {
  return {
    id: step.proposalId,
    number: step.number,
    runId: 9,
    toolName: step.toolName,
    kind: step.kind,
    targetType: 'trigger',
    targetId: '12',
    title: step.title,
    summary: step.summary,
    status: step.status,
    statusLabel: step.statusLabel,
    risk: step.risk,
    elevated: step.elevated,
    requiresConfirm: step.requiresConfirm,
    retryable: step.retryable,
    failureKind: step.status === 'failed' ? 'engine_unavailable' : null,
    proposalRevision: 1,
    payload: null,
    diff: null,
    execResult: null,
    decidedBy: null,
    updatedAt: 1,
  };
}

function renderSection(
  options: {
    view?: AiWorkbenchPlanView;
    runStatus?: string;
    runPlanGet?: () => Promise<unknown>;
  } = {},
) {
  const view = options.view ?? plan();
  if (options.runPlanGet) {
    apiMocks.runPlanGet.mockImplementation(options.runPlanGet);
  } else {
    apiMocks.runPlanGet.mockResolvedValue({ data: view });
  }
  const actions = {
    pendingId: null,
    submit: vi.fn().mockResolvedValue({ proposal: {} }),
    refetch: vi.fn(),
  };
  const announce = vi.fn();
  const onPrefill = vi.fn();
  const render = renderWithProviders(
    <RunPlanSection
      run={{ id: view.runId, status: options.runStatus ?? 'completed' } as AiWorkbenchRunView}
      proposals={view.steps.map(proposalRow) as never}
      actions={actions as unknown as ReturnType<typeof useProposalActions>}
      onPrefill={onPrefill}
      onOpenResult={vi.fn()}
      announce={announce}
    />,
  );
  return { ...render, actions, announce, view };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('计划区渲染：状态、步骤、依赖与受阻', () => {
  it('区头 heading 可访问名、步骤序号、依赖行与无预演差异内容区', async () => {
    const { view } = renderSection();
    const heading = await screen.findByRole('heading', { name: '计划 · 3 步 · 停于第 2 步' });
    expect(heading).toHaveAttribute('id', 'plan-title-9');
    expect(heading).toHaveAttribute('tabindex', '-1');
    expect(screen.getAllByTestId('plan-step')).toHaveLength(3);
    const step3 = screen.getAllByTestId('plan-step')[2];
    expect(within(step3).getByText('第 3 步', { selector: '.sr-only' })).toBeInTheDocument();
    expect(within(step3).getByText('依赖第 1 步的结果，无预演差异')).toBeInTheDocument();
    expect(
      within(step3).getByText(
        '本步引用第 1 步的结果，执行到本步时才复核最终改动；执行前不展示改动内容',
      ),
    ).toBeInTheDocument();
    expect(step3.querySelector('[data-testid="proposal-content"]')?.textContent).not.toContain(
      '$step',
    );
    const primary = within(step3).getByTestId('proposal-primary');
    expect(primary).toHaveAttribute('aria-disabled', 'true');
    expect(primary).toHaveAttribute('title', '计划停在某个步骤，请先处理该步骤或取消剩余步骤');
    expect(within(step3).getByTestId('plan-step-blocked')).toHaveTextContent(
      '计划停在某个步骤，请先处理该步骤或取消剩余步骤',
    );
    expect(view.steps[2].dependsOnStep).toBe(1);
  });
});

describe('计划区渲染：停点说明与定位', () => {
  it('停点说明、可重试引导、重试与取消剩余按钮；定位按钮聚焦步骤状态标签', async () => {
    const user = userEvent.setup();
    const { actions } = renderSection();
    await screen.findByTestId('plan-card');
    const stop = screen.getByTestId('plan-stop-note');
    expect(stop).toHaveTextContent('计划停于第 2 步：执行失败');
    expect(screen.getByTestId('plan-retry-guide')).toHaveTextContent(
      '第 2 步可重试，重试成功后可继续按顺序执行',
    );
    expect(screen.getByTestId('plan-stop-supplement')).toHaveTextContent(
      '之后的步骤保持待处理，可取消剩余步骤',
    );
    const retry = screen.getByTestId('plan-retry-step');
    expect(retry).toHaveAttribute('aria-label', '重试第 2 步 · 重试执行');
    expect(retry).toHaveTextContent('重试执行');
    const locate = screen.getByRole('button', { name: '定位到第 2 步' });
    await user.click(locate);
    const target = document.querySelector(
      '[data-testid="plan-step"][data-step-no="2"] [data-testid="proposal-status-label"]',
    );
    expect(document.activeElement).toBe(target);
    // 取消剩余步骤：对第 3 步 awaiting_approval 调 reject
    const cancel = screen.getByTestId('plan-cancel-remaining');
    expect(cancel).toHaveTextContent('取消剩余步骤');
    await user.click(cancel);
    await waitFor(() => expect(actions.submit).toHaveBeenCalled());
    expect(actions.submit.mock.calls[0][0]).toBe('reject');
    expect((actions.submit.mock.calls[0][1] as ProposalView).id).toBe(103);
    // 区尾重试按钮与步骤卡共用 submit('approve')，不自动补确认
    await user.click(retry);
    await waitFor(() => expect(actions.submit).toHaveBeenCalledTimes(2));
    expect(actions.submit.mock.calls[1][0]).toBe('approve');
    expect((actions.submit.mock.calls[1][1] as ProposalView).id).toBe(102);
  });
});

describe('计划区渲染：懒查询与错误态', () => {
  it('运行进行中不发计划请求；无计划 404 不渲染；加载骨架与读取失败重试', async () => {
    const running = renderSection({ runStatus: 'running' });
    expect(running.container.querySelector('[data-testid="plan-card"]')).toBeNull();
    expect(apiMocks.runPlanGet).not.toHaveBeenCalled();
    running.unmount();

    const notFound = renderSection({
      runPlanGet: () =>
        Promise.reject(
          new ApiError({ message: '该运行没有计划', status: 404, code: 'plan_not_found' }),
        ),
    });
    await waitFor(() => expect(apiMocks.runPlanGet).toHaveBeenCalledTimes(1));
    // 404 视为无计划：不渲染计划区
    await waitFor(() =>
      expect(notFound.container.querySelector('[data-testid="plan-card"]')).toBeNull(),
    );
    notFound.unmount();

    let rejectFirst: ((error: unknown) => void) | null = null;
    let attempts = 0;
    const impl = () => {
      attempts += 1;
      if (attempts === 1) {
        return new Promise((_resolve, reject) => {
          rejectFirst = reject;
        });
      }
      return Promise.resolve({ data: plan() });
    };
    const failed = renderSection({ runPlanGet: impl });
    expect(screen.getByTestId('plan-card-loading')).toHaveAttribute('role', 'status');
    await waitFor(() => expect(apiMocks.runPlanGet).toHaveBeenCalled());
    rejectFirst!(new ApiError({ message: 'boom', status: 500, code: 'internal_error' }));
    expect(await screen.findByText('计划读取失败')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await screen.findByTestId('plan-card');
    failed.unmount();
  });
});

function pendingPlanView(): AiWorkbenchPlanView {
  return plan({
    status: 'pending',
    statusLabel: '待确认',
    canApproveAll: true,
    blockedReason: undefined,
    retryableStep: undefined,
    executedCount: 0,
    steps: [
      stepNo(1, { toolName: 'create_status_event', status: 'pending' }),
      stepNo(2, {
        toolName: 'create_trigger',
        status: 'awaiting_approval',
        statusLabel: '待审批',
        elevated: true,
        requiresConfirm: true,
        title: '新建触发器「每日巡检」',
      }),
      stepNo(3, { toolName: 'create_output', status: 'pending', kind: 'create' }),
    ],
  });
}

async function openPendingDialog() {
  const pending = pendingPlanView();
  let resolveApprove: (value: unknown) => void = () => {};
  apiMocks.runPlanApprove.mockImplementation(
    () =>
      new Promise((resolve) => {
        resolveApprove = resolve;
      }),
  );
  const user = userEvent.setup();
  const rendered = renderSection({ view: pending });
  const approveAll = await screen.findByTestId('plan-approve-all');
  await user.click(approveAll);
  const dialog = screen.getByTestId('plan-approve-dialog');
  return { pending, dialog, user, resolve: (value: unknown) => resolveApprove(value), ...rendered };
}

describe('整体确认弹窗：文案、焦点与提交', () => {
  it('待确认计划：主按钮打开弹窗，确认执行 POST 且锁定步骤', async () => {
    const { dialog, user, announce } = await openPendingDialog();
    expect(within(dialog).getByRole('heading', { name: '按顺序执行 3 步？' })).toBeInTheDocument();
    expect(
      within(dialog).getByText(
        '将依次执行第 1 到第 3 步，任一步失败即停止，执行完成的步骤不会自动撤销；每一步都会单独写审计。',
      ),
    ).toBeInTheDocument();
    const items = within(dialog).getAllByTestId('plan-approve-step');
    expect(items).toHaveLength(3);
    expect(items[1]).toHaveTextContent('新建 · 高风险');
    expect(items[1]).toHaveTextContent('需二次确认');
    expect(within(dialog).getByRole('button', { name: '取消' })).toHaveFocus();
    await user.click(within(dialog).getByTestId('plan-approve-accept'));
    expect(apiMocks.runPlanApprove).toHaveBeenCalledTimes(1);
    expect(apiMocks.runPlanApprove.mock.calls[0][0]).toBe(9);
    expect(apiMocks.runPlanApprove.mock.calls[0][1]).toEqual({ confirm: true });
    expect(await screen.findByTestId('plan-approving')).toHaveTextContent('执行中…');
    expect(announce).toHaveBeenCalledWith('开始按顺序执行 3 步', false);
    for (const primary of screen.queryAllByTestId('proposal-primary')) {
      expect(primary).toHaveAttribute('aria-disabled', 'true');
    }
  });
});

describe('整体确认弹窗：完成后焦点与播报', () => {
  it('完成后焦点回区头、播报完成且主按钮消失', async () => {
    const { pending, dialog, user, resolve, announce } = await openPendingDialog();
    await user.click(within(dialog).getByTestId('plan-approve-accept'));
    const completed = plan({
      status: 'completed',
      statusLabel: '完成',
      executedCount: 3,
      canApproveAll: false,
      steps: pending.steps.map((item) => ({ ...item, status: 'completed', statusLabel: '完成' })),
    });
    apiMocks.runPlanGet.mockResolvedValue({ data: completed });
    resolve({ data: completed });
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: '计划 · 3 步 · 完成' })).toHaveFocus(),
    );
    expect(announce).toHaveBeenCalledWith('计划执行完成，共 3 步', false);
    expect(screen.queryByTestId('plan-approve-all')).toBeNull();
  });
});

describe('执行中锁定与取消剩余', () => {
  it('取消剩余步骤进行中显示「取消中…」且不可点', async () => {
    const user = userEvent.setup();
    let resolveSubmit: (value: unknown) => void;
    const pending = plan();
    const render = renderSection({ view: pending });
    render.actions.submit.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveSubmit = resolve;
        }),
    );
    await screen.findByTestId('plan-card');
    await user.click(screen.getByTestId('plan-cancel-remaining'));
    const cancel = await screen.findByTestId('plan-cancel-remaining');
    expect(cancel).toHaveTextContent('取消中…');
    expect(cancel).toHaveAttribute('aria-disabled', 'true');
    resolveSubmit!({ proposal: {} });
    await waitFor(() => expect(cancel).toHaveTextContent('取消剩余步骤'));
  });
});

describe('停点重试确认', () => {
  it('停点重试缺确认：弹窗确认点击后才带 confirm=true 重发，确认值用后即弃', async () => {
    const user = userEvent.setup();
    const { actions } = renderSection();
    actions.submit.mockRejectedValueOnce({
      message: '需要确认后才能执行',
      conflict: false,
      needsConfirm: true,
      timedOut: false,
    });
    await screen.findByTestId('plan-card');
    await user.click(screen.getByTestId('plan-retry-step'));
    const dialog = await screen.findByTestId('proposal-confirm-dialog');
    expect(within(dialog).getByRole('heading')).toHaveTextContent('创建并启用「每日巡检」？');
    expect(actions.submit).toHaveBeenCalledTimes(1);
    expect(actions.submit).toHaveBeenLastCalledWith('approve', expect.anything(), undefined);
    await user.click(within(dialog).getByTestId('proposal-confirm-accept'));
    await waitFor(() => expect(actions.submit).toHaveBeenCalledTimes(2));
    expect(actions.submit.mock.calls[1][0]).toBe('approve');
    expect((actions.submit.mock.calls[1][1] as ProposalView).id).toBe(102);
    expect(actions.submit.mock.calls[1][2]).toBe(true);
    await waitFor(() => expect(screen.queryByTestId('proposal-confirm-dialog')).toBeNull());
  });
});
