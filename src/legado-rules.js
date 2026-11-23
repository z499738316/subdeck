/**
 * Legado / 阅读 3.x 的文本规则。
 *
 * - replace：替换净化规则（Legado ReplaceRule），用于书源正文净化；
 * - toc：TXT 目录规则（Legado TxtTocRule），用于识别本地 TXT 的章节。
 *
 * 两类规则都通过 legado://import/... 导入，订阅地址返回 JSON 数组。
 * Sub-Deck 只负责 JSON 结构校验、去重和 ID 唯一化，不执行规则本身。
 */
import { HttpError } from './errors.js';
import {
  ensureUniqueRuleIds,
  isLegadoRuleType,
  legadoRuleKey,
  parseLegadoRuleDocument,
} from './modules/legado/rules/index.js';

export {
  LEGADO_RULE_FALLBACK_ID_BASE,
  LEGADO_RULE_MAX,
  LEGADO_RULE_TYPE_REPLACE,
  LEGADO_RULE_TYPE_TOC,
  LEGADO_RULE_TYPES,
  RULE_TYPE_PROXY,
  RULE_TYPES,
  ensureUniqueRuleIds,
  isLegadoRuleType,
  legadoRuleKey,
  legadoRuleLabel,
  normalizeRuleType,
  parseLegadoRuleDocument,
} from './modules/legado/rules/index.js';

export const LEGADO_RULE_CONTENT_TYPE = 'application/json; charset=utf-8';

/** 输出 Legado 可直接导入的格式化 JSON 数组。 */
export function stringifyLegadoRules(items) {
  return `${JSON.stringify(Array.isArray(items) ? items : [], null, 2)}\n`;
}

/** 合并多个同子类型的规则资源，并重新分配唯一 ID。 */
export function mergeLegadoRules(resources, ruleType, { label = '规则聚合' } = {}) {
  if (!isLegadoRuleType(ruleType)) {
    throw new HttpError(400, '未知的 Legado 规则类型');
  }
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

  if (!merged.length) {
    const reason = skipped.length
      ? `${label}没有可用规则：${skipped.map((item) => `${item.name}（${item.reason}）`).join('、')}`
      : `${label}中没有启用中的规则`;
    throw new HttpError(502, reason, { skipped });
  }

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
