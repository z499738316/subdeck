/*
 * 3.0-B4 服务装配（组合根专用）：把 3.0 baseline 连接、平台 crypto、采集器产物根、
 * VM 配置、时钟与外部 seam 注入监控域；不 import 旧 db/crypto/paths/logs/通知门面。
 * 业务规则都在 `src/modules/b4/**` 与既有纯规则模块里。
 */
import path from 'node:path';
import { AGENT_VERSION } from '../shared/agent-version.js';
import { createAuditWriter } from '../modules/logs/audit/service.js';
import { createFixedWindowLimiter } from '../modules/monitor-hosts/rate-limiter.js';
import {
  STATUS_PAGE_RATE_LIMIT,
  STATUS_PAGE_RATE_WINDOW_MS,
  createMonitorStatusPageHandler,
} from '../modules/monitor-services/public-status-page.js';
import { readVmConfig } from '../modules/vm-metrics/config.js';
import { outboundFetch } from '../infra/outbound-http.js';
import { createAgentAssets } from '../modules/b4/agent/assets.js';
import { createB4Crypto } from '../modules/b4/common/crypto.js';
import { createSettingsStore } from '../modules/b4/common/settings.js';
import { createHostServices } from '../modules/b4/hosts/service.js';
import { createInstallLinkStore } from '../modules/b4/install-links/store.js';
import { createMetricsServices } from '../modules/b4/metrics/service.js';
import { createMonitorServices } from '../modules/b4/monitors/service.js';
import { createMaintenanceServices } from '../modules/b4/maintenance/service.js';
import { createStatusEventServices } from '../modules/b4/status-events/service.js';
import { validateWindowInput } from '../modules/monitor-services/maintenance.js';
import {
  CAPABILITY_TTL_MS,
  ensurePingCapability,
  getPingCapability,
} from '../modules/monitor-services/probe-ping.js';
import { createReportServices } from '../modules/b4/report/service.js';
import { buildUpgradeCommand } from '../modules/b4/report/upgrade.js';
import { createStatusPageServices } from '../modules/b4/status-page/service.js';
import type { PlatformDatabase } from '../types/db.js';

type B4CryptoPort = ReturnType<typeof createB4Crypto>;
type SettingsStorePort = ReturnType<typeof createSettingsStore>;
type MetricsFetchImpl = Parameters<typeof createMetricsServices>[0]['fetchImpl'];
type PingCapabilityPort = Parameters<typeof createMonitorServices>[0]['pingCapability'];
type DnsLookupPort = Parameters<typeof createMonitorServices>[0]['dnsLookup'];
type EnqueueMetricsPort = Parameters<typeof createReportServices>[0]['enqueueMetrics'];
type PublicUrlPort = Parameters<typeof buildUpgradeCommand>[0]['publicUrl'];
type VmConfigPort = Parameters<typeof createMetricsServices>[0]['vmConfig'];
/** 通用函数 seam：用于 JS 实现函数到既有域 seam 的类型桥接（不改变运行期调用）。 */
type AnyFunction = (...args: never[]) => unknown;
type AgentAssetsPort = ReturnType<typeof createAgentAssets>;
type InstallLinksPort = ReturnType<typeof createInstallLinkStore>;
type HostServicesPort = ReturnType<typeof createHostServices>;
type StatusPagesPort = ReturnType<typeof createStatusPageServices>;

function resolveKeyPath(keyPath: string, dataDir: string): string {
  if (keyPath) return keyPath;
  return dataDir ? path.join(dataDir, 'secret.key') : '';
}

/**
 * 默认 Ping 能力：与 b6a 调度器共用 probe-ping 的全局 60s 缓存/单飞检测
 * （固定候选路径二进制 + 127.0.0.1），未检测/过期时等待检测完成。
 */
async function resolveSharedPingCapability(): Promise<{ supported: boolean }> {
  const current = getPingCapability();
  if (current.checked && Date.now() - current.checkedAt < CAPABILITY_TTL_MS) return current;
  try {
    return await ensurePingCapability();
  } catch {
    return getPingCapability();
  }
}

function defaultPingCapabilitySource(): NonNullable<PingCapabilityPort> {
  return { supported: false, resolve: resolveSharedPingCapability };
}

interface DefaultAgentAssetRootsOptions {
  staticRoot?: unknown;
  env?: Record<string, string | undefined>;
}

/** 默认产物根：镜像 staticRoot/agent 优先；HOST_AGENT_ASSET_DIR 作为只读回退。 */
export function defaultAgentAssetRoots({
  staticRoot,
  env = process.env,
}: DefaultAgentAssetRootsOptions = {}): string[] {
  const roots: string[] = [];
  if (typeof staticRoot === 'string' && staticRoot) roots.push(path.join(staticRoot, 'agent'));
  const configured = env?.HOST_AGENT_ASSET_DIR;
  if (typeof configured === 'string' && configured.trim()) {
    const trimmed = configured.trim();
    if (!path.isAbsolute(trimmed)) {
      throw new Error('HOST_AGENT_ASSET_DIR 必须是绝对路径');
    }
    const resolved = path.resolve(trimmed);
    if (!roots.includes(resolved)) roots.push(resolved);
  }
  return roots;
}

interface BuildAgentLayerOptions {
  db: PlatformDatabase;
  clock: () => number;
  staticRoot: string;
  env: Record<string, string | undefined>;
  agentAssetRoots: string[] | null;
}

function buildAgentLayer({ db, clock, staticRoot, env, agentAssetRoots }: BuildAgentLayerOptions) {
  const roots = Array.isArray(agentAssetRoots)
    ? agentAssetRoots
    : defaultAgentAssetRoots({ staticRoot, env });
  return {
    agentAssets: createAgentAssets({ roots }),
    installLinks: createInstallLinkStore({ db, clock }),
    installLinkLimiter: createFixedWindowLimiter({ limit: 30 }),
  };
}

interface BuildManagementOptions {
  db: PlatformDatabase;
  cryptoAdapter: B4CryptoPort;
  clock: () => number;
  agentVersion: string;
  agentAssets: AgentAssetsPort;
  installLinks: InstallLinksPort;
  vmConfig: VmConfigPort;
  fetchImpl: MetricsFetchImpl;
  pingCapability: PingCapabilityPort;
  dnsLookup: DnsLookupPort;
}

function buildManagement({
  db,
  cryptoAdapter,
  clock,
  agentVersion,
  agentAssets,
  installLinks,
  vmConfig,
  fetchImpl,
  pingCapability,
  dnsLookup,
}: BuildManagementOptions) {
  const statusPages = createStatusPageServices({ db, crypto: cryptoAdapter, clock });
  const maintenance = createMaintenanceServices({
    db,
    clock,
    // 边界：既有纯规则校验器为 JS 实现，按维护域期望的校验器形状传入。
    validator: validateWindowInput as AnyFunction as Parameters<
      typeof createMaintenanceServices
    >[0]['validator'],
  });
  const statusEvents = createStatusEventServices({ db, clock });
  const hosts = createHostServices({
    db,
    crypto: cryptoAdapter,
    clock,
    agentVersion,
    agentAssets,
    installLinkStore: installLinks,
  });
  const monitors = createMonitorServices({
    db,
    crypto: cryptoAdapter,
    clock,
    statusPageStore: statusPages.store,
    maintenance,
    pingCapability,
    dnsLookup,
  });
  const metrics = createMetricsServices({
    db,
    crypto: cryptoAdapter,
    vmConfig,
    fetchImpl,
    clock,
  });
  return { statusPages, maintenance, statusEvents, hosts, monitors, metrics };
}

interface BuildReportLayerOptions {
  cryptoAdapter: B4CryptoPort;
  clock: () => number;
  agentVersion: string;
  agentAssets: AgentAssetsPort;
  hosts: HostServicesPort;
  settings: SettingsStorePort;
  statusPages: StatusPagesPort;
  enqueueMetrics: EnqueueMetricsPort;
  publicUrl: PublicUrlPort;
}

function buildReportLayer({
  cryptoAdapter,
  clock,
  agentVersion,
  agentAssets,
  hosts,
  settings,
  statusPages,
  enqueueMetrics,
  publicUrl,
}: BuildReportLayerOptions) {
  const report = createReportServices({
    clock,
    // 边界：既有固定窗口限流器为 JS 实现，按报告域限流器形状传入。
    limiter: createFixedWindowLimiter({ limit: 120 }) as object as Parameters<
      typeof createReportServices
    >[0]['limiter'],
    tokens: hosts.tokens,
    store: hosts.store,
    enqueueMetrics,
    buildUpgrade: (args) =>
      buildUpgradeCommand({ ...args, settings, assets: agentAssets, agentVersion, publicUrl }),
  });
  const statusPageLimiter = createFixedWindowLimiter({
    limit: STATUS_PAGE_RATE_LIMIT,
    windowMs: STATUS_PAGE_RATE_WINDOW_MS,
  });
  const statusPageRenderer = createMonitorStatusPageHandler({
    store: statusPages.store.publicStore,
    decryptToken: (cipher) => cryptoAdapter.decrypt(cipher),
    now: clock,
    limiter: statusPageLimiter,
  });
  // 框架级 /status 畸形 URL/超长参数 404 与正常请求共享同一 IP 限流桶。
  const consumeStatusPageLimit = (ip: unknown) => statusPageLimiter.consume(ip, clock());
  return { report, statusPageRenderer, consumeStatusPageLimit };
}

interface CreateB4Options {
  db?: PlatformDatabase;
  dataDir?: string;
  keyPath?: string;
  staticRoot?: string;
  crypto?: B4CryptoPort | null;
  clock?: () => number;
  agentVersion?: string;
  agentAssetRoots?: string[] | null;
  vmConfig?: VmConfigPort;
  fetchImpl?: MetricsFetchImpl;
  pingCapability?: PingCapabilityPort;
  dnsLookup?: DnsLookupPort;
  enqueueMetrics?: EnqueueMetricsPort;
  env?: Record<string, string | undefined>;
  publicUrl?: PublicUrlPort;
}

export function createB4Services({
  db,
  dataDir = '',
  keyPath = '',
  staticRoot = '',
  crypto = null,
  clock = Date.now,
  agentVersion = AGENT_VERSION,
  agentAssetRoots = null,
  vmConfig = null,
  fetchImpl = outboundFetch,
  pingCapability = null,
  dnsLookup = undefined,
  enqueueMetrics = null,
  env = process.env,
  publicUrl = null,
}: CreateB4Options = {}) {
  if (!db) throw new Error('createB4Services 需要 db');
  const cryptoAdapter = crypto || createB4Crypto(resolveKeyPath(keyPath, dataDir));
  const settings = createSettingsStore(db);
  const auditWriter = createAuditWriter({ db });
  const agentLayer = buildAgentLayer({ db, clock, staticRoot, env, agentAssetRoots });
  const management = buildManagement({
    db,
    cryptoAdapter,
    clock,
    agentVersion,
    agentAssets: agentLayer.agentAssets,
    installLinks: agentLayer.installLinks,
    vmConfig: vmConfig || readVmConfig(env),
    fetchImpl,
    pingCapability: pingCapability ?? defaultPingCapabilitySource(),
    dnsLookup,
  });
  const reportLayer = buildReportLayer({
    cryptoAdapter,
    clock,
    agentVersion,
    agentAssets: agentLayer.agentAssets,
    hosts: management.hosts,
    settings,
    statusPages: management.statusPages,
    enqueueMetrics,
    publicUrl,
  });
  return {
    ...management,
    ...agentLayer,
    ...reportLayer,
    auditWriter,
    settings,
    agentVersion,
    crypto: cryptoAdapter,
    dispose() {
      /* B4 不启动后台定时器/通知/采样清理；B7 统一接线。 */
    },
  };
}
