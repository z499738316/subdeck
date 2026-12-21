/* L2 列表/详情视图与统计：由 DB 记录 + 运行时状态 + 更新缓存派生，不含任何密钥值。 */
import { pluginError, messageOfCategory } from './errors.js';
import { missingRequiredFields } from './config.js';
import { treeStats } from './archive.js';
import { ID_SAFE_PATTERN, dataRoot, logsRoot, versionRoot } from './paths.js';
import { fileExistsRegular } from './paths.js';
import { getHostRecord, listHostRows } from './store.js';
import type { HostPluginRecord } from './store.js';
import type { ServiceContext, UpdateCheckResult } from './service-context.js';
import type {
  LastErrorView,
  PluginDetailView,
  PluginListResult,
  PluginListStats,
  PluginSummaryView,
  RuntimeStatus,
} from './types.js';

function activeError(
  ctx: ServiceContext,
  record: HostPluginRecord,
  status: RuntimeStatus,
): LastErrorView | null {
  if (status !== 'error') return null;
  const entry = ctx.runtime.entryOf(record.id);
  if (entry?.lastError) {
    return {
      category: entry.lastError.category,
      at: entry.lastError.at,
      message: entry.lastError.message || messageOfCategory(entry.lastError.category),
    };
  }
  if (record.lastError) {
    return {
      category: record.lastError.category,
      at: record.lastError.at,
      message: record.lastError.message || messageOfCategory(record.lastError.category),
    };
  }
  return { category: 'internal', at: record.updatedAt, message: messageOfCategory('internal') };
}

function needsConfigOf(ctx: ServiceContext, record: HostPluginRecord): boolean {
  try {
    return missingRequiredFields(record.manifest, ctx.getConfig(record)).length > 0;
  } catch {
    return true;
  }
}

function updateOf(ctx: ServiceContext, id: string): UpdateCheckResult | null {
  return ctx.updateCache.get(id) || null;
}

function statusOf(ctx: ServiceContext, record: HostPluginRecord): RuntimeStatus {
  const operation = ctx.runtime.operationOf(record.id);
  if (operation) return 'updating';
  return ctx.runtime.statusOf(record);
}

export function buildSummary(ctx: ServiceContext, record: HostPluginRecord): PluginSummaryView {
  const status = statusOf(ctx, record);
  const update = updateOf(ctx, record.id);
  const entry = ctx.runtime.entryOf(record.id);
  return {
    id: record.id,
    name: record.manifest.name,
    displayName: record.displayName,
    version: record.manifest.version,
    type: record.manifest.type,
    description: record.manifest.description || '',
    menu: record.manifest.menu || null,
    permissions: record.manifest.permissions,
    enabled: record.enabled,
    status,
    healthAt: entry?.healthAt || record.healthAt || null,
    lastError: activeError(ctx, record, status),
    updateAvailable: Boolean(update?.updateAvailable),
    ...(update?.updateAvailable && update.targetVersion
      ? { updateTargetVersion: update.targetVersion }
      : {}),
    needsConfig: needsConfigOf(ctx, record),
    sourceKind: record.sourceKind,
    autoUpdate: record.autoUpdate,
    autoRestart: record.autoRestart,
    operation: ctx.runtime.operationOf(record.id),
    previousVersion: record.previousVersion,
    hasUi: Boolean(record.manifest.ui && record.manifest.ui.entry),
    dataVersion: record.dataVersion,
    configReload: record.manifest.configReload,
    installedAt: record.installedAt,
    updatedAt: record.updatedAt,
  };
}

function statsOf(items: PluginSummaryView[]): PluginListStats {
  const stats: PluginListStats = {
    installed: items.length,
    running: 0,
    stopped: 0,
    updatable: 0,
    error: 0,
    needsConfig: 0,
  };
  for (const item of items) {
    if (item.status === 'running') stats.running += 1;
    if (item.status === 'stopped') stats.stopped += 1;
    if (item.status === 'error') stats.error += 1;
    if (item.updateAvailable) stats.updatable += 1;
    if (item.needsConfig) stats.needsConfig += 1;
  }
  return stats;
}

export function listPlugins(ctx: ServiceContext): PluginListResult {
  const items = listHostRows(ctx.db)
    .filter((record) => ID_SAFE_PATTERN.test(record.id))
    .map((record) => buildSummary(ctx, record));
  return { items, stats: statsOf(items) };
}

function safeTreeBytes(target: string): number | null {
  try {
    return treeStats(target).bytes;
  } catch {
    return null;
  }
}

function dataAndLogBytes(
  ctx: ServiceContext,
  id: string,
): { dataBytes: number | null; logBytes: number | null } {
  const logBytes = safeTreeBytes(logsRoot(ctx.dataDir, id));
  const total = safeTreeBytes(dataRoot(ctx.dataDir, id));
  if (total === null) return { dataBytes: null, logBytes };
  return { dataBytes: Math.max(0, total - (logBytes || 0)), logBytes };
}

function configDetail(ctx: ServiceContext, record: HostPluginRecord) {
  try {
    const config = ctx.getConfig(record);
    const missing = missingRequiredFields(record.manifest, config);
    return { configComplete: missing.length === 0, missingConfig: missing };
  } catch {
    return {
      configComplete: false,
      missingConfig: record.manifest.configSchema.filter((f) => f.required).map((f) => f.key),
    };
  }
}

export function buildDetail(ctx: ServiceContext, record: HostPluginRecord): PluginDetailView {
  const summary = buildSummary(ctx, record);
  const entry = ctx.runtime.entryOf(record.id);
  const configInfo = configDetail(ctx, record);
  const { dataBytes, logBytes } = dataAndLogBytes(ctx, record.id);
  const startedAt =
    entry?.startedAtMs !== null && entry?.startedAtMs !== undefined
      ? new Date(entry.startedAtMs).toISOString()
      : null;
  const uptimeSeconds =
    startedAt !== null
      ? Math.max(0, Math.floor((ctx.clock() - (entry?.startedAtMs || 0)) / 1000))
      : null;
  const versionDir = versionRoot(ctx.dataDir, record.id, record.manifest.version);
  return {
    ...summary,
    source: {
      sourceKind: record.sourceKind,
      ...(record.repoUrl ? { repoUrl: record.repoUrl } : {}),
      ...(record.repoPath ? { path: record.repoPath } : {}),
      ...(record.ref ? { ref: record.ref } : {}),
      ...(record.refKind ? { refKind: record.refKind } : {}),
      ...(record.commit ? { commit: record.commit } : {}),
      ...(record.archiveSha256 ? { archiveSha256: record.archiveSha256 } : {}),
      ...(record.lockfileSha256 ? { lockfileSha256: record.lockfileSha256 } : {}),
    },
    currentVersion: record.manifest.version,
    previousVersion: record.previousVersion,
    uiEntry: record.manifest.ui?.entry || null,
    permissionsFull: record.manifest.permissions,
    configFields: record.manifest.configSchema.map((field) => ({
      key: field.key,
      label: field.label,
      type: field.type,
      required: Boolean(field.required),
    })),
    configComplete: configInfo.configComplete,
    missingConfig: configInfo.missingConfig,
    dataBytes,
    logBytes,
    startedAt,
    uptimeSeconds,
    lockedVersion: !fileExistsRegular(`${versionDir}/${record.manifest.entry}`),
  };
}

export function getDetail(ctx: ServiceContext, id: string): PluginDetailView {
  const record = getHostRecord(ctx.db, id);
  if (!record) throw pluginError('not_found', { message: '插件不存在' });
  return buildDetail(ctx, record);
}

export function requireRecord(ctx: ServiceContext, id: string): HostPluginRecord {
  if (!/^[a-z][a-z0-9-]{0,38}[a-z0-9]$/.test(id)) {
    throw pluginError('not_found', { message: '插件不存在' });
  }
  const record = getHostRecord(ctx.db, id);
  if (!record) throw pluginError('not_found', { message: '插件不存在' });
  return record;
}
