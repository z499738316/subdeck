/**
 * 计划视图纯映射（Phase 4 批 6，02-ui §3.1 / §3.2）：
 * - 状态 tone / 标题 / 停点 / 受阻 / 重试引导 / 区尾 10 条规则 / 弹窗清单逐字文案；
 * - 全部状态与字段取后端 PlanView，前端不自算计划状态（除区尾呈现派生）。
 */
import type { AiWorkbenchPlanView } from '@/lib/contracts/generated';
import { PLAN_STEP_BLOCKED_TEXT, PLAN_STOPPED_TEXT, planTone } from './workbench-model';
import type { StatusTone } from './workbench-model';

export type PlanView = AiWorkbenchPlanView;
export type PlanStep = PlanView['steps'][number];
export type PlanStatus = PlanView['status'];
export type PlanBlockedReason = 'step_blocked' | 'plan_stopped';

export { planTone, PLAN_STEP_BLOCKED_TEXT, PLAN_STOPPED_TEXT };

export const PLAN_STATUS_TONES: Record<PlanStatus, StatusTone> = {
  pending: 'warn',
  partial: 'accent',
  executing: 'accent',
  stopped: 'danger',
  cancelled: 'neutral',
  completed: 'success',
};

export const PLAN_ACTION_KIND_LABELS: Record<string, string> = {
  create: '新建',
  update: '修改',
  toggle: '启停',
  merge: '合并',
  batch: '批量',
  config: '配置',
  delete: '删除',
};

export function planStatusTone(status: string): StatusTone {
  return Object.hasOwn(PLAN_STATUS_TONES, status)
    ? PLAN_STATUS_TONES[status as PlanStatus]
    : planTone(status);
}

export function isPendingStep(step: PlanStep): boolean {
  return step.status === 'pending' || step.status === 'awaiting_approval';
}

export function pendingPlanSteps(view: PlanView): PlanStep[] {
  return view.steps.filter(isPendingStep);
}

export function remainingSteps(view: PlanView): number {
  return pendingPlanSteps(view).length;
}

export function hasStoppedStep(view: PlanView): boolean {
  return view.steps.some(
    (step) => step.status === 'failed' || step.status === 'rejected' || step.status === 'cancelled',
  );
}

/** 分步确认受阻原因：仅 pending/awaiting 步骤；前序未完成或计划内已有停点。 */
export function stepBlockedReason(view: PlanView, step: PlanStep): PlanBlockedReason | undefined {
  if (!isPendingStep(step)) return undefined;
  if (hasStoppedStep(view)) return 'plan_stopped';
  if (view.steps.some((item) => item.stepNo < step.stepNo && item.status !== 'completed')) {
    return 'step_blocked';
  }
  return undefined;
}

export function blockedReasonText(reason: PlanBlockedReason): string {
  return reason === 'step_blocked' ? PLAN_STEP_BLOCKED_TEXT : PLAN_STOPPED_TEXT;
}

export function isPlanBusy(view: PlanView): boolean {
  return view.status === 'executing' || view.steps.some((step) => step.status === 'executing');
}

export interface PlanStopInfo {
  kind: 'stopped' | 'rejected' | 'cancelled' | 'cancelled_all';
  stepNo: number | null;
  text: string;
}

/** 停点说明行（逐字）：stopped 首个失败；cancelled 首个拒绝或首个取消；全部取消「计划取消」。 */
export function planStopInfo(view: PlanView): PlanStopInfo | null {
  if (view.status === 'stopped') {
    const failed = view.steps.find((step) => step.status === 'failed');
    if (!failed) return null;
    return {
      kind: 'stopped',
      stepNo: failed.stepNo,
      text: `计划停于第 ${failed.stepNo} 步：执行失败`,
    };
  }
  if (view.status !== 'cancelled') return null;
  if (remainingSteps(view) === 0) {
    return { kind: 'cancelled_all', stepNo: null, text: '计划取消' };
  }
  const rejected = view.steps.find((step) => step.status === 'rejected');
  if (rejected) {
    return {
      kind: 'rejected',
      stepNo: rejected.stepNo,
      text: `计划停于第 ${rejected.stepNo} 步：拒绝`,
    };
  }
  const cancelled = view.steps.find((step) => step.status === 'cancelled');
  if (!cancelled) return { kind: 'cancelled_all', stepNo: null, text: '计划取消' };
  return {
    kind: 'cancelled',
    stepNo: cancelled.stepNo,
    text: `计划停于第 ${cancelled.stepNo} 步：取消`,
  };
}

export type PlanFooterState =
  | { kind: 'approving' }
  | { kind: 'approve_all'; remaining: number }
  | { kind: 'executing_remote' }
  | { kind: 'retryable_stop'; stepNo: number; remaining: number }
  | { kind: 'stopped_remaining'; stop: PlanStopInfo; remaining: number }
  | { kind: 'stopped_only'; stop: PlanStopInfo }
  | { kind: 'cancelled_remaining'; stop: PlanStopInfo; remaining: number }
  | { kind: 'cancelled_only' }
  | { kind: 'completed' }
  | { kind: 'blocked'; text: string };

/** 区尾 10 条规则（02-ui §3.1 按序判定，命中即止）。 */
export function planFooterState(view: PlanView, options: { approving: boolean }): PlanFooterState {
  const remaining = remainingSteps(view);
  if (options.approving) return { kind: 'approving' };
  if (view.canApproveAll) return { kind: 'approve_all', remaining };
  if (view.status === 'executing') return { kind: 'executing_remote' };
  if (
    view.status === 'stopped' &&
    view.retryableStep !== null &&
    view.retryableStep !== undefined
  ) {
    return { kind: 'retryable_stop', stepNo: view.retryableStep, remaining };
  }
  if (view.status === 'stopped') {
    const stop = planStopInfo(view);
    if (stop)
      return remaining > 0
        ? { kind: 'stopped_remaining', stop, remaining }
        : { kind: 'stopped_only', stop };
  }
  if (view.status === 'cancelled') {
    if (remaining > 0) {
      const stop = planStopInfo(view);
      if (stop) return { kind: 'cancelled_remaining', stop, remaining };
    }
    return { kind: 'cancelled_only' };
  }
  if (view.status === 'completed') return { kind: 'completed' };
  const text =
    view.blockedReason === 'run_active' ? '运行结束后才能整体确认' : '计划暂不能整体确认，稍后刷新';
  return { kind: 'blocked', text };
}

export function retryGuideText(stepNo: number): string {
  return `第 ${stepNo} 步可重试，重试成功后可继续按顺序执行`;
}

export function stopSupplementText(retryable: boolean): string {
  return retryable
    ? '之后的步骤保持待处理，可取消剩余步骤'
    : '之后的步骤不能再确认，可取消剩余步骤';
}

export function planHeadingText(view: PlanView): string {
  return `计划 · ${view.stepCount} 步 · ${view.statusLabel}`;
}

export function dialogTitleText(remaining: number): string {
  return `按顺序执行 ${remaining} 步？`;
}

export function dialogBodyText(firstStepNo: number, lastStepNo: number): string {
  return `将依次执行第 ${firstStepNo} 到第 ${lastStepNo} 步，任一步失败即停止，执行完成的步骤不会自动撤销；每一步都会单独写审计。`;
}

export function actionKindLabel(kind: string): string {
  return Object.hasOwn(PLAN_ACTION_KIND_LABELS, kind) ? PLAN_ACTION_KIND_LABELS[kind] : kind;
}

export function stepRiskLabel(step: PlanStep): string {
  if (step.elevated || step.risk === 'delete') return '高风险';
  if (step.status === 'pending') return '低风险';
  return '中风险';
}

export type PlanDialogModel = ReturnType<typeof planDialogModel>;

export interface PlanDialogItem {
  stepNo: number;
  number: string;
  title: string;
  kindLabel: string;
  riskLabel: string;
  requiresConfirm: boolean;
}

/** 弹窗清单：只列待处理步骤（a…b），已完成不列。 */
export function planDialogModel(view: PlanView): {
  remaining: number;
  firstStepNo: number;
  lastStepNo: number;
  title: string;
  body: string;
  items: PlanDialogItem[];
} {
  const pending = pendingPlanSteps(view);
  const remaining = pending.length;
  const firstStepNo = pending[0]?.stepNo ?? 1;
  const lastStepNo = view.stepCount;
  return {
    remaining,
    firstStepNo,
    lastStepNo,
    title: dialogTitleText(remaining),
    body: dialogBodyText(firstStepNo, lastStepNo),
    items: pending.map((step) => ({
      stepNo: step.stepNo,
      number: step.number,
      title: step.title,
      kindLabel: actionKindLabel(step.kind),
      riskLabel: stepRiskLabel(step),
      requiresConfirm: step.requiresConfirm,
    })),
  };
}

export function planStartAnnouncement(remaining: number): string {
  return `开始按顺序执行 ${remaining} 步`;
}

export function planCompletedAnnouncement(stepCount: number): string {
  return `计划执行完成，共 ${stepCount} 步`;
}

export function planStoppedAnnouncement(stepNo: number): string {
  return `计划停于第 ${stepNo} 步`;
}
