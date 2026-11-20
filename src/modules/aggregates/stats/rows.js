/*
 * 数据行 → 聚合对象映射（S4-10 从 src/aggregates.js 搬移，含随迁的 parseJson）。
 * 公开入口仍是 src/aggregates.js 的 rowToAggregate(row)；AGGREGATE_KINDS /
 * DEFAULT_AGGREGATE_OPTIONS / normalizeAiStrategy / normalizeAiModelWeights 来自
 * 门面与 normalize/ 私有目录，由 src/aggregates.js 以冻结 deps 注入（S4-7 先例）。
 * 本目录只允许 src/aggregates.js 引用。
 */
import { normalizeProfileConfig } from '../../../profile.js';
import { isLegadoRuleType, normalizeRuleType } from '../../../legado-rules.js';
import { BEHAVIORS, FORMATS } from '../../../resources.js';
import { budgetHasConfig, normalizeAiBudget } from '../../../shared/ai/budget-config.js';
import { normalizeAiScene } from '../../../shared/ai/protocol/index.js';

function parseJson(value, fallback) {
  try {
    const parsed = JSON.parse(value);
    return parsed === null || parsed === undefined ? fallback : parsed;
  } catch {
    return fallback;
  }
}

function normalizeAiRowConfig(config, deps) {
  const modelIds = Array.isArray(config.modelIds)
    ? [...new Set(config.modelIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))]
    : [];
  // 读取时静默归一化：旧 random / round_robin 统一为 weighted，
  // 权重缺失或非法按 10 返回；这里不写库，也不触碰任何密钥字段。
  const budget = normalizeAiBudget(config.budget || {}, { strict: false }).value;
  return {
    // 1.33.0 新增网关场景；旧聚合缺失或未知值按 chat，行为与 1.32.2 一致。
    scene: normalizeAiScene(config.scene),
    modelIds,
    strategy: deps.normalizeAiStrategy(config.strategy),
    failover: config.failover !== false,
    modelWeights: deps.normalizeAiModelWeights(modelIds, config.modelWeights),
    // D8：只有确实配置过预算时才输出 budget，未配置的旧聚合返回结构保持 1.29.1。
    ...(budgetHasConfig(budget) ? { budget } : {}),
  };
}

function normalizeRowConfig(kind, configRaw, deps) {
  let config =
    configRaw && typeof configRaw === 'object' && !Array.isArray(configRaw) ? configRaw : {};
  if (kind === 'profile') {
    // 读取时只做宽松归一化，不因旧数据/成员删除产生噪音；保存前再严格校验。
    config = normalizeProfileConfig(configRaw, { strict: false }).config;
  } else if (kind === 'rules') {
    const ruleType = normalizeRuleType(config.ruleType);
    config = isLegadoRuleType(ruleType)
      ? { ruleType }
      : {
          ruleType,
          behavior: BEHAVIORS.includes(config.behavior) ? config.behavior : 'classical',
          format: FORMATS.includes(config.format) ? config.format : 'text',
        };
  } else if (kind === 'ai') {
    config = normalizeAiRowConfig(config, deps);
  } else if (kind === 'book_source') {
    config = {
      mode: config.mode === 'all' ? 'all' : 'selected',
      resourceIds: Array.isArray(config.resourceIds)
        ? [...new Set(config.resourceIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))]
        : [],
      healthFilter: config.healthFilter === 'reachable' ? 'reachable' : 'all',
    };
  }
  return config;
}

export function mapRowToAggregate(row, deps) {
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
    ruleIds: Array.isArray(ruleIdsRaw) ? ruleIdsRaw.map(Number).filter((n) => n > 0) : [],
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
    accessToken: row.access_token || '',
    enabled: Boolean(row.enabled),
    hidden: Boolean(row.hidden),
    revision: Number(row.revision),
    cachedContent: row.cached_content || '',
    cachedAt: row.cached_at || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
