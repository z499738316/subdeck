/* L2 插件宿主服务门面：装配上下文/运行时/操作模块，暴露管理 API 与页面服务入口。 */
import { pluginError } from './errors.js';
import { createBaseContext, entryFilePath } from './service-context.js';
import { fileExistsRegular } from './paths.js';
import type { PluginHostServiceOptions, ServiceContext } from './service-context.js';
import { createRuntimeManager } from './runtime.js';
import type { RuntimeDeps, RuntimeManager, RuntimeTimings } from './runtime.js';
import { DEFAULT_TIMINGS } from './runtime.js';
import { dispatchHostApi } from './host-api.js';
import type { HostApiContext } from './host-api.js';
import { createHttpStreamController } from './outbound-stream-controller.js';
import { createPublicHttpController } from './public-http-controller.js';
import type { PublicHttpController } from './public-http-controller.js';
import { resolvePublicHttpTimings } from './plugin-http-limits.js';
import type { PublicHttpRawRequest, PublicHttpRawResponse } from './public-http-session-core.js';
import { getHostRecord, listHostRows } from './store.js';
import type { HostPluginRecord } from './store.js';
import { listPlugins, getDetail, requireRecord } from './query.js';
import { previewPlugin, installPlugin } from './service-install.js';
import { upgradePlugin, rollbackPlugin, checkUpdatesPlugin } from './service-upgrade.js';
import {
  enablePlugin,
  disablePlugin,
  startPlugin,
  stopPlugin,
  restartPlugin,
  getPluginConfig,
  savePluginConfig,
  updatePluginSettings,
  updatePluginDisplayName,
  uninstallPlugin,
  logsQuery,
  logsDownload,
  issuePageToken,
} from './service-lifecycle.js';
import { readPluginStaticFile, handlePluginApi } from './page-service.js';
import type { PluginApiInput, PluginApiOutput } from './page-service.js';
import type { AuditMeta } from './audit.js';
import type { PackageInput, PreviewResult } from './package-flow.js';
import type { PluginDetailView, PluginListResult } from './types.js';
import { pluginLog } from './log-util.js';

export interface PluginHostService {
  list(): PluginListResult;
  get(id: string): PluginDetailView;
  preview(input: PackageInput): Promise<PreviewResult>;
  install(
    input: PackageInput,
    flags: { acknowledgeRisk?: unknown },
    meta?: AuditMeta,
  ): Promise<PluginDetailView>;
  upgrade(
    id: string,
    input: PackageInput,
    flags: Record<string, unknown>,
    meta?: AuditMeta,
  ): Promise<PluginDetailView>;
  rollback(id: string, body: unknown, meta?: AuditMeta): Promise<PluginDetailView>;
  checkUpdates(
    body: unknown,
    meta?: AuditMeta,
  ): Promise<Awaited<ReturnType<typeof checkUpdatesPlugin>>>;
  enable(id: string, meta?: AuditMeta): Promise<PluginDetailView>;
  disable(id: string, meta?: AuditMeta): Promise<PluginDetailView>;
  start(id: string, meta?: AuditMeta): Promise<PluginDetailView>;
  stop(id: string, meta?: AuditMeta): Promise<PluginDetailView>;
  restart(id: string, meta?: AuditMeta): Promise<PluginDetailView>;
  getConfig(id: string): ReturnType<typeof getPluginConfig>;
  saveConfig(
    id: string,
    body: unknown,
    meta?: AuditMeta,
  ): Promise<Awaited<ReturnType<typeof savePluginConfig>>>;
  updateSettings(id: string, body: unknown, meta?: AuditMeta): Promise<PluginDetailView>;
  updateDisplayName(id: string, body: unknown, meta?: AuditMeta): Promise<PluginDetailView>;
  uninstall(id: string, body: unknown, meta?: AuditMeta): Promise<void>;
  logs(
    id: string,
    query: { level?: string; limit?: number; before?: string },
  ): ReturnType<typeof logsQuery>;
  downloadLogs(id: string): ReturnType<typeof logsDownload>;
  issueUiToken(id: string, meta?: AuditMeta): ReturnType<typeof issuePageToken>;
  readUiFile(id: string, wildcard: string): ReturnType<typeof readPluginStaticFile>;
  handleApi(id: string, input: PluginApiInput): Promise<PluginApiOutput>;
  healthCheck(id: string): Promise<boolean>;
  publicHttp(rawReq: PublicHttpRawRequest, rawRes: PublicHttpRawResponse): Promise<void>;
  publicHttpFallback(
    rawReq: PublicHttpRawRequest,
    rawRes: PublicHttpRawResponse,
    frameworkError: boolean,
  ): void;
  publicHttpStats(): { active: number; plugins: number };
  publicHttpConnectCloseMs?(): number;
  whenRecovered(): Promise<void>;
  dispose(): Promise<void>;
  recordExists(id: string): boolean;
}

interface ServiceLifecycleState {
  closing: boolean;
  autoTimer: NodeJS.Timeout | null;
}

function storedConfigOf(ctx: ServiceContext, id: string) {
  const record = getHostRecord(ctx.db, id);
  if (!record) return { values: {}, secrets: {} };
  return ctx.getConfig(record);
}

function createHostApiContext(
  ctx: ServiceContext,
  options: PluginHostServiceOptions,
): HostApiContext {
  const httpStream = createHttpStreamController({
    clock: ctx.clock,
    audit: ctx.audit,
    logger: ctx.logger,
    timings: ctx.timings.httpStream,
    outboundDeps: ctx.outboundDeps,
  });
  return {
    db: ctx.db,
    dataDir: ctx.dataDir,
    clock: ctx.clock,
    audit: ctx.audit,
    logManager: ctx.logManager,
    getStoredConfig: (pluginId: string) => storedConfigOf(ctx, pluginId),
    httpClient: ctx.httpClient,
    notify: options.notify || null,
    subscriptions: options.subscriptions || null,
    subscriptionReadTimeoutMs: ctx.timings.subscriptionReadTimeoutMs,
    subscriptionWriteTimeoutMs: ctx.timings.subscriptionWriteTimeoutMs,
    rateBuckets: new Map<string, { start: number; count: number }>(),
    auditThrottle: new Map<string, number>(),
    httpInflight: new Map<string, number>(),
    httpStream,
    httpStreamRate: httpStream.timings().ratePerMinute,
  };
}

function createRuntimeDeps(
  ctx: ServiceContext,
  options: PluginHostServiceOptions,
  hostApiCtx: HostApiContext,
  state: ServiceLifecycleState,
): RuntimeDeps {
  return {
    db: ctx.db,
    dataDir: ctx.dataDir,
    clock: ctx.clock,
    logger: ctx.logger,
    audit: ctx.audit,
    logManager: ctx.logManager,
    tokenStore: ctx.tokenStore,
    timings: ctx.timings,
    spawnImpl: options.spawnImpl,
    operations: ctx.operations,
    isClosing: () => state.closing,
    getStoredConfig: (id: string) => {
      const record = getHostRecord(ctx.db, id);
      if (!record) return { values: {}, secrets: {} };
      return ctx.getConfig(record);
    },
    getSecrets: (id: string) => ctx.getSecrets(id),
    refreshSecrets: (id: string) => ctx.refreshSecrets(id),
    hostCall: async (plugin, method, params, signal, stream) =>
      dispatchHostApi(
        hostApiCtx,
        { id: plugin.id, version: plugin.version, permissions: plugin.manifest.permissions },
        method,
        params,
        undefined,
        { signal, ...(stream ? { stream } : {}) },
      ),
    getRecord: (id: string): HostPluginRecord | null => getHostRecord(ctx.db, id),
  };
}

function startAutoUpdate(
  ctx: ServiceContext,
  autoIntervalMs: number,
  state: ServiceLifecycleState,
): NodeJS.Timeout {
  const timer = setInterval(() => {
    if (state.closing) return;
    void checkUpdatesPlugin(ctx, { autoApply: true }).catch((err) => {
      pluginLog(ctx.logger, 'warn', '自动更新检查失败', {
        error: String((err as Error)?.message || '').slice(0, 120),
      });
    });
  }, autoIntervalMs);
  timer.unref?.();
  return timer;
}

function buildPluginHostService(
  ctx: ServiceContext,
  runtime: RuntimeManager,
  recovery: Promise<void>,
  state: ServiceLifecycleState,
  publicHttpController: PublicHttpController,
  publicHttpConnectCloseMs: number,
): PluginHostService {
  return {
    list: () => listPlugins(ctx),
    get: (id) => getDetail(ctx, id),
    preview: (input) => previewPlugin(ctx, input),
    install: (input, flags, meta) => installPlugin(ctx, input, flags, meta || {}),
    upgrade: (id, input, flags, meta) => upgradePlugin(ctx, id, input, flags, meta || {}),
    rollback: (id, body, meta) => rollbackPlugin(ctx, id, body, meta || {}),
    checkUpdates: (body, meta) => checkUpdatesPlugin(ctx, body, meta || {}),
    enable: (id, meta) => enablePlugin(ctx, id, meta || {}),
    disable: (id, meta) => disablePlugin(ctx, id, meta || {}),
    start: (id, meta) => startPlugin(ctx, id, meta || {}),
    stop: (id, meta) => stopPlugin(ctx, id, meta || {}),
    restart: (id, meta) => restartPlugin(ctx, id, meta || {}),
    getConfig: (id) => getPluginConfig(ctx, id),
    saveConfig: (id, body, meta) => savePluginConfig(ctx, id, body, meta || {}),
    updateSettings: (id, body, meta) => updatePluginSettings(ctx, id, body, meta || {}),
    updateDisplayName: (id, body, meta) => updatePluginDisplayName(ctx, id, body, meta || {}),
    uninstall: (id, body, meta) => uninstallPlugin(ctx, id, body, meta || {}),
    logs: (id, query) => logsQuery(ctx, id, query),
    downloadLogs: (id) => logsDownload(ctx, id),
    issueUiToken: (id, meta) => issuePageToken(ctx, id, meta || {}),
    readUiFile: (id, wildcard) => readPluginStaticFile(ctx, id, wildcard),
    handleApi: (id, input) => handlePluginApi(ctx, id, input),
    healthCheck: (id) => runtime.healthCheck(id),
    publicHttp: (rawReq, rawRes) => publicHttpController.handle(rawReq, rawRes),
    publicHttpFallback: (rawReq, rawRes, frameworkError) =>
      publicHttpController.handleFallback(rawReq, rawRes, frameworkError),
    publicHttpStats: () => publicHttpController.stats(),
    publicHttpConnectCloseMs: () => publicHttpConnectCloseMs,
    whenRecovered: () => recovery,
    async dispose() {
      state.closing = true;
      if (state.autoTimer) clearInterval(state.autoTimer);
      state.autoTimer = null;
      await runtime.dispose();
      ctx.tokenStore.invalidateAll();
    },
    recordExists: (id) => {
      try {
        requireRecord(ctx, id);
        return true;
      } catch {
        return false;
      }
    },
  };
}

function markMissingVersions(ctx: ServiceContext, runtime: RuntimeManager): void {
  for (const record of listHostRows(ctx.db)) {
    try {
      const validPath =
        /^[a-z][a-z0-9-]{0,38}[a-z0-9]$/.test(record.id) &&
        /^\d+\.\d+\.\d+$/.test(String(record.manifest.version || '')) &&
        typeof record.manifest.entry === 'string' &&
        record.manifest.entry.length > 0 &&
        record.manifest.entry !== '__invalid_manifest__.js';
      if (!validPath || !fileExistsRegular(entryFilePath(ctx, record))) {
        runtime.failPlugin(record.id, 'version_missing');
      }
    } catch {
      try {
        runtime.failPlugin(record.id, 'version_missing');
      } catch {
        /* 单行畸形元数据隔离，不阻塞宿主启动 */
      }
    }
  }
}

export function createPluginHostService(options: PluginHostServiceOptions): PluginHostService {
  const base = createBaseContext(options);
  const ctx = base as ServiceContext;
  const state: ServiceLifecycleState = { closing: false, autoTimer: null };
  const hostApiCtx = createHostApiContext(ctx, options);
  const runtime = createRuntimeManager(createRuntimeDeps(ctx, options, hostApiCtx, state));
  ctx.runtime = runtime;
  markMissingVersions(ctx, runtime);
  const publicHttpTimings = resolvePublicHttpTimings(ctx.timings.publicHttp);
  const publicHttpController = createPublicHttpController({
    clock: ctx.clock,
    audit: ctx.audit,
    timings: publicHttpTimings,
    resolvePlugin: (id) => {
      const record = getHostRecord(ctx.db, id);
      if (!record) return null;
      const target = runtime.httpTargetOf(id);
      const operation = runtime.operationOf(id);
      return {
        id: record.id,
        version: record.manifest.version,
        enabled: record.enabled,
        publicHttp: record.manifest.permissions.publicHttp === true,
        status: operation ? 'updating' : target.status,
        httpCapable: target.httpCapable,
        channel: target.channel,
      };
    },
  });
  const recovery = runtime.recover(listHostRows(ctx.db)).catch(() => {});
  const autoIntervalMs = Number(options.autoUpdateIntervalMs ?? 86_400_000);
  if (autoIntervalMs > 0) state.autoTimer = startAutoUpdate(ctx, autoIntervalMs, state);
  return buildPluginHostService(
    ctx,
    runtime,
    recovery,
    state,
    publicHttpController,
    publicHttpTimings.connectCloseMs,
  );
}

export { DEFAULT_TIMINGS };
export type { RuntimeTimings };
export { pluginError };
