/*
 * 计划派生模型（Phase 4 批 6，01 §4.3-a / d / f）：
 * - 计划识别：run.source='conversation' ∧ conversation_id 非空 ∧ proposal.origin 恰一元素
 *   `{ tool:'propose_plan', seq:正整数 }`；同一计划 = 同 run_id + 同 seq（解析后数值相等）；
 *   seq=0 / 缺 origin / 解析失败 / 触发器来源运行一律非计划；
 * - 计划状态 6 态纯派生（stopped 仅当存在 failed；cancelled 当无 failed 且存在 rejected/cancelled；
 *   partial 当 ≥1 completed 且无 failed/rejected/cancelled 且其余待处理）；
 * - PlanView 封闭字段：不返回 payload / diff / 快照；步骤序号 = 提案 id 升序（清理后保持相对顺序）。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import {
  getProposal,
  proposalNumber,
  requiresConfirm,
  type ProposalRow,
  type ProposalStatus,
} from '../proposals/state.js';
import { PROPOSAL_STATUS_LABELS } from '../proposals/proposal-view.js';
import { PLAN_STATUS_LABELS, PLAN_REF_SLOTS, type PlanStatus } from './constants.js';

export interface PlanRunRow {
  id: number;
  source: string;
  conversation_id: number | null;
  status: string;
}

export interface PlanOriginEntry {
  tool: string;
  seq: number;
  objectTypes: string[];
}

export function parseOrigin(text: unknown): PlanOriginEntry[] | null {
  if (typeof text !== 'string' || text === '') return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const out: PlanOriginEntry[] = [];
  for (const item of parsed) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) return null;
    const record = item as Record<string, unknown>;
    if (typeof record.tool !== 'string') return null;
    if (typeof record.seq !== 'number' || !Number.isInteger(record.seq)) return null;
    const objectTypes = Array.isArray(record.objectTypes)
      ? record.objectTypes.filter((value): value is string => typeof value === 'string')
      : [];
    out.push({ tool: record.tool, seq: record.seq, objectTypes });
  }
  return out;
}

/** 计划标记：origin 恰一元素且 tool='propose_plan'、seq 为正整数。 */
export function planSeqOfRow(row: Pick<ProposalRow, 'origin'>): number | null {
  const origin = parseOrigin(row.origin);
  if (!origin || origin.length !== 1) return null;
  const entry = origin[0];
  if (entry.tool !== 'propose_plan') return null;
  if (!Number.isInteger(entry.seq) || entry.seq <= 0) return null;
  return entry.seq;
}

export function isPlanMarkedRow(row: Pick<ProposalRow, 'origin'>): boolean {
  return planSeqOfRow(row) !== null;
}

export function loadPlanRunRow(db: PlatformDatabase, runId: number): PlanRunRow | undefined {
  if (!Number.isInteger(runId) || runId <= 0) return undefined;
  return db
    .prepare('SELECT id, source, conversation_id, status FROM ai_workbench_runs WHERE id = ?')
    .get(runId) as PlanRunRow | undefined;
}

export interface PlanGroup {
  run: PlanRunRow;
  seq: number;
  steps: ProposalRow[];
}

/** 读取某个运行的计划（仅对话来源运行；无计划返回 null）。 */
export function loadPlanGroup(db: PlatformDatabase, runId: number): PlanGroup | null {
  const run = loadPlanRunRow(db, runId);
  if (!run) return null;
  if (run.source !== 'conversation' || run.conversation_id === null) return null;
  const ids = db
    .prepare('SELECT id FROM ai_workbench_proposals WHERE run_id = ? ORDER BY id ASC')
    .all(runId) as Array<{ id: number }>;
  const marked: Array<{ row: ProposalRow; seq: number }> = [];
  for (const item of ids) {
    const row = getProposal(db, Number(item.id));
    if (!row) continue;
    const seq = planSeqOfRow(row);
    if (seq !== null) marked.push({ row, seq });
  }
  if (marked.length === 0) return null;
  const seq = marked[0].seq;
  const steps = marked.filter((item) => item.seq === seq).map((item) => item.row);
  if (steps.length === 0) return null;
  return { run, seq, steps };
}

/** 读取提案所属的计划组与它在计划中的位置（非计划提案返回 null）。 */
export function planPositionOf(
  db: PlatformDatabase,
  row: ProposalRow,
): { group: PlanGroup; index: number } | null {
  const seq = planSeqOfRow(row);
  if (seq === null || row.run_id === null) return null;
  const group = loadPlanGroup(db, row.run_id);
  if (!group || group.seq !== seq) return null;
  const index = group.steps.findIndex((item) => item.id === row.id);
  if (index < 0) return null;
  return { group, index };
}

function parsePayloadObject(row: ProposalRow): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(row.payload);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** 引用槽位记号：返回被引用的步骤序号（正整数），否则 null。 */
export function refStepOfRow(row: ProposalRow): number | null {
  const payload = parsePayloadObject(row);
  if (!payload) return null;
  for (const slot of PLAN_REF_SLOTS) {
    if (slot.tool !== row.tool_name) continue;
    const segments = slot.path.split('.');
    let cursor: unknown = payload;
    for (const segment of segments) {
      if (typeof cursor !== 'object' || cursor === null || Array.isArray(cursor)) {
        cursor = undefined;
        break;
      }
      cursor = (cursor as Record<string, unknown>)[segment];
    }
    if (typeof cursor === 'object' && cursor !== null && !Array.isArray(cursor)) {
      const keys = Object.keys(cursor as Record<string, unknown>);
      const token = cursor as Record<string, unknown>;
      if (
        keys.length === 1 &&
        keys[0] === '$step' &&
        typeof token.$step === 'number' &&
        Number.isInteger(token.$step) &&
        token.$step > 0
      ) {
        return token.$step;
      }
    }
  }
  return null;
}

export interface PlanStepView {
  stepNo: number;
  proposalId: number;
  number: string;
  toolName: string;
  title: string;
  status: ProposalStatus;
  statusLabel: string;
  kind: string;
  risk: string;
  elevated: boolean;
  requiresConfirm: boolean;
  hasRefs: boolean;
  dependsOnStep: number | null;
  dryRunDeferred: boolean;
  retryable: boolean;
  summary: string;
}

export interface PlanView {
  runId: number;
  seq: number;
  status: PlanStatus;
  statusLabel: string;
  stepCount: number;
  executedCount: number;
  steps: PlanStepView[];
  canApproveAll: boolean;
  blockedReason?: 'run_active' | 'nothing_pending' | 'stopped_at_step' | 'executing';
  retryableStep?: number;
}

function stepViewOf(row: ProposalRow, stepNo: number): PlanStepView {
  const refStep = refStepOfRow(row);
  return {
    stepNo,
    proposalId: row.id,
    number: proposalNumber(row.id),
    toolName: row.tool_name,
    title: row.title,
    status: row.status,
    statusLabel: PROPOSAL_STATUS_LABELS[row.status] ?? row.status,
    kind: row.kind,
    risk: row.risk,
    elevated: row.elevated === 1,
    requiresConfirm: requiresConfirm(row),
    hasRefs: refStep !== null,
    dependsOnStep: refStep,
    dryRunDeferred: refStep !== null,
    retryable: row.status === 'failed' && row.retryable === 1,
    summary: row.summary,
  };
}

function statusOf(steps: PlanStepView[]): {
  status: PlanStatus;
  statusLabel: string;
  failedIndex: number | null;
  completedCount: number;
  pendingCount: number;
} {
  const completedCount = steps.filter((step) => step.status === 'completed').length;
  const pendingCount = steps.filter(
    (step) => step.status === 'pending' || step.status === 'awaiting_approval',
  ).length;
  const failedIndex = steps.findIndex((step) => step.status === 'failed');
  const hasRejectedOrCancelled = steps.some(
    (step) => step.status === 'rejected' || step.status === 'cancelled',
  );
  const hasExecuting = steps.some((step) => step.status === 'executing');
  let status: PlanStatus;
  if (hasExecuting) status = 'executing';
  else if (steps.length > 0 && completedCount === steps.length) status = 'completed';
  else if (failedIndex >= 0) status = 'stopped';
  else if (hasRejectedOrCancelled) status = 'cancelled';
  else if (completedCount >= 1 && pendingCount > 0) status = 'partial';
  else status = 'pending';
  let statusLabel: string;
  if (status === 'partial') {
    statusLabel = PLAN_STATUS_LABELS.partial.replace('{n}', String(completedCount));
  } else if (status === 'stopped') {
    statusLabel = PLAN_STATUS_LABELS.stopped.replace('{n}', String(failedIndex + 1));
  } else {
    statusLabel = PLAN_STATUS_LABELS[status];
  }
  return {
    status,
    statusLabel,
    failedIndex: failedIndex >= 0 ? failedIndex : null,
    completedCount,
    pendingCount,
  };
}

/** 由计划组派生 PlanView（纯函数，不写库）。 */
export function buildPlanView(group: PlanGroup): PlanView {
  const steps = group.steps.map((row, index) => stepViewOf(row, index + 1));
  const derived = statusOf(steps);
  const hasFailed = derived.failedIndex !== null;
  const hasRejected = steps.some((step) => step.status === 'rejected');
  const hasCancelled = steps.some((step) => step.status === 'cancelled');
  const hasExecuting = steps.some((step) => step.status === 'executing');
  const runActive = group.run.status === 'running';
  const canApproveAll =
    !runActive &&
    !hasFailed &&
    !hasRejected &&
    !hasCancelled &&
    derived.pendingCount >= 1 &&
    !hasExecuting;
  let blockedReason: PlanView['blockedReason'];
  if (!canApproveAll) {
    if (runActive) blockedReason = 'run_active';
    else if (hasExecuting) blockedReason = 'executing';
    else if (hasFailed || hasRejected || hasCancelled) blockedReason = 'stopped_at_step';
    else if (derived.pendingCount === 0) blockedReason = 'nothing_pending';
  }
  const failedStep = derived.failedIndex === null ? null : (steps[derived.failedIndex] ?? null);
  const retryableStep =
    derived.status === 'stopped' && failedStep !== null && failedStep.retryable
      ? failedStep.stepNo
      : undefined;
  return {
    runId: group.run.id,
    seq: group.seq,
    status: derived.status,
    statusLabel: derived.statusLabel,
    stepCount: steps.length,
    executedCount: derived.completedCount,
    steps,
    canApproveAll,
    ...(blockedReason === undefined ? {} : { blockedReason }),
    ...(retryableStep === undefined ? {} : { retryableStep }),
  };
}

export type OrderCheck = 'ok' | 'plan_step_blocked' | 'plan_stopped';

/**
 * 单步批准的服务端顺序与停点校验（approveOne 内、claimExecuting 之前）：
 * 第 k 步可批准 ⇔ 第 1…k−1 步全部 completed ∧ 计划内无 failed / rejected / cancelled；
 * 可重试失败步骤（当前步骤自身 failed 且 retryable）允许在无其它阻断时重批。
 */
export function checkPlanStepOrder(db: PlatformDatabase, row: ProposalRow): OrderCheck {
  const position = planPositionOf(db, row);
  if (!position) return 'ok';
  const { group, index } = position;
  const blockers = group.steps.filter((item) => {
    if (item.status !== 'failed' && item.status !== 'rejected' && item.status !== 'cancelled') {
      return false;
    }
    if (item.id === row.id && row.status === 'failed') return false;
    return true;
  });
  if (blockers.length > 0) return 'plan_stopped';
  const preceding = group.steps.slice(0, index);
  if (preceding.some((item) => item.status !== 'completed')) return 'plan_step_blocked';
  return 'ok';
}
