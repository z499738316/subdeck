/* 聚合访问密钥：新建首枚默认密钥与隐藏链接默认密钥写入（只写密钥表，不落明文）。 */
import {
  conflictError,
  encryptValue,
  initialKeyRowValues,
  requireAggregate,
  secretKeyMissing,
} from './support.js';
import type { AccessKeyContext } from './support.js';
import { DEFAULT_KEY_NAME, maskSecret } from './model.js';
import type { PlatformDatabase } from '../../../../types/db.js';

/** 新建聚合首枚密钥：写普通密钥行；空令牌不创建密钥。 */
export function createInitialKey(
  ctx: AccessKeyContext,
  aggregateId: unknown,
  token: unknown,
): void {
  const aggregate = requireAggregate(ctx, aggregateId);
  const text = String(token ?? '');
  if (!text) return;
  if (!ctx.crypto.keyPresent) throw secretKeyMissing();
  const encrypted = encryptValue(ctx, text);
  const now = new Date(ctx.clock()).toISOString();
  ctx.repository.transaction(() => {
    if (ctx.repository.findByDigest(aggregate.id, encrypted.keyDigest)) {
      throw conflictError('body.accessToken', '密钥已存在');
    }
    ctx.repository.insertRow(initialKeyRowValues(aggregate.id, encrypted, now));
  });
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

function hiddenDefaultRow(db: PlatformDatabase, id: number) {
  return db
    .prepare(
      'SELECT id FROM aggregate_access_keys WHERE aggregate_id = ? AND name = ? ORDER BY id ASC LIMIT 1',
    )
    .get(id, DEFAULT_KEY_NAME) as { id: number } | undefined;
}

function upsertHiddenKey(
  db: PlatformDatabase,
  id: number,
  material: HiddenKeyMaterial,
  now: string,
): void {
  const existing = hiddenDefaultRow(db, id);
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
  if (existing && duplicate) {
    db.prepare('DELETE FROM aggregate_access_keys WHERE id = ?').run(Number(existing.id));
  }
  if (duplicate) {
    db.prepare(
      `UPDATE aggregate_access_keys
          SET key_hint = ?, key_cipher = ?, enabled = 1, last_used_at = NULL, updated_at = ?
        WHERE id = ?`,
    ).run(material.hint, material.cipher, now, Number(duplicate.id));
    return;
  }
  db.prepare(
    `INSERT INTO aggregate_access_keys
      (aggregate_id, name, remark, key_cipher, key_hint, key_digest, enabled,
       last_used_at, request_count, quota_enabled, quota_rpm, quota_tpm, quota_concurrency,
       created_at, updated_at)
     VALUES (?, ?, '', ?, ?, ?, 1, NULL, 0, 0, NULL, NULL, NULL, ?, ?)`,
  ).run(id, DEFAULT_KEY_NAME, material.cipher, material.hint, material.digest, now, now);
}

function clearHiddenKey(db: PlatformDatabase, id: number): void {
  db.prepare('DELETE FROM aggregate_access_keys WHERE aggregate_id = ? AND name = ?').run(
    id,
    DEFAULT_KEY_NAME,
  );
}

/** 隐藏链接（隐藏订阅聚合）写入/轮换/清空默认访问密钥。 */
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
    clearHiddenKey(db, id);
    db.prepare('UPDATE aggregates SET updated_at = ? WHERE id = ?').run(now, id);
    return;
  }
  if (crypto.keyPresent === false || typeof crypto.digestSecret !== 'function') {
    throw secretKeyMissing();
  }
  upsertHiddenKey(
    db,
    id,
    {
      cipher: crypto.encryptSecret(text),
      digest: crypto.digestSecret(text),
      hint: maskSecret(text),
    },
    now,
  );
  db.prepare('UPDATE aggregates SET updated_at = ? WHERE id = ?').run(now, id);
}
