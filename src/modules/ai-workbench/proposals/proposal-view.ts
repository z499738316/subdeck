/*
 * 提案视图投影（批次 4 修复口径，从 proposal-admin.ts 拆出满足文件行数上限）：
 * 契约 AiWorkbenchProposalView 是 camelCase 封闭形状，且 payload/diff/origin/exec_result
 * 落库为 JSON 文本——响应必须显式投影并解析，不能展开原始行（required 字段缺失会让
 * 响应序列化抛错 → 500）。与 proposals/service.ts 的 viewOf 同一形状；
 * Phase 4 批 1（通道 A）：列表投影同样带回 execResult（终态结果说明，已脱敏）。
 */
import { displayRedactionText } from '../../../shared/version-redaction.js';
import { proposalNumber, requiresConfirm, type ProposalRow } from './state.js';

export const PROPOSAL_STATUS_LABELS: Readonly<Record<string, string>> = Object.freeze({
  pending: '待确认',
  awaiting_approval: '待审批',
  executing: '执行中',
  completed: '执行完成',
  failed: '执行失败',
  rejected: '拒绝',
  cancelled: '取消',
});

/** 审批返回的提案视图（结构子集；完整视图由 service.detail/list 统一投影）。 */
export interface ProposalView {
  id: number;
  status: string;
  proposalRevision: number;
  [key: string]: unknown;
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

export function viewOf(row: ProposalRow, detail: boolean): ProposalView {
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
