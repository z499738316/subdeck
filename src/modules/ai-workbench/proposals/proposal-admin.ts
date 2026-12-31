/*
 * 提案审批服务（Phase 1 批次 3，从 service.ts 拆出满足行数上限）：
 * approve（claim 先行 + 同步执行链）/ reject / cancel；claim 先于一切 await（T11-04）；
 * confirm 只读提案行三列（T11-02）；每次迁移写审计（AC-11）。
 */
import { HttpError } from '../../../infra/errors.js';
import {
  executeApprovedProposal,
  convergeExecutingProposals,
  type ProposalCreator,
  type ProposalExecutorDeps,
} from './executors.js';
import {
  getProposal,
  PROPOSAL_STATUSES,
  proposalNumber,
  transitionProposal,
  type ProposalRow,
  type ProposalStatus,
} from './state.js';
import { PROPOSAL_AUDIT_ACTIONS } from './audit.js';

import {
  assertConfirmAllowed,
  assertRetryable,
  claimExecuting,
  writeAudit,
  writeSystemCancelAudit,
} from './proposal-audit-helpers.js';
import { viewOf, type ProposalView } from './proposal-view.js';
import { checkPlanStepOrder } from '../plans/plan-model.js';
import { PLAN_MESSAGES } from '../plans/constants.js';

// 视图投影（viewOf / 状态中文标签 / JSON 解析）拆至 proposal-view.ts；导出面保持不变。
export { PROPOSAL_STATUS_LABELS } from './proposal-view.js';

export interface ProposalAdminDeps {
  db: ProposalExecutorDeps['db'];
  audit?: {
    write(entry: {
      action: string;
      targetType: string;
      targetId?: number | null;
      targetName?: string;
      detail?: Record<string, unknown>;
      username?: string;
      ip?: string;
      requestId?: string;
    }): unknown;
  };
  now: () => number;
  warn: (message: string, fields?: Record<string, unknown>) => void;
  executor: ProposalExecutorDeps;
}

export interface ProposalServiceDeps {
  executor: ProposalExecutorDeps;
  creator: ProposalCreator;
  now: () => number;
  warn: (message: string, fields?: Record<string, unknown>) => void;
}

export interface ProposalAuditPort {
  write(entry: {
    action: string;
    targetType: string;
    targetId?: number | null;
    targetName?: string;
    detail?: Record<string, unknown>;
    username?: string;
    ip?: string;
    requestId?: string;
  }): unknown;
}

export interface ProposalActor {
  username: string;
  ip?: string;
  requestId?: string;
}

export interface ProposalAdminDeps {
  db: ProposalServiceDeps['executor']['db'];
  audit?: ProposalAuditPort;
  now: () => number;
  warn: (message: string, fields?: Record<string, unknown>) => void;
  /** 执行链依赖（approve 用）。 */
  executor: ProposalServiceDeps['executor'];
}

/** 脱敏回读（T14-04）：详情 payload/diff 已在写入侧脱敏；读取层不再改写。 */

function pendingCountOf(deps: ProposalAdminDeps): number {
  const row = deps.db
    .prepare(
      "SELECT COUNT(*) AS n FROM ai_workbench_proposals WHERE status IN ('pending','awaiting_approval','executing')",
    )
    .get() as { n: number };
  return Number(row.n);
}

/** 到期自动取消（助理裁决 5）：保留期之外的未决提案 → cancelled（actor=system，写审计）。 */
function autoCancelExpiredOf(deps: ProposalAdminDeps, maxAgeMs: number): number {
  const cutoff = deps.now() - maxAgeMs;
  const rows = deps.db
    .prepare(
      "SELECT id FROM ai_workbench_proposals WHERE status IN ('pending','awaiting_approval') AND created_at < ?",
    )
    .all(cutoff) as Array<{ id: number }>;
  let count = 0;
  for (const item of rows) {
    const row = getProposal(deps.db, item.id);
    if (!row) continue;
    const applied = transitionProposal(deps.db, item.id, {
      from: ['pending', 'awaiting_approval'],
      to: 'cancelled',
      expectRevision: row.proposal_revision,
      actor: 'system',
      now: deps.now(),
      decided: true,
    });
    if (!applied.ok) continue;
    const fresh = getProposal(deps.db, item.id);
    if (fresh) writeSystemCancelAudit(deps, fresh);
    count += 1;
  }
  return count;
}

/** 保留清理（AC-13 / T16-02）：只删到期终态提案；审计独立不删。 */
function cleanExpiredProposalsOf(
  deps: ProposalAdminDeps,
  maxAgeMs: number,
  batchLimit: number,
): { proposals: number } {
  const cutoff = deps.now() - maxAgeMs;
  const rows = deps.db
    .prepare(
      "SELECT id FROM ai_workbench_proposals WHERE status IN ('completed','failed','rejected','cancelled') AND created_at < ? LIMIT ?",
    )
    .all(cutoff, batchLimit) as Array<{ id: number }>;
  for (const item of rows)
    deps.db.prepare('DELETE FROM ai_workbench_proposals WHERE id = ?').run(item.id);
  return { proposals: rows.length };
}

/** run_events 保留清理（Q6 / 批次 2 移交）：删到期且终态运行的事件行。 */
function cleanExpiredRunEventsOf(
  deps: ProposalAdminDeps,
  maxAgeMs: number,
  batchLimit: number,
): { events: number } {
  const cutoff = deps.now() - maxAgeMs;
  const rows = deps.db
    .prepare(
      `SELECT e.id AS id FROM ai_workbench_run_events e
         JOIN ai_workbench_runs r ON r.id = e.run_id
        WHERE r.status <> 'running' AND e.created_at < ? LIMIT ?`,
    )
    .all(cutoff, batchLimit) as Array<{ id: number }>;
  for (const item of rows)
    deps.db.prepare('DELETE FROM ai_workbench_run_events WHERE id = ?').run(item.id);
  return { events: rows.length };
}

export interface ProposalApprovalActions {
  approve(
    id: number,
    input: { proposalRevision: number; confirm?: unknown },
    actor: ProposalActor,
  ): Promise<{ data: ProposalView }>;
  reject(
    id: number,
    input: { proposalRevision: number },
    actor: ProposalActor,
  ): { data: ProposalView };
  cancel(
    id: number,
    input: { proposalRevision: number },
    actor: ProposalActor,
  ): { data: ProposalView };
  list(input: {
    status?: string;
    conversationId?: number;
    runId?: number;
    limit: number;
    cursor?: number;
  }): {
    data: ProposalView[];
    nextCursor: number | null;
  };
  detail(id: number): ProposalView | undefined;
  pendingCount(): number;
  autoCancelExpired(maxAgeMs: number): number;
  cleanExpiredProposals(maxAgeMs: number, batchLimit: number): { proposals: number };
  cleanExpiredRunEvents(maxAgeMs: number, batchLimit: number): { events: number };
  convergeExecuting(): number;
}

/** 确认校验（T11-02）：严格布尔 true；缺失或非真 422，状态不变、不写审计。 */
/** claim 先行（T11-04）：条件更新为 executing 先于一切 await。 */
function transitionAndAudit(
  deps: ProposalAdminDeps,
  id: number,
  from: readonly ProposalStatus[],
  to: ProposalStatus,
  revision: number,
  action: string,
  actor: ProposalActor,
): ProposalRow {
  const applied = transitionProposal(deps.db, id, {
    from,
    to,
    expectRevision: revision,
    actor: actor.username,
    now: deps.now(),
    decided: true,
  });
  if (!applied.ok)
    throw new HttpError(409, '提案已被处理或版本号不匹配', { code: 'proposal_revision_conflict' });
  const fresh = getProposal(deps.db, id) as ProposalRow;
  writeAudit(
    deps,
    action,
    fresh,
    proposalNumber(id),
    {},
    {
      ip: actor.ip ?? '',
      requestId: actor.requestId ?? '',
    },
  );
  return fresh;
}

/** 计划停点取消（R-26）：pending / awaiting_approval → cancelled，actor=管理员，写取消审计（带封闭 extra）。 */
export function cancelProposalForPlanStop(
  deps: ProposalAdminDeps,
  id: number,
  actor: ProposalActor,
  stoppedAtStep: number,
): boolean {
  const row = getProposal(deps.db, id);
  if (!row) return false;
  if (row.status !== 'pending' && row.status !== 'awaiting_approval') return false;
  const applied = transitionProposal(deps.db, id, {
    from: ['pending', 'awaiting_approval'],
    to: 'cancelled',
    expectRevision: row.proposal_revision,
    actor: actor.username,
    now: deps.now(),
    decided: true,
  });
  if (!applied.ok) return false;
  const fresh = getProposal(deps.db, id);
  if (!fresh) return false;
  writeAudit(
    deps,
    PROPOSAL_AUDIT_ACTIONS.cancelled,
    fresh,
    proposalNumber(id),
    { reason: 'plan_stopped', stoppedAtStep },
    { ip: actor.ip ?? '', requestId: actor.requestId ?? '' },
  );
  return true;
}

/** 单张提案批准：confirm → claim → 执行链 → 终态视图（T11-02 / T11-04）。 */
async function approveOne(
  deps: ProposalAdminDeps,
  id: number,
  input: { proposalRevision: number; confirm?: unknown },
  actor: ProposalActor,
): Promise<{ data: ProposalView }> {
  const row = getProposal(deps.db, id);
  if (!row) throw new HttpError(404, '提案不存在', { code: 'not_found' });
  // 计划内步骤的服务端顺序与停点校验（claimExecuting 之前、同一段同步代码）：
  // 第 k 步可批准 ⇔ 第 1…k−1 步全部 completed ∧ 计划内无 failed / rejected / cancelled。
  const order = checkPlanStepOrder(deps.db, row);
  if (order === 'plan_stopped') {
    throw new HttpError(409, PLAN_MESSAGES.stopped, { code: 'plan_stopped' });
  }
  if (order === 'plan_step_blocked') {
    throw new HttpError(409, PLAN_MESSAGES.stepBlocked, { code: 'plan_step_blocked' });
  }
  assertConfirmAllowed(row, input.confirm);
  assertRetryable(row);
  const claim = claimExecuting(
    deps,
    id,
    actor.username,
    input.proposalRevision,
    row.status === 'failed',
  );
  writeAudit(
    deps,
    PROPOSAL_AUDIT_ACTIONS.approved,
    getProposal(deps.db, id) as ProposalRow,
    proposalNumber(id),
    {},
    { ip: actor.ip ?? '', requestId: actor.requestId ?? '' },
  );
  await executeApprovedProposal(deps.executor, id, actor.username, claim.revision);
  const fresh = getProposal(deps.db, id) as ProposalRow;
  return { data: viewOf(fresh, true) };
}

/** 提案列表下推查询（R1）：status / conversationId / runId 可组合；游标分页语义不变。 */
function listQuery(
  deps: ProposalAdminDeps,
  input: {
    status?: string;
    conversationId?: number;
    runId?: number;
    limit: number;
    cursor?: number;
  },
): { data: ProposalView[]; nextCursor: number | null } {
  const where: string[] = [];
  const params: Array<string | number> = [];
  if (input.status && PROPOSAL_STATUSES.includes(input.status as ProposalStatus)) {
    where.push('status = ?');
    params.push(input.status);
  }
  if (input.conversationId !== undefined) {
    where.push('conversation_id = ?');
    params.push(input.conversationId);
  }
  if (input.runId !== undefined) {
    where.push('run_id = ?');
    params.push(input.runId);
  }
  if (input.cursor !== undefined) {
    where.push('id < ?');
    params.push(input.cursor);
  }
  const rows = deps.db
    .prepare(
      `SELECT id FROM ai_workbench_proposals WHERE ${where.join(' AND ') || '1 = 1'} ORDER BY id DESC LIMIT ?`,
    )
    .all(...params, input.limit + 1) as Array<{ id: number }>;
  const page = rows.slice(0, input.limit);
  return {
    data: page.map((row) => viewOf(getProposal(deps.db, row.id) as ProposalRow, true)),
    nextCursor: rows.length > input.limit ? page[page.length - 1].id : null,
  };
}

export function createProposalApprovalService(deps: ProposalAdminDeps): ProposalApprovalActions {
  return {
    list: (input) => listQuery(deps, input),
    detail(id) {
      const row = getProposal(deps.db, id);
      return row ? viewOf(row, true) : undefined;
    },
    approve: (id, input, actor) => approveOne(deps, id, input, actor),
    reject: (id, input, actor) => {
      const row = getProposal(deps.db, id);
      if (!row) throw new HttpError(404, '提案不存在', { code: 'not_found' });
      const fresh = transitionAndAudit(
        deps,
        id,
        ['awaiting_approval'],
        'rejected',
        input.proposalRevision,
        PROPOSAL_AUDIT_ACTIONS.rejected,
        actor,
      );
      return { data: viewOf(fresh, true) };
    },
    cancel: (id, input, actor) => {
      const row = getProposal(deps.db, id);
      if (!row) throw new HttpError(404, '提案不存在', { code: 'not_found' });
      const fresh = transitionAndAudit(
        deps,
        id,
        ['pending'],
        'cancelled',
        input.proposalRevision,
        PROPOSAL_AUDIT_ACTIONS.cancelled,
        actor,
      );
      return { data: viewOf(fresh, true) };
    },
    pendingCount: () => pendingCountOf(deps),
    autoCancelExpired: (maxAgeMs: number) => autoCancelExpiredOf(deps, maxAgeMs),
    cleanExpiredProposals: (maxAgeMs: number, batchLimit: number) =>
      cleanExpiredProposalsOf(deps, maxAgeMs, batchLimit),
    cleanExpiredRunEvents: (maxAgeMs: number, batchLimit: number) =>
      cleanExpiredRunEventsOf(deps, maxAgeMs, batchLimit),
    convergeExecuting: () => convergeExecutingProposals(deps.executor),
  };
}
