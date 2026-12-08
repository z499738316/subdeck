/* B3a 路由审计 helper：统一 request_id / IP / UA / username，失败不影响业务响应。 */
import { resolveClientIp } from '../../../infra/client-ip.js';
import { withPatMeta } from '../pat-audit.js';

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
