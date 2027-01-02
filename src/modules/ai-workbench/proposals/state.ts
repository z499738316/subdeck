/*
 * 提案状态机（Phase 1 批次 3，T11-01 / M4 红线）：全仓唯一允许 UPDATE
 * ai_workbench_proposals.status 的模块。
 * - 九条合法迁移逐条实现；其余组合一律拒绝（零写入、零审计）；
 * - 每次迁移 proposal_revision +1（乐观锁，请求必须携带当前值）；
 * - 系统迁移恰两处：启动收敛（executing → failed，决定人 system）、到期自动取消（未决 → cancelled）。
 */
import { randomUUID } from 'node:crypto';
import type { PlatformDatabase } from '../../../types/db.js';

export const PROPOSAL_STATUSES = [
  'pending',
  'awaiting_approval',
  'executing',
  'completed',
  'failed',
  'rejected',
  'cancelled',
] as const;
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];

export const PROPOSAL_KINDS = [
  'create',
  'update',
  'delete',
  'toggle',
  'merge',
  'batch',
  'config',
] as const;
export type ProposalKind = (typeof PROPOSAL_KINDS)[number];

export const FAILURE_INTERRUPTED = 'interrupted';
export const FAILURE_TARGET_CHANGED = 'target_changed';
export const FAILURE_TARGET_MISSING = 'target_missing';
export const FAILURE_SNAPSHOT_TOO_LARGE = 'snapshot_too_large';
export const FAILURE_SNAPSHOT_RESIDUE = 'snapshot_residue';
export const FAILURE_VALIDATION = 'validation_failed';
export const FAILURE_PAYLOAD_SANITIZED = 'payload_sanitized';
export const FAILURE_CAPABILITY_DISABLED = 'capability_disabled';
export const FAILURE_ENGINE_UNAVAILABLE = 'engine_unavailable';
export const FAILURE_EXEC_TIMEOUT = 'exec_timeout';
/** 可重试失败类别（T13-05：创建与删除类操作不可重试；启停 / 配置以绝对目标值表达可重试）。 */
export const RETRYABLE_FAILURES: ReadonlySet<string> = new Set([FAILURE_ENGINE_UNAVAILABLE]);

export function isRetryableFailure(failureKind: string | null): boolean {
  return failureKind !== null && RETRYABLE_FAILURES.has(failureKind);
}

/** 需要显式确认的提案（只读提案行三列，T11-02）。 */
export function requiresConfirm(row: { risk: string; elevated: number; kind: string }): boolean {
  return row.risk === 'delete' || Number(row.elevated) === 1 || row.kind === 'batch';
}

export interface ProposalRow {
  id: number;
  number_text: string;
  run_id: number | null;
  conversation_id: number | null;
  tool_name: string;
  operation_id: string;
  method: string;
  path: string;
  capability_hash: string;
  kind: ProposalKind;
  target_type: string;
  target_id: string | null;
  target_revision: number | null;
  target_fingerprint: string | null;
  title: string;
  payload: string;
  diff_json: string | null;
  summary: string;
  risk: string;
  elevated: number;
  status: ProposalStatus;
  proposal_revision: number;
  failure_kind: string | null;
  retryable: number;
  attempts: number;
  origin: string;
  snapshot_json: string | null;
  snapshot_size: number | null;
  snapshot_taken_at: number | null;
  decided_by: string | null;
  decided_at: number | null;
  executed_at: number | null;
  exec_result: string | null;
  created_by: string;
  created_at: number;
  updated_at: number;
}

const COLUMN_LIST =
  'id, number_text, run_id, conversation_id, tool_name, operation_id, method, path, capability_hash, kind, target_type, target_id, target_revision, target_fingerprint, title, payload, diff_json, summary, risk, elevated, status, proposal_revision, failure_kind, retryable, attempts, origin, snapshot_json, snapshot_size, snapshot_taken_at, decided_by, decided_at, executed_at, exec_result, created_by, created_at, updated_at';

export function getProposal(db: PlatformDatabase, id: number): ProposalRow | undefined {
  return db.prepare(`SELECT ${COLUMN_LIST} FROM ai_workbench_proposals WHERE id = ?`).get(id) as
    ProposalRow | undefined;
}

export interface TransitionInput {
  from: readonly ProposalStatus[];
  to: ProposalStatus;
  /** 请求携带的提案版本号；不匹配即 409（乐观锁）。 */
  expectRevision: number;
  actor: string;
  now: number;
  /** 失败类别（→ failed 时必带）。 */
  failureKind?: string | null;
  retryable?: boolean;
  /** 执行结果（JSON 文本，已脱敏）。 */
  execResult?: string | null;
  /** 是否落 decided_by / decided_at。 */
  decided?: boolean;
}

export type TransitionResult =
  | { ok: true; revision: number }
  | { ok: false; code: 'not_found' | 'revision_conflict' | 'illegal_transition' };

/**
 * 条件状态迁移（T11-01 / T11-03）：WHERE 含状态集合与版本号；影响行数 1 才写其余字段。
 * 这是全仓唯一 UPDATE status 的位置（静态断言锁定）。
 */
export function transitionProposal(
  db: PlatformDatabase,
  id: number,
  input: TransitionInput,
): TransitionResult {
  const row = getProposal(db, id);
  if (!row) return { ok: false, code: 'not_found' };
  if (!input.from.includes(row.status)) return { ok: false, code: 'illegal_transition' };
  if (row.proposal_revision !== input.expectRevision) {
    return { ok: false, code: 'revision_conflict' };
  }
  const placeholders = input.from.map(() => '?').join(', ');
  const claim = db
    .prepare(
      `UPDATE ai_workbench_proposals
          SET status = ?, proposal_revision = proposal_revision + 1, updated_at = ?
        WHERE id = ? AND status IN (${placeholders}) AND proposal_revision = ?`,
    )
    .run(input.to, input.now, id, ...input.from, input.expectRevision);
  if (Number(claim.changes) !== 1) return { ok: false, code: 'revision_conflict' };
  const sets: string[] = [];
  const values: Array<string | number | null> = [];
  if (input.to === 'failed') {
    sets.push('failure_kind = ?', 'retryable = ?');
    values.push(input.failureKind ?? null, input.retryable ? 1 : 0);
  }
  if (input.execResult !== undefined) {
    sets.push('exec_result = ?');
    values.push(input.execResult);
  }
  if (input.decided) {
    sets.push('decided_by = ?', 'decided_at = ?');
    values.push(input.actor, input.now);
  }
  if (input.to === 'completed') {
    sets.push('executed_at = ?', 'attempts = attempts + 1');
    values.push(input.now);
  }
  if (sets.length > 0) {
    db.prepare(`UPDATE ai_workbench_proposals SET ${sets.join(', ')} WHERE id = ?`).run(
      ...values,
      id,
    );
  }
  const fresh = getProposal(db, id);
  return { ok: true, revision: fresh?.proposal_revision ?? row.proposal_revision + 1 };
}

export interface InsertProposalInput {
  runId: number | null;
  conversationId: number | null;
  toolName: string;
  operationId: string;
  method: string;
  path: string;
  capabilityHash: string;
  kind: ProposalKind;
  targetType: string;
  targetId: string | null;
  targetRevision: number | null;
  targetFingerprint: string | null;
  title: string;
  payload: string;
  diffJson: string | null;
  summary: string;
  risk: string;
  elevated: boolean;
  origin: string;
  createdBy: string;
  now: number;
}

/** 创建（状态机模块内的唯一 INSERT 点；编号即自增主键；初始态由动作类型决定）。 */
export function insertProposal(db: PlatformDatabase, input: InsertProposalInput): ProposalRow {
  const initial: ProposalStatus =
    input.kind === 'create' && !input.elevated ? 'pending' : 'awaiting_approval';
  const info = db
    .prepare(
      `INSERT INTO ai_workbench_proposals
         (number_text, run_id, conversation_id, tool_name, operation_id, method, path, capability_hash, kind,
          target_type, target_id, target_revision, target_fingerprint, title, payload, diff_json,
          summary, risk, elevated, status, proposal_revision, origin, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
    )
    .run(
      `tmp-${randomUUID()}`,
      input.runId,
      input.conversationId,
      input.toolName,
      input.operationId,
      input.method,
      input.path,
      input.capabilityHash,
      input.kind,
      input.targetType,
      input.targetId,
      input.targetRevision,
      input.targetFingerprint,
      input.title,
      input.payload,
      input.diffJson,
      input.summary,
      input.risk,
      input.elevated ? 1 : 0,
      initial,
      input.origin,
      input.createdBy,
      input.now,
      input.now,
    );
  const id = Number(info.lastInsertRowid);
  // 人类可读编号（PB- + 6 位零填充）由自增主键派生；编号不复用、清理后不回收。
  db.prepare('UPDATE ai_workbench_proposals SET number_text = ? WHERE id = ?').run(
    proposalNumber(id),
    id,
  );
  const row = getProposal(db, id);
  if (!row) throw new Error('提案落库后读取失败');
  return row;
}

/** 人类可读编号：PB- + 6 位零填充（序号即自增主键）。 */
export function proposalNumber(id: number): string {
  return `PB-${String(id).padStart(6, '0')}`;
}
