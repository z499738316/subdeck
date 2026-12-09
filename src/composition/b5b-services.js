/*
 * 3.0-B5b 服务装配（组合根专用）：MCP 管理面 + 网关 runtime。
 * 只使用 initDb 连接、平台 crypto、注入 fetch/clock/audit/notification；
 * 不读旧 db/crypto/paths/logs，不启动巡检，不派发真实通知。
 * 公开地址 seam 由装配根传入，避免本文件依赖旧 infra 实现。
 */
import { createHash } from 'node:crypto';
import * as aiTools from '../modules/ai-tools/core.js';
import { createMcpCrypto } from '../modules/b5b/mcp/crypto.js';
import { createAdminService } from '../modules/b5b/mcp/admin-service.js';
import { createMcpGateway } from '../modules/b5b/mcp/gateway/index.js';
import { createMcpUpstream } from '../modules/b5b/mcp/upstream/index.js';
import { outboundFetch } from '../infra/outbound-http.js';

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

const MAX_NAME = 200;
const MAX_TITLE = 200;
const MAX_MESSAGE = 4000;
const TOOL_NAME_LIMIT = 10;
const TOOL_NAME_MAX = 40;
// eslint-disable-next-line no-control-regex -- 通知展示剥离 C0 控制字符与 DEL
const CONTROL_PATTERN = /[\u0000-\u001f\u007f]/g;
// 正文保留换行，只剥离其余控制字符。
// eslint-disable-next-line no-control-regex -- 正文清理有意保留 \n
const BODY_CONTROL_PATTERN = /[\u0000-\u0009\u000b-\u001f\u007f]/g;
const CHECK_ERROR_CATEGORY = new Map([
  ['upstream_unavailable', '连接失败'],
  ['connect', '连接失败'],
  ['connection_failed', '连接失败'],
  ['network', '连接失败'],
  ['upstream_timeout', '超时'],
  ['timeout', '超时'],
  ['unauthorized', '鉴权失败'],
  ['forbidden', '鉴权失败'],
  ['auth', '鉴权失败'],
  ['upstream_protocol_error', '协议不兼容'],
  ['protocol', '协议不兼容'],
  ['invalid_response', '协议不兼容'],
  ['upstream_response_too_large', '响应过大'],
  ['upstream_output_too_large', '响应过大'],
  ['response_too_large', '响应过大'],
  ['tool_name_conflict', '工具名冲突'],
  ['tool_conflict', '工具名冲突'],
  ['name_conflict', '工具名冲突'],
  ['tool_limit_exceeded', '工具数超限'],
  ['tool_limit', '工具数超限'],
  ['too_many_tools', '工具数超限'],
  ['empty_tools', '工具为空'],
  ['no_tools', '工具为空'],
]);

function cleanText(value, max) {
  const text = String(value ?? '')
    .replace(CONTROL_PATTERN, ' ')
    .trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function cleanBody(value, max) {
  const text = String(value ?? '')
    .replace(BODY_CONTROL_PATTERN, ' ')
    .trim();
  return text.length > max ? text.slice(0, max) : text;
}

function checkErrorCategory(result) {
  const code = String(result?.errorCode || '').trim();
  if (CHECK_ERROR_CATEGORY.has(code)) return CHECK_ERROR_CATEGORY.get(code);
  if (!code) return result?.status === 'on' ? '工具为空' : '检查失败';
  return '未知错误';
}

function formatToolNames(names) {
  const list = Array.isArray(names) ? names.filter(Boolean) : [];
  const sliced = list.slice(0, TOOL_NAME_LIMIT).map((name) => cleanText(name, TOOL_NAME_MAX));
  const suffix = list.length > TOOL_NAME_LIMIT ? ` 等 ${list.length} 个` : '';
  return `${sliced.join(', ')}${suffix}`;
}

/** 工具 diff 摘要沿用旧实现：distinct 变更才触发新事件（24h 去重键含摘要）。 */
function toolDiffDigest({ added, removed, toolCount }) {
  const raw = `${added.join('\u0000')}|${removed.join('\u0000')}|${toolCount}`;
  return createHash('sha256').update(raw).digest('hex').slice(0, 16);
}

/** 把 B5b 原始巡检事件适配为 3.0 dispatcher payload（只含名称/类别/数量）。 */
function buildMcpNotificationPayload(event) {
  if (!event || typeof event !== 'object') return null;
  const name = cleanText(event.name || '未命名对象', MAX_NAME);
  const eventKey = String(event.eventKey || '');
  if (event.eventType === 'mcp_check_failed') {
    const result = event.result || {};
    return {
      eventType: 'mcp_check_failed',
      eventKey,
      objectName: name,
      title: cleanText(`MCP 巡检失败 · ${name}`, MAX_TITLE),
      message: [
        `对象：${name}`,
        `类别：${checkErrorCategory(result)}`,
        `工具数：${Number(result.toolCount) || 0}`,
      ].join('\n'),
    };
  }
  if (event.eventType === 'mcp_tools_changed') {
    const added = Array.isArray(event.added) ? event.added : [];
    const removed = Array.isArray(event.removed) ? event.removed : [];
    if (!added.length && !removed.length) return null;
    const lines = [`对象：${name}`];
    if (added.length) {
      lines.push(`新增 ${added.length} 个工具（默认关闭）：${formatToolNames(added)}`);
    }
    if (removed.length) {
      lines.push(`删除 ${removed.length} 个工具（开关已清理）：${formatToolNames(removed)}`);
    }
    lines.push(`当前工具总数 ${Number(event.toolCount) || 0}`);
    const digest = toolDiffDigest({
      added,
      removed,
      toolCount: Number(event.toolCount) || 0,
    });
    return {
      eventType: 'mcp_tools_changed',
      eventKey: `${eventKey}:${digest}`,
      objectName: name,
      title: cleanText(`MCP 工具变更 · ${name}`, MAX_TITLE),
      message: cleanBody(lines.join('\n'), MAX_MESSAGE),
    };
  }
  return null;
}

/** 通知 seam 归一：函数 / 对象 .dispatch / 对象 .handle；未注入时 no-op。 */
export function createB5bNotificationAdapter(delivery) {
  let dispatch = null;
  if (typeof delivery === 'function') dispatch = (payload) => delivery(payload);
  else if (delivery && typeof delivery.dispatch === 'function') {
    dispatch = (payload) => delivery.dispatch(payload);
  } else if (delivery && typeof delivery.handle === 'function') {
    dispatch = (payload) => delivery.handle(payload);
  }
  if (!dispatch) return () => {};
  return (event) => {
    try {
      const payload = buildMcpNotificationPayload(event);
      if (payload) dispatch(payload);
    } catch {
      /* 通知失败不影响巡检结果 */
    }
  };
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
  fetchImpl = outboundFetch,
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
  const notify =
    notificationsEnabled === true ? createB5bNotificationAdapter(notification) : () => {};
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
  fetchImpl = outboundFetch,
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
