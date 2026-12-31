/*
 * 资源版本回滚提案域（Phase 4 批 1，AC-08..AC-13）：
 * dryRun 复用版本对比与影响分析；execute 复用资源恢复服务（R-04 同一 versionNo
 * 解析、R-18 事务外缓存清理失败 → 完成+警告+审计、R-19 resource.restore 证据键）。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { computeConfigImpactRaw } from '../forensics/config-impact.js';
import { resourceDiffProjection } from '../forensics/config-diff-projection.js';
import { resolveResourceVersionRow } from '../forensics/config-version-rows.js';
import type { ConfigHistoryPort, ResourceRestoreConsistency } from '../forensics/config-types.js';
import { RESOURCE_KINDS_ALLOWED } from './domain-resources.js';
import type { DryRunResult, ExecOutcome, WriteDomainPort } from './executors.js';
import {
  buildRollbackDiff,
  cleanRollbackLine,
  cleanRollbackText,
  httpErrorCodeOf,
  rollbackDiffIsSafe,
  rollbackSummary,
  rollbackTargetName,
  type RollbackField,
  type RollbackLine,
} from './domain-config-shared.js';
import {
  ROLLBACK_AI_MODEL,
  ROLLBACK_NO_CHANGE,
  ROLLBACK_NOT_FOUND,
  emptyCounts,
  failureResult,
  findResourceRow,
  savedAtOf,
  type ResourceDiffState,
} from './domain-config-rollback-common.js';

function resourceDiffLines(
  proj: ReturnType<typeof resourceDiffProjection>,
  invert: boolean,
): RollbackLine[] {
  return proj.lines.slice(0, 200).map((line) => ({
    type: invert ? (line.type === 'add' ? 'del' : 'add') : (line.type as 'add' | 'del'),
    text: cleanRollbackLine(line.text),
    sensitive: line.sensitive,
  }));
}

function resourceDiffFields(
  proj: ReturnType<typeof resourceDiffProjection>,
  invert: boolean,
): RollbackField[] {
  return proj.fields.map((field) => ({
    field: cleanRollbackText(field.field, 40),
    label: cleanRollbackText(field.label, 40),
    fromBytes: invert ? field.toBytes : field.fromBytes,
    toBytes: invert ? field.fromBytes : field.toBytes,
  }));
}

function unrecordedResourceState(
  listing: ReturnType<ConfigHistoryPort['listResourceVersions']>,
  targetRow: { contentBytes: number },
): ResourceDiffState {
  return {
    currentVersionNo: listing?.currentVersionNo ?? listing?.items?.[0]?.versionNo ?? 0,
    currentRecorded: false,
    sameContent: false,
    lines: [],
    fields: [],
    counts: emptyCounts(targetRow.contentBytes, false),
  };
}

function resourceDiffState(
  port: ConfigHistoryPort,
  resourceId: number,
  targetVersionNo: number,
  targetRow: ReturnType<typeof resolveResourceVersionRow> & object,
): ResourceDiffState {
  const listing = port.listResourceVersions(resourceId);
  const currentId = listing?.currentVersionId ?? null;
  const currentItem = listing?.items?.find((item) => item.id === currentId) ?? null;
  if (currentId === null) return unrecordedResourceState(listing, targetRow);
  const currentVersionNo = listing?.currentVersionNo ?? currentItem?.versionNo ?? 0;
  const base = {
    currentVersionNo,
    currentRecorded: true,
    sameContent: currentId === targetRow.id,
    lines: [] as RollbackLine[],
    fields: [] as RollbackField[],
    counts: emptyCounts(targetRow.contentBytes, true),
  };
  if (base.sameContent) return base;
  const invert = currentVersionNo > targetVersionNo;
  const raw = invert
    ? port.diffResourceVersions(resourceId, targetRow.id, currentId)
    : port.diffResourceVersions(resourceId, currentId, targetRow.id);
  const diff = (raw ?? {}) as Record<string, unknown>;
  if (diff.identical === true) return { ...base, sameContent: true };
  const proj = resourceDiffProjection(diff);
  const fields = resourceDiffFields(proj, invert);
  return {
    ...base,
    lines: resourceDiffLines(proj, invert),
    fields,
    counts: {
      added: invert ? proj.removed : proj.added,
      removed: invert ? proj.added : proj.removed,
      changedFields: fields.length,
      fromBytes: currentItem?.contentBytes ?? 0,
      toBytes: targetRow.contentBytes,
      truncated: proj.truncated,
      redacted: proj.redacted,
    },
  };
}

function resourceDryRun(
  db: PlatformDatabase,
  port: ConfigHistoryPort,
  args: Record<string, unknown>,
  now: number,
): DryRunResult {
  const resourceId = Number(args.resourceId);
  const row = findResourceRow(db, resourceId);
  if (!row) return failureResult(ROLLBACK_NOT_FOUND, ROLLBACK_NOT_FOUND);
  if (row.kind === 'ai_model' || !RESOURCE_KINDS_ALLOWED.has(row.kind)) {
    return failureResult(ROLLBACK_AI_MODEL, ROLLBACK_AI_MODEL);
  }
  const targetRow = resolveResourceVersionRow(db, resourceId, args.versionNo);
  if (!targetRow) return failureResult(ROLLBACK_NOT_FOUND, ROLLBACK_NOT_FOUND);
  let state: ResourceDiffState;
  try {
    state = resourceDiffState(port, resourceId, targetRow.versionNo, targetRow);
  } catch {
    return failureResult('版本对比失败');
  }
  if (state.sameContent) return failureResult(ROLLBACK_NO_CHANGE, ROLLBACK_NO_CHANGE);
  const impactRaw = computeConfigImpactRaw(
    db,
    { objectType: 'resource', objectId: resourceId },
    now,
  );
  const diff = buildRollbackDiff(
    {
      objectType: 'resource',
      objectKind: cleanRollbackText(row.kind, 30),
      fromVersionNo: state.currentVersionNo,
      toVersionNo: targetRow.versionNo,
      targetSavedAt: savedAtOf(targetRow.createdAt),
      currentRecorded: state.currentRecorded,
    },
    state.counts,
    state.lines,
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

function resourceExecuteFailure(err: unknown): ExecOutcome {
  const code = httpErrorCodeOf(err);
  if (code === 'no_change') return { ok: false, message: ROLLBACK_NO_CHANGE };
  if (code === 'revision_conflict') {
    return { ok: false, conflict: true, message: '目标在确认前被改过' };
  }
  if (code === 'not_found' || code === 'version_not_found' || code === 'resource_not_found') {
    return { ok: false, message: ROLLBACK_NOT_FOUND };
  }
  if (code === 'payload_invalid') {
    return { ok: false, message: '版本内容校验失败，当前内容未改变' };
  }
  const fallback = err instanceof Error && code === '' ? '执行出错' : '回滚失败，内容未改变';
  return { ok: false, message: fallback };
}

function resourceExecMessage(
  targetNo: number,
  newVersionNo: number,
  evidence: ResourceRestoreConsistency,
): string {
  const tail =
    evidence.affectedAggregates > 0 ? `，涉及引用聚合 ${evidence.affectedAggregates} 个` : '';
  return `回滚到版本 ${targetNo}，生成新版本 ${newVersionNo}；清理订阅缓存 ${evidence.contentCacheCleared} 条${tail}`;
}

function resourceAuditDetail(
  revision: number,
  sourceNo: number,
  newNo: number,
  evidence: ResourceRestoreConsistency,
): Record<string, unknown> {
  return {
    version: newNo,
    source: sourceNo,
    revision,
    contentCacheCleared: evidence.contentCacheCleared,
    affectedAggregates: evidence.affectedAggregates,
  };
}

async function executeResourceRestore(
  db: PlatformDatabase,
  port: ConfigHistoryPort,
  args: Record<string, unknown>,
  targetId: string | null,
): Promise<ExecOutcome> {
  const resourceId = Number(targetId);
  if (
    !Number.isSafeInteger(resourceId) ||
    resourceId < 1 ||
    Number(args.resourceId) !== resourceId
  ) {
    return { ok: false, message: '目标参数不一致' };
  }
  const targetRow = resolveResourceVersionRow(db, resourceId, args.versionNo);
  if (!targetRow) return { ok: false, message: ROLLBACK_NOT_FOUND };
  const revision = Number(args.expectedRevision);
  let evidence: ResourceRestoreConsistency = {
    contentCacheCleared: 0,
    affectedAggregates: 0,
    cacheCleanupFailed: false,
  };
  try {
    const result = port.restoreResourceVersion(resourceId, targetRow.id, revision, {
      onConsistency: (value) => {
        evidence = value;
      },
    });
    const warnings = evidence.cacheCleanupFailed ? ['引用方缓存清理失败'] : [];
    const sourceNo = result.version.restoredFromVersionNo ?? targetRow.versionNo;
    const newNo = result.version.versionNo;
    const row = findResourceRow(db, resourceId);
    return {
      ok: true,
      warnings,
      message: resourceExecMessage(sourceNo, newNo, evidence),
      auditAction: 'resource.restore',
      auditTargetId: resourceId,
      auditTargetName: rollbackTargetName(row?.name ?? ''),
      auditDetail: resourceAuditDetail(result.revision, sourceNo, newNo, evidence),
    };
  } catch (err) {
    return resourceExecuteFailure(err);
  }
}

export function rollbackResourceDomain(
  db: PlatformDatabase,
  port: ConfigHistoryPort,
  now: () => number,
): WriteDomainPort {
  return {
    kind: 'config',
    targetType: 'resource',
    titleVerb: '回滚',
    dryRun: (args) => resourceDryRun(db, port, args, now()),
    checkTarget: (targetId, expectedRevision) => {
      const row = targetId ? findResourceRow(db, Number(targetId)) : null;
      if (!row || row.kind === 'ai_model' || !RESOURCE_KINDS_ALLOWED.has(row.kind)) {
        return { ok: false, code: 'target_missing' };
      }
      if (expectedRevision !== null && Number(row.revision) !== Number(expectedRevision)) {
        return { ok: false, code: 'target_changed' };
      }
      return { ok: true };
    },
    execute: (args, targetId) => executeResourceRestore(db, port, args, targetId),
    confirmArgs: (row) => ({ expectedRevision: row.target_revision }),
    domainAudit(_toolName, outcome) {
      if (!outcome.ok || !outcome.auditAction) return null;
      return {
        action: outcome.auditAction,
        targetType: 'resource',
        targetId: outcome.auditTargetId ?? null,
        targetName: outcome.auditTargetName ?? '资源',
        detail: outcome.auditDetail ?? {},
      };
    },
  };
}
