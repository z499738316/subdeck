/* B3b 路由公共 helper：统一包裹、Location、no-store、ETag/If-Match、审计。 */
import { resolveClientIp } from '../../../infra/client-ip.js';
import { readPagination } from '../../../modules/b3b/pagination.js';
import { auditName } from '../../../modules/b3b/text.js';
import { withPatMeta } from '../pat-audit.js';

/** Fastify reply seam：本文件只使用这些响应成员（运行期由 Fastify 注入）。 */
interface RouteReply {
  header(name: string, value: string): RouteReply;
  type(value: string): RouteReply;
  code(status: number): RouteReply;
  send(payload?: unknown): unknown;
}

/** Fastify 请求 seam：本文件只读取审计所需成员。 */
interface AuditRequest {
  headers?: Record<string, unknown>;
  id?: unknown;
  raw: {
    url?: string;
    headers?: Record<string, string | string[] | undefined>;
    socket?: { remoteAddress?: string; [key: symbol]: unknown };
    connection?: { remoteAddress?: string };
  };
}

interface AuditWriterLike {
  write(entry: Record<string, unknown>): unknown;
}

interface AuditContext {
  auditWriter?: AuditWriterLike;
  getAuthService?: () => Promise<{ getAdminUsername?: () => unknown }>;
}

interface AuditPayload {
  targetType?: unknown;
  targetId?: unknown;
  targetName?: unknown;
  detail?: unknown;
}

export function sendData(reply: RouteReply, data: unknown, status = 200) {
  reply.header('Cache-Control', 'no-store').type('application/json; charset=utf-8');
  return reply.code(status).send({ data });
}

/** 集合响应：{ data, pagination, meta? }。 */
export function sendList(reply: RouteReply, data: unknown, pagination: unknown, meta?: unknown) {
  reply.header('Cache-Control', 'no-store').type('application/json; charset=utf-8');
  return reply.code(200).send({
    data,
    pagination,
    ...(meta ? { meta } : {}),
  });
}

export function sendNoContent(reply: RouteReply) {
  reply.header('Cache-Control', 'no-store');
  return reply.code(204).send();
}

/** Location 固定为根路径（4.1 起没有 /deck 挂载副本）。 */
export function locationFor(request: unknown, path: string) {
  return path;
}

export function sendCreated(reply: RouteReply, request: unknown, path: string, data: unknown) {
  reply.header('Location', locationFor(request, path));
  return sendData(reply, data, 201);
}

/** 列表查询参数解析（schema 已校验，服务层再兜底）。 */
export function paginationFrom(query: Record<string, unknown>) {
  return readPagination(query || {});
}

export async function adminUsername(context: AuditContext) {
  // 未注入时 base 会在 try 内抛 TypeError 并被吞掉返回 ''；显式守卫结果相同。
  if (typeof context.getAuthService !== 'function') return '';
  try {
    const service = await context.getAuthService();
    return typeof service?.getAdminUsername === 'function' ? service.getAdminUsername() : '';
  } catch {
    return '';
  }
}

export function writeAudit(
  context: AuditContext,
  request: AuditRequest,
  action: string,
  payload: AuditPayload = {},
  username: unknown = '',
) {
  if (!context.auditWriter) return;
  try {
    context.auditWriter.write({
      action,
      targetType: payload.targetType || '',
      targetId: payload.targetId ?? null,
      // 与 B1 审计脱敏一致：targetName 限长并剥 C0/DEL，不落换行/控制字符。
      targetName: auditName(payload.targetName),
      detail: withPatMeta(request, payload.detail || {}),
      username,
      ip: resolveClientIp(request.raw),
      userAgent: String(request.headers?.['user-agent'] || ''),
      requestId: request.id || '',
    });
  } catch {
    /* 审计失败不影响业务响应。 */
  }
}

/** JSON 响应头（下载等非包裹响应使用）。 */
export function applyNoStore(reply: RouteReply) {
  reply.header('Cache-Control', 'no-store');
  return reply;
}
