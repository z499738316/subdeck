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
  syncKeyBudgetState,
  createUsageCounters,
  deriveVideoSigningKey,
  signVideoId as signVideoIdCore,
  verifyVideoId as verifyVideoIdCore,
} from '../../ai-gateway/core.js';
import {
  ASR_READ_TIMEOUT_MS,
  COUNT_TOKENS_TIMEOUT_MS,
  STREAM_IDLE_TIMEOUT_MS,
  UPSTREAM_TIMEOUT_MS,
} from '../../ai-gateway/constants.js';
import { findResourceRow, resourceView } from '../../b3b/service.js';
import { createAccessKeyAuth, type AuthResolution } from '../../b3b/aggregates/access-keys/auth.js';
import { createAccessKeyRepository } from '../../b3b/aggregates/access-keys/repository.js';
import { HttpError } from '../../../infra/errors.js';
import { outboundFetch } from '../../../infra/outbound-http.js';
import {
  budgetHasConfig,
  budgetIsActive,
  parseAiBudget,
} from '../../../shared/ai/budget-config.js';
import type { AiBudgetValue } from '../../../types/ai.js';
import type { PlatformDatabase, SqlRow } from '../../../types/db.js';
import type { QuotaLimits } from './quota.js';

const AI_UPSTREAM_KEY_MAX_ATTEMPTS = 3;
const UPSTREAM_KEY_COOLDOWNS = Object.freeze({
  auth: 300_000,
  rateLimit: 30_000,
  unavailable: 15_000,
});

/**
 * signVideoId 的本地 seam：DEP-P2 #6 起 jose 签名为异步，
 * 运行期接受 number|null 的 rowIndex 与非空 signingKey（video-signing.ts 内既有判定）。
 */
type SignVideoId = (
  resourceId: number,
  upstreamId: string,
  issuedAt: number,
  rowIndex: number | null | undefined,
  mapping: string,
  signingKey: Buffer | null | undefined,
  binding: unknown,
) => Promise<string>;

const signVideoIdSeam = signVideoIdCore as SignVideoId;

/** settings 读取 seam：缺行返回 fallback（原值语义不变）。 */
type SettingReader = (key: string, fallback?: unknown) => unknown;

/** 注入 crypto seam：只声明网关用到的 decryptSecret（原件透传，失败返回 null）。 */
interface SecretCrypto {
  decryptSecret(payload: string | null): string | null;
}

/** aggregates 行（SQL 行 → 本地行接口，只在查询边界断言）。 */
interface AggregateRow extends SqlRow {
  id: number;
  name: string;
  slug: string;
  kind: string;
  enabled: number;
  expires_at: string | null;
  access_keys_migrated: number;
  hidden: number;
  config: string;
  revision: number | null;
}

/** ai_upstream_keys 行（含解密输入与冷却状态）。 */
interface UpstreamKeyRow extends SqlRow {
  id: number;
  name: string;
  key_cipher: string | null;
  key_prefix: string | null;
  cooldown_until: string | null;
}

interface KeyFailureRow extends SqlRow {
  failure_count: number | null;
}

/** 交给网关 core 的上游密钥条目（内存，不含密文）。 */
interface UpstreamKeyEntry {
  id: number;
  name: string;
  key: string;
  mask: string;
  enabled: boolean;
  cooldownUntil: number;
}

/** 上游 Key 查找入参：resource 行对象或资源 id。 */
interface KeyResourceRef {
  id?: unknown;
}

interface KeyEntryLike {
  id?: unknown;
}

/** 聚合行 → 网关路由/预算读取的最小视图（运行期形状不变）。 */
interface AggregateRecord {
  id: number;
  name: string;
  slug: string;
  kind: string;
  enabled: boolean;
  expiresAt: string | null;
  accessKeysMigrated: boolean;
  accessKeyState: AggregateAccessKeyState;
  hidden: boolean;
  config: Record<string, unknown>;
  revision: number;
}

type AggregateAccessKeyState = 'none' | 'enabled' | 'all_disabled';

interface AggregateKeyCounts extends SqlRow {
  total: number | null;
  enabled: number | null;
}

/** b3b access-keys 鉴权结果中的密钥标识：网关只读既有字段。 */
interface GatewayAccessKey extends Record<string, unknown> {
  id: number;
  name: unknown;
  mask?: unknown;
  quota: QuotaLimits | null;
}

interface GatewayAuthResolution extends AuthResolution {
  key: GatewayAccessKey | null;
}

function cooldownFor(status: unknown) {
  const code = Number(status) || 0;
  if (code === 401 || code === 403) return UPSTREAM_KEY_COOLDOWNS.auth;
  if (code === 429) return UPSTREAM_KEY_COOLDOWNS.rateLimit;
  if (code === 0 || code === 408 || code >= 500) return UPSTREAM_KEY_COOLDOWNS.unavailable;
  return 0;
}

function upstreamKeyErrorCode(status: unknown) {
  const code = Number(status) || 0;
  return code === 0 ? 'network' : String(code);
}

function nowIso(now: number) {
  return new Date(now).toISOString();
}

function parseThinkingThreshold(value: unknown) {
  const text = String(value ?? '').trim();
  if (!/^\d+$/.test(text)) return null;
  const number = Number(text);
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

/** 与 settings 域 thinking 读取语义一致：DB > env > 默认。 */
function readThinkingConfig(getSetting: SettingReader) {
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

function parseConfig(value: string) {
  try {
    const parsed = JSON.parse(value || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** 以密钥表行判断零密钥/全停用；未迁移（含缺 key/写入失败）按零密钥 fail-closed。 */
function aggregateAccessKeyState(db: PlatformDatabase, row: AggregateRow): AggregateAccessKeyState {
  if (!row.access_keys_migrated) {
    return 'none';
  }
  const counts = db
    .prepare(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN enabled = 1 THEN 1 ELSE 0 END) AS enabled
         FROM aggregate_access_keys WHERE aggregate_id = ?`,
    )
    .get(Number(row.id)) as AggregateKeyCounts | undefined;
  if (!Number(counts?.total || 0)) return 'none';
  return Number(counts?.enabled || 0) > 0 ? 'enabled' : 'all_disabled';
}

function createAggregateLookup(db: PlatformDatabase) {
  return (slug: unknown, kind: unknown): AggregateRecord | null => {
    const row = db
      .prepare('SELECT * FROM aggregates WHERE slug = ? AND kind = ?')
      .get(String(slug), String(kind)) as AggregateRow | undefined;
    if (!row) return null;
    return {
      id: Number(row.id),
      name: row.name,
      slug: row.slug,
      kind: row.kind,
      enabled: Boolean(row.enabled),
      expiresAt: row.expires_at || null,
      accessKeysMigrated: Boolean(row.access_keys_migrated),
      accessKeyState: aggregateAccessKeyState(db, row),
      hidden: Boolean(row.hidden),
      config: parseConfig(row.config),
      revision: Number(row.revision) || 0,
    };
  };
}

function createResourceLookup(db: PlatformDatabase) {
  function hasEnabledKey(resourceId: unknown) {
    return Boolean(
      db
        .prepare('SELECT 1 FROM ai_upstream_keys WHERE resource_id = ? AND enabled = 1 LIMIT 1')
        .get(Number(resourceId)),
    );
  }
  function lookupResource(id: unknown) {
    const numeric = Number(id);
    if (!Number.isSafeInteger(numeric) || numeric <= 0) return null;
    const row = findResourceRow(db, numeric);
    if (!row) return null;
    return resourceView(row, { includeContent: true, hasKey: hasEnabledKey(numeric) });
  }
  return { hasEnabledKey, lookupResource };
}

function markKeyFailure(
  db: PlatformDatabase,
  now: () => number,
  resourceId: unknown,
  keyEntry: KeyEntryLike | null,
  status: unknown,
) {
  if (!keyEntry || keyEntry.id === undefined) return;
  const duration = cooldownFor(status);
  if (duration <= 0) return;
  const row = db
    .prepare('SELECT failure_count FROM ai_upstream_keys WHERE id = ? AND resource_id = ?')
    .get(Number(keyEntry.id), Number(resourceId)) as KeyFailureRow | undefined;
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

function markKeySuccess(
  db: PlatformDatabase,
  now: () => number,
  resourceId: unknown,
  keyEntry: KeyEntryLike | null,
) {
  if (!keyEntry || keyEntry.id === undefined) return;
  db.prepare(
    `UPDATE ai_upstream_keys SET
       cooldown_until = NULL, failure_count = 0, last_error_code = '', last_used_at = ?
     WHERE id = ? AND resource_id = ?`,
  ).run(nowIso(now()), Number(keyEntry.id), Number(resourceId));
}

function readKeyEntries(
  db: PlatformDatabase,
  crypto: SecretCrypto,
  now: () => number,
  resource: KeyResourceRef | number | null,
) {
  const id = Number(resource && typeof resource === 'object' ? resource.id : resource);
  if (!Number.isSafeInteger(id) || id <= 0) return [];
  const rows = db
    .prepare(
      `SELECT * FROM ai_upstream_keys
       WHERE resource_id = ? AND enabled = 1
       ORDER BY sort ASC, id ASC`,
    )
    .all(id) as UpstreamKeyRow[];
  const current = now();
  const entries: UpstreamKeyEntry[] = [];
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

function createKeyStore({
  db,
  crypto,
  now,
}: {
  db: PlatformDatabase;
  crypto: SecretCrypto;
  now: () => number;
}) {
  return {
    selectUpstreamKeys: (resource: KeyResourceRef) => readKeyEntries(db, crypto, now, resource),
    firstEnabledKey: (resourceOrId: KeyResourceRef | number) =>
      readKeyEntries(db, crypto, now, resourceOrId)[0] || null,
    markUpstreamKeyFailure: (resourceId: unknown, keyEntry: KeyEntryLike | null, status: unknown) =>
      markKeyFailure(db, now, resourceId, keyEntry, status),
    markUpstreamKeySuccess: (resourceId: unknown, keyEntry: KeyEntryLike | null) =>
      markKeySuccess(db, now, resourceId, keyEntry),
  };
}

function createVideoTools({
  secretKey,
  lookupResource,
}: {
  secretKey: string | null;
  lookupResource: (id: unknown) => unknown;
}) {
  const signingKey = secretKey ? deriveVideoSigningKey(secretKey) : null;
  return {
    signVideoId: async (
      resourceId: number,
      upstreamId: string,
      issuedAt: number = Date.now(),
      rowIndex: number | null = null,
      mapping: string = '',
      aggregate: { id?: unknown; slug?: unknown } | null | undefined = null,
      rowModel: string = '',
    ) => {
      if (!signingKey) throw new HttpError(503, '视频签名不可用');
      return signVideoIdSeam(resourceId, upstreamId, issuedAt, rowIndex, mapping, signingKey, {
        aggregateId: aggregate?.id,
        aggregateSlug: aggregate?.slug,
        rowModel,
      });
    },
    verifyVideoId: async (token: unknown, aggregate: unknown) => {
      if (!signingKey) return null;
      return verifyVideoIdCore(token, aggregate, { signingKey, lookupResource });
    },
  };
}

function createRuntimeData({
  db,
  now,
  getSetting,
  notifyFailure,
  loadHolidayCalendar,
}: {
  db: PlatformDatabase;
  now: () => number;
  getSetting: SettingReader;
  notifyFailure: ((...args: unknown[]) => unknown) | null;
  loadHolidayCalendar: unknown;
}) {
  const state = createGatewayState({ now });
  const budget = createBudgetModule({
    db,
    getSetting,
    dispatchEvent: notifyFailure,
    now,
  });
  const usage = createUsageCounters({
    db,
    budget,
    now,
    loadHolidayCalendar,
  } as Parameters<typeof createUsageCounters>[0]);
  return { state, budget, usage };
}

/** 密钥预算每请求直读 DB（不依赖 auth 缓存）；非法/缺失/未启用返回 null。 */
function createAccessKeyBudgetReader(db: PlatformDatabase, now: () => number) {
  return (keyId: unknown): AiBudgetValue | null => {
    const id = Number(keyId);
    if (!Number.isSafeInteger(id) || id <= 0) return null;
    const row = db.prepare('SELECT budget_json FROM aggregate_access_keys WHERE id = ?').get(id) as
      { budget_json?: string | null } | undefined;
    const budget = parseAiBudget(row?.budget_json);
    syncKeyBudgetState(db, id, budget, now());
    if (!budgetHasConfig(budget) || !budgetIsActive(budget)) return null;
    return budget;
  };
}

function createAggregateAccess({
  db,
  crypto,
  now,
}: {
  db: PlatformDatabase;
  crypto: SecretCrypto;
  now: () => number;
}) {
  const repository = createAccessKeyRepository(db);
  const auth = createAccessKeyAuth({ repository, crypto });
  return {
    authenticateAggregate: (aggregate: AggregateRecord | null, credentials: string[]) =>
      auth.resolve({ aggregate, credentials }) as GatewayAuthResolution,
    recordAccessKeyUsage: (keyId: number) => {
      try {
        repository.touchUsage(Number(keyId), now());
      } catch {
        /* 统计失败不阻塞 AI 请求 */
      }
    },
  };
}

export interface B5aTimeoutOverrides {
  chat?: unknown;
  nonChat?: unknown;
  countTokens?: unknown;
  streamIdle?: unknown;
  asrRead?: unknown;
}

interface RuntimeDeps {
  db?: PlatformDatabase;
  crypto?: SecretCrypto;
  fetchImpl?: unknown;
  now?: () => number;
  getSetting?: SettingReader | null;
  notifyFailure?: ((...args: unknown[]) => unknown) | null;
  secretKey?: string | null;
  loadHolidayCalendar?: unknown;
  timeouts?: B5aTimeoutOverrides | null;
}

function positiveMs(value: unknown, fallback: number) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : fallback;
}

function resolveTimeouts(overrides: B5aTimeoutOverrides | null | undefined) {
  const source = overrides && typeof overrides === 'object' ? overrides : {};
  const nonChat = positiveMs(source.nonChat, 0);
  return {
    chat: positiveMs(source.chat, UPSTREAM_TIMEOUT_MS),
    nonChat: nonChat > 0 ? nonChat : undefined,
    countTokens: positiveMs(source.countTokens, COUNT_TOKENS_TIMEOUT_MS),
    streamIdle: positiveMs(source.streamIdle, STREAM_IDLE_TIMEOUT_MS),
    asrRead: positiveMs(source.asrRead, ASR_READ_TIMEOUT_MS),
  };
}

function createSettingReader(
  db: PlatformDatabase,
  getSetting: SettingReader | null | undefined,
): SettingReader {
  if (typeof getSetting === 'function') return getSetting;
  return (key: string, fallback: unknown = null) => {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    return row ? row.value : fallback;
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
  timeouts = null,
}: RuntimeDeps = {}) {
  if (!db || typeof db.prepare !== 'function') {
    throw new Error('B5a 网关需要 3.0 数据库连接');
  }
  if (!crypto || typeof crypto.decryptSecret !== 'function') {
    throw new Error('B5a 网关需要注入 crypto.decryptSecret');
  }
  const readSetting = createSettingReader(db, getSetting);
  const { state, budget, usage } = createRuntimeData({
    db,
    now,
    getSetting: readSetting,
    notifyFailure,
    loadHolidayCalendar,
  });
  const resolvedTimeouts = resolveTimeouts(timeouts);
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
    checkBudgetScope: (options: { current?: number; [key: string]: unknown } = {}) =>
      budget.checkBudgetScope({ ...options, current: options.current ?? now() }),
    budgetHttpError,
    readAccessKeyBudget: createAccessKeyBudgetReader(db, now),
    assertAggregateBudget: budget.assertNonChatAggregateBudget,
    recordAiUsage: usage.recordAiUsage,
    pruneAiUsageCounters: usage.pruneAiUsageCounters,
    recordGatewayFailure: (...args: unknown[]) => {
      if (typeof notifyFailure !== 'function') return;
      try {
        notifyFailure(...args);
      } catch {
        /* 通知失败不能影响网关响应 */
      }
    },
    readThinking: () => readThinkingConfig(readSetting),
    ...createVideoTools({ secretKey, lookupResource }),
    timeouts: resolvedTimeouts,
  };
}
