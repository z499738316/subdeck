/*
 * 订阅不可变 ID（01 §7.2、06 裁决 2）：
 * - 由 Sub-Store 引擎名称确定性派生，不新增表/列、不持久化；
 * - 固定前缀 `sub_` + sha256(name) base64url（43 字符），URL 安全；
 * - 保留字 overview/preview 永不会被派生（前缀隔离），静态路由优先；
 * - 解析 ID 时必须遍历引擎名称（服务端请求内解析），未知 404。
 */
import { createHash } from 'node:crypto';

export const SUBSCRIPTION_ID_PREFIX = 'sub_';
const DIGEST_LENGTH = 43;
export const SUBSCRIPTION_ID_PATTERN = new RegExp(
  `^${SUBSCRIPTION_ID_PREFIX}[A-Za-z0-9_-]{${DIGEST_LENGTH}}$`,
);

/** 同一名称永远同一 ID；名称原始 UTF-8 字节参与哈希。 */
export function subscriptionIdForName(name: unknown): string {
  const digest = createHash('sha256')
    .update(String(name ?? ''), 'utf8')
    .digest('base64url');
  return `${SUBSCRIPTION_ID_PREFIX}${digest}`;
}

/** 在给定名称集合中按 ID 反解名称；未知/非法 ID 返回 null。 */
export function resolveSubscriptionName(id: unknown, names: Iterable<string>): string | null {
  const text = String(id ?? '');
  if (!SUBSCRIPTION_ID_PATTERN.test(text)) return null;
  for (const name of names) {
    if (subscriptionIdForName(name) === text) return name;
  }
  return null;
}
