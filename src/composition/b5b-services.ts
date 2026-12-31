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
import { createMcpSimulation } from '../modules/b5b/mcp/gateway/simulation.js';
import { createMcpUpstream } from '../modules/b5b/mcp/upstream/index.js';
import { outboundFetch } from '../infra/outbound-http.js';
import type { PlatformDatabase } from '../types/db.js';

type McpCryptoPort = NonNullable<Parameters<typeof createMcpCrypto>[0]>;
type UpstreamWebSocketPort = NonNullable<Parameters<typeof createMcpUpstream>[0]>['WebSocketImpl'];
type UpstreamSpawnPort = NonNullable<Parameters<typeof createMcpUpstream>[0]>['spawnImpl'];
type GatewayAuditWriterPort = NonNullable<Parameters<typeof createMcpGateway>[0]>['auditWriter'];
type SettingGetterPort = NonNullable<
  NonNullable<Parameters<typeof createAdminService>[0]>['getSetting']
>;
type UpstreamFetchImpl = NonNullable<Parameters<typeof createMcpUpstream>[0]>['fetchImpl'];

/** 通用函数 seam：用于注入对象方法的类型探测（不改变运行期调用）。 */
type AnyFunction = (...args: never[]) => unknown;

/** 通知事件 seam：只读取既有字段，未知字段保持 unknown。 */
interface NotifyEvent {
  eventType?: unknown;
  eventKey?: unknown;
  name?: unknown;
  result?: CheckResultLike | null;
  added?: unknown;
  removed?: unknown;
  toolCount?: unknown;
  [key: string]: unknown;
}

interface CheckResultLike {
  errorCode?: unknown;
  status?: unknown;
  toolCount?: unknown;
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

function cleanText(value: unknown, max: number): string {
  const text = String(value ?? '')
    .replace(CONTROL_PATTERN, ' ')
    .trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function cleanBody(value: unknown, max: number): string {
  const text = String(value ?? '')
    .replace(BODY_CONTROL_PATTERN, ' ')
    .trim();
  return text.length > max ? text.slice(0, max) : text;
}

function checkErrorCategory(result: CheckResultLike | null): string {
  const code = String(result?.errorCode || '').trim();
  const category = CHECK_ERROR_CATEGORY.get(code);
  if (category !== undefined) return category;
  if (!code) return result?.status === 'on' ? '工具为空' : '检查失败';
  return '未知错误';
}

function formatToolNames(names: unknown): string {
  const list = Array.isArray(names) ? names.filter(Boolean) : [];
  const sliced = list.slice(0, TOOL_NAME_LIMIT).map((name) => cleanText(name, TOOL_NAME_MAX));
  const suffix = list.length > TOOL_NAME_LIMIT ? ` 等 ${list.length} 个` : '';
  return `${sliced.join(', ')}${suffix}`;
}

/** 工具 diff 摘要沿用旧实现：distinct 变更才触发新事件（24h 去重键含摘要）。 */
function toolDiffDigest({
  added,
  removed,
  toolCount,
}: {
  added: unknown[];
  removed: unknown[];
  toolCount: number;
}): string {
  const raw = `${added.join('\u0000')}|${removed.join('\u0000')}|${toolCount}`;
  return createHash('sha256').update(raw).digest('hex').slice(0, 16);
}

/** 通知 payload seam：形状在既有 dispatcher 契约内。 */
interface McpNotificationPayload {
  eventType: string;
  eventKey: string;
  objectName: string;
  title: string;
  message: string;
}

/** 把 B5b 原始巡检事件适配为 3.0 dispatcher payload（只含名称/类别/数量）。 */
function buildMcpNotificationPayload(event: NotifyEvent | null): McpNotificationPayload | null {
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
/** 恢复成功清理事件状态 seam：仅注入对象带方法且通知启用时接线。 */
interface EventStateCleaner {
  clearEventState?: (eventType: string, eventKey: string) => unknown;
}

function buildClearEventState(
  notification: unknown,
  notificationsEnabled: boolean,
): ((eventType: string, eventKey: string) => void) | undefined {
  if (notificationsEnabled !== true) return undefined;
  if (!notification || typeof notification !== 'object') return undefined;
  const cleaner = notification as EventStateCleaner;
  if (typeof cleaner.clearEventState !== 'function') return undefined;
  const clear = cleaner.clearEventState.bind(cleaner);
  return (eventType: string, eventKey: string) => {
    clear(eventType, eventKey);
  };
}

export function createB5bNotificationAdapter(delivery: unknown): (event: NotifyEvent) => void {
  let dispatch: ((payload: McpNotificationPayload) => void) | null = null;
  if (typeof delivery === 'function') {
    dispatch = (payload) => delivery(payload);
  } else if (delivery && typeof (delivery as { dispatch?: AnyFunction }).dispatch === 'function') {
    dispatch = (payload) => (delivery as { dispatch: (p: unknown) => void }).dispatch(payload);
  } else if (delivery && typeof (delivery as { handle?: AnyFunction }).handle === 'function') {
    dispatch = (payload) => (delivery as { handle: (p: unknown) => void }).handle(payload);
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

/** 公开地址 seam：由装配根注入 B4 实现，默认返回相对地址。 */
interface PublicUrlPort {
  resolvePublicUrl(request: unknown, options: { configured: string }): unknown;
  isTrustedProxyRequest?(request: unknown): boolean;
}

function defaultPublicUrl(): PublicUrlPort {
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

interface CreateUpstreamPortOptions {
  fetchImpl: UpstreamFetchImpl;
  dataDir: string;
  clock: () => number;
  WebSocketImpl?: UpstreamWebSocketPort | null;
  spawnImpl?: UpstreamSpawnPort | null;
  shutdownSignal?: AbortSignal | null;
  /** 测试/组合根 DNS 解析 seam（缺省由既有出站口径解析，语义不变）。 */
  dnsLookup?: unknown;
}

function createUpstreamPort({
  fetchImpl,
  dataDir,
  clock,
  WebSocketImpl,
  spawnImpl,
  shutdownSignal = null,
  dnsLookup = undefined,
}: CreateUpstreamPortOptions) {
  return createMcpUpstream({
    fetchImpl,
    dataDir,
    now: clock,
    ...(WebSocketImpl ? { WebSocketImpl } : {}),
    ...(spawnImpl ? { spawnImpl } : {}),
    ...(dnsLookup ? { dnsLookup } : {}),
    shutdownSignal,
  });
}

export function createSettingsGetter(
  db: PlatformDatabase,
): (key: string, fallback?: unknown) => unknown {
  return (key, fallback = null) => {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(String(key));
    return row ? row.value : fallback;
  };
}

interface CreateB5bOptions {
  db?: PlatformDatabase;
  crypto?: McpCryptoPort | null;
  fetchImpl?: UpstreamFetchImpl;
  clock?: () => number;
  dataDir?: string;
  getSetting?: SettingGetterPort | null;
  notification?: unknown;
  notificationsEnabled?: boolean;
  auditWriter?: GatewayAuditWriterPort;
  /** 内置 MCP 工具数据（组合根构建）：必填，缺即启动失败（T25-01，无静默回退）。 */
  toolData: unknown;
  toolAssertSafeUrl?: unknown;
  publicUrl?: PublicUrlPort | null;
  WebSocketImpl?: UpstreamWebSocketPort | null;
  spawnImpl?: UpstreamSpawnPort | null;
  dnsLookup?: unknown;
  heartbeatMs?: number;
  streamLimits?: unknown;
}

function requireB5bDb(db: PlatformDatabase | undefined): PlatformDatabase {
  if (!db) throw new Error('createB5bServices 需要 db');
  return db;
}

function requireB5bCrypto(crypto: McpCryptoPort | null | undefined): McpCryptoPort {
  if (
    !crypto ||
    (typeof crypto.encryptSecret !== 'function' && typeof crypto.decryptSecret !== 'function')
  ) {
    throw new Error('createB5bServices 需要 crypto 端口');
  }
  return crypto;
}

function createB5bUpstreamPort(
  fetchImpl: UpstreamFetchImpl,
  dataDir: string,
  clock: () => number,
  WebSocketImpl: CreateB5bOptions['WebSocketImpl'],
  spawnImpl: CreateB5bOptions['spawnImpl'],
  shutdownSignal: AbortSignal,
  dnsLookup?: unknown,
) {
  return createUpstreamPort({
    fetchImpl,
    dataDir,
    clock,
    WebSocketImpl,
    spawnImpl,
    shutdownSignal,
    dnsLookup,
  });
}

function createB5bAdmin(
  db: PlatformDatabase,
  crypto: ReturnType<typeof createMcpCrypto>,
  upstream: ReturnType<typeof createUpstreamPort>,
  options: {
    clock: () => number;
    dataDir: string;
    getSetting: CreateB5bOptions['getSetting'];
    notify: ReturnType<typeof createB5bNotificationAdapter>;
    clearEventState: ReturnType<typeof buildClearEventState>;
  },
) {
  return createAdminService({
    db,
    crypto,
    upstream,
    clock: options.clock,
    dataDir: options.dataDir,
    getSetting: options.getSetting ?? null,
    notify: options.notify,
    clearEventState: options.clearEventState,
    toolRegistry: aiTools.AI_TOOL_REGISTRY,
  });
}

function buildB5bUpstreamFor(
  fetchImpl: UpstreamFetchImpl,
  dataDir: string,
  clock: () => number,
  WebSocketImpl: CreateB5bOptions['WebSocketImpl'],
  spawnImpl: CreateB5bOptions['spawnImpl'],
  signal: AbortSignal,
  dnsLookup: CreateB5bOptions['dnsLookup'],
) {
  return createB5bUpstreamPort(
    fetchImpl,
    dataDir,
    clock,
    WebSocketImpl,
    spawnImpl,
    signal,
    dnsLookup,
  );
}

function buildB5bNotifyOptions(
  notification: CreateB5bOptions['notification'],
  notificationsEnabled: boolean,
): {
  notify: ReturnType<typeof createB5bNotificationAdapter>;
  clearEventState: ReturnType<typeof buildClearEventState>;
} {
  return {
    notify: notificationsEnabled === true ? createB5bNotificationAdapter(notification) : () => {},
    clearEventState: buildClearEventState(notification, notificationsEnabled),
  };
}

// prettier-ignore
export function createB5bServices({
  db,
  crypto = null,
  fetchImpl = outboundFetch as UpstreamFetchImpl,
  clock = Date.now,
  dataDir = '',
  getSetting = null,
  notification = null,
  notificationsEnabled = false,
  auditWriter = null,
  toolData,
  toolAssertSafeUrl = null,
  publicUrl = null,
  WebSocketImpl = null,
  spawnImpl = null,
  dnsLookup = undefined,
  heartbeatMs = undefined,
  streamLimits = null,
}: CreateB5bOptions) {
  const database = requireB5bDb(db);
  const mcpCrypto = createMcpCrypto(requireB5bCrypto(crypto));
  const shutdown = new AbortController();
  const upstream = buildB5bUpstreamFor(
    fetchImpl, dataDir, clock, WebSocketImpl, spawnImpl, shutdown.signal, dnsLookup,
  );
  const { notify, clearEventState } = buildB5bNotifyOptions(notification, notificationsEnabled);
  const admin = createB5bAdmin(database, mcpCrypto, upstream, {
    clock,
    dataDir,
    getSetting,
    notify,
    clearEventState,
  });
  const gateway = createMcpGateway({
    admin,
    aiTools,
    // 工具数据必填（T25-01）：组合根直接构建，缺即启动失败，不做静默回退。
    toolData,
    fetchImpl,
    toolAssertSafeUrl,
    auditWriter,
    clock,
    ...(heartbeatMs === undefined ? {} : { heartbeatMs }),
    ...(streamLimits === null || streamLimits === undefined ? {} : { streamLimits }),
  });
  const simulation = createMcpSimulation({ admin, clock });
  return {
    admin,
    gateway,
    simulation,
    upstream,
    crypto: mcpCrypto,
    publicUrl: publicUrl || defaultPublicUrl(),
    getPublicBaseUrlSetting: () => admin.builtinConfig.getPublicBaseUrlSetting(),
    dispose() {
      shutdown.abort();
      gateway.state.closeAll('endpoint_deleted');
    },
  };
}

interface BuildB5bRuntimeOptions {
  db?: PlatformDatabase;
  crypto?: McpCryptoPort | null;
  fetchImpl?: UpstreamFetchImpl;
  clock?: () => number;
  dataDir?: string;
  notification?: unknown;
  notificationsEnabled?: boolean;
  auditWriter?: GatewayAuditWriterPort;
  /** 内置 MCP 工具数据（组合根构建）：必填，缺即启动失败（T25-01，无静默回退）。 */
  toolData: unknown;
  toolAssertSafeUrl?: unknown;
  publicUrl?: PublicUrlPort | null;
  WebSocketImpl?: UpstreamWebSocketPort | null;
  spawnImpl?: UpstreamSpawnPort | null;
  dnsLookup?: unknown;
  heartbeatMs?: number;
  streamLimits?: unknown;
}

/** B5b runtime 构建：装配根只传依赖，settings getter 与注入端口在这里组装。 */
export function buildB5bRuntime({
  db,
  crypto = null,
  fetchImpl = outboundFetch as UpstreamFetchImpl,
  clock = Date.now,
  dataDir = '',
  notification = null,
  notificationsEnabled = false,
  auditWriter = null,
  toolData,
  toolAssertSafeUrl = null,
  publicUrl = null,
  WebSocketImpl = null,
  spawnImpl = null,
  dnsLookup = undefined,
  heartbeatMs = undefined,
  streamLimits = null,
}: BuildB5bRuntimeOptions) {
  // 与 createB5bServices 同一 fail-closed 条件：保证 db 收窄（该路径不可达）。
  if (!db) throw new Error('createB5bServices 需要 db');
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
    dnsLookup,
    heartbeatMs,
    streamLimits,
  });
}
