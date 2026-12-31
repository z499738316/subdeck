/*
 * 执行失败收尾（Phase 1 批次 3，从 executors.ts 拆出满足行数上限）：
 * 失败统一入口 finishFailure；删除类失败后清除未生效快照（返工 M-2 / 取舍 7）。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import {
  sanitizeForStore,
  PROPOSAL_PAYLOAD_MAX_BYTES,
  writeProposalAudit,
} from './proposal-create.js';
import { PROPOSAL_AUDIT_ACTIONS } from './audit.js';
import {
  FAILURE_SNAPSHOT_TOO_LARGE,
  FAILURE_TARGET_CHANGED,
  getProposal,
  transitionProposal,
  type ProposalRow,
} from './state.js';

export interface ChainContext {
  deps: {
    db: PlatformDatabase;
    audit?: { write(entry: Record<string, unknown>): unknown };
    warn: (message: string, fields?: Record<string, unknown>) => void;
    now: () => number;
    domains: Record<string, unknown>;
    reloadCapability: (
      toolName: string,
    ) => { enabled: number; stale: number; schema_hash: string; input_schema: string } | undefined;
  };
  row: ProposalRow;
  numberText: string;
  actor: string;
  revision: number;
  startedAt: number;
}

export interface ChainDeps {
  db: PlatformDatabase;
  audit?: { write(entry: Record<string, unknown>): unknown };
  warn: (message: string, fields?: Record<string, unknown>) => void;
  now: () => number;
}

export interface FinishFailureInput {
  failureKind: string;
  retryable: boolean;
  message: string;
}

export interface ChainDeps {
  db: PlatformDatabase;
  audit?: { write(entry: Record<string, unknown>): unknown };
  warn: (message: string, fields?: Record<string, unknown>) => void;
  now: () => number;
}

export interface FinishFailureInput {
  failureKind: string;
  retryable: boolean;
  message: string;
}

/** 业务失败 / 结果未知时清除快照（取舍 7：未生效快照不留存，避免误导「可恢复」）。 */
export function clearSnapshot(deps: ChainDeps, proposalId: number): void {
  deps.db
    .prepare(
      'UPDATE ai_workbench_proposals SET snapshot_json = NULL, snapshot_size = NULL, snapshot_taken_at = NULL WHERE id = ?',
    )
    .run(proposalId);
}

const SNAPSHOT_FALLBACK_TOOLS = new Set(['adopt_output_draft', 'remove_tvbox_sites']);

/**
 * 失败收尾是否需要清除未生效快照（M-02）：覆盖所有会拍快照的域——
 * 域声明 `snapshotPolicy`（delete / update，如 adopt 的修改类快照与 TVBox 批量删除）
 * 或兜底判定 `kind IN ('delete','batch')` / adopt 工具名，避免异常路径残留快照。
 */
function clearsSnapshotOnFailure(ctx: ChainContext): boolean {
  const domain = ctx.deps.domains[ctx.row.tool_name] as
    { snapshotPolicy?: string; kind?: string } | undefined;
  const policy = domain?.snapshotPolicy ?? (domain?.kind === 'delete' ? 'delete' : 'none');
  if (policy === 'delete' || policy === 'update') return true;
  return (
    ctx.row.kind === 'delete' ||
    ctx.row.kind === 'batch' ||
    SNAPSHOT_FALLBACK_TOOLS.has(ctx.row.tool_name)
  );
}

/** 失败统一收尾（返工 M-2 / M-02）：先清未生效快照（所有会拍快照的域），再条件迁移 + exec_failed 审计。 */
export function finishFailure(
  ctx: ChainContext,
  input: FinishFailureInput,
): { status: string; errorCode?: string } {
  // 会拍快照的域失败后快照为未生效 → 清除（快照失败本身无快照可清，幂等）。
  if (clearsSnapshotOnFailure(ctx)) clearSnapshot(ctx.deps, ctx.row.id);
  const execResult = sanitizeForStore(
    { ok: false, failureKind: input.failureKind, message: input.message },
    PROPOSAL_PAYLOAD_MAX_BYTES,
    '执行结果',
  );
  const applied = transitionProposal(ctx.deps.db, ctx.row.id, {
    from: ['executing'],
    to: 'failed',
    expectRevision: ctx.revision,
    actor: ctx.actor,
    now: ctx.deps.now(),
    execResult,
    failureKind: input.failureKind,
    retryable: input.retryable,
    decided: true,
  });
  if (!applied.ok) return { status: 'failed', errorCode: applied.code };
  const fresh = getProposal(ctx.deps.db, ctx.row.id);
  if (fresh) {
    writeProposalAudit(
      ctx.deps,
      PROPOSAL_AUDIT_ACTIONS.execFailed,
      fresh,
      ctx.numberText,
      ctx.actor,
      {
        failureKind: input.failureKind,
      },
    );
  }
  return {
    status: 'failed',
    errorCode:
      input.failureKind === FAILURE_SNAPSHOT_TOO_LARGE
        ? 'snapshot_too_large'
        : input.failureKind === FAILURE_TARGET_CHANGED
          ? 'target_revision_conflict'
          : undefined,
  };
}
