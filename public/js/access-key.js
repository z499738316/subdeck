/* 访问密钥回显：读取接口可能只返回 hasAccessToken 与掩码，不回传明文。 */

/**
 * 判断实体（订阅 / 资源 / 聚合）是否已保存访问密钥。
 *
 * 兼容两种读取形态：
 * - `hasAccessToken: true` + 掩码（订阅等只返回状态的接口）；
 * - `accessToken: '...'`（既有资源 / 聚合接口直接返回明文）。
 *
 * 注意：`hasAccessToken` 为真时不能因为读不到明文就判定为未启用。
 */
export function hasStoredAccessToken(entity) {
  if (!entity || typeof entity !== 'object') return false;
  if (entity.hasAccessToken === true) return true;
  return Boolean(String(entity.accessToken ?? '').trim());
}

/**
 * 订阅编辑弹窗的访问密钥初始展示状态。
 *
 * 已保存密钥时：开关勾选、输入框可编辑、状态「已启用访问密钥」，
 * placeholder 只显示掩码并提示留空保持；不回显明文。
 */
export function subscriptionAccessKeyView(existing) {
  const saved = hasStoredAccessToken(existing);
  const mask = String(existing?.accessTokenMask ?? '').trim() || '****';
  return {
    saved,
    checked: saved,
    inputDisabled: !saved,
    statusText: saved ? '已启用访问密钥' : '未启用',
    placeholder: saved ? `已保存 ${mask}，留空保持不变` : '6–128 个字符，留空表示不启用',
    showClear: saved,
  };
}

