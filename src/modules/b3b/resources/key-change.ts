/*
 * B3b 资源 AI 密钥变更计划：校验/上限/加密（prepare）与 SQL 执行（apply）分离。
 * 调用方先把 prepare 做完，再把资源行与密钥 apply 放进同一事务，
 * 保证 409/500 时资源行不落库、更新不变。
 */
import { HttpError } from '../../../infra/errors.js';
import { maskSecret } from '../../../infra/passwords.js';
import type { PlatformDatabase } from '../../../types/db.js';

/** 密钥加密 seam；payload 为 DB 密文字符串（checkJs:false 的 B3bCrypto 实现）。 */
export interface KeyChangeCrypto {
  encryptSecret(plain: unknown): string;
  decryptSecret(payload: unknown): string | null;
}

/** 资源创建/更新提交的 AI 密钥输入（外部 body 的一部分）。 */
export interface KeyChangeInput {
  clearKey?: unknown;
  apiKey?: unknown;
  [key: string]: unknown;
}

export type KeyChangePlan =
  | { action: 'none'; cleared: number; added: false }
  | { action: 'clear'; cleared: number; added: false }
  | {
      action: 'insert';
      cleared: number;
      added: true;
      name: string;
      cipher: string;
      keyPrefix: string;
      sort: number;
      createdAt: string;
    };

export const AI_UPSTREAM_KEY_MAX = 10;

/** 副本密钥行独立密文：使用既有 secret.key 重新加密；失败时回退原密文（不产生明文日志/响应）。 */
export function reencryptKeyCipher(crypto: KeyChangeCrypto, cipher: string): string {
  try {
    const plain = crypto.decryptSecret(cipher);
    if (typeof plain === 'string') return crypto.encryptSecret(plain);
  } catch {
    /* 无法解密时回退原密文 */
  }
  return cipher;
}

export function countKeys(db: PlatformDatabase, resourceId: unknown): number {
  return Number(
    db
      .prepare('SELECT COUNT(*) AS n FROM ai_upstream_keys WHERE resource_id = ?')
      .get(Number(resourceId))?.n,
  );
}

export function nextSort(db: PlatformDatabase, resourceId: unknown): number {
  const row = db
    .prepare(
      'SELECT COALESCE(MAX(sort), -1) + 1 AS next FROM ai_upstream_keys WHERE resource_id = ?',
    )
    .get(Number(resourceId));
  return Math.max(0, Number(row?.next) || 0);
}

export function prepareResourceKeyChange(
  db: PlatformDatabase,
  crypto: KeyChangeCrypto,
  resourceId: unknown,
  aiInput: KeyChangeInput | null | undefined,
  warnings: string[] = [],
): KeyChangePlan {
  if (!aiInput) return { action: 'none', cleared: 0, added: false };
  if (aiInput.clearKey) {
    const count = resourceId == null ? 0 : countKeys(db, resourceId);
    if (count > 0) warnings.push('已删除该资源的全部上游密钥');
    return { action: 'clear', cleared: count, added: false };
  }
  const plain = String(aiInput.apiKey ?? '').trim();
  if (!plain) return { action: 'none', cleared: 0, added: false };
  const count = resourceId == null ? 0 : countKeys(db, resourceId);
  if (resourceId != null) {
    const existing = db
      .prepare('SELECT key_cipher FROM ai_upstream_keys WHERE resource_id = ?')
      .all(Number(resourceId));
    if (existing.some((row) => crypto.decryptSecret(row.key_cipher) === plain)) {
      return { action: 'none', cleared: 0, added: false };
    }
    if (count >= AI_UPSTREAM_KEY_MAX) {
      throw new HttpError(409, `每个 AI 模型最多 ${AI_UPSTREAM_KEY_MAX} 个上游密钥`, {
        code: 'too_many_upstream_keys',
      });
    }
  }
  return {
    action: 'insert',
    cleared: 0,
    added: true,
    name: `密钥 ${count + 1}`,
    cipher: crypto.encryptSecret(plain),
    keyPrefix: maskSecret(plain),
    sort: resourceId == null ? 0 : nextSort(db, resourceId),
    createdAt: new Date().toISOString(),
  };
}

/** 执行 prepare 产出的密钥计划；只做 SQL，不校验、不加密、不再读资源行。 */
export function applyResourceKeyPlan(
  db: PlatformDatabase,
  resourceId: unknown,
  plan: KeyChangePlan | null | undefined,
) {
  if (!plan || plan.action === 'none') return { cleared: 0, added: false };
  if (plan.action === 'clear') {
    db.prepare('DELETE FROM ai_upstream_keys WHERE resource_id = ?').run(Number(resourceId));
    return { cleared: plan.cleared, added: false };
  }
  db.prepare(
    `INSERT INTO ai_upstream_keys
      (resource_id, name, key_cipher, key_prefix, enabled, weight, sort, created_at)
     VALUES (?, ?, ?, ?, 1, 10, ?, ?)`,
  ).run(Number(resourceId), plan.name, plan.cipher, plan.keyPrefix, plan.sort, plan.createdAt);
  return { cleared: 0, added: true };
}

/** 兼容入口（单语句调用）：先 prepare 再 apply。 */
export function applyResourceKeyChange(
  db: PlatformDatabase,
  crypto: KeyChangeCrypto,
  resourceId: unknown,
  aiInput: KeyChangeInput | null | undefined,
  warnings?: string[],
) {
  const plan = prepareResourceKeyChange(db, crypto, resourceId, aiInput, warnings);
  return applyResourceKeyPlan(db, resourceId, plan);
}
