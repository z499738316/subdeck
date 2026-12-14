/*
 * TVBox 聚合归一化分支（S4-3 从 src/aggregates.js 搬移）：
 * config 依次取 input.config → input.content → existing.config；本机源只告警不阻断。
 */
import type {
  AggregateNormalizeInputLike,
  ExistingAggregateLike,
  NormalizeContext,
} from './common.js';

interface TvboxConfigLike {
  customResourceIds?: unknown[];
  [key: string]: unknown;
}

function warnTvboxCustomResources(
  config: TvboxConfigLike,
  warnings: string[],
  ctx: NormalizeContext,
): void {
  for (const id of config.customResourceIds || []) {
    const resource = ctx.deps.findResourceById(id);
    if (!resource) {
      warnings.push(`TVBox 源 #${id} 不存在`);
    } else if (resource.kind !== 'tvbox_json') {
      warnings.push(`「${resource.name}」不是 TVBox 源`);
    } else if (!resource.enabled) {
      warnings.push(`TVBox 源「${resource.name}」停用，暂不参与聚合`);
    }
  }
}

export function normalizeTvbox(
  input: AggregateNormalizeInputLike,
  existing: ExistingAggregateLike | null,
  ctx: NormalizeContext,
): void {
  const { errors, warnings } = ctx;
  let rawConfig: unknown = input.config ?? input.content ?? existing?.config ?? {};
  if (typeof rawConfig === 'string') {
    try {
      rawConfig = JSON.parse(rawConfig);
    } catch (err) {
      const error = err as { message?: string } | null | undefined;
      errors.push(`TVBox 聚合配置不是合法 JSON：${error?.message}`);
      rawConfig = {};
    }
  }
  if (!rawConfig || typeof rawConfig !== 'object' || Array.isArray(rawConfig)) {
    errors.push('TVBox 聚合配置必须是一个 JSON 对象');
    rawConfig = {};
  }
  const parsed = ctx.deps.normalizeTvboxSpec(rawConfig);
  errors.push(...parsed.errors);
  warnings.push(...parsed.warnings);
  ctx.config = parsed.value || {};
  warnTvboxCustomResources(ctx.config, warnings, ctx);
  ctx.ruleIds = [];
  ctx.rulePolicies = {};
  ctx.options = {};
  ctx.collection = existing?.collection || '';
}
