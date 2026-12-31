/*
 * 提案域审计与指纹（Phase 1 批次 3，T13-07 / T12-06）：
 * - 审计动作按 01 §4.1 与数据模型草案 §1：created / approved / executed / exec_failed / rejected / cancelled；
 *   能力覆盖 ai.capability.updated；清理 ai.retention.cleaned（K8 补枚举）；
 * - detail 只记编号、动作、对象类型、类别、版本号、时长、体积（不记值，AC-11-2）；
 * - 内容指纹（无版本号对象）：字段集合显式列出（只含管理员可配置字段），规范化后 SHA-256；
 *   预演与批准用同一函数（T12-06）。
 */
import { createHash } from 'node:crypto';
import type { PlatformDatabase } from '../../../types/db.js';

export const PROPOSAL_AUDIT_ACTIONS = Object.freeze({
  created: 'ai.proposal.created',
  approved: 'ai.proposal.approved',
  executed: 'ai.proposal.executed',
  execFailed: 'ai.proposal.exec_failed',
  rejected: 'ai.proposal.rejected',
  cancelled: 'ai.proposal.cancelled',
  capabilityUpdated: 'ai.capability.updated',
  retentionCleaned: 'ai.retention.cleaned',
  planApproved: 'ai.plan.approved',
});

export interface ProposalAuditWriter {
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

/** 提案审计 detail 白名单：只记标量，不记 payload / diff / 快照值（AC-11-2 / 红线 10）。 */
export function proposalAuditDetail(
  input: {
    numberText: string;
    kind: string;
    risk: string;
    elevated: boolean;
    targetType: string;
    toolName: string;
    revision: number;
    status: string;
  },
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    proposal: input.numberText,
    kind: input.kind,
    risk: input.risk,
    elevated: input.elevated,
    targetType: input.targetType,
    tool: input.toolName,
    proposalRevision: input.revision,
    status: input.status,
    ...extra,
  };
}

/** 对象内容指纹：键排序 JSON 的 SHA-256（键序与空白归一，T12-06）。 */
export function contentFingerprint(value: unknown): string {
  return createHash('sha256').update(stableStringify(value)).digest('hex');
}

/** 键排序序列化：数组保序、对象键排序；undefined 字段剔除。 */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`).join(',')}}`;
}

/** 监控行指纹字段集合（显式列出，只含管理员可配置字段；易变探测字段不入，T12-06）。 */
export const MONITOR_FINGERPRINT_FIELDS = Object.freeze([
  'name',
  'group',
  'type',
  'enabled',
  'method',
  'expected_status',
  'interval_seconds',
  'timeout_seconds',
  'assertions_json',
]);
/** 订阅本地登记指纹字段集合（只有 name / enabled 是管理员可配置字段）。 */
export const SUBSCRIPTION_FINGERPRINT_FIELDS = Object.freeze(['name', 'enabled']);
/** 维护窗口 / 状态页事件的指纹取整行视图（创建后由执行器传投影）。 */

/** 从监控行算指纹（列名对齐 b4 monitors store）。 */
export function monitorFingerprint(row: Record<string, unknown>): string {
  const picked: Record<string, unknown> = {};
  for (const field of MONITOR_FINGERPRINT_FIELDS) {
    if (row[field] !== undefined) picked[field] = row[field];
  }
  return contentFingerprint(picked);
}

/** 读取提案行指定列（提案域内部查询统一走这里，避免散落 SQL）。 */
export function proposalColumn(
  db: PlatformDatabase,
  id: number,
  column: 'target_revision' | 'target_fingerprint' | 'status',
): unknown {
  const row = db
    .prepare(`SELECT ${column} AS value FROM ai_workbench_proposals WHERE id = ?`)
    .get(id) as { value: unknown } | undefined;
  return row?.value;
}
