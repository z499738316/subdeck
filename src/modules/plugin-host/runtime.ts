/* L2 插件运行时监督器：启动/停止/健康/崩溃隔离/自动重启/关闭回收/启动恢复。 */
import {
  HEALTH_INTERVAL_MS,
  HEALTH_TIMEOUT_MS,
  START_TIMEOUT_MS,
  STOP_GRACE_MS,
  AUTO_RESTART_WINDOW_MS,
  AUTO_RESTART_MAX,
  SUBSCRIPTIONS_READ_TIMEOUT_MS,
  SUBSCRIPTIONS_WRITE_TIMEOUT_MS,
} from './types.js';
import type { OperationStage, PluginManifest, RuntimeStatus } from './types.js';
import type { StreamChannel } from './stream-frames.js';
import type { HttpStreamTimings, PublicHttpTimings } from './plugin-http-limits.js';
import { pluginError, messageOfCategory } from './errors.js';
import { missingRequiredFields } from './config.js';
import type { StoredConfig } from './config.js';
import type { LogManager } from './logging.js';
import type { PageTokenStore } from './token-store.js';
import type { createPluginHostAuditLogger } from './audit.js';
import type { HostPluginRecord } from './store.js';
import type { PlatformDatabase } from '../../types/db.js';
import { createRuntimeContext } from './runtime-state.js';
import type { RuntimeContext } from './runtime-state.js';
import { healthCheck, startInternal, startPublic } from './runtime-supervision.js';
import type { StartOptions } from './runtime-supervision.js';
import {
  disposeRuntime,
  failPluginInternal,
  handleApiInternal,
  notifyConfigChangedInternal,
  recoverPlugins,
  stopInternal,
} from './runtime-control.js';

type AuditLogger = ReturnType<typeof createPluginHostAuditLogger>;

export interface RuntimeTimings {
  startTimeoutMs: number;
  healthIntervalMs: number;
  healthTimeoutMs: number;
  stopGraceMs: number;
  rssPollMs: number;
  autoRestartWindowMs: number;
  npmTimeoutMs: number;
  subscriptionReadTimeoutMs: number;
  subscriptionWriteTimeoutMs: number;
  publicHttp?: Partial<PublicHttpTimings>;
  httpStream?: Partial<HttpStreamTimings>;
}

export const DEFAULT_TIMINGS: RuntimeTimings = Object.freeze({
  startTimeoutMs: 10_000,
  healthIntervalMs: HEALTH_INTERVAL_MS,
  healthTimeoutMs: HEALTH_TIMEOUT_MS,
  stopGraceMs: STOP_GRACE_MS,
  rssPollMs: 250,
  autoRestartWindowMs: AUTO_RESTART_WINDOW_MS,
  npmTimeoutMs: 120_000,
  subscriptionReadTimeoutMs: SUBSCRIPTIONS_READ_TIMEOUT_MS,
  subscriptionWriteTimeoutMs: SUBSCRIPTIONS_WRITE_TIMEOUT_MS,
});

export interface RuntimeDeps {
  db: PlatformDatabase;
  dataDir: string;
  clock: () => number;
  logger: unknown;
  audit: AuditLogger;
  logManager: LogManager;
  tokenStore: PageTokenStore;
  timings: RuntimeTimings;
  spawnImpl?: unknown;
  operations: Map<string, OperationStage>;
  isClosing: () => boolean;
  getStoredConfig: (id: string) => StoredConfig;
  getSecrets: (id: string) => string[];
  refreshSecrets?: (id: string) => void;
  hostCall: (
    plugin: { id: string; version: string; manifest: PluginManifest },
    method: string,
    params: unknown,
    signal?: AbortSignal,
    stream?: { channel?: StreamChannel; streamId?: string },
  ) => Promise<unknown>;
  getRecord: (id: string) => HostPluginRecord | null;
}

export interface RuntimeManager {
  statusOf(record: HostPluginRecord): RuntimeStatus;
  generationOf(id: string): number;
  entryOf(id: string): {
    status: RuntimeStatus;
    startedAtMs: number | null;
    healthAt: string | null;
    lastError: { category: string; at: string; message: string } | null;
    generation: number;
  } | null;
  operationOf(id: string): OperationStage | null;
  setOperation(id: string, stage: OperationStage | null): void;
  runExclusive<T>(id: string, fn: () => Promise<T> | T): Promise<T>;
  isBusy(id: string): boolean;
  start(record: HostPluginRecord, options?: StartOptions): Promise<void>;
  stop(id: string, graceMs?: number, options?: { preserveIntent?: boolean }): Promise<void>;
  restart(record: HostPluginRecord): Promise<void>;
  healthCheck(id: string): Promise<boolean>;
  notifyConfigChanged(id: string): Promise<void>;
  failPlugin(id: string, category: string, message?: string): void;
  handleApi(
    id: string,
    request: {
      method: string;
      path: string;
      query: Record<string, unknown>;
      headers: Record<string, string>;
      body: string;
      contentType: string;
    },
  ): Promise<{ status: number; contentType: string; body: string }>;
  recover(records: HostPluginRecord[]): Promise<void>;
  dispose(): Promise<void>;
  processPid(id: string): number | undefined;
  httpTargetOf(id: string): {
    status: RuntimeStatus;
    httpCapable: boolean | null;
    channel: StreamChannel | null;
  };
}

export type { StartOptions };

function httpTargetOfEntry(ctx: RuntimeContext, id: string) {
  const entry = ctx.entries.get(id);
  const process = entry?.process || null;
  const status = entry ? entry.status : 'stopped';
  const running = status === 'running' && process && process.isAlive();
  return {
    status,
    httpCapable: entry?.httpCapable ?? null,
    channel: running ? process.streams : null,
  };
}

function cancelEntryStreams(ctx: RuntimeContext, id: string): void {
  const entry = ctx.entries.get(id);
  if (!entry?.process) return;
  try {
    entry.process.cancelStreams('plugin_unavailable');
  } catch {
    /* 单插件流清理失败不阻塞操作 */
  }
}

function buildRuntimeQueryMethods(
  ctx: RuntimeContext,
): Pick<
  RuntimeManager,
  | 'statusOf'
  | 'generationOf'
  | 'entryOf'
  | 'operationOf'
  | 'setOperation'
  | 'runExclusive'
  | 'isBusy'
  | 'processPid'
  | 'httpTargetOf'
> {
  return {
    statusOf(record: HostPluginRecord): RuntimeStatus {
      const entry = ctx.entries.get(record.id);
      if (entry) return entry.status;
      return record.lastStatus === 'error' ? 'error' : 'stopped';
    },
    generationOf: (id: string) => ctx.entries.get(id)?.generation ?? 0,
    entryOf(id: string) {
      const entry = ctx.entries.get(id);
      if (!entry) return null;
      return {
        status: entry.status,
        startedAtMs: entry.startedAtMs,
        healthAt: entry.healthAt,
        lastError: entry.lastError,
        generation: entry.generation,
      };
    },
    operationOf: (id: string) => ctx.deps.operations.get(id) ?? null,
    setOperation(id: string, stage: OperationStage | null) {
      if (stage === null) {
        ctx.deps.operations.delete(id);
        return;
      }
      ctx.deps.operations.set(id, stage);
      cancelEntryStreams(ctx, id);
    },
    async runExclusive<T>(id: string, fn: () => Promise<T> | T): Promise<T> {
      if (ctx.locks.has(id))
        throw pluginError('plugin_busy', { message: messageOfCategory('plugin_busy') });
      ctx.locks.add(id);
      try {
        return await fn();
      } finally {
        ctx.locks.delete(id);
      }
    },
    isBusy: (id: string) => ctx.locks.has(id),
    processPid: (id: string) => ctx.entries.get(id)?.process?.pid(),
    httpTargetOf: (id: string) => httpTargetOfEntry(ctx, id),
  };
}

function buildRuntimeLifecycleMethods(
  ctx: RuntimeContext,
): Pick<
  RuntimeManager,
  | 'start'
  | 'stop'
  | 'restart'
  | 'healthCheck'
  | 'notifyConfigChanged'
  | 'failPlugin'
  | 'handleApi'
  | 'recover'
  | 'dispose'
> {
  return {
    start: (record: HostPluginRecord, options?: StartOptions) => startPublic(ctx, record, options),
    stop: (id: string, graceMs?: number, options?: { preserveIntent?: boolean }) =>
      stopInternal(ctx, id, graceMs, options ?? {}),
    async restart(record: HostPluginRecord) {
      if (!record.enabled) throw pluginError('invalid_state', { message: '先启用插件' });
      await stopInternal(ctx, record.id);
      await startInternal(ctx, record);
    },
    healthCheck: (id: string) => healthCheck(ctx, id),
    notifyConfigChanged: (id: string) => notifyConfigChangedInternal(ctx, id),
    failPlugin: (id: string, category: string, message?: string) =>
      failPluginInternal(ctx, id, category, message),
    handleApi: (id: string, request) => handleApiInternal(ctx, id, request),
    recover(records: HostPluginRecord[]) {
      ctx.recoveryPromise = recoverPlugins(ctx, records);
      return ctx.recoveryPromise;
    },
    dispose: () => disposeRuntime(ctx),
  };
}

export function createRuntimeManager(deps: RuntimeDeps): RuntimeManager {
  const ctx = createRuntimeContext(deps);
  return {
    ...buildRuntimeQueryMethods(ctx),
    ...buildRuntimeLifecycleMethods(ctx),
  };
}

export function missingConfigFor(manifest: PluginManifest, config: StoredConfig): string[] {
  return missingRequiredFields(manifest, config);
}

export const RUNTIME_AUTO_RESTART_MAX = AUTO_RESTART_MAX;
export const RUNTIME_START_TIMEOUT = START_TIMEOUT_MS;
