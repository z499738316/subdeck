/* 访问密钥迁移与旧字段同步：启动回填、按需回填、显式 accessToken 对齐。 */
import {
  conflictError,
  digestOf,
  encryptValue,
  forgetQuota,
  initialKeyRowValues,
  legacyRowValues,
  requireAggregate,
  secretKeyMissing,
} from './support.js';
import type { AccessKeyContext } from './support.js';
import { ACCESS_KEY_MAX, DEFAULT_KEY_NAME, maskSecret } from './model.js';
import type { PlatformDatabase } from '../../../../types/db.js';
import type { AggregateKeyRow, MigrationRow } from './repository.js';

interface MigrationError {
  name?: unknown;
  extra?: { code?: unknown };
  code?: unknown;
}

function legacyMigrationName(ctx: AccessKeyContext, aggregateId: number): string {
  if (!ctx.repository.findByName(aggregateId, DEFAULT_KEY_NAME)) return DEFAULT_KEY_NAME;
  for (let index = 1; index <= ACCESS_KEY_MAX; index += 1) {
    const name = index === 1 ? `${DEFAULT_KEY_NAME}（旧）` : `${DEFAULT_KEY_NAME}（旧 ${index}）`;
    if (!ctx.repository.findByName(aggregateId, name)) return name;
  }
  throw conflictError('body.accessToken', '默认密钥名称已占用');
}

function migrateOne(ctx: AccessKeyContext, row: MigrationRow): void {
  if (!row || Number(row.access_keys_migrated) === 1) return;
  const token = String(row.access_token || '');
  if (!token) {
    ctx.repository.transaction(() => ctx.repository.setMigrated(row.id, true));
    return;
  }
  // 没有 secret.key 时不能把明文写进新表，也不能把标记置 1；按零密钥 fail-closed。
  if (!ctx.crypto.keyPresent) throw secretKeyMissing();
  const digest = digestOf(ctx, token);
  const encrypted = encryptValue(ctx, token);
  const now = new Date(ctx.clock()).toISOString();
  ctx.repository.transaction(() => {
    const existing = ctx.repository.findByDigest(row.id, digest);
    if (!existing) {
      const name = legacyMigrationName(ctx, Number(row.id));
      ctx.repository.insertRow({ ...legacyRowValues(row.id, encrypted, now), name });
    }
    // setMigrated(true) 同时清空旧列明文；旧列只保留 schema 兼容，不再保留明文。
    ctx.repository.setMigrated(row.id, true);
  });
}

function warnMigration(ctx: AccessKeyContext, row: MigrationRow, err: MigrationError): void {
  ctx.logger.warn('聚合访问密钥迁移失败，按零密钥拒绝访问', {
    aggregateId: Number(row.id),
    name: err?.name,
    code: err?.extra?.code || err?.code,
  });
}

export function ensureMigrated(
  ctx: AccessKeyContext,
  aggregateId: unknown,
): AggregateKeyRow | null {
  const row = ctx.repository.findAggregateRow(aggregateId);
  if (!row) return row;
  if (Number(row.access_keys_migrated) === 0) {
    try {
      migrateOne(ctx, row);
    } catch (err) {
      warnMigration(ctx, row, err as MigrationError);
    }
  }
  return ctx.repository.findAggregateRow(aggregateId);
}

export function migrateAll(ctx: AccessKeyContext): { migrated: number; failed: number } {
  let migrated = 0;
  let failed = 0;
  for (const row of ctx.repository.listRowsToMigrate()) {
    try {
      migrateOne(ctx, row);
      migrated += 1;
    } catch (err) {
      failed += 1;
      warnMigration(ctx, row, err as MigrationError);
    }
  }
  // 清掉已迁移行（含旧版本写入过的镜像）旧列残留明文；失败行 migration=0 保留旧值以便补 key 重试。
  try {
    ctx.repository.clearMigratedLegacyTokens();
  } catch (err) {
    const error = err as MigrationError;
    ctx.logger.warn('清理已迁移聚合旧令牌列失败', {
      name: error?.name,
      code: error?.extra?.code || error?.code,
    });
  }
  return { migrated, failed };
}

export function bootstrapAggregate(
  ctx: AccessKeyContext,
  aggregateId: unknown,
): AggregateKeyRow | null {
  return ensureMigrated(ctx, aggregateId);
}

function clearLegacyKeys(ctx: AccessKeyContext, aggregateId: unknown): void {
  const rows = ctx.repository.listRows(aggregateId);
  ctx.repository.transaction(() => {
    ctx.repository.deleteForAggregate(aggregateId);
    ctx.repository.setMigrated(aggregateId, true);
  });
  // 旧接口显式清空 accessToken 会删除全部密钥：同步清理这些密钥的内存配额状态。
  for (const row of rows) forgetQuota(ctx, row.id);
}

function replaceLegacyKey(ctx: AccessKeyContext, aggregate: AggregateKeyRow, text: string): void {
  const encrypted = encryptValue(ctx, text);
  const now = new Date(ctx.clock()).toISOString();
  ctx.repository.transaction(() => {
    const rows = ctx.repository.listRows(aggregate.id);
    const current = rows.find((row) => Number(row.is_legacy) === 1) || rows[0] || null;
    if (current) {
      const duplicate = ctx.repository.findByDigest(aggregate.id, encrypted.keyDigest, {
        excludeId: current.id,
      });
      if (duplicate) throw conflictError('body.accessToken', '密钥已存在');
      ctx.repository.updateSecret(current.id, { ...encrypted, updatedAt: now });
    } else {
      ctx.repository.insertRow(legacyRowValues(aggregate.id, encrypted, now));
    }
    ctx.repository.setMigrated(aggregate.id, true);
  });
}

/** 写入前预检：缺 key 或与现有密钥摘要冲突时在修改聚合前失败。 */
export function assertLegacyTokenUsable(
  ctx: AccessKeyContext,
  aggregateId: unknown,
  token: unknown,
): void {
  const text = String(token ?? '');
  if (!text) return;
  if (!ctx.crypto.keyPresent) throw secretKeyMissing();
  const aggregate = requireAggregate(ctx, aggregateId);
  const encrypted = encryptValue(ctx, text);
  const rows = ctx.repository.listRows(aggregate.id);
  const current = rows.find((row) => Number(row.is_legacy) === 1) || rows[0] || null;
  if (!current) return;
  const duplicate = ctx.repository.findByDigest(aggregate.id, encrypted.keyDigest, {
    excludeId: current.id,
  });
  if (duplicate) throw conflictError('body.accessToken', '密钥已存在');
}

/** 新建聚合首枚密钥：写普通密钥行（is_legacy=0）并标记迁移完成，不复用旧密钥迁移语义。 */
export function createInitialKey(
  ctx: AccessKeyContext,
  aggregateId: unknown,
  token: unknown,
): void {
  const aggregate = requireAggregate(ctx, aggregateId);
  const text = String(token ?? '');
  if (!text) {
    ctx.repository.transaction(() => ctx.repository.setMigrated(aggregate.id, true));
    return;
  }
  if (!ctx.crypto.keyPresent) throw secretKeyMissing();
  const encrypted = encryptValue(ctx, text);
  const now = new Date(ctx.clock()).toISOString();
  ctx.repository.transaction(() => {
    if (ctx.repository.findByDigest(aggregate.id, encrypted.keyDigest)) {
      throw conflictError('body.accessToken', '密钥已存在');
    }
    ctx.repository.insertRow(initialKeyRowValues(aggregate.id, encrypted, now));
    ctx.repository.setMigrated(aggregate.id, true);
  });
}

/** 旧接口显式提交 accessToken：等同轮换默认密钥（不含明文落库）。 */
export function syncLegacyToken(ctx: AccessKeyContext, aggregateId: unknown, token: unknown): void {
  const aggregate = requireAggregate(ctx, aggregateId);
  const text = String(token ?? '');
  if (!text) {
    clearLegacyKeys(ctx, aggregate.id);
    return;
  }
  if (!ctx.crypto.keyPresent) throw secretKeyMissing();
  replaceLegacyKey(ctx, aggregate, text);
}

interface HiddenKeyCrypto {
  keyPresent?: boolean;
  encryptSecret(plain: unknown): string;
  digestSecret?(plain: unknown): string;
}

interface HiddenKeyMaterial {
  cipher: string;
  hint: string;
  digest: string;
}

function upsertHiddenLegacyKey(
  db: PlatformDatabase,
  id: number,
  material: HiddenKeyMaterial,
  now: string,
): void {
  const existing = db
    .prepare(
      'SELECT id FROM aggregate_access_keys WHERE aggregate_id = ? AND is_legacy = 1 ORDER BY id ASC LIMIT 1',
    )
    .get(id) as { id: number } | undefined;
  const duplicate = db
    .prepare('SELECT id FROM aggregate_access_keys WHERE aggregate_id = ? AND key_digest = ?')
    .get(id, material.digest) as { id: number } | undefined;
  if (existing && (!duplicate || Number(duplicate.id) === Number(existing.id))) {
    db.prepare(
      `UPDATE aggregate_access_keys
          SET key_cipher = ?, key_hint = ?, key_digest = ?, enabled = 1,
              last_used_at = NULL, updated_at = ?
        WHERE id = ?`,
    ).run(material.cipher, material.hint, material.digest, now, Number(existing.id));
    return;
  }
  if (existing && duplicate && Number(duplicate.id) !== Number(existing.id)) {
    // 同一令牌已有其他密钥行：删除旧默认行，避免唯一摘要冲突。
    db.prepare('DELETE FROM aggregate_access_keys WHERE id = ?').run(Number(existing.id));
  }
  if (duplicate) {
    // 复用同一令牌行并恢复启用，保证隐藏链接轮换后立即可用。
    db.prepare(
      `UPDATE aggregate_access_keys
          SET key_hint = ?, key_cipher = ?, enabled = 1, last_used_at = NULL, updated_at = ?
        WHERE id = ?`,
    ).run(material.hint, material.cipher, now, Number(duplicate.id));
    return;
  }
  db.prepare(
    `INSERT INTO aggregate_access_keys
      (aggregate_id, name, remark, key_cipher, key_hint, key_digest, enabled, is_legacy,
       last_used_at, request_count, quota_enabled, quota_rpm, quota_tpm, quota_concurrency,
       created_at, updated_at)
     VALUES (?, ?, '', ?, ?, ?, 1, 1, NULL, 0, 0, NULL, NULL, NULL, ?, ?)`,
  ).run(id, DEFAULT_KEY_NAME, material.cipher, material.hint, material.digest, now, now);
}

function clearHiddenLegacyToken(db: PlatformDatabase, id: number, now: string): void {
  db.prepare('DELETE FROM aggregate_access_keys WHERE aggregate_id = ? AND is_legacy = 1').run(id);
  db.prepare(
    'UPDATE aggregates SET access_token = NULL, access_keys_migrated = 1, updated_at = ? WHERE id = ?',
  ).run(now, id);
}

/**
 * 隐藏链接（隐藏订阅聚合）写入/轮换访问令牌时只写新密钥表：
 * 密文 + HMAC 摘要 + 掩码；旧列 access_token 仅清空为 NULL，绝不写明文。
 * 清空令牌时删除默认密钥并标记迁移完成。
 * 不建事务（调用方在事务中调用）；缺少 secret.key 时抛 503，不写明文。
 */
export function syncHiddenAggregateAccessKey(
  db: PlatformDatabase,
  crypto: HiddenKeyCrypto,
  aggregateId: unknown,
  token: unknown,
  now: string,
): void {
  const id = Number(aggregateId);
  const text = String(token ?? '');
  if (!text) {
    clearHiddenLegacyToken(db, id, now);
    return;
  }
  if (crypto.keyPresent === false || typeof crypto.digestSecret !== 'function') {
    throw secretKeyMissing();
  }
  const material: HiddenKeyMaterial = {
    cipher: crypto.encryptSecret(text),
    digest: crypto.digestSecret(text),
    hint: maskSecret(text),
  };
  upsertHiddenLegacyKey(db, id, material, now);
  db.prepare(
    'UPDATE aggregates SET access_token = NULL, access_keys_migrated = 1, updated_at = ? WHERE id = ?',
  ).run(now, id);
}
