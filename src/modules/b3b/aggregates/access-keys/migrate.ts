/* 访问密钥迁移与旧字段同步：启动回填、按需回填、显式 accessToken 对齐。 */
import {
  conflictError,
  refreshMirror,
  digestOf,
  encryptValue,
  forgetQuota,
  legacyRowValues,
  requireAggregate,
  secretKeyMissing,
} from './support.js';
import type { AccessKeyContext } from './support.js';
import type { AggregateKeyRow, MigrationRow } from './repository.js';

interface MigrationError {
  name?: unknown;
  extra?: { code?: unknown };
  code?: unknown;
}

function migrateOne(ctx: AccessKeyContext, row: MigrationRow): void {
  if (!row || Number(row.hidden) === 1 || Number(row.access_keys_migrated) === 1) return;
  const token = String(row.access_token || '');
  if (!token) {
    ctx.repository.transaction(() => ctx.repository.setMigrated(row.id, true));
    return;
  }
  // 没有 secret.key 时不能把明文写进新表，也不能把标记置 1；保持旧列回退。
  if (!ctx.crypto.keyPresent) throw secretKeyMissing();
  const digest = digestOf(ctx, token);
  const encrypted = encryptValue(ctx, token);
  const now = new Date(ctx.clock()).toISOString();
  ctx.repository.transaction(() => {
    const existing =
      ctx.repository.findByDigest(row.id, digest) ||
      ctx.repository.findByName(row.id, legacyRowValues(row.id, encrypted, now).name);
    if (!existing) ctx.repository.insertRow(legacyRowValues(row.id, encrypted, now));
    ctx.repository.setMigrated(row.id, true);
  });
}

function warnMigration(ctx: AccessKeyContext, row: MigrationRow, err: MigrationError): void {
  ctx.logger.warn('聚合访问密钥迁移失败，保留旧列回退', {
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
  if (!row || Number(row.hidden) === 1) return row;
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
    ctx.repository.setLegacyMirror(aggregateId, null);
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
    refreshMirror(ctx, aggregate.id);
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
