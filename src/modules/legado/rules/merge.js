/*
 * legado-rules 规则聚合实现（S6-6b-3 自 src/legado-rules.js 移出，owner=src/legado-rules.js）。
 *
 * mergeLegadoRules 按原求值顺序/异常文案/返回键序分段：类型校验 → 收集（遍历/跳过/
 * 去重/统计）→ 空结果错误 → ID 唯一化 → 组返回。规则解析/归一化仍由 ./index.js 提供。
 */
import { HttpError } from '../../../infra/errors.js';
import {
  ensureUniqueRuleIds,
  isLegadoRuleType,
  legadoRuleKey,
  parseLegadoRuleDocument,
} from './index.js';

export const LEGADO_RULE_CONTENT_TYPE = 'application/json; charset=utf-8';

/** 输出 Legado 可直接导入的格式化 JSON 数组。 */
export function stringifyLegadoRules(items) {
  return `${JSON.stringify(Array.isArray(items) ? items : [], null, 2)}\n`;
}

function assertLegadoRuleType(ruleType) {
  if (!isLegadoRuleType(ruleType)) {
    throw new HttpError(400, '未知的 Legado 规则类型');
  }
}

/** 按资源顺序收集同子类型规则，重复 key 保留最先出现项；跳过原因逐条保留。 */
function collectLegadoRuleEntries(resources, ruleType) {
  const merged = [];
  const seen = new Set();
  const included = [];
  const skipped = [];
  let duplicates = 0;
  let lastModified = 0;

  for (const resource of resources) {
    if (!resource || resource.kind !== 'rules') continue;
    if (resource.ruleType !== ruleType) {
      skipped.push({ name: resource.name, reason: '规则子类型不一致' });
      continue;
    }
    if (!resource.enabled) {
      skipped.push({ name: resource.name, reason: '已停用' });
      continue;
    }
    const resourceUpdated = Date.parse(resource.updatedAt || '') || 0;
    if (resourceUpdated > lastModified) lastModified = resourceUpdated;

    let parsed;
    try {
      parsed = parseLegadoRuleDocument(resource.content, ruleType);
    } catch (err) {
      skipped.push({ name: resource.name, reason: err.message || '内容无法解析' });
      continue;
    }
    if (parsed.errors.length) {
      skipped.push({ name: resource.name, reason: parsed.errors[0] });
      continue;
    }

    let added = 0;
    for (const item of parsed.items) {
      const key = legadoRuleKey(item, ruleType);
      if (seen.has(key)) {
        duplicates += 1;
        continue;
      }
      seen.add(key);
      merged.push(item);
      added += 1;
    }
    included.push({ name: resource.name, rules: added });
  }

  return { merged, included, skipped, duplicates, lastModified };
}

function throwLegadoRuleMergeError(label, skipped) {
  const reason = skipped.length
    ? `${label}没有可用规则：${skipped.map((item) => `${item.name}（${item.reason}）`).join('、')}`
    : `${label}中没有启用中的规则`;
  throw new HttpError(502, reason, { skipped });
}

/** 合并多个同子类型的规则资源，并重新分配唯一 ID。 */
export function mergeLegadoRules(resources, ruleType, { label = '规则聚合' } = {}) {
  assertLegadoRuleType(ruleType);
  const { merged, included, skipped, duplicates, lastModified } = collectLegadoRuleEntries(
    resources,
    ruleType,
  );
  if (!merged.length) throwLegadoRuleMergeError(label, skipped);

  ensureUniqueRuleIds(merged);
  return {
    content: stringifyLegadoRules(merged),
    contentType: LEGADO_RULE_CONTENT_TYPE,
    lastModified,
    stats: {
      resources: included.length,
      rules: merged.length,
      duplicates,
      skipped: skipped.length,
      ruleType,
    },
    included,
    skipped,
  };
}
