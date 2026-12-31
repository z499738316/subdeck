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
import type { B5aAppOptions } from './b5a-services.js';
import { buildB5bRuntime } from './b5b-services.js';
import { createMcpToolData } from '../modules/b5b/mcp/tool-data.js';
import { createPublicContent } from '../modules/b6a/public/content.js';
import { createPluginHostService, type PluginHostService } from '../modules/plugin-host/service.js';
import { buildPluginHostNotify } from './plugin-host-notify.js';
import { VERSION } from '../infra/config.js';
import { createTvboxBuilder } from '../modules/b6a/public/tvbox-builder.js';
import { createGatewayQuota } from '../modules/b5a/gateway/quota.js';
import type { AiWorkbenchPort } from '../modules/ai-workbench/service.js';
import { buildAiWorkbenchRuntime } from './ai-workbench-runtime.js';
import { createExternalMcpPortFromAdmin } from '../modules/b5b/mcp/external-port.js';
import { createChaosDrillPorts } from '../modules/ai-workbench/forensics/chaos-drills.js';
import type { ChaosDrillPorts } from '../modules/ai-workbench/forensics/chaos-types.js';
import {
  buildAggregateCredentialPort,
  buildMcpSimulationPort,
  createClientSimulationPorts,
} from './client-simulation-wiring.js';
import type { ClientSimulationPorts } from '../modules/ai-workbench/forensics/client-simulation-types.js';
import type { createCcDispatcher } from '../modules/b5a/gateway/dispatch.js';
import type { PlatformDatabase } from '../types/db.js';

type B3aPort = ReturnType<typeof createB3aServices>;
type B3bPort = ReturnType<typeof createB3bServices>;
type B3cPort = ReturnType<typeof createB3cServices>;
type B4Port = ReturnType<typeof createB4Services>;
type B5aPort = ReturnType<typeof createB5aServicesFromApp>;
type B5bPort = ReturnType<typeof buildB5bRuntime>;
type AuthServicePort = NonNullable<Parameters<typeof createB3aServices>[0]>['authService'];
type SubstoreClientPort = NonNullable<Parameters<typeof createB3bServices>[0]>['substoreClient'];
type B3bCryptoPort = NonNullable<Parameters<typeof createB3bServices>[0]>['crypto'];
type B4CryptoPort = NonNullable<Parameters<typeof createB4Services>[0]>['crypto'];
type B4VmConfigPort = NonNullable<Parameters<typeof createB4Services>[0]>['vmConfig'];
type B4AgentAssetRootsPort = NonNullable<Parameters<typeof createB4Services>[0]>['agentAssetRoots'];
type B4PingCapabilityPort = NonNullable<Parameters<typeof createB4Services>[0]>['pingCapability'];
type B4DnsLookupPort = NonNullable<Parameters<typeof createB4Services>[0]>['dnsLookup'];
type B4EnqueuePort = NonNullable<Parameters<typeof createB4Services>[0]>['enqueueMetrics'];
type B3cDnsLookupPort = NonNullable<Parameters<typeof createB3cServices>[0]>['dnsLookup'];
type B3cTimingPort = NonNullable<Parameters<typeof createB3cServices>[0]>['timing'];
type B5bWebSocketPort = NonNullable<Parameters<typeof buildB5bRuntime>[0]>['WebSocketImpl'];
type B5bSpawnPort = NonNullable<Parameters<typeof buildB5bRuntime>[0]>['spawnImpl'];
type EnvPort = Record<string, string | undefined>;

const SERVICE_OPTION_KEYS = [
  'db',
  'dataDir',
  'keyPath',
  'holidaysFetchForYear',
  'onRetentionChange',
  'runRetentionCleanup',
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
  'b5aTimeouts',
  'b5bClock',
  'b5bWebSocketImpl',
  'b5bSpawnImpl',
  'b5bDnsLookup',
  'b5bEnv',
  'b5bToolAssertSafeUrl',
  'b5bHeartbeatMs',
  'b5bStreamLimits',
  'backupAutoDeps',
  'pluginHostClock',
  'pluginHostSpawnImpl',
  'pluginHostLogger',
  'pluginHostGitFetchImpl',
  'pluginHostLookup',
  'pluginHostFetchPinned',
  'pluginHostRegistry',
  'pluginHostTimings',
  'pluginHostAutoUpdateIntervalMs',
  'pluginHostNotify',
];

/** 组合根服务选项：39 个 SERVICE_OPTION_KEYS + authService，字段类型来自各域工厂 seam。 */
export interface RuntimeServiceOptions {
  db?: PlatformDatabase | null;
  dataDir?: string;
  keyPath?: string;
  authService?: AuthServicePort;
  holidaysFetchForYear?: NonNullable<
    Parameters<typeof createB3aServices>[0]
  >['holidaysFetchForYear'];
  onRetentionChange?: (() => void) | null;
  runRetentionCleanup?: (() => { deleted?: number; error?: unknown }) | null;
  aiTestTimeoutMs?: number;
  substoreBaseUrl?: string;
  substoreClient?: SubstoreClientPort;
  fetchImpl?: typeof outboundFetch;
  notificationDelivery?: unknown;
  b3bClock?: () => number;
  patClock?: () => number;
  crypto?: B3bCryptoPort;
  b3cClock?: () => number;
  dnsLookup?: B3cDnsLookupPort;
  b3cTiming?: B3cTimingPort;
  staticRoot?: string;
  b4Clock?: () => number;
  b4AgentAssetRoots?: B4AgentAssetRootsPort;
  b4VmConfig?: B4VmConfigPort;
  b4PingCapability?: B4PingCapabilityPort;
  b4ReportEnqueue?: B4EnqueuePort;
  b4Crypto?: B4CryptoPort;
  b4DnsLookup?: B4DnsLookupPort;
  b4Env?: EnvPort | null;
  b5aClock?: (() => number) | null;
  b5aGetSetting?: B5aAppOptions['b5aGetSetting'];
  b5aSecretKey?: string | null;
  b5aSamplingRandom?: (() => number) | null;
  b5aSamplingSink?: unknown;
  b5aSamplingStore?: unknown;
  b5aTimeouts?: B5aAppOptions['b5aTimeouts'];
  b5bClock?: (() => number) | null;
  b5bWebSocketImpl?: B5bWebSocketPort;
  b5bSpawnImpl?: B5bSpawnPort;
  b5bDnsLookup?: unknown;
  b5bEnv?: EnvPort | null;
  b5bToolAssertSafeUrl?: unknown;
  b5bHeartbeatMs?: number | null;
  b5bStreamLimits?: unknown;
  backupAutoDeps?: unknown;
  pluginHostClock?: (() => number) | null;
  pluginHostSpawnImpl?: unknown;
  pluginHostLogger?: unknown;
  pluginHostGitFetchImpl?: unknown;
  pluginHostLookup?: unknown;
  pluginHostFetchPinned?: unknown;
  pluginHostRegistry?: string | null;
  pluginHostTimings?: unknown;
  pluginHostAutoUpdateIntervalMs?: number | null;
  pluginHostNotify?: unknown;
  [key: string]: unknown;
}

function buildB3aRuntime(db: PlatformDatabase, options: RuntimeServiceOptions) {
  return createB3aServices({
    db,
    dataDir: options.dataDir,
    keyPath: options.keyPath,
    authService: options.authService,
    holidaysFetchForYear: options.holidaysFetchForYear,
    onRetentionChange: options.onRetentionChange,
    runRetentionCleanup: options.runRetentionCleanup,
    aiTestTimeoutMs: options.aiTestTimeoutMs,
    patClock: options.patClock,
    staticRoot: options.staticRoot,
    notificationDelivery: options.notificationDelivery,
    backupAutoDeps: options.backupAutoDeps,
    fetchImpl: options.fetchImpl,
  });
}

function buildB3bRuntime(
  db: PlatformDatabase,
  options: RuntimeServiceOptions,
  quotaState: ReturnType<typeof createGatewayQuota>,
) {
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

function buildB3cRuntime(
  db: PlatformDatabase,
  options: RuntimeServiceOptions,
  reconcilePending?: (() => Promise<unknown>) | null,
) {
  return createB3cServices({
    db,
    dataDir: options.dataDir,
    keyPath: options.keyPath,
    substoreBaseUrl: options.substoreBaseUrl,
    substoreClient: options.substoreClient,
    fetchImpl: options.fetchImpl,
    notificationDelivery: options.notificationDelivery as NonNullable<
      Parameters<typeof createB3cServices>[0]
    >['notificationDelivery'],
    crypto: options.crypto,
    clock: options.b3cClock,
    dnsLookup: options.dnsLookup,
    timing: options.b3cTiming,
    reconcilePending: reconcilePending ?? null,
  });
}

/** 公开地址 seam（B4/B5b 共用）：从注入 env 固定 TRUST_PROXY/PROXY_SECRET。 */
function buildB4PublicUrlSeam(env: EnvPort | null) {
  const trustProxy = env?.TRUST_PROXY;
  const proxySecret = env?.PROXY_SECRET;
  return {
    resolvePublicUrl: (
      request: Parameters<typeof resolvePublicUrl>[0],
      options: Parameters<typeof resolvePublicUrl>[1] = {},
    ) => resolvePublicUrl(request, { ...options, trustProxy, proxySecret }),
    isTrustedProxyRequest: (request: Parameters<typeof isTrustedProxyRequest>[0]) =>
      isTrustedProxyRequest(request, { trustProxy, proxySecret }),
  };
}

function buildB4Runtime(db: PlatformDatabase, options: RuntimeServiceOptions) {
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

interface CoreRuntimeOptions {
  db: PlatformDatabase | null;
  dataDir: string;
  keyPath: string;
  authService: AuthServicePort;
  patClock: () => number;
  holidaysFetchForYear: NonNullable<
    Parameters<typeof createB3aServices>[0]
  >['holidaysFetchForYear'];
  onRetentionChange: (() => void) | null;
  runRetentionCleanup: (() => { deleted?: number; error?: unknown }) | null;
  aiTestTimeoutMs: number;
  substoreBaseUrl: string;
  substoreClient: SubstoreClientPort;
  fetchImpl: typeof outboundFetch;
  notificationDelivery: unknown;
  b3bClock: () => number;
  crypto: B3bCryptoPort;
  b3cClock: () => number;
  dnsLookup: B3cDnsLookupPort;
  b3cTiming: B3cTimingPort;
  backupAutoDeps: unknown;
  pluginHostClock: () => number;
  pluginHostSpawnImpl: unknown;
  pluginHostLogger: unknown;
  pluginHostGitFetchImpl: unknown;
  pluginHostLookup: unknown;
  pluginHostFetchPinned: unknown;
  pluginHostRegistry: string;
  pluginHostTimings: unknown;
  pluginHostAutoUpdateIntervalMs: number | null;
  pluginHostNotify: unknown;
}

function coreRuntimeOptions(options: RuntimeServiceOptions): CoreRuntimeOptions {
  return {
    db: options.db ?? null,
    dataDir: options.dataDir ?? '',
    keyPath: options.keyPath ?? '',
    authService: options.authService,
    patClock: options.patClock ?? Date.now,
    holidaysFetchForYear: options.holidaysFetchForYear ?? null,
    onRetentionChange: options.onRetentionChange ?? null,
    runRetentionCleanup: options.runRetentionCleanup ?? null,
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
    pluginHostClock: options.pluginHostClock ?? Date.now,
    pluginHostSpawnImpl: options.pluginHostSpawnImpl,
    pluginHostLogger: options.pluginHostLogger,
    pluginHostGitFetchImpl: options.pluginHostGitFetchImpl,
    pluginHostLookup: options.pluginHostLookup,
    pluginHostFetchPinned: options.pluginHostFetchPinned,
    pluginHostRegistry: options.pluginHostRegistry || process.env.PLUGIN_NPM_REGISTRY || '',
    pluginHostTimings: options.pluginHostTimings,
    pluginHostAutoUpdateIntervalMs: options.pluginHostAutoUpdateIntervalMs ?? null,
    pluginHostNotify: options.pluginHostNotify,
  };
}

interface B4RuntimeOptions {
  staticRoot: string;
  b4Clock: () => number;
  b4AgentAssetRoots: B4AgentAssetRootsPort;
  b4VmConfig: B4VmConfigPort;
  b4PingCapability: B4PingCapabilityPort;
  b4ReportEnqueue: B4EnqueuePort;
  b4Crypto: B4CryptoPort;
  b4DnsLookup: B4DnsLookupPort;
  b4Env: EnvPort | null;
}

function b4RuntimeOptions(options: RuntimeServiceOptions): B4RuntimeOptions {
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

interface B5RuntimeOptions {
  b5aClock: (() => number) | null;
  b5aGetSetting: B5aAppOptions['b5aGetSetting'];
  b5aSecretKey: string | null | undefined;
  b5aSamplingRandom: (() => number) | null;
  b5aSamplingSink: unknown;
  b5aSamplingStore: unknown;
  b5aTimeouts: B5aAppOptions['b5aTimeouts'];
  b5bClock: (() => number) | null;
  b5bWebSocketImpl: B5bWebSocketPort | null;
  b5bSpawnImpl: B5bSpawnPort;
  b5bDnsLookup: unknown;
  b5bEnv: EnvPort | null;
  b5bToolAssertSafeUrl: unknown;
  b5bHeartbeatMs: number | null;
  b5bStreamLimits: unknown;
}

function b5RuntimeOptions(options: RuntimeServiceOptions): B5RuntimeOptions {
  return {
    b5aClock: options.b5aClock ?? null,
    b5aGetSetting: options.b5aGetSetting ?? null,
    b5aSecretKey: options.b5aSecretKey,
    b5aSamplingRandom: options.b5aSamplingRandom ?? null,
    b5aSamplingSink: options.b5aSamplingSink ?? null,
    b5aSamplingStore: options.b5aSamplingStore ?? null,
    b5aTimeouts: options.b5aTimeouts ?? null,
    b5bClock: options.b5bClock ?? null,
    b5bWebSocketImpl: options.b5bWebSocketImpl ?? null,
    b5bSpawnImpl: options.b5bSpawnImpl ?? null,
    b5bDnsLookup: options.b5bDnsLookup ?? null,
    b5bEnv: options.b5bEnv ?? options.b4Env ?? null,
    b5bToolAssertSafeUrl: options.b5bToolAssertSafeUrl ?? null,
    b5bHeartbeatMs: options.b5bHeartbeatMs ?? null,
    b5bStreamLimits: options.b5bStreamLimits ?? null,
  };
}

interface FullRuntimeOptions extends CoreRuntimeOptions, B4RuntimeOptions, B5RuntimeOptions {
  [key: string]: unknown;
}

function createRuntimeOptions(options: RuntimeServiceOptions): FullRuntimeOptions {
  return {
    ...coreRuntimeOptions(options),
    ...b4RuntimeOptions(options),
    ...b5RuntimeOptions(options),
  };
}

function buildB5aRuntime(
  db: PlatformDatabase,
  runtime: FullRuntimeOptions,
  b3a: B3aPort,
  b3b: B3bPort,
  quotaState: Parameters<typeof createCcDispatcher>[0]['quotaState'],
) {
  return createB5aServicesFromApp({
    db,
    // 边界：组合根 runtime 的 notificationDelivery 为 unknown（注入 seam），
    // B5a 选项按既有投递端口声明；运行期同一取值，下游仅做 typeof 探测。
    options: {
      ...runtime,
      notificationDelivery: runtime.notificationDelivery as B5aAppOptions['notificationDelivery'],
    },
    crypto: runtime.crypto || b3b.crypto,
    // 批次 5：旧对话服务随旧助手下线（b5a 装配不再消费 settingsService/subscriptions）。
    loadHolidayCalendar: b3a.holidaysService
      ? () => b3a.holidaysService.loadHolidayCalendar()
      : null,
    quotaState,
  });
}

function buildB5bRuntimeFromOptions(
  db: PlatformDatabase,
  runtime: FullRuntimeOptions,
  b3a: B3aPort,
  b3b: B3bPort,
  b5a: B5aPort,
) {
  return buildB5bRuntime({
    db,
    // 边界：MCP crypto seam 的 decryptSecret 声明为 (string)=>string，运行期同一
    // B3bCrypto（decrypt 失败返回 null，createMcpCrypto 内部按 fail-closed 处理）。
    crypto: (runtime.crypto || b3b.crypto) as NonNullable<
      Parameters<typeof buildB5bRuntime>[0]
    >['crypto'],
    fetchImpl: runtime.fetchImpl as NonNullable<Parameters<typeof buildB5bRuntime>[0]>['fetchImpl'],
    clock: runtime.b5bClock ?? Date.now,
    dataDir: runtime.dataDir,
    // B6a 起 B5b 巡检事件接入通知派发；未注入 seam 时适配器仍是 no-op。
    notification: runtime.notificationDelivery,
    notificationsEnabled: true,
    auditWriter: b3a.auditWriter,
    // 内置 MCP 工具数据（批次 5 迁入 MCP 一侧）：组合根直接构建，缺依赖即启动失败（T25-01）。
    toolData: createMcpToolData({
      db,
      runtime: b5a.runtime,
      getSetting: runtime.b5aGetSetting ?? null,
      subscriptions: b3b.subscriptions,
    }),
    toolAssertSafeUrl: runtime.b5bToolAssertSafeUrl,
    publicUrl: buildB4PublicUrlSeam(runtime.b5bEnv ?? process.env),
    WebSocketImpl: runtime.b5bWebSocketImpl,
    spawnImpl: runtime.b5bSpawnImpl,
    dnsLookup: runtime.b5bDnsLookup ?? undefined,
    heartbeatMs: runtime.b5bHeartbeatMs ?? undefined,
    streamLimits: runtime.b5bStreamLimits,
  });
}

/** 组合根对外服务集合：B3a 字段展开 + 各域 runtime。 */
export interface RuntimeServices extends B3aPort {
  pluginHost: PluginHostService;
  b3c: B3cPort;
  b3b: B3bPort;
  b4: B4Port;
  b5a: B5aPort;
  b5b: B5bPort;
  b6a: { publicContent: ReturnType<typeof createPublicContent> };
  aiWorkbench: AiWorkbenchPort;
  /** 虚拟客户端模拟端口（Phase 4 批 2）：request 在 fastify-app 路由注册后晚绑定。 */
  clientSimulation: ClientSimulationPorts;
  /** 混沌自检端口（Phase 4 批 3）：内置合成沙箱工厂，不晚绑定。 */
  chaosDrill: ChaosDrillPorts;
  notificationDelivery: unknown;
}

function buildPluginHostRuntime(
  db: PlatformDatabase,
  runtime: FullRuntimeOptions,
  b3a: B3aPort,
  b3b: B3bPort,
): PluginHostService {
  return createPluginHostService({
    db,
    dataDir: runtime.dataDir,
    keyPath: runtime.keyPath,
    appVersion: VERSION,
    clock: runtime.pluginHostClock,
    logger: runtime.pluginHostLogger,
    auditWriter: b3a.auditWriter,
    spawnImpl: runtime.pluginHostSpawnImpl,
    gitFetchImpl: runtime.pluginHostGitFetchImpl as never,
    lookup: runtime.pluginHostLookup as never,
    fetchPinned: runtime.pluginHostFetchPinned as never,
    npmRegistry: runtime.pluginHostRegistry,
    timings: runtime.pluginHostTimings as never,
    notify:
      (runtime.pluginHostNotify as never) ??
      buildPluginHostNotify(db, b3b, runtime.pluginHostClock),
    subscriptions: b3b.subscriptions.host,
    ...(runtime.pluginHostAutoUpdateIntervalMs !== null
      ? { autoUpdateIntervalMs: runtime.pluginHostAutoUpdateIntervalMs }
      : {}),
  });
}

function buildPublicContentService(db: PlatformDatabase, b3b: B3bPort, now: () => number) {
  const tvboxBuilder = createTvboxBuilder({
    db,
    // 边界：公开构建器 seam 只接收公开资源视图，运行期复用 b3b 视图对象。
    resolveResource: ((id: unknown) => b3b.aggregates.findPublicResource(id)) as Parameters<
      typeof createTvboxBuilder
    >[0]['resolveResource'],
    now,
  });
  // 边界：SQLite 连接与最小 prepare seam 形参不同，运行期同一连接。
  return createPublicContent({
    db: db as Parameters<typeof createPublicContent>[0]['db'],
    aggregates: b3b.aggregates as object as Parameters<typeof createPublicContent>[0]['aggregates'],
    resources: b3b.resources as Parameters<typeof createPublicContent>[0]['resources'],
    tvboxBuilder,
    publicSubstore: b3b.aggregates.publicSubstore,
  });
}

export function createRuntimeServices(options: RuntimeServiceOptions): RuntimeServices | null {
  const runtime = createRuntimeOptions(options);
  if (!runtime.db) return null;
  // 配额状态在组合根创建：B3b 管理端（删除密钥/关闭配额）与 B5a 分发器共用同一实例。
  const quotaState = createGatewayQuota({
    now: runtime.b5aClock ?? runtime.b3cClock ?? Date.now,
  });
  const b3a = buildB3aRuntime(runtime.db, runtime);
  const b3b = buildB3bRuntime(runtime.db, runtime, quotaState);
  const b4 = buildB4Runtime(runtime.db, runtime);
  const b5a = buildB5aRuntime(runtime.db, runtime, b3a, b3b, quotaState);
  const b5b = buildB5bRuntimeFromOptions(runtime.db, runtime, b3a, b3b, b5a);
  const b6a = {
    publicContent: buildPublicContentService(runtime.db, b3b, runtime.b3bClock ?? Date.now),
  };
  const b3c = buildB3cRuntime(runtime.db, runtime, () => b3b.subscriptions.reconcilePending());
  const pluginHost = buildPluginHostRuntime(runtime.db, runtime, b3a, b3b);
  const clientSimulation = createClientSimulationPorts();
  const chaosDrill = createChaosDrillPorts();
  // Phase 4 批 7（R-02）：MCP 窄端口注入工作台（工作台零直读 MCP 表/零解密）。
  const externalMcpPort = createExternalMcpPortFromAdmin(b5b.admin);
  const aiWorkbench = buildAiWorkbenchRuntime(
    runtime.db,
    b3a,
    b3b,
    b3c,
    b4,
    clientSimulation,
    chaosDrill,
    () => b3b.notifications.listChannelSummaries(),
    externalMcpPort,
    runtime.b3cClock ?? Date.now,
  );
  clientSimulation.credential = buildAggregateCredentialPort(b3b.aggregates.accessKeys);
  clientSimulation.mcp = buildMcpSimulationPort(b5b.simulation);
  return {
    ...b3a,
    pluginHost,
    b3c,
    b3b,
    b4,
    b5a,
    b5b,
    b6a,
    aiWorkbench,
    clientSimulation,
    chaosDrill,
    // 供 b6a 后台任务（监控状态变化/来源同步）复用同一通知派发 seam。
    notificationDelivery: runtime.notificationDelivery,
  };
}

/** AI 工作台运行时装配（Phase 1 批次 2）：配置读取点 / 审计写入器 / 只读工具分发器在此注入。 */
export function splitAppOptions(options: Record<string, unknown>) {
  const rest = { ...options };
  const serviceOptions: RuntimeServiceOptions = {};
  for (const key of SERVICE_OPTION_KEYS) {
    serviceOptions[key] = rest[key];
    delete rest[key];
  }
  return { serviceOptions, fastifyOptions: rest };
}
