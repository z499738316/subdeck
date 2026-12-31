/*
 * 聚合访问密钥仓库：参数绑定 SQL、事务、默认密钥镜像、统计与密钥限额状态联动。
 * 只与 aggregate_access_keys / aggregates / settings / ai_usage_counters 交互；
 * 不加密、不记录明文。
 */
import {
  clearKeyBudgetMarker,
  syncKeyBudgetState as syncKeyBudgetStateCore,
} from '../../../../shared/ai/key-budget-state.js';
import type { PlatformDatabase, SqlRow } from '../../../../types/db.js';
import type { AccessKeyRow, QuotaValue } from './model.js';

const KEY_COLUMNS = `id, aggregate_id, name, remark, key_cipher, key_hint, key_digest,
  enabled, is_legacy, last_used_at, request_count,
  quota_enabled, quota_rpm, quota_tpm, quota_concurrency, budget_json, created_at, updated_at`;

const KEY_ORDER = 'is_legacy DESC, created_at ASC, id ASC';

export interface KeyInsertRow {
  aggregateId: number;
  name: string;
  remark?: string;
  keyCipher: string;
  keyHint?: string;
  keyDigest: string;
  enabled?: boolean;
  isLegacy?: boolean;
  quotaEnabled?: boolean;
  quotaRpm?: number | null;
  quotaTpm?: number | null;
  quotaConcurrency?: number | null;
  budgetJson?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface KeyDetailsPatch {
  name: string;
  remark?: string;
  quota: QuotaValue;
  /** undefined = 保持原 budget_json；null = 清除；字符串 = 写入归一 JSON 文本。 */
  budgetJson?: string | null;
  updatedAt: string;
}

export interface KeySecretPatch {
  keyCipher: string;
  keyHint?: string;
  keyDigest: string;
  updatedAt: string;
}

export interface AggregateKeyRow extends SqlRow {
  id: number;
  slug: string;
  name: string;
  kind: string;
  access_token: string | null;
  hidden: number;
  access_keys_migrated: number;
}

export interface AggregateLinkRow extends SqlRow {
  id: number;
  slug: string;
  name: string;
  kind: string;
  config: string | null;
  access_token: string | null;
  enabled: number;
  hidden: number;
  expires_at: string | null;
  revision: number;
  updated_at: string;
}

export interface MigrationRow {
  hidden?: number;
  id: number;
  kind: string;
  access_token: string | null;
  access_keys_migrated: number;
}

export interface AggregateKeyCountRow extends SqlRow {
  aggregate_id: number;
  total: number | null;
  enabled: number | null;
}

export interface AccessKeyRepository {
  transaction<T>(fn: () => T): T;
  listRows(aggregateId: unknown): AccessKeyRow[];
  findRow(aggregateId: unknown, keyId: unknown): AccessKeyRow | null;
  findRowById(keyId: unknown): AccessKeyRow | null;
  countRows(aggregateId: unknown): number;
  countEnabled(aggregateId: unknown): number;
  findByName(
    aggregateId: unknown,
    name: unknown,
    options?: { excludeId?: unknown },
  ): AccessKeyRow | null;
  findByDigest(
    aggregateId: unknown,
    digest: unknown,
    options?: { excludeId?: unknown },
  ): AccessKeyRow | null;
  insertRow(row: KeyInsertRow): number;
  updateDetails(id: unknown, patch: KeyDetailsPatch): void;
  updateSecret(id: unknown, patch: KeySecretPatch): void;
  updateEnabled(id: unknown, enabled: unknown, updatedAt: string): void;
  deleteRow(id: unknown): number;
  deleteForAggregate(aggregateId: unknown): number;
  firstEnabledRow(aggregateId: unknown): AccessKeyRow | null;
  /** 启用密钥中编号最大者（Phase 4 批 2 虚拟客户端模拟确定性选择；只读）。 */
  maxEnabledRow(aggregateId: unknown): AccessKeyRow | null;
  clearLegacyToken(aggregateId: unknown): void;
  clearMigratedLegacyTokens(): number;
  setMigrated(aggregateId: unknown, migrated: unknown): void;
  findAggregateRow(aggregateId: unknown): AggregateKeyRow | null;
  findLinkRow(aggregateId: unknown): AggregateLinkRow | null;
  listRowsToMigrate(): MigrationRow[];
  countKeysForAggregates(): AggregateKeyCountRow[];
  touchUsage(keyId: unknown, nowMs: number): unknown;
  syncKeyBudgetState(keyId: unknown, budget: unknown, current: number): void;
  clearKeyBudgetMarker(keyId: unknown): void;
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

function listRows(db: PlatformDatabase, aggregateId: unknown): AccessKeyRow[] {
  return db
    .prepare(
      `SELECT ${KEY_COLUMNS} FROM aggregate_access_keys WHERE aggregate_id = ? ORDER BY ${KEY_ORDER}`,
    )
    .all(Number(aggregateId)) as AccessKeyRow[];
}

function findRow(db: PlatformDatabase, aggregateId: unknown, keyId: unknown): AccessKeyRow | null {
  return (
    (db
      .prepare(`SELECT ${KEY_COLUMNS} FROM aggregate_access_keys WHERE id = ? AND aggregate_id = ?`)
      .get(Number(keyId), Number(aggregateId)) as AccessKeyRow) || null
  );
}

function findRowById(db: PlatformDatabase, keyId: unknown): AccessKeyRow | null {
  return (
    (db
      .prepare(`SELECT ${KEY_COLUMNS} FROM aggregate_access_keys WHERE id = ?`)
      .get(Number(keyId)) as AccessKeyRow) || null
  );
}

function countRows(db: PlatformDatabase, aggregateId: unknown): number {
  return Number(
    db
      .prepare('SELECT COUNT(*) AS n FROM aggregate_access_keys WHERE aggregate_id = ?')
      .get(Number(aggregateId))?.n || 0,
  );
}

function countEnabled(db: PlatformDatabase, aggregateId: unknown): number {
  return Number(
    db
      .prepare(
        'SELECT COUNT(*) AS n FROM aggregate_access_keys WHERE aggregate_id = ? AND enabled = 1',
      )
      .get(Number(aggregateId))?.n || 0,
  );
}

function findByName(
  db: PlatformDatabase,
  aggregateId: unknown,
  name: unknown,
  { excludeId = null }: { excludeId?: unknown } = {},
): AccessKeyRow | null {
  return (
    (db
      .prepare(
        `SELECT ${KEY_COLUMNS} FROM aggregate_access_keys
          WHERE aggregate_id = ? AND name = ? COLLATE NOCASE AND id <> ?`,
      )
      .get(Number(aggregateId), String(name), excludeId === null ? -1 : Number(excludeId)) as
      AccessKeyRow | undefined) || null
  );
}

function findByDigest(
  db: PlatformDatabase,
  aggregateId: unknown,
  digest: unknown,
  { excludeId = null }: { excludeId?: unknown } = {},
): AccessKeyRow | null {
  return (
    (db
      .prepare(
        `SELECT ${KEY_COLUMNS} FROM aggregate_access_keys
          WHERE aggregate_id = ? AND key_digest = ? AND id <> ?`,
      )
      .get(Number(aggregateId), String(digest), excludeId === null ? -1 : Number(excludeId)) as
      AccessKeyRow | undefined) || null
  );
}

function insertRow(db: PlatformDatabase, row: KeyInsertRow): number {
  const result = db
    .prepare(
      `INSERT INTO aggregate_access_keys
        (aggregate_id, name, remark, key_cipher, key_hint, key_digest, enabled, is_legacy,
         last_used_at, request_count, quota_enabled, quota_rpm, quota_tpm, quota_concurrency,
         budget_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, ?, ?, ?, ?, ?, ?, ?)`,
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
      row.budgetJson ?? null,
      row.createdAt,
      row.updatedAt,
    );
  return Number(result.lastInsertRowid);
}

function updateDetails(
  db: PlatformDatabase,
  id: unknown,
  { name, remark, quota, budgetJson, updatedAt }: KeyDetailsPatch,
): void {
  if (budgetJson === undefined) {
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
    return;
  }
  db.prepare(
    `UPDATE aggregate_access_keys SET
       name = ?, remark = ?, quota_enabled = ?, quota_rpm = ?, quota_tpm = ?,
       quota_concurrency = ?, budget_json = ?, updated_at = ?
     WHERE id = ?`,
  ).run(
    String(name),
    String(remark || ''),
    quota.enabled ? 1 : 0,
    quota.rpm ?? null,
    quota.tpm ?? null,
    quota.concurrency ?? null,
    budgetJson,
    updatedAt,
    Number(id),
  );
}

function updateSecret(
  db: PlatformDatabase,
  id: unknown,
  { keyCipher, keyHint, keyDigest, updatedAt }: KeySecretPatch,
): void {
  db.prepare(
    `UPDATE aggregate_access_keys SET
       key_cipher = ?, key_hint = ?, key_digest = ?, last_used_at = NULL, updated_at = ?
     WHERE id = ?`,
  ).run(String(keyCipher), String(keyHint || ''), String(keyDigest), updatedAt, Number(id));
}

function updateEnabled(
  db: PlatformDatabase,
  id: unknown,
  enabled: unknown,
  updatedAt: string,
): void {
  db.prepare('UPDATE aggregate_access_keys SET enabled = ?, updated_at = ? WHERE id = ?').run(
    enabled ? 1 : 0,
    updatedAt,
    Number(id),
  );
}

function deleteRow(db: PlatformDatabase, id: unknown): number {
  return Number(
    db.prepare('DELETE FROM aggregate_access_keys WHERE id = ?').run(Number(id)).changes,
  );
}

function deleteForAggregate(db: PlatformDatabase, aggregateId: unknown): number {
  return Number(
    db.prepare('DELETE FROM aggregate_access_keys WHERE aggregate_id = ?').run(Number(aggregateId))
      .changes,
  );
}

function firstEnabledRow(db: PlatformDatabase, aggregateId: unknown): AccessKeyRow | null {
  return (
    (db
      .prepare(
        `SELECT ${KEY_COLUMNS} FROM aggregate_access_keys
          WHERE aggregate_id = ? AND enabled = 1
          ORDER BY ${KEY_ORDER} LIMIT 1`,
      )
      .get(Number(aggregateId)) as AccessKeyRow) || null
  );
}

function maxEnabledRow(db: PlatformDatabase, aggregateId: unknown): AccessKeyRow | null {
  return (
    (db
      .prepare(
        `SELECT ${KEY_COLUMNS} FROM aggregate_access_keys
          WHERE aggregate_id = ? AND enabled = 1
          ORDER BY id DESC LIMIT 1`,
      )
      .get(Number(aggregateId)) as AccessKeyRow) || null
  );
}

function clearLegacyToken(db: PlatformDatabase, aggregateId: unknown): void {
  db.prepare(
    'UPDATE aggregates SET access_token = NULL WHERE id = ? AND access_token IS NOT NULL',
  ).run(Number(aggregateId));
}

function clearMigratedLegacyTokens(db: PlatformDatabase): number {
  return Number(
    db
      .prepare(
        'UPDATE aggregates SET access_token = NULL WHERE access_keys_migrated = 1 AND access_token IS NOT NULL',
      )
      .run().changes,
  );
}

function setMigrated(db: PlatformDatabase, aggregateId: unknown, migrated: unknown): void {
  if (migrated) {
    // 迁移完成/清空令牌后同步清掉旧列明文；旧列仅保留 schema 兼容，不再写入/鉴权读取。
    db.prepare(
      'UPDATE aggregates SET access_keys_migrated = 1, access_token = NULL WHERE id = ?',
    ).run(Number(aggregateId));
    return;
  }
  db.prepare('UPDATE aggregates SET access_keys_migrated = 0 WHERE id = ?').run(
    Number(aggregateId),
  );
}

function findAggregateRow(db: PlatformDatabase, aggregateId: unknown): AggregateKeyRow | null {
  return (
    (db
      .prepare(
        'SELECT id, slug, name, kind, access_token, hidden, access_keys_migrated FROM aggregates WHERE id = ?',
      )
      .get(Number(aggregateId)) as AggregateKeyRow) || null
  );
}

function findLinkRow(db: PlatformDatabase, aggregateId: unknown): AggregateLinkRow | null {
  return (
    (db
      .prepare(
        `SELECT id, slug, name, kind, config, access_token, enabled, hidden, expires_at,
                revision, updated_at
           FROM aggregates WHERE id = ?`,
      )
      .get(Number(aggregateId)) as AggregateLinkRow) || null
  );
}

function listRowsToMigrate(db: PlatformDatabase): MigrationRow[] {
  return db
    .prepare(
      `SELECT id, kind, access_token, access_keys_migrated, hidden FROM aggregates
        WHERE access_keys_migrated = 0 ORDER BY id ASC`,
    )
    .all() as Array<{
    id: number;
    kind: string;
    access_token: string | null;
    access_keys_migrated: number;
  }>;
}

function countKeysForAggregates(db: PlatformDatabase): AggregateKeyCountRow[] {
  return db
    .prepare(
      `SELECT aggregate_id,
              COUNT(*) AS total,
              SUM(CASE WHEN enabled = 1 THEN 1 ELSE 0 END) AS enabled
         FROM aggregate_access_keys GROUP BY aggregate_id`,
    )
    .all() as AggregateKeyCountRow[];
}

function touchUsage(db: PlatformDatabase, keyId: unknown, nowMs: number) {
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

export function createAccessKeyRepository(db: PlatformDatabase): AccessKeyRepository {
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
    maxEnabledRow: (aggregateId) => maxEnabledRow(db, aggregateId),
    clearLegacyToken: (aggregateId) => clearLegacyToken(db, aggregateId),
    clearMigratedLegacyTokens: () => clearMigratedLegacyTokens(db),
    setMigrated: (aggregateId, migrated) => setMigrated(db, aggregateId, migrated),
    findAggregateRow: (aggregateId) => findAggregateRow(db, aggregateId),
    findLinkRow: (aggregateId) => findLinkRow(db, aggregateId),
    listRowsToMigrate: () => listRowsToMigrate(db),
    countKeysForAggregates: () => countKeysForAggregates(db),
    touchUsage: (keyId, nowMs) => touchUsage(db, keyId, nowMs),
    syncKeyBudgetState: (keyId, budget, current) =>
      syncKeyBudgetStateCore(db, keyId, budget, current),
    clearKeyBudgetMarker: (keyId) => clearKeyBudgetMarker(db, keyId),
  };
}
