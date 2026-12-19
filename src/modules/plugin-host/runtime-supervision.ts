/* L2 插件运行时监督：启动、健康检查、崩溃隔离与自动重启。 */
import { pluginError, messageOfCategory } from './errors.js';
import { pluginLog } from './log-util.js';
import { missingRequiredFields } from './config.js';
import {
  dataRoot,
  ensurePrivateDir,
  fileExistsRegular,
  logsRoot,
  pluginTmpRoot,
  versionRoot,
} from './paths.js';
import { spawnPluginProcess } from './ipc-child.js';
import type { PluginProcess } from './ipc-child.js';
import { resolveHttpStreamTimings } from './plugin-http-limits.js';
import { updateHostPlugin } from './store.js';
import type { HostPluginRecord } from './store.js';
import {
  categoryOf,
  clearHealthTimer,
  ensureEntry,
  iso,
  normalizeErrorCategory,
  recordError,
} from './runtime-state.js';
import type { RuntimeContext, RuntimeEntry } from './runtime-state.js';

export interface StartOptions {
  migrateFrom?: number | null;
  recovery?: boolean;
  autoRestart?: boolean;
}

function scheduleHealth(ctx: RuntimeContext, entry: RuntimeEntry): void {
  clearHealthTimer(entry);
  if (ctx.deps.timings.healthIntervalMs <= 0) return;
  entry.healthTimer = setInterval(() => {
    void healthCheck(ctx, entry.id).catch(() => {});
  }, ctx.deps.timings.healthIntervalMs);
  entry.healthTimer.unref?.();
}

function handleUnexpectedExit(
  ctx: RuntimeContext,
  id: string,
  category: 'crash' | 'memory_limit',
): void {
  const entry = ensureEntry(ctx, id);
  if (entry.starting || entry.stopping || entry.suppressExit) return;
  if (entry.status === 'error') return;
  clearHealthTimer(entry);
  entry.process = null;
  ctx.deps.tokenStore.invalidatePlugin(id);
  recordError(ctx, id, category);
  pluginLog(ctx.deps.logger, 'warn', '插件进程异常退出', { pluginId: id, category });
  void maybeAutoRestart(ctx, id).catch(() => {});
}

async function maybeAutoRestart(ctx: RuntimeContext, id: string): Promise<void> {
  if (ctx.closing || ctx.locks.has(id)) return;
  const record = ctx.deps.getRecord(id);
  if (!record || !record.enabled || !record.autoRestart) return;
  const entry = ensureEntry(ctx, id);
  const now = ctx.deps.clock();
  if (
    entry.lastAutoRestartAt !== null &&
    now - entry.lastAutoRestartAt < ctx.deps.timings.autoRestartWindowMs
  ) {
    return;
  }
  if (ctx.locks.has(id)) return;
  ctx.locks.add(id);
  try {
    entry.lastAutoRestartAt = now;
    await startInternal(ctx, record, { autoRestart: true });
    ctx.deps.audit.write('plugin_host.start', id, {
      pluginId: id,
      version: record.manifest.version,
      result: 'ok',
      auto: true,
    });
  } catch (err) {
    ctx.deps.audit.write('plugin_host.start', id, {
      pluginId: id,
      version: record.manifest.version,
      result: 'failed',
      errorCategory: categoryOf(err),
      auto: true,
    });
  } finally {
    ctx.locks.delete(id);
  }
}

export async function healthCheck(ctx: RuntimeContext, id: string): Promise<boolean> {
  if (ctx.closing) return false;
  const entry = ctx.entries.get(id);
  if (!entry || entry.status !== 'running' || !entry.process) return false;
  const ok = await entry.process.ping();
  if (ok) {
    entry.consecutiveHealthFailures = 0;
    entry.healthAt = iso(ctx.deps.clock);
    updateHostPlugin(ctx.deps.db, id, { healthAt: entry.healthAt });
    return true;
  }
  entry.consecutiveHealthFailures += 1;
  if (entry.consecutiveHealthFailures >= 2) {
    clearHealthTimer(entry);
    entry.suppressExit = true;
    entry.process?.killNow();
    entry.process = null;
    entry.consecutiveHealthFailures = 0;
    ctx.deps.tokenStore.invalidatePlugin(id);
    recordError(ctx, id, 'health_failed');
    pluginLog(ctx.deps.logger, 'warn', '插件健康检查连续失败', { pluginId: id });
    void maybeAutoRestart(ctx, id).catch(() => {});
  }
  return false;
}

function ensureDataDirs(ctx: RuntimeContext, id: string): string {
  try {
    const root = dataRoot(ctx.deps.dataDir, id);
    ensurePrivateDir(root);
    ensurePrivateDir(logsRoot(ctx.deps.dataDir, id));
    ensurePrivateDir(pluginTmpRoot(ctx.deps.dataDir, id));
    return root;
  } catch (err) {
    if ((err as { extra?: { code?: string } })?.extra?.code) throw err;
    throw pluginError('internal', { message: messageOfCategory('internal') });
  }
}

function resolveVersionPaths(
  ctx: RuntimeContext,
  record: HostPluginRecord,
): { versionDir: string; entryPath: string } {
  try {
    return checkVersionPresent(ctx, record);
  } catch (err) {
    recordError(ctx, record.id, 'version_missing');
    throw err;
  }
}

function checkVersionPresent(
  ctx: RuntimeContext,
  record: HostPluginRecord,
): { versionDir: string; entryPath: string } {
  const version = record.manifest.version;
  const versionDir = versionRoot(ctx.deps.dataDir, record.id, version);
  const entryPath = `${versionDir}/${record.manifest.entry}`;
  if (!fileExistsRegular(entryPath)) {
    const error = pluginError('version_missing', { message: messageOfCategory('version_missing') });
    throw error;
  }
  return { versionDir, entryPath };
}

function startPreconditions(
  ctx: RuntimeContext,
  record: HostPluginRecord,
  options: StartOptions,
): RuntimeEntry {
  if (ctx.closing) throw pluginError('invalid_state', { message: '服务正在关闭' });
  if (!record.enabled && !options.recovery) {
    throw pluginError('invalid_state', { message: '先启用插件' });
  }
  const entry = ensureEntry(ctx, record.id);
  if (entry.status === 'running') throw pluginError('invalid_state', { message: '插件已在运行' });
  if (entry.starting || entry.stopping) {
    throw pluginError('invalid_state', { message: '插件状态不允许此操作' });
  }
  if (!options.autoRestart) entry.lastAutoRestartAt = null;
  const config = ctx.deps.getStoredConfig(record.id);
  if (missingRequiredFields(record.manifest, config).length > 0) {
    throw pluginError('config_required', { message: messageOfCategory('config_required') });
  }
  return entry;
}

function prepareStartEntry(
  ctx: RuntimeContext,
  record: HostPluginRecord,
  entry: RuntimeEntry,
): void {
  entry.version = record.manifest.version;
  entry.generation += 1;
  entry.status = 'starting';
  entry.starting = true;
  entry.suppressExit = false;
  entry.stopping = false;
  entry.lastError = null;
  entry.consecutiveHealthFailures = 0;
  entry.startedAtMs = null;
  entry.httpCapable = null;
  ctx.deps.tokenStore.invalidatePlugin(record.id);
}

function launchProcess(
  ctx: RuntimeContext,
  record: HostPluginRecord,
  paths: { versionDir: string; entryPath: string },
  dataDir: string,
  options: StartOptions,
): PluginProcess {
  const identity = {
    id: record.id,
    version: record.manifest.version,
    manifest: record.manifest,
  };
  return spawnPluginProcess({
    pluginId: record.id,
    version: record.manifest.version,
    permissions: record.manifest.permissions,
    versionDir: paths.versionDir,
    dataDir,
    entry: paths.entryPath,
    migrateFrom: options.migrateFrom ?? null,
    dataVersion: record.manifest.dataVersion,
    spawnImpl: ctx.deps.spawnImpl as never,
    clock: ctx.deps.clock,
    startTimeoutMs: ctx.deps.timings.startTimeoutMs,
    rssPollMs: ctx.deps.timings.rssPollMs,
    httpStreamCallWaitMs: resolveHttpStreamTimings(ctx.deps.timings.httpStream).hostCallWaitMs,
    onHostCall: (method, params, signal, meta) =>
      ctx.deps.hostCall(identity, method, params, signal, meta),
    onLog: (source, chunk) =>
      ctx.deps.logManager.feed(record.id, source, chunk, () => ctx.deps.getSecrets(record.id)),
    onExit: (category) => handleUnexpectedExit(ctx, record.id, category),
  });
}

async function awaitProcessReady(
  ctx: RuntimeContext,
  record: HostPluginRecord,
  entry: RuntimeEntry,
  proc: PluginProcess,
): Promise<void> {
  try {
    await proc.ready;
  } catch (err) {
    entry.starting = false;
    proc.killNow();
    entry.process = null;
    const category = normalizeErrorCategory(categoryOf(err));
    recordError(ctx, record.id, category);
    throw pluginError(category as never, { message: messageOfCategory(category) });
  }
}

async function finishStart(
  ctx: RuntimeContext,
  record: HostPluginRecord,
  entry: RuntimeEntry,
  proc: PluginProcess,
): Promise<void> {
  if (ctx.closing) {
    entry.starting = false;
    await proc.stop(1000);
    entry.process = null;
    entry.status = 'stopped';
    throw pluginError('invalid_state', { message: '服务正在关闭' });
  }
  entry.starting = false;
  entry.status = 'running';
  entry.httpCapable = proc.httpCapable();
  entry.startedAtMs = ctx.deps.clock();
  entry.healthAt = iso(ctx.deps.clock);
  updateHostPlugin(ctx.deps.db, record.id, {
    lastStatus: 'running',
    healthAt: entry.healthAt,
    lastErrorCategory: null,
    lastErrorAt: null,
    lastErrorMessage: null,
  });
  ctx.deps.tokenStore.invalidatePlugin(record.id);
  scheduleHealth(ctx, entry);
}

export async function startInternal(
  ctx: RuntimeContext,
  record: HostPluginRecord,
  options: StartOptions = {},
): Promise<void> {
  const entry = startPreconditions(ctx, record, options);
  const paths = resolveVersionPaths(ctx, record);
  ctx.deps.refreshSecrets?.(record.id);
  const dataDir = ensureDataDirs(ctx, record.id);
  prepareStartEntry(ctx, record, entry);
  const proc = launchProcess(ctx, record, paths, dataDir, options);
  entry.process = proc;
  await awaitProcessReady(ctx, record, entry, proc);
  await finishStart(ctx, record, entry, proc);
}

export async function startPublic(
  ctx: RuntimeContext,
  record: HostPluginRecord,
  options: StartOptions = {},
): Promise<void> {
  if (!record.enabled) throw pluginError('invalid_state', { message: '先启用插件' });
  await startInternal(ctx, record, options);
}
