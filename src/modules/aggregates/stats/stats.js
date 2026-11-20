/*
 * 聚合统计口径（S4-10 从 src/aggregates.js 搬移，按 kind 拆为 ≤60 行的内部
 * helper，行为与输出逐字节不变）。aggregateStats 是私有函数，只被门面的
 * serializeAggregate 调用；findAggregateById / aggregateSubscriptionNames /
 * listBookSourceAggregateResources / normalizeAiStrategy 是门面与 normalize/
 * 私有能力，由 src/aggregates.js 以冻结 deps 注入（S4-7 先例）。
 * 本目录只允许 src/aggregates.js 引用。
 */
import { findResourceById, isSubscriptionEnabled } from '../../../db.js';
import { RULE_TYPE_PROXY, legadoRuleLabel, normalizeRuleType } from '../../../legado-rules.js';
import { AGGREGATE_FORMATS } from './formats.js';

function profileStats(aggregate, deps) {
  const config = aggregate.config || {};
  const subscriptions = Array.isArray(config.subscriptions) ? config.subscriptions : [];
  const rules = Array.isArray(config.rules) ? config.rules : [];
  const groups = Array.isArray(config.groups) ? config.groups : [];
  let enabledRules = 0;
  for (const entry of rules) {
    if (entry?.type === 'aggregate') {
      const source = deps.findAggregateById(entry.id);
      if (
        source &&
        source.kind === 'rules' &&
        normalizeRuleType(source.config?.ruleType) === RULE_TYPE_PROXY &&
        source.enabled
      ) {
        enabledRules += 1;
      }
    } else {
      const source = findResourceById(entry?.id);
      if (
        source &&
        source.kind === 'rules' &&
        normalizeRuleType(source.ruleType) === RULE_TYPE_PROXY &&
        source.enabled
      ) {
        enabledRules += 1;
      }
    }
  }
  return {
    subscriptions: subscriptions.length,
    enabledSubscriptions: subscriptions.filter((item) => isSubscriptionEnabled(item?.name)).length,
    rules: rules.length,
    enabledRules,
    groups: groups.length,
    final: config.final || 'DIRECT',
    hasAccessToken: Boolean(aggregate.accessToken),
  };
}

function rulesStats(aggregate) {
  const ruleType = normalizeRuleType(aggregate.config?.ruleType);
  let enabledRules = 0;
  for (const id of aggregate.ruleIds) {
    const resource = findResourceById(id);
    if (
      resource &&
      resource.kind === 'rules' &&
      resource.ruleType === ruleType &&
      resource.enabled
    ) {
      enabledRules += 1;
    }
  }
  const stats = {
    ruleType,
    ruleTypeLabel: legadoRuleLabel(ruleType),
    rules: aggregate.ruleIds.length,
    enabledRules,
  };
  if (ruleType === RULE_TYPE_PROXY) {
    stats.behavior = aggregate.config?.behavior || 'classical';
    stats.format = aggregate.config?.format || 'text';
  }
  return stats;
}

function tvboxStats(aggregate) {
  const sources = Array.isArray(aggregate.config?.sources) ? aggregate.config.sources : [];
  const customResourceIds = Array.isArray(aggregate.config?.customResourceIds)
    ? aggregate.config.customResourceIds
    : [];
  let enabledCustomResources = 0;
  for (const id of customResourceIds) {
    const resource = findResourceById(id);
    if (resource && resource.kind === 'tvbox_json' && resource.enabled) {
      enabledCustomResources += 1;
    }
  }
  return {
    sources: sources.length,
    enabledSources: sources.filter((source) => source && source.enabled !== false).length,
    customResources: customResourceIds.length,
    enabledCustomResources,
  };
}

function bookSourceStats(aggregate, deps) {
  const resources = deps.listBookSourceAggregateResources(aggregate);
  return {
    mode: aggregate.config?.mode === 'all' ? 'all' : 'selected',
    healthFilter: aggregate.config?.healthFilter === 'reachable' ? 'reachable' : 'all',
    resources: resources.length,
    enabledResources: resources.filter((resource) => resource.enabled).length,
  };
}

function aiStats(aggregate, deps) {
  const modelIds = Array.isArray(aggregate.config?.modelIds) ? aggregate.config.modelIds : [];
  let enabledModels = 0;
  let readyModels = 0;
  for (const id of modelIds) {
    const resource = findResourceById(id);
    if (!resource || resource.kind !== 'ai_model') continue;
    if (resource.enabled) {
      enabledModels += 1;
      if (resource.ai?.auth === 'none' || resource.ai?.hasKey) readyModels += 1;
    }
  }
  const strategy = deps.normalizeAiStrategy(aggregate.config?.strategy);
  return {
    models: modelIds.length,
    enabledModels,
    readyModels,
    strategy,
    failover: aggregate.config?.failover !== false,
  };
}

export function aggregateStats(aggregate, deps) {
  if (aggregate.kind === 'profile') {
    return profileStats(aggregate, deps);
  }
  if (aggregate.kind === 'rules') {
    return rulesStats(aggregate);
  }
  if (aggregate.kind === 'tvbox') {
    return tvboxStats(aggregate);
  }
  if (aggregate.kind === 'book_source') {
    return bookSourceStats(aggregate, deps);
  }
  if (aggregate.kind === 'ai') {
    return aiStats(aggregate, deps);
  }
  return {
    formats: AGGREGATE_FORMATS.length,
    subscriptions: deps.aggregateSubscriptionNames(aggregate).length,
  };
}
