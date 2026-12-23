/*
 * B3b aggregates 列表下推查询（体检 A3-②，01 裁决二：SQL 定集合、JS 定搜索）：
 * 排除隐藏行、kind（substore 含未知类型残留行）、enabled、排序、分页、计数全部下推 SQL；
 * 搜索词判定留在 JS（见 views.listPage）。全部参数绑定，无字符串拼接值。
 * 独立叶子文件：只被 repository 装配引用，不反向依赖视图层。
 */
import { AGGREGATE_KINDS } from './normalize/constants.js';
import type { PlatformDatabase, SqlValue } from '../../../types/db.js';
import type { AggregateRow, AggregateSearchRow, ListRowFilter } from './repository.js';

export const AGGREGATE_COLUMNS =
  'id, slug, name, collection, rule_ids, rule_policies, options, access_token, access_keys_migrated, enabled, revision, expires_at, created_at, updated_at, kind, config, hidden';

export function listFilterSql(filter: ListRowFilter): { where: string; params: SqlValue[] } {
  let where = ' WHERE hidden = 0';
  const params: SqlValue[] = [];
  if (filter.kind) {
    // kind=substore 同时命中未知类型的残留行（effectiveKind 归订阅聚合）
    if (filter.kind === 'substore') {
      where += ` AND (kind = ? OR kind NOT IN (${AGGREGATE_KINDS.map(() => '?').join(', ')}))`;
      params.push(filter.kind, ...AGGREGATE_KINDS);
    } else {
      where += ' AND kind = ?';
      params.push(filter.kind);
    }
  }
  if (filter.enabled === 'on') where += ' AND enabled = 1';
  else if (filter.enabled === 'off') where += ' AND enabled = 0';
  return { where, params };
}

function countListRows(db: PlatformDatabase, filter: ListRowFilter): number {
  const { where, params } = listFilterSql(filter);
  const row = db.prepare(`SELECT COUNT(*) AS n FROM aggregates${where}`).get(...params) as {
    n: number;
  };
  return Number(row.n) || 0;
}

function listPageRows(
  db: PlatformDatabase,
  filter: ListRowFilter,
  limit: number,
  offset: number,
): AggregateRow[] {
  const { where, params } = listFilterSql(filter);
  return db
    .prepare(
      `SELECT ${AGGREGATE_COLUMNS} FROM aggregates${where} ORDER BY updated_at DESC, id DESC LIMIT ? OFFSET ?`,
    )
    .all(...params, limit, offset) as AggregateRow[];
}

function listSearchCandidates(db: PlatformDatabase, filter: ListRowFilter): AggregateSearchRow[] {
  const { where, params } = listFilterSql(filter);
  return db
    .prepare(
      `SELECT id, name, slug, kind, config, enabled FROM aggregates${where} ORDER BY updated_at DESC, id DESC`,
    )
    .all(...params) as AggregateSearchRow[];
}

function countListKinds(db: PlatformDatabase): Record<string, number> {
  const rows = db
    .prepare('SELECT kind, COUNT(*) AS n FROM aggregates WHERE hidden = 0 GROUP BY kind')
    .all() as Array<{ kind: string; n: number }>;
  const out: Record<string, number> = {};
  for (const row of rows) out[String(row.kind)] = Number(row.n) || 0;
  return out;
}

function countListEnabled(db: PlatformDatabase): number {
  const row = db
    .prepare('SELECT COUNT(*) AS n FROM aggregates WHERE hidden = 0 AND enabled = 1')
    .get() as { n: number };
  return Number(row.n) || 0;
}

function listExpiryRows(db: PlatformDatabase): Array<{ enabled: number; expires_at: string }> {
  return db
    .prepare(
      'SELECT enabled, expires_at FROM aggregates WHERE hidden = 0 AND expires_at IS NOT NULL',
    )
    .all() as Array<{ enabled: number; expires_at: string }>;
}

/** 列表下推查询集：顶层 (db, ...) 形态，由 repository 的 bindRepo 展开注册。 */
export const aggregateListQueries = {
  countListRows,
  listPageRows,
  listSearchCandidates,
  countListKinds,
  countListEnabled,
  listExpiryRows,
};
