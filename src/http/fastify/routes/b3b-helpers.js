/* B3b 路由公共 helper：统一包裹、Location、no-store、ETag/If-Match、审计。 */
import { resolveClientIp } from '../../../infra/client-ip.js';
import { readPagination } from '../../../modules/b3b/pagination.js';
import { auditName } from '../../../modules/b3b/text.js';

export function sendData(reply, data, status = 200) {
  reply.header('Cache-Control', 'no-store').type('application/json; charset=utf-8');
  return reply.code(status).send({ data });
}

/** 集合响应：{ data, pagination, meta? }。 */
export function sendList(reply, data, pagination, meta) {
  reply.header('Cache-Control', 'no-store').type('application/json; charset=utf-8');
  return reply.code(200).send({
    data,
    pagination,
    ...(meta ? { meta } : {}),
  });
}

export function sendNoContent(reply) {
  reply.header('Cache-Control', 'no-store');
  return reply.code(204).send();
}

/** 与请求同挂载前缀的 Location（根 /api/v1/...，/deck 挂载 /deck/api/v1/...）。 */
export function locationFor(request, path) {
  const prefix = String(request?.raw?.url || '').startsWith('/deck/') ? '/deck' : '';
  return `${prefix}${path}`;
}

export function sendCreated(reply, request, path, data) {
  reply.header('Location', locationFor(request, path));
  return sendData(reply, data, 201);
}

/** 列表查询参数解析（schema 已校验，服务层再兜底）。 */
export function paginationFrom(query) {
  return readPagination(query || {});
}

export async function adminUsername(context) {
  try {
    const service = await context.getAuthService();
    return typeof service?.getAdminUsername === 'function' ? service.getAdminUsername() : '';
  } catch {
    return '';
  }
}

export function writeAudit(context, request, action, payload = {}, username = '') {
  if (!context.auditWriter) return;
  try {
    context.auditWriter.write({
      action,
      targetType: payload.targetType || '',
      targetId: payload.targetId ?? null,
      // 与 B1 审计脱敏一致：targetName 限长并剥 C0/DEL，不落换行/控制字符。
      targetName: auditName(payload.targetName),
      detail: payload.detail || {},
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
export function applyNoStore(reply) {
  reply.header('Cache-Control', 'no-store');
  return reply;
}
