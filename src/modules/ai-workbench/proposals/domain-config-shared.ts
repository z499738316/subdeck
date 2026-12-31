/*
 * 配置回滚提案域共享投影（Phase 4 批 1，02-ui §4.6 / R-12 / R-13）：
 * - 回滚 diff 顶层 7 键（rollback / counts / lines / fields / impactCounts /
 *   impactAggregates / notes）；fields 元素键用 field（避免复扫键名词根 key）；
 * - 字符串叶子先剥 Cc+Cf 不可见字符再 URL/IPv4 归零；整体经 scanSensitive 复扫，
 *   命中即拒绝生成提案（R-12 失败关闭）；
 * - 影响段计数与 analyze_config_impact 同源（computeConfigImpactRaw），清单 ≤ 20。
 */
import { redactFreeText, scanSensitive } from '../tools/projection.js';
import { stripControlChars } from '../../../shared/version-redaction.js';
import { ROLLBACK_IMPACT_LIMIT } from '../../b3b/resource-references.js';

export const ROLLBACK_DIFF_KEY = 'rollback';
export const ROLLBACK_LINE_LIMIT = 200;
export const ROLLBACK_LINE_CHARS = 200;

export function cleanRollbackText(value: unknown, max: number): string {
  const points = Array.from(
    stripControlChars(String(value ?? ''))
      .replace(/\s+/g, ' ')
      .trim(),
  );
  const capped = points.length > max ? points.slice(0, max).join('') : points.join('');
  return redactFreeText(capped);
}

/** 标题/对象名：Cc+Cf 剥离 + URL/IPv4 归零；命中凭据样式整值省略（避免标题外泄）。 */
export function rollbackTargetName(value: unknown): string {
  const text = cleanRollbackText(value, 60);
  return scanSensitive({ value: text }).length > 0 ? '（已省略）' : text;
}

export function cleanRollbackLine(value: unknown): string {
  const points = Array.from(stripControlChars(String(value ?? '')));
  const capped =
    points.length > ROLLBACK_LINE_CHARS
      ? points.slice(0, ROLLBACK_LINE_CHARS).join('')
      : points.join('');
  return redactFreeText(capped);
}

export interface RollbackLine {
  type: 'add' | 'del';
  text: string;
  sensitive: boolean;
}

export interface RollbackField {
  field: string;
  label: string;
  fromBytes: number;
  toBytes: number;
}

export interface RollbackImpactCounts {
  aggregates: number;
  publicLinks: number;
  hiddenLinks: number;
  cacheEntries: number;
  boundTokens: number;
  aiMappings: number;
  subscriptions: number;
  truncated: boolean;
}

export interface RollbackImpactAggregate {
  id: number;
  name: string;
  kind: string;
  hidden: boolean;
  note: string;
}

export interface RollbackDiffParts {
  rollback: {
    objectType: string;
    objectKind: string;
    fromVersionNo: number;
    toVersionNo: number;
    targetSavedAt: number;
    currentRecorded: boolean;
  };
  counts: {
    added: number;
    removed: number;
    changedFields: number;
    fromBytes: number;
    toBytes: number;
    truncated: boolean;
    redacted: boolean;
  };
  lines: RollbackLine[];
  fields: RollbackField[];
  impactCounts: RollbackImpactCounts;
  impactAggregates: RollbackImpactAggregate[];
  notes: string[];
}

function numberOrZero(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

function impactList(raw: unknown): RollbackImpactAggregate[] {
  const list = Array.isArray(raw) ? (raw as Array<Record<string, unknown>>) : [];
  return list
    .slice(0, ROLLBACK_IMPACT_LIMIT)
    .map((item) => ({
      id: numberOrZero(Number(item.id)),
      name: cleanRollbackText(item.name, 80),
      kind: cleanRollbackText(item.kind, 30),
      hidden: item.hidden === true,
      note: cleanRollbackText(item.note, 80),
    }))
    .sort((a, b) => a.id - b.id);
}

function impactNotes(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : [];
  return list.slice(0, 5).map((note) => cleanRollbackText(note, 120));
}

export function rollbackImpactParts(raw: Record<string, unknown>): {
  impactCounts: RollbackImpactCounts;
  impactAggregates: RollbackImpactAggregate[];
  notes: string[];
} {
  const list = Array.isArray(raw.impactAggregates) ? raw.impactAggregates : [];
  return {
    impactCounts: {
      aggregates: numberOrZero(Number(raw.aggregates)),
      publicLinks: numberOrZero(Number(raw.publicLinks)),
      hiddenLinks: numberOrZero(Number(raw.hiddenLinks)),
      cacheEntries: numberOrZero(Number(raw.cacheEntries)),
      boundTokens: numberOrZero(Number(raw.boundTokens)),
      aiMappings: numberOrZero(Number(raw.aiMappings)),
      subscriptions: numberOrZero(Number(raw.subscriptions)),
      truncated: raw.truncated === true || list.length > ROLLBACK_IMPACT_LIMIT,
    },
    impactAggregates: impactList(list),
    notes: impactNotes(raw.notes),
  };
}

/** 影响面扫描超限（聚合总数超过上限）时的固定摘要片段（批次 9 F5 P2-1）。 */
export const ROLLBACK_IMPACT_UNSCANNED = '影响面未统计（聚合数量超过扫描上限）';

export function rollbackSummary(
  toVersionNo: number,
  impact: RollbackImpactCounts,
  currentRecorded: boolean,
): string {
  const base =
    impact.truncated && impact.aggregates === 0
      ? `回滚到版本 ${toVersionNo} · ${ROLLBACK_IMPACT_UNSCANNED}`
      : `回滚到版本 ${toVersionNo} · 影响 ${impact.aggregates} 个聚合 · 公开链接 ${impact.publicLinks} 条 · 缓存 ${impact.cacheEntries} 条 · 绑定 Token ${impact.boundTokens} 个`;
  return currentRecorded ? base : `${base} · 回滚前内容未留版本记录`;
}

export function buildRollbackDiff(
  header: RollbackDiffParts['rollback'],
  counts: RollbackDiffParts['counts'],
  lines: RollbackLine[],
  fields: RollbackField[],
  impactRaw: Record<string, unknown>,
): RollbackDiffParts {
  const impact = rollbackImpactParts(impactRaw);
  return {
    rollback: header,
    counts,
    lines,
    fields,
    impactCounts: impact.impactCounts,
    impactAggregates: impact.impactAggregates,
    notes: impact.notes,
  };
}

/** R-12 失败关闭：最终 diff（与摘要）必须通过工具同口径复扫；命中即拒绝生成提案。 */
export function rollbackDiffIsSafe(diff: unknown, summary: string): boolean {
  return scanSensitive(diff).length === 0 && scanSensitive({ summary }).length === 0;
}

/** HttpError 类别读取（只读；未知形态返回空串）。 */
export function httpErrorCodeOf(err: unknown): string {
  const extra = (err as { extra?: { code?: unknown } } | null | undefined)?.extra;
  return typeof extra?.code === 'string' ? extra.code : '';
}
