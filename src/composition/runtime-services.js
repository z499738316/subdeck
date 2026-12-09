/*
 * 3.0 组合根 runtime 服务装配（从 fastify-app 拆出）：
 * 把注入选项归一化为 runtime，再按 B3a/B3b/B3c/B4/B5a/B5b 顺序构建。
 * 只做依赖传递，不读旧 db/crypto/paths，不产生进程级副作用。
 */
import { resolvePublicUrl } from '../infra/public-url.js';
import { isTrustedProxyRequest } from '../infra/client-ip.js';
import { outboundFetch } from '../infra/outbound-http.js';
import { createB3aServices } from './b3a-services.js';
import { createB3bServices } from './b3b-services.js';
import { createB3cServices } from './b3c-services.js';
import { createB4Services } from './b4-services.js';
import { createB5aServicesFromApp } from './b5a-services.js';
import { buildB5bRuntime } from './b5b-services.js';
import { createPublicContent } from '../modules/b6a/public/content.js';
import { createTvboxBuilder } from '../modules/b6a/public/tvbox-builder.js';
import { createGatewayQuota } from '../modules/b5a/gateway/quota.js';

const SERVICE_OPTION_KEYS = [
  'db',
  'dataDir',
  'keyPath',
  'holidaysFetchForYear',
  'onRetentionChange',
  'aiTestTimeoutMs',
  'substoreBaseUrl',
  'substoreClient',
  'fetchImpl',
  'notificationDelivery',
  'b3bClock',
  'patClock',
  'crypto',
  'b3cClock',
  'dnsLookup',
  'b3cTiming',
  'staticRoot',
  'b4Clock',
  'b4AgentAssetRoots',
  'b4VmConfig',
  'b4PingCapability',
  'b4ReportEnqueue',
  'b4Crypto',
  'b4DnsLookup',
  'b4Env',
  'b5aClock',
  'b5aGetSetting',
  'b5aSecretKey',
  'b5aSamplingRandom',
  'b5aSamplingSink',
  'b5aSamplingStore',
  'b5bClock',
  'b5bWebSocketImpl',
  'b5bSpawnImpl',
  'b5bEnv',
  'b5bToolAssertSafeUrl',
  'b5bHeartbeatMs',
  'backupAutoDeps',
];

function buildB3aRuntime(db, options) {
  return createB3aServices({
    db,
    dataDir: options.dataDir,
    keyPath: options.keyPath,
    authService: options.authService,
    holidaysFetchForYear: options.holidaysFetchForYear,
    onRetentionChange: options.onRetentionChange,
    aiTestTimeoutMs: options.aiTestTimeoutMs,
    patClock: options.patClock,
    staticRoot: options.staticRoot,
    notificationDelivery: options.notificationDelivery,
    backupAutoDeps: options.backupAutoDeps,
    fetchImpl: options.fetchImpl,
  });
}

function buildB3bRuntime(db, options, quotaState) {
  return createB3bServices({
    db,
    dataDir: options.dataDir,
    keyPath: options.keyPath,
    substoreBaseUrl: options.substoreBaseUrl,
    substoreClient: options.substoreClient,
    fetchImpl: options.fetchImpl,
    notificationDelivery: options.notificationDelivery,
    clock: options.b3bClock,
    crypto: options.crypto,
    quotaState,
  });
}

function buildB3cRuntime(db, options) {
  return createB3cServices({
    db,
    dataDir: options.dataDir,
    keyPath: options.keyPath,
    substoreBaseUrl: options.substoreBaseUrl,
    substoreClient: options.substoreClient,
    fetchImpl: options.fetchImpl,
    notificationDelivery: options.notificationDelivery,
    crypto: options.crypto,
    clock: options.b3cClock,
    dnsLookup: options.dnsLookup,
    timing: options.b3cTiming,
  });
}

function buildB4PublicUrlSeam(env) {
  const trustProxy = env?.TRUST_PROXY;
  const proxySecret = env?.PROXY_SECRET;
  return {
    resolvePublicUrl: (request, options = {}) =>
      resolvePublicUrl(request, { ...options, trustProxy, proxySecret }),
    isTrustedProxyRequest: (request) => isTrustedProxyRequest(request, { trustProxy, proxySecret }),
  };
}

function buildB4Runtime(db, options) {
  return createB4Services({
    db,
    dataDir: options.dataDir,
    keyPath: options.keyPath,
    staticRoot: options.staticRoot,
    crypto: options.b4Crypto,
    clock: options.b4Clock,
    agentAssetRoots: options.b4AgentAssetRoots,
    vmConfig: options.b4VmConfig,
    fetchImpl: options.fetchImpl,
    pingCapability: options.b4PingCapability,
    dnsLookup: options.b4DnsLookup,
    enqueueMetrics: options.b4ReportEnqueue,
    env: options.b4Env ?? process.env,
    publicUrl: buildB4PublicUrlSeam(options.b4Env ?? process.env),
  });
}

function coreRuntimeOptions(options) {
  return {
    db: options.db ?? null,
    dataDir: options.dataDir ?? '',
    keyPath: options.keyPath ?? '',
    authService: options.authService,
    patClock: options.patClock ?? Date.now,
    holidaysFetchForYear: options.holidaysFetchForYear ?? null,
    onRetentionChange: options.onRetentionChange ?? null,
    aiTestTimeoutMs: options.aiTestTimeoutMs ?? 30000,
    substoreBaseUrl: options.substoreBaseUrl ?? '',
    substoreClient: options.substoreClient ?? null,
    fetchImpl: options.fetchImpl ?? outboundFetch,
    notificationDelivery: options.notificationDelivery ?? null,
    b3bClock: options.b3bClock ?? Date.now,
    crypto: options.crypto ?? null,
    b3cClock: options.b3cClock ?? Date.now,
    dnsLookup: options.dnsLookup,
    b3cTiming: options.b3cTiming ?? null,
    backupAutoDeps: options.backupAutoDeps ?? null,
  };
}

function b4RuntimeOptions(options) {
  return {
    staticRoot: options.staticRoot ?? '',
    b4Clock: options.b4Clock ?? Date.now,
    b4AgentAssetRoots: options.b4AgentAssetRoots ?? null,
    b4VmConfig: options.b4VmConfig ?? null,
    b4PingCapability: options.b4PingCapability ?? null,
    b4ReportEnqueue: options.b4ReportEnqueue ?? null,
    b4Crypto: options.b4Crypto ?? null,
    b4DnsLookup: options.b4DnsLookup,
    b4Env: options.b4Env ?? null,
  };
}

function b5RuntimeOptions(options) {
  return {
    b5aClock: options.b5aClock ?? null,
    b5aGetSetting: options.b5aGetSetting ?? null,
    b5aSecretKey: options.b5aSecretKey,
    b5aSamplingRandom: options.b5aSamplingRandom ?? null,
    b5aSamplingSink: options.b5aSamplingSink ?? null,
    b5aSamplingStore: options.b5aSamplingStore ?? null,
    b5bClock: options.b5bClock ?? null,
    b5bWebSocketImpl: options.b5bWebSocketImpl ?? null,
    b5bSpawnImpl: options.b5bSpawnImpl ?? null,
    b5bEnv: options.b5bEnv ?? options.b4Env ?? null,
    b5bToolAssertSafeUrl: options.b5bToolAssertSafeUrl ?? null,
    b5bHeartbeatMs: options.b5bHeartbeatMs ?? null,
  };
}

function createRuntimeOptions(options) {
  return {
    ...coreRuntimeOptions(options),
    ...b4RuntimeOptions(options),
    ...b5RuntimeOptions(options),
  };
}

function buildB5aRuntime(runtime, b3a, b3b, quotaState) {
  return createB5aServicesFromApp({
    db: runtime.db,
    options: runtime,
    crypto: runtime.crypto || b3b.crypto,
    settingsService: b3a.settingsService,
    subscriptions: b3b.subscriptions,
    loadHolidayCalendar: b3a.holidaysService
      ? () => b3a.holidaysService.loadHolidayCalendar()
      : null,
    quotaState,
  });
}

function buildB5bRuntimeFromOptions(runtime, b3a, b3b, b5a) {
  return buildB5bRuntime({
    db: runtime.db,
    crypto: runtime.crypto || b3b.crypto,
    fetchImpl: runtime.fetchImpl,
    clock: runtime.b5bClock ?? Date.now,
    dataDir: runtime.dataDir,
    // B6a 起 B5b 巡检事件接入通知派发；未注入 seam 时适配器仍是 no-op。
    notification: runtime.notificationDelivery,
    notificationsEnabled: true,
    auditWriter: b3a.auditWriter,
    toolData: b5a.aiChat?.toolData ?? null,
    toolAssertSafeUrl: runtime.b5bToolAssertSafeUrl,
    publicUrl: buildB4PublicUrlSeam(runtime.b5bEnv ?? process.env),
    WebSocketImpl: runtime.b5bWebSocketImpl,
    spawnImpl: runtime.b5bSpawnImpl,
    heartbeatMs: runtime.b5bHeartbeatMs ?? undefined,
  });
}

export function createRuntimeServices(options) {
  const runtime = createRuntimeOptions(options);
  if (!runtime.db) return null;
  // 配额状态在组合根创建：B3b 管理端（删除密钥/关闭配额）与 B5a 分发器共用同一实例。
  const quotaState = createGatewayQuota({
    now: runtime.b5aClock ?? runtime.b3cClock ?? Date.now,
  });
  const b3a = buildB3aRuntime(runtime.db, runtime);
  const b3b = buildB3bRuntime(runtime.db, runtime, quotaState);
  const b4 = buildB4Runtime(runtime.db, runtime);
  const b5a = buildB5aRuntime(runtime, b3a, b3b, quotaState);
  const b5b = buildB5bRuntimeFromOptions(runtime, b3a, b3b, b5a);
  const tvboxBuilder = createTvboxBuilder({
    db: runtime.db,
    resolveResource: (id) => b3b.aggregates.findPublicResource(id),
  });
  const b6a = {
    publicContent: createPublicContent({
      db: runtime.db,
      aggregates: b3b.aggregates,
      resources: b3b.resources,
      tvboxBuilder,
      publicSubstore: b3b.aggregates.publicSubstore,
    }),
  };
  return {
    ...b3a,
    b3c: buildB3cRuntime(runtime.db, runtime),
    b3b,
    b4,
    b5a,
    b5b,
    b6a,
    // 供 b6a 后台任务（监控状态变化/来源同步）复用同一通知派发 seam。
    notificationDelivery: runtime.notificationDelivery,
  };
}

export function splitAppOptions(options) {
  const rest = { ...options };
  const serviceOptions = {};
  for (const key of SERVICE_OPTION_KEYS) {
    serviceOptions[key] = rest[key];
    delete rest[key];
  }
  return { serviceOptions, fastifyOptions: rest };
}
