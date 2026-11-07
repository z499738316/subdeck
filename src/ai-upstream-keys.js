import { db, findResourceById, findResourceRowById } from './db.js';
import { decryptSecret, encryptSecret, maskSecret } from './crypto.js';
import { HttpError } from './errors.js';

/*
 * D8 上游多 key（1.30.0）。
 *
 * - 默认密钥仍是 resources.ai_key（字段名与 1.29.1 一致，默认不可删除）；
 * - ai_upstream_keys 只存额外密钥；所有 key 加密落库，列表只返回掩码；
 * - 策略 rotate（默认）/ first；单请求最多尝试 3 个 key；
 * - 401/403 冷却 300s、429 冷却 30s、5xx/超时 15s；
 * - 全部 key 冷却时返回空列表，由网关跳过该模型走既有故障转移；
 * - 没有任何额外 key 时调用方走 1.29.1 原路径，保证零配置行为不变。
 */

export const AI_UPSTREAM_KEY_MAX = 10;
export const AI_UPSTREAM_KEY_MAX_ATTEMPTS = 3;
export const AI_UPSTREAM_KEY_NAME_MAX = 60;
export const AI_UPSTREAM_KEY_WEIGHT_MIN = 1;
export const AI_UPSTREAM_KEY_WEIGHT_MAX = 100;
export const AI_UPSTREAM_KEY_WEIGHT_DEFAULT = 10;
export const AI_UPSTREAM_KEY_MAX_LENGTH = 4096;

export const UPSTREAM_KEY_COOLDOWNS = Object.freeze({
  auth: 300_000,
  rateLimit: 30_000,
  unavailable: 15_000,
});

const defaultKeyStates = new Map();
const rotateCursors = new Map();

function nowIso(now) {
  return new Date(now).toISOString();
}

function safeName(value) {
  const text = String(value ?? '').trim();
  if (!text) return '';
  if (text.length > AI_UPSTREAM_KEY_NAME_MAX) return '';
  if (/[\u0000-\u001f\u007f]/.test(text)) return '';
  return text;
}

function normalizeWeight(value, fallback = AI_UPSTREAM_KEY_WEIGHT_DEFAULT) {
  if (value === undefined || value === null || value === '') return fallback;
  const number = Number(value);
  if (
    !Number.isInteger(number) ||
    number < AI_UPSTREAM_KEY_WEIGHT_MIN ||
    number > AI_UPSTREAM_KEY_WEIGHT_MAX
  ) {
    return null;
  }
  return number;
}

function normalizeEnabled(value, fallback = true) {
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase();
    if (text === 'false' || text === '0' || text === 'off') return false;
    if (text === 'true' || text === '1' || text === 'on') return true;
  }
  return Boolean(value);
}

function normalizeKey(value) {
  const key = String(value ?? '').trim();
  if (!key) return { error: '密钥不能为空' };
  if (key.length > AI_UPSTREAM_KEY_MAX_LENGTH) {
    return { error: `密钥不能超过 ${AI_UPSTREAM_KEY_MAX_LENGTH} 个字符` };
  }
  if (/\s/.test(key)) return { error: '密钥不能包含空白字符' };
  return { key };
}

/** 校验新增/编辑字段；key 为空表示保留旧密钥（编辑时）。 */
export function normalizeUpstreamKeyInput(input = {}, { requireKey = false } = {}) {
  const errors = [];
  const value = {
    name: safeName(input.name),
    key: '',
    weight: AI_UPSTREAM_KEY_WEIGHT_DEFAULT,
    enabled: normalizeEnabled(input.enabled, true),
  };
  if (!value.name) errors.push('名称必须为 1–60 个字符，且不能包含控制字符');
  if (input.weight !== undefined) {
    const weight = normalizeWeight(input.weight);
    if (weight === null) errors.push('权重必须是 1–100 的整数');
    else value.weight = weight;
  }
  if (requireKey || (input.key !== undefined && input.key !== null && String(input.key).trim())) {
    const keyResult = normalizeKey(input.key);
    if (keyResult.error) errors.push(keyResult.error);
    else value.key = keyResult.key;
  }
  return { errors, value };
}

function rowToKey(row, now = Date.now()) {
  const cooling = row.cooldown_until ? Date.parse(row.cooldown_until) > now : false;
  return {
    id: Number(row.id),
    name: row.name,
    mask: row.key_prefix || '****',
    enabled: Boolean(row.enabled),
    weight: Number(row.weight) || AI_UPSTREAM_KEY_WEIGHT_DEFAULT,
    isDefault: false,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at || '',
    cooldownUntil: cooling ? row.cooldown_until : '',
    cooling,
    failureCount: Math.max(0, Number(row.failure_count) || 0),
    lastErrorCode: cooling ? row.last_error_code || '' : '',
  };
}

export function listUpstreamKeys(resourceId, now = Date.now()) {
  const resource = findResourceById(resourceId);
  if (!resource) return null;
  const rows = db
    .prepare('SELECT * FROM ai_upstream_keys WHERE resource_id = ? ORDER BY id ASC')
    .all(Number(resourceId));
  const state = defaultKeyStates.get(Number(resourceId)) || {};
  const cooling = state.cooldownUntil && state.cooldownUntil > now;
  const defaultRow = findResourceRowById(resourceId);
  const defaultPlain = defaultRow?.ai_key ? decryptSecret(defaultRow.ai_key) : null;
  return {
    strategy: resource.ai?.keyStrategy === 'first' ? 'first' : 'rotate',
    max: AI_UPSTREAM_KEY_MAX,
    count: rows.length + (resource.ai?.hasKey ? 1 : 0),
    defaultKey: {
      id: 'default',
      name: '默认密钥（原 AI Key）',
      mask: defaultPlain ? maskSecret(defaultPlain) : resource.ai?.hasKey ? '****' : '',
      enabled: true,
      weight: AI_UPSTREAM_KEY_WEIGHT_DEFAULT,
      isDefault: true,
      createdAt: '',
      lastUsedAt: state.lastUsedAt || '',
      cooldownUntil: cooling ? nowIso(state.cooldownUntil) : '',
      cooling: Boolean(cooling),
      failureCount: Math.max(0, Number(state.failureCount) || 0),
      lastErrorCode: cooling ? state.lastErrorCode || '' : '',
      set: Boolean(resource.ai?.hasKey),
    },
    items: rows.map((row) => rowToKey(row, now)),
  };
}

function countKeys(resource) {
  const extra = db
    .prepare('SELECT COUNT(*) AS count FROM ai_upstream_keys WHERE resource_id = ?')
    .get(Number(resource.id));
  return Number(extra?.count || 0) + (resource.ai?.hasKey ? 1 : 0);
}

export function createUpstreamKey(resourceId, input = {}, now = Date.now()) {
  const resource = findResourceById(resourceId);
  if (!resource) throw new HttpError(404, 'AI 模型不存在');
  if (resource.kind !== 'ai_model') throw new HttpError(400, '该资源不是 AI 模型');
  const { errors, value } = normalizeUpstreamKeyInput(input, { requireKey: true });
  if (errors.length) {
    throw new HttpError(400, errors[0], { code: 'invalid_upstream_key', errors });
  }
  if (countKeys(resource) >= AI_UPSTREAM_KEY_MAX) {
    throw new HttpError(400, `每个 AI 模型最多 ${AI_UPSTREAM_KEY_MAX} 个上游密钥`, {
      code: 'too_many_upstream_keys',
    });
  }
  const createdAt = nowIso(now);
  const result = db
    .prepare(
      `INSERT INTO ai_upstream_keys
         (resource_id, name, key_cipher, key_prefix, enabled, weight, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      resource.id,
      value.name,
      encryptSecret(value.key),
      maskSecret(value.key),
      value.enabled ? 1 : 0,
      value.weight,
      createdAt
    );
  return rowToKey(
    db.prepare('SELECT * FROM ai_upstream_keys WHERE id = ?').get(result.lastInsertRowid),
    now
  );
}

export function updateUpstreamKey(resourceId, keyId, input = {}, now = Date.now()) {
  const resource = findResourceById(resourceId);
  if (!resource) throw new HttpError(404, 'AI 模型不存在');
  const row = db
    .prepare('SELECT * FROM ai_upstream_keys WHERE id = ? AND resource_id = ?')
    .get(Number(keyId), Number(resourceId));
  if (!row) throw new HttpError(404, '上游密钥不存在');
  const { errors, value } = normalizeUpstreamKeyInput(
    {
      name: input.name === undefined ? row.name : input.name,
      weight: input.weight === undefined ? row.weight : input.weight,
      enabled: input.enabled === undefined ? Boolean(row.enabled) : input.enabled,
      key: input.key,
    },
    { requireKey: false }
  );
  if (errors.length) {
    throw new HttpError(400, errors[0], { code: 'invalid_upstream_key', errors });
  }
  const keyCipher = value.key ? encryptSecret(value.key) : row.key_cipher;
  const keyPrefix = value.key ? maskSecret(value.key) : row.key_prefix;
  const resetState = Boolean(value.key);
  db.prepare(
    `UPDATE ai_upstream_keys SET
       name = ?, key_cipher = ?, key_prefix = ?, enabled = ?, weight = ?,
       cooldown_until = ${resetState ? 'NULL' : 'cooldown_until'},
       failure_count = ${resetState ? '0' : 'failure_count'},
       last_error_code = ${resetState ? "''" : 'last_error_code'}
     WHERE id = ? AND resource_id = ?`
  ).run(
    value.name,
    keyCipher,
    keyPrefix,
    value.enabled ? 1 : 0,
    value.weight,
    Number(keyId),
    Number(resourceId)
  );
  return rowToKey(
    db.prepare('SELECT * FROM ai_upstream_keys WHERE id = ?').get(Number(keyId)),
    now
  );
}

export function deleteUpstreamKey(resourceId, keyId) {
  const resource = findResourceById(resourceId);
  if (!resource) throw new HttpError(404, 'AI 模型不存在');
  const result = db
    .prepare('DELETE FROM ai_upstream_keys WHERE id = ? AND resource_id = ?')
    .run(Number(keyId), Number(resourceId));
  if (!result.changes) throw new HttpError(404, '上游密钥不存在');
  return true;
}

/** 是否配置了额外 key；没有时网关必须走 1.29.1 的单 key 原路径。 */
export function hasEnabledExtraKeys(resourceId) {
  const row = db
    .prepare(
      'SELECT id FROM ai_upstream_keys WHERE resource_id = ? AND enabled = 1 LIMIT 1'
    )
    .get(Number(resourceId));
  return Boolean(row);
}

function keyEntries(resource, now) {
  const entries = [];
  const row = findResourceRowById(resource.id);
  const state = defaultKeyStates.get(Number(resource.id)) || {};
  if (row?.ai_key) {
    const key = decryptSecret(row.ai_key);
    if (key != null) {
      entries.push({
        id: 'default',
        key,
        mask: maskSecret(key),
        isDefault: true,
        weight: AI_UPSTREAM_KEY_WEIGHT_DEFAULT,
        enabled: true,
        cooldownUntil: Number(state.cooldownUntil) || 0,
      });
    }
  }
  const extras = db
    .prepare(
      'SELECT * FROM ai_upstream_keys WHERE resource_id = ? AND enabled = 1 ORDER BY id ASC'
    )
    .all(Number(resource.id));
  for (const extra of extras) {
    const key = decryptSecret(extra.key_cipher);
    if (key == null) continue;
    entries.push({
      id: Number(extra.id),
      key,
      mask: extra.key_prefix || maskSecret(key),
      isDefault: false,
      weight: Number(extra.weight) || AI_UPSTREAM_KEY_WEIGHT_DEFAULT,
      enabled: true,
      cooldownUntil: extra.cooldown_until ? Date.parse(extra.cooldown_until) || 0 : 0,
    });
  }
  void now;
  return entries;
}

function orderByWeight(entries) {
  /*
   * 权重决定失败后的尝试顺序，同等权重保持配置顺序（默认 key 在前，
   * 其余按 id 升序）。用稳定排序而不是随机抽取，避免同一请求重试时
   * 顺序抖动，也让测试与审计可预测。
   */
  return entries
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => {
      const diff = (Number(b.entry.weight) || 0) - (Number(a.entry.weight) || 0);
      return diff || a.index - b.index;
    })
    .map((item) => item.entry);
}

/**
 * 选出本次请求可尝试的 key（最多 3 个）。冷却中的 key 排除；
 * 全部冷却时返回 []，由网关跳过该模型。
 */
export function selectUpstreamKeys(resource, { now = Date.now(), strategy } = {}) {
  const policy = strategy || resource?.ai?.keyStrategy || 'rotate';
  const entries = keyEntries(resource, now).filter(
    (entry) => !entry.cooldownUntil || entry.cooldownUntil <= now
  );
  if (!entries.length) return [];
  let ordered;
  if (policy === 'first') {
    ordered = [
      ...entries.filter((entry) => entry.isDefault),
      ...entries.filter((entry) => !entry.isDefault),
    ];
  } else {
    /*
     * rotate：先按游标选出本次首个 key，再按权重排剩余 key。
     * 游标保证连续请求不会重复落到同一个 key；权重仍决定失败后的尝试顺序。
     */
    const cursor = rotateCursors.get(Number(resource?.id)) || 0;
    rotateCursors.set(Number(resource?.id), cursor + 1);
    const start = entries[cursor % entries.length];
    const remaining = entries.filter((entry) => entry !== start);
    ordered = [start, ...orderByWeight(remaining)];
  }
  return ordered.slice(0, AI_UPSTREAM_KEY_MAX_ATTEMPTS);
}

function cooldownFor(status) {
  const code = Number(status) || 0;
  if (code === 401 || code === 403) return UPSTREAM_KEY_COOLDOWNS.auth;
  if (code === 429) return UPSTREAM_KEY_COOLDOWNS.rateLimit;
  return UPSTREAM_KEY_COOLDOWNS.unavailable;
}

export function upstreamKeyErrorCode(status) {
  const code = Number(status) || 0;
  if (code === 0) return 'network';
  return String(code);
}

/** 记录一次 key 级失败；status=0 表示网络错误/超时。 */
export function markUpstreamKeyFailure(resourceId, keyEntry, status, now = Date.now()) {
  if (!keyEntry) return;
  const duration = cooldownFor(status);
  const until = now + duration;
  const code = upstreamKeyErrorCode(status);
  if (keyEntry.isDefault || keyEntry.id === 'default') {
    const state = defaultKeyStates.get(Number(resourceId)) || {};
    defaultKeyStates.set(Number(resourceId), {
      ...state,
      cooldownUntil: until,
      failureCount: (Number(state.failureCount) || 0) + 1,
      lastErrorCode: code,
    });
    return;
  }
  const row = db
    .prepare(
      'SELECT failure_count FROM ai_upstream_keys WHERE id = ? AND resource_id = ?'
    )
    .get(Number(keyEntry.id), Number(resourceId));
  if (!row) return;
  db.prepare(
    `UPDATE ai_upstream_keys SET
       cooldown_until = ?, failure_count = ?, last_error_code = ?
     WHERE id = ? AND resource_id = ?`
  ).run(
    new Date(until).toISOString(),
    (Number(row.failure_count) || 0) + 1,
    code,
    Number(keyEntry.id),
    Number(resourceId)
  );
}

export function markUpstreamKeySuccess(resourceId, keyEntry, now = Date.now()) {
  if (!keyEntry) return;
  if (keyEntry.isDefault || keyEntry.id === 'default') {
    defaultKeyStates.set(Number(resourceId), {
      cooldownUntil: 0,
      failureCount: 0,
      lastErrorCode: '',
      lastUsedAt: nowIso(now),
    });
    return;
  }
  db.prepare(
    `UPDATE ai_upstream_keys SET
       cooldown_until = NULL, failure_count = 0, last_error_code = '', last_used_at = ?
     WHERE id = ? AND resource_id = ?`
  ).run(nowIso(now), Number(keyEntry.id), Number(resourceId));
}

/** 仅测试使用：清空默认 key 的内存冷却状态。 */
export function resetUpstreamKeyState() {
  defaultKeyStates.clear();
  rotateCursors.clear();
}
