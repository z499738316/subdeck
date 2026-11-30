import { decryptSecret, maskSecret } from '../../../infra/crypto.js';
import { db } from '../../../db.js';
import { TTS_CONTROL_RE } from '../constants.js';

/*
 * 上游密钥有序列表（P1a 1a，01 §3.4）：
 * - ai_upstream_keys 是唯一密钥列表（原默认密钥启动迁移为第一行）；
 * - 按 sort ASC, id ASC 使用，第一个启用的密钥优先；
 * - 无默认密钥/权重/轮换策略；启用状态显式保存在 enabled；
 * - 单请求最多尝试 3 个密钥；失败只冷却，不自动禁用（第二批）。
 */
export const AI_UPSTREAM_KEY_MAX = 10;
export const AI_UPSTREAM_KEY_MAX_ATTEMPTS = 3;
export const AI_UPSTREAM_KEY_NAME_MAX = 60;
export const AI_UPSTREAM_KEY_MAX_LENGTH = 4096;

export const UPSTREAM_KEY_COOLDOWNS = Object.freeze({
  auth: 300_000,
  rateLimit: 30_000,
  unavailable: 15_000,
});

export function nowIso(now) {
  return new Date(now).toISOString();
}

export function safeName(value) {
  const text = String(value ?? '').trim();
  if (!text) return '';
  if (text.length > AI_UPSTREAM_KEY_NAME_MAX) return '';
  if (TTS_CONTROL_RE.test(text)) return '';
  return text;
}

export function normalizeKey(value) {
  const key = String(value ?? '').trim();
  if (!key) return { error: '密钥不能为空' };
  if (key.length > AI_UPSTREAM_KEY_MAX_LENGTH) {
    return { error: `密钥不能超过 ${AI_UPSTREAM_KEY_MAX_LENGTH} 个字符` };
  }
  if (/\s/.test(key)) return { error: '密钥不能包含空白字符' };
  return { key };
}

function resourceIdOf(resourceOrId) {
  return Number(resourceOrId && typeof resourceOrId === 'object' ? resourceOrId.id : resourceOrId);
}

export function rowToKey(row, now = Date.now()) {
  const cooling = row.cooldown_until ? Date.parse(row.cooldown_until) > now : false;
  const sort = Number(row.sort);
  return {
    id: Number(row.id),
    name: row.name,
    mask: row.key_prefix || '****',
    enabled: Boolean(row.enabled),
    sort: Number.isSafeInteger(sort) && sort >= 0 ? sort : 0,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at || '',
    cooldownUntil: cooling ? row.cooldown_until : '',
    cooling,
    failureCount: Math.max(0, Number(row.failure_count) || 0),
    lastErrorCode: cooling ? row.last_error_code || '' : '',
  };
}

export function countKeys(resourceOrId) {
  const row = db
    .prepare('SELECT COUNT(*) AS count FROM ai_upstream_keys WHERE resource_id = ?')
    .get(resourceIdOf(resourceOrId));
  return Number(row?.count || 0);
}

export function enabledKeyCount(resourceOrId) {
  const row = db
    .prepare('SELECT COUNT(*) AS count FROM ai_upstream_keys WHERE resource_id = ? AND enabled = 1')
    .get(resourceIdOf(resourceOrId));
  return Number(row?.count || 0);
}

export function hasEnabledKey(resourceOrId) {
  return enabledKeyCount(resourceOrId) > 0;
}

/** 新密钥追加到末尾：MAX(sort)+1；空列表从 0 开始。 */
export function nextKeySort(resourceOrId) {
  const next = Number(
    db
      .prepare(
        'SELECT COALESCE(MAX(sort), -1) + 1 AS next FROM ai_upstream_keys WHERE resource_id = ?',
      )
      .get(resourceIdOf(resourceOrId))?.next,
  );
  return Number.isSafeInteger(next) && next >= 0 ? next : 0;
}

/** 启用密钥条目（按 sort ASC, id ASC）；解密失败的键跳过，不抛错。 */
export function keyEntries(resourceOrId, now = Date.now()) {
  void now;
  const rows = db
    .prepare(
      `SELECT * FROM ai_upstream_keys
       WHERE resource_id = ? AND enabled = 1
       ORDER BY sort ASC, id ASC`,
    )
    .all(resourceIdOf(resourceOrId));
  const entries = [];
  for (const row of rows) {
    const key = decryptSecret(row.key_cipher);
    if (key == null) continue;
    entries.push({
      id: Number(row.id),
      name: row.name,
      key,
      mask: row.key_prefix || maskSecret(key),
      enabled: true,
      cooldownUntil: row.cooldown_until ? Date.parse(row.cooldown_until) || 0 : 0,
    });
  }
  return entries;
}

/** 第一个启用密钥（测试连接/FetchModels/无重试路径使用）。 */
export function firstEnabledKey(resourceOrId) {
  return keyEntries(resourceOrId)[0] || null;
}

/**
 * 访问日志观测用的密钥标识：只带 id 与名称，不带 key / mask / key_cipher。
 * auth=none 的条目 id 是字符串 'none'，日志统一记数字 0 且不写名称。
 */
export function keyLogIdentity(entry) {
  if (!entry || entry.id === undefined || entry.id === null) return null;
  if (entry.id === 'none') return { id: 0, name: '' };
  const id = Number(entry.id);
  if (!Number.isSafeInteger(id) || id < 0) return null;
  return { id, name: String(entry.name || '') };
}

/** 测试使用：清空内存缓存（有序列表无内存状态，保留导出以兼容调用方）。 */
export function resetUpstreamKeyCaches() {}

/** 只有鉴权失败/限流/5xx/网络错误进入冷却；其他 4xx 是请求问题，不冷却密钥。 */
export function cooldownFor(status) {
  const code = Number(status) || 0;
  if (code === 401 || code === 403) return UPSTREAM_KEY_COOLDOWNS.auth;
  if (code === 429) return UPSTREAM_KEY_COOLDOWNS.rateLimit;
  if (code === 0 || code >= 500) return UPSTREAM_KEY_COOLDOWNS.unavailable;
  return 0;
}
