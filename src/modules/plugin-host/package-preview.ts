/* L2 插件包预览结果构建：安装/升级/版本冲突分支与权限/配置差异。 */
import { applySecretDefaults, missingRequiredFields } from './config.js';
import type { StoredConfig } from './config.js';
import { compareSemver } from './manifest.js';
import {
  diffPermissions,
  permissionCategories,
  permissionCount,
  permissionRisk,
  permissionSummary,
} from './permissions.js';
import type { PluginManifest } from './types.js';
import type { HostPluginRecord } from './store.js';
import type { PreparedPackage } from './package-types.js';

export interface PreviewResult {
  sourceKind: 'git' | 'upload';
  action: 'install' | 'upgrade' | 'error';
  error?: { code: string; message: string };
  manifest: PluginManifest;
  compatibility: { constraint: string; currentVersion: string; ok: boolean };
  source: PreparedPackage['source'];
  resolvedCommit: string | null;
  archiveSha256: string | null;
  lockfileSha256: string | null;
  permissions: PluginManifest['permissions'];
  permissionSummary: ReturnType<typeof permissionSummary>;
  permissionCategories: string[];
  permissionCount: number;
  risk: ReturnType<typeof permissionRisk>;
  configFields: Array<{ key: string; label: string; type: string; required: boolean }>;
  configReload: 'restart' | 'live';
  dataVersion: number;
  existing: { id: string; name: string; version: string; dataVersion: number } | null;
  permissionAdded: ReturnType<typeof diffPermissions>;
  dataVersionChange: { from: number; to: number; needsMigrate: boolean } | null;
  needsMigrate: boolean;
  needsConfig: boolean;
  description: string;
  name: string;
  type: string;
}

type PreviewBase = Pick<
  PreviewResult,
  | 'sourceKind'
  | 'manifest'
  | 'compatibility'
  | 'source'
  | 'resolvedCommit'
  | 'archiveSha256'
  | 'lockfileSha256'
  | 'permissions'
  | 'permissionSummary'
  | 'permissionCategories'
  | 'permissionCount'
  | 'risk'
  | 'configFields'
  | 'configReload'
  | 'dataVersion'
  | 'existing'
  | 'description'
  | 'name'
  | 'type'
>;

function configNeedsInput(manifest: PluginManifest, config: StoredConfig): boolean {
  const merged = applySecretDefaults(manifest, config);
  return missingRequiredFields(manifest, merged).length > 0;
}

function buildPreviewBase(
  prepared: PreparedPackage,
  options: {
    currentVersion: string;
    existing: HostPluginRecord | null;
  },
): PreviewBase {
  const manifest = prepared.manifest;
  const existing = options.existing;
  return {
    sourceKind: prepared.source.sourceKind,
    manifest,
    compatibility: {
      constraint: manifest.compatibility.subdeck,
      currentVersion: options.currentVersion,
      ok: true,
    },
    source: prepared.source,
    resolvedCommit: prepared.source.commit,
    archiveSha256: prepared.source.archiveSha256,
    lockfileSha256: prepared.source.lockfileSha256,
    permissions: manifest.permissions,
    permissionSummary: permissionSummary(manifest.permissions),
    permissionCategories: permissionCategories(manifest.permissions),
    permissionCount: permissionCount(manifest.permissions),
    risk: permissionRisk(manifest.permissions),
    configFields: manifest.configSchema.map((field) => ({
      key: field.key,
      label: field.label,
      type: field.type,
      required: Boolean(field.required),
    })),
    configReload: manifest.configReload,
    dataVersion: manifest.dataVersion,
    existing: existing
      ? {
          id: existing.id,
          name: existing.manifest.name,
          version: existing.manifest.version,
          dataVersion: existing.dataVersion,
        }
      : null,
    description: manifest.description,
    name: manifest.name,
    type: manifest.type,
  };
}

function installPreview(base: PreviewBase): PreviewResult {
  const needsConfig = configNeedsInput(base.manifest, { values: {}, secrets: {} });
  return {
    ...base,
    action: 'install',
    permissionAdded: diffPermissions(
      { network: [], allowPrivateNetwork: false, hostApi: [], publicHttp: false },
      base.manifest.permissions,
    ),
    dataVersionChange: null,
    needsMigrate: false,
    needsConfig,
  };
}

function versionErrorPreview(
  base: PreviewBase,
  existing: HostPluginRecord,
  error: { code: string; message: string },
): PreviewResult {
  return {
    ...base,
    action: 'error',
    error,
    permissionAdded: diffPermissions(existing.manifest.permissions, base.manifest.permissions),
    dataVersionChange: null,
    needsMigrate: false,
    needsConfig: false,
  };
}

function upgradePreview(
  base: PreviewBase,
  existing: HostPluginRecord,
  existingConfig: StoredConfig | null,
): PreviewResult {
  const manifest = base.manifest;
  const permissionAdded = diffPermissions(existing.manifest.permissions, manifest.permissions);
  const needsMigrate = manifest.dataVersion > existing.dataVersion;
  const currentConfig = existingConfig || { values: {}, secrets: {} };
  return {
    ...base,
    action: 'upgrade',
    permissionAdded,
    dataVersionChange: needsMigrate
      ? { from: existing.dataVersion, to: manifest.dataVersion, needsMigrate }
      : null,
    needsMigrate,
    needsConfig: configNeedsInput(manifest, currentConfig),
  };
}

export function buildPreview(
  prepared: PreparedPackage,
  options: {
    currentVersion: string;
    existing: HostPluginRecord | null;
    existingConfig: StoredConfig | null;
  },
): PreviewResult {
  const base = buildPreviewBase(prepared, {
    currentVersion: options.currentVersion,
    existing: options.existing,
  });
  const existing = options.existing;
  if (!existing) return installPreview(base);
  const manifest = prepared.manifest;
  const versionCompare = compareSemver(manifest.version, existing.manifest.version);
  if (versionCompare <= 0) {
    return versionErrorPreview(base, existing, {
      code: 'version_not_higher',
      message: '目标版本不高于当前版本',
    });
  }
  if (manifest.dataVersion < existing.dataVersion) {
    return versionErrorPreview(base, existing, {
      code: 'invalid_package',
      message: '新版本 dataVersion 低于当前版本',
    });
  }
  return upgradePreview(base, existing, options.existingConfig);
}
