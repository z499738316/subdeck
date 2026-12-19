/* L2 升级/回滚公共辅助：来源默认值、风险校验、元数据快照与升级目标校验。 */
import { pluginError } from './errors.js';
import { compareSemver } from './manifest.js';
import { diffPermissions } from './permissions.js';
import type { AuditMeta } from './audit.js';
import type { ServiceContext } from './service-context.js';
import { deleteVersionRow, transaction, updateHostPlugin } from './store.js';
import type { HostPluginRecord } from './store.js';
import type { PackageInput, PreparedPackage } from './package-flow.js';
import { removeTreeStrict, versionRoot, versionsRoot } from './paths.js';
import type { PluginManifest } from './types.js';

export interface UpgradeFlags {
  acknowledgeRisk?: unknown;
  acknowledgePermissions?: unknown;
  preUpgradeBackup?: unknown;
}

export interface RollbackMeta {
  oldVersion: string;
  oldDataVersion: number;
  oldPreviousVersion: string | null;
  oldSnapshot: string | null;
  oldManifest: PluginManifest;
  oldErrorCategory: string | null;
  oldSource: Record<string, unknown>;
}

export function nowIso(ctx: ServiceContext): string {
  return new Date(ctx.clock()).toISOString();
}

export function categoryOf(err: unknown): string {
  return String((err as { extra?: { code?: unknown } })?.extra?.code || 'internal');
}

export function detailsOf(err: unknown): Record<string, unknown> {
  const value = (err as { extra?: { details?: unknown } })?.extra?.details;
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

export function fieldErrorsOf(err: unknown): unknown {
  return (err as { extra?: { fieldErrors?: unknown } })?.extra?.fieldErrors;
}

export function mergeGitDefaults(record: HostPluginRecord, input: PackageInput): PackageInput {
  if (input.kind !== 'git') return input;
  if (record.sourceKind === 'upload') {
    throw pluginError('unsupported', {
      message: '上传来源插件请上传新包升级',
      fieldErrors: [{ path: 'body.sourceKind', message: '上传来源需再次上传新包' }],
    });
  }
  return {
    kind: 'git',
    repoUrl: input.repoUrl || record.repoUrl,
    path: input.path !== undefined ? input.path : record.repoPath,
    ref: input.ref !== undefined ? input.ref : record.ref,
    ...(input.expectedCommit !== undefined ? { expectedCommit: input.expectedCommit } : {}),
  };
}

export function assertUpgradeRisk(flags: UpgradeFlags): void {
  if (flags.acknowledgeRisk !== true) {
    throw pluginError('invalid_params', {
      message: '请先确认升级风险',
      fieldErrors: [{ path: 'acknowledgeRisk', message: '必须显式确认风险' }],
    });
  }
  if (flags.preUpgradeBackup !== undefined && typeof flags.preUpgradeBackup !== 'boolean') {
    throw pluginError('invalid_params', {
      fieldErrors: [{ path: 'preUpgradeBackup', message: '必须是布尔值' }],
    });
  }
}

export function oldMetaOf(record: HostPluginRecord): RollbackMeta {
  return {
    oldVersion: record.manifest.version,
    oldDataVersion: record.dataVersion,
    oldPreviousVersion: record.previousVersion,
    oldSnapshot: record.lastSnapshot,
    oldManifest: record.manifest,
    oldErrorCategory: record.lastError?.category || null,
    oldSource: {
      repoUrl: record.repoUrl,
      ref: record.ref,
      refKind: record.refKind,
      commit: record.commit,
      archiveSha256: record.archiveSha256,
      lockfileSha256: record.lockfileSha256,
      sourceKind: record.sourceKind,
      repoPath: record.repoPath,
    },
  };
}

export function metadataUpdate(
  manifest: PluginManifest,
  prepared: PreparedPackage,
  lockfileSha: string | null,
  extra: Record<string, unknown>,
) {
  return {
    name: manifest.name,
    version: manifest.version,
    type: manifest.type,
    description: manifest.description,
    configReload: manifest.configReload,
    dataVersion: manifest.dataVersion,
    manifestJson: JSON.stringify(manifest),
    sourceKind: prepared.source.sourceKind,
    repoUrl: prepared.source.repoUrl,
    repoPath: prepared.source.path,
    ref: prepared.source.ref,
    refKind: prepared.source.refKind,
    commit: prepared.source.commit,
    archiveSha256: prepared.source.archiveSha256,
    lockfileSha256: lockfileSha || prepared.source.lockfileSha256,
    ...extra,
  };
}

export function versionRowInput(
  manifest: PluginManifest,
  prepared: PreparedPackage,
  lockfileSha: string | null,
  now: string,
) {
  return {
    manifest,
    enabled: true,
    sourceKind: prepared.source.sourceKind,
    repoUrl: prepared.source.repoUrl,
    repoPath: prepared.source.path,
    ref: prepared.source.ref,
    refKind: prepared.source.refKind,
    commit: prepared.source.commit,
    archiveSha256: prepared.source.archiveSha256,
    lockfileSha256: lockfileSha || prepared.source.lockfileSha256,
    now,
  };
}

export function validateUpgradeTarget(
  record: HostPluginRecord,
  manifest: PluginManifest,
  flags: UpgradeFlags,
) {
  if (manifest.id !== record.id) {
    throw pluginError('invalid_package', {
      fieldErrors: [{ path: 'manifest.id', message: '插件 ID 安装后不可变' }],
    });
  }
  if (compareSemver(manifest.version, record.manifest.version) <= 0) {
    throw pluginError('version_not_higher', {
      message: '目标版本不高于当前版本',
      fieldErrors: [{ path: 'manifest.version', message: '目标版本必须更高' }],
    });
  }
  if (manifest.dataVersion < record.dataVersion) {
    throw pluginError('invalid_package', {
      message: '新版本 dataVersion 低于当前版本',
      fieldErrors: [{ path: 'manifest.dataVersion', message: 'dataVersion 不得降低' }],
    });
  }
  if (manifest.dataVersion > record.dataVersion && !record.enabled) {
    throw pluginError('invalid_state', { message: '升级数据版本前需启用插件' });
  }
  const added = diffPermissions(record.manifest.permissions, manifest.permissions);
  if (added.hasAdded && flags.acknowledgePermissions !== true) {
    throw pluginError('confirmation_required', {
      message: '新版本新增权限，需重新确认后升级',
      details: {
        requiresPermissionConfirm: true,
        previousVersion: record.manifest.version,
        fromVersion: record.manifest.version,
        toVersion: manifest.version,
      },
    });
  }
  return added;
}

export function writePermissionConfirmAudit(
  ctx: ServiceContext,
  record: HostPluginRecord,
  manifest: PluginManifest,
  meta: AuditMeta,
): void {
  ctx.audit.write(
    'plugin_host.permission_confirm',
    record.id,
    {
      pluginId: record.id,
      version: manifest.version,
      fromVersion: record.manifest.version,
      toVersion: manifest.version,
      permissionCount:
        manifest.permissions.network.length +
        manifest.permissions.hostApi.length +
        (manifest.permissions.allowPrivateNetwork ? 1 : 0) +
        (manifest.permissions.publicHttp ? 1 : 0),
      result: 'ok',
    },
    meta,
  );
}

export function removeNewVersion(ctx: ServiceContext, id: string, version: string): void {
  try {
    removeTreeStrict(versionsRoot(ctx.dataDir, id), versionRoot(ctx.dataDir, id, version));
  } catch {
    /* ignore */
  }
  try {
    deleteVersionRow(ctx.db, id, version);
  } catch {
    /* ignore */
  }
}

export function restoreOldMetadata(ctx: ServiceContext, id: string, meta: RollbackMeta): void {
  const now = nowIso(ctx);
  transaction(ctx.db, () => {
    updateHostPlugin(ctx.db, id, {
      name: meta.oldManifest.name,
      version: meta.oldVersion,
      type: meta.oldManifest.type,
      description: meta.oldManifest.description,
      configReload: meta.oldManifest.configReload,
      dataVersion: meta.oldDataVersion,
      manifestJson: JSON.stringify(meta.oldManifest),
      sourceKind: meta.oldSource.sourceKind,
      repoUrl: meta.oldSource.repoUrl,
      repoPath: meta.oldSource.repoPath,
      ref: meta.oldSource.ref,
      refKind: meta.oldSource.refKind,
      commit: meta.oldSource.commit,
      archiveSha256: meta.oldSource.archiveSha256,
      lockfileSha256: meta.oldSource.lockfileSha256,
      previousVersion: meta.oldPreviousVersion,
      lastSnapshot: meta.oldSnapshot,
      updatedAt: now,
    });
  });
}
