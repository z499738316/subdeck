import { normalizeRuleType, RULE_TYPE_PROXY } from '../../legado/rules/index.js';
import { resolveAggregateTargets, resolveTargetRow } from '../../../shared/ai/aggregate-targets.js';
import { RULE_TYPE_LABELS } from '../labels.js';
import { MAX_LISTED_AGGREGATES, MAX_RESOURCE_REFS } from '../constants.js';
import { aggregatePublicPath, aggregateSubscriptionNames } from '../aggregate-format.js';
import { resolveToolData } from '../data.js';
import { resolveToolIo } from '../io.js';
import {
  resolveTargetResource,
  safeHost,
  type AggregateRowView,
  type ToolContextView,
  type ToolDataView,
} from './shared.js';
import { clipText } from './text.js';

/** 聚合配置子视图（来自 AggregateRowView['config']）。 */
type AggregateConfig = NonNullable<AggregateRowView['config']>;

/** 聚合摘要项：按现有分支动态追加字段。 */
type AggregateSummaryItem = Record<string, unknown>;

/** 资源引用（缺失/类型不符/停用提示共用同一形状）。 */
type ResourceRef = {
  id: unknown;
  missing?: boolean;
  name?: string;
  slug?: unknown;
  kind?: string;
  enabled?: unknown;
  wrongKind?: boolean;
};

/** 聚合详情视图：按 kind 动态追加子段。 */
type AggregateResult = Record<string, unknown>;

/** 规则标签表按字符串索引读取（表本身只有具名键）。 */
const RULE_TYPE_LABEL_INDEX: Record<string, string> = RULE_TYPE_LABELS;

function aggregateSummary(aggregate: AggregateRowView, data: ToolDataView): AggregateSummaryItem {
  const config: AggregateConfig = aggregate.config || {};
  const item: AggregateSummaryItem = {
    id: aggregate.id,
    name: aggregate.name,
    slug: aggregate.slug,
    kind: aggregate.kind,
    enabled: aggregate.enabled,
    revision: aggregate.revision,
    publicPath: aggregatePublicPath(aggregate),
    updatedAt: aggregate.updatedAt || '',
  };
  if (aggregate.kind === 'substore') {
    const subscriptions = aggregateSubscriptionNames(aggregate);
    item.subscriptions = subscriptions;
    item.subscriptionCount = subscriptions.length;
  } else if (aggregate.kind === 'rules') {
    const ruleType = normalizeRuleType(config.ruleType);
    item.ruleType = ruleType;
    item.ruleTypeLabel = RULE_TYPE_LABEL_INDEX[ruleType] || ruleType;
    item.ruleCount = aggregate.ruleIds.length;
    if (ruleType === RULE_TYPE_PROXY) {
      item.behavior = config.behavior || 'classical';
      item.format = config.format || 'text';
    }
  } else if (aggregate.kind === 'tvbox') {
    const sources = config.sources;
    item.sourceCount = Array.isArray(sources) ? sources.length : 0;
    item.enabledSourceCount = Array.isArray(sources)
      ? sources.filter((source) => source && source.enabled !== false).length
      : 0;
    item.customResourceCount = Array.isArray(config.customResourceIds)
      ? config.customResourceIds.length
      : 0;
  } else if (aggregate.kind === 'book_source') {
    item.resourceCount = Array.isArray(config.resourceIds) ? config.resourceIds.length : 0;
  } else if (aggregate.kind === 'ai') {
    const resolved = resolveAggregateTargets(config, data.findResourceById);
    item.modelCount = resolved.targets.length;
    item.mode = resolved.mode;
    // 兼容旧工具字段：first ≈ 主备，weighted ≈ 常规；两种模式都内含故障转移。
    item.strategy = resolved.mode === 'primary_backup' ? 'first' : 'weighted';
    item.failover = true;
  }
  return item;
}

export function toolListAggregates(args: unknown, ctx: unknown) {
  const data = resolveToolData(ctx as ToolContextView) as ToolDataView;
  const aggregates = data.listAggregates();
  const items = aggregates
    .slice(0, MAX_LISTED_AGGREGATES)
    .map((aggregate) => aggregateSummary(aggregate, data));
  return {
    ok: true,
    total: aggregates.length,
    aggregates: items,
    truncated: aggregates.length > items.length,
    notice: '聚合摘要不包含访问密钥、缓存内容和第三方来源 URL。需要结构时使用 get_aggregate。',
  };
}

function resolvedResourceRefs(ids: unknown, expectedKind: string | undefined, data: ToolDataView) {
  const list = Array.isArray(ids) ? ids : [];
  return list.slice(0, MAX_RESOURCE_REFS).map((raw): ResourceRef => {
    const id = Number(raw);
    const resource = data.findResourceById(id);
    if (!resource) return { id, missing: true };
    return {
      id: resource.id,
      name: resource.name,
      slug: resource.slug,
      kind: resource.kind,
      enabled: resource.enabled,
      wrongKind: resource.kind !== expectedKind,
    };
  });
}

function appendSubstore(result: AggregateResult, aggregate: AggregateRowView) {
  const options = aggregate.options;
  result.subscriptions = aggregateSubscriptionNames(aggregate);
  result.options = {
    mixedPort: options?.mixedPort ?? 7890,
    allowLan: Boolean(options?.allowLan),
    ipv6: Boolean(options?.ipv6),
    dns: options?.dns || 'fake-ip',
  };
}

function appendRules(
  result: AggregateResult,
  aggregate: AggregateRowView,
  config: AggregateConfig,
  warnings: string[],
  data: ToolDataView,
) {
  const ruleType = normalizeRuleType(config.ruleType);
  const typeLabel = RULE_TYPE_LABEL_INDEX[ruleType] || ruleType;
  const behavior = config.behavior || 'classical';
  const ruleIds = Array.isArray(aggregate.ruleIds) ? aggregate.ruleIds : [];
  result.config =
    ruleType === RULE_TYPE_PROXY
      ? { ruleType, behavior, format: config.format || 'text' }
      : { ruleType };
  const rulesTruncated = ruleIds.length > MAX_RESOURCE_REFS;
  result.rulesTruncated = rulesTruncated;
  if (rulesTruncated) {
    warnings.push(`规则成员超过 ${MAX_RESOURCE_REFS} 个，只展示前 ${MAX_RESOURCE_REFS} 个`);
  }
  result.rules = resolvedResourceRefs(ruleIds, 'rules', data).map((ref) => {
    if (ref.missing) {
      warnings.push(`规则资源 #${ref.id} 不存在`);
      return ref;
    }
    const resource = data.findResourceById(ref.id);
    if (ref.wrongKind) {
      warnings.push(`「${ref.name}」不是规则资源`);
    } else if (resource && resource.ruleType !== ruleType) {
      warnings.push(`「${ref.name}」不是${typeLabel}资源`);
    } else if (!ref.enabled) {
      warnings.push(`「${ref.name}」已停用，不参与聚合`);
    } else if (ruleType === RULE_TYPE_PROXY && resource?.behavior !== behavior) {
      warnings.push(`「${ref.name}」的 behavior 与聚合 ${behavior} 不一致，生成时会跳过`);
    }
    return ref;
  });
}

function appendTvboxOptions(
  result: AggregateResult,
  aggregate: AggregateRowView,
  config: AggregateConfig,
) {
  const options = config.options;
  const custom = config.custom;
  result.options = {
    cacheTtl: options?.cacheTtl ?? 300,
    dedupe: options?.dedupe || 'smart',
    tagNames: Boolean(options?.tagNames),
  };
  result.custom = custom
    ? {
        sites: Array.isArray(custom.sites) ? custom.sites.length : 0,
        lives: Array.isArray(custom.lives) ? custom.lives.length : 0,
        parses: Array.isArray(custom.parses) ? custom.parses.length : 0,
      }
    : null;
  result.cache = {
    cachedAt: aggregate.cachedAt || '',
    cachedBytes: aggregate.cachedContent
      ? Buffer.byteLength(String(aggregate.cachedContent), 'utf8')
      : 0,
  };
}

function appendTvbox(
  result: AggregateResult,
  aggregate: AggregateRowView,
  config: AggregateConfig,
  warnings: string[],
  data: ToolDataView,
) {
  const sources = Array.isArray(config.sources) ? config.sources : [];
  const customIds = Array.isArray(config.customResourceIds) ? config.customResourceIds : [];
  const sourcesTruncated = sources.length > 50;
  const customResourcesTruncated = customIds.length > MAX_RESOURCE_REFS;
  result.sourcesTruncated = sourcesTruncated;
  result.customResourcesTruncated = customResourcesTruncated;
  if (sourcesTruncated) {
    warnings.push('第三方来源超过 50 个，只展示前 50 个');
  }
  if (customResourcesTruncated) {
    warnings.push(`自定义 TVBox 源超过 ${MAX_RESOURCE_REFS} 个，只展示前 ${MAX_RESOURCE_REFS} 个`);
  }
  result.sources = sources.slice(0, 50).map((source) => ({
    name: String(source?.name || ''),
    host: safeHost(source?.url),
    enabled: source?.enabled !== false,
    headerCount:
      source && source.headers && typeof source.headers === 'object'
        ? Object.keys(source.headers).length
        : 0,
  }));
  result.customResources = resolvedResourceRefs(config.customResourceIds, 'tvbox_json', data).map(
    (ref) => {
      if (ref.missing) {
        warnings.push(`TVBox 源 #${ref.id} 不存在`);
      } else if (ref.wrongKind) {
        warnings.push(`「${ref.name}」不是 TVBox 源`);
      } else if (!ref.enabled) {
        warnings.push(`TVBox 源「${ref.name}」已停用，不参与聚合`);
      }
      return ref;
    },
  );
  appendTvboxOptions(result, aggregate, config);
  warnings.push('第三方来源 URL 已脱敏，仅保留 host；不要在回答中猜测完整地址。');
}

function appendBookSource(
  result: AggregateResult,
  config: AggregateConfig,
  warnings: string[],
  data: ToolDataView,
) {
  const resourceIds = Array.isArray(config.resourceIds) ? config.resourceIds : [];
  const resourcesTruncated = resourceIds.length > MAX_RESOURCE_REFS;
  result.resourcesTruncated = resourcesTruncated;
  if (resourcesTruncated) {
    warnings.push(`书源资源成员超过 ${MAX_RESOURCE_REFS} 个，只展示前 ${MAX_RESOURCE_REFS} 个`);
  }
  result.resources = resolvedResourceRefs(resourceIds, 'legado_book_source', data).map((ref) => {
    if (ref.missing) {
      warnings.push(`书源资源 #${ref.id} 不存在`);
    } else if (ref.wrongKind) {
      warnings.push(`「${ref.name}」不是书源合集`);
    } else if (!ref.enabled) {
      warnings.push(`书源资源「${ref.name}」已停用，不参与聚合`);
    }
    return ref;
  });
  warnings.push('生成时会按 bookSourceUrl 去重，先出现的书源优先。');
}

function appendAi(
  result: AggregateResult,
  config: AggregateConfig,
  warnings: string[],
  data: ToolDataView,
) {
  const resolved = resolveAggregateTargets(config, data.findResourceById);
  const modelsTruncated = resolved.targets.length > MAX_RESOURCE_REFS;
  result.modelsTruncated = modelsTruncated;
  if (modelsTruncated) {
    warnings.push(`AI 聚合目标超过 ${MAX_RESOURCE_REFS} 个，只展示前 ${MAX_RESOURCE_REFS} 个`);
  }
  result.models = resolved.targets.slice(0, MAX_RESOURCE_REFS).map((target) => {
    const resource = data.findResourceById(target.resourceId);
    const hit = resolveTargetRow(target, resource);
    // resource/hit.row 缺失已包含在 !hit.ok（resolveTargetRow 的不变量）；一并收窄不可达路径。
    if (!hit.ok || !resource || !hit.row) {
      warnings.push(`AI 目标 #${target.resourceId} 已失效，请到聚合编辑器修复`);
      return {
        id: Number(target.resourceId),
        missing: true,
        model: target.model,
        type: target.type,
        priority: target.priority,
        weight: target.weight,
      };
    }
    if (!resource.enabled) warnings.push(`AI 模型「${resource.name}」已停用，不参与聚合`);
    if (!hit.row.enabled) warnings.push(`AI 目标「${resource.name} · ${hit.row.model}」已停用`);
    if (resource.ai?.auth !== 'none' && !resource.ai?.hasKey) {
      warnings.push(`AI 模型「${resource.name}」没有配置 API Key，请求时会跳过`);
    }
    return {
      id: resource.id,
      name: resource.name,
      slug: resource.slug,
      enabled: Boolean(resource.enabled),
      model: hit.row.model,
      mappings: [...hit.row.mappings],
      type: hit.row.effectiveType,
      priority: target.priority,
      weight: target.weight,
      protocol: resource.ai?.protocol || 'anthropic',
      endpoints: (hit.row.effectiveEndpoints || []).map((endpoint) => endpoint.type),
      hasKey: Boolean(resource.ai?.hasKey),
      ready: resource.ai?.auth === 'none' || Boolean(resource.ai?.hasKey),
    };
  });
  result.mode = resolved.mode;
  result.strategy = resolved.mode === 'primary_backup' ? 'first' : 'weighted';
  result.failover = true;
}

function resolveAggregate(args: unknown, data: ToolDataView): AggregateRowView | null {
  const view = args as { aggregate_id?: unknown; aggregateId?: unknown; slug?: unknown };
  let aggregate: AggregateRowView | null = null;
  const id = view.aggregate_id ?? view.aggregateId;
  if (id !== undefined && id !== null && id !== '') {
    aggregate = data.findAggregateById(id);
  } else {
    const slug = String(view.slug ?? '').trim();
    if (slug) aggregate = data.findAggregateBySlug(slug);
  }
  return aggregate;
}

export function toolGetAggregate(args: unknown, ctx: unknown) {
  const data = resolveToolData(ctx as ToolContextView) as ToolDataView;
  const aggregate = resolveAggregate(args, data);
  if (!aggregate || aggregate.hidden) {
    return { ok: false, error: '聚合配置不存在，请先调用 list_aggregates 确认 id' };
  }

  const config: AggregateConfig = aggregate.config || {};
  const warnings: string[] = [];
  const result: AggregateResult = {
    ok: true,
    id: aggregate.id,
    name: aggregate.name,
    slug: aggregate.slug,
    kind: aggregate.kind,
    enabled: aggregate.enabled,
    revision: aggregate.revision,
    publicPath: aggregatePublicPath(aggregate),
    updatedAt: aggregate.updatedAt || '',
    warnings,
  };

  if (aggregate.kind === 'substore') {
    appendSubstore(result, aggregate);
  } else if (aggregate.kind === 'rules') {
    appendRules(result, aggregate, config, warnings, data);
  } else if (aggregate.kind === 'tvbox') {
    appendTvbox(result, aggregate, config, warnings, data);
  } else if (aggregate.kind === 'book_source') {
    appendBookSource(result, config, warnings, data);
  } else if (aggregate.kind === 'ai') {
    appendAi(result, config, warnings, data);
  }

  return result;
}

export async function toolTestAiModel(args: unknown, ctx: unknown) {
  const data = resolveToolData(ctx as ToolContextView) as ToolDataView;
  const context = ctx as ToolContextView;
  const target = resolveTargetResource(args, context, data);
  if (!target) {
    return {
      ok: false,
      error: '找不到 AI 模型资源，请先调用 list_resources 或 get_aggregate 确认 id',
    };
  }
  if (target.kind !== 'ai_model') {
    return { ok: false, error: `资源「${target.name}」不是 AI 模型资源（${target.kind}）` };
  }
  const summary = {
    id: target.id,
    name: target.name,
    slug: target.slug,
    protocol: target.ai?.protocol || 'anthropic',
    model: target.ai?.model || '',
    endpoints: (target.ai?.endpoints || []).map((endpoint) => endpoint.type),
    baseUrlHost: safeHost(target.ai?.baseUrl),
    auth: target.ai?.auth || '',
    hasKey: Boolean(target.ai?.hasKey),
    // AI 上游恒允许本机/局域网（2026-11-26 用户口径）。
    allowPrivate: true,
  };
  try {
    const result = await data.testAiUpstream({
      resource: target,
      ai: target.ai,
      signal: resolveToolIo(context).signal,
    });
    return {
      ok: true,
      ...summary,
      message: '上游测试通过',
      latencyMs: result.latencyMs,
      status: result.status,
      results: result.results,
    };
  } catch (err) {
    // 异常对象边界：只按既有 message 分支读取（运行期原值透传，同 base）。
    const failureView = err as { message?: string } | null | undefined;
    return {
      ok: false,
      ...summary,
      error: clipText(failureView?.message || '上游测试失败', 500),
    };
  }
}
