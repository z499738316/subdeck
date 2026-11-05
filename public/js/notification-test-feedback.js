/*
 * 通知渠道测试失败文案。
 * 草稿测试与已保存渠道测试共用，避免两处分支漂移。
 */

export const SIGNATURE_VERIFY_HINT =
  '接收方可能校验签名失败，请核对密钥、签名串与时间戳。';
export const AUTH_VERIFY_HINT = '接收方可能鉴权失败，请核对鉴权头或接收方配置。';

const AUTH_STATUSES = new Set([401, 403]);

/**
 * 401/403 的 Webhook 测试失败时追加排查建议。
 * 未启用签名密钥时只提示接收方鉴权失败，不声称存在签名。
 * 其他类型、其他状态码保持原失败文案不变。
 */
export function formatTestFailureMessage(result, { type = '', hasSigningSecret = false } = {}) {
  const message = String(result?.message || '测试失败');
  if (!result || result.ok || type !== 'webhook') return message;
  if (!AUTH_STATUSES.has(Number(result.status))) return message;
  return `${message} ${hasSigningSecret ? SIGNATURE_VERIFY_HINT : AUTH_VERIFY_HINT}`;
}
