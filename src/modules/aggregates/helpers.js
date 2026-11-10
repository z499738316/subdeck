import { aggregateSubscriptionNames } from '../../aggregates.js';
import { isSubStoreConfigured, listCollectionSummaries } from '../../substore.js';

/*
 * legacy substore 聚合的只读补充：旧数据只有 collection 名称，列表/详情响应
 * 需要补出实际成员订阅。Sub-Store 未配置、查询失败或成员为空时回退原对象，
 * 不抛错、不写库。
 */
export async function enrichLegacyAggregateSubscriptions(aggregates) {
  const legacy = aggregates.filter(
    (item) =>
      item.kind === 'substore' &&
      !aggregateSubscriptionNames(item).length &&
      Boolean(item.collection),
  );
  if (!legacy.length || !isSubStoreConfigured()) return aggregates;

  let collections;
  try {
    collections = await listCollectionSummaries();
  } catch {
    // 引擎暂时不可用时保持旧数据原样，公开链接仍按原组合订阅读取。
    return aggregates;
  }
  const byName = new Map(collections.map((item) => [item.name, item]));
  return aggregates.map((item) => {
    if (item.kind !== 'substore' || aggregateSubscriptionNames(item).length || !item.collection) {
      return item;
    }
    const collection = byName.get(item.collection);
    const members = Array.isArray(collection?.subscriptions)
      ? collection.subscriptions.map(String).filter(Boolean)
      : [];
    if (!members.length) return item;
    return { ...item, config: { ...item.config, subscriptions: members } };
  });
}
