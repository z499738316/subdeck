/*
 * 3.0-B4 服务装配（组合根专用）：把 3.0 baseline 连接、平台 crypto、采集器产物根、
 * VM 配置、时钟与外部 seam 注入监控域；不 import 旧 db/crypto/paths/logs/通知门面。
 * 业务规则都在 `src/modules/b4/**` 与既有纯规则模块里。
 */
import path from 'node:path';
import { AGENT_VERSION } from '../shared/agent-version.js';
import { createAuditWriter } from '../modules/logs/audit/service.js';
import { createFixedWindowLimiter } from '../modules/monitor-hosts/rate-limiter.js';
import { createMonitorStatusPageHandler } from '../modules/monitor-services/public-status-page.js';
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
import { createReportServices } from '../modules/b4/report/service.js';
import { buildUpgradeCommand } from '../modules/b4/report/upgrade.js';
import { createStatusPageServices } from '../modules/b4/status-page/service.js';

function resolveKeyPath(keyPath, dataDir) {
  if (keyPath) return keyPath;
  return dataDir ? path.join(dataDir, 'secret.key') : '';
}

/** 默认产物根：镜像 staticRoot/agent 优先；HOST_AGENT_ASSET_DIR 作为只读回退。 */
export function defaultAgentAssetRoots({ staticRoot, env = process.env } = {}) {
  const roots = [];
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

function buildAgentLayer({ db, clock, staticRoot, env, agentAssetRoots }) {
  const roots = Array.isArray(agentAssetRoots)
    ? agentAssetRoots
    : defaultAgentAssetRoots({ staticRoot, env });
  return {
    agentAssets: createAgentAssets({ roots }),
    installLinks: createInstallLinkStore({ db, clock }),
    installLinkLimiter: createFixedWindowLimiter({ limit: 30 }),
  };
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
}) {
  const statusPages = createStatusPageServices({ db, crypto: cryptoAdapter, clock });
  const maintenance = createMaintenanceServices({ db, clock, validator: validateWindowInput });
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
}) {
  const report = createReportServices({
    clock,
    limiter: createFixedWindowLimiter({ limit: 120 }),
    tokens: hosts.tokens,
    store: hosts.store,
    enqueueMetrics,
    buildUpgrade: (args) =>
      buildUpgradeCommand({ ...args, settings, assets: agentAssets, agentVersion, publicUrl }),
  });
  const statusPageRenderer = createMonitorStatusPageHandler({
    store: statusPages.store.publicStore,
    decryptToken: (cipher) => cryptoAdapter.decrypt(cipher),
    now: clock,
  });
  return { report, statusPageRenderer };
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
} = {}) {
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
    pingCapability,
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
