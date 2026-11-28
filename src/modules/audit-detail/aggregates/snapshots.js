import { aiAggregateModeLabel } from './members.js';

function hasLegacyAiKeys(config) {
  return (
    config &&
    typeof config === 'object' &&
    ['modelIds', 'strategy', 'failover', 'modelWeights'].some((key) => Object.hasOwn(config, key))
  );
}

function pushAiLegacySnapshot(changes, aggregate, config, side, { aggregateModelWeights }) {
  changes.push({
    field: 'config.strategy',
    label: '切换策略（旧配置）',
    type: 'enum',
    [side]: String(config.strategy || ''),
  });
  changes.push({
    field: 'config.failover',
    label: '故障转移（旧配置）',
    type: 'bool',
    [side]: Boolean(config.failover),
  });
  for (const model of aggregateModelWeights(aggregate)) {
    changes.push({
      field: 'config.modelWeights',
      label: `模型权重（旧配置） · ${model.name}`,
      type: 'number',
      [side]: model.weight,
    });
  }
}

function pushAiAggregateSnapshot(changes, aggregate, config, side, { aggregateModelWeights }) {
  changes.push({
    field: 'config.mode',
    label: '聚合模式',
    type: 'enum',
    [side]: aiAggregateModeLabel(config.mode),
  });
  // scene 已从 AI 聚合配置移除：快照不输出默认筛选。
  // 旧键只在旧配置确实存在时输出；新聚合快照不出现旧字段。
  if (hasLegacyAiKeys(config)) {
    pushAiLegacySnapshot(changes, aggregate, config, side, { aggregateModelWeights });
  }
}

export function createAggregateConfigSnapshots(deps) {
  function pushAggregateConfigSnapshot(changes, aggregate, side) {
    const kind = String(aggregate?.kind || '');
    const config =
      aggregate?.config && typeof aggregate.config === 'object' ? aggregate.config : {};
    if (kind === 'rules') {
      changes.push({
        field: 'config.ruleType',
        label: '规则子类型',
        type: 'enum',
        [side]: String(config.ruleType || 'proxy'),
      });
      changes.push({
        field: 'config.behavior',
        label: '规则行为',
        type: 'enum',
        [side]: String(config.behavior || 'classical'),
      });
      changes.push({
        field: 'config.format',
        label: '输出格式',
        type: 'enum',
        [side]: String(config.format || 'text'),
      });
    } else if (kind === 'ai') {
      pushAiAggregateSnapshot(changes, aggregate, config, side, deps);
    } else if (kind === 'book_source') {
      changes.push({
        field: 'config.mode',
        label: '成员模式',
        type: 'enum',
        [side]: config.mode === 'selected' ? 'selected' : 'all',
      });
      changes.push({
        field: 'config.healthFilter',
        label: '健康过滤',
        type: 'enum',
        [side]: config.healthFilter === 'reachable' ? 'reachable' : 'all',
      });
    }
  }

  return { pushAggregateConfigSnapshot };
}

export function createAggregateOptionsSnapshot() {
  function pushAggregateOptions(changes, aggregate, side) {
    const options =
      aggregate?.options && typeof aggregate.options === 'object' ? aggregate.options : null;
    if (!options) return;
    const fields = [
      ['mixedPort', '混合端口', 'number'],
      ['allowLan', '允许局域网', 'bool'],
      ['ipv6', 'IPv6', 'bool'],
      ['dns', 'DNS 模式', 'enum'],
    ];
    for (const [key, label, type] of fields) {
      if (options[key] === undefined) continue;
      changes.push({
        field: `options.${key}`,
        label,
        type,
        [side]: options[key],
      });
    }
  }
  return { pushAggregateOptions };
}
