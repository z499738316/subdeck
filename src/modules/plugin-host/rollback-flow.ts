/* L2 回滚流程：目标版本校验、数据快照恢复、元数据切换与重启失败处理。 */
import { pluginError, messageOfCategory } from './errors.js';
import { pluginLog } from './log-util.js';
import type { AuditMeta } from './audit.js';
import type { ServiceContext } from './service-context.js';
import { getDetail, requireRecord } from './query.js';
import type { buildDetail } from './query.js';
import {
  getHostRecord,
  listVersionRows,
  normalizeStoredManifest,
  transaction,
  updateHostPlugin,
} from './store.js';
import type { HostPluginRecord, HostVersionRow } from './store.js';
import { cleanupOldVersions } from './service-install.js';
import { createSnapshot, listSnapshots, restoreSnapshot } from './snapshots.js';
import { fileExistsRegular, versionRoot } from './paths.js';
import type { PluginManifest } from './types.js';
import { categoryOf, detailsOf, nowIso, oldMetaOf, restoreOldMetadata } from './upgrade-helpers.js';
import type { RollbackMeta } from './upgrade-helpers.js';

interface RollbackTarget {
  targetVersion: string;
  row: HostVersionRow;
  manifest: PluginManifest;
  dropsDataVersion: boolean;
}

function parseVersionManifest(row: HostVersionRow): PluginManifest {
  return normalizeStoredManifest(JSON.parse(String(row.manifest_json)) as PluginManifest);
}

function targetVersionRow(ctx: ServiceContext, id: string, version: string): HostVersionRow | null {
  return listVersionRows(ctx.db, id).find((row) => String(row.version) === version) || null;
}

function validateRollbackBody(body: unknown): {
  acknowledgeRisk: boolean;
  acknowledgeDataLoss: boolean;
} {
  if (body === undefined || body === null)
    return { acknowledgeRisk: false, acknowledgeDataLoss: false };
  if (typeof body !== 'object' || Array.isArray(body)) {
    throw pluginError('invalid_params', { message: '请求体不合法' });
  }
  const input = body as Record<string, unknown>;
  for (const key of Object.keys(input)) {
    if (key !== 'acknowledgeRisk' && key !== 'acknowledgeDataLoss') {
      throw pluginError('invalid_params', {
        fieldErrors: [{ path: `body.${key}`, message: '不支持的字段' }],
      });
    }
  }
  return {
    acknowledgeRisk: input.acknowledgeRisk === true,
    acknowledgeDataLoss: input.acknowledgeDataLoss === true,
  };
}

function requireRollbackTargetRow(
  ctx: ServiceContext,
  id: string,
  record: HostPluginRecord,
): { targetVersion: string; row: HostVersionRow; manifest: PluginManifest } {
  const targetVersion = record.previousVersion;
  if (!targetVersion) throw pluginError('not_found', { message: '没有可回滚的上一版本' });
  const row = targetVersionRow(ctx, id, targetVersion);
  if (!row) throw pluginError('not_found', { message: '没有可回滚的上一版本' });
  const manifest = parseVersionManifest(row);
  const targetDir = versionRoot(ctx.dataDir, id, targetVersion);
  if (!fileExistsRegular(`${targetDir}/${manifest.entry}`)) {
    throw pluginError('version_missing', { message: messageOfCategory('version_missing') });
  }
  return { targetVersion, row, manifest };
}

function resolveRollbackTarget(
  ctx: ServiceContext,
  id: string,
  record: HostPluginRecord,
  flags: { acknowledgeRisk: boolean; acknowledgeDataLoss: boolean },
): RollbackTarget {
  const target = requireRollbackTargetRow(ctx, id, record);
  const dropsDataVersion = target.manifest.dataVersion < record.dataVersion;
  if (dropsDataVersion && !flags.acknowledgeDataLoss && !flags.acknowledgeRisk) {
    throw pluginError('data_loss_confirmation', {
      message: '回滚会恢复升级前数据快照，升级后新数据将丢失',
      details: {
        requiresDataLossConfirm: true,
        previousVersion: target.targetVersion,
        currentVersion: record.manifest.version,
      },
    });
  }
  if (dropsDataVersion) {
    const snapshot = record.lastSnapshot;
    if (!snapshot || !listSnapshots(ctx.dataDir, id).includes(snapshot)) {
      throw pluginError('snapshot_failed', { message: '缺少升级前数据快照，无法回滚数据版本' });
    }
  }
  return { ...target, dropsDataVersion };
}

function assertRollbackStatus(ctx: ServiceContext, record: HostPluginRecord): string {
  const status = ctx.runtime.statusOf(record);
  if (status === 'starting' || status === 'stopping' || status === 'updating') {
    throw pluginError('plugin_busy', { message: messageOfCategory('plugin_busy') });
  }
  return status;
}

function writeRollbackMetadata(
  ctx: ServiceContext,
  id: string,
  target: RollbackTarget,
  currentVersion: string,
): void {
  const now = nowIso(ctx);
  transaction(ctx.db, () => {
    updateHostPlugin(ctx.db, id, {
      name: target.manifest.name,
      version: target.manifest.version,
      type: target.manifest.type,
      description: target.manifest.description,
      configReload: target.manifest.configReload,
      dataVersion: target.manifest.dataVersion,
      manifestJson: JSON.stringify(target.manifest),
      sourceKind: target.row.source_kind,
      repoUrl: target.row.source_repo_url || '',
      repoPath: target.row.source_path || '',
      ref: target.row.source_ref || '',
      refKind: target.row.source_ref_kind || null,
      commit: target.row.source_commit || null,
      archiveSha256: target.row.archive_sha256 || null,
      lockfileSha256: target.row.lockfile_sha256 || null,
      previousVersion: currentVersion,
      lastSnapshot: null,
      updatedAt: now,
    });
  });
}

async function tryStartAfterRollback(
  ctx: ServiceContext,
  targetRecord: HostPluginRecord,
  originalStatus: string,
): Promise<string> {
  if (originalStatus !== 'running') return '';
  try {
    await ctx.runtime.start(targetRecord);
    return '';
  } catch (err) {
    return categoryOf(err);
  }
}

function writeRollbackOkAudit(
  ctx: ServiceContext,
  id: string,
  targetVersion: string,
  currentVersion: string,
  meta: AuditMeta,
): void {
  ctx.audit.write(
    'plugin_host.rollback',
    id,
    {
      pluginId: id,
      version: targetVersion,
      fromVersion: currentVersion,
      toVersion: targetVersion,
      previousVersion: currentVersion,
      result: 'ok',
      rolledBack: true,
    },
    meta,
  );
}

function writeRollbackFailedAudit(
  ctx: ServiceContext,
  id: string,
  targetVersion: string,
  currentVersion: string,
  category: string,
  rolledBack: boolean,
  meta: AuditMeta,
): void {
  ctx.audit.write(
    'plugin_host.rollback',
    id,
    {
      pluginId: id,
      version: targetVersion,
      fromVersion: currentVersion,
      toVersion: targetVersion,
      ...(rolledBack ? { previousVersion: currentVersion } : {}),
      result: 'failed',
      errorCategory: category,
      ...(rolledBack ? { rolledBack: true } : {}),
    },
    meta,
  );
}

async function handleRollbackRestartFailure(
  ctx: ServiceContext,
  id: string,
  targetVersion: string,
  currentVersion: string,
  currentMeta: RollbackMeta,
  restartCategory: string,
  meta: AuditMeta,
  safetySnapshot: string | null,
): Promise<never> {
  ctx.runtime.setOperation(id, 'rollback');
  await ctx.runtime.stop(id);
  if (safetySnapshot) {
    try {
      restoreSnapshot(ctx.dataDir, id, safetySnapshot);
    } catch {
      ctx.runtime.failPlugin(id, 'snapshot_failed');
      ctx.runtime.setOperation(id, null);
      throw pluginError('snapshot_failed', {
        message: messageOfCategory('snapshot_failed'),
        details: {
          rolledBack: true,
          previousVersion: currentVersion,
          fromVersion: currentVersion,
          toVersion: targetVersion,
        },
      });
    }
  }
  restoreOldMetadata(ctx, id, currentMeta);
  ctx.runtime.failPlugin(id, restartCategory);
  ctx.runtime.setOperation(id, null);
  writeRollbackFailedAudit(ctx, id, targetVersion, currentVersion, restartCategory, true, meta);
  throw pluginError(restartCategory as never, {
    message: messageOfCategory(restartCategory),
    details: {
      rolledBack: true,
      previousVersion: currentVersion,
      fromVersion: currentVersion,
      toVersion: targetVersion,
    },
  });
}

function handleRollbackError(
  ctx: ServiceContext,
  id: string,
  targetVersion: string,
  currentVersion: string,
  meta: AuditMeta,
  err: unknown,
): never {
  ctx.runtime.setOperation(id, null);
  if (detailsOf(err).previousVersion === currentVersion) throw err;
  const category = categoryOf(err);
  writeRollbackFailedAudit(ctx, id, targetVersion, currentVersion, category, false, meta);
  throw pluginError(category as never, {
    message: (err as Error)?.message,
    details: {
      rolledBack: false,
      previousVersion: targetVersion,
      fromVersion: currentVersion,
      toVersion: targetVersion,
    },
  });
}

async function performRollback(
  ctx: ServiceContext,
  id: string,
  flags: { acknowledgeRisk: boolean; acknowledgeDataLoss: boolean },
  meta: AuditMeta,
): Promise<ReturnType<typeof buildDetail>> {
  const record = requireRecord(ctx, id);
  const target = resolveRollbackTarget(ctx, id, record, flags);
  const originalStatus = assertRollbackStatus(ctx, record);
  const currentVersion = record.manifest.version;
  const currentMeta = oldMetaOf(record);
  let safetySnapshot: string | null = null;
  let dataRestored = false;
  ctx.runtime.setOperation(id, 'rollback');
  try {
    await ctx.runtime.stop(id);
    if (target.dropsDataVersion) {
      // 先保留当前版本数据，避免回滚切换后启动失败时留下 dataVersion 不一致。
      safetySnapshot = createSnapshot(ctx.dataDir, id, currentVersion, ctx.clock, (message) =>
        pluginLog(ctx.logger, 'warn', message, { pluginId: id }),
      );
      restoreSnapshot(ctx.dataDir, id, record.lastSnapshot as string);
      dataRestored = true;
    }
    writeRollbackMetadata(ctx, id, target, currentVersion);
    const targetRecord = getHostRecord(ctx.db, id);
    if (!targetRecord) throw pluginError('internal', { message: '插件元数据丢失' });
    const restartCategory = await tryStartAfterRollback(ctx, targetRecord, originalStatus);
    if (restartCategory) {
      await handleRollbackRestartFailure(
        ctx,
        id,
        target.targetVersion,
        currentVersion,
        currentMeta,
        restartCategory,
        meta,
        safetySnapshot,
      );
    }
    ctx.runtime.setOperation(id, null);
    cleanupOldVersions(ctx, id, [target.targetVersion, currentVersion]);
    // 回滚成功即清该插件的更新检查缓存（AC-02）：与升级/卸载路径一致，
    // 回滚到旧版后徽标按下一次检查更新的真实结果重新出现；失败路径不动缓存。
    ctx.updateCache.delete(id);
    writeRollbackOkAudit(ctx, id, target.targetVersion, currentVersion, meta);
    return getDetail(ctx, id);
  } catch (err) {
    if (dataRestored && safetySnapshot && detailsOf(err).previousVersion !== currentVersion) {
      try {
        restoreSnapshot(ctx.dataDir, id, safetySnapshot);
      } catch {
        /* 保留原始错误；数据恢复失败不应掩盖 */
      }
    }
    return handleRollbackError(ctx, id, target.targetVersion, currentVersion, meta, err);
  }
}

export async function rollbackPlugin(
  ctx: ServiceContext,
  id: string,
  body: unknown,
  meta: AuditMeta = {},
): Promise<ReturnType<typeof buildDetail>> {
  const flags = validateRollbackBody(body);
  return ctx.heavy.run(() =>
    ctx.runtime.runExclusive(id, () => performRollback(ctx, id, flags, meta)),
  );
}
