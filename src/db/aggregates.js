/*
 * aggregates 行级数据访问（S6-6b-1，自 src/aggregates.js 迁入）。
 *
 * 只做单表行级读写：SQL 文本、占位符数量与顺序、返回形状与 base 逐字一致；
 * 业务映射（rowToAggregate/serialize）与 clearTvboxCache/findAggregateById 的
 * 调用顺序由 src/modules/aggregates/core/ 负责。本文件经 src/db.js 门面导出。
 */
import { db } from './connection.js';

export function listAggregateRows() {
  return db
    .prepare('SELECT * FROM aggregates WHERE hidden = 0 ORDER BY updated_at DESC, id DESC')
    .all();
}

export function findAggregateRowById(id) {
  return db.prepare('SELECT * FROM aggregates WHERE id = ?').get(Number(id));
}

export function findAggregateRowBySlug(slug) {
  return db.prepare('SELECT * FROM aggregates WHERE slug = ?').get(String(slug));
}

export function findAggregateRowBySlugAndKind(slug, kind) {
  return db
    .prepare('SELECT * FROM aggregates WHERE slug = ? AND kind = ?')
    .get(String(slug), String(kind));
}

export function insertAggregateRow(value, now) {
  return db
    .prepare(
      `INSERT INTO aggregates
        (slug, name, kind, collection, rule_ids, rule_policies, options, config,
         access_token, enabled, hidden, revision, expires_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
    )
    .run(
      value.slug,
      value.name,
      value.kind || 'substore',
      value.collection,
      JSON.stringify(value.ruleIds),
      JSON.stringify(value.rulePolicies),
      JSON.stringify(value.options),
      JSON.stringify(value.config || {}),
      value.accessToken || null,
      value.enabled ? 1 : 0,
      value.hidden ? 1 : 0,
      value.expiresAt || null,
      now,
      now,
    );
}

export function updateAggregateRow(id, value, now) {
  // 只有调用方显式传 expiresAt 才改写到期列；缺字段读取库内值补齐，避免把到期清成
  // NULL（永久）造成 fail-open。null 仍表示「清空为永久」（保存入参已归一）。
  const expiresAt =
    value.expiresAt === undefined
      ? (findAggregateRowById(id)?.expires_at ?? null)
      : (value.expiresAt ?? null);
  return db
    .prepare(
      `UPDATE aggregates SET
      slug = ?, name = ?, kind = ?, collection = ?, rule_ids = ?, rule_policies = ?,
      options = ?, config = ?, access_token = ?, enabled = ?, hidden = ?,
      revision = revision + 1, cached_content = NULL, cached_at = NULL, expires_at = ?,
      updated_at = ?
     WHERE id = ?`,
    )
    .run(
      value.slug,
      value.name,
      value.kind || 'substore',
      value.collection,
      JSON.stringify(value.ruleIds),
      JSON.stringify(value.rulePolicies),
      JSON.stringify(value.options),
      JSON.stringify(value.config || {}),
      value.accessToken || null,
      value.enabled ? 1 : 0,
      value.hidden ? 1 : 0,
      expiresAt,
      now,
      Number(id),
    );
}

export function deleteAggregateRow(id) {
  return db.prepare('DELETE FROM aggregates WHERE id = ?').run(Number(id));
}

const EXPIRY_TABLES = new Set(['aggregates', 'mcp_aggregations']);

function assertExpiryTable(table) {
  if (!EXPIRY_TABLES.has(table)) throw new Error(`unsupported expiry table: ${table}`);
}

/** 到期兜底扫描：启用且设置了到期时刻的行（含 hidden=1 的订阅链接聚合）。 */
export function listEnabledExpiringAggregateRows(table) {
  assertExpiryTable(table);
  return db
    .prepare(
      `SELECT id, slug, name, expires_at FROM ${table}
       WHERE enabled = 1 AND expires_at IS NOT NULL`,
    )
    .all();
}

/** 条件改写为关；返回 changes，避免与人工操作竞态时重复写审计。 */
export function disableExpiredAggregateRow(table, id, now) {
  assertExpiryTable(table);
  return db
    .prepare(`UPDATE ${table} SET enabled = 0, updated_at = ? WHERE id = ? AND enabled = 1`)
    .run(String(now), Number(id));
}
