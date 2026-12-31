/*
 * 计划查询与整体确认服务（Phase 4 批 6，R-22…R-33）：
 * - GET 计划视图：纯派生 PlanView（无计划 404 plan_not_found，运行不存在 404 not_found）；
 * - 整体确认：严格布尔 confirm → 进程内按运行单飞锁（并发 409 plan_executing）→ 预校验
 *   （运行进行中 / 已停 / 无待执行）→ 按序号循环调用同一 `approveOne`（由审批服务 approve 绑定）；
 * - 仅步骤 failed 触发停点取消：该步 retryable=false 时其后 pending/awaiting 经
 *   transitionProposal 逐张取消（各写 ai.proposal.cancelled + reason/stoppedAtStep）；
 *   retryable=true 时其后步骤保持待处理；并发冲突 / 其他停止零副作用（不取消、不写计划审计）；
 * - 计划级审计 ai.plan.approved：整体确认结束时写恰一条（全部完成 或 因步骤 failed 停点）；
 *   预校验 409 / 422 / 并发拒绝不写；
 * - 已完成步骤不回滚、不自动重试；不因客户端断开改变停止 / 取消语义。
 */
import { HttpError } from '../../../infra/errors.js';
import { getProposal, transitionProposal, type ProposalRow } from '../proposals/state.js';
import type { ProposalAdminDeps, ProposalActor } from '../proposals/proposal-admin.js';
import { cancelProposalForPlanStop } from '../proposals/proposal-admin.js';
import { PROPOSAL_AUDIT_ACTIONS } from '../proposals/audit.js';
import { PLAN_MESSAGES, PLAN_STATUSES, type PlanStatus } from './constants.js';
import { buildPlanView, loadPlanGroup, loadPlanRunRow, type PlanView } from './plan-model.js';

/** 进程内按运行的单飞锁（整体确认在途）。 */
const IN_FLIGHT_PLAN_RUNS = new Set<number>();

export interface PlanApproveDeps {
  db: ProposalAdminDeps['db'];
  audit?: ProposalAdminDeps['audit'];
  now: () => number;
  warn: (message: string, fields?: Record<string, unknown>) => void;
  /** 同一 approveOne 的绑定入口（提案审批服务 approve）。 */
  approveProposal: (
    id: number,
    input: { proposalRevision: number; confirm?: unknown },
    actor: ProposalActor,
  ) => Promise<{ data: unknown }>;
  /** 提案审批依赖（停点取消耗同一 ProposalAdminDeps）。 */
  adminDeps: ProposalAdminDeps;
}

function planNotFound(): HttpError {
  return new HttpError(404, PLAN_MESSAGES.planNotFound, { code: 'plan_not_found' });
}

function runNotFound(): HttpError {
  return new HttpError(404, PLAN_MESSAGES.runNotFound, { code: 'not_found' });
}

/** GET /runs/:id/plan 的计划视图（服务层固定错误码）。 */
export function getRunPlanView(db: ProposalAdminDeps['db'], runId: number): PlanView {
  const run = loadPlanRunRow(db, runId);
  if (!run) throw runNotFound();
  const group = loadPlanGroup(db, runId);
  if (!group) throw planNotFound();
  const view = buildPlanView(group);
  if (!PLAN_STATUSES.includes(view.status as PlanStatus)) throw planNotFound();
  return view;
}

function writePlanApprovedAudit(
  deps: PlanApproveDeps,
  runId: number,
  detail: {
    stepCount: number;
    executedCount: number;
    stoppedAtStep?: number;
    stoppedReason?: string;
  },
  actor: ProposalActor,
): void {
  if (!deps.audit) return;
  try {
    deps.audit.write({
      action: PROPOSAL_AUDIT_ACTIONS.planApproved,
      targetType: 'ai_run',
      targetId: runId,
      targetName: `运行 #${runId}`,
      detail: {
        stepCount: detail.stepCount,
        executedCount: detail.executedCount,
        ...(detail.stoppedAtStep === undefined ? {} : { stoppedAtStep: detail.stoppedAtStep }),
        ...(detail.stoppedReason === undefined ? {} : { stoppedReason: detail.stoppedReason }),
      },
      username: actor.username,
      ip: actor.ip ?? '',
      requestId: actor.requestId ?? '',
    });
  } catch {
    deps.warn('ai.plan.approved 审计写入失败', { runId });
  }
}

type LoopResult =
  | { kind: 'finished' }
  | { kind: 'failed_stop'; stepNo: number; retryable: boolean; reason: string | null }
  | { kind: 'conflict_stop' };

async function runApproveLoop(
  deps: PlanApproveDeps,
  stepIds: readonly number[],
  actor: ProposalActor,
): Promise<LoopResult> {
  for (let index = 0; index < stepIds.length; index += 1) {
    const stepNo = index + 1;
    const fresh = getProposal(deps.db, stepIds[index]);
    if (!fresh) return { kind: 'conflict_stop' };
    if (fresh.status === 'completed') continue;
    if (fresh.status !== 'pending' && fresh.status !== 'awaiting_approval') {
      return { kind: 'conflict_stop' };
    }
    let after: ProposalRow | undefined;
    try {
      await deps.approveProposal(
        fresh.id,
        { proposalRevision: fresh.proposal_revision, confirm: true },
        actor,
      );
      after = getProposal(deps.db, fresh.id);
    } catch {
      return { kind: 'conflict_stop' };
    }
    if (!after) return { kind: 'conflict_stop' };
    if (after.status === 'completed') continue;
    if (after.status === 'failed') {
      const retryable = after.retryable === 1;
      if (!retryable) {
        for (let next = index + 1; next < stepIds.length; next += 1) {
          cancelProposalForPlanStop(deps.adminDeps, stepIds[next], actor, stepNo);
        }
      }
      return {
        kind: 'failed_stop',
        stepNo,
        retryable,
        reason: after.failure_kind ?? null,
      };
    }
    return { kind: 'conflict_stop' };
  }
  return { kind: 'finished' };
}

function precheckApprove(
  deps: PlanApproveDeps,
  runId: number,
): ReturnType<typeof loadPlanGroup> & object {
  const run = loadPlanRunRow(deps.db, runId);
  if (!run) throw runNotFound();
  const group = loadPlanGroup(deps.db, runId);
  if (!group) throw planNotFound();
  if (run.status === 'running') {
    throw new HttpError(409, PLAN_MESSAGES.runActive, { code: 'plan_run_active' });
  }
  if (
    group.steps.some(
      (step) =>
        step.status === 'failed' || step.status === 'rejected' || step.status === 'cancelled',
    )
  ) {
    throw new HttpError(409, PLAN_MESSAGES.stopped, { code: 'plan_stopped' });
  }
  const pending = group.steps.filter(
    (step) => step.status === 'pending' || step.status === 'awaiting_approval',
  );
  if (pending.length === 0) {
    throw new HttpError(409, PLAN_MESSAGES.notPending, { code: 'plan_not_pending' });
  }
  return group;
}

function approvedAuditDetail(
  view: PlanView,
  result: LoopResult,
): { stepCount: number; executedCount: number; stoppedAtStep?: number; stoppedReason?: string } {
  return {
    stepCount: view.stepCount,
    executedCount: view.executedCount,
    ...(result.kind === 'failed_stop'
      ? {
          stoppedAtStep: result.stepNo,
          ...(result.reason === null ? {} : { stoppedReason: result.reason }),
        }
      : {}),
  };
}

/** POST /runs/:id/plan/approve：同步逐步骤执行，返回最终 PlanView。 */
export async function approveRunPlan(
  deps: PlanApproveDeps,
  runId: number,
  input: { confirm?: unknown },
  actor: ProposalActor,
): Promise<PlanView> {
  if (input.confirm !== true) {
    throw new HttpError(422, PLAN_MESSAGES.confirmRequired, {
      code: 'explicit_confirmation_required',
    });
  }
  if (IN_FLIGHT_PLAN_RUNS.has(runId)) {
    throw new HttpError(409, PLAN_MESSAGES.executing, { code: 'plan_executing' });
  }
  IN_FLIGHT_PLAN_RUNS.add(runId);
  try {
    const group = precheckApprove(deps, runId);
    const stepIds = group.steps.map((step) => step.id);
    const result = await runApproveLoop(deps, stepIds, actor);
    const afterGroup = loadPlanGroup(deps.db, runId);
    const view = afterGroup ? buildPlanView(afterGroup) : buildPlanView(group);
    if (result.kind !== 'conflict_stop') {
      writePlanApprovedAudit(deps, runId, approvedAuditDetail(view, result), actor);
    }
    return view;
  } finally {
    IN_FLIGHT_PLAN_RUNS.delete(runId);
  }
}

/** 测试隔离：清空进程内单飞锁（仅测试使用）。 */
export function resetPlanLocksForTest(): void {
  IN_FLIGHT_PLAN_RUNS.clear();
}

export { transitionProposal };
