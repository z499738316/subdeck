/* L2 检查更新与自动更新应用。 */
import { pluginError, messageOfCategory } from './errors.js';
import { compareSemver, validateManifest } from './manifest.js';
import { diffPermissions } from './permissions.js';
import type { AuditMeta } from './audit.js';
import type { ServiceContext, UpdateCheckResult } from './service-context.js';
import { listHostRows } from './store.js';
import type { HostPluginRecord } from './store.js';
import type { GitPackageInput } from './package-flow.js';
import { fetchGitRawFile, gitManifestPath, parseGitSource, resolveGitRef } from './git-source.js';
import type { ParsedGitSource, ResolvedRef } from './git-source.js';
import type { PluginManifest } from './types.js';
import { categoryOf, detailsOf } from './upgrade-helpers.js';
import { upgradePlugin } from './upgrade-flow.js';

interface CheckedUpdate {
  result: UpdateCheckResult;
  manifest?: PluginManifest;
}

type RemoteManifestCheck =
  { ok: true; manifest: PluginManifest } | { ok: false; error: { code: string; message: string } };

export interface CheckUpdatesResult {
  results: UpdateCheckResult[];
  checkedAt: string;
}

interface AutoApplyOutcome {
  autoApplied: boolean;
  rolledBack?: boolean;
  error?: { code: string; message: string };
}

function uploadReason(record: HostPluginRecord, checkedAt: string): UpdateCheckResult {
  return {
    pluginId: record.id,
    sourceKind: 'upload',
    updateAvailable: false,
    currentVersion: record.manifest.version,
    checkedAt,
    reason: 'unsupported',
  };
}

async function fetchCheckedManifest(
  ctx: ServiceContext,
  source: ParsedGitSource,
  resolved: ResolvedRef,
): Promise<RemoteManifestCheck> {
  const raw = await fetchGitRawFile(source, resolved.commit, gitManifestPath(source), ctx.gitFetch);
  let json: unknown;
  try {
    json = JSON.parse(raw.toString('utf8'));
  } catch {
    return { ok: false, error: { code: 'manifest_invalid', message: 'plugin.json 不是合法 JSON' } };
  }
  const validation = validateManifest(json, { currentVersion: ctx.appVersion });
  if (!validation.ok) {
    const code = String(
      (validation.error as { extra?: { code?: string } })?.extra?.code || 'manifest_invalid',
    );
    return { ok: false, error: { code, message: messageOfCategory(code) } };
  }
  return { ok: true, manifest: validation.manifest };
}

function buildAvailableCheck(
  record: HostPluginRecord,
  manifest: PluginManifest,
  resolved: ResolvedRef,
  base: UpdateCheckResult,
): CheckedUpdate {
  const permissionAdded = diffPermissions(record.manifest.permissions, manifest.permissions);
  const needsMigrate = manifest.dataVersion > record.dataVersion;
  return {
    result: {
      ...base,
      updateAvailable: true,
      targetVersion: manifest.version,
      targetCommit: resolved.commit,
      targetRef: record.ref || '',
      permissionAdded,
      dataVersionChange: needsMigrate
        ? { from: record.dataVersion, to: manifest.dataVersion, needsMigrate }
        : null,
      needsMigrate,
    },
    manifest,
  };
}

async function checkGitTarget(
  ctx: ServiceContext,
  record: HostPluginRecord,
  base: UpdateCheckResult,
): Promise<CheckedUpdate> {
  const source = parseGitSource({
    repoUrl: record.repoUrl,
    path: record.repoPath,
    ref: record.ref,
  });
  const resolved = await resolveGitRef(source, ctx.gitFetch);
  if (resolved.commit === record.commit) return { result: { ...base, reason: 'up_to_date' } };
  const checked = await fetchCheckedManifest(ctx, source, resolved);
  if (!checked.ok) return { result: { ...base, error: checked.error } };
  const manifest = checked.manifest;
  if (manifest.id !== record.id) {
    return {
      result: {
        ...base,
        error: { code: 'invalid_package', message: '仓库插件 ID 与已安装插件不一致' },
      },
    };
  }
  if (compareSemver(manifest.version, record.manifest.version) <= 0) {
    return { result: { ...base, reason: 'up_to_date', targetCommit: resolved.commit } };
  }
  if (manifest.dataVersion < record.dataVersion) {
    return {
      result: {
        ...base,
        error: { code: 'invalid_package', message: '新版本 dataVersion 低于当前版本' },
      },
    };
  }
  return buildAvailableCheck(record, manifest, resolved, base);
}

async function checkOne(ctx: ServiceContext, record: HostPluginRecord): Promise<CheckedUpdate> {
  const checkedAt = new Date(ctx.clock()).toISOString();
  if (record.sourceKind !== 'git') return { result: uploadReason(record, checkedAt) };
  const base: UpdateCheckResult = {
    pluginId: record.id,
    sourceKind: 'git',
    updateAvailable: false,
    currentVersion: record.manifest.version,
    checkedAt,
  };
  if (record.refKind === 'tag' || record.refKind === 'commit') {
    return { result: { ...base, reason: 'pinned' } };
  }
  try {
    return await checkGitTarget(ctx, record, base);
  } catch (err) {
    const code = categoryOf(err);
    return {
      result: {
        ...base,
        error: {
          code: code === 'internal' ? 'download_failed' : code,
          message: messageOfCategory(code),
        },
      },
    };
  }
}

async function applyAutoUpdate(
  ctx: ServiceContext,
  record: HostPluginRecord,
  result: UpdateCheckResult,
): Promise<AutoApplyOutcome> {
  if (!result.updateAvailable) return { autoApplied: false };
  if (!record.autoUpdate) return { autoApplied: false };
  if (result.permissionAdded?.hasAdded) return { autoApplied: false };
  const input: GitPackageInput = {
    kind: 'git',
    repoUrl: record.repoUrl,
    path: record.repoPath,
    ref: record.ref,
    ...(result.targetCommit ? { expectedCommit: result.targetCommit } : {}),
  };
  try {
    await upgradePlugin(ctx, record.id, input, {
      acknowledgeRisk: true,
      acknowledgePermissions: false,
      preUpgradeBackup: true,
    });
    ctx.audit.write('plugin_host.auto_update', record.id, {
      pluginId: record.id,
      version: result.targetVersion,
      fromVersion: result.currentVersion,
      toVersion: result.targetVersion,
      result: 'ok',
      auto: true,
      rolledBack: false,
    });
    return { autoApplied: true };
  } catch (err) {
    const code = categoryOf(err);
    const rolledBack = detailsOf(err).rolledBack === true;
    ctx.audit.write('plugin_host.auto_update', record.id, {
      pluginId: record.id,
      version: result.targetVersion,
      fromVersion: result.currentVersion,
      toVersion: result.targetVersion,
      result: 'failed',
      errorCategory: code,
      auto: true,
      rolledBack,
    });
    return { autoApplied: false, rolledBack, error: { code, message: messageOfCategory(code) } };
  }
}

function parseAutoApplyFlag(body: unknown): boolean {
  let autoApply = false;
  if (body !== undefined && body !== null) {
    if (typeof body !== 'object' || Array.isArray(body)) {
      throw pluginError('invalid_params', { message: '请求体不合法' });
    }
    const input = body as Record<string, unknown>;
    for (const key of Object.keys(input)) {
      if (key !== 'autoApply') {
        throw pluginError('invalid_params', {
          fieldErrors: [{ path: `body.${key}`, message: '不支持的字段' }],
        });
      }
    }
    if (input.autoApply !== undefined && typeof input.autoApply !== 'boolean') {
      throw pluginError('invalid_params', {
        fieldErrors: [{ path: 'body.autoApply', message: '必须是布尔值' }],
      });
    }
    autoApply = input.autoApply === true;
  }
  return autoApply;
}

export async function checkUpdatesPlugin(
  ctx: ServiceContext,
  body: unknown,
  meta: AuditMeta = {},
): Promise<CheckUpdatesResult> {
  void meta;
  const autoApply = parseAutoApplyFlag(body);
  const records = listHostRows(ctx.db);
  const results: UpdateCheckResult[] = [];
  for (const record of records) {
    const checked = await checkOne(ctx, record);
    const result = checked.result;
    if (autoApply) {
      if (record.autoUpdate && result.updateAvailable && result.permissionAdded?.hasAdded) {
        ctx.audit.write('plugin_host.auto_update', record.id, {
          pluginId: record.id,
          version: result.targetVersion,
          fromVersion: result.currentVersion,
          toVersion: result.targetVersion,
          result: 'skipped',
          reason: 'permission_added',
          auto: true,
        });
      }
      const outcome = await applyAutoUpdate(ctx, record, result);
      if (outcome.autoApplied) {
        result.autoApplied = true;
        result.updateAvailable = false;
      } else if (outcome.error) {
        result.autoApplied = false;
        result.rolledBack = outcome.rolledBack;
        result.error = outcome.error;
      }
    }
    ctx.updateCache.set(record.id, result);
    results.push(result);
  }
  return { results, checkedAt: new Date(ctx.clock()).toISOString() };
}
