/**
 * MCP 资源/聚合/成员 DB 行查询与 slug 存在性检查（S6-3 自 src/mcp.js 原样移出，
 * owner=src/mcp.js）。全部 prepared statement 参数绑定，表名/列名静态。
 */
import { db } from '../../../db.js';

export function resourceSlugExists(slug, excludeId = null) {
  return Boolean(
    db
      .prepare('SELECT id FROM mcp_servers WHERE slug = ? AND id <> ?')
      .get(slug, excludeId === null ? -1 : excludeId),
  );
}

export function aggregationSlugExists(slug, excludeId = null) {
  return Boolean(
    db
      .prepare('SELECT id FROM mcp_aggregations WHERE slug = ? AND id <> ?')
      .get(slug, excludeId === null ? -1 : excludeId),
  );
}

export function listMcpResourceRows() {
  return db.prepare('SELECT * FROM mcp_servers ORDER BY id ASC').all();
}

export function getMcpResourceRow(id) {
  const numeric = Number(id);
  return Number.isInteger(numeric) && numeric > 0
    ? db.prepare('SELECT * FROM mcp_servers WHERE id = ?').get(numeric) || null
    : null;
}

export function getMcpResourceBySlug(slug) {
  return db.prepare('SELECT * FROM mcp_servers WHERE slug = ?').get(String(slug || '')) || null;
}

export function listAggregationRows() {
  return db.prepare('SELECT * FROM mcp_aggregations ORDER BY id ASC').all();
}

export function getAggregationRow(id) {
  const numeric = Number(id);
  return Number.isInteger(numeric) && numeric > 0
    ? db.prepare('SELECT * FROM mcp_aggregations WHERE id = ?').get(numeric) || null
    : null;
}

export function getAggregationBySlug(slug) {
  return (
    db.prepare('SELECT * FROM mcp_aggregations WHERE slug = ?').get(String(slug || '')) || null
  );
}

export function listAggregationServerRows(aggregationId) {
  return db
    .prepare('SELECT * FROM mcp_aggregation_servers WHERE aggregation_id = ? ORDER BY id ASC')
    .all(Number(aggregationId));
}

export function getAggregationServerRow(aggregationId, serverId) {
  return (
    db
      .prepare('SELECT * FROM mcp_aggregation_servers WHERE aggregation_id = ? AND id = ?')
      .get(Number(aggregationId), Number(serverId)) || null
  );
}

export function getAggregationServerBySlug(aggregationId, slug) {
  return (
    db
      .prepare('SELECT * FROM mcp_aggregation_servers WHERE aggregation_id = ? AND slug = ?')
      .get(Number(aggregationId), String(slug || '')) || null
  );
}

export function memberSlugExists(aggregationId, slug, excludeId = null) {
  return Boolean(
    db
      .prepare(
        'SELECT id FROM mcp_aggregation_servers WHERE aggregation_id = ? AND slug = ? AND id <> ?',
      )
      .get(Number(aggregationId), slug, excludeId === null ? -1 : excludeId),
  );
}
