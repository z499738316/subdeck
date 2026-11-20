/*
 * buildRulesAggregateContent 实现（S4-10 从 src/aggregates.js 搬移，函数体按原顺序
 * 拆为 ≤60 行的内部 helper，行为与输出逐字节不变）。
 * 本函数不依赖门面能力，由 src/aggregates.js 直接再导出；本目录只允许
 * src/aggregates.js 引用。
 */
import { findResourceById } from '../../../db.js';
import { BEHAVIORS, FORMATS, isRuleLine, splitLines } from '../../../resources.js';
import { normalizeRuleProviderYaml } from '../../../proxy-rules.js';
import {
  RULE_TYPE_PROXY,
  isLegadoRuleType,
  legadoRuleLabel,
  mergeLegadoRules,
  normalizeRuleType,
} from '../../../legado-rules.js';
import { HttpError } from '../../../errors.js';
import { comment } from './yaml.js';

function buildLegadoRulesResult(aggregate, ruleType) {
  const typeLabel = legadoRuleLabel(ruleType);
  const resources = [];
  for (const id of aggregate.ruleIds || []) {
    const resource = findResourceById(id);
    if (resource && resource.kind === 'rules' && resource.ruleType === ruleType) {
      resources.push(resource);
    }
  }
  const result = mergeLegadoRules(resources, ruleType, {
    label: `${typeLabel}聚合「${aggregate.name || '未命名'}」`,
  });
  const skipped = result.skipped || [];
  return {
    content: result.content,
    contentType: result.contentType,
    lastModified: result.lastModified
      ? new Date(result.lastModified).toISOString()
      : aggregate.updatedAt,
    stats: result.stats,
    skipped,
    warnings: skipped.map((item) => `「${item.name}」${item.reason}，已跳过`),
  };
}

function collectProxyRules(aggregate, behavior) {
  const lines = [];
  const seen = new Set();
  const included = [];
  const skipped = [];
  let duplicates = 0;
  let lastModified = Date.parse(aggregate.updatedAt || '') || 0;

  for (const id of aggregate.ruleIds || []) {
    const resource = findResourceById(id);
    if (
      !resource ||
      resource.kind !== 'rules' ||
      normalizeRuleType(resource.ruleType) !== RULE_TYPE_PROXY
    ) {
      continue;
    }
    if (!resource.enabled) {
      skipped.push({ name: resource.name, reason: '已停用' });
      continue;
    }
    if (resource.behavior !== behavior) {
      skipped.push({ name: resource.name, reason: `behavior 为 ${resource.behavior}` });
      continue;
    }
    const resourceUpdated = Date.parse(resource.updatedAt || '') || 0;
    if (resourceUpdated > lastModified) lastModified = resourceUpdated;

    // 升级前保存的 YAML rule-provider 可能仍是整段 payload；聚合时先
    // 转成逐行规则，避免把 payload: 和 "- ..." 当成有效规则行。
    const yaml = normalizeRuleProviderYaml(resource.content);
    let added = 0;
    for (const line of splitLines(yaml.converted ? yaml.content : resource.content)) {
      if (!isRuleLine(line)) continue;
      const trimmed = line.trim();
      if (seen.has(trimmed)) {
        duplicates += 1;
        continue;
      }
      seen.add(trimmed);
      lines.push(trimmed);
      added += 1;
    }
    included.push({ name: resource.name, rules: added });
  }

  return { lines, included, skipped, duplicates, lastModified };
}

function requireProxyRuleLines(collected) {
  if (collected.lines.length) return;
  const reason = collected.skipped.length
    ? `没有可用的代理规则：${collected.skipped
        .map((item) => `${item.name}（${item.reason}）`)
        .join('、')}`
    : '代理规则聚合中没有启用中的规则';
  throw new HttpError(502, reason, { skipped: collected.skipped });
}

function formatProxyRules(aggregate, { behavior, format }, collected) {
  requireProxyRuleLines(collected);
  const header = [
    '# Sub-Deck 代理规则聚合',
    `# 规则来源：${collected.included.map((item) => comment(item.name)).join('、')}`,
    `# 规则数量：${collected.lines.length}`,
  ];
  const sourceNote = collected.skipped.map(
    (item) => `# 已跳过「${comment(item.name)}」：${comment(item.reason)}`,
  );
  const comments = [...header, ...sourceNote, ''].join('\n');

  let body;
  if (format === 'yaml') {
    body = `${comments}payload:\n${collected.lines
      .map((line) => `  - ${JSON.stringify(line)}`)
      .join('\n')}\n`;
  } else {
    body = `${comments}${collected.lines.join('\n')}\n`;
  }

  return {
    content: body,
    contentType: format === 'yaml' ? 'text/yaml; charset=utf-8' : 'text/plain; charset=utf-8',
    lastModified: collected.lastModified
      ? new Date(collected.lastModified).toISOString()
      : aggregate.updatedAt,
    stats: {
      resources: collected.included.length,
      rules: collected.lines.length,
      duplicates: collected.duplicates,
      skipped: collected.skipped.length,
      behavior,
      format,
    },
    skipped: collected.skipped,
    warnings: collected.skipped.map((item) => `「${item.name}」${item.reason}，已跳过`),
  };
}

/**
 * 合并多条代理规则资源。
 *
 * 聚合配置自身声明 behavior / format；behavior 不一致的资源会被跳过，
 * 因为 classical、domain、ipcidr 三种规则格式不能混在同一个 rule-provider
 * 里。已停用的资源即使之前勾选过，也不会参与本次输出。
 */
export function buildRulesAggregateContent(aggregate) {
  const config = aggregate.config || {};
  const ruleType = normalizeRuleType(config.ruleType);
  if (isLegadoRuleType(ruleType)) {
    return buildLegadoRulesResult(aggregate, ruleType);
  }

  const behavior = BEHAVIORS.includes(config.behavior) ? config.behavior : 'classical';
  const format = FORMATS.includes(config.format) ? config.format : 'text';
  return formatProxyRules(aggregate, { behavior, format }, collectProxyRules(aggregate, behavior));
}
