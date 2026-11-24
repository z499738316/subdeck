// 聚合序列化与统计（S6-6b-1 自 src/aggregates.js 搬入；deps 注入形状不变）。
import { getTvboxCacheInfo } from '../../../tvbox-aggregates.js';
import { listBookSourceAggregateResources } from './book-source-content.js';
import { aggregatePublicPath } from './formats.js';
import { findAggregateById } from './queries.js';
import { aggregateSubscriptionNames } from './rows.js';
import { aggregateStats, normalizeAiStrategy } from './shared-deps.js';

const STATS_DEPS = Object.freeze({
  findAggregateById,
  aggregateSubscriptionNames,
  listBookSourceAggregateResources,
  normalizeAiStrategy,
});

export function serializeAggregate(aggregate) {
  const { cachedContent, ...rest } = aggregate;
  const stats = aggregateStats(aggregate, STATS_DEPS);
  return {
    ...rest,
    subscriptions: aggregateSubscriptionNames(aggregate),
    publicPath: aggregatePublicPath(aggregate),
    stats,
    ruleCount: aggregate.ruleIds.length,
    cachedBytes: cachedContent ? Buffer.byteLength(cachedContent, 'utf8') : 0,
    ...(aggregate.kind === 'tvbox' ? { cache: getTvboxCacheInfo(aggregate.id) } : {}),
  };
}
