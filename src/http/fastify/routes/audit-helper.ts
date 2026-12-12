/* B3a 路由审计 helper：统一 request_id / IP / UA / username，失败不影响业务响应。 */
import { resolveClientIp } from '../../../infra/client-ip.js';
import { withPatMeta } from '../pat-audit.js';

/** Fastify 请求 seam：本文件只读取审计所需成员（运行期由 Fastify 注入）。 */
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

/** 审计写入 sink seam（由组合根注入）。 */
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
      targetName: payload.targetName || '',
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
