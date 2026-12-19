/* L2 运行时控制：停止、启动恢复、关闭回收、故障置错与 API 转发。 */
import { pluginError, messageOfCategory } from './errors.js';
import { STARTUP_RECOVERY_CONCURRENCY } from './types.js';
import { pluginLog } from './log-util.js';
import { updateHostPlugin } from './store.js';
import type { HostPluginRecord } from './store.js';
import {
  categoryOf,
  clearHealthTimer,
  ensureEntry,
  normalizeErrorCategory,
  recordError,
} from './runtime-state.js';
import type { RuntimeContext } from './runtime-state.js';
import { startInternal } from './runtime-supervision.js';

export interface RuntimeApiRequest {
  method: string;
  path: string;
  query: Record<string, unknown>;
  headers: Record<string, string>;
  body: string;
  contentType: string;
}

export async function stopInternal(
  ctx: RuntimeContext,
  id: string,
  graceMs?: number,
  options: { preserveIntent?: boolean; streamReason?: string } = {},
): Promise<void> {
  const entry = ensureEntry(ctx, id);
  if (entry.status === 'stopped' && !entry.process) {
    const existing = ctx.deps.getRecord(id);
    if (existing && existing.lastStatus !== 'stopped') {
      if (options.preserveIntent === true && existing.lastStatus === 'error') return;
      updateHostPlugin(ctx.deps.db, id, {
        lastStatus: 'stopped',
        lastErrorCategory: null,
        lastErrorAt: null,
        lastErrorMessage: null,
      });
    }
    return;
  }
  entry.stopping = true;
  entry.suppressExit = true;
  clearHealthTimer(entry);
  ctx.deps.tokenStore.invalidatePlugin(id);
  const previousStatus = entry.status;
  if (previousStatus !== 'error') entry.status = 'stopping';
  const proc = entry.process;
  if (proc) {
    if (options.streamReason === 'host_shutdown') proc.cancelStreams('host_shutdown');
    try {
      await proc.stop(graceMs ?? ctx.deps.timings.stopGraceMs);
    } catch {
      proc.killNow();
    }
  }
  entry.process = null;
  entry.stopping = false;
  entry.status = 'stopped';
  entry.startedAtMs = null;
  entry.consecutiveHealthFailures = 0;
  entry.generation += 1;
  ctx.deps.refreshSecrets?.(id);
  ctx.deps.logManager.flushStreams(id, ctx.deps.getSecrets(id));
  const record = ctx.deps.getRecord(id);
  const keepRunningIntent =
    options.preserveIntent === true &&
    (previousStatus === 'running' || previousStatus === 'starting');
  const keepErrorState = options.preserveIntent === true && previousStatus === 'error';
  if (record && !keepRunningIntent && !keepErrorState) {
    updateHostPlugin(ctx.deps.db, id, {
      lastStatus: 'stopped',
      lastErrorCategory: null,
      lastErrorAt: null,
      lastErrorMessage: null,
    });
  }
}

function recoverableRecord(record: HostPluginRecord): boolean {
  try {
    return (
      record.enabled &&
      record.lastStatus === 'running' &&
      /^[a-z][a-z0-9-]{0,38}[a-z0-9]$/.test(record.id) &&
      /^\d+\.\d+\.\d+$/.test(String(record.manifest?.version || '')) &&
      typeof record.manifest?.entry === 'string' &&
      record.manifest.entry.length > 0 &&
      record.manifest.entry !== '__invalid_manifest__.js'
    );
  } catch {
    return false;
  }
}

export async function recoverPlugins(
  ctx: RuntimeContext,
  records: HostPluginRecord[],
): Promise<void> {
  const targets = records.filter((record) => recoverableRecord(record));
  if (!targets.length) return;
  const queue = [...targets];
  const worker = async () => {
    for (;;) {
      const next = queue.shift();
      if (!next) return;
      if (ctx.closing) return;
      if (ctx.locks.has(next.id)) continue;
      ctx.locks.add(next.id);
      try {
        await startInternal(ctx, next, { recovery: true });
      } catch (err) {
        recordError(ctx, next.id, normalizeErrorCategory(categoryOf(err)));
        pluginLog(ctx.deps.logger, 'warn', '插件启动恢复失败', {
          pluginId: next.id,
          category: categoryOf(err),
        });
      } finally {
        ctx.locks.delete(next.id);
      }
    }
  };
  const workers = Array.from({ length: Math.min(STARTUP_RECOVERY_CONCURRENCY, queue.length) }, () =>
    worker(),
  );
  await Promise.all(workers);
}

export async function disposeRuntime(ctx: RuntimeContext): Promise<void> {
  ctx.closing = true;
  for (const entry of ctx.entries.values()) {
    clearHealthTimer(entry);
    try {
      entry.process?.cancelStreams('host_shutdown');
    } catch {
      /* 单插件清理失败不阻塞关闭 */
    }
  }
  await Promise.race([
    ctx.recoveryPromise.catch(() => {}),
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 1000);
      timer.unref?.();
    }),
  ]);
  const waits = [...ctx.entries.values()].map((entry) =>
    stopInternal(ctx, entry.id, Math.min(ctx.deps.timings.stopGraceMs, 4000), {
      preserveIntent: true,
      streamReason: 'host_shutdown',
    }).catch(() => {}),
  );
  let timer: NodeJS.Timeout | null = null;
  await Promise.race([
    Promise.allSettled(waits),
    new Promise<void>((resolve) => {
      timer = setTimeout(
        () => {
          for (const entry of ctx.entries.values()) entry.process?.killNow();
          resolve();
        },
        Math.min(ctx.deps.timings.stopGraceMs, 4500),
      );
      timer.unref?.();
    }),
  ]);
  if (timer) clearTimeout(timer);
  for (const entry of ctx.entries.values()) entry.process?.killNow();
  ctx.deps.tokenStore.invalidateAll();
}

export function failPluginInternal(
  ctx: RuntimeContext,
  id: string,
  category: string,
  message?: string,
): void {
  const entry = ensureEntry(ctx, id);
  clearHealthTimer(entry);
  entry.suppressExit = true;
  entry.process?.killNow();
  entry.process = null;
  ctx.deps.tokenStore.invalidatePlugin(id);
  recordError(ctx, id, normalizeErrorCategory(category), message);
}

export async function notifyConfigChangedInternal(ctx: RuntimeContext, id: string): Promise<void> {
  const entry = ctx.entries.get(id);
  if (!entry || entry.status !== 'running' || !entry.process) return;
  ctx.deps.refreshSecrets?.(id);
  await entry.process.configChanged();
}

export async function handleApiInternal(
  ctx: RuntimeContext,
  id: string,
  request: RuntimeApiRequest,
): Promise<{ status: number; contentType: string; body: string }> {
  const entry = ctx.entries.get(id);
  if (!entry || entry.status !== 'running' || !entry.process) {
    throw pluginError('not_ready', { message: messageOfCategory('not_ready') });
  }
  return entry.process.sendApi(request);
}
