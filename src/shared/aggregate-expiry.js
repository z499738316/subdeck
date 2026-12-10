/*
 * 聚合有效期纯函数（2.6.6 功能批）。
 *
 * 口径（01 §3.4.1 / R1 / R9）：
 * - 读取侧：只有 null/undefined 表示永久；空串、纯空白、超长、非法 ISO、非字符串
 *   一律按已到期，绝不能当成永久（fail-closed）；
 * - 保存入参侧：空串/纯空白经 normalizeExpiryInput 归一为 null（管理员清空字段=永久），
 *   与读取侧的 fail-closed 不矛盾：入参归一决定「将来存什么」，读取判定保护「库里已有值」；
 * - 比较使用调用方传入的服务端有效时间，不信任客户端 now。
 *
 * shared 层不得 IO；写库前的输入归一也放在这里，保证普通聚合与 MCP 聚合同一实现。
 */

const EXPIRY_INPUT_MAX_LENGTH = 64;

/**
 * 把保存入参归一成可存 ISO 字符串；永久返回 null。返回 { value, error }。
 * 注意：空串/纯空白在这里表示「管理员清空字段 = 永久」，只用于写入；
 * 读取侧 isAggregateExpired 对空串按已到期（fail-closed），两者刻意不同。
 * @param {unknown} value
 * @returns {{ value: string | null, error: string }}
 */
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

/**
 * 已到期判定；只有 null/undefined 表示永久，其余非法值一律 fail-closed。
 * @param {unknown} expiresAt
 * @param {number} [now]
 * @returns {boolean}
 */
export function isAggregateExpired(expiresAt, now = Date.now()) {
  if (expiresAt === null || expiresAt === undefined) return false;
  if (typeof expiresAt !== 'string') return true;
  const text = expiresAt.trim();
  if (!text) return true;
  if (text.length > EXPIRY_INPUT_MAX_LENGTH) return true;
  const time = Date.parse(text);
  if (!Number.isFinite(time)) return true;
  return time <= Number(now);
}

/**
 * 供审计/日志使用的脱敏到期值；非法值不回显原文。
 * @param {unknown} expiresAt
 * @returns {string | null}
 */
export function expiryAuditValue(expiresAt) {
  if (expiresAt === null || expiresAt === undefined) return null;
  if (typeof expiresAt !== 'string') return 'invalid';
  const text = expiresAt.trim();
  if (!text) return 'invalid';
  const time = Date.parse(text);
  return Number.isFinite(time) ? new Date(time).toISOString() : 'invalid';
}
