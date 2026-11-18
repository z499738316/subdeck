import { recordAuditLog } from '../../logs.js';
import { getAdminUsername } from '../../auth.js';
import { resolveClientIp } from '../../infra/client-ip.js';

/**
 * 记录后台操作审计。detail 只放结构化摘要，不能放密码、API Key、
 * 订阅地址或其他敏感内容。
 */
export function audit(
  req,
  action,
  { targetType = '', targetId = null, targetName = '', detail = {}, username } = {},
) {
  recordAuditLog({
    action,
    targetType,
    targetId,
    targetName,
    detail,
    username: username === undefined ? getAdminUsername() : username,
    ip: resolveClientIp(req),
    userAgent: req.headers['user-agent'] || '',
  });
}
