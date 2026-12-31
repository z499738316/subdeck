/*
 * 聚合 ↔ 资源/聚合反向引用解析（Phase 4 批 1）：
 * - 显式列清单（id/name/kind/hidden/config/rule_ids），绝不读取 slug / access_token；
 * - 反向扫描有界：先取聚合总数，超过 AGGREGATE_SCAN_LIMIT 直接返回截断标记，
 *   不逐行解析全表；清单最多返回 limit 条（调用方按 50/20 再截断）；
 * - 仅纯本地解析，不调用引擎 / Sub-Store / 任何外呼；resource restore 的缓存补清
 *   与 ai-workbench 影响分析共用同一判定，避免两处口径漂移。
 */
import type { PlatformDatabase } from '../../types/db.js';
import { normalizeSubscriptionNames } from './subscription-id.js';
import { collectProfileRuleIds } from './aggregates/repository.js';

export const AGGREGATE_SCAN_LIMIT = 500;
export const IMPACT_REFERENCE_LIMIT = 50;
export const ROLLBACK_IMPACT_LIMIT = 20;

export interface AggregateReferenceRow {
  id: number;
  name: string;
  kind: string;
  hidden: boolean;
  config: Record<string, unknown>;
  ruleIds: unknown[];
}

export interface ResourceReferenceMatch {
  matches: boolean;
  note: string;
  isAiAggregate: boolean;
}

function parseObject(value: unknown): Record<string, unknown> {
  try {
    const parsed = JSON.parse(String(value ?? ''));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function parseArray(value: unknown): unknown[] {
  try {
    const parsed = JSON.parse(String(value ?? ''));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function positiveIds(values: unknown): number[] {
  if (!Array.isArray(values)) return [];
  const out: number[] = [];
  for (const item of values) {
    const id = Number(item);
    if (Number.isSafeInteger(id) && id > 0 && !out.includes(id)) out.push(id);
  }
  return out;
}

function targetResourceId(entry: Record<string, unknown>): number | null {
  const id = Number(entry.resourceId);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function matchesProfileResource(config: Record<string, unknown>, id: number): boolean {
  return collectProfileRuleIds(config).resourceIds.includes(id);
}

function matchesAggregateRule(config: Record<string, unknown>, id: number): boolean {
  const hits = collectProfileRuleIds(config);
  return hits.aggregateIds.includes(id);
}

function matchesAiConfig(config: Record<string, unknown>, id: number): boolean {
  if (Array.isArray(config.modelIds) && positiveIds(config.modelIds).includes(id)) return true;
  const targets = Array.isArray(config.targets) ? config.targets : [];
  for (const target of targets) {
    if (
      target &&
      typeof target === 'object' &&
      targetResourceId(target as Record<string, unknown>) === id
    ) {
      return true;
    }
  }
  return false;
}

/** 资源目标：返回该聚合是否引用该资源与标注。 */
export function aggregateReferencesResource(
  row: AggregateReferenceRow,
  resourceId: number,
  resourceKind: string,
): ResourceReferenceMatch {
  const empty = { matches: false, note: '', isAiAggregate: false };
  if (row.kind === 'profile') {
    return { ...empty, matches: matchesProfileResource(row.config, resourceId) };
  }
  if (row.kind === 'rules') {
    return { ...empty, matches: positiveIds(row.ruleIds).includes(resourceId) };
  }
  if (row.kind === 'ai') {
    return {
      matches: matchesAiConfig(row.config, resourceId),
      note: '',
      isAiAggregate: true,
    };
  }
  if (row.kind === 'file') {
    return { ...empty, matches: positiveIds(row.config.resourceIds).includes(resourceId) };
  }
  if (row.kind === 'tvbox') {
    return {
      ...empty,
      matches: positiveIds(row.config.customResourceIds).includes(resourceId),
    };
  }
  if (row.kind === 'book_source' && resourceKind === 'legado_book_source') {
    return { matches: true, note: '引用全部书源', isAiAggregate: false };
  }
  return empty;
}

/** 聚合目标：仅 profile 聚合通过规则引用其他聚合（roleEntryId 的 aggregate 分支）。 */
export function aggregateReferencesAggregate(
  row: AggregateReferenceRow,
  aggregateId: number,
): boolean {
  if (row.kind !== 'profile') return false;
  return matchesAggregateRule(row.config, aggregateId);
}

export function configuredSubscriptionCount(config: Record<string, unknown>): number {
  return normalizeSubscriptionNames(config?.subscriptions).length;
}

export function aggregateCount(db: PlatformDatabase): number {
  const row = db.prepare('SELECT COUNT(*) AS n FROM aggregates').get() as { n?: unknown };
  return Number(row?.n) || 0;
}

/** 显式列清单 + 有界读取（绝不读取 slug / access_token；超出 limit 由调用方截断）。 */
export function listAggregateReferenceRows(
  db: PlatformDatabase,
  limit: number = AGGREGATE_SCAN_LIMIT,
): AggregateReferenceRow[] {
  const rows = db
    .prepare(
      `SELECT id, name, kind, hidden, config, rule_ids
         FROM aggregates ORDER BY id ASC LIMIT ?`,
    )
    .all(Math.max(1, Math.min(limit, AGGREGATE_SCAN_LIMIT))) as Array<Record<string, unknown>>;
  return rows.map((row) => ({
    id: Number(row.id) || 0,
    name: String(row.name ?? ''),
    kind: String(row.kind ?? ''),
    hidden: Number(row.hidden) === 1,
    config: parseObject(row.config),
    ruleIds: parseArray(row.rule_ids),
  }));
}

/**
 * 资源回滚缓存补清用：返回引用该资源的聚合编号（有界扫描）。
 * 扫描有界：总数超过上限时返回 truncated=true 且 ids 为空（调用方保守清全部缓存）。
 */
export function referencingAggregateIdsForResource(
  db: PlatformDatabase,
  resourceId: number,
  resourceKind: string,
  limit: number = AGGREGATE_SCAN_LIMIT,
): { ids: number[]; total: number; truncated: boolean } {
  const total = aggregateCount(db);
  if (total > limit) return { ids: [], total, truncated: true };
  const rows = listAggregateReferenceRows(db, limit);
  const ids = rows
    .filter((row) => aggregateReferencesResource(row, resourceId, resourceKind).matches)
    .map((row) => row.id);
  return { ids, total, truncated: false };
}
