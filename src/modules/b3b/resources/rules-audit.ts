/* 规则审计（批次 6，01 §4.1 #1）：`analyze_mihomo_rules` 只读能力的服务端实现。
 * - 入参只收资源编号：按编号取已保存资源，不接受内容直传（旧行为不保留）；
 * - 审计范围限定规则类资源（kind=rules 且 proxy 规则集）；AI 模型资源不可能命中；
 * - 纯本地计算（analyzeRuleText），无出站、无写；
 * - 出参只含统计与问题位置：不含规则原文/规则 payload、slug（公开路径）、来源地址
 *   与资源内容——不构成内容外泄或推断通道（01 §4.1 裁决红线）。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { analyzeRuleText } from '../../ai-tools/tools/rules-audit.js';
import { findResourceRow, type ResourceRow } from './repository.js';

const RULE_KINDS = new Set(['rules', 'mihomo_rules']);
const RULE_TYPE_SET = new Set(['proxy', 'replace', 'toc']);
const CONTENT_MAX_CHARS = 4 * 1024 * 1024;

type RuleAnalysis = ReturnType<typeof analyzeRuleText>;

/** 能力侧审计结果（found:false 时其余字段为 null/空数组，不带任何资源字段）。 */
export interface RulesAuditForToolResult {
  found: boolean;
  reason: string;
  resource: {
    id: number;
    name: string;
    kind: string;
    ruleType: string;
    enabled: boolean;
    revision: number;
    updatedAt: string;
  } | null;
  stats: {
    lines: number;
    entries: number;
    comments: number;
    blank: number;
    uniqueEntries: number;
    duplicateLines: number;
    conflictCount: number;
    malformedCount: number;
    duplicateGroupsTruncated: boolean;
    conflictsTruncated: boolean;
    malformedTruncated: boolean;
  } | null;
  /** 分布：数组形式（动态键记录会打破契约封闭性断言），按出现次数降序、各取前 20。 */
  typeCounts: Array<{ name: string; count: number }>;
  policyCounts: Array<{ name: string; count: number }>;
  /** 重复组：只留规则类型/策略/行号与条数，不含 payload 文本。 */
  duplicates: Array<{ type: string; policy: string; count: number; lines: number[] }>;
  /** 策略冲突：只留规则类型与各策略行号，不含 payload 文本。 */
  conflicts: Array<{
    type: string;
    policies: Array<{ policy: string; lines: number[] }>;
  }>;
  /** 格式问题行号（不含原文）。 */
  malformedLines: number[];
}

function normalizedRuleType(row: ResourceRow): string {
  const raw = String(row.rule_type || 'proxy');
  return RULE_TYPE_SET.has(raw) ? raw : 'proxy';
}

/** 计数记录 → 降序数组（前 20；analyzeRuleText 已排序截断，这里只转形状）。 */
function countsToArray(counts: Record<string, number>): Array<{ name: string; count: number }> {
  return Object.entries(counts)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([name, count]) => ({ name, count }));
}

function isRulesRow(row: ResourceRow): boolean {
  return RULE_KINDS.has(String(row.kind || ''));
}

function notFound(reason: string): RulesAuditForToolResult {
  return {
    found: false,
    reason,
    resource: null,
    stats: null,
    typeCounts: [],
    policyCounts: [],
    duplicates: [],
    conflicts: [],
    malformedLines: [],
  };
}

/** 按资源编号审计代理规则集；非规则类 / 非 proxy / 空内容一律 found:false。 */
export function rulesAuditForTool(
  db: PlatformDatabase,
  resourceId: unknown,
): RulesAuditForToolResult {
  const row = findResourceRow(db, resourceId);
  if (!row) return notFound('resource_not_found');
  if (!isRulesRow(row)) return notFound('not_rules_resource');
  if (normalizedRuleType(row) !== 'proxy') return notFound('not_proxy_rules');
  const content = String(row.content ?? '');
  if (!content.trim()) return notFound('empty_content');
  if (content.length > CONTENT_MAX_CHARS) return notFound('content_too_large');
  const analysis: RuleAnalysis = analyzeRuleText(content);
  return {
    found: true,
    reason: 'ok',
    resource: {
      id: Number(row.id),
      name: String(row.name ?? ''),
      kind: 'rules',
      ruleType: 'proxy',
      enabled: Boolean(row.enabled),
      revision: Number(row.revision ?? 0),
      updatedAt: String(row.updated_at ?? ''),
    },
    stats: {
      lines: analysis.stats.lines,
      entries: analysis.stats.entries,
      comments: analysis.stats.comments,
      blank: analysis.stats.blank,
      uniqueEntries: analysis.stats.uniqueEntries,
      duplicateLines: analysis.stats.duplicateLines,
      conflictCount: analysis.stats.conflictCount,
      malformedCount: analysis.malformedCount,
      duplicateGroupsTruncated: analysis.stats.duplicatesTruncated,
      conflictsTruncated: analysis.stats.conflictsTruncated,
      malformedTruncated: analysis.stats.malformedTruncated,
    },
    typeCounts: countsToArray(analysis.typeCounts),
    policyCounts: countsToArray(analysis.policyCounts),
    duplicates: analysis.duplicates.map((group) => ({
      type: group.type,
      policy: group.policy,
      count: group.count,
      lines: group.lines,
    })),
    conflicts: analysis.conflicts.map((group) => ({
      type: group.type,
      policies: group.policies.map((entry) => ({ policy: entry.policy, lines: entry.lines })),
    })),
    malformedLines: analysis.malformed.map((entry) => entry.line),
  };
}
