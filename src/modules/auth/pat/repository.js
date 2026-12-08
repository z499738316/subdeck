/*
 * PAT 数据访问（4.7.0）：只读写 pat_tokens；SQL 与唯一索引口径集中在这里。
 * - token_hash 唯一索引精确查找，不加载全表、不比较明文；
 * - 名额统计只计 revoked_at IS NULL（含已过期）；
 * - 吊销用 COALESCE 保留首次 revoked_at，重复吊销不改状态。
 */

const SELECT_COLUMNS = `id, name, permission, token_hash, created_at, expires_at,
  last_used_at, revoked_at`;

export function createPatRepository({ db }) {
  function findByHash(hash) {
    return db.prepare(`SELECT ${SELECT_COLUMNS} FROM pat_tokens WHERE token_hash = ?`).get(hash);
  }
  return {
    countActive() {
      return db.prepare('SELECT COUNT(*) AS count FROM pat_tokens WHERE revoked_at IS NULL').get()
        .count;
    },
    findActiveByName(name) {
      return db
        .prepare('SELECT id FROM pat_tokens WHERE revoked_at IS NULL AND name = ? COLLATE NOCASE')
        .get(name);
    },
    findByHash,
    findById(id) {
      return db.prepare(`SELECT ${SELECT_COLUMNS} FROM pat_tokens WHERE id = ?`).get(id);
    },
    listAll() {
      return db
        .prepare(`SELECT ${SELECT_COLUMNS} FROM pat_tokens ORDER BY created_at DESC, id DESC`)
        .all();
    },
    insert(row) {
      db.prepare(
        `INSERT INTO pat_tokens
          (name, permission, token_hash, created_at, expires_at, last_used_at, revoked_at)
         VALUES (?, ?, ?, ?, ?, NULL, NULL)`,
      ).run(row.name, row.permission, row.token_hash, row.created_at, row.expires_at);
      return findByHash(row.token_hash);
    },
    /** 首次吊销返回 changes=1；重复吊销 changes=0 且保留首次 revoked_at。 */
    revoke(id, revokedAt) {
      return db
        .prepare(
          `UPDATE pat_tokens SET revoked_at = COALESCE(revoked_at, ?)
           WHERE id = ? AND revoked_at IS NULL`,
        )
        .run(revokedAt, id);
    },
    touchLastUsed(id, value, threshold) {
      return db
        .prepare(
          `UPDATE pat_tokens SET last_used_at = ?
           WHERE id = ? AND (last_used_at IS NULL OR last_used_at <= ?)`,
        )
        .run(value, id, threshold);
    },
  };
}
