import { decryptSecret, maskSecret } from '../../../infra/crypto.js';
import { db, findResourceRowById } from '../../../db.js';
import { TTS_CONTROL_RE } from '../constants.js';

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

export function normalizeWeight(value, fallback = AI_UPSTREAM_KEY_WEIGHT_DEFAULT) {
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

export function normalizeEnabled(value, fallback = true) {
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase();
    if (text === 'false' || text === '0' || text === 'off') return false;
    if (text === 'true' || text === '1' || text === 'on') return true;
  }
  return Boolean(value);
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

export function rowToKey(row, now = Date.now()) {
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

export function countKeys(resource) {
  const extra = db
    .prepare('SELECT COUNT(*) AS count FROM ai_upstream_keys WHERE resource_id = ?')
    .get(Number(resource.id));
  return Number(extra?.count || 0) + (resource.ai?.hasKey ? 1 : 0);
}

export function getDefaultKeyState(resourceId) {
  return defaultKeyStates.get(Number(resourceId)) || {};
}

export function setDefaultKeyState(resourceId, state) {
  defaultKeyStates.set(Number(resourceId), state);
}

export function nextRotateCursor(resourceId) {
  const cursor = rotateCursors.get(Number(resourceId)) || 0;
  rotateCursors.set(Number(resourceId), cursor + 1);
  return cursor;
}

export function resetUpstreamKeyCaches() {
  defaultKeyStates.clear();
  rotateCursors.clear();
}

export function keyEntries(resource, now) {
  const entries = [];
  const row = findResourceRowById(resource.id);
  const state = getDefaultKeyState(resource.id);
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
    .prepare('SELECT * FROM ai_upstream_keys WHERE resource_id = ? AND enabled = 1 ORDER BY id ASC')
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

export function orderByWeight(entries) {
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

export function cooldownFor(status) {
  const code = Number(status) || 0;
  if (code === 401 || code === 403) return UPSTREAM_KEY_COOLDOWNS.auth;
  if (code === 429) return UPSTREAM_KEY_COOLDOWNS.rateLimit;
  return UPSTREAM_KEY_COOLDOWNS.unavailable;
}
