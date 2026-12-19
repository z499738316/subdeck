/* L2 升级失败自动回滚：恢复快照/旧元数据/旧进程与新版本启动。 */
import { pluginError, messageOfCategory } from './errors.js';
import type { ServiceContext } from './service-context.js';
import { getHostRecord } from './store.js';
import type { HostPluginRecord } from './store.js';
import { restoreSnapshot } from './snapshots.js';
import type { PluginManifest } from './types.js';
import { categoryOf, removeNewVersion, restoreOldMetadata } from './upgrade-helpers.js';
import type { RollbackMeta } from './upgrade-helpers.js';

async function restoreAfterFailedStart(
  ctx: ServiceContext,
  id: string,
  newVersion: string,
  originalStatus: string,
  originalErrorCategory: string | null,
  snapshotName: string | null,
  meta: RollbackMeta,
): Promise<void> {
  ctx.runtime.setOperation(id, 'rollback');
  await ctx.runtime.stop(id);
  if (snapshotName) {
    try {
      restoreSnapshot(ctx.dataDir, id, snapshotName);
    } catch {
      ctx.runtime.failPlugin(id, 'snapshot_failed');
      ctx.runtime.setOperation(id, null);
      throw pluginError('snapshot_failed', { message: messageOfCategory('snapshot_failed') });
    }
  }
  removeNewVersion(ctx, id, newVersion);
  restoreOldMetadata(ctx, id, meta);
  const oldRecord = getHostRecord(ctx.db, id);
  if (oldRecord && originalStatus === 'running') {
    try {
      await ctx.runtime.start(oldRecord);
    } catch (err) {
      ctx.runtime.failPlugin(id, categoryOf(err));
    }
  } else if (oldRecord && originalStatus === 'error') {
    ctx.runtime.failPlugin(id, originalErrorCategory || meta.oldErrorCategory || 'crash');
  }
  ctx.runtime.setOperation(id, null);
}

export async function startUpgraded(
  ctx: ServiceContext,
  record: HostPluginRecord,
  manifest: PluginManifest,
  oldDataVersion: number,
  originalStatus: string,
  attempt: { snapshotName: string | null; old: RollbackMeta },
): Promise<void> {
  const newRecord = getHostRecord(ctx.db, record.id);
  if (!newRecord) throw pluginError('internal', { message: '插件元数据丢失' });
  if (!newRecord.enabled) return;
  const needsMigrate = manifest.dataVersion > oldDataVersion;
  ctx.runtime.setOperation(record.id, needsMigrate ? 'migrate' : 'start');
  try {
    await ctx.runtime.start(newRecord, {
      migrateFrom: needsMigrate ? oldDataVersion : null,
    });
    ctx.runtime.setOperation(record.id, null);
  } catch (err) {
    const category = categoryOf(err);
    await restoreAfterFailedStart(
      ctx,
      record.id,
      manifest.version,
      originalStatus,
      attempt.old.oldErrorCategory,
      attempt.snapshotName,
      attempt.old,
    );
    throw pluginError(category as never, {
      message: messageOfCategory(category),
      details: {
        rolledBack: true,
        previousVersion: attempt.old.oldVersion,
        fromVersion: attempt.old.oldVersion,
        toVersion: manifest.version,
      },
    });
  }
}
