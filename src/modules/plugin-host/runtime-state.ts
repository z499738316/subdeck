/* L2 运行时状态与错误分类：条目表、锁集合、关闭标志与错误归一。 */
import type { RuntimeStatus } from './types.js';
import { messageOfCategory } from './errors.js';
import { updateHostPlugin } from './store.js';
import type { PluginProcess } from './ipc-child.js';
import type { RuntimeDeps } from './runtime.js';

export interface RuntimeEntry {
  id: string;
  version: string;
  generation: number;
  status: RuntimeStatus;
  process: PluginProcess | null;
  starting: boolean;
  stopping: boolean;
  suppressExit: boolean;
  startedAtMs: number | null;
  healthAt: string | null;
  lastError: { category: string; at: string; message: string } | null;
  consecutiveHealthFailures: number;
  lastAutoRestartAt: number | null;
  healthTimer: NodeJS.Timeout | null;
  httpCapable: boolean | null;
}

export interface RuntimeContext {
  deps: RuntimeDeps;
  entries: Map<string, RuntimeEntry>;
  locks: Set<string>;
  closing: boolean;
  recoveryPromise: Promise<void>;
}

export function iso(clock: () => number): string {
  return new Date(clock()).toISOString();
}

export function categoryOf(err: unknown): string {
  const extra = (err as { extra?: { code?: unknown } })?.extra?.code;
  const own = (err as { code?: unknown })?.code;
  return String(extra || own || 'crash');
}

function isKnownCategory(category: string): boolean {
  return Object.hasOwn(
    {
      invalid_package: 1,
      manifest_invalid: 1,
      incompatible: 1,
      already_installed: 1,
      version_not_higher: 1,
      dependency_install_failed: 1,
      download_failed: 1,
      start_timeout: 1,
      health_failed: 1,
      crash: 1,
      memory_limit: 1,
      config_required: 1,
      config_invalid: 1,
      data_migration_failed: 1,
      snapshot_failed: 1,
      plugin_busy: 1,
      invalid_state: 1,
      not_ready: 1,
      permission_denied: 1,
      network_denied: 1,
      rate_limited: 1,
      revision_conflict: 1,
      already_exists: 1,
      engine_unavailable: 1,
      not_found: 1,
      version_missing: 1,
      unsupported: 1,
      internal: 1,
    },
    category,
  );
}

export function normalizeErrorCategory(category: string): string {
  return isKnownCategory(category) ? category : 'crash';
}

export function createRuntimeContext(deps: RuntimeDeps): RuntimeContext {
  return {
    deps,
    entries: new Map(),
    locks: new Set(),
    closing: false,
    recoveryPromise: Promise.resolve(),
  };
}

export function ensureEntry(ctx: RuntimeContext, id: string): RuntimeEntry {
  let entry = ctx.entries.get(id);
  if (!entry) {
    entry = {
      id,
      version: '',
      generation: 0,
      status: 'stopped',
      process: null,
      starting: false,
      stopping: false,
      suppressExit: false,
      startedAtMs: null,
      healthAt: null,
      lastError: null,
      consecutiveHealthFailures: 0,
      lastAutoRestartAt: null,
      healthTimer: null,
      httpCapable: null,
    };
    ctx.entries.set(id, entry);
  }
  return entry;
}

export function clearHealthTimer(entry: RuntimeEntry): void {
  if (entry.healthTimer) clearInterval(entry.healthTimer);
  entry.healthTimer = null;
}

export function recordError(
  ctx: RuntimeContext,
  id: string,
  category: string,
  message?: string,
): void {
  const entry = ensureEntry(ctx, id);
  entry.status = 'error';
  entry.lastError = {
    category,
    at: iso(ctx.deps.clock),
    message: message || messageOfCategory(category),
  };
  const record = ctx.deps.getRecord(id);
  if (record) {
    updateHostPlugin(ctx.deps.db, id, {
      lastStatus: 'error',
      lastErrorCategory: category,
      lastErrorAt: entry.lastError.at,
      lastErrorMessage: entry.lastError.message,
    });
  }
  ctx.deps.refreshSecrets?.(id);
  ctx.deps.logManager.flushStreams(id, ctx.deps.getSecrets(id));
}
