/*
 * 3.0-B5b 服务装配（组合根专用）：MCP 管理面 + 网关 runtime。
 * 只使用 initDb 连接、平台 crypto、注入 fetch/clock/audit/notification；
 * 不读旧 db/crypto/paths/logs，不启动巡检，不派发真实通知。
 * 公开地址 seam 由装配根传入，避免本文件依赖旧 infra 实现。
 */
import * as aiTools from '../modules/ai-tools/core.js';
import { createMcpCrypto } from '../modules/b5b/mcp/crypto.js';
import { createAdminService } from '../modules/b5b/mcp/admin-service.js';
import { createMcpGateway } from '../modules/b5b/mcp/gateway/index.js';
import { createMcpUpstream } from '../modules/b5b/mcp/upstream/index.js';

function defaultToolData(db, getSetting) {
  return {
    db,
    getSetting:
      typeof getSetting === 'function'
        ? getSetting
        : (key, fallback = null) => {
            const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
            return row ? row.value : fallback;
          },
    listSubscriptions: async () => null,
    testAiUpstream: async () => ({ ok: false, error: 'not_supported' }),
    flushAccessLogs: () => {},
  };
}

function resolveNotification(notification) {
  if (typeof notification === 'function') return notification;
  if (notification && typeof notification.deliverOnce === 'function') {
    return (event) => notification.deliverOnce(event);
  }
  return () => {};
}

function defaultPublicUrl() {
  return {
    resolvePublicUrl: () => ({
      baseUrl: '',
      urlSource: 'relative',
      publicUrlAvailable: false,
      warning: null,
      configuredInvalid: false,
    }),
  };
}

function createUpstreamPort({ fetchImpl, dataDir, clock, WebSocketImpl, spawnImpl }) {
  return createMcpUpstream({
    fetchImpl,
    dataDir,
    now: clock,
    ...(WebSocketImpl ? { WebSocketImpl } : {}),
    ...(spawnImpl ? { spawnImpl } : {}),
  });
}

export function createSettingsGetter(db) {
  return (key, fallback = null) => {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(String(key));
    return row ? row.value : fallback;
  };
}

export function createB5bServices({
  db,
  crypto = null,
  fetchImpl = globalThis.fetch,
  clock = Date.now,
  dataDir = '',
  getSetting = null,
  notification = null,
  notificationsEnabled = false,
  auditWriter = null,
  toolData = null,
  toolAssertSafeUrl = null,
  publicUrl = null,
  WebSocketImpl = null,
  spawnImpl = null,
  heartbeatMs = undefined,
} = {}) {
  if (!db) throw new Error('createB5bServices 需要 db');
  if (
    !crypto ||
    (typeof crypto.encryptSecret !== 'function' && typeof crypto.decryptSecret !== 'function')
  ) {
    throw new Error('createB5bServices 需要 crypto 端口');
  }
  const mcpCrypto = createMcpCrypto(crypto);
  const upstream = createUpstreamPort({ fetchImpl, dataDir, clock, WebSocketImpl, spawnImpl });
  // B5b 强制 no-op：即使调用方注入 delivery seam 也不派发；B7 用 notificationsEnabled:true 显式打开。
  const notify = notificationsEnabled === true ? resolveNotification(notification) : () => {};
  const admin = createAdminService({
    db,
    crypto: mcpCrypto,
    upstream,
    clock,
    dataDir,
    getSetting,
    notify,
    toolRegistry: aiTools.AI_TOOL_REGISTRY,
  });
  const gateway = createMcpGateway({
    admin,
    aiTools,
    toolData: toolData || defaultToolData(db, getSetting),
    fetchImpl,
    toolAssertSafeUrl,
    auditWriter,
    clock,
    ...(heartbeatMs === undefined ? {} : { heartbeatMs }),
  });
  return {
    admin,
    gateway,
    upstream,
    crypto: mcpCrypto,
    publicUrl: publicUrl || defaultPublicUrl(),
    getPublicBaseUrlSetting: () => admin.builtinConfig.getPublicBaseUrlSetting(),
    dispose() {
      gateway.state.closeAll('endpoint_deleted');
    },
  };
}

/** B5b runtime 构建：装配根只传依赖，settings getter 与注入端口在这里组装。 */
export function buildB5bRuntime({
  db,
  crypto = null,
  fetchImpl = globalThis.fetch,
  clock = Date.now,
  dataDir = '',
  notification = null,
  notificationsEnabled = false,
  auditWriter = null,
  toolData = null,
  toolAssertSafeUrl = null,
  publicUrl = null,
  WebSocketImpl = null,
  spawnImpl = null,
  heartbeatMs = undefined,
} = {}) {
  return createB5bServices({
    db,
    crypto,
    fetchImpl,
    clock,
    dataDir,
    getSetting: createSettingsGetter(db),
    notification,
    notificationsEnabled,
    auditWriter,
    toolData,
    toolAssertSafeUrl,
    publicUrl,
    WebSocketImpl,
    spawnImpl,
    heartbeatMs,
  });
}
