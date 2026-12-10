/*
 * 成员序列标识（4.9.0）：当前启用成员名（配置顺序、去重）+ collection。
 * 只存指纹；成员增删/启停/collection 变化会换序列，改名/到期/密钥/通知配置不会。
 */
import { createHash } from 'node:crypto';

interface SequenceConfig {
  subscriptions?: unknown;
}

interface SequenceAggregate {
  collection?: unknown;
  config?: SequenceConfig | null;
  [key: string]: unknown;
}

type SubscriptionEnabled = ((name: string) => boolean) | null | undefined;

export function enabledMemberNames(
  aggregate: SequenceAggregate | null | undefined,
  isSubscriptionEnabled: SubscriptionEnabled,
): string[] {
  const raw = Array.isArray(aggregate?.config?.subscriptions) ? aggregate.config.subscriptions : [];
  const names: string[] = [];
  for (const item of raw) {
    const name = String(item && typeof item === 'object' ? (item.name ?? '') : (item ?? '')).trim();
    if (!name || names.includes(name)) continue;
    if (typeof isSubscriptionEnabled === 'function' && !isSubscriptionEnabled(name)) continue;
    names.push(name);
  }
  return names;
}

/** 删除被引用代理订阅时由订阅服务递增 epoch，使旧序列失效、下一次成功生成换新序列。 */
export function memberSequence(
  aggregate: SequenceAggregate | null | undefined,
  isSubscriptionEnabled: SubscriptionEnabled,
  memberEpoch: unknown = 0,
): string {
  const epoch = Math.max(0, Math.floor(Number(memberEpoch) || 0));
  const payload = JSON.stringify({
    collection: String(aggregate?.collection || ''),
    members: enabledMemberNames(aggregate, isSubscriptionEnabled),
    ...(epoch > 0 ? { epoch } : {}),
  });
  return createHash('sha256').update(payload).digest('hex').slice(0, 32);
}
