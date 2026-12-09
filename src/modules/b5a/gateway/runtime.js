/*
 * B5a AI 网关 3.0 runtime：把 3.0 baseline 连接、平台 crypto、fetch/clock、
 * 每实例内存状态与通知 seam 绑定到网关 core（routing/handlers 只认注入）。
 * 不 import 旧 src/db.js、src/infra/crypto.js、src/settings.js、src/logs.js、
 * src/notifications.js 或旧网关单例。
 */
import {
  budgetHttpError,
  createBudgetModule,
  createGatewayState,
  createUsageCounters,
  deriveVideoSigningKey,
  signVideoId as signVideoIdCore,
  verifyVideoId as verifyVideoIdCore,
} from '../../ai-gateway/core.js';
import { findResourceRow, resourceView } from '../../b3b/service.js';
import { createAccessKeyAuth } from '../../b3b/aggregates/access-keys/auth.js';
import { createAccessKeyRepository } from '../../b3b/aggregates/access-keys/repository.js';
import { HttpError } from '../../../infra/errors.js';
import { outboundFetch } from '../../../infra/outbound-http.js';

const AI_UPSTREAM_KEY_MAX_ATTEMPTS = 3;
const UPSTREAM_KEY_COOLDOWNS = Object.freeze({
  auth: 300_000,
  rateLimit: 30_000,
  unavailable: 15_000,
});

function cooldownFor(status) {
  const code = Number(status) || 0;
  if (code === 401 || code === 403) return UPSTREAM_KEY_COOLDOWNS.auth;
  if (code === 429) return UPSTREAM_KEY_COOLDOWNS.rateLimit;
  if (code === 0 || code >= 500) return UPSTREAM_KEY_COOLDOWNS.unavailable;
  return 0;
}

function upstreamKeyErrorCode(status) {
  const code = Number(status) || 0;
  return code === 0 ? 'network' : String(code);
}

function nowIso(now) {
  return new Date(now).toISOString();
}

function parseThinkingThreshold(value) {
  const text = String(value ?? '').trim();
  if (!/^\d+$/.test(text)) return null;
  const number = Number(text);
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

/** 与 settings 域 thinking 读取语义一致：DB > env > 默认。 */
function readThinkingConfig(getSetting) {
  const overrideValue = String(getSetting('ai_thinking_override', 'none') || '').trim();
  const override = ['always', 'never', 'none'].includes(overrideValue) ? overrideValue : 'none';
  const storedMode = String(getSetting('ai_thinking_mode', '') || '').trim();
  const mode =
    storedMode === 'passthrough' || storedMode === 'off'
      ? storedMode
      : String(process.env.AI_THINKING_MODE || '')
            .trim()
            .toLowerCase() === 'passthrough'
        ? 'passthrough'
        : 'off';
  const storedThreshold = parseThinkingThreshold(getSetting('ai_thinking_min_max_tokens', ''));
  const minMaxTokens =
    storedThreshold !== null
      ? storedThreshold
      : (parseThinkingThreshold(process.env.AI_THINKING_MIN_MAX_TOKENS) ?? 1024);
  return { override, mode, minMaxTokens };
}

function parseConfig(value) {
  try {
    const parsed = JSON.parse(value || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function createAggregateLookup(db) {
  return (slug, kind) => {
    const row = db
      .prepare('SELECT * FROM aggregates WHERE slug = ? AND kind = ?')
      .get(String(slug), String(kind));
    if (!row) return null;
    return {
      id: Number(row.id),
      name: row.name,
      slug: row.slug,
      kind: row.kind,
      enabled: Boolean(row.enabled),
      expiresAt: row.expires_at || null,
      accessToken: row.access_token || '',
      accessKeysMigrated: Boolean(row.access_keys_migrated),
      hidden: Boolean(row.hidden),
      config: parseConfig(row.config),
      revision: Number(row.revision) || 0,
    };
  };
}

function createResourceLookup(db) {
  function hasEnabledKey(resourceId) {
    return Boolean(
      db
        .prepare('SELECT 1 FROM ai_upstream_keys WHERE resource_id = ? AND enabled = 1 LIMIT 1')
        .get(Number(resourceId)),
    );
  }
  function lookupResource(id) {
    const numeric = Number(id);
    if (!Number.isSafeInteger(numeric) || numeric <= 0) return null;
    const row = findResourceRow(db, numeric);
    if (!row) return null;
    return resourceView(row, { includeContent: true, hasKey: hasEnabledKey(numeric) });
  }
  return { hasEnabledKey, lookupResource };
}

function markKeyFailure(db, now, resourceId, keyEntry, status) {
  if (!keyEntry || keyEntry.id === undefined) return;
  const duration = cooldownFor(status);
  if (duration <= 0) return;
  const row = db
    .prepare('SELECT failure_count FROM ai_upstream_keys WHERE id = ? AND resource_id = ?')
    .get(Number(keyEntry.id), Number(resourceId));
  if (!row) return;
  db.prepare(
    `UPDATE ai_upstream_keys SET
       cooldown_until = ?, failure_count = ?, last_error_code = ?
     WHERE id = ? AND resource_id = ?`,
  ).run(
    nowIso(now() + duration),
    (Number(row.failure_count) || 0) + 1,
    upstreamKeyErrorCode(status),
    Number(keyEntry.id),
    Number(resourceId),
  );
}

function markKeySuccess(db, now, resourceId, keyEntry) {
  if (!keyEntry || keyEntry.id === undefined) return;
  db.prepare(
    `UPDATE ai_upstream_keys SET
       cooldown_until = NULL, failure_count = 0, last_error_code = '', last_used_at = ?
     WHERE id = ? AND resource_id = ?`,
  ).run(nowIso(now()), Number(keyEntry.id), Number(resourceId));
}

function readKeyEntries(db, crypto, now, resource) {
  const id = Number(resource && typeof resource === 'object' ? resource.id : resource);
  if (!Number.isSafeInteger(id) || id <= 0) return [];
  const rows = db
    .prepare(
      `SELECT * FROM ai_upstream_keys
       WHERE resource_id = ? AND enabled = 1
       ORDER BY sort ASC, id ASC`,
    )
    .all(id);
  const current = now();
  const entries = [];
  for (const row of rows) {
    const key = crypto.decryptSecret(row.key_cipher);
    if (key == null) continue;
    entries.push({
      id: Number(row.id),
      name: row.name,
      key,
      mask: row.key_prefix || '',
      enabled: true,
      cooldownUntil: row.cooldown_until ? Date.parse(row.cooldown_until) || 0 : 0,
    });
  }
  return entries
    .filter((entry) => !entry.cooldownUntil || entry.cooldownUntil <= current)
    .slice(0, AI_UPSTREAM_KEY_MAX_ATTEMPTS);
}

function createKeyStore({ db, crypto, now }) {
  return {
    selectUpstreamKeys: (resource) => readKeyEntries(db, crypto, now, resource),
    firstEnabledKey: (resourceOrId) => readKeyEntries(db, crypto, now, resourceOrId)[0] || null,
    markUpstreamKeyFailure: (resourceId, keyEntry, status) =>
      markKeyFailure(db, now, resourceId, keyEntry, status),
    markUpstreamKeySuccess: (resourceId, keyEntry) => markKeySuccess(db, now, resourceId, keyEntry),
  };
}

function createVideoTools({ secretKey, lookupResource }) {
  const signingKey = secretKey ? deriveVideoSigningKey(secretKey) : null;
  return {
    signVideoId: (resourceId, upstreamId, issuedAt, rowIndex, mapping) => {
      if (!signingKey) throw new HttpError(503, '视频签名不可用');
      return signVideoIdCore(resourceId, upstreamId, issuedAt, rowIndex, mapping, signingKey);
    },
    verifyVideoId: (token, aggregate) => {
      if (!signingKey) return null;
      return verifyVideoIdCore(token, aggregate, { signingKey, lookupResource });
    },
  };
}

function createRuntimeData({ db, now, getSetting, notifyFailure, loadHolidayCalendar }) {
  const state = createGatewayState({ now });
  const budget = createBudgetModule({
    db,
    getSetting,
    dispatchEvent: notifyFailure,
    now,
  });
  const usage = createUsageCounters({ db, budget, now, loadHolidayCalendar });
  return { state, budget, usage };
}

function createAggregateAccess({ db, crypto, now }) {
  const repository = createAccessKeyRepository(db);
  const auth = createAccessKeyAuth({ repository, crypto });
  return {
    authenticateAggregate: (aggregate, credentials) => auth.resolve({ aggregate, credentials }),
    recordAccessKeyUsage: (keyId) => {
      try {
        repository.touchUsage(Number(keyId), now());
      } catch {
        /* 统计失败不阻塞 AI 请求 */
      }
    },
  };
}

export function createB5aGatewayRuntime({
  db,
  crypto,
  fetchImpl = outboundFetch,
  now = Date.now,
  getSetting,
  notifyFailure = null,
  secretKey = null,
  loadHolidayCalendar = null,
} = {}) {
  if (!db || typeof db.prepare !== 'function') {
    throw new Error('B5a 网关需要 3.0 数据库连接');
  }
  if (!crypto || typeof crypto.decryptSecret !== 'function') {
    throw new Error('B5a 网关需要注入 crypto.decryptSecret');
  }
  const readSetting =
    typeof getSetting === 'function'
      ? getSetting
      : (key, fallback = null) => {
          const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
          return row ? row.value : fallback;
        };
  const { state, budget, usage } = createRuntimeData({
    db,
    now,
    getSetting: readSetting,
    notifyFailure,
    loadHolidayCalendar,
  });
  const { hasEnabledKey, lookupResource } = createResourceLookup(db);
  return {
    db,
    crypto,
    fetchImpl,
    now,
    state,
    findAggregateBySlugAndKind: createAggregateLookup(db),
    lookupResource,
    hasEnabledKey,
    ...createAggregateAccess({ db, crypto, now }),
    ...createKeyStore({ db, crypto, now }),
    checkBudgetScope: (options = {}) =>
      budget.checkBudgetScope({ ...options, current: options.current ?? now() }),
    budgetHttpError,
    assertAggregateBudget: budget.assertNonChatAggregateBudget,
    recordAiUsage: usage.recordAiUsage,
    pruneAiUsageCounters: usage.pruneAiUsageCounters,
    recordGatewayFailure: (...args) => {
      if (typeof notifyFailure !== 'function') return;
      try {
        notifyFailure(...args);
      } catch {
        /* 通知失败不能影响网关响应 */
      }
    },
    readThinking: () => readThinkingConfig(readSetting),
    ...createVideoTools({ secretKey, lookupResource }),
  };
}
