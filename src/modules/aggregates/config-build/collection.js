/*
 * 聚合内部组合订阅解析（S4-10 从 src/aggregates.js 搬移）。
 * aggregateSubscriptionNames 是门面能力，由 src/aggregates.js 以冻结 deps 注入
 * （S4-7 先例）；本目录不反向引用门面。
 */
import { isSubscriptionEnabled } from '../../../db.js';
import { aggregateCollectionName, ensureAggregateCollection } from '../../../substore.js';
import { HttpError } from '../../../errors.js';

/** 全停用错误来源标记：公开快照兜底按来源区分，不只看 503 状态码。 */
export const ALL_MEMBERS_DISABLED_CODE = 'aggregate_members_all_disabled';

export async function resolveAggregateCollection(aggregate, deps) {
  const all = deps.aggregateSubscriptionNames(aggregate);
  const subscriptions = all.filter(isSubscriptionEnabled);
  if (subscriptions.length) {
    const name = aggregateCollectionName(aggregate.id);
    await ensureAggregateCollection(name, subscriptions, { displayName: aggregate.name || '' });
    return name;
  }
  if (all.length) {
    // 来源标记：公开快照兜底必须按来源区分「用户主动全部停用」与「引擎未启动」
    // 两种 503，不能只看状态码。
    throw new HttpError(503, `订阅聚合「${aggregate.name}」中的代理订阅均已停用`, {
      code: ALL_MEMBERS_DISABLED_CODE,
    });
  }
  if (aggregate.collection) return aggregate.collection;
  throw new HttpError(400, '请至少选择一个代理订阅');
}
