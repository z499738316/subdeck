/* B3b aggregates 3.0 repository（聚合主表）：显式列、参数绑定、无 cached_*。 */
import { HttpError } from '../../../infra/errors.js';
import { allocateSlug } from '../../../shared/slug.js';
import { readPagination, type PageQuery } from '../pagination.js';
import { normalizeSubscriptionNames, subscriptionMemberName } from '../subscription-id.js';
import { legacyAggregatePath } from './links.js';
import { bindRepo } from './bind.js';
import { AGGREGATE_KINDS } from './normalize/constants.js';
import { AGGREGATE_COLUMNS, aggregateListQueries } from './list-queries.js';
import type { PlatformDatabase, SqlRow } from '../../../types/db.js';
import type {
  HiddenLinkEntry,
  HiddenLinkView,
  NodeStatsSummary,
  ResourceRow,
} from './repository-data.js';

export interface AggregateRow extends SqlRow {
  id: number;
  slug: string;
  name: string;
  collection: string;
  rule_ids: string;
  rule_policies: string;
  options: string;
  access_token: string | null;
  access_keys_migrated: number;
  enabled: number;
  revision: number;
  expires_at: string | null;
  created_at: string;
  updated_at: string;
  kind: string;
  config: string;
  hidden: number;
}

export interface AggregateWriteValue {
  slug: string;
  name: string;
  kind?: string;
  collection?: string;
  ruleIds?: unknown[];
  rulePolicies?: Record<string, unknown> | null;
  options?: Record<string, unknown> | null;
  config?: Record<string, unknown>;
  accessToken?: string | null;
  enabled?: unknown;
  hidden?: unknown;
  expiresAt?: string | null;
}

export interface AggregateInsertValue extends AggregateWriteValue {
  now: string;
}

export interface CasResult {
  changes?: number | bigint;
  lastInsertRowid?: number | bigint;
}

export interface AggregateSnapshotWriteValue {
  config?: Record<string, unknown>;
  ruleIds?: unknown[];
  options?: Record<string, unknown>;
  rulePolicies?: Record<string, unknown>;
}

export function parseJson(value: string | null | undefined, fallback: unknown) {
  try {
    const parsed = JSON.parse(value ?? '');
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

export function parseJsonArray(value: string | null | undefined): unknown[] {
  const parsed = parseJson(value, []);
  return Array.isArray(parsed) ? parsed : [];
}

export function aggregateSubscriptionNames(
  aggregate: { config?: Record<string, unknown> | null } | null | undefined,
): string[] {
  return normalizeSubscriptionNames(aggregate?.config?.subscriptions);
}

export function hiddenLinkMap(entries: HiddenLinkEntry[]): Map<string, HiddenLinkView[]> {
  const map = new Map<string, HiddenLinkView[]>();
  for (const entry of entries) {
    for (const name of entry.subscriptionNames) {
      const list = map.get(name) || [];
      if (!list.includes(entry.link)) list.push(entry.link);
      map.set(name, list);
    }
  }
  return map;
}

function ruleEntryId(entry: unknown): { type: 'resource' | 'aggregate'; id: number } | null {
  if (typeof entry === 'number' || (typeof entry === 'string' && /^\d+$/.test(entry.trim()))) {
    const id = Number(entry);
    return Number.isInteger(id) && id > 0 ? { type: 'resource', id } : null;
  }
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  const record = entry as Record<string, unknown>;
  const id = Number(record.id);
  if (!Number.isInteger(id) || id <= 0) return null;
  return { type: record.type === 'aggregate' ? 'aggregate' : 'resource', id };
}

export function collectProfileRuleIds(config: { rules?: unknown } | null | undefined) {
  const resourceIds: number[] = [];
  const aggregateIds: number[] = [];
  for (const entry of Array.isArray(config?.rules) ? config.rules : []) {
    const hit = ruleEntryId(entry);
    if (!hit) continue;
    const list = hit.type === 'aggregate' ? aggregateIds : resourceIds;
    if (!list.includes(hit.id)) list.push(hit.id);
  }
  return { resourceIds, aggregateIds };
}

export interface ListPageQuery {
  kind: string;
  q: string;
  enabled?: string;
  page: number;
  pageSize: number;
}

/** 列表 SQL 下推的行筛选（kind/enabled），搜索词判定仍留在 JS。 */
export interface ListRowFilter {
  kind: string;
  enabled?: string;
}

/** 列表搜索判定所需的最小列集（matchesListQuery 只用这些列）。 */
export type AggregateSearchRow = Pick<
  AggregateRow,
  'id' | 'name' | 'slug' | 'kind' | 'config' | 'enabled'
>;

export interface AggregateListQuery extends PageQuery {
  kind?: unknown;
  q?: unknown;
  enabled?: unknown;
}

const LIST_KIND_SET: ReadonlySet<string> = new Set(AGGREGATE_KINDS);

export function badKind(): HttpError {
  return new HttpError(422, '请求参数校验未通过', {
    code: 'validation_failed',
    fieldErrors: [{ path: 'body.kind', message: '未知的聚合类型' }],
  });
}

function invalidListParam(field: string, message: string): never {
  throw new HttpError(422, '请求参数校验未通过', {
    code: 'validation_failed',
    fieldErrors: [{ path: `query.${field}`, message }],
  });
}

export function parseAggregateListQuery(query: AggregateListQuery = {}) {
  const { page, pageSize } = readPagination(query);
  const kind = String(query.kind || '').trim();
  if (kind && !LIST_KIND_SET.has(kind)) throw badKind();
  const enabled = String(query.enabled || '').trim();
  if (enabled && !['all', 'on', 'off'].includes(enabled)) {
    invalidListParam('enabled', '只能是 all/on/off');
  }
  const q = String(query.q || '')
    .trim()
    .slice(0, 100);
  return { kind, q, enabled: enabled === 'all' ? '' : enabled, page, pageSize };
}

export interface ListPageNeeds {
  resourceIds: Set<number>;
  aggregateIds: Set<number>;
  substoreIds: number[];
  tvboxIds: number[];
  needBookSources: boolean;
  needStates: boolean;
}

export function effectiveKind(
  ctx: { deps: { AGGREGATE_KINDS: readonly string[] } },
  row: AggregateSearchRow,
): string {
  return ctx.deps.AGGREGATE_KINDS.includes(row.kind) ? row.kind : 'substore';
}

function validSearchName(name: string): boolean {
  if (!name || Array.from(name).length > 128) return false;
  for (const char of name) {
    const code = char.codePointAt(0) || 0;
    if (code <= 0x1f || code === 0x7f || char === ',') return false;
  }
  return true;
}

function profileSearchSubscriptions(config: Record<string, unknown>): string[] {
  const raw = Array.isArray(config.subscriptions) ? config.subscriptions.slice(0, 20) : [];
  const names: string[] = [];
  for (const item of raw) {
    const value = subscriptionMemberName(item);
    if (validSearchName(value) && !names.includes(value)) names.push(value);
  }
  return names;
}

function listSearchText(
  ctx: { deps: { AGGREGATE_KINDS: readonly string[] } },
  row: AggregateSearchRow,
): string {
  const kind = effectiveKind(ctx, row);
  const config = parseJson(row.config, {}) as Record<string, unknown>;
  const path = legacyAggregatePath({ slug: row.slug, kind, config });
  const names =
    kind === 'profile'
      ? profileSearchSubscriptions(config)
      : aggregateSubscriptionNames({ config });
  return [row.name, row.slug, path, ...names].join('\n');
}

export function matchesListQuery(
  ctx: { deps: { AGGREGATE_KINDS: readonly string[] } },
  row: AggregateSearchRow,
  query: ListPageQuery,
): boolean {
  if (query.kind && effectiveKind(ctx, row) !== query.kind) return false;
  if (query.enabled === 'on' && !row.enabled) return false;
  if (query.enabled === 'off' && row.enabled) return false;
  const needle = query.q.toLowerCase();
  return !needle || listSearchText(ctx, row).toLowerCase().includes(needle);
}

function addPositiveId(set: Set<number>, value: unknown): void {
  const id = Number(value);
  if (Number.isInteger(id) && id > 0) set.add(id);
}

function collectProfileRuleNeeds(config: Record<string, unknown>, needs: ListPageNeeds): void {
  const rules = Array.isArray(config.rules) ? config.rules : [];
  for (const entry of rules) {
    const hit = ruleEntryId(entry);
    if (!hit) continue;
    addPositiveId(hit.type === 'aggregate' ? needs.aggregateIds : needs.resourceIds, hit.id);
  }
}

function collectAiNeeds(config: Record<string, unknown>, needs: ListPageNeeds): void {
  for (const target of Array.isArray(config.targets) ? config.targets : []) {
    if (target && typeof target === 'object') {
      addPositiveId(needs.resourceIds, (target as Record<string, unknown>).resourceId);
    }
  }
  for (const id of Array.isArray(config.modelIds) ? config.modelIds : []) {
    addPositiveId(needs.resourceIds, id);
  }
}

export function collectRowNeeds(
  ctx: { deps: { AGGREGATE_KINDS: readonly string[] } },
  row: AggregateRow,
  needs: ListPageNeeds,
): void {
  const id = Number(row.id);
  const kind = effectiveKind(ctx, row);
  const config = parseJson(row.config, {}) as Record<string, unknown>;
  if (kind === 'profile') {
    needs.needStates = true;
    collectProfileRuleNeeds(config, needs);
  } else if (kind === 'rules') {
    for (const ruleId of parseJsonArray(row.rule_ids)) addPositiveId(needs.resourceIds, ruleId);
  } else if (kind === 'ai') {
    collectAiNeeds(config, needs);
  } else if (kind === 'file') {
    for (const rid of Array.isArray(config.resourceIds) ? config.resourceIds : []) {
      addPositiveId(needs.resourceIds, rid);
    }
  } else if (kind === 'tvbox') {
    needs.tvboxIds.push(id);
    const ids = Array.isArray(config.customResourceIds) ? config.customResourceIds : [];
    for (const rid of ids) addPositiveId(needs.resourceIds, rid);
  } else if (kind === 'book_source') {
    needs.needBookSources = true;
  } else if (kind === 'substore') {
    needs.substoreIds.push(id);
  }
}

export { AGGREGATE_COLUMNS };

function findRowById(db: PlatformDatabase, id: unknown): AggregateRow | null {
  return (
    (db
      .prepare(`SELECT ${AGGREGATE_COLUMNS} FROM aggregates WHERE id = ?`)
      .get(Number(id)) as AggregateRow) || null
  );
}

function findRowBySlug(db: PlatformDatabase, slug: unknown): AggregateRow | null {
  return (
    (db
      .prepare(`SELECT ${AGGREGATE_COLUMNS} FROM aggregates WHERE slug = ?`)
      .get(String(slug)) as AggregateRow) || null
  );
}

function slugTaken(
  db: PlatformDatabase,
  slug: unknown,
  { excludeId = null }: { excludeId?: unknown } = {},
): boolean {
  const aggregate = db
    .prepare('SELECT id FROM aggregates WHERE slug = ? AND id <> ?')
    .get(String(slug), excludeId === null ? -1 : Number(excludeId));
  if (aggregate) return true;
  return Boolean(db.prepare('SELECT id FROM resources WHERE slug = ?').get(String(slug)));
}

function insertAggregate(db: PlatformDatabase, value: AggregateInsertValue): number {
  const now = value.now;
  const result = db
    .prepare(
      `INSERT INTO aggregates
        (slug, name, kind, collection, rule_ids, rule_policies, options, config,
         enabled, hidden, revision, expires_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
    )
    .run(
      value.slug,
      value.name,
      value.kind || 'substore',
      value.collection || '',
      JSON.stringify(value.ruleIds || []),
      JSON.stringify(value.rulePolicies || {}),
      JSON.stringify(value.options || {}),
      JSON.stringify(value.config || {}),
      value.enabled ? 1 : 0,
      value.hidden ? 1 : 0,
      value.expiresAt ?? null,
      now,
      now,
    );
  return Number(result.lastInsertRowid);
}

function updateAggregateCas(
  db: PlatformDatabase,
  id: unknown,
  expectedRevision: unknown,
  value: AggregateWriteValue,
  now: string,
): CasResult {
  return db
    .prepare(
      `UPDATE aggregates SET
        slug = ?, name = ?, kind = ?, collection = ?, rule_ids = ?, rule_policies = ?,
        options = ?, config = ?, enabled = ?, hidden = ?,
        revision = revision + 1, expires_at = ?, updated_at = ?
       WHERE id = ? AND revision = ?`,
    )
    .run(
      value.slug,
      value.name,
      value.kind || 'substore',
      value.collection || '',
      JSON.stringify(value.ruleIds || []),
      JSON.stringify(value.rulePolicies || {}),
      JSON.stringify(value.options || {}),
      JSON.stringify(value.config || {}),
      value.enabled ? 1 : 0,
      value.hidden ? 1 : 0,
      value.expiresAt ?? null,
      now,
      Number(id),
      Number(expectedRevision),
    );
}

function setEnabledCas(
  db: PlatformDatabase,
  id: unknown,
  expectedRevision: unknown,
  enabled: unknown,
  now: string,
): CasResult {
  return db
    .prepare(
      'UPDATE aggregates SET enabled = ?, revision = revision + 1, updated_at = ? WHERE id = ? AND revision = ?',
    )
    .run(enabled ? 1 : 0, now, Number(id), Number(expectedRevision));
}

function updateSnapshotCas(
  db: PlatformDatabase,
  id: unknown,
  expectedRevision: unknown,
  value: AggregateSnapshotWriteValue,
  now: string,
): CasResult {
  return db
    .prepare(
      `UPDATE aggregates SET
        config = ?, rule_ids = ?, rule_policies = ?, options = ?,
        revision = revision + 1, updated_at = ?
       WHERE id = ? AND revision = ?`,
    )
    .run(
      JSON.stringify(value.config || {}),
      JSON.stringify(value.ruleIds || []),
      JSON.stringify(value.rulePolicies || {}),
      JSON.stringify(value.options || {}),
      now,
      Number(id),
      Number(expectedRevision),
    );
}

/*
 * A14 只更新 config.budget：用 SQLite JSON 原子字段更新，避免整份 config
 * 读-改-写覆盖并发写入的其他配置键；revision 仍是 CAS 前置条件。
 * config 非法 JSON 时按空对象处理，防止一条坏行让预算更新永久失败。
 */
function updateBudgetCas(
  db: PlatformDatabase,
  id: unknown,
  expectedRevision: unknown,
  budgetValue: unknown,
  hasBudget: unknown,
  now: string,
): CasResult {
  if (hasBudget) {
    return db
      .prepare(
        `UPDATE aggregates SET
           config = json_set(CASE WHEN json_valid(config) THEN config ELSE '{}' END,
             '$.budget', json(?)),
           revision = revision + 1, updated_at = ?
         WHERE id = ? AND revision = ?`,
      )
      .run(JSON.stringify(budgetValue), now, Number(id), Number(expectedRevision));
  }
  return db
    .prepare(
      `UPDATE aggregates SET
         config = json_remove(CASE WHEN json_valid(config) THEN config ELSE '{}' END, '$.budget'),
         revision = revision + 1, updated_at = ?
       WHERE id = ? AND revision = ?`,
    )
    .run(now, Number(id), Number(expectedRevision));
}

function deleteAggregateCas(
  db: PlatformDatabase,
  id: unknown,
  expectedRevision: unknown,
): CasResult {
  return db
    .prepare('DELETE FROM aggregates WHERE id = ? AND revision = ?')
    .run(Number(id), Number(expectedRevision));
}

export function chunksOf<T>(items: T[], size = 100): T[][] {
  const out: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    out.push(items.slice(index, index + size));
  }
  return out;
}

export function cleanIds(ids: unknown): number[] {
  const list = (Array.isArray(ids) ? ids : []).map(Number);
  return [...new Set(list.filter((id) => Number.isInteger(id) && id > 0))];
}

function findResourceRowsByIds(db: PlatformDatabase, ids: unknown): Map<number, ResourceRow> {
  const out = new Map<number, ResourceRow>();
  for (const group of chunksOf(cleanIds(ids))) {
    const marks = group.map(() => '?').join(',');
    const rows = db
      .prepare(`SELECT * FROM resources WHERE id IN (${marks})`)
      .all(...group) as ResourceRow[];
    for (const row of rows) out.set(Number(row.id), row);
  }
  return out;
}

function findAggregateRowsByIds(db: PlatformDatabase, ids: unknown): Map<number, AggregateRow> {
  const out = new Map<number, AggregateRow>();
  for (const group of chunksOf(cleanIds(ids))) {
    const marks = group.map(() => '?').join(',');
    const rows = db
      .prepare(`SELECT ${AGGREGATE_COLUMNS} FROM aggregates WHERE id IN (${marks})`)
      .all(...group) as AggregateRow[];
    for (const row of rows) out.set(Number(row.id), row);
  }
  return out;
}

function listEnabledUpstreamKeyCounts(db: PlatformDatabase, ids: unknown): Map<number, number> {
  const out = new Map<number, number>();
  for (const group of chunksOf(cleanIds(ids))) {
    const marks = group.map(() => '?').join(',');
    const rows = db
      .prepare(
        `SELECT resource_id, COUNT(*) AS n FROM ai_upstream_keys WHERE enabled = 1 AND resource_id IN (${marks}) GROUP BY resource_id`,
      )
      .all(...group) as Array<{ resource_id: number; n: number }>;
    for (const row of rows) out.set(Number(row.resource_id), Number(row.n) || 0);
  }
  return out;
}

function listLatestNodeStats(db: PlatformDatabase, ids: unknown): Map<number, NodeStatsSummary> {
  const out = new Map<number, NodeStatsSummary>();
  for (const group of chunksOf(cleanIds(ids))) {
    const marks = group.map(() => '?').join(',');
    const rows = db
      .prepare(
        `SELECT aggregate_id, format, stats_at, node_count, partial FROM subscription_node_stats
          WHERE aggregate_id IN (${marks})
          ORDER BY stats_at DESC, CASE format WHEN 'mihomo' THEN 0 ELSE 1 END, id DESC`,
      )
      .all(...group) as Array<{
      aggregate_id: number;
      format: string;
      stats_at: string;
      node_count: number;
      partial: number;
    }>;
    for (const row of rows) {
      const id = Number(row.aggregate_id);
      if (out.has(id)) continue;
      out.set(id, {
        format: String(row.format),
        nodeCount: Number(row.node_count),
        statsAt: String(row.stats_at),
        partial: Boolean(row.partial),
      });
    }
  }
  return out;
}

function transaction<T>(db: PlatformDatabase, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 已回滚 */
    }
    throw err;
  }
}

function allocateSubscriptionSlug(db: PlatformDatabase): string {
  return allocateSlug({ prefix: 'sub', exists: (candidate) => slugTaken(db, candidate) });
}

export function createAggregateRepository(db: PlatformDatabase) {
  if (!db) throw new Error('createAggregateRepository 需要 db');
  return bindRepo(db, {
    // 列表下推查询（01 裁决二）在 list-queries.ts，bindRepo 展开注册。
    ...aggregateListQueries,
    findRowById,
    findRowBySlug,
    slugTaken,
    insertAggregate,
    updateAggregateCas,
    setEnabledCas,
    updateSnapshotCas,
    updateBudgetCas,
    deleteAggregateCas,
    findResourceRowsByIds,
    findAggregateRowsByIds,
    listEnabledUpstreamKeyCounts,
    listLatestNodeStats,
    transaction,
    allocateSubscriptionSlug,
  });
}
