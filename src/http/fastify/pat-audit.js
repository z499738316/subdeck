/*
 * PAT 审计（4.7.0）：
 * - 拒绝审计 action 固定 pat.write_denied，只记 method/去 query path/reason/result，
 *   不记请求体、Cookie、Authorization、令牌值或哈希；
 * - 拒绝审计按「令牌 + 方法 + 去 query 路径 + 原因」60 秒窗口节流，只保留首条，
 *   避免被泄露令牌刷爆 audit_logs（S-06）；窗口内仍照常返回 403；
 * - 业务审计统一补充 via=pat、tokenId、tokenName，操作者仍是管理员账号；
 * - 审计写入失败不阻塞认证/业务响应。
 */
import { resolveClientIp } from '../../infra/client-ip.js';
import { sanitizeText } from './text.js';

const DENIED_AUDIT_WINDOW_MS = 60_000;
const DENIED_AUDIT_MAX_KEYS = 2_048;

/** 进程内节流状态：key = tokenId|method|去 query path|reason，value = 最近写入时刻。 */
const deniedAuditSeen = new Map();

export const PAT_DENIED_AUDIT_WINDOW_MS = DENIED_AUDIT_WINDOW_MS;

/** 测试隔离用：清空进程内节流状态；产品代码不应调用。 */
export function resetPatDeniedAuditThrottle() {
  deniedAuditSeen.clear();
}

/** 业务写审计统一归属：仅 PAT 请求追加来源字段，Cookie 路径输出不变。 */
export function withPatMeta(request, detail = {}) {
  const auth = request?.auth;
  if (!auth || auth.kind !== 'pat') return detail;
  return { ...detail, via: 'pat', tokenId: auth.tokenId, tokenName: auth.tokenName };
}

function requestPathOf(request) {
  const url = typeof request?.raw?.url === 'string' ? request.raw.url : '';
  const query = url.indexOf('?');
  return sanitizeText(query === -1 ? url : url.slice(0, query), 128);
}

function clockValue(now) {
  if (typeof now === 'function') return Number(now());
  const value = Number(now);
  return Number.isFinite(value) ? value : Date.now();
}

function shouldWriteDenied(request, reason, now) {
  const key = [
    request?.auth?.tokenId ?? '',
    sanitizeText(String(request?.method || '').toUpperCase(), 16),
    requestPathOf(request),
    sanitizeText(String(reason || ''), 32),
  ].join('|');
  const last = deniedAuditSeen.get(key);
  if (last !== undefined && now - last < DENIED_AUDIT_WINDOW_MS) return false;
  deniedAuditSeen.set(key, now);
  if (deniedAuditSeen.size > DENIED_AUDIT_MAX_KEYS) {
    for (const [entryKey, at] of deniedAuditSeen) {
      if (now - at >= DENIED_AUDIT_WINDOW_MS) deniedAuditSeen.delete(entryKey);
    }
    if (deniedAuditSeen.size > DENIED_AUDIT_MAX_KEYS) deniedAuditSeen.clear();
  }
  return true;
}

export function writePatDenied({ auditWriter, getAdminUsername, request, reason, now = Date.now }) {
  if (!auditWriter || typeof auditWriter.write !== 'function') return;
  if (!shouldWriteDenied(request, reason, clockValue(now))) return;
  try {
    auditWriter.write({
      action: 'pat.write_denied',
      targetType: 'pat_token',
      targetId: request.auth?.tokenId ?? null,
      targetName: request.auth?.tokenName || '',
      detail: {
        method: sanitizeText(String(request.method || '').toUpperCase(), 16),
        path: requestPathOf(request),
        result: 'denied',
        reason,
      },
      username: typeof getAdminUsername === 'function' ? getAdminUsername() : '',
      ip: resolveClientIp(request.raw),
      requestId: request.id || '',
    });
  } catch {
    /* 审计失败不影响认证与业务响应。 */
  }
}
