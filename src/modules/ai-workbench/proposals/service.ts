/*
 * 提案域服务门面（Phase 1 批次 3）：视图投影 + 列表查询 + 审批/清理委托。
 * 状态迁移与执行链在 state.ts / proposal-admin.ts / executors.ts（T11-01 单点）。
 */
import {
  PROPOSALS_PENDING_GLOBAL_LIMIT,
  convergeExecutingProposals,
  type ProposalExecutorDeps,
} from './executors.js';
import {
  getProposal,
  PROPOSAL_STATUSES,
  proposalNumber,
  requiresConfirm,
  type ProposalRow,
  type ProposalStatus,
} from './state.js';
import { createProposalApprovalService } from './proposal-admin.js';
import { displayRedactionText } from '../../../shared/version-redaction.js';

export interface ProposalView {
  id: number;
  number: string;
  runId: number | null;
  conversationId: number | null;
  toolName: string;
  kind: string;
  targetType: string;
  targetId: string | null;
  title: string;
  payload: unknown;
  diff: unknown;
  summary: string;
  origin: unknown;
  risk: string;
  elevated: boolean;
  status: string;
  statusLabel: string;
  proposalRevision: number;
  failureKind: string | null;
  retryable: boolean;
  attempts: number;
  requiresConfirm: boolean;
  snapshotReserved: boolean;
  snapshotSize: number | null;
  snapshotTakenAt: number | null;
  decidedBy: string | null;
  decidedAt: number | null;
  executedAt: number | null;
  execResult: unknown;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
}

export const PROPOSAL_STATUS_LABELS: Readonly<Record<string, string>> = Object.freeze({
  pending: '待确认',
  awaiting_approval: '待审批',
  executing: '执行中',
  completed: '执行完成',
  failed: '执行失败',
  rejected: '拒绝',
  cancelled: '取消',
});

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

function parseJsonOrNull(text: string | null): unknown {
  if (!text) return null;
  try {
    // 展示层把内部脱敏标记映射为可读占位（••••），不向 HTTP 响应暴露内部标记。
    return JSON.parse(displayRedactionText(text)) as unknown;
  } catch {
    return null;
  }
}

function viewOf(row: ProposalRow, detail: boolean): ProposalView {
  return {
    id: row.id,
    number: proposalNumber(row.id),
    runId: row.run_id,
    conversationId: row.conversation_id,
    toolName: row.tool_name,
    kind: row.kind,
    targetType: row.target_type,
    targetId: row.target_id,
    title: row.title,
    payload: parseJsonOrNull(row.payload),
    diff: parseJsonOrNull(row.diff_json),
    summary: row.summary,
    origin: parseJsonOrNull(row.origin),
    risk: row.risk,
    elevated: row.elevated === 1,
    status: row.status,
    statusLabel: PROPOSAL_STATUS_LABELS[row.status] ?? row.status,
    proposalRevision: row.proposal_revision,
    failureKind: row.failure_kind,
    retryable: row.retryable === 1,
    attempts: row.attempts,
    requiresConfirm: requiresConfirm(row),
    snapshotReserved: row.snapshot_json !== null,
    snapshotSize: row.snapshot_size,
    snapshotTakenAt: row.snapshot_taken_at,
    decidedBy: row.decided_by,
    decidedAt: row.decided_at,
    executedAt: row.executed_at,
    execResult: detail ? parseJsonOrNull(row.exec_result) : null,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function listQuery(
  deps: ProposalAdminDeps,
  input: { status?: string; conversationId?: number; limit: number; cursor?: number },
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

export function createProposalAdminService(deps: ProposalAdminDeps) {
  const admin = createProposalApprovalService(deps);
  return {
    list: (input: { status?: string; conversationId?: number; limit: number; cursor?: number }) =>
      listQuery(deps, input),
    detail(id: number): ProposalView | undefined {
      const row = getProposal(deps.db, id);
      return row ? viewOf(row, true) : undefined;
    },
    approve: (
      id: number,
      input: { proposalRevision: number; confirm?: unknown },
      actor: { username: string; ip?: string; requestId?: string },
    ) => admin.approve(id, input, actor),
    reject: (
      id: number,
      input: { proposalRevision: number },
      actor: { username: string; ip?: string; requestId?: string },
    ) => admin.reject(id, input, actor),
    cancel: (
      id: number,
      input: { proposalRevision: number },
      actor: { username: string; ip?: string; requestId?: string },
    ) => admin.cancel(id, input, actor),
    pendingCount: () => admin.pendingCount(),
    pendingLimit: PROPOSALS_PENDING_GLOBAL_LIMIT,
    convergeExecuting: () => convergeExecutingProposals(deps.executor),
    autoCancelExpired: (maxAgeMs: number) => admin.autoCancelExpired(maxAgeMs),
    cleanExpiredProposals: (maxAgeMs: number, batchLimit: number) =>
      admin.cleanExpiredProposals(maxAgeMs, batchLimit),
    viewOfRow: (id: number) => {
      const row = getProposal(deps.db, id);
      return row ? viewOf(row, true) : undefined;
    },
    cleanExpiredRunEvents: (maxAgeMs: number, batchLimit: number) =>
      admin.cleanExpiredRunEvents(maxAgeMs, batchLimit),
  };
}

export type ProposalAdminService = ReturnType<typeof createProposalAdminService>;
