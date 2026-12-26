/*
 * 审批服务共享助手（Phase 1 批次 3，从 proposal-admin.ts 拆出满足行数上限）：
 * confirm 校验、可重试判定、claim 先行、提案审计写入（AC-11 / T11-02 / T11-04）。
 */
import { HttpError } from '../../../infra/errors.js';
import { PROPOSAL_AUDIT_ACTIONS, proposalAuditDetail } from './audit.js';
import {
  isRetryableFailure,
  proposalNumber,
  requiresConfirm,
  transitionProposal,
  type ProposalRow,
} from './state.js';
import type { ProposalAdminDeps } from './proposal-admin.js';

/** 系统取消（到期）审计：actor=system（助理裁决 5）。 */
export function writeSystemCancelAudit(deps: ProposalAdminDeps, fresh: ProposalRow): void {
  if (!deps.audit) return;
  try {
    deps.audit.write({
      action: PROPOSAL_AUDIT_ACTIONS.cancelled,
      targetType: 'ai_proposal',
      targetId: fresh.id,
      targetName: proposalNumber(fresh.id),
      detail: proposalAuditDetail(
        {
          numberText: proposalNumber(fresh.id),
          kind: fresh.kind,
          risk: fresh.risk,
          elevated: fresh.elevated === 1,
          targetType: fresh.target_type,
          toolName: fresh.tool_name,
          revision: fresh.proposal_revision,
          status: fresh.status,
        },
        { actor: 'system', reason: 'expired' },
      ),
      username: 'system',
    });
  } catch {
    deps.warn('到期取消审计写入失败', { proposal: proposalNumber(fresh.id) });
  }
}
export function writeAudit(
  deps: ProposalAdminDeps,
  action: string,
  row: ProposalRow,
  numberText: string,
  extra: Record<string, unknown> = {},
  request?: { ip?: string; requestId?: string },
): boolean {
  if (!deps.audit) return true;
  try {
    deps.audit.write({
      action,
      targetType: 'ai_proposal',
      targetId: row.id,
      targetName: numberText,
      detail: proposalAuditDetail(
        {
          numberText,
          kind: row.kind,
          risk: row.risk,
          elevated: row.elevated === 1,
          targetType: row.target_type,
          toolName: row.tool_name,
          revision: row.proposal_revision,
          status: row.status,
        },
        extra,
      ),
      username: row.decided_by ?? '',
      ip: request?.ip ?? '',
      requestId: request?.requestId ?? '',
    });
    return true;
  } catch {
    deps.warn('ai.proposal 审计写入失败', { proposal: numberText, action });
    return false;
  }
}
/** confirm 校验（T11-02）：严格布尔 true；缺失或非真 422，状态不变、不写审计。 */
export function assertConfirmAllowed(row: ProposalRow, confirm: unknown): void {
  if (requiresConfirm(row) && confirm !== true) {
    throw new HttpError(422, '该提案需要显式确认（confirm 必须为严格布尔 true）', {
      code: 'explicit_confirmation_required',
    });
  }
}
export function assertRetryable(row: ProposalRow): void {
  if (row.status === 'failed' && row.retryable !== 1 && !isRetryableFailure(row.failure_kind)) {
    throw new HttpError(409, '该失败类别不可重试，请重新生成提案', {
      code: 'proposal_revision_conflict',
    });
  }
}
/** claim 先行（T11-04）：条件更新为 executing 先于一切 await。 */
export function claimExecuting(
  deps: ProposalAdminDeps,
  id: number,
  actor: string,
  revision: number,
  retryClaim: boolean,
): { revision: number } {
  const applied = transitionProposal(deps.db, id, {
    from: retryClaim ? ['failed'] : ['pending', 'awaiting_approval'],
    to: 'executing',
    expectRevision: revision,
    actor,
    now: deps.now(),
    decided: true,
  });
  if (!applied.ok)
    throw new HttpError(409, '提案已被处理或版本号不匹配', { code: 'proposal_revision_conflict' });
  return { revision: applied.revision };
}
