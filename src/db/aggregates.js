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
         access_token, enabled, hidden, revision, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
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
      now,
      now,
    );
}

export function updateAggregateRow(id, value, now) {
  return db
    .prepare(
      `UPDATE aggregates SET
      slug = ?, name = ?, kind = ?, collection = ?, rule_ids = ?, rule_policies = ?,
      options = ?, config = ?, access_token = ?, enabled = ?, hidden = ?,
      revision = revision + 1, cached_content = NULL, cached_at = NULL, updated_at = ?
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
      now,
      Number(id),
    );
}

export function deleteAggregateRow(id) {
  return db.prepare('DELETE FROM aggregates WHERE id = ?').run(Number(id));
}
