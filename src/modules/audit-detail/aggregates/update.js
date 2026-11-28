function pushAggregateIdentityChanges(changes, beforeAggregate, afterAggregate, deps) {
  const { pushValue, pushSecret, secretStatus } = deps;
  pushValue(changes, {
    field: 'name',
    label: '名称',
    from: String(beforeAggregate?.name || ''),
    to: String(afterAggregate?.name || ''),
  });
  pushValue(changes, {
    field: 'slug',
    label: '公开路径',
    from: String(beforeAggregate?.slug || ''),
    to: String(afterAggregate?.slug || ''),
  });
  pushValue(changes, {
    field: 'enabled',
    label: '启用状态',
    type: 'bool',
    from: Boolean(beforeAggregate?.enabled),
    to: Boolean(afterAggregate?.enabled),
  });
  pushValue(changes, {
    field: 'collection',
    label: '组合订阅',
    from: String(beforeAggregate?.collection || ''),
    to: String(afterAggregate?.collection || ''),
  });
  pushSecret(changes, {
    field: 'accessToken',
    label: '访问密钥',
    change: secretStatus(beforeAggregate?.accessToken, afterAggregate?.accessToken),
  });
}

function pushRulesChanges(changes, beforeAggregate, afterAggregate, members, deps) {
  const { memberChange, pushValue } = deps;
  memberChange(changes, {
    field: 'ruleIds',
    label: '规则资源成员',
    beforeList: members.before.ruleIds,
    afterList: members.after.ruleIds,
  });
  const beforeConfig = beforeAggregate?.config || {};
  const afterConfig = afterAggregate?.config || {};
  pushValue(changes, {
    field: 'config.behavior',
    label: '规则行为',
    type: 'enum',
    from: String(beforeConfig.behavior || ''),
    to: String(afterConfig.behavior || ''),
  });
  pushValue(changes, {
    field: 'config.format',
    label: '输出格式',
    type: 'enum',
    from: String(beforeConfig.format || ''),
    to: String(afterConfig.format || ''),
  });
}

function pushModelWeightChanges(
  changes,
  beforeAggregate,
  afterAggregate,
  { aggregateModelWeights },
) {
  const beforeWeights = new Map(
    aggregateModelWeights(beforeAggregate).map((model) => [model.id, model]),
  );
  const afterWeights = new Map(
    aggregateModelWeights(afterAggregate).map((model) => [model.id, model]),
  );
  const weightIds = [...beforeWeights.keys()];
  for (const id of afterWeights.keys()) {
    if (!beforeWeights.has(id)) weightIds.push(id);
  }
  for (const id of weightIds) {
    const beforeModel = beforeWeights.get(id);
    const afterModel = afterWeights.get(id);
    if (beforeModel && afterModel && beforeModel.weight === afterModel.weight) continue;
    const entry = {
      field: 'config.modelWeights',
      label: `模型权重 · ${afterModel?.name || beforeModel?.name || `#${id}`}`,
      type: 'number',
    };
    if (beforeModel) entry.from = beforeModel.weight;
    if (afterModel) entry.to = afterModel.weight;
    changes.push(entry);
  }
}

function hasLegacyAiKeys(config) {
  return (
    config &&
    typeof config === 'object' &&
    ['modelIds', 'strategy', 'failover', 'modelWeights'].some((key) => Object.hasOwn(config, key))
  );
}

function pushLegacyAiChanges(changes, beforeAggregate, afterAggregate, members, deps) {
  const { memberChange, pushValue } = deps;
  const beforeConfig = beforeAggregate?.config || {};
  const afterConfig = afterAggregate?.config || {};
  memberChange(changes, {
    field: 'config.modelIds',
    label: 'AI 模型成员（旧配置）',
    beforeList: members.before.modelNames,
    afterList: members.after.modelNames,
  });
  pushValue(changes, {
    field: 'config.strategy',
    label: '切换策略（旧配置）',
    type: 'enum',
    from: String(beforeConfig.strategy || ''),
    to: String(afterConfig.strategy || ''),
  });
  pushValue(changes, {
    field: 'config.failover',
    label: '故障转移（旧配置）',
    type: 'bool',
    from: Boolean(beforeConfig.failover),
    to: Boolean(afterConfig.failover),
  });
  pushModelWeightChanges(changes, beforeAggregate, afterAggregate, deps);
}

function pushAiAggregateChanges(changes, beforeAggregate, afterAggregate, members, deps) {
  const { memberChange, pushValue, aiAggregateModeLabel } = deps;
  const beforeConfig = beforeAggregate?.config || {};
  const afterConfig = afterAggregate?.config || {};
  pushValue(changes, {
    field: 'config.mode',
    label: '聚合模式',
    type: 'enum',
    from: aiAggregateModeLabel(beforeConfig.mode),
    to: aiAggregateModeLabel(afterConfig.mode),
  });
  memberChange(changes, {
    field: 'config.targets',
    label: 'AI 目标',
    beforeList: members.before.aiTargets,
    afterList: members.after.aiTargets,
  });
  // scene 已从 AI 聚合配置移除：旧值只兼容读取，不再作为审计字段输出。
  // 旧键只在旧配置确实存在时输出，迁移后的新聚合不产生噪音。
  if (hasLegacyAiKeys(beforeConfig) || hasLegacyAiKeys(afterConfig)) {
    pushLegacyAiChanges(changes, beforeAggregate, afterAggregate, members, deps);
  }
}

function pushBookSourceChanges(changes, beforeAggregate, afterAggregate, members, deps) {
  const { memberChange, pushValue } = deps;
  memberChange(changes, {
    field: 'config.resourceIds',
    label: '书源成员',
    beforeList: members.before.bookNames,
    afterList: members.after.bookNames,
  });
  const beforeConfig = beforeAggregate?.config || {};
  const afterConfig = afterAggregate?.config || {};
  pushValue(changes, {
    field: 'config.mode',
    label: '成员模式',
    type: 'enum',
    from: beforeConfig.mode === 'selected' ? 'selected' : 'all',
    to: afterConfig.mode === 'selected' ? 'selected' : 'all',
  });
  pushValue(changes, {
    field: 'config.healthFilter',
    label: '健康过滤',
    type: 'enum',
    from: beforeConfig.healthFilter === 'reachable' ? 'reachable' : 'all',
    to: afterConfig.healthFilter === 'reachable' ? 'reachable' : 'all',
  });
}

function pushTvboxChanges(changes, members, { memberChange }) {
  memberChange(changes, {
    field: 'config.sources',
    label: 'TVBox 源',
    beforeList: members.before.tvSources,
    afterList: members.after.tvSources,
  });
  memberChange(changes, {
    field: 'config.customResourceIds',
    label: '自定义 TVBox 源',
    beforeList: members.before.tvCustom,
    afterList: members.after.tvCustom,
  });
}

function pushAggregateKindChanges(changes, kind, beforeAggregate, afterAggregate, members, deps) {
  const { memberChange } = deps;
  if (kind === 'substore') {
    memberChange(changes, {
      field: 'config.subscriptions',
      label: '代理订阅成员',
      beforeList: members.before.subscriptions,
      afterList: members.after.subscriptions,
    });
  } else if (kind === 'rules') {
    pushRulesChanges(changes, beforeAggregate, afterAggregate, members, deps);
  } else if (kind === 'ai') {
    pushAiAggregateChanges(changes, beforeAggregate, afterAggregate, members, deps);
  } else if (kind === 'book_source') {
    pushBookSourceChanges(changes, beforeAggregate, afterAggregate, members, deps);
  } else if (kind === 'tvbox') {
    pushTvboxChanges(changes, members, deps);
  }
}

function pushSubstoreOptions(changes, beforeAggregate, afterAggregate, { pushValue }) {
  const beforeOptions = beforeAggregate?.options || {};
  const afterOptions = afterAggregate?.options || {};
  for (const [key, label, type] of [
    ['mixedPort', '混合端口', 'number'],
    ['allowLan', '允许局域网', 'bool'],
    ['ipv6', 'IPv6', 'bool'],
    ['dns', 'DNS 模式', 'enum'],
  ]) {
    pushValue(changes, {
      field: `options.${key}`,
      label,
      type,
      from: beforeOptions[key],
      to: afterOptions[key],
    });
  }
}

export function aggregateUpdateAudit(beforeAggregate, afterAggregate, deps) {
  const { buildAuditDetail } = deps;
  const members = {
    before: deps.membersFor(beforeAggregate),
    after: deps.membersFor(afterAggregate),
  };
  const changes = [];
  pushAggregateIdentityChanges(changes, beforeAggregate, afterAggregate, deps);
  const kind = String(afterAggregate?.kind || '');
  pushAggregateKindChanges(changes, kind, beforeAggregate, afterAggregate, members, deps);
  if (kind === 'substore') {
    pushSubstoreOptions(changes, beforeAggregate, afterAggregate, deps);
  }
  return buildAuditDetail({
    changes,
    extra: { kind, enabled: Boolean(afterAggregate?.enabled) },
  });
}
