/*
 * 聚合版本回滚提案域（Phase 4 批 1，AC-12..AC-17）：
 * dryRun 读脱敏快照做字段类别差异与影响分析；execute 复用聚合恢复服务
 * （R-18 事务外步骤失败 → 完成+警告+审计、R-19 aggregate.version_restore 证据键）。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { isOmittedSnapshot } from '../../../shared/version-redaction.js';
import { computeConfigImpactRaw } from '../forensics/config-impact.js';
import { aggregateDiffProjection, cleanDiffText } from '../forensics/config-diff-projection.js';
import { resolveAggregateVersionRow } from '../forensics/config-version-rows.js';
import type { AggregateRestoreConsistency, ConfigHistoryPort } from '../forensics/config-types.js';
import type { DryRunResult, ExecOutcome, WriteDomainPort } from './executors.js';
import {
  buildRollbackDiff,
  cleanRollbackText,
  httpErrorCodeOf,
  rollbackDiffIsSafe,
  rollbackSummary,
  rollbackTargetName,
  type RollbackField,
} from './domain-config-shared.js';
import {
  ROLLBACK_HIDDEN,
  ROLLBACK_NO_CHANGE,
  ROLLBACK_NOT_FOUND,
  ROLLBACK_OMITTED,
  emptyCounts,
  failureResult,
  findAggregateRow,
  parseJsonObject,
  savedAtOf,
  type AggregateDiffState,
} from './domain-config-rollback-common.js';

interface AggregateVersionSnapshotRow {
  id: number;
  version_no: number;
  content_bytes: number;
  content_hash: string;
  config_json: string;
}

function loadCurrentAggregateVersion(
  db: PlatformDatabase,
  aggregateId: number,
  currentId: number,
): AggregateVersionSnapshotRow | undefined {
  return db
    .prepare(
      `SELECT id, version_no, content_bytes, content_hash, config_json
         FROM aggregate_versions WHERE id = ? AND aggregate_id = ?`,
    )
    .get(currentId, aggregateId) as AggregateVersionSnapshotRow | undefined;
}

function unrecordedAggregateState(versionNo: number, targetBytes: number): AggregateDiffState {
  return {
    currentVersionNo: versionNo,
    currentRecorded: false,
    sameContent: false,
    fields: [],
    counts: emptyCounts(targetBytes, false),
  };
}

function aggregateBaseState(
  currentRow: AggregateVersionSnapshotRow,
  targetRow: { id: number; contentHash: string; contentBytes: number },
): AggregateDiffState {
  return {
    currentVersionNo: Number(currentRow.version_no) || 0,
    currentRecorded: true,
    sameContent:
      currentRow.id === targetRow.id || currentRow.content_hash === targetRow.contentHash,
    fields: [] as RollbackField[],
    counts: emptyCounts(targetRow.contentBytes, true),
  };
}

function aggregateFieldProjection(
  kind: string,
  currentRow: AggregateVersionSnapshotRow,
  targetRow: { rawConfigJson: string; contentBytes: number },
): { fields: RollbackField[]; counts: AggregateDiffState['counts'] } | null {
  const currentRaw = parseJsonObject(currentRow.config_json);
  const targetRaw = parseJsonObject(targetRow.rawConfigJson);
  if (!currentRaw || !targetRaw || isOmittedSnapshot(currentRaw) || isOmittedSnapshot(targetRaw)) {
    return null;
  }
  const proj = aggregateDiffProjection(kind, currentRaw, targetRaw);
  const fields: RollbackField[] = proj.fields.map((field) => ({
    field: cleanRollbackText(field.field, 40),
    label: cleanRollbackText(field.label, 40),
    fromBytes: field.fromBytes,
    toBytes: field.toBytes,
  }));
  return {
    fields,
    counts: {
      added: 0,
      removed: 0,
      changedFields: fields.length,
      fromBytes: Number(currentRow.content_bytes) || 0,
      toBytes: targetRow.contentBytes,
      truncated: false,
      redacted: true,
    },
  };
}

function aggregateDiffState(
  db: PlatformDatabase,
  port: ConfigHistoryPort,
  aggregateId: number,
  kind: string,
  targetRow: ReturnType<typeof resolveAggregateVersionRow> & object,
): AggregateDiffState {
  const listing = port.listAggregateVersions?.(aggregateId) ?? null;
  const currentId = listing?.currentVersionId ?? null;
  if (currentId === null) {
    const versionNo = listing?.currentVersionNo ?? listing?.items?.[0]?.versionNo ?? 0;
    return unrecordedAggregateState(versionNo, targetRow.contentBytes);
  }
  const currentRow = loadCurrentAggregateVersion(db, aggregateId, currentId);
  if (!currentRow) return unrecordedAggregateState(0, targetRow.contentBytes);
  const base = aggregateBaseState(currentRow, targetRow);
  if (base.sameContent) return base;
  const projected = aggregateFieldProjection(kind, currentRow, targetRow);
  return projected ? { ...base, ...projected } : base;
}

function aggregateDryRun(
  db: PlatformDatabase,
  port: ConfigHistoryPort,
  args: Record<string, unknown>,
  now: number,
): DryRunResult {
  const aggregateId = Number(args.aggregateId);
  const row = findAggregateRow(db, aggregateId);
  if (!row) return failureResult(ROLLBACK_NOT_FOUND, ROLLBACK_NOT_FOUND);
  if (Number(row.hidden) === 1) return failureResult(ROLLBACK_HIDDEN, ROLLBACK_HIDDEN);
  const targetRow = resolveAggregateVersionRow(db, aggregateId, args.versionNo);
  if (!targetRow) return failureResult(ROLLBACK_NOT_FOUND, ROLLBACK_NOT_FOUND);
  const targetRaw = parseJsonObject(targetRow.rawConfigJson);
  if (!targetRaw || isOmittedSnapshot(targetRaw)) {
    return failureResult(ROLLBACK_OMITTED, ROLLBACK_OMITTED);
  }
  let state: AggregateDiffState;
  try {
    state = aggregateDiffState(db, port, aggregateId, row.kind, targetRow);
  } catch {
    return failureResult('版本对比失败');
  }
  if (state.sameContent) return failureResult(ROLLBACK_NO_CHANGE, ROLLBACK_NO_CHANGE);
  const impactRaw = computeConfigImpactRaw(
    db,
    { objectType: 'aggregate', objectId: aggregateId },
    now,
  );
  const diff = buildRollbackDiff(
    {
      objectType: 'aggregate',
      objectKind: cleanRollbackText(row.kind, 30),
      fromVersionNo: state.currentVersionNo,
      toVersionNo: targetRow.versionNo,
      targetSavedAt: savedAtOf(targetRow.createdAt),
      currentRecorded: state.currentRecorded,
    },
    state.counts,
    [],
    state.fields,
    impactRaw,
  );
  const summary = rollbackSummary(targetRow.versionNo, diff.impactCounts, state.currentRecorded);
  if (!rollbackDiffIsSafe(diff, summary)) {
    return failureResult('变更对比未通过安全复扫，无法生成提案');
  }
  return {
    ok: true,
    summary,
    targetRevision: row.revision,
    targetId: row.id,
    targetName: rollbackTargetName(row.name),
    diff,
  };
}

function stepLabel(status: string): string {
  return status === 'ok' ? '成功' : status === 'failed' ? '失败' : '跳过';
}

function aggregateExecMessage(
  targetNo: number,
  newVersionNo: number,
  consistency: AggregateRestoreConsistency,
): string {
  const steps =
    `链接重建 ${stepLabel(consistency.profileRelink)}、` +
    `订阅对账 ${stepLabel(consistency.subscriptionReconcile)}、` +
    `Sub-Store 同步 ${stepLabel(consistency.substoreSync)}`;
  return `回滚到版本 ${targetNo}，生成新版本 ${newVersionNo}；清理订阅缓存 ${consistency.contentCacheCleared} 条、TVBox 缓存 ${consistency.tvboxCacheCleared} 条；${steps}`;
}

function aggregateExecuteFailure(err: unknown): ExecOutcome {
  const code = httpErrorCodeOf(err);
  if (code === 'no_change') return { ok: false, message: ROLLBACK_NO_CHANGE };
  if (code === 'version_omitted') return { ok: false, message: ROLLBACK_OMITTED };
  if (code === 'not_found') return { ok: false, message: ROLLBACK_NOT_FOUND };
  if (code === 'payload_invalid') return { ok: false, message: '版本配置损坏，无法回滚' };
  const fallback = err instanceof Error && code === '' ? '执行出错' : '回滚失败，内容未改变';
  return { ok: false, message: fallback };
}

function defaultConsistency(): AggregateRestoreConsistency {
  return {
    contentCacheCleared: 0,
    tvboxCacheCleared: 0,
    profileRelink: 'skipped',
    subscriptionReconcile: 'skipped',
    substoreSync: 'skipped',
    warnings: [],
  };
}

function aggregateAuditDetail(
  kind: string,
  newNo: number,
  sourceNo: number,
  consistency: AggregateRestoreConsistency,
): Record<string, unknown> {
  return {
    kind,
    versionNo: newNo,
    restoredFromVersionNo: sourceNo,
    contentCacheCleared: consistency.contentCacheCleared,
    tvboxCacheCleared: consistency.tvboxCacheCleared,
    profileRelink: consistency.profileRelink,
    subscriptionReconcile: consistency.subscriptionReconcile,
    substoreSync: consistency.substoreSync,
  };
}

async function executeAggregateRestore(
  db: PlatformDatabase,
  port: ConfigHistoryPort,
  args: Record<string, unknown>,
  targetId: string | null,
): Promise<ExecOutcome> {
  const aggregateId = Number(targetId);
  if (
    !Number.isSafeInteger(aggregateId) ||
    aggregateId < 1 ||
    Number(args.aggregateId) !== aggregateId
  ) {
    return { ok: false, message: '目标参数不一致' };
  }
  const targetRow = resolveAggregateVersionRow(db, aggregateId, args.versionNo);
  if (!targetRow) return { ok: false, message: ROLLBACK_NOT_FOUND };
  if (!port.restoreAggregateVersion) return { ok: false, message: '恢复服务未装配' };
  const revision = Number(args.expectedRevision);
  try {
    const result = await port.restoreAggregateVersion(aggregateId, targetRow.id, revision);
    if (result.conflict) return { ok: false, conflict: true, message: '目标在确认前被改过' };
    const consistency = result.consistency ?? defaultConsistency();
    const row = findAggregateRow(db, aggregateId);
    const kind = result.aggregate?.kind ?? row?.kind ?? '';
    const sourceNo = result.restoredFromVersionNo ?? targetRow.versionNo;
    const newNo = Number(result.version?.versionNo) || 0;
    return {
      ok: true,
      warnings: [...consistency.warnings],
      message: aggregateExecMessage(sourceNo, newNo, consistency),
      auditAction: 'aggregate.version_restore',
      auditTargetId: aggregateId,
      auditTargetName: rollbackTargetName(result.aggregate?.name ?? row?.name ?? ''),
      auditDetail: aggregateAuditDetail(kind, newNo, sourceNo, consistency),
    };
  } catch (err) {
    return aggregateExecuteFailure(err);
  }
}

export function rollbackAggregateDomain(
  db: PlatformDatabase,
  port: ConfigHistoryPort,
  now: () => number,
): WriteDomainPort {
  return {
    kind: 'config',
    targetType: 'aggregate',
    titleVerb: '回滚',
    dryRun: (args) => aggregateDryRun(db, port, args, now()),
    checkTarget: (targetId, expectedRevision) => {
      const row = targetId ? findAggregateRow(db, Number(targetId)) : null;
      if (!row) return { ok: false, code: 'target_missing' };
      if (Number(row.hidden) === 1) return { ok: false, code: 'target_changed' };
      if (expectedRevision !== null && Number(row.revision) !== Number(expectedRevision)) {
        return { ok: false, code: 'target_changed' };
      }
      return { ok: true };
    },
    execute: (args, targetId) => executeAggregateRestore(db, port, args, targetId),
    confirmArgs: (row) => ({ expectedRevision: row.target_revision }),
    domainAudit(_toolName, outcome) {
      if (!outcome.ok || !outcome.auditAction) return null;
      return {
        action: outcome.auditAction,
        targetType: 'aggregate',
        targetId: outcome.auditTargetId ?? null,
        targetName: outcome.auditTargetName ?? '聚合',
        detail: outcome.auditDetail ?? {},
      };
    },
  };
}

export { cleanDiffText };
