/*
 * 资源与聚合共享同一个公开链接命名空间：同名 slug 在任一侧存在都视为占用
 * （自身除外）。这里用依赖注入保持 shared 不反向依赖 db/errors/resources，
 * 同时保证全仓只有一份校验与规则来源收集实现。
 */

/**
 * 规则来源资源（collectRuleFormatSourcesForAggregate 实际读取的字段）。
 */
interface RuleSourceResource {
  id?: number;
  kind?: string;
  ruleType?: string;
  enabled?: boolean;
  behavior?: string;
  content?: string;
  name?: string;
  updatedAt?: string;
}

/**
 * 聚合记录（本模块实际读取的字段）。
 */
interface AggregateLike {
  id?: number;
  updatedAt?: string;
  config?: { behavior?: string } | null;
  ruleIds?: number[];
}

/**
 * 依赖注入契约：由调用方提供 DB 查询与错误类型，shared 不反向 import。
 */
interface ResourceAggregateDeps {
  HttpError: new (status: number, message: string, options?: { errors?: string[] }) => Error;
  findAggregateBySlug: (slug: string) => AggregateLike | null;
  findResourceBySlug: (slug: string) => RuleSourceResource | null;
  findResourceById: (id: number) => RuleSourceResource | null;
  normalizeRuleType: (value: unknown) => string;
  ruleTypeProxy: string;
  behaviors: readonly string[];
}

interface RuleFormatSource {
  content?: string;
  behavior: string;
  label?: string;
}

interface RuleFormatSources {
  sources: RuleFormatSource[];
  lastModified: string | undefined;
}

interface ResourceAggregateLinks {
  aggregateConflictsWithResource: (
    aggregateKind: string,
    resourceKind: string,
    aggregateRuleType?: string,
    resourceRuleType?: string,
  ) => boolean;
  assertAggregateSlugAvailable: (
    slug: string,
    kind: string,
    ruleType?: string,
    aggregateId?: number | null,
  ) => void;
  assertResourceSlugAvailable: (
    slug: string,
    kind: string,
    ruleType?: string,
    resourceId?: number | null,
  ) => void;
  collectRuleFormatSourcesForAggregate: (aggregate: AggregateLike) => RuleFormatSources;
}

/* 规则 / TVBox / 书源订阅与书源合集使用同一个公开路径前缀，slug 不能互相遮蔽。 */
/**
 * 聚合与资源是否共享同一个公开路径前缀。
 */
function aggregateConflictsWithResource(
  { normalizeRuleType, ruleTypeProxy }: ResourceAggregateDeps,
  aggregateKind: string,
  resourceKind: string,
  aggregateRuleType = ruleTypeProxy,
  resourceRuleType = ruleTypeProxy,
): boolean {
  return (
    (aggregateKind === 'rules' &&
      resourceKind === 'rules' &&
      normalizeRuleType(aggregateRuleType) === normalizeRuleType(resourceRuleType)) ||
    (aggregateKind === 'tvbox' && resourceKind === 'tvbox_json') ||
    (aggregateKind === 'book_source' && resourceKind === 'legado_book_source')
  );
}

/**
 * 校验聚合 slug 在统一命名空间内可用；冲突抛 409。
 */
function assertAggregateSlugAvailable(
  { HttpError, findAggregateBySlug, findResourceBySlug }: ResourceAggregateDeps,
  slug: string,
  kind: string,
  ruleType = '',
  aggregateId: number | null = null,
): void {
  // 统一命名空间不再按 kind/ruleType 区分冲突；保留形参以维持既有调用契约。
  void kind;
  void ruleType;
  const sameAggregate = findAggregateBySlug(slug);
  if (sameAggregate && sameAggregate.id !== aggregateId) {
    throw new HttpError(409, '该公开链接已被其他聚合使用', { errors: ['公开链接已被使用'] });
  }
  const resource = findResourceBySlug(slug);
  if (resource) {
    throw new HttpError(409, '该公开链接已被同名资源使用', { errors: ['公开链接已被使用'] });
  }
}

/**
 * 校验资源 slug 在统一命名空间内可用；冲突抛 409。
 */
function assertResourceSlugAvailable(
  { HttpError, findAggregateBySlug, findResourceBySlug }: ResourceAggregateDeps,
  slug: string,
  kind: string,
  ruleType = '',
  resourceId: number | null = null,
): void {
  // 统一命名空间不再按 kind/ruleType 区分冲突；保留形参以维持既有调用契约。
  void kind;
  void ruleType;
  const resource = findResourceBySlug(slug);
  if (resource && resource.id !== resourceId) {
    throw new HttpError(409, '该公开链接已被使用', { errors: ['公开链接已被使用'] });
  }
  const aggregate = findAggregateBySlug(slug);
  if (aggregate) {
    throw new HttpError(409, '该公开链接已被同名聚合使用', { errors: ['公开链接已被使用'] });
  }
}

/**
 * D12：聚合的可用规则来源。behavior 不一致、停用、类型不匹配的资源
 * 与旧 .list 聚合口径一致，直接排除（不计入规则级跳过）。
 */
function collectRuleFormatSourcesForAggregate(
  { findResourceById, normalizeRuleType, ruleTypeProxy, behaviors }: ResourceAggregateDeps,
  aggregate: AggregateLike,
): RuleFormatSources {
  const configBehavior = aggregate.config?.behavior;
  const behavior =
    configBehavior !== undefined && behaviors.includes(configBehavior)
      ? configBehavior
      : 'classical';
  const sources: RuleFormatSource[] = [];
  let lastModified = Date.parse(aggregate.updatedAt || '') || 0;
  for (const id of aggregate.ruleIds || []) {
    const resource = findResourceById(id);
    if (
      !resource ||
      resource.kind !== 'rules' ||
      normalizeRuleType(resource.ruleType) !== ruleTypeProxy ||
      !resource.enabled ||
      resource.behavior !== behavior
    ) {
      continue;
    }
    sources.push({
      content: resource.content,
      behavior,
      label: resource.name,
    });
    lastModified = Math.max(lastModified, Date.parse(resource.updatedAt || '') || 0);
  }
  return {
    sources,
    lastModified: lastModified ? new Date(lastModified).toISOString() : aggregate.updatedAt,
  };
}

/**
 * 组装注入依赖后的公开链接校验/收集工具。
 */
export function createResourceAggregateLinks(deps: ResourceAggregateDeps): ResourceAggregateLinks {
  return {
    aggregateConflictsWithResource: (...args) => aggregateConflictsWithResource(deps, ...args),
    assertAggregateSlugAvailable: (...args) => assertAggregateSlugAvailable(deps, ...args),
    assertResourceSlugAvailable: (...args) => assertResourceSlugAvailable(deps, ...args),
    collectRuleFormatSourcesForAggregate: (aggregate) =>
      collectRuleFormatSourcesForAggregate(deps, aggregate),
  };
}
