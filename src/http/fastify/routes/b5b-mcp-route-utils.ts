/* B5b MCP 管理路由公共 helper：ID 约束、包裹、Location、公开地址与审计。 */
import { paginationOf, readPagination } from '../../../modules/b3b/pagination.js';
import { API_SCHEMAS } from '../contracts/index.js';
import {
  adminUsername,
  locationFor,
  sendCreated,
  sendData,
  sendList,
  sendNoContent,
  writeAudit,
} from './b3b-helpers.js';

export const EMPTY_QUERY = API_SCHEMAS.EmptyQuery;
export const EMPTY_BODY = API_SCHEMAS.EmptyBody;

export const SERVER_ID_PATTERN = '^[0-9]{1,12}$';
export const POSITIVE_ID_PATTERN = '^[1-9][0-9]{0,11}$';
export const SERVER_ROUTE_ID = ':id(^[0-9]{1,12}$)';
export const POSITIVE_ROUTE_ID = ':id(^[1-9][0-9]{0,11}$)';
export const MEMBER_ROUTE_IDS = ':id(^[1-9][0-9]{0,11}$)/servers/:sid(^[1-9][0-9]{0,11}$)';

export const RATE_READ = { max: 120, windowMs: 60_000, key: 'ip' };
export const RATE_WRITE = { max: 30, windowMs: 60_000, key: 'ip' };
export const RATE_ACTION = { max: 10, windowMs: 60_000, key: 'ip' };
export const RATE_EXPORT = { max: 10, windowMs: 60_000, key: 'ip' };

/** 列表分页切片：page/pageSize 来自 readPagination。 */
export function slice(items: unknown[], query: unknown) {
  const { page, pageSize, offset } = readPagination(query || {});
  return {
    page: items.slice(offset, offset + pageSize),
    pagination: paginationOf({ page, pageSize, total: items.length }),
  };
}

/** 列表搜索词：q 去空白、转小写、截断 100 字符。 */
export function queryText(query: unknown): string {
  const raw = (query as { q?: unknown } | null | undefined)?.q;
  return typeof raw === 'string' ? raw.trim().toLowerCase().slice(0, 100) : '';
}

export function textIncludes(value: unknown, needle: string): boolean {
  return String(value ?? '')
    .toLowerCase()
    .includes(needle);
}

export function matchesTextQuery(
  items: Array<Record<string, unknown>>,
  query: unknown,
  keys: string[],
) {
  const needle = queryText(query);
  if (!needle) return items;
  return items.filter((item) => keys.some((key) => textIncludes(item[key], needle)));
}

export function countField(value: unknown): number {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
}

/** Fastify 原始请求 seam：只读取 raw。 */
interface RawRouteRequest {
  raw: {
    url?: string;
    headers?: Record<string, string | string[] | undefined>;
    socket?: { remoteAddress?: string; [key: symbol]: unknown };
    connection?: { remoteAddress?: string };
  };
}

/** Fastify 请求 seam：本文件只读取 params/raw（schema/guard 负责校验）。 */
interface RouteRequest extends RawRouteRequest {
  params: Record<string, string>;
}

/** Fastify 路由 handler 请求 seam（实现文件共用）。 */
export interface HandlerRequest extends RawRouteRequest {
  body: Record<string, unknown>;
  query?: Record<string, unknown>;
  params: Record<string, string>;
  headers?: Record<string, unknown>;
  auth?: { kind?: unknown; permission?: unknown };
  id?: unknown;
}

/** Fastify 路由 handler reply seam（实现文件共用）。 */
export interface HandlerReply {
  raw?: {
    once?: (event: string, listener: () => void) => unknown;
    removeListener?: (event: string, listener: () => void) => unknown;
    writableEnded?: boolean;
  };
  header(name: string, value: string): HandlerReply;
  type(value: string): HandlerReply;
  code(status: number): HandlerReply;
  send(payload?: unknown): unknown;
}

/**
 * 审计上下文 seam：只声明审计写入与管理员账号来源（由组合根注入）。
 * `b5b`/`services`/`b3c` 为结构占位：不同注册入口传入的组合根上下文至少携带其一，
 * 仅用于结构匹配（运行期不读取）。
 */
interface AuditContextLike {
  auditWriter?: { write(entry: Record<string, unknown>): unknown };
  getAuthService?: () => Promise<{ getAdminUsername?: () => unknown }>;
  b5b?: unknown;
  services?: unknown;
  b3c?: unknown;
}

/** 公开地址上下文 seam：b5b 公开地址由组合根注入（服务层不 import 旧 infra）。 */
interface PublicInfoContext {
  b5b?: {
    [key: string]: unknown;
    getPublicBaseUrlSetting?(): unknown;
    publicUrl?: {
      resolvePublicUrl(
        requestRaw: unknown,
        options: { configured: unknown },
      ): Record<string, unknown>;
    };
  };
}

/** 审计 payload seam：detail 经白名单过滤后才写入。 */
interface AuditPayloadLike {
  targetType?: unknown;
  targetId?: unknown;
  targetName?: unknown;
  detail?: Record<string, unknown>;
}

interface ReplyLike {
  raw?: {
    once?: (event: string, listener: () => void) => unknown;
    removeListener?: (event: string, listener: () => void) => unknown;
    writableEnded?: boolean;
  };
}

/** 从响应/请求创建可清理的取消信号（客户端在响应结束前断开时 abort）。 */
export function requestAbortSignal(
  request: { raw?: unknown } = {},
  reply?: ReplyLike,
): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  const raw = (request as { raw?: unknown }).raw as
    | {
        aborted?: unknown;
        once?: (event: string, listener: () => void) => unknown;
        removeListener?: (event: string, listener: () => void) => unknown;
      }
    | null
    | undefined;
  const response = reply?.raw;
  const controller = new AbortController();
  if (raw?.aborted) controller.abort();
  const onClose = () => {
    if (!response?.writableEnded) controller.abort();
  };
  if (typeof response?.once === 'function') response.once('close', onClose);
  else if (typeof raw?.once === 'function') raw.once('aborted', onClose);
  return {
    signal: controller.signal,
    cleanup() {
      if (typeof response?.removeListener === 'function') response.removeListener('close', onClose);
      else if (typeof raw?.removeListener === 'function') raw.removeListener('aborted', onClose);
    },
  };
}

export function paramsId(request: RouteRequest) {
  return Number(request.params.id);
}

export function paramsSid(request: RouteRequest) {
  return Number(request.params.sid);
}

/*
 * B5b 管理写/动作审计 detail 键白名单（01 §6.5 / prep R14）：
 * 只允许状态/数量/名称/格式/端点类型与 ID/Token 前缀/状态/耗时/错误码；
 * 上游 host/IP/URL/凭据、Token 明文/哈希、config_cipher、env/header 值与参数值
 * 一律不得进入审计。新增 detail 键必须先登记到这里。
 */
export const B5B_AUDIT_DETAIL_KEYS: Readonly<Record<string, string[]>> = Object.freeze({
  'mcp.create': ['transport', 'directEnabled', 'envCount', 'headerCount'],
  'mcp.update': [
    'slug',
    'slugChanged',
    'transport',
    'enabled',
    'directEnabled',
    'envCount',
    'headerCount',
  ],
  'mcp.delete': ['transport', 'revokedTokens'],
  'mcp.builtin_toggle': ['enabled'],
  'mcp.check': ['status', 'toolCount', 'errorCode'],
  'mcp.test_call': [
    'serverId',
    'tool',
    'durationMs',
    'status',
    'errorCode',
    'truncated',
    'argumentKeys',
  ],
  'mcp.tools_update': [
    'changed',
    'categories',
    'tools',
    'affectedTokens',
    'version',
    'listChangedSent',
  ],
  'mcp.token_create': ['endpointType', 'endpointId', 'profile', 'prefix', 'expiresAt', 'rateLimit'],
  'mcp.token_revoke': ['prefix', 'status', 'endpointType', 'endpointId'],
  'mcp.token_rotate': ['oldPrefix', 'prefix', 'endpointType', 'endpointId'],
  'mcp.export': ['target', 'id', 'format', 'plaintext', 'servers', 'baseUrlSource'],
  'mcp.aggregation_create': ['slug'],
  'mcp.aggregation_update': ['slug', 'slugChanged', 'enabled'],
  'mcp.aggregation_delete': ['members', 'revokedTokens'],
  'mcp.aggregation_check': ['checked'],
  'mcp.aggregation_version_restore': ['kind', 'versionNo', 'restoredFromVersionNo'],
  'mcp.member_create': ['aggregationId', 'slug', 'transport', 'envCount', 'headerCount'],
  'mcp.member_update': [
    'aggregationId',
    'slug',
    'slugChanged',
    'transport',
    'enabled',
    'envCount',
    'headerCount',
  ],
  'mcp.member_delete': ['aggregationId', 'slug'],
  'mcp.member_check': ['aggregationId', 'status', 'toolCount', 'errorCode'],
});

/** 未登记 action 返回空 detail；永远不落原始 detail。 */
export function filterAuditDetail(action: string, detail?: Record<string, unknown>) {
  const allowed = B5B_AUDIT_DETAIL_KEYS[action];
  if (!allowed) return {};
  const source = detail && typeof detail === 'object' ? detail : {};
  const output: Record<string, unknown> = {};
  for (const key of allowed) {
    if (Object.hasOwn(source, key)) output[key] = source[key];
  }
  return output;
}

/** 公开地址由组合根注入的 B4 seam 解析；服务层不 import 旧 infra。 */
export function publicInfoFor(context: PublicInfoContext, request: RouteRequest) {
  const b5b = context.b5b;
  // 公开地址由组合根注入；缺失时 base 同样 TypeError（500 固定错误体）。
  if (!b5b || typeof b5b.getPublicBaseUrlSetting !== 'function' || !b5b.publicUrl) {
    throw new TypeError('b5b 公开地址 seam 未注入');
  }
  const configured = b5b.getPublicBaseUrlSetting();
  return b5b.publicUrl.resolvePublicUrl(request.raw, { configured });
}

export function publicMeta(context: PublicInfoContext, request: RouteRequest) {
  return publicInfoFor(context, request);
}

export async function audit(
  context: AuditContextLike,
  request: RouteRequest,
  action: string,
  payload: AuditPayloadLike,
) {
  writeAudit(
    context,
    request,
    action,
    { ...payload, detail: filterAuditDetail(action, payload?.detail) },
    await adminUsername(context),
  );
}

export { adminUsername, locationFor, sendCreated, sendData, sendList, sendNoContent, writeAudit };
