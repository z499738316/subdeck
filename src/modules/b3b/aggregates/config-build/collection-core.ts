/*
 * 聚合内部组合订阅解析（纯实现）：deps 提供
 * aggregateSubscriptionNames / isSubscriptionEnabled / ensureAggregateCollection /
 * aggregateCollectionName。旧 wrapper（./collection.js）注入旧 db/substore 实现。
 */
import { HttpError } from '../../../../infra/errors.js';

interface AggregateCollectionInput {
  id?: unknown;
  name?: unknown;
  collection?: string;
}

interface AggregateCollectionDeps {
  aggregateSubscriptionNames(aggregate: AggregateCollectionInput): string[];
  isSubscriptionEnabled(name: string): boolean;
  ensureAggregateCollection(
    name: string,
    subscriptions: string[],
    options: { displayName?: unknown },
  ): Promise<unknown>;
  aggregateCollectionName(aggregateId: unknown): string;
}

/** 全停用错误来源标记：公开快照兜底按来源区分，不只看 503 状态码。 */
export const ALL_MEMBERS_DISABLED_CODE = 'aggregate_members_all_disabled';

export async function resolveAggregateCollectionWithDeps(
  aggregate: AggregateCollectionInput,
  deps: AggregateCollectionDeps,
): Promise<string> {
  const all = deps.aggregateSubscriptionNames(aggregate);
  const subscriptions = all.filter((name) => deps.isSubscriptionEnabled(name));
  if (subscriptions.length) {
    const name = deps.aggregateCollectionName(aggregate.id);
    await deps.ensureAggregateCollection(name, subscriptions, {
      displayName: aggregate.name || '',
    });
    return name;
  }
  if (all.length) {
    throw new HttpError(503, `订阅聚合「${aggregate.name}」中的代理订阅均已停用`, {
      code: ALL_MEMBERS_DISABLED_CODE,
    });
  }
  if (aggregate.collection) return aggregate.collection;
  throw new HttpError(400, '请至少选择一个代理订阅');
}
