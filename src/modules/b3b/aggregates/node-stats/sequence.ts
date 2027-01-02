/*
 * 成员序列标识（4.9.0）：当前启用成员名（配置顺序、去重）+ 删除代次。
 * 只存指纹；成员增删/启停/删除订阅会换序列，改名/到期/密钥/通知配置不会。
 */
import { createHash } from 'node:crypto';
import { normalizeSubscriptionNames } from '../../subscription-id.js';

interface SequenceConfig {
  subscriptions?: unknown;
}

interface SequenceAggregate {
  config?: SequenceConfig | null;
  [key: string]: unknown;
}

type SubscriptionEnabled = ((name: string) => boolean) | null | undefined;

export function enabledMemberNames(
  aggregate: SequenceAggregate | null | undefined,
  isSubscriptionEnabled: SubscriptionEnabled,
): string[] {
  const names = normalizeSubscriptionNames(aggregate?.config?.subscriptions);
  if (typeof isSubscriptionEnabled !== 'function') return names;
  return names.filter((name) => isSubscriptionEnabled(name));
}

/** 删除被引用代理订阅时由订阅服务递增 epoch，使旧序列失效、下一次成功生成换新序列。 */
export function memberSequence(
  aggregate: SequenceAggregate | null | undefined,
  isSubscriptionEnabled: SubscriptionEnabled,
  memberEpoch: unknown = 0,
): string {
  const epoch = Math.max(0, Math.floor(Number(memberEpoch) || 0));
  const payload = JSON.stringify({
    members: enabledMemberNames(aggregate, isSubscriptionEnabled),
    ...(epoch > 0 ? { epoch } : {}),
  });
  return createHash('sha256').update(payload).digest('hex').slice(0, 32);
}
