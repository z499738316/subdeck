import { decryptSecret, encryptSecret, maskSecret } from '../../infra/crypto.js';
import { db, findResourceById } from '../../db.js';
import { HttpError } from '../../errors.js';
import { normalizeBool } from '../../shared/ai/budget-config.js';
import {
  AI_UPSTREAM_KEY_MAX,
  AI_UPSTREAM_KEY_MAX_ATTEMPTS,
  countKeys,
  cooldownFor,
  enabledKeyCount,
  keyEntries,
  nextKeySort,
  normalizeKey,
  nowIso,
  resetUpstreamKeyCaches,
  rowToKey,
  safeName,
} from './internal/upstream-key-utils.js';

/*
 * 上游密钥有序列表（P1a 1a，01 §3.4）。
 *
 * - ai_upstream_keys 是唯一密钥列表（原 resources.ai_key 启动迁移为第一行）；
 * - 列表按 sort ASC, id ASC；请求按顺序取启用密钥，第一个启用优先，单请求最多 3 个；
 * - 无默认密钥/权重/rotate-first 策略；启用/禁用、排序、增删改即时生效；
 * - 上限 10；最后一个启用密钥禁止禁用/删除；auth=none 由 UI 只读；
 * - 失败只进入冷却（401/403 300s、429 30s、5xx/超时 15s），不自动禁用。
 */

/** 校验新增/编辑字段；key 为空表示保留旧密钥（编辑时）。 */
export function normalizeUpstreamKeyInput(input = {}, { requireKey = false } = {}) {
  const errors = [];
  const value = {
    name: safeName(input.name),
    key: '',
    enabled: normalizeBool(input.enabled, true),
  };
  if (!value.name) errors.push('名称必须为 1–60 个字符，且不能包含控制字符');
  if (requireKey || (input.key !== undefined && input.key !== null && String(input.key).trim())) {
    const keyResult = normalizeKey(input.key);
    if (keyResult.error) errors.push(keyResult.error);
    else value.key = keyResult.key;
  }
  return { errors, value };
}

export function listUpstreamKeys(resourceId, now = Date.now()) {
  const resource = findResourceById(resourceId);
  if (!resource) return null;
  const rows = db
    .prepare('SELECT * FROM ai_upstream_keys WHERE resource_id = ? ORDER BY sort ASC, id ASC')
    .all(Number(resourceId));
  return {
    max: AI_UPSTREAM_KEY_MAX,
    count: rows.length,
    enabledCount: rows.filter((row) => row.enabled).length,
    items: rows.map((row) => rowToKey(row, now)),
  };
}

function requireAiResource(resourceId) {
  const resource = findResourceById(resourceId);
  if (!resource) throw new HttpError(404, 'AI 模型不存在');
  if (resource.kind !== 'ai_model') throw new HttpError(400, '该资源不是 AI 模型');
  return resource;
}

export function createUpstreamKey(resourceId, input = {}, now = Date.now()) {
  const resource = requireAiResource(resourceId);
  const { errors, value } = normalizeUpstreamKeyInput(input, { requireKey: true });
  if (errors.length) {
    throw new HttpError(400, errors[0], { code: 'invalid_upstream_key', errors });
  }
  if (countKeys(resource.id) >= AI_UPSTREAM_KEY_MAX) {
    throw new HttpError(400, `每个 AI 模型最多 ${AI_UPSTREAM_KEY_MAX} 个上游密钥`, {
      code: 'too_many_upstream_keys',
    });
  }
  const result = db
    .prepare(
      `INSERT INTO ai_upstream_keys
         (resource_id, name, key_cipher, key_prefix, enabled, weight, sort, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      resource.id,
      value.name,
      encryptSecret(value.key),
      maskSecret(value.key),
      value.enabled ? 1 : 0,
      10,
      nextKeySort(resource.id),
      nowIso(now),
    );
  return rowToKey(
    db.prepare('SELECT * FROM ai_upstream_keys WHERE id = ?').get(result.lastInsertRowid),
    now,
  );
}

function lastEnabledError() {
  return new HttpError(400, '至少保留 1 个启用的密钥；可先新增一个或选择「上游不需要鉴权」', {
    code: 'last_enabled_upstream_key',
  });
}

export function updateUpstreamKey(resourceId, keyId, input = {}, now = Date.now()) {
  const resource = requireAiResource(resourceId);
  const row = db
    .prepare('SELECT * FROM ai_upstream_keys WHERE id = ? AND resource_id = ?')
    .get(Number(keyId), Number(resourceId));
  if (!row) throw new HttpError(404, '上游密钥不存在');
  const { errors, value } = normalizeUpstreamKeyInput(
    {
      name: input.name === undefined ? row.name : input.name,
      enabled: input.enabled === undefined ? Boolean(row.enabled) : input.enabled,
      key: input.key,
    },
    { requireKey: false },
  );
  if (errors.length) {
    throw new HttpError(400, errors[0], { code: 'invalid_upstream_key', errors });
  }
  if (row.enabled && !value.enabled && enabledKeyCount(resource.id) <= 1) {
    throw lastEnabledError();
  }
  const keyCipher = value.key ? encryptSecret(value.key) : row.key_cipher;
  const keyPrefix = value.key ? maskSecret(value.key) : row.key_prefix;
  const resetState = Boolean(value.key);
  db.prepare(
    `UPDATE ai_upstream_keys SET
       name = ?, key_cipher = ?, key_prefix = ?, enabled = ?,
       cooldown_until = ${resetState ? 'NULL' : 'cooldown_until'},
       failure_count = ${resetState ? '0' : 'failure_count'},
       last_error_code = ${resetState ? "''" : 'last_error_code'}
     WHERE id = ? AND resource_id = ?`,
  ).run(value.name, keyCipher, keyPrefix, value.enabled ? 1 : 0, Number(keyId), Number(resourceId));
  return rowToKey(
    db.prepare('SELECT * FROM ai_upstream_keys WHERE id = ?').get(Number(keyId)),
    now,
  );
}

export function deleteUpstreamKey(resourceId, keyId) {
  const resource = requireAiResource(resourceId);
  const row = db
    .prepare('SELECT * FROM ai_upstream_keys WHERE id = ? AND resource_id = ?')
    .get(Number(keyId), Number(resourceId));
  if (!row) throw new HttpError(404, '上游密钥不存在');
  if (row.enabled && enabledKeyCount(resource.id) <= 1) throw lastEnabledError();
  db.prepare('DELETE FROM ai_upstream_keys WHERE id = ? AND resource_id = ?').run(
    Number(keyId),
    Number(resourceId),
  );
  return true;
}

/** 排序请求的 ids 归一：必须是正整数数组；其他返回 null（400）。 */
function normalizeOrderIds(ids) {
  if (!Array.isArray(ids)) return null;
  const out = [];
  for (const value of ids) {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) return null;
    out.push(value);
  }
  return out;
}

/**
 * 重写某资源全部密钥的顺序（含原默认迁移行）：
 * - ids 必须恰好覆盖该资源全部密钥、无重复、无外资源/未知 id；
 * - 按数组顺序写 sort=0..n-1；失败回滚；返回与 GET 相同的列表结构。
 */
export function orderUpstreamKeys(resourceId, ids, now = Date.now()) {
  requireAiResource(resourceId);
  const order = normalizeOrderIds(ids);
  if (!order) {
    throw new HttpError(400, '排序列表必须是密钥 ID 数组', { code: 'invalid_upstream_key_order' });
  }
  if (new Set(order).size !== order.length) {
    throw new HttpError(400, '排序列表不能包含重复的密钥 ID', {
      code: 'invalid_upstream_key_order',
    });
  }
  const existing = db
    .prepare('SELECT id FROM ai_upstream_keys WHERE resource_id = ?')
    .all(Number(resourceId))
    .map((row) => Number(row.id));
  const existingSet = new Set(existing);
  for (const id of order) {
    if (!existingSet.has(id)) throw new HttpError(404, '上游密钥不存在');
  }
  if (order.length !== existing.length) {
    throw new HttpError(400, '排序必须覆盖全部密钥', { code: 'invalid_upstream_key_order' });
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    const update = db.prepare(
      'UPDATE ai_upstream_keys SET sort = ? WHERE id = ? AND resource_id = ?',
    );
    order.forEach((id, index) => update.run(index, id, Number(resourceId)));
    db.exec('COMMIT');
  } catch {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 事务未开始或已结束 */
    }
    throw new HttpError(500, '保存密钥排序失败');
  }
  return listUpstreamKeys(resourceId, now);
}

/**
 * 选出本次请求可尝试的 key（最多 3 个）：按 sort ASC, id ASC 取启用密钥，
 * 冷却中的排除；全部冷却/没有启用密钥时返回 []，由网关跳过该模型。
 */
export function selectUpstreamKeys(resource, { now = Date.now() } = {}) {
  const id = resource && typeof resource === 'object' ? resource.id : resource;
  return keyEntries(id, now)
    .filter((entry) => !entry.cooldownUntil || entry.cooldownUntil <= now)
    .slice(0, AI_UPSTREAM_KEY_MAX_ATTEMPTS);
}

export function upstreamKeyErrorCode(status) {
  const code = Number(status) || 0;
  if (code === 0) return 'network';
  return String(code);
}

/** 记录一次 key 级失败；status=0 表示网络错误/超时。不改变启用状态。 */
export function markUpstreamKeyFailure(resourceId, keyEntry, status, now = Date.now()) {
  if (!keyEntry || keyEntry.id === undefined) return;
  if (cooldownFor(status) <= 0) return;
  const row = db
    .prepare('SELECT failure_count FROM ai_upstream_keys WHERE id = ? AND resource_id = ?')
    .get(Number(keyEntry.id), Number(resourceId));
  if (!row) return;
  db.prepare(
    `UPDATE ai_upstream_keys SET
       cooldown_until = ?, failure_count = ?, last_error_code = ?
     WHERE id = ? AND resource_id = ?`,
  ).run(
    new Date(now + cooldownFor(status)).toISOString(),
    (Number(row.failure_count) || 0) + 1,
    upstreamKeyErrorCode(status),
    Number(keyEntry.id),
    Number(resourceId),
  );
}

export function markUpstreamKeySuccess(resourceId, keyEntry, now = Date.now()) {
  if (!keyEntry || keyEntry.id === undefined) return;
  db.prepare(
    `UPDATE ai_upstream_keys SET
       cooldown_until = NULL, failure_count = 0, last_error_code = '', last_used_at = ?
     WHERE id = ? AND resource_id = ?`,
  ).run(nowIso(now), Number(keyEntry.id), Number(resourceId));
}

/**
 * 单密钥测试成功：只清这一把密钥的冷却与失败计数，不改 enabled、不动 last_used_at
 * （AC-10/AC-12：其他密钥与最近使用不受影响）。
 */
export function clearUpstreamKeyCooldown(resourceId, keyId, now = Date.now()) {
  db.prepare(
    `UPDATE ai_upstream_keys SET
       cooldown_until = NULL, failure_count = 0, last_error_code = ''
     WHERE id = ? AND resource_id = ?`,
  ).run(Number(keyId), Number(resourceId));
  void now;
}

/** 按 id + resource 取指定密钥（单密钥测试用）；解密失败返回 key:null，不抛错。 */
export function findUpstreamKeyEntry(resourceId, keyId) {
  const row = db
    .prepare('SELECT * FROM ai_upstream_keys WHERE id = ? AND resource_id = ?')
    .get(Number(keyId), Number(resourceId));
  if (!row) return null;
  return { row, key: decryptSecret(row.key_cipher) };
}

/** 仅测试使用：清空内存冷却状态（有序列表无内存状态）。 */
export function resetUpstreamKeyState() {
  resetUpstreamKeyCaches();
}

export {
  AI_UPSTREAM_KEY_MAX,
  AI_UPSTREAM_KEY_MAX_ATTEMPTS,
  AI_UPSTREAM_KEY_NAME_MAX,
  AI_UPSTREAM_KEY_MAX_LENGTH,
  UPSTREAM_KEY_COOLDOWNS,
  countKeys,
  enabledKeyCount,
  firstEnabledKey,
  hasEnabledKey,
  keyLogIdentity,
} from './internal/upstream-key-utils.js';
