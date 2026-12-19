/* L2 插件预览与安装服务。 */
import path from 'node:path';
import { pluginError, fieldError } from './errors.js';
import { applySecretDefaults, missingRequiredFields } from './config.js';
import type { StoredConfig } from './config.js';
import type { AuditMeta } from './audit.js';
import type { ServiceContext } from './service-context.js';
import { buildDetail, getDetail, requireRecord } from './query.js';
import {
  listHostRows,
  getHostRecord,
  insertHostPlugin,
  insertVersionRow,
  transaction,
  countHostPlugins,
  listVersionRows,
  deleteVersionRow,
} from './store.js';
import { versionRoot, versionsRoot, listSubdirs, removeTreeStrict } from './paths.js';
import { preparePackage, stageVersion, buildPreview } from './package-flow.js';
import type { PackageInput, PreparedPackage, PreviewResult } from './package-flow.js';
import { PLUGIN_MAX_COUNT } from './types.js';
import type { PluginManifest } from './types.js';

export async function previewPlugin(
  ctx: ServiceContext,
  input: PackageInput,
): Promise<PreviewResult> {
  return ctx.heavy.run(async () => {
    // 只做一次下载/提取：prepare -> 生成预览 -> 清理。
    const prepared = await preparePackage(input, {
      appVersion: ctx.appVersion,
      gitFetch: ctx.gitFetch,
      npmRegistry: ctx.npmRegistry,
      requireExpected: false,
    });
    try {
      const existingRecord = getHostRecord(ctx.db, prepared.manifest.id);
      let existingConfig: StoredConfig | null = null;
      if (existingRecord) {
        try {
          existingConfig = ctx.getConfig(existingRecord);
        } catch {
          existingConfig = null;
        }
      }
      return buildPreview(prepared, {
        currentVersion: ctx.appVersion,
        existing: existingRecord,
        existingConfig,
      });
    } finally {
      prepared.cleanup();
    }
  });
}

function assertAcknowledgeRisk(flags: { acknowledgeRisk?: unknown }): void {
  if (flags.acknowledgeRisk !== true) {
    throw pluginError('invalid_params', {
      message: '请先确认安装风险',
      fieldErrors: [fieldError('acknowledgeRisk', '必须显式确认风险')],
    });
  }
}

function isConfigComplete(manifest: PluginManifest, config: StoredConfig): boolean {
  return missingRequiredFields(manifest, config).length === 0;
}

async function stagePreparedVersion(
  ctx: ServiceContext,
  id: string,
  prepared: PreparedPackage,
  manifest: PluginManifest,
): Promise<Awaited<ReturnType<typeof stageVersion>>> {
  ctx.runtime.setOperation(id, prepared.needsInstall ? 'download' : 'verify');
  try {
    ctx.runtime.setOperation(id, 'verify');
    return await stageVersion(prepared, {
      dataDir: ctx.dataDir,
      pluginId: id,
      version: manifest.version,
      npmRegistry: ctx.npmRegistry,
      npmTimeoutMs: ctx.timings.npmTimeoutMs,
      spawnImpl: ctx.options.spawnImpl,
      onStage: (stage) => ctx.runtime.setOperation(id, stage),
    });
  } catch (err) {
    ctx.runtime.setOperation(id, null);
    throw err;
  }
}

function sourceFieldsOf(
  prepared: PreparedPackage,
  staged: Awaited<ReturnType<typeof stageVersion>>,
) {
  return {
    sourceKind: prepared.source.sourceKind,
    repoUrl: prepared.source.repoUrl,
    repoPath: prepared.source.path,
    ref: prepared.source.ref,
    refKind: prepared.source.refKind,
    commit: prepared.source.commit,
    archiveSha256: prepared.source.archiveSha256,
    lockfileSha256: staged.lockfileSha256 || prepared.source.lockfileSha256,
  };
}

function persistInstalled(
  ctx: ServiceContext,
  id: string,
  manifest: PluginManifest,
  prepared: PreparedPackage,
  staged: Awaited<ReturnType<typeof stageVersion>>,
  configComplete: boolean,
  now: string,
): void {
  try {
    transaction(ctx.db, () => {
      if (countHostPlugins(ctx.db) >= PLUGIN_MAX_COUNT) {
        throw pluginError('invalid_package', { message: '最多安装 50 个插件' });
      }
      insertHostPlugin(ctx.db, {
        manifest,
        enabled: configComplete,
        ...sourceFieldsOf(prepared, staged),
        now,
      });
      insertVersionRow(ctx.db, {
        manifest,
        enabled: configComplete,
        ...sourceFieldsOf(prepared, staged),
        now,
      });
    });
  } catch (err) {
    ctx.runtime.setOperation(id, null);
    removeTreeStrict(
      path.resolve(ctx.dataDir, 'plugins'),
      versionRoot(ctx.dataDir, id, manifest.version),
    );
    throw err;
  }
}

async function startInstalledIfConfigured(
  ctx: ServiceContext,
  id: string,
  configComplete: boolean,
): Promise<string> {
  const record = requireRecord(ctx, id);
  if (!configComplete) return '';
  try {
    await ctx.runtime.start(record);
    return '';
  } catch (err) {
    return String((err as { extra?: { code?: string } })?.extra?.code || 'internal');
  }
}

function auditInstallSuccess(
  ctx: ServiceContext,
  id: string,
  manifest: PluginManifest,
  prepared: PreparedPackage,
  staged: Awaited<ReturnType<typeof stageVersion>>,
  startCategory: string,
  meta: AuditMeta,
): void {
  ctx.audit.write(
    'plugin_host.install',
    id,
    {
      pluginId: id,
      version: manifest.version,
      sourceKind: prepared.source.sourceKind,
      ...(prepared.source.commit ? { commit: prepared.source.commit } : {}),
      ...(prepared.source.archiveSha256 ? { archiveSha256: prepared.source.archiveSha256 } : {}),
      ...(staged.lockfileSha256 ? { lockfileSha256: staged.lockfileSha256 } : {}),
      permissionCount:
        manifest.permissions.network.length +
        manifest.permissions.hostApi.length +
        (manifest.permissions.allowPrivateNetwork ? 1 : 0) +
        (manifest.permissions.publicHttp ? 1 : 0),
      result: 'ok',
      ...(startCategory ? { errorCategory: startCategory } : {}),
    },
    meta,
  );
}

async function runInstallExclusive(
  ctx: ServiceContext,
  id: string,
  manifest: PluginManifest,
  prepared: PreparedPackage,
  meta: AuditMeta,
): Promise<ReturnType<typeof buildDetail>> {
  if (getHostRecord(ctx.db, id)) {
    throw pluginError('already_installed', { message: '插件已安装' });
  }
  if (countHostPlugins(ctx.db) >= PLUGIN_MAX_COUNT) {
    throw pluginError('invalid_package', { message: '最多安装 50 个插件' });
  }
  const staged = await stagePreparedVersion(ctx, id, prepared, manifest);
  const now = new Date(ctx.clock()).toISOString();
  const emptyConfig = applySecretDefaults(manifest, { values: {}, secrets: {} });
  const configComplete = isConfigComplete(manifest, emptyConfig);
  persistInstalled(ctx, id, manifest, prepared, staged, configComplete, now);
  ctx.runtime.setOperation(id, null);
  const startCategory = await startInstalledIfConfigured(ctx, id, configComplete);
  const detail = getDetail(ctx, id);
  auditInstallSuccess(ctx, id, manifest, prepared, staged, startCategory, meta);
  return detail;
}

export async function installPlugin(
  ctx: ServiceContext,
  input: PackageInput,
  flags: { acknowledgeRisk?: unknown },
  meta: AuditMeta = {},
): Promise<ReturnType<typeof buildDetail>> {
  assertAcknowledgeRisk(flags);
  return ctx.heavy.run(async () => {
    let prepared: PreparedPackage | null = null;
    try {
      prepared = await preparePackage(input, {
        appVersion: ctx.appVersion,
        gitFetch: ctx.gitFetch,
        npmRegistry: ctx.npmRegistry,
        requireExpected: true,
      });
      const manifest = prepared.manifest;
      const id = manifest.id;
      if (getHostRecord(ctx.db, id)) {
        throw pluginError('already_installed', { message: '插件已安装' });
      }
      const ready = prepared;
      return await ctx.runtime.runExclusive(id, () =>
        runInstallExclusive(ctx, id, manifest, ready, meta),
      );
    } catch (err) {
      const category = String((err as { extra?: { code?: string } })?.extra?.code || 'internal');
      const manifest = prepared?.manifest;
      auditInstallFailure(ctx, input, manifest, category, meta);
      throw err;
    } finally {
      prepared?.cleanup();
    }
  });
}

function auditInstallFailure(
  ctx: ServiceContext,
  input: PackageInput,
  manifest: { id?: string; version?: string } | undefined,
  category: string,
  meta: AuditMeta,
): void {
  const id = manifest?.id || 'unknown';
  ctx.audit.write(
    'plugin_host.install',
    id,
    {
      pluginId: id,
      ...(manifest?.version ? { version: manifest.version } : {}),
      sourceKind: input.kind,
      result: 'failed',
      errorCategory: category,
    },
    meta,
  );
}

function cleanupOldVersions(ctx: ServiceContext, id: string, keep: string[]): void {
  const versionsDir = versionsRoot(ctx.dataDir, id);
  const keepSet = new Set(keep);
  for (const name of listSubdirs(versionsDir)) {
    if (!keepSet.has(name)) {
      try {
        removeTreeStrict(versionsDir, path.join(versionsDir, name));
      } catch {
        /* 清理旧版本失败不阻塞升级结果 */
      }
    }
  }
  const rows = listVersionRows(ctx.db, id);
  for (const row of rows) {
    if (!keepSet.has(String(row.version))) {
      deleteVersionRow(ctx.db, id, String(row.version));
    }
  }
}

export { cleanupOldVersions, buildDetail, listHostRows };
