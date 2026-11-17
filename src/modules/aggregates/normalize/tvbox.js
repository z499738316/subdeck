/*
 * TVBox 聚合归一化分支（S4-3 从 src/aggregates.js 搬移）：
 * config 依次取 input.config → input.content → existing.config；本机源只告警不阻断。
 */
import { findResourceById } from '../../../db.js';
import { normalizeTvboxSpec } from '../../../tvbox.js';

function warnTvboxCustomResources(config, warnings) {
  for (const id of config.customResourceIds || []) {
    const resource = findResourceById(id);
    if (!resource) {
      warnings.push(`TVBox 源 #${id} 不存在`);
    } else if (resource.kind !== 'tvbox_json') {
      warnings.push(`「${resource.name}」不是 TVBox 源`);
    } else if (!resource.enabled) {
      warnings.push(`TVBox 源「${resource.name}」已停用，暂不参与聚合`);
    }
  }
}

export function normalizeTvbox(input, existing, ctx) {
  const { errors, warnings } = ctx;
  let rawConfig = input.config ?? input.content ?? existing?.config ?? {};
  if (typeof rawConfig === 'string') {
    try {
      rawConfig = JSON.parse(rawConfig);
    } catch (err) {
      errors.push(`TVBox 聚合配置不是合法 JSON：${err.message}`);
      rawConfig = {};
    }
  }
  if (!rawConfig || typeof rawConfig !== 'object' || Array.isArray(rawConfig)) {
    errors.push('TVBox 聚合配置必须是一个 JSON 对象');
    rawConfig = {};
  }
  const parsed = normalizeTvboxSpec(rawConfig);
  errors.push(...parsed.errors);
  warnings.push(...parsed.warnings);
  ctx.config = parsed.value;
  warnTvboxCustomResources(ctx.config, warnings);
  ctx.ruleIds = [];
  ctx.rulePolicies = {};
  ctx.options = {};
  ctx.collection = existing?.collection || '';
}
