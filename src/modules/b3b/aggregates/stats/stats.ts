/*
 * 聚合统计口径（S4-10 从 src/aggregates.js 搬移，按 kind 拆为 ≤60 行的内部
 * helper，行为与输出逐字节不变）。aggregateStats 是私有函数，只被门面的
 * serializeAggregate 调用；findAggregateById / aggregateSubscriptionNames /
 * listBookSourceAggregateResources / normalizeAiStrategy 是门面与 normalize/
 * 私有能力，由 src/aggregates.js 以冻结 deps 注入（S4-7 先例）。
 * 本目录只允许 src/aggregates.js 引用。
 */
import {
  RULE_TYPE_PROXY,
  legadoRuleLabel,
  normalizeRuleType,
} from '../../../legado/rules/index.js';
import { OPML_KIND, parseOpmlContent } from '../../../../shared/opml.js';
import {
  resolveAggregateTargets,
  resolveTargetRow,
} from '../../../../shared/ai/aggregate-targets.js';
import { AGGREGATE_FORMATS } from './formats.js';

interface StatsResourceLike {
  id?: number;
  name?: string;
  kind?: unknown;
  ruleType?: unknown;
  behavior?: unknown;
  enabled?: unknown;
  content?: unknown;
  ai?: { auth?: unknown; hasKey?: unknown } | null;
}

interface StatsAggregateLike {
  id?: number;
  slug?: string;
  name?: string;
  kind?: string;
  config?: Record<string, unknown> | null;
  ruleIds: unknown[];
  accessToken?: unknown;
  enabled?: unknown;
  [key: string]: unknown;
}

interface StatsDeps {
  findAggregateById(id: unknown): StatsAggregateLike | null;
  aggregateSubscriptionNames(aggregate: { config?: Record<string, unknown> | null }): string[];
  listBookSourceAggregateResources(aggregate: StatsAggregateLike): StatsResourceLike[];
  normalizeAiStrategy(value: unknown): unknown;
  findResourceById(id: unknown): StatsResourceLike | null;
  isSubscriptionEnabled(name: unknown): boolean;
}

/** 越过 shared/ai 的只读目标解析边界：null→undefined 与该模块的读取口径等价。 */
function targetResourceOf(resource: StatsResourceLike | null | undefined) {
  if (!resource) return resource;
  return {
    kind: resource.kind,
    id: resource.id,
    ai: resource.ai ?? undefined,
  };
}

function profileStats(aggregate: StatsAggregateLike, deps: StatsDeps) {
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
      const source = deps.findResourceById(entry?.id);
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
    enabledSubscriptions: subscriptions.filter((item) => deps.isSubscriptionEnabled(item?.name))
      .length,
    rules: rules.length,
    enabledRules,
    groups: groups.length,
    final: config.final || 'DIRECT',
    hasAccessToken: Boolean(aggregate.accessToken),
  };
}

function rulesStats(aggregate: StatsAggregateLike, deps: StatsDeps) {
  const ruleType = normalizeRuleType(aggregate.config?.ruleType);
  let enabledRules = 0;
  for (const id of aggregate.ruleIds) {
    const resource = deps.findResourceById(id);
    if (
      resource &&
      resource.kind === 'rules' &&
      resource.ruleType === ruleType &&
      resource.enabled
    ) {
      enabledRules += 1;
    }
  }
  const stats: Record<string, unknown> = {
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

function tvboxStats(aggregate: StatsAggregateLike, deps: StatsDeps) {
  const sources = Array.isArray(aggregate.config?.sources) ? aggregate.config.sources : [];
  const customResourceIds = Array.isArray(aggregate.config?.customResourceIds)
    ? aggregate.config.customResourceIds
    : [];
  let enabledCustomResources = 0;
  for (const id of customResourceIds) {
    const resource = deps.findResourceById(id);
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

function bookSourceStats(aggregate: StatsAggregateLike, deps: StatsDeps) {
  const resources = deps.listBookSourceAggregateResources(aggregate);
  return {
    mode: aggregate.config?.mode === 'all' ? 'all' : 'selected',
    healthFilter: aggregate.config?.healthFilter === 'reachable' ? 'reachable' : 'all',
    resources: resources.length,
    enabledResources: resources.filter((resource) => resource.enabled).length,
  };
}

/*
 * AI 聚合统计（目标视角）：
 * - targets：配置中全部目标（含失效目标）；
 * - names：可解析目标的对外名（mappings）去重；
 * - enabledTargets：可解析且资源/行启用；
 * - healthy：enabledTargets 且资源有可用密钥（auth=none 视为可用）；
 * - mode：读取归一后的模式；scene 不再读取/输出。
 */
function aiStats(aggregate: StatsAggregateLike, deps: StatsDeps) {
  const resolved = resolveAggregateTargets(aggregate.config || {}, (id: number) =>
    targetResourceOf(deps.findResourceById(id)),
  );
  const names = new Set<string>();
  let enabledTargets = 0;
  let healthy = 0;
  for (const target of resolved.targets) {
    const resource = deps.findResourceById(target.resourceId);
    const hit = resolveTargetRow(target, targetResourceOf(resource));
    if (!hit.ok) continue;
    if (!resource || !hit.row) continue;
    for (const mapping of hit.row.mappings) names.add(mapping);
    if (!resource.enabled || !hit.row.enabled) continue;
    enabledTargets += 1;
    if (resource.ai?.auth === 'none' || resource.ai?.hasKey) healthy += 1;
  }
  return {
    targets: resolved.targets.length,
    names: names.size,
    healthy,
    enabledTargets,
    mode: resolved.mode,
  };
}

function fileStats(aggregate: StatsAggregateLike, deps: StatsDeps) {
  const format =
    aggregate.config?.format === 'opml' || aggregate.config?.format === 'raw'
      ? aggregate.config.format
      : '';
  const ids = Array.isArray(aggregate.config?.resourceIds) ? aggregate.config.resourceIds : [];
  const expectedKind = format === 'opml' ? OPML_KIND : format === 'raw' ? 'raw' : '';
  let enabledResources = 0;
  let feeds = 0;
  let bytes = 0;
  if (format === 'opml') {
    const seen = new Set<string>();
    for (const id of ids) {
      const resource = deps.findResourceById(id);
      if (!resource || resource.kind !== expectedKind) continue;
      if (!resource.enabled) continue;
      enabledResources += 1;
      const parsed = parseOpmlContent(resource.content);
      for (const feed of Array.isArray(parsed?.feeds) ? parsed.feeds : []) {
        const xmlUrl = String(feed?.xmlUrl ?? '').trim();
        if (!xmlUrl || seen.has(xmlUrl)) continue;
        seen.add(xmlUrl);
        feeds += 1;
      }
    }
    return { format, resources: ids.length, enabledResources, feeds };
  }
  if (format === 'raw') {
    for (const id of ids) {
      const resource = deps.findResourceById(id);
      if (!resource || resource.kind !== expectedKind || !resource.enabled) continue;
      enabledResources += 1;
      bytes += Buffer.byteLength(String(resource.content ?? ''), 'utf8');
    }
    return { format, resources: ids.length, enabledResources, bytes };
  }
  return { format: '', resources: ids.length, enabledResources: 0 };
}

export function aggregateStats(aggregate: StatsAggregateLike, deps: StatsDeps) {
  if (aggregate.kind === 'profile') {
    return profileStats(aggregate, deps);
  }
  if (aggregate.kind === 'rules') {
    return rulesStats(aggregate, deps);
  }
  if (aggregate.kind === 'tvbox') {
    return tvboxStats(aggregate, deps);
  }
  if (aggregate.kind === 'book_source') {
    return bookSourceStats(aggregate, deps);
  }
  if (aggregate.kind === 'ai') {
    return aiStats(aggregate, deps);
  }
  if (aggregate.kind === 'file') {
    return fileStats(aggregate, deps);
  }
  return {
    formats: AGGREGATE_FORMATS.length,
    subscriptions: deps.aggregateSubscriptionNames(aggregate).length,
  };
}
