/* B3b aggregates 3.0 repository（聚合主表）：显式列、参数绑定、无 cached_*。 */
import { allocateSlug } from '../../../shared/slug.js';
import { bindRepo } from './bind.js';

export function parseJson(value, fallback) {
  try {
    const parsed = JSON.parse(value ?? '');
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

export function parseJsonArray(value) {
  const parsed = parseJson(value, []);
  return Array.isArray(parsed) ? parsed : [];
}

const AGGREGATE_COLUMNS =
  'id, slug, name, collection, rule_ids, rule_policies, options, access_token, access_keys_migrated, enabled, revision, expires_at, created_at, updated_at, kind, config, hidden';

function listRows(db) {
  return db
    .prepare(
      `SELECT ${AGGREGATE_COLUMNS} FROM aggregates WHERE hidden = 0 ORDER BY updated_at DESC, id DESC`,
    )
    .all();
}

function findRowById(db, id) {
  return (
    db.prepare(`SELECT ${AGGREGATE_COLUMNS} FROM aggregates WHERE id = ?`).get(Number(id)) || null
  );
}

function findRowBySlug(db, slug) {
  return (
    db.prepare(`SELECT ${AGGREGATE_COLUMNS} FROM aggregates WHERE slug = ?`).get(String(slug)) ||
    null
  );
}

function slugTaken(db, slug, { excludeId = null } = {}) {
  const aggregate = db
    .prepare('SELECT id FROM aggregates WHERE slug = ? AND id <> ?')
    .get(String(slug), excludeId === null ? -1 : Number(excludeId));
  if (aggregate) return true;
  return Boolean(db.prepare('SELECT id FROM resources WHERE slug = ?').get(String(slug)));
}

function insertAggregate(db, value) {
  const now = value.now;
  const result = db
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
      value.collection || '',
      JSON.stringify(value.ruleIds || []),
      JSON.stringify(value.rulePolicies || {}),
      JSON.stringify(value.options || {}),
      JSON.stringify(value.config || {}),
      value.accessToken || null,
      value.enabled ? 1 : 0,
      value.hidden ? 1 : 0,
      value.expiresAt ?? null,
      now,
      now,
    );
  return Number(result.lastInsertRowid);
}

function updateAggregateCas(db, id, expectedRevision, value, now) {
  return db
    .prepare(
      `UPDATE aggregates SET
        slug = ?, name = ?, kind = ?, collection = ?, rule_ids = ?, rule_policies = ?,
        options = ?, config = ?, access_token = ?, enabled = ?, hidden = ?,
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
      value.accessToken || null,
      value.enabled ? 1 : 0,
      value.hidden ? 1 : 0,
      value.expiresAt ?? null,
      now,
      Number(id),
      Number(expectedRevision),
    );
}

function setEnabledCas(db, id, expectedRevision, enabled, now) {
  return db
    .prepare(
      'UPDATE aggregates SET enabled = ?, revision = revision + 1, updated_at = ? WHERE id = ? AND revision = ?',
    )
    .run(enabled ? 1 : 0, now, Number(id), Number(expectedRevision));
}

function updateConfigCas(db, id, expectedRevision, config, now) {
  return db
    .prepare(
      'UPDATE aggregates SET config = ?, revision = revision + 1, updated_at = ? WHERE id = ? AND revision = ?',
    )
    .run(JSON.stringify(config || {}), now, Number(id), Number(expectedRevision));
}

/*
 * A14 只更新 config.budget：用 SQLite JSON 原子字段更新，避免整份 config
 * 读-改-写覆盖并发写入的其他配置键；revision 仍是 CAS 前置条件。
 * config 非法 JSON 时按空对象处理，防止一条坏行让预算更新永久失败。
 */
function updateBudgetCas(db, id, expectedRevision, budgetValue, hasBudget, now) {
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

function deleteAggregateCas(db, id, expectedRevision) {
  return db
    .prepare('DELETE FROM aggregates WHERE id = ? AND revision = ?')
    .run(Number(id), Number(expectedRevision));
}

function transaction(db, fn) {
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

function allocateSubscriptionSlug(db) {
  return allocateSlug({ prefix: 'sub', exists: (candidate) => slugTaken(db, candidate) });
}

export function createAggregateRepository(db) {
  if (!db) throw new Error('createAggregateRepository 需要 db');
  return bindRepo(db, {
    listRows,
    findRowById,
    findRowBySlug,
    slugTaken,
    insertAggregate,
    updateAggregateCas,
    setEnabledCas,
    updateConfigCas,
    updateBudgetCas,
    deleteAggregateCas,
    transaction,
    allocateSubscriptionSlug,
  });
}
