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

/**
 * 统一成员名称解析（字符串 / 旧对象 {name} / profile {name,interval}）：
 * - 字符串 trim；普通对象只读自有 name 且必须是字符串；
 * - 缺 name/空白/数组/非字符串对象一律忽略；
 * - 任何路径不得把对象强转为 `[object Object]`。
 */
export function subscriptionMemberName(raw: unknown): string {
  if (typeof raw === 'string') return raw.trim();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return '';
  const record = raw as Record<string, unknown>;
  if (!Object.hasOwn(record, 'name')) return '';
  const name = record.name;
  return typeof name === 'string' ? name.trim() : '';
}

/** 读取并规范化订阅名称列表：trim、忽略无效项、首次出现顺序去重。 */
export function normalizeSubscriptionNames(raw: unknown): string[] {
  const names: string[] = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    const name = subscriptionMemberName(item);
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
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
