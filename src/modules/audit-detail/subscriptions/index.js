function subscriptionState(item, { maskHostList }) {
  const source = item && typeof item === 'object' ? item : {};
  const url = String(source.url || '');
  const sourceType =
    source.source === 'local'
      ? 'local'
      : source.source === 'remote'
        ? 'remote'
        : url
          ? 'remote'
          : 'local';
  return {
    name: String(source.name || ''),
    displayName: String(source.displayName ?? source['display-name'] ?? ''),
    remark: String(source.remark || ''),
    source: sourceType,
    url,
    sourceHost: maskHostList(url),
    ua: String(source.ua || ''),
    subUserinfo: String(source.subUserinfo || ''),
    noCache: Boolean(source.noCache),
    noFlow: Boolean(source.noFlow),
    mergeSources: ['localFirst', 'remoteFirst'].includes(source.mergeSources)
      ? source.mergeSources
      : '',
    tag: Array.isArray(source.tag) ? source.tag.map((tag) => String(tag)) : [],
    processCount: Array.isArray(source.process) ? source.process.length : 0,
    contentBytes: Buffer.byteLength(String(source.content || ''), 'utf8'),
  };
}

function pushSubscriptionSourceChanges(changes, before, after, deps) {
  const { pushValue, pushSecret, secretStatus } = deps;
  pushValue(changes, {
    field: 'source',
    label: '来源类型',
    type: 'enum',
    from: before.source,
    to: after.source,
  });
  if (before.url !== after.url) {
    if (before.sourceHost && after.sourceHost && before.sourceHost === after.sourceHost) {
      pushSecret(changes, { field: 'sourceHost', label: '来源主机', change: 'updated' });
    } else {
      changes.push({
        field: 'sourceHost',
        label: '来源主机',
        type: 'url',
        from: before.sourceHost,
        to: after.sourceHost,
      });
    }
  }
  pushSecret(changes, {
    field: 'ua',
    label: 'User-Agent',
    change: secretStatus(before.ua, after.ua),
  });
  pushSecret(changes, {
    field: 'subUserinfo',
    label: '订阅用户信息',
    change: secretStatus(before.subUserinfo, after.subUserinfo),
  });
}

function pushSubscriptionOptionChanges(changes, before, after, deps) {
  const { pushValue, listChange } = deps;
  pushValue(changes, {
    field: 'noCache',
    label: '禁用缓存',
    type: 'bool',
    from: before.noCache,
    to: after.noCache,
  });
  pushValue(changes, {
    field: 'noFlow',
    label: '流量信息',
    type: 'bool',
    from: before.noFlow,
    to: after.noFlow,
  });
  pushValue(changes, {
    field: 'mergeSources',
    label: '合并来源',
    type: 'enum',
    from: before.mergeSources,
    to: after.mergeSources,
  });
  listChange(changes, {
    field: 'tag',
    label: '标签',
    before: before.tag,
    after: after.tag,
  });
  pushValue(changes, {
    field: 'process',
    label: '处理链',
    type: 'number',
    from: before.processCount,
    to: after.processCount,
  });
}

function subscriptionCreateAudit(subscription, options, deps) {
  const { enabled = true, hasAccessToken = false } = options;
  const { buildAuditDetail, pushSecret } = deps;
  const state = subscriptionState(subscription, deps);
  const changes = [];
  changes.push({ field: 'name', label: '名称', type: 'text', to: state.name });
  changes.push({ field: 'displayName', label: '显示名称', type: 'text', to: state.displayName });
  changes.push({ field: 'source', label: '来源类型', type: 'enum', to: state.source });
  if (state.sourceHost) {
    changes.push({ field: 'sourceHost', label: '来源主机', type: 'url', to: state.sourceHost });
  }
  changes.push({ field: 'enabled', label: '启用状态', type: 'bool', to: Boolean(enabled) });
  if (state.tag.length) {
    changes.push({ field: 'tag', label: '标签', type: 'list', to: state.tag.slice(0, 10) });
  }
  if (state.processCount) {
    changes.push({ field: 'process', label: '处理链', type: 'number', to: state.processCount });
  }
  if (hasAccessToken) {
    pushSecret(changes, { field: 'accessToken', label: '访问密钥', change: 'set' });
  }
  return buildAuditDetail({
    snapshot: true,
    changes,
    content: { bytes: state.contentBytes },
  });
}

function subscriptionUpdateAudit(beforeSubscription, afterSubscription, options, deps) {
  const { accessTokenChange = '', accessTokenRequested = false } = options;
  const { buildAuditDetail, pushValue, pushLength, pushSecret } = deps;
  const before = subscriptionState(beforeSubscription, deps);
  const after = subscriptionState(afterSubscription, deps);
  const changes = [];
  pushValue(changes, { field: 'name', label: '名称', from: before.name, to: after.name });
  pushValue(changes, {
    field: 'displayName',
    label: '显示名称',
    from: before.displayName,
    to: after.displayName,
  });
  pushLength(changes, {
    field: 'remark',
    label: '备注',
    from: before.remark.length,
    to: after.remark.length,
  });
  pushSubscriptionSourceChanges(changes, before, after, deps);
  pushSubscriptionOptionChanges(changes, before, after, deps);
  pushSecret(changes, { field: 'accessToken', label: '访问密钥', change: accessTokenChange });
  const bytesDelta = after.contentBytes - before.contentBytes;
  const content = bytesDelta !== 0 ? { bytes: after.contentBytes, bytesDelta } : null;
  return buildAuditDetail({
    changes,
    content,
    extra: {
      renamed: Boolean(before.name && after.name && before.name !== after.name),
      accessTokenChanged: Boolean(accessTokenRequested),
    },
  });
}

function subscriptionToggleAudit(name, beforeEnabled, afterEnabled, deps) {
  const { buildAuditDetail, pushValue } = deps;
  const changes = [];
  pushValue(changes, {
    field: 'enabled',
    label: '启用状态',
    type: 'bool',
    from: Boolean(beforeEnabled),
    to: Boolean(afterEnabled),
  });
  return buildAuditDetail({ changes });
}

function subscriptionDeleteAudit(subscription, options, deps) {
  const { enabled = true, hasAccessToken = false, clearedAggregates = 0 } = options;
  const { buildAuditDetail, pushSecret } = deps;
  // 删除联动清空的聚合计数：非有限/负数一律归零，保证字段始终以非负整数落库。
  const clearedCount = Math.max(0, Math.trunc(Number(clearedAggregates) || 0));
  const state = subscriptionState(subscription, deps);
  const changes = [];
  changes.push({ field: 'name', label: '名称', type: 'text', from: state.name });
  changes.push({ field: 'source', label: '来源类型', type: 'enum', from: state.source });
  if (state.sourceHost) {
    changes.push({ field: 'sourceHost', label: '来源主机', type: 'url', from: state.sourceHost });
  }
  changes.push({ field: 'enabled', label: '启用状态', type: 'bool', from: Boolean(enabled) });
  if (state.tag.length) {
    changes.push({ field: 'tag', label: '标签', type: 'list', from: state.tag.slice(0, 10) });
  }
  if (hasAccessToken) {
    pushSecret(changes, { field: 'accessToken', label: '访问密钥', change: 'set' });
  }
  return buildAuditDetail({
    snapshot: true,
    changes,
    content: { bytes: state.contentBytes },
    extra: { clearedAggregates: clearedCount },
  });
}

export function createSubscriptionAudit(deps) {
  return {
    subscriptionCreateAudit: (subscription, { enabled = true, hasAccessToken = false } = {}) =>
      subscriptionCreateAudit(subscription, { enabled, hasAccessToken }, deps),
    subscriptionUpdateAudit: (
      before,
      after,
      { accessTokenChange = '', accessTokenRequested = false } = {},
    ) => subscriptionUpdateAudit(before, after, { accessTokenChange, accessTokenRequested }, deps),
    subscriptionToggleAudit: (name, before, after) =>
      subscriptionToggleAudit(name, before, after, deps),
    subscriptionDeleteAudit: (
      subscription,
      { enabled = true, hasAccessToken = false, clearedAggregates = 0 } = {},
    ) =>
      subscriptionDeleteAudit(subscription, { enabled, hasAccessToken, clearedAggregates }, deps),
  };
}
