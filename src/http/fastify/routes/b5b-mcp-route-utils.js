/* B5b MCP 管理路由公共 helper：ID 约束、包裹、Location、公开地址与审计。 */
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

export function paramsId(request) {
  return Number(request.params.id);
}

export function paramsSid(request) {
  return Number(request.params.sid);
}

/*
 * B5b 管理写/动作审计 detail 键白名单（01 §6.5 / prep R14）：
 * 只允许状态/数量/名称/格式/端点类型与 ID/Token 前缀/状态/耗时/错误码；
 * 上游 host/IP/URL/凭据、Token 明文/哈希、config_cipher、env/header 值与参数值
 * 一律不得进入审计。新增 detail 键必须先登记到这里。
 */
export const B5B_AUDIT_DETAIL_KEYS = Object.freeze({
  'mcp.create': ['transport', 'directEnabled', 'envCount', 'headerCount'],
  'mcp.update': ['transport', 'enabled', 'directEnabled', 'envCount', 'headerCount'],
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
  'mcp.member_create': ['aggregationId', 'slug', 'transport', 'envCount', 'headerCount'],
  'mcp.member_update': ['aggregationId', 'slug', 'transport', 'enabled', 'envCount', 'headerCount'],
  'mcp.member_delete': ['aggregationId', 'slug'],
  'mcp.member_check': ['aggregationId', 'status', 'toolCount', 'errorCode'],
});

/** 未登记 action 返回空 detail；永远不落原始 detail。 */
export function filterAuditDetail(action, detail) {
  const allowed = B5B_AUDIT_DETAIL_KEYS[action];
  if (!allowed) return {};
  const source = detail && typeof detail === 'object' ? detail : {};
  const output = {};
  for (const key of allowed) {
    if (Object.hasOwn(source, key)) output[key] = source[key];
  }
  return output;
}

/** 公开地址由组合根注入的 B4 seam 解析；服务层不 import 旧 infra。 */
export function publicInfoFor(context, request) {
  const configured = context.b5b.getPublicBaseUrlSetting();
  return context.b5b.publicUrl.resolvePublicUrl(request.raw, { configured });
}

export function publicMeta(context, request) {
  return publicInfoFor(context, request);
}

export async function audit(context, request, action, payload) {
  writeAudit(
    context,
    request,
    action,
    { ...payload, detail: filterAuditDetail(action, payload?.detail) },
    await adminUsername(context),
  );
}

export { adminUsername, locationFor, sendCreated, sendData, sendList, sendNoContent, writeAudit };
