import { describe, expect, it } from 'vitest';
import {
  actionKindLabel,
  blockedReasonText,
  dialogBodyText,
  planDialogModel,
  planFooterState,
  planStatusTone,
  planStopInfo,
  remainingSteps,
  retryGuideText,
  stepBlockedReason,
  stepRiskLabel,
  stopSupplementText,
  type PlanView,
  type PlanStep,
} from './plan-model';
import type { StatusTone } from './workbench-model';

function step(stepNo: number, overrides: Partial<PlanStep> = {}): PlanStep {
  return {
    stepNo,
    proposalId: 100 + stepNo,
    number: `PB-000${100 + stepNo}`,
    toolName: 'create_trigger',
    title: `步骤 ${stepNo}`,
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
    summary: `摘要 ${stepNo}`,
    ...overrides,
  };
}

function view(overrides: Partial<PlanView> = {}): PlanView {
  return {
    runId: 9,
    seq: 1,
    status: 'pending',
    statusLabel: '待确认',
    stepCount: 3,
    executedCount: 0,
    steps: [step(1), step(2), step(3)],
    canApproveAll: true,
    ...overrides,
  };
}

describe('计划状态、计数与受阻', () => {
  it('6 态 tone 映射', () => {
    const expected: Record<string, StatusTone> = {
      pending: 'warn',
      partial: 'accent',
      executing: 'accent',
      stopped: 'danger',
      cancelled: 'neutral',
      completed: 'success',
    };
    for (const [status, tone] of Object.entries(expected)) {
      expect(planStatusTone(status)).toBe(tone);
    }
  });

  it('remaining 仅统计 pending / awaiting_approval', () => {
    const v = view({
      steps: [
        step(1, { status: 'completed' }),
        step(2, { status: 'pending' }),
        step(3, { status: 'awaiting_approval' }),
      ],
    });
    expect(remainingSteps(v)).toBe(2);
  });

  it('分步受阻：前序未完成 / 计划已停；非待处理步骤不返回受阻', () => {
    const pending = view();
    expect(stepBlockedReason(pending, pending.steps[0])).toBeUndefined();
    expect(stepBlockedReason(pending, pending.steps[1])).toBe('step_blocked');
    expect(blockedReasonText('step_blocked')).toBe('前序步骤尚未执行完成，请按顺序确认');
    const stopped = view({
      status: 'stopped',
      steps: [
        step(1, { status: 'completed' }),
        step(2, { status: 'failed', retryable: true }),
        step(3, { status: 'pending' }),
      ],
    });
    expect(stepBlockedReason(stopped, stopped.steps[2])).toBe('plan_stopped');
    expect(stepBlockedReason(stopped, stopped.steps[1])).toBeUndefined();
    expect(blockedReasonText('plan_stopped')).toBe(
      '计划停在某个步骤，请先处理该步骤或取消剩余步骤',
    );
  });
});

describe('区尾 10 条规则', () => {
  it('① 本地整体确认在途优先', () => {
    expect(planFooterState(view(), { approving: true })).toEqual({ kind: 'approving' });
  });
  it('② canApproveAll 主按钮与剩余步数', () => {
    expect(planFooterState(view(), { approving: false })).toEqual({
      kind: 'approve_all',
      remaining: 3,
    });
  });
  it('③ 后端 executing 说明行', () => {
    const v = view({
      status: 'executing',
      statusLabel: '执行中',
      canApproveAll: false,
      blockedReason: 'executing',
      steps: [step(1, { status: 'executing' }), step(2), step(3)],
    });
    expect(planFooterState(v, { approving: false })).toEqual({ kind: 'executing_remote' });
  });
  it('④ 可重试停点：返回 stepNo 与 remaining', () => {
    const v = view({
      status: 'stopped',
      statusLabel: '停于第 2 步',
      canApproveAll: false,
      retryableStep: 2,
      steps: [
        step(1, { status: 'completed' }),
        step(2, { status: 'failed', retryable: true }),
        step(3, { status: 'pending' }),
      ],
    });
    expect(planFooterState(v, { approving: false })).toEqual({
      kind: 'retryable_stop',
      stepNo: 2,
      remaining: 1,
    });
    expect(retryGuideText(2)).toBe('第 2 步可重试，重试成功后可继续按顺序执行');
    expect(stopSupplementText(true)).toBe('之后的步骤保持待处理，可取消剩余步骤');
  });
});

describe('区尾规则：停点取消与不可重试', () => {
  it('⑤ 不可重试停点 remaining>0：保留取消按钮', () => {
    const v = view({
      status: 'stopped',
      statusLabel: '停于第 2 步',
      canApproveAll: false,
      steps: [
        step(1, { status: 'completed' }),
        step(2, { status: 'failed' }),
        step(3, { status: 'pending' }),
      ],
    });
    const state = planFooterState(v, { approving: false });
    expect(state.kind).toBe('stopped_remaining');
    if (state.kind === 'stopped_remaining') {
      expect(state.stop.text).toBe('计划停于第 2 步：执行失败');
      expect(state.remaining).toBe(1);
    }
    expect(stopSupplementText(false)).toBe('之后的步骤不能再确认，可取消剩余步骤');
  });
  it('⑥ 不可重试停点 remaining=0：仅停点说明', () => {
    const v = view({
      status: 'stopped',
      statusLabel: '停于第 2 步',
      canApproveAll: false,
      steps: [
        step(1, { status: 'completed' }),
        step(2, { status: 'failed' }),
        step(3, { status: 'cancelled' }),
      ],
    });
    const state = planFooterState(v, { approving: false });
    expect(state.kind).toBe('stopped_only');
  });
});

describe('区尾规则：cancelled 说明', () => {
  it('⑦ cancelled 且 remaining>0：拒绝或取消停点说明 + 取消按钮', () => {
    const rejected = view({
      status: 'cancelled',
      statusLabel: '取消',
      canApproveAll: false,
      steps: [
        step(1, { status: 'rejected' }),
        step(2, { status: 'pending' }),
        step(3, { status: 'pending' }),
      ],
    });
    const state = planFooterState(rejected, { approving: false });
    expect(state.kind).toBe('cancelled_remaining');
    if (state.kind === 'cancelled_remaining') {
      expect(state.stop.text).toBe('计划停于第 1 步：拒绝');
    }
    expect(planStopInfo(rejected)?.text).toBe('计划停于第 1 步：拒绝');
    const cancelled = view({
      status: 'cancelled',
      statusLabel: '取消',
      canApproveAll: false,
      steps: [
        step(1, { status: 'cancelled' }),
        step(2, { status: 'pending' }),
        step(3, { status: 'pending' }),
      ],
    });
    expect(planStopInfo(cancelled)?.text).toBe('计划停于第 1 步：取消');
  });
  it('⑧ cancelled 且 remaining=0：计划取消', () => {
    const v = view({
      status: 'cancelled',
      statusLabel: '取消',
      canApproveAll: false,
      steps: [step(1, { status: 'cancelled' }), step(2, { status: 'rejected' })],
    });
    expect(planFooterState(v, { approving: false })).toEqual({ kind: 'cancelled_only' });
    expect(planStopInfo(v)?.text).toBe('计划取消');
  });
});

describe('区尾规则：完成与兜底', () => {
  it('⑨ completed：无说明无按钮', () => {
    const v = view({
      status: 'completed',
      statusLabel: '完成',
      canApproveAll: false,
      steps: [
        step(1, { status: 'completed' }),
        step(2, { status: 'completed' }),
        step(3, { status: 'completed' }),
      ],
    });
    expect(planFooterState(v, { approving: false })).toEqual({ kind: 'completed' });
  });
  it('⑩ blockedReason 兜底：run_active 与其它', () => {
    expect(
      planFooterState(view({ canApproveAll: false, blockedReason: 'run_active' }), {
        approving: false,
      }),
    ).toEqual({ kind: 'blocked', text: '运行结束后才能整体确认' });
    expect(
      planFooterState(view({ canApproveAll: false, blockedReason: 'other' }), { approving: false }),
    ).toEqual({ kind: 'blocked', text: '计划暂不能整体确认，稍后刷新' });
  });
});

describe('弹窗清单与风险', () => {
  it('只列待处理步骤；a/b 取首个待处理与 stepCount', () => {
    const v = view({
      status: 'partial',
      statusLabel: '进行到第 1 步',
      executedCount: 1,
      canApproveAll: true,
      steps: [
        step(1, { status: 'completed', kind: 'create' }),
        step(2, {
          status: 'awaiting_approval',
          kind: 'update',
          elevated: true,
          requiresConfirm: true,
        }),
        step(3, { status: 'pending', kind: 'create' }),
      ],
    });
    const model = planDialogModel(v);
    expect(model.remaining).toBe(2);
    expect(model.firstStepNo).toBe(2);
    expect(model.lastStepNo).toBe(3);
    expect(model.title).toBe('按顺序执行 2 步？');
    expect(model.body).toBe(
      '将依次执行第 2 到第 3 步，任一步失败即停止，执行完成的步骤不会自动撤销；每一步都会单独写审计。',
    );
    expect(model.items).toHaveLength(2);
    expect(model.items[0]).toMatchObject({
      stepNo: 2,
      kindLabel: '修改',
      riskLabel: '高风险',
      requiresConfirm: true,
    });
    expect(model.items[1]).toMatchObject({ riskLabel: '低风险' });
    expect(dialogBodyText(2, 3)).toBe(model.body);
    expect(actionKindLabel('toggle')).toBe('启停');
    expect(actionKindLabel('batch')).toBe('批量');
    expect(actionKindLabel('config')).toBe('配置');
  });

  it('风险三档：pending 低、awaiting 非 elevated 非 delete 中、elevated/delete 高', () => {
    expect(stepRiskLabel(step(1, { status: 'pending', elevated: false, risk: 'write' }))).toBe(
      '低风险',
    );
    expect(
      stepRiskLabel(step(2, { status: 'awaiting_approval', elevated: false, risk: 'write' })),
    ).toBe('中风险');
    expect(
      stepRiskLabel(step(3, { status: 'awaiting_approval', elevated: true, risk: 'write' })),
    ).toBe('高风险');
    expect(
      stepRiskLabel(step(4, { status: 'awaiting_approval', elevated: false, risk: 'delete' })),
    ).toBe('高风险');
  });
});
