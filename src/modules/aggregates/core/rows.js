// 数据行 → 聚合对象映射（S6-6b-1 自 src/aggregates.js 搬入；静态 re-export 形状不变）。
import {
  AGGREGATE_KINDS,
  DEFAULT_AGGREGATE_OPTIONS,
  mapRowToAggregate,
  normalizeAiModelWeights,
  normalizeAiStrategy,
} from './shared-deps.js';

const ROW_DEPS = Object.freeze({
  AGGREGATE_KINDS,
  DEFAULT_AGGREGATE_OPTIONS,
  normalizeAiStrategy,
  normalizeAiModelWeights,
});

export function rowToAggregate(row) {
  return mapRowToAggregate(row, ROW_DEPS);
}

/**
 * 订阅聚合直接引用资源配置中的订阅名称。
 * 旧版聚合只保存 collection，读取时可由调用方补充成员，保持旧数据可用。
 */
export function aggregateSubscriptionNames(aggregate) {
  const raw = aggregate?.config?.subscriptions;
  if (!Array.isArray(raw)) return [];
  const names = [];
  for (const item of raw) {
    const name =
      item && typeof item === 'object' ? String(item.name ?? '').trim() : String(item ?? '').trim();
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}
