/*
 * 聚合访问密钥仓库：参数绑定 SQL、事务、默认密钥镜像与统计更新。
 * 只与 aggregate_access_keys / aggregates 两张表交互；不加密、不记录明文。
 */
const KEY_COLUMNS = `id, aggregate_id, name, remark, key_cipher, key_hint, key_digest,
  enabled, is_legacy, last_used_at, request_count,
  quota_enabled, quota_rpm, quota_tpm, quota_concurrency, created_at, updated_at`;

const KEY_ORDER = 'is_legacy DESC, created_at ASC, id ASC';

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

function listRows(db, aggregateId) {
  return db
    .prepare(
      `SELECT ${KEY_COLUMNS} FROM aggregate_access_keys WHERE aggregate_id = ? ORDER BY ${KEY_ORDER}`,
    )
    .all(Number(aggregateId));
}

function findRow(db, aggregateId, keyId) {
  return (
    db
      .prepare(`SELECT ${KEY_COLUMNS} FROM aggregate_access_keys WHERE id = ? AND aggregate_id = ?`)
      .get(Number(keyId), Number(aggregateId)) || null
  );
}

function findRowById(db, keyId) {
  return (
    db
      .prepare(`SELECT ${KEY_COLUMNS} FROM aggregate_access_keys WHERE id = ?`)
      .get(Number(keyId)) || null
  );
}

function countRows(db, aggregateId) {
  return Number(
    db
      .prepare('SELECT COUNT(*) AS n FROM aggregate_access_keys WHERE aggregate_id = ?')
      .get(Number(aggregateId))?.n || 0,
  );
}

function countEnabled(db, aggregateId) {
  return Number(
    db
      .prepare(
        'SELECT COUNT(*) AS n FROM aggregate_access_keys WHERE aggregate_id = ? AND enabled = 1',
      )
      .get(Number(aggregateId))?.n || 0,
  );
}

function findByName(db, aggregateId, name, { excludeId = null } = {}) {
  return (
    db
      .prepare(
        `SELECT ${KEY_COLUMNS} FROM aggregate_access_keys
          WHERE aggregate_id = ? AND name = ? COLLATE NOCASE AND id <> ?`,
      )
      .get(Number(aggregateId), String(name), excludeId === null ? -1 : Number(excludeId)) || null
  );
}

function findByDigest(db, aggregateId, digest, { excludeId = null } = {}) {
  return (
    db
      .prepare(
        `SELECT ${KEY_COLUMNS} FROM aggregate_access_keys
          WHERE aggregate_id = ? AND key_digest = ? AND id <> ?`,
      )
      .get(Number(aggregateId), String(digest), excludeId === null ? -1 : Number(excludeId)) || null
  );
}

function insertRow(db, row) {
  const result = db
    .prepare(
      `INSERT INTO aggregate_access_keys
        (aggregate_id, name, remark, key_cipher, key_hint, key_digest, enabled, is_legacy,
         last_used_at, request_count, quota_enabled, quota_rpm, quota_tpm, quota_concurrency,
         created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      Number(row.aggregateId),
      String(row.name),
      String(row.remark || ''),
      String(row.keyCipher),
      String(row.keyHint || ''),
      String(row.keyDigest),
      row.enabled ? 1 : 0,
      row.isLegacy ? 1 : 0,
      row.quotaEnabled ? 1 : 0,
      row.quotaRpm ?? null,
      row.quotaTpm ?? null,
      row.quotaConcurrency ?? null,
      row.createdAt,
      row.updatedAt,
    );
  return Number(result.lastInsertRowid);
}

function updateDetails(db, id, { name, remark, quota, updatedAt }) {
  db.prepare(
    `UPDATE aggregate_access_keys SET
       name = ?, remark = ?, quota_enabled = ?, quota_rpm = ?, quota_tpm = ?,
       quota_concurrency = ?, updated_at = ?
     WHERE id = ?`,
  ).run(
    String(name),
    String(remark || ''),
    quota.enabled ? 1 : 0,
    quota.rpm ?? null,
    quota.tpm ?? null,
    quota.concurrency ?? null,
    updatedAt,
    Number(id),
  );
}

function updateSecret(db, id, { keyCipher, keyHint, keyDigest, updatedAt }) {
  db.prepare(
    `UPDATE aggregate_access_keys SET
       key_cipher = ?, key_hint = ?, key_digest = ?, last_used_at = NULL, updated_at = ?
     WHERE id = ?`,
  ).run(String(keyCipher), String(keyHint || ''), String(keyDigest), updatedAt, Number(id));
}

function updateEnabled(db, id, enabled, updatedAt) {
  db.prepare('UPDATE aggregate_access_keys SET enabled = ?, updated_at = ? WHERE id = ?').run(
    enabled ? 1 : 0,
    updatedAt,
    Number(id),
  );
}

function deleteRow(db, id) {
  return Number(
    db.prepare('DELETE FROM aggregate_access_keys WHERE id = ?').run(Number(id)).changes,
  );
}

function deleteForAggregate(db, aggregateId) {
  return Number(
    db.prepare('DELETE FROM aggregate_access_keys WHERE aggregate_id = ?').run(Number(aggregateId))
      .changes,
  );
}

function firstEnabledRow(db, aggregateId) {
  return (
    db
      .prepare(
        `SELECT ${KEY_COLUMNS} FROM aggregate_access_keys
          WHERE aggregate_id = ? AND enabled = 1
          ORDER BY ${KEY_ORDER} LIMIT 1`,
      )
      .get(Number(aggregateId)) || null
  );
}

function setLegacyMirror(db, aggregateId, token) {
  db.prepare('UPDATE aggregates SET access_token = ? WHERE id = ?').run(
    token === null || token === undefined || token === '' ? null : String(token),
    Number(aggregateId),
  );
}

function setMigrated(db, aggregateId, migrated) {
  db.prepare('UPDATE aggregates SET access_keys_migrated = ? WHERE id = ?').run(
    migrated ? 1 : 0,
    Number(aggregateId),
  );
}

function findAggregateRow(db, aggregateId) {
  return (
    db
      .prepare(
        'SELECT id, slug, name, kind, access_token, hidden, access_keys_migrated FROM aggregates WHERE id = ?',
      )
      .get(Number(aggregateId)) || null
  );
}

function findLinkRow(db, aggregateId) {
  return (
    db
      .prepare(
        `SELECT id, slug, name, kind, config, access_token, enabled, hidden, expires_at,
                revision, updated_at
           FROM aggregates WHERE id = ?`,
      )
      .get(Number(aggregateId)) || null
  );
}

function listRowsToMigrate(db) {
  return db
    .prepare(
      `SELECT id, kind, access_token, access_keys_migrated FROM aggregates
        WHERE hidden = 0 AND access_keys_migrated = 0 ORDER BY id ASC`,
    )
    .all();
}

function countKeysForAggregates(db) {
  return db
    .prepare(
      `SELECT aggregate_id,
              COUNT(*) AS total,
              SUM(CASE WHEN enabled = 1 THEN 1 ELSE 0 END) AS enabled
         FROM aggregate_access_keys GROUP BY aggregate_id`,
    )
    .all();
}

function touchUsage(db, keyId, nowMs) {
  const current = new Date(nowMs).toISOString();
  const threshold = new Date(nowMs - 60_000).toISOString();
  return db
    .prepare(
      `UPDATE aggregate_access_keys SET
         request_count = request_count + 1,
         last_used_at = CASE
           WHEN last_used_at IS NULL OR last_used_at < ? THEN ? ELSE last_used_at END
       WHERE id = ?`,
    )
    .run(threshold, current, Number(keyId));
}

export function createAccessKeyRepository(db) {
  if (!db || typeof db.prepare !== 'function') throw new Error('访问密钥仓库需要数据库连接');
  return {
    transaction: (fn) => transaction(db, fn),
    listRows: (aggregateId) => listRows(db, aggregateId),
    findRow: (aggregateId, keyId) => findRow(db, aggregateId, keyId),
    findRowById: (keyId) => findRowById(db, keyId),
    countRows: (aggregateId) => countRows(db, aggregateId),
    countEnabled: (aggregateId) => countEnabled(db, aggregateId),
    findByName: (aggregateId, name, options) => findByName(db, aggregateId, name, options),
    findByDigest: (aggregateId, digest, options) => findByDigest(db, aggregateId, digest, options),
    insertRow: (row) => insertRow(db, row),
    updateDetails: (id, patch) => updateDetails(db, id, patch),
    updateSecret: (id, patch) => updateSecret(db, id, patch),
    updateEnabled: (id, enabled, updatedAt) => updateEnabled(db, id, enabled, updatedAt),
    deleteRow: (id) => deleteRow(db, id),
    deleteForAggregate: (aggregateId) => deleteForAggregate(db, aggregateId),
    firstEnabledRow: (aggregateId) => firstEnabledRow(db, aggregateId),
    setLegacyMirror: (aggregateId, token) => setLegacyMirror(db, aggregateId, token),
    setMigrated: (aggregateId, migrated) => setMigrated(db, aggregateId, migrated),
    findAggregateRow: (aggregateId) => findAggregateRow(db, aggregateId),
    findLinkRow: (aggregateId) => findLinkRow(db, aggregateId),
    listRowsToMigrate: () => listRowsToMigrate(db),
    countKeysForAggregates: () => countKeysForAggregates(db),
    touchUsage: (keyId, nowMs) => touchUsage(db, keyId, nowMs),
  };
}
