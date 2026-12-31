/*
 * TVBox 站点合并 / 批量删除提案域端口（Phase 4 批 6，R-40…R-55）：
 * - dryRun：同一纯计算（库内当前内容 + 入参）→ 固定文案 / diff（拍平至契约值层）/ summary；
 * - checkTarget：内容 + revision 指纹比对；
 * - execute：同一同步段内重读 → 重算 → 指纹比对 → write.update(id, { content }, expectedRevision)；
 *   版本未生成时 execResult.warnings 固定句 + 域审计 versionRecorded=false；
 * - snapshot：删除类元数据白名单投影（资源域同款，不含内容）；合并无快照；
 * - 域内显式保真（掩码后落库禁止）与上限 / 字符校验全部在 dryRun 与执行期复算；
 * - 零出站、不抓取、不做 DNS。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { contentFingerprint } from '../proposals/audit.js';
import type { DryRunResult, ExecOutcome, WriteDomainPort } from '../proposals/executors.js';
import { findResourceRow, type ResourceRow } from '../../b3b/resources/repository.js';
import { computeTvboxMerge, tvboxMergeAuditCounts } from '../tvbox/merge.js';
import { computeTvboxRemove, tvboxRemoveAuditCounts } from '../tvbox/remove.js';
import {
  TVBOX_MESSAGES,
  cleanTargetName,
  isPlainBody,
  loadTvboxBase,
  tvboxFingerprint,
} from '../tvbox/messages.js';

type Mode = 'merge' | 'remove';

export interface ResourceWriteLike {
  update(id: unknown, input: Record<string, unknown>, revision: unknown): unknown;
}

interface UpdateResultLike {
  conflict?: boolean;
  resource?: { id?: number; name?: string; revision?: number | null };
  warnings?: string[];
  audit?: { version?: number | null };
}

function dryRunOf(
  db: PlatformDatabase,
  mode: Mode,
  normalizeDeps: unknown,
  args: Record<string, unknown>,
): DryRunResult {
  const computed =
    mode === 'merge'
      ? computeTvboxMerge(db, args, normalizeDeps, contentFingerprint)
      : computeTvboxRemove(db, args, normalizeDeps, contentFingerprint);
  if (!computed.ok) return { ok: false, errors: computed.errors };
  const row = findResourceRow(db, args.id);
  return {
    ok: true,
    summary: computed.summary,
    diff: computed.diff,
    targetRevision: computed.revision,
    targetFingerprint: computed.targetFingerprint,
    targetName: computed.targetName,
    titleOverride: computed.title,
    toolFields: {
      ...computed.toolFields,
      target: {
        id: Number(row?.id ?? args.id),
        name: computed.targetName,
        revision: Number(row?.revision ?? 0),
      },
    },
  };
}

function currentRevisionOf(row: ResourceRow): number | null {
  return row.revision === null || row.revision === undefined ? null : Number(row.revision);
}

function executeRevisionConflict(row: ResourceRow, args: Record<string, unknown>): boolean {
  const current = currentRevisionOf(row);
  return current === null || Number(args.expectedRevision) !== current;
}

function revisionMismatch(row: ResourceRow, expectedRevision: number | null): boolean {
  const expected =
    expectedRevision === null || expectedRevision === undefined ? null : Number(expectedRevision);
  return expected !== currentRevisionOf(row);
}

function checkTargetOf(
  db: PlatformDatabase,
  targetId: string | null,
  expectedRevision: number | null,
  expectedFingerprint: string | null,
): { ok: boolean; code?: string } {
  const row = targetId ? findResourceRow(db, targetId) : null;
  if (!row || row.kind !== 'tvbox_json') return { ok: false, code: 'target_missing' };
  if (revisionMismatch(row, expectedRevision)) return { ok: false, code: 'target_changed' };
  if (
    expectedFingerprint !== null &&
    tvboxFingerprint(row, contentFingerprint) !== expectedFingerprint
  ) {
    return { ok: false, code: 'target_changed' };
  }
  return { ok: true };
}

function maskSnapshot(row: ResourceRow): Record<string, unknown> {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    kind: row.kind,
    description: row.description,
    enabled: row.enabled,
    interval: row.interval,
    rule_type: row.rule_type,
    revision: row.revision,
  };
}

function executeOf(
  db: PlatformDatabase,
  write: ResourceWriteLike,
  mode: Mode,
  normalizeDeps: unknown,
  args: Record<string, unknown>,
  targetId: string | null,
): ExecOutcome {
  const id = targetId ?? args.id;
  const row = findResourceRow(db, id);
  if (!row || row.kind !== 'tvbox_json') {
    return {
      ok: false,
      error: mode === 'merge' ? TVBOX_MESSAGES.notTvboxMerge : TVBOX_MESSAGES.notTvboxRemove,
    };
  }
  if (executeRevisionConflict(row, args)) return { ok: false, conflict: true };
  const expectedFingerprint =
    typeof args.__tvboxFingerprint === 'string' && args.__tvboxFingerprint !== ''
      ? args.__tvboxFingerprint
      : null;
  if (
    expectedFingerprint !== null &&
    tvboxFingerprint(row, contentFingerprint) !== expectedFingerprint
  ) {
    return { ok: false, conflict: true };
  }
  const computed =
    mode === 'merge'
      ? computeTvboxMerge(db, args, normalizeDeps, contentFingerprint)
      : computeTvboxRemove(db, args, normalizeDeps, contentFingerprint);
  if (!computed.ok) return { ok: false, error: computed.errors.join('；').slice(0, 200) };
  let result: UpdateResultLike | unknown;
  try {
    result = write.update(row.id, { content: computed.content }, currentRevisionOf(row));
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message.slice(0, 200) : '执行出错' };
  }
  const typed = (result ?? {}) as UpdateResultLike;
  if (typed.conflict === true) return { ok: false, conflict: true };
  const versionRecorded = typed.audit?.version !== null && typed.audit?.version !== undefined;
  const warnings = versionRecorded ? [] : [TVBOX_MESSAGES.versionNotRecordedWarning];
  const counts =
    mode === 'merge' ? tvboxMergeAuditCounts(computed) : tvboxRemoveAuditCounts(computed);
  return {
    ok: true,
    warnings,
    auditAction: computed.auditAction,
    auditTargetId: row.id,
    auditTargetName: cleanTargetName(row.name) || '资源',
    auditDetail: {
      kind: 'tvbox_json',
      revision: typed.resource?.revision ?? null,
      versionRecorded,
      ...counts,
    },
  };
}

export function tvboxMergeDomain(
  db: PlatformDatabase,
  normalizeDeps: unknown,
  write: ResourceWriteLike,
): WriteDomainPort {
  return tvboxDomain(db, 'merge', normalizeDeps, write);
}

export function tvboxRemoveDomain(
  db: PlatformDatabase,
  normalizeDeps: unknown,
  write: ResourceWriteLike,
): WriteDomainPort {
  return tvboxDomain(db, 'remove', normalizeDeps, write);
}

function tvboxDomain(
  db: PlatformDatabase,
  mode: Mode,
  normalizeDeps: unknown,
  write: ResourceWriteLike,
): WriteDomainPort {
  const kind = mode === 'merge' ? 'merge' : 'batch';
  return {
    kind,
    targetType: 'resource',
    dryRun: (args: Record<string, unknown>) => dryRunOf(db, mode, normalizeDeps, args),
    checkTarget: (targetId, expectedRevision, expectedFingerprint) =>
      checkTargetOf(db, targetId, expectedRevision, expectedFingerprint),
    execute: (args, targetId) => executeOf(db, write, mode, normalizeDeps, args, targetId),
    ...(mode === 'remove'
      ? {
          snapshotPolicy: 'delete' as const,
          async snapshot(targetId: string) {
            const row = findResourceRow(db, targetId);
            return { projection: row ? maskSnapshot(row) : {} };
          },
        }
      : {}),
    confirmArgs: (row) => ({
      __tvboxFingerprint: row.target_fingerprint ?? '',
    }),
    domainAudit(_toolName: string, outcome: ExecOutcome) {
      if (!outcome.auditAction) return null;
      return {
        action: outcome.auditAction,
        targetType: 'resource',
        targetId: typeof outcome.auditTargetId === 'number' ? outcome.auditTargetId : null,
        targetName: outcome.auditTargetName ?? '资源',
        detail: outcome.auditDetail ?? {},
      };
    },
  };
}

export { isPlainBody, loadTvboxBase };
