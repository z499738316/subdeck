/*
 * 规则聚合内容生成（纯实现）：deps 提供 findResourceById / BEHAVIORS / FORMATS。
 * 旧 wrapper（./rules-content.js）注入旧 db/门面实现。
 */
import { normalizeRuleProviderYaml } from '../../../proxy/service.js';
import { normalizeClassicalRuleLine } from '../../../proxy/rules-normalize.js';
import {
  RULE_TYPE_PROXY,
  isLegadoRuleType,
  legadoRuleLabel,
  normalizeRuleType,
} from '../../../legado/rules/index.js';

import { mergeLegadoRules } from '../../../legado/rules/merge.js';
import { HttpError } from '../../../../infra/errors.js';
import { comment } from './yaml.js';

interface RulesAggregateInput {
  name?: unknown;
  ruleIds?: unknown[];
  updatedAt?: string;
  config?: Record<string, unknown>;
}

interface RulesResource {
  id?: unknown;
  kind?: unknown;
  name?: unknown;
  ruleType?: unknown;
  behavior?: unknown;
  enabled?: unknown;
  content?: unknown;
  updatedAt?: string;
}

interface RulesContentDeps {
  findResourceById(id: unknown): RulesResource | null;
  BEHAVIORS: unknown[];
  FORMATS: unknown[];
}

interface SkippedRuleMember {
  name?: unknown;
  reason: string;
}

interface IncludedRuleMember {
  name?: unknown;
  rules: number;
}

interface CollectedProxyRules {
  lines: string[];
  included: IncludedRuleMember[];
  skipped: SkippedRuleMember[];
  duplicates: number;
  lastModified: number;
}

export interface RulesContentResult {
  content: string;
  contentType: string;
  lastModified: unknown;
  stats: Record<string, unknown>;
  skipped: SkippedRuleMember[];
  warnings: string[];
}

// base 在调用处多传了一个未被使用的 deps；该断言只在类型层补齐调用签名，
// 编译后擦除，dist 调用表达式与 base 逐节点一致。
interface FormatProxyRulesWithDeps {
  (
    aggregate: RulesAggregateInput,
    options: { behavior: unknown; format: unknown },
    collected: CollectedProxyRules,
    deps?: RulesContentDeps,
  ): RulesContentResult;
}

function buildLegadoRulesResult(
  aggregate: RulesAggregateInput,
  ruleType: unknown,
  deps: RulesContentDeps,
): RulesContentResult {
  const typeLabel = legadoRuleLabel(ruleType);
  const resources: RulesResource[] = [];
  for (const id of aggregate.ruleIds || []) {
    const resource = deps.findResourceById(id);
    if (resource && resource.kind === 'rules' && resource.ruleType === ruleType) {
      resources.push(resource);
    }
  }
  const result = mergeLegadoRules(resources, ruleType, {
    label: `${typeLabel}聚合「${aggregate.name || '未命名'}」`,
  });
  const skipped: SkippedRuleMember[] = result.skipped || [];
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

function collectProxyRules(
  aggregate: RulesAggregateInput,
  behavior: unknown,
  deps: RulesContentDeps,
): CollectedProxyRules {
  const lines: string[] = [];
  const seen = new Set<string>();
  const included: IncludedRuleMember[] = [];
  const skipped: SkippedRuleMember[] = [];
  let duplicates = 0;
  let lastModified = Date.parse(aggregate.updatedAt || '') || 0;

  for (const id of aggregate.ruleIds || []) {
    const resource = deps.findResourceById(id);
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
      // classical 输出前先规范化简写行（+.domain/裸域名/裸 IP/CIDR）；domain/ipcidr 与合法行不变。
      const normalized = behavior === 'classical' ? normalizeClassicalRuleLine(trimmed) : trimmed;
      if (seen.has(normalized)) {
        duplicates += 1;
        continue;
      }
      seen.add(normalized);
      lines.push(normalized);
      added += 1;
    }
    included.push({ name: resource.name, rules: added });
  }

  return { lines, included, skipped, duplicates, lastModified };
}

function requireProxyRuleLines(collected: CollectedProxyRules): void {
  if (collected.lines.length) return;
  const reason = collected.skipped.length
    ? `没有可用的代理规则：${collected.skipped
        .map((item) => `${item.name}（${item.reason}）`)
        .join('、')}`
    : '代理规则聚合中没有启用中的规则';
  throw new HttpError(502, reason, { skipped: collected.skipped });
}

function formatProxyRules(
  aggregate: RulesAggregateInput,
  { behavior, format }: { behavior: unknown; format: unknown },
  collected: CollectedProxyRules,
): RulesContentResult {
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
export function buildRulesAggregateContentWithDeps(
  aggregate: RulesAggregateInput,
  deps: RulesContentDeps,
): RulesContentResult {
  const config: Record<string, unknown> = aggregate.config || {};
  const ruleType = normalizeRuleType(config.ruleType);
  if (isLegadoRuleType(ruleType)) {
    return buildLegadoRulesResult(aggregate, ruleType, deps);
  }

  const behavior = deps.BEHAVIORS.includes(config.behavior) ? config.behavior : 'classical';
  const format = deps.FORMATS.includes(config.format) ? config.format : 'text';
  return (formatProxyRules as FormatProxyRulesWithDeps)(
    aggregate,
    { behavior, format },
    collectProxyRules(aggregate, behavior, deps),
    deps,
  );
}

function splitLines(content: unknown): string[] {
  if (!content) return [];
  return String(content).replace(/\r\n?/g, '\n').split('\n');
}

function isRuleLine(line: string): boolean {
  const text = line.trim();
  return Boolean(text) && !text.startsWith('#') && !text.startsWith('//') && !text.startsWith(';');
}
