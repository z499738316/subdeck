/*
 * 数据行 → 聚合对象映射（S4-10 从 src/aggregates.js 搬移，含随迁的 parseJson）。
 * 公开入口仍是 src/aggregates.js 的 rowToAggregate(row)；AGGREGATE_KINDS /
 * DEFAULT_AGGREGATE_OPTIONS / normalizeAiStrategy / normalizeAiModelWeights 来自
 * 门面与 normalize/ 私有目录，由 src/aggregates.js 以冻结 deps 注入（S4-7 先例）。
 * 本目录只允许 src/aggregates.js 引用。
 */
import { isLegadoRuleType, normalizeRuleType } from '../../../legado/rules/index.js';
import { budgetHasConfig, normalizeAiBudget } from '../../../../shared/ai/budget-config.js';
import {
  legacyAiConfigKeys,
  normalizeTarget,
  resolveAggregateTargets,
} from '../../../../shared/ai/aggregate-targets.js';
import { normalizeSubscriptionNames } from '../../subscription-id.js';
import type { AggregateRow } from '../repository.js';

interface RowsResourceLike {
  kind?: unknown;
  id?: unknown;
  name?: unknown;
  enabled?: unknown;
  content?: unknown;
  ai?: { auth?: unknown; hasKey?: unknown } | null;
}

export interface RowsDeps {
  AGGREGATE_KINDS: readonly string[];
  DEFAULT_AGGREGATE_OPTIONS: Record<string, unknown>;
  normalizeAiStrategy(value: unknown): unknown;
  normalizeAiModelWeights(modelIds: unknown[], rawWeights: unknown): Record<string, number>;
  findResourceById(id: unknown): RowsResourceLike | null;
  normalizeProfileConfig(raw: unknown, options?: unknown): { config: Record<string, unknown> };
  BEHAVIORS: unknown[];
  FORMATS: unknown[];
}

/** 越过 shared/ai 的只读目标解析边界：null→undefined 与该模块的读取口径等价。 */
function targetResourceOf(resource: RowsResourceLike | null | undefined) {
  if (!resource) return resource;
  return {
    kind: resource.kind,
    id: resource.id,
    ai: resource.ai ?? undefined,
  };
}

function parseJson(value: string | null | undefined, fallback: unknown) {
  if (value === null || value === undefined) return fallback;
  try {
    const parsed = JSON.parse(value);
    return parsed === null || parsed === undefined ? fallback : parsed;
  } catch {
    return fallback;
  }
}

function normalizeAiRowConfig(config: Record<string, unknown>, deps: RowsDeps) {
  // 读取路径只读不写：未迁移旧 config 用共享派生函数补 mode/targets，
  // 旧键仍按现状归一保留（供旧代码/回滚与展示），新代码不以旧键为事实源。
  const resolved = resolveAggregateTargets(config, (id: number) =>
    targetResourceOf(deps.findResourceById(id)),
  );
  const targets = Array.isArray(resolved.targets)
    ? resolved.targets.map((item) => normalizeTarget(item).target)
    : [];
  // D8：只有确实配置过预算时才输出 budget，未配置的旧聚合返回结构保持 1.29.1。
  const budget = normalizeAiBudget(config.budget || {}, { strict: false }).value;
  const budgetKey = budgetHasConfig(budget) ? { budget } : {};
  if (!resolved.legacy) {
    // 已迁移配置若仍带旧键（原值保留），读取时一并回显，避免下一次保存把它们丢掉。
    // scene 不再输出：旧 scene 只兼容读取，不进入管理端/公开读。
    return {
      mode: resolved.mode,
      targets,
      ...budgetKey,
      ...legacyAiConfigKeys(config),
    };
  }
  const modelIds = Array.isArray(config.modelIds)
    ? [...new Set(config.modelIds.map(Number).filter((n: number) => Number.isInteger(n) && n > 0))]
    : [];
  return {
    mode: resolved.mode,
    targets,
    // 旧键：读取时静默归一（random/round_robin → weighted，权重缺省 10）。
    modelIds,
    strategy: deps.normalizeAiStrategy(config.strategy),
    failover: config.failover !== false,
    modelWeights: deps.normalizeAiModelWeights(modelIds, config.modelWeights),
    ...budgetKey,
  };
}

function normalizeRowConfig(
  kind: string,
  configRaw: Record<string, unknown> | null | undefined,
  deps: RowsDeps,
) {
  let config: Record<string, unknown> =
    configRaw && typeof configRaw === 'object' && !Array.isArray(configRaw) ? configRaw : {};
  if (kind === 'profile') {
    // 读取时只做宽松归一化，不因旧数据/成员删除产生噪音；保存前再严格校验。
    config = deps.normalizeProfileConfig(configRaw, { strict: false }).config;
  } else if (kind === 'rules') {
    const ruleType = normalizeRuleType(config.ruleType);
    config = isLegadoRuleType(ruleType)
      ? { ruleType }
      : {
          ruleType,
          behavior: deps.BEHAVIORS.includes(config.behavior) ? config.behavior : 'classical',
          format: deps.FORMATS.includes(config.format) ? config.format : 'text',
        };
  } else if (kind === 'ai') {
    config = normalizeAiRowConfig(config, deps);
  } else if (kind === 'book_source') {
    config = {
      mode: config.mode === 'all' ? 'all' : 'selected',
      resourceIds: Array.isArray(config.resourceIds)
        ? [
            ...new Set(
              config.resourceIds.map(Number).filter((n: number) => Number.isInteger(n) && n > 0),
            ),
          ]
        : [],
      healthFilter: config.healthFilter === 'reachable' ? 'reachable' : 'all',
    };
  } else if (kind === 'file') {
    // 读取侧只做形状归一，不静默修复非法格式：损坏配置保持不可发布（公开路由 404）。
    config = {
      format: config.format === 'opml' || config.format === 'raw' ? config.format : '',
      resourceIds: Array.isArray(config.resourceIds)
        ? [
            ...new Set(
              config.resourceIds.map(Number).filter((n: number) => Number.isInteger(n) && n > 0),
            ),
          ]
        : [],
    };
  } else if (kind === 'substore' && Array.isArray(config.subscriptions)) {
    // 旧 {name} 对象成员按统一规则解析，读取路径不出现 [object Object]。
    config = { ...config, subscriptions: normalizeSubscriptionNames(config.subscriptions) };
  }
  return config;
}

export function mapRowToAggregate(row: AggregateRow | null, deps: RowsDeps) {
  if (!row) return null;
  const ruleIdsRaw = parseJson(row.rule_ids, []);
  const policiesRaw = parseJson(row.rule_policies, {});
  const optionsRaw = parseJson(row.options, {});
  const configRaw = parseJson(row.config, {});
  const kind = deps.AGGREGATE_KINDS.includes(row.kind) ? row.kind : 'substore';
  const config = normalizeRowConfig(kind, configRaw, deps);
  return {
    id: Number(row.id),
    slug: row.slug,
    name: row.name,
    kind,
    collection: row.collection || '',
    config,
    ruleIds: Array.isArray(ruleIdsRaw) ? ruleIdsRaw.map(Number).filter((n: number) => n > 0) : [],
    rulePolicies:
      policiesRaw && typeof policiesRaw === 'object' && !Array.isArray(policiesRaw)
        ? policiesRaw
        : {},
    options: {
      ...deps.DEFAULT_AGGREGATE_OPTIONS,
      ...(optionsRaw && typeof optionsRaw === 'object' && !Array.isArray(optionsRaw)
        ? optionsRaw
        : {}),
    },
    // 旧列仅保留 schema 兼容且迁移后清空；运行时鉴权/派生令牌只读密钥表，不在此回显旧列。
    accessToken: '',
    accessKeysMigrated: Boolean(row.access_keys_migrated),
    enabled: Boolean(row.enabled),
    hidden: Boolean(row.hidden),
    // 只有 NULL 才是永久：库内空串/0 等 falsy 异常值原样交给 isAggregateExpired
    // 的读取侧 fail-closed，不能在这里再归一成 null（R1）。
    expiresAt: row.expires_at ?? null,
    revision: Number(row.revision),
    cachedContent: row.cached_content || '',
    cachedAt: row.cached_at || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
