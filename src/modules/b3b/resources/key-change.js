/*
 * B3b 资源 AI 密钥变更计划：校验/上限/加密（prepare）与 SQL 执行（apply）分离。
 * 调用方先把 prepare 做完，再把资源行与密钥 apply 放进同一事务，
 * 保证 409/500 时资源行不落库、更新不变。
 */
import { HttpError } from '../../../infra/errors.js';
import { maskSecret } from '../../../infra/passwords.js';

export const AI_UPSTREAM_KEY_MAX = 10;

export function countKeys(db, resourceId) {
  return Number(
    db
      .prepare('SELECT COUNT(*) AS n FROM ai_upstream_keys WHERE resource_id = ?')
      .get(Number(resourceId)).n,
  );
}

export function nextSort(db, resourceId) {
  const row = db
    .prepare(
      'SELECT COALESCE(MAX(sort), -1) + 1 AS next FROM ai_upstream_keys WHERE resource_id = ?',
    )
    .get(Number(resourceId));
  return Math.max(0, Number(row?.next) || 0);
}

export function prepareResourceKeyChange(db, crypto, resourceId, aiInput, warnings = []) {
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
export function applyResourceKeyPlan(db, resourceId, plan) {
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
export function applyResourceKeyChange(db, crypto, resourceId, aiInput, warnings) {
  const plan = prepareResourceKeyChange(db, crypto, resourceId, aiInput, warnings);
  return applyResourceKeyPlan(db, resourceId, plan);
}
