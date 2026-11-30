/*
 * 聚合有效期纯函数（2.6.6 功能批）。
 *
 * 口径（01 §3.4.1 / R1 / R9）：
 * - expiresAt 为 null/undefined/空串 = 永久；
 * - 任何非 null 但无法解析的值（NaN、空串、非法 ISO、数组/对象/数字）一律按已到期，
 *   绝不能当成永久（fail-closed）；
 * - 比较使用调用方传入的服务端有效时间，不信任客户端 now。
 *
 * shared 层不得 IO；写库前的输入归一也放在这里，保证普通聚合与 MCP 聚合同一实现。
 */

const EXPIRY_INPUT_MAX_LENGTH = 64;

/** 把保存入参归一成可存 ISO 字符串；永久返回 null。返回 { value, error }。 */
export function normalizeExpiryInput(value) {
  if (value === undefined || value === null || value === '') {
    return { value: null, error: '' };
  }
  if (typeof value !== 'string') {
    return { value: null, error: '有效期格式不正确' };
  }
  const text = value.trim();
  if (!text) return { value: null, error: '' };
  if (text.length > EXPIRY_INPUT_MAX_LENGTH) {
    return { value: null, error: '有效期格式不正确' };
  }
  const time = Date.parse(text);
  if (!Number.isFinite(time)) return { value: null, error: '有效期格式不正确' };
  return { value: new Date(time).toISOString(), error: '' };
}

/** 已到期判定；非法值 fail-closed。 */
export function isAggregateExpired(expiresAt, now = Date.now()) {
  if (expiresAt === null || expiresAt === undefined || expiresAt === '') return false;
  if (typeof expiresAt !== 'string') return true;
  const text = expiresAt.trim();
  if (!text) return false;
  if (text.length > EXPIRY_INPUT_MAX_LENGTH) return true;
  const time = Date.parse(text);
  if (!Number.isFinite(time)) return true;
  return time <= Number(now);
}

/** 供审计/日志使用的脱敏到期值；非法值不回显原文。 */
export function expiryAuditValue(expiresAt) {
  if (expiresAt === null || expiresAt === undefined || expiresAt === '') return null;
  if (typeof expiresAt !== 'string') return 'invalid';
  const time = Date.parse(expiresAt.trim());
  return Number.isFinite(time) ? new Date(time).toISOString() : 'invalid';
}
