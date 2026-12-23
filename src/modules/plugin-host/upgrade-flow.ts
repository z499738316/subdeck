/* L2 升级流程：下载/校验/快照/暂存/切换/启动/清理与失败审计回滚。 */
import { pluginError, messageOfCategory } from './errors.js';
import { pluginLog } from './log-util.js';
import type { AuditMeta } from './audit.js';
import type { ServiceContext } from './service-context.js';
import { getDetail, requireRecord } from './query.js';
import type { buildDetail } from './query.js';
import { insertVersionRow, transaction, updateHostPlugin } from './store.js';
import type { HostPluginRecord } from './store.js';
import { preparePackage, stageVersion } from './package-flow.js';
import type { PackageInput, PreparedPackage } from './package-flow.js';
import { cleanupOldVersions } from './service-install.js';
import { createSnapshot } from './snapshots.js';
import type { PluginManifest } from './types.js';
import {
  assertUpgradeRisk,
  categoryOf,
  detailsOf,
  fieldErrorsOf,
  mergeGitDefaults,
  metadataUpdate,
  nowIso,
  oldMetaOf,
  validateUpgradeTarget,
  versionRowInput,
  writePermissionConfirmAudit,
} from './upgrade-helpers.js';
import type { RollbackMeta, UpgradeFlags } from './upgrade-helpers.js';
import { startUpgraded } from './upgrade-restore.js';

interface UpgradeState {
  prepared: PreparedPackage | null;
  old: RollbackMeta | null;
  target: PluginManifest | null;
  lockfile: string | null;
  snapshot: string | null;
  eligible: boolean;
  rolledBack: boolean;
}

function createUpgradeState(): UpgradeState {
  return {
    prepared: null,
    old: null,
    target: null,
    lockfile: null,
    snapshot: null,
    eligible: false,
    rolledBack: false,
  };
}

function ensureUpgradeStatus(ctx: ServiceContext, record: HostPluginRecord): void {
  const status = ctx.runtime.statusOf(record);
  if (status === 'starting' || status === 'stopping' || status === 'updating') {
    throw pluginError('plugin_busy', { message: messageOfCategory('plugin_busy') });
  }
}

async function stagePreparedUpgrade(
  ctx: ServiceContext,
  id: string,
  prepared: PreparedPackage,
  record: HostPluginRecord,
  flags: UpgradeFlags,
  state: UpgradeState,
): Promise<Awaited<ReturnType<typeof stageVersion>>> {
  const forcedSnapshot = prepared.manifest.dataVersion > record.dataVersion;
  const wantBackup = forcedSnapshot || flags.preUpgradeBackup !== false;
  ctx.runtime.setOperation(id, 'verify');
  if (wantBackup) {
    state.snapshot = createSnapshot(
      ctx.dataDir,
      id,
      record.manifest.version,
      ctx.clock,
      (message) => pluginLog(ctx.logger, 'warn', message, { pluginId: id }),
    );
  }
  const staged = await stageVersion(prepared, {
    dataDir: ctx.dataDir,
    pluginId: id,
    version: prepared.manifest.version,
    npmRegistry: ctx.npmRegistry,
    npmTimeoutMs: ctx.timings.npmTimeoutMs,
    spawnImpl: ctx.options.spawnImpl,
    onStage: (stage) => ctx.runtime.setOperation(id, stage),
  });
  state.lockfile = staged.lockfileSha256;
  return staged;
}

async function stopOldForUpgrade(
  ctx: ServiceContext,
  id: string,
  record: HostPluginRecord,
): Promise<string> {
  const originalStatus = ctx.runtime.statusOf(record);
  if (originalStatus !== 'stopped') {
    ctx.runtime.setOperation(id, 'stop_old');
    await ctx.runtime.stop(id);
  }
  return originalStatus;
}

function switchUpgradeMetadata(
  ctx: ServiceContext,
  id: string,
  prepared: PreparedPackage,
  staged: Awaited<ReturnType<typeof stageVersion>>,
  record: HostPluginRecord,
  snapshot: string | null,
): void {
  const now = nowIso(ctx);
  ctx.runtime.setOperation(id, 'switch');
  transaction(ctx.db, () => {
    updateHostPlugin(
      ctx.db,
      id,
      metadataUpdate(prepared.manifest, prepared, staged.lockfileSha256, {
        previousVersion: record.manifest.version,
        lastSnapshot: snapshot,
        updatedAt: now,
      }),
    );
    insertVersionRow(
      ctx.db,
      versionRowInput(prepared.manifest, prepared, staged.lockfileSha256, now),
    );
  });
}

function writeUpgradeAudit(
  ctx: ServiceContext,
  id: string,
  prepared: PreparedPackage,
  lockfileSha: string | null,
  record: HostPluginRecord,
  meta: AuditMeta,
): void {
  ctx.audit.write(
    'plugin_host.upgrade',
    id,
    {
      pluginId: id,
      version: prepared.manifest.version,
      fromVersion: record.manifest.version,
      toVersion: prepared.manifest.version,
      previousVersion: record.manifest.version,
      sourceKind: prepared.source.sourceKind,
      ...(prepared.source.commit ? { commit: prepared.source.commit } : {}),
      ...(prepared.source.archiveSha256 ? { archiveSha256: prepared.source.archiveSha256 } : {}),
      ...(lockfileSha ? { lockfileSha256: lockfileSha } : {}),
      result: 'ok',
      rolledBack: false,
    },
    meta,
  );
}

async function performUpgrade(
  ctx: ServiceContext,
  id: string,
  input: PackageInput,
  flags: UpgradeFlags,
  meta: AuditMeta,
  state: UpgradeState,
): Promise<ReturnType<typeof buildDetail>> {
  const record = requireRecord(ctx, id);
  const old = oldMetaOf(record);
  state.old = old;
  ensureUpgradeStatus(ctx, record);
  ctx.runtime.setOperation(id, 'download');
  const prepared = await preparePackage(input, {
    appVersion: ctx.appVersion,
    gitFetch: ctx.gitFetch,
    npmRegistry: ctx.npmRegistry,
    requireExpected: true,
  });
  state.prepared = prepared;
  state.target = prepared.manifest;
  const added = validateUpgradeTarget(record, prepared.manifest, flags);
  if (added.hasAdded) writePermissionConfirmAudit(ctx, record, prepared.manifest, meta);
  state.eligible = true;
  const staged = await stagePreparedUpgrade(ctx, id, prepared, record, flags, state);
  const originalStatus = await stopOldForUpgrade(ctx, id, record);
  switchUpgradeMetadata(ctx, id, prepared, staged, record, state.snapshot);
  await startUpgraded(ctx, record, prepared.manifest, record.dataVersion, originalStatus, {
    snapshotName: state.snapshot,
    old,
  });
  ctx.runtime.setOperation(id, null);
  cleanupOldVersions(ctx, id, [prepared.manifest.version, record.manifest.version]);
  // 升级成功即清该插件的更新检查缓存（AC-02）：列表不再残留「可升级」徽标，
  // 下一次手动检查更新按真实版本重新判定；失败路径不动缓存。
  ctx.updateCache.delete(id);
  state.rolledBack = false;
  writeUpgradeAudit(ctx, id, prepared, staged.lockfileSha256, record, meta);
  return getDetail(ctx, id);
}

function writeUpgradeFailureAudit(
  ctx: ServiceContext,
  id: string,
  input: PackageInput,
  meta: AuditMeta,
  preparedNow: PreparedPackage | null,
  lockfileSha: string | null,
  category: string,
  oldVersion: string,
  toVersion: string,
  rolledBack: boolean,
): void {
  ctx.audit.write(
    'plugin_host.upgrade',
    id,
    {
      pluginId: id,
      version: toVersion,
      fromVersion: oldVersion,
      toVersion,
      previousVersion: oldVersion,
      sourceKind: preparedNow ? preparedNow.source.sourceKind : input.kind,
      ...(preparedNow?.source.commit ? { commit: preparedNow.source.commit } : {}),
      ...(preparedNow?.source.archiveSha256
        ? { archiveSha256: preparedNow.source.archiveSha256 }
        : {}),
      ...(lockfileSha ? { lockfileSha256: lockfileSha } : {}),
      result: 'failed',
      errorCategory: category,
      rolledBack,
    },
    meta,
  );
}

function handleUpgradeFailure(
  ctx: ServiceContext,
  id: string,
  input: PackageInput,
  initial: HostPluginRecord,
  meta: AuditMeta,
  state: UpgradeState,
  err: unknown,
): never {
  ctx.runtime.setOperation(id, null);
  const preparedNow = state.prepared as PreparedPackage | null;
  const oldNow = state.old as RollbackMeta | null;
  const targetNow = state.target as PluginManifest | null;
  const category = categoryOf(err);
  const oldVersion = oldNow ? oldNow.oldVersion : initial.manifest.version;
  const toVersion = targetNow ? targetNow.version : initial.manifest.version;
  const existingDetails = detailsOf(err);
  const rolledBack =
    existingDetails.rolledBack === true ||
    (state.eligible && existingDetails.requiresPermissionConfirm !== true);
  const detail: Record<string, unknown> = { ...existingDetails };
  if (state.eligible || existingDetails.requiresPermissionConfirm) {
    detail.rolledBack = rolledBack;
    detail.previousVersion = oldVersion;
    detail.fromVersion = oldVersion;
    detail.toVersion = toVersion;
  }
  writeUpgradeFailureAudit(
    ctx,
    id,
    input,
    meta,
    preparedNow,
    state.lockfile,
    category,
    oldVersion,
    toVersion,
    rolledBack,
  );
  if ((err as { extra?: { code?: string } })?.extra?.code && Object.keys(detail).length) {
    throw pluginError(category as never, {
      message: (err as Error)?.message,
      fieldErrors: fieldErrorsOf(err) as never,
      details: detail,
    });
  }
  throw err;
}

function cleanupUpgrade(state: UpgradeState): void {
  const cleanup = (state.prepared as PreparedPackage | null)?.cleanup;
  if (typeof cleanup === 'function') cleanup();
}

export async function upgradePlugin(
  ctx: ServiceContext,
  id: string,
  rawInput: PackageInput,
  flags: UpgradeFlags,
  meta: AuditMeta = {},
): Promise<ReturnType<typeof buildDetail>> {
  assertUpgradeRisk(flags);
  const initial = requireRecord(ctx, id);
  const input = mergeGitDefaults(initial, rawInput);
  const state = createUpgradeState();
  return ctx.heavy.run(async () => {
    try {
      return await ctx.runtime.runExclusive(id, () =>
        performUpgrade(ctx, id, input, flags, meta, state),
      );
    } catch (err) {
      return handleUpgradeFailure(ctx, id, input, initial, meta, state, err);
    } finally {
      cleanupUpgrade(state);
    }
  });
}
