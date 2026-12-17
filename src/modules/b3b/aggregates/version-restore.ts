/*
 * B3b aggregates 版本恢复事务（从 versions.ts 拆出，保持单文件规模阈值）：
 * 合并当前配置、CAS 更新、restore 版本入库与超限省略处理。
 */
import { moduleLogger } from '../../../infra/logger.js';
import {
  omittedSnapshotStub,
  VERSION_SNAPSHOT_MAX_BYTES,
} from '../../../shared/version-redaction.js';
import type { AggregateVersionRow } from './repository-data.js';
import type { AggregateRow, AggregateSnapshotWriteValue } from './repository.js';
import type { InternalAggregate } from './views.js';
import { buildAggregateSnapshot, versionTextMeta } from './version-content.js';
import type { VersionSnapshot } from './version-content.js';
import { mergeAggregateVersionFields } from './version-merge.js';
import type { VersionStoreContext } from './versions.js';
import { summarizeAggregateVersion } from './version-content.js';

const logger = moduleLogger('aggregate-versions');

function parseJson(value: string | null | undefined, fallback: unknown) {
  try {
    const parsed = JSON.parse(value ?? '');
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function currentSnapshot(ctx: VersionStoreContext, aggregate: InternalAggregate) {
  return buildAggregateSnapshot(ctx.content, aggregate);
}

export interface RestoreOutcome {
  conflict?: boolean;
  currentRevision?: number;
  updatedRow?: AggregateRow | null;
  version?: ReturnType<typeof restoreVersionMeta>;
  versionNo?: number;
  targetVersionNo?: number;
}

function currentRawFields(aggregate: InternalAggregate): {
  config: unknown;
  ruleIds: unknown;
  options: unknown;
  rulePolicies: unknown;
} {
  return {
    config: aggregate.config || {},
    ruleIds: aggregate.ruleIds || [],
    options: aggregate.options || {},
    rulePolicies: aggregate.rulePolicies || {},
  };
}

function mergedAggregateCandidate(
  aggregate: InternalAggregate,
  merged: ReturnType<typeof mergeAggregateVersionFields>,
): InternalAggregate {
  return {
    ...aggregate,
    config: merged.config,
    ruleIds: merged.ruleIds,
    options: merged.options as InternalAggregate['options'],
    rulePolicies: merged.rulePolicies,
  };
}

function logRedactionFallback(aggregateId: number, versionNo: number, fallbackCount: number): void {
  if (fallbackCount <= 0) return;
  try {
    logger.warn('聚合版本快照脱敏失败关闭已生效（敏感形态整段替换为占位）', {
      aggregateId,
      versionNo,
      fallbackCount,
    });
  } catch {
    /* 日志失败不影响恢复 */
  }
}

function logOmittedRestore(aggregateId: number, versionNo: number, bytes: number): void {
  try {
    logger.warn('聚合版本快照超过大小上限，未保存完整快照', {
      aggregateId,
      versionNo,
      bytes,
    });
  } catch {
    /* 日志失败不影响恢复 */
  }
}

interface RestoreRecordArgs {
  aggregate: InternalAggregate;
  sourceVersionNo: number;
  versionNo: number;
  now: string;
  nextSnapshot: unknown;
  nextMeta: ReturnType<typeof versionTextMeta>;
  summary: VersionSnapshot;
  omitted: boolean;
}

function restoreVersionMeta(row: AggregateVersionRow) {
  return {
    id: Number(row.id),
    versionNo: Number(row.version_no),
    createdAt: row.created_at,
    actor: row.actor || '',
    source: row.source || 'restore',
    sourceLabel: '恢复',
    contentBytes: Number(row.content_bytes) || 0,
    contentHash: String(row.content_hash || ''),
    summary: parseJson(row.summary, {}),
    restoredFromVersionNo:
      row.restored_from_version_no === null || row.restored_from_version_no === undefined
        ? null
        : Number(row.restored_from_version_no),
    isCurrent: true,
  };
}

function insertRestoreVersion(ctx: VersionStoreContext, args: RestoreRecordArgs) {
  const { aggregate, sourceVersionNo, versionNo, now, nextSnapshot, nextMeta, omitted } = args;
  const inserted = ctx.repository.insertAggregateVersion({
    aggregateId: aggregate.id,
    versionNo,
    createdAt: now,
    actor: 'admin',
    source: 'restore',
    contentBytes: nextMeta.contentBytes,
    contentHash: nextMeta.contentHash,
    summary: args.summary,
    configJson: omitted ? omittedSnapshotStub() : nextSnapshot,
    restoredFromVersionNo: sourceVersionNo,
  });
  return restoreVersionMeta(inserted);
}

function nextRestoreSnapshot(
  ctx: VersionStoreContext,
  aggregate: InternalAggregate,
  merged: ReturnType<typeof mergeAggregateVersionFields>,
  sourceVersionNo: number,
) {
  const report = { fallbackCount: 0 };
  const snapshot = buildAggregateSnapshot(
    ctx.content,
    mergedAggregateCandidate(aggregate, merged),
    report,
  );
  logRedactionFallback(Number(aggregate.id), sourceVersionNo, report.fallbackCount);
  return snapshot;
}

export function restoreTransaction(
  ctx: VersionStoreContext,
  aggregate: InternalAggregate,
  kind: string,
  row: AggregateVersionRow,
  targetSnapshot: unknown,
  expectedRevision: unknown,
): RestoreOutcome {
  const rawRow = ctx.repository.findRowById(aggregate.id) || null;
  const rawConfig = rawRow ? parseJson(rawRow.config, aggregate.config) : aggregate.config;
  const merged = mergeAggregateVersionFields(kind, targetSnapshot, {
    ...currentRawFields(aggregate),
    config: rawConfig,
  });
  const previous = currentSnapshot(ctx, aggregate);
  const nextSnapshot = nextRestoreSnapshot(ctx, aggregate, merged, Number(row.version_no));
  const nextMeta = versionTextMeta(kind, nextSnapshot);
  const omitted =
    Buffer.byteLength(JSON.stringify(nextSnapshot), 'utf8') > VERSION_SNAPSHOT_MAX_BYTES;
  const summary = summarizeAggregateVersion(kind, previous, nextSnapshot);
  if (omitted) summary.contentOmitted = true;
  const now = new Date(ctx.clock()).toISOString();
  return ctx.repository.transaction(() => {
    const result = ctx.repository.updateSnapshotCas(
      aggregate.id,
      expectedRevision,
      merged as AggregateSnapshotWriteValue,
      now,
    );
    if (Number(result.changes || 0) !== 1) {
      return {
        conflict: true,
        currentRevision: Number(ctx.repository.findRowById(aggregate.id)?.revision || 0),
      };
    }
    const latest = ctx.repository.findLatestAggregateVersion(aggregate.id);
    const versionNo = latest ? Number(latest.version_no) + 1 : 1;
    if (omitted) logOmittedRestore(Number(aggregate.id), versionNo, nextMeta.contentBytes);
    const version = insertRestoreVersion(ctx, {
      aggregate,
      sourceVersionNo: Number(row.version_no),
      versionNo,
      now,
      nextSnapshot,
      nextMeta,
      summary,
      omitted,
    });
    return {
      updatedRow: ctx.repository.findRowById(aggregate.id),
      version,
      versionNo,
      targetVersionNo: Number(row.version_no),
    };
  }) as RestoreOutcome;
}
