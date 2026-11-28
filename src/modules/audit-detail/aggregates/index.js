import {
  aiAggregateModeLabel,
  createAggregateMembers,
  createAggregateMemberChanges,
} from './members.js';
import { createAggregateConfigSnapshots, createAggregateOptionsSnapshot } from './snapshots.js';
import { aggregateUpdateAudit } from './update.js';

function aggregateCreateAudit(aggregate, deps) {
  const {
    buildAuditDetail,
    pushSecret,
    pushAggregateMembers,
    pushAggregateConfigSnapshot,
    pushAggregateOptions,
  } = deps;
  const members = deps.membersFor(aggregate);
  const changes = [];
  changes.push({ field: 'name', label: '名称', type: 'text', to: String(aggregate?.name || '') });
  changes.push({
    field: 'slug',
    label: '公开路径',
    type: 'text',
    to: String(aggregate?.slug || ''),
  });
  changes.push({ field: 'kind', label: '类型', type: 'enum', to: String(aggregate?.kind || '') });
  changes.push({
    field: 'enabled',
    label: '启用状态',
    type: 'bool',
    to: Boolean(aggregate?.enabled),
  });
  if (aggregate?.collection) {
    changes.push({
      field: 'collection',
      label: '组合订阅',
      type: 'text',
      to: String(aggregate.collection),
    });
  }
  if (aggregate?.accessToken) {
    pushSecret(changes, { field: 'accessToken', label: '访问密钥', change: 'set' });
  }
  pushAggregateMembers(changes, aggregate, members, { snapshot: true, side: 'to' });
  pushAggregateConfigSnapshot(changes, aggregate, 'to');
  pushAggregateOptions(changes, aggregate, 'to');
  return buildAuditDetail({
    snapshot: true,
    changes,
    extra: {
      kind: String(aggregate?.kind || ''),
      subscriptions: members.subscriptions.length,
    },
  });
}

function aggregateToggleAudit(beforeAggregate, afterAggregate, deps) {
  const { buildAuditDetail, pushValue } = deps;
  const changes = [];
  pushValue(changes, {
    field: 'enabled',
    label: '启用状态',
    type: 'bool',
    from: Boolean(beforeAggregate?.enabled),
    to: Boolean(afterAggregate?.enabled),
  });
  return buildAuditDetail({
    changes,
    extra: { kind: String(afterAggregate?.kind || '') },
  });
}

function aggregateDeleteAudit(aggregate, deps) {
  const {
    buildAuditDetail,
    pushSecret,
    pushAggregateMembers,
    pushAggregateConfigSnapshot,
    pushAggregateOptions,
  } = deps;
  const members = deps.membersFor(aggregate);
  const changes = [];
  changes.push({ field: 'name', label: '名称', type: 'text', from: String(aggregate?.name || '') });
  changes.push({
    field: 'slug',
    label: '公开路径',
    type: 'text',
    from: String(aggregate?.slug || ''),
  });
  changes.push({ field: 'kind', label: '类型', type: 'enum', from: String(aggregate?.kind || '') });
  changes.push({
    field: 'enabled',
    label: '启用状态',
    type: 'bool',
    from: Boolean(aggregate?.enabled),
  });
  if (aggregate?.accessToken) {
    pushSecret(changes, { field: 'accessToken', label: '访问密钥', change: 'set' });
  }
  if (aggregate?.collection) {
    changes.push({
      field: 'collection',
      label: '组合订阅',
      type: 'text',
      from: String(aggregate.collection),
    });
  }
  pushAggregateMembers(changes, aggregate, members, { snapshot: true, side: 'from' });
  pushAggregateConfigSnapshot(changes, aggregate, 'from');
  pushAggregateOptions(changes, aggregate, 'from');
  return buildAuditDetail({
    snapshot: true,
    changes,
    extra: { kind: String(aggregate?.kind || '') },
  });
}

export function createAggregateAudit(deps) {
  const { membersFor, aggregateModelWeights } = createAggregateMembers(deps);
  const shared = {
    ...deps,
    membersFor,
    aggregateModelWeights,
    aiAggregateModeLabel,
    ...createAggregateMemberChanges(deps),
    ...createAggregateConfigSnapshots({ ...deps, aggregateModelWeights }),
    ...createAggregateOptionsSnapshot(),
  };
  return {
    aggregateCreateAudit: (aggregate) => aggregateCreateAudit(aggregate, shared),
    aggregateUpdateAudit: (before, after) => aggregateUpdateAudit(before, after, shared),
    aggregateToggleAudit: (before, after) => aggregateToggleAudit(before, after, shared),
    aggregateDeleteAudit: (aggregate) => aggregateDeleteAudit(aggregate, shared),
  };
}
