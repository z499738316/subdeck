/*
 * PAT 数据访问（4.7.0）：只读写 pat_tokens；SQL 与唯一索引口径集中在这里。
 * - token_hash 唯一索引精确查找，不加载全表、不比较明文；
 * - 名额统计只计 revoked_at IS NULL（含已过期）；
 * - 吊销用 COALESCE 保留首次 revoked_at，重复吊销不改状态；
 * - 物理删除（4.30 体检批 2）只删 revoked_at 非空行，按 changes 判定。
 */
import type { PlatformDatabase } from '../../../types/db.js';

const SELECT_COLUMNS = `id, name, permission, token_hash, created_at, expires_at,
  last_used_at, revoked_at`;

const INSERT_SQL = `INSERT INTO pat_tokens
  (name, permission, token_hash, created_at, expires_at, last_used_at, revoked_at)
 VALUES (?, ?, ?, ?, ?, NULL, NULL)`;

const REVOKE_SQL = `UPDATE pat_tokens SET revoked_at = COALESCE(revoked_at, ?)
  WHERE id = ? AND revoked_at IS NULL`;

const PURGE_SQL = 'DELETE FROM pat_tokens WHERE id = ? AND revoked_at IS NOT NULL';

const TOUCH_SQL = `UPDATE pat_tokens SET last_used_at = ?
  WHERE id = ? AND (last_used_at IS NULL OR last_used_at <= ?)`;

/** pat_tokens 行形状（created_at/expires_at/last_used_at/revoked_at 为 TEXT 列）。 */
export type PatRow = {
  id: number;
  name: string;
  permission: string;
  token_hash: string;
  created_at: string;
  expires_at: string | null;
  last_used_at: string | null;
  revoked_at: string | null;
};

export type PatInsertRow = {
  name: string;
  permission: string;
  token_hash: string;
  created_at: string;
  expires_at: string | null;
};

export function createPatRepository({ db }: { db: PlatformDatabase }) {
  function findByHash(hash: string): PatRow | undefined {
    return db.prepare(`SELECT ${SELECT_COLUMNS} FROM pat_tokens WHERE token_hash = ?`).get(hash) as
      PatRow | undefined;
  }
  return {
    countActive(): number {
      // COUNT(*) 是整数列（SQL 聚合结果边界）。
      const row = db
        .prepare('SELECT COUNT(*) AS count FROM pat_tokens WHERE revoked_at IS NULL')
        .get() as { count: number };
      return row.count;
    },
    findActiveByName(name: string): { id: number } | undefined {
      return db
        .prepare('SELECT id FROM pat_tokens WHERE revoked_at IS NULL AND name = ? COLLATE NOCASE')
        .get(name) as { id: number } | undefined;
    },
    findByHash,
    findById(id: number): PatRow | undefined {
      return db.prepare(`SELECT ${SELECT_COLUMNS} FROM pat_tokens WHERE id = ?`).get(id) as
        PatRow | undefined;
    },
    listAll(): PatRow[] {
      return db
        .prepare(`SELECT ${SELECT_COLUMNS} FROM pat_tokens ORDER BY created_at DESC, id DESC`)
        .all() as PatRow[];
    },
    insert(row: PatInsertRow): PatRow | undefined {
      db.prepare(INSERT_SQL).run(
        row.name,
        row.permission,
        row.token_hash,
        row.created_at,
        row.expires_at,
      );
      return findByHash(row.token_hash);
    },
    /** 首次吊销返回 changes=1；重复吊销 changes=0 且保留首次 revoked_at。 */
    revoke(id: number, revokedAt: string) {
      return db.prepare(REVOKE_SQL).run(revokedAt, id);
    },
    /** 条件物理删除：changes=1 成功，changes=0 由调用方回读区分 404/409。 */
    purgeRevoked(id: number) {
      return db.prepare(PURGE_SQL).run(id);
    },
    touchLastUsed(id: number, value: string, threshold: string) {
      return db.prepare(TOUCH_SQL).run(value, id, threshold);
    },
  };
}
