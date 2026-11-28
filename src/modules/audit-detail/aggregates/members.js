import { aiModelTypeInfo } from '../../../shared/ai/protocol/index.js';
import { AI_AGGREGATE_MODE_LABELS } from '../../../shared/ai/aggregate-targets.js';
import { db } from '../../../db.js';

function resourceNameResolver(ids) {
  const numeric = [
    ...new Set(
      (Array.isArray(ids) ? ids : []).map(Number).filter((id) => Number.isInteger(id) && id > 0),
    ),
  ];
  const names = new Map();
  for (let offset = 0; offset < numeric.length; offset += 400) {
    const chunk = numeric.slice(offset, offset + 400);
    try {
      const rows = db
        .prepare(`SELECT id, name FROM resources WHERE id IN (${chunk.map(() => '?').join(',')})`)
        .all(...chunk);
      for (const row of rows) names.set(Number(row.id), String(row.name || ''));
    } catch {
      /* 名称解析失败时用 #id 兜底 */
    }
  }
  return (id) => {
    const number = Number(id);
    return names.get(number) || `#${number}`;
  };
}

function aggregateSubscriptionNames(aggregate) {
  const raw = aggregate?.config?.subscriptions;
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.map((item) => String(item ?? '').trim()).filter(Boolean))];
}

function emptyMemberLists() {
  return {
    subscriptions: [],
    ruleIds: [],
    sourceNames: [],
    modelNames: [],
    aiTargets: [],
    bookNames: [],
    tvSources: [],
    tvCustom: [],
  };
}

/** AI 目标展示文本（审计用）：资源名 · 上游模型 · 类型 · 优先级/权重。 */
function aiTargetLabel(target, nameOf) {
  const type = String(target?.type || 'chat').toLowerCase();
  const typeLabel = aiModelTypeInfo(type)?.short || type;
  const priority = Number(target?.priority) || 10;
  const weight = Number(target?.weight) || 10;
  return `${nameOf(target?.resourceId)} · ${String(target?.model || '')} · ${typeLabel} · 优先级 ${priority} / 权重 ${weight}`;
}

function aiTargetEntityList(aggregate, nameOf) {
  const config = aggregate?.config && typeof aggregate.config === 'object' ? aggregate.config : {};
  const targets = Array.isArray(config.targets) ? config.targets : [];
  return targets.map((target) => aiTargetLabel(target, nameOf));
}

export function aiAggregateModeLabel(value) {
  return AI_AGGREGATE_MODE_LABELS[value] || AI_AGGREGATE_MODE_LABELS.primary_backup;
}

function resourceMemberLists(ids) {
  const nameOf = resourceNameResolver(ids);
  return ids.map((id) => nameOf(id));
}

function aggregateMemberLists(aggregate, { memberIdentityList, maskHost }) {
  const kind = String(aggregate?.kind || '');
  const config = aggregate?.config && typeof aggregate.config === 'object' ? aggregate.config : {};
  if (kind === 'substore') {
    return {
      ...emptyMemberLists(),
      subscriptions: aggregateSubscriptionNames(aggregate),
    };
  }
  if (kind === 'rules') {
    const ids = Array.isArray(aggregate.ruleIds) ? aggregate.ruleIds : [];
    return { ...emptyMemberLists(), ruleIds: resourceMemberLists(ids) };
  }
  if (kind === 'ai') {
    const ids = Array.isArray(config.modelIds) ? config.modelIds : [];
    const targetIds = (Array.isArray(config.targets) ? config.targets : [])
      .map((target) => Number(target?.resourceId))
      .filter((id) => Number.isInteger(id) && id > 0);
    const nameOf = resourceNameResolver([...ids, ...targetIds]);
    return {
      ...emptyMemberLists(),
      modelNames: ids.map((id) => nameOf(id)),
      aiTargets: aiTargetEntityList(aggregate, nameOf),
    };
  }
  if (kind === 'book_source') {
    const ids = Array.isArray(config.resourceIds) ? config.resourceIds : [];
    return { ...emptyMemberLists(), bookNames: resourceMemberLists(ids) };
  }
  if (kind === 'tvbox') {
    const ids = Array.isArray(config.customResourceIds) ? config.customResourceIds : [];
    const sources = Array.isArray(config.sources) ? config.sources : [];
    return {
      ...emptyMemberLists(),
      tvSources: memberIdentityList(sources, (source) => maskHost(source.url) || ''),
      tvCustom: resourceMemberLists(ids),
    };
  }
  return emptyMemberLists();
}

const DEFAULT_AI_MODEL_WEIGHT = 10;

function auditModelWeight(value) {
  if (value === undefined || value === null || value === '') return DEFAULT_AI_MODEL_WEIGHT;
  const number = Number(value);
  return Number.isInteger(number) && number >= 1 && number <= 100
    ? number
    : DEFAULT_AI_MODEL_WEIGHT;
}

/**
 * AI 聚合的有效权重，按模型资源名称输出。权重不是密钥，可明文记录；
 * 旧数据缺失 / 非法值按默认 10 处理，与读取归一化保持一致。
 */
function aggregateModelWeights(aggregate) {
  const config = aggregate?.config && typeof aggregate.config === 'object' ? aggregate.config : {};
  const ids = Array.isArray(config.modelIds) ? config.modelIds : [];
  if (!ids.length) return [];
  const nameOf = resourceNameResolver(ids);
  const weights =
    config.modelWeights &&
    typeof config.modelWeights === 'object' &&
    !Array.isArray(config.modelWeights)
      ? config.modelWeights
      : {};
  const seen = new Set();
  const items = [];
  for (const rawId of ids) {
    const id = Number(rawId);
    if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue;
    seen.add(id);
    items.push({ id, name: nameOf(id), weight: auditModelWeight(weights[String(id)]) });
  }
  return items;
}

export function createAggregateMembers(deps) {
  const membersFor = (aggregate) => aggregateMemberLists(aggregate, deps);
  return { membersFor, aggregateModelWeights };
}

function pushAggregateMemberChange(
  memberChange,
  changes,
  field,
  label,
  values,
  { snapshot = false, side = 'to' } = {},
) {
  memberChange(changes, {
    field,
    label,
    beforeList: values,
    afterList: values,
    snapshot,
    side,
  });
}

function pushTvboxMemberChanges(memberChange, changes, members, options) {
  for (const [field, label, values] of [
    ['config.sources', 'TVBox 源', members.tvSources],
    ['config.customResourceIds', '自定义 TVBox 源', members.tvCustom],
  ]) {
    pushAggregateMemberChange(memberChange, changes, field, label, values, options);
  }
}

function pushAggregateMemberChanges(memberChange, changes, aggregate, members, options) {
  const kind = String(aggregate?.kind || '');
  if (kind === 'substore') {
    pushAggregateMemberChange(
      memberChange,
      changes,
      'config.subscriptions',
      '代理订阅成员',
      members.subscriptions,
      options,
    );
    return;
  }
  if (kind === 'rules') {
    pushAggregateMemberChange(
      memberChange,
      changes,
      'ruleIds',
      '规则资源成员',
      members.ruleIds,
      options,
    );
    return;
  }
  if (kind === 'ai') {
    pushAggregateMemberChange(
      memberChange,
      changes,
      'config.targets',
      'AI 目标',
      members.aiTargets,
      options,
    );
    return;
  }
  if (kind === 'book_source') {
    pushAggregateMemberChange(
      memberChange,
      changes,
      'config.resourceIds',
      '书源成员',
      members.bookNames,
      options,
    );
    return;
  }
  if (kind === 'tvbox') {
    pushTvboxMemberChanges(memberChange, changes, members, options);
  }
}

export function createAggregateMemberChanges({ memberChange }) {
  return {
    pushAggregateMembers: (changes, aggregate, members, options = {}) =>
      pushAggregateMemberChanges(memberChange, changes, aggregate, members, options),
  };
}
