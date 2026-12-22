/*
 * B3b 订阅本地状态 repository：subscription_states / subscription_access_tokens 与
 * 隐藏链接（hidden 聚合）。只使用 3.0 baseline 列；token 用注入 crypto 加解密，
 * 读取接口只暴露 hasAccessToken。所有 SQL 参数化。
 */
import type { PlatformDatabase, SqlRow } from '../../../types/db.js';
import { syncHiddenAggregateAccessKey } from '../aggregates/access-keys/migrate.js';
import { HttpError } from '../../../infra/errors.js';
import { moduleLogger } from '../../../infra/logger.js';
import { allocateSlug } from '../../../shared/slug.js';
import {
  normalizeSubscriptionNames,
  subscriptionIdForName,
  subscriptionMemberName,
} from '../subscription-id.js';
import {
  cleanProfileReferences,
  clearFailureSummary,
  clearReferencedContentCacheRows,
  type ClearContentCachesOptions,
} from './content-change.js';
import { createSubscriptionMetaOperations } from './host-model.js';
import type { SubscriptionMetaOperations } from './host-model.js';
import { hasTokens } from './token-queries.js';

export interface SubscriptionCrypto {
  encryptSecret(plain: string): string;
  decryptSecret(payload: string): string | null;
}

export interface SubscriptionLinkRecord {
  id: number;
  slug: string;
  name: string;
  publicPath: string;
  hasAccessToken: boolean;
  enabled: boolean;
  hidden: boolean;
}

export interface SubscriptionRepositoryContext {
  db: PlatformDatabase;
  crypto: SubscriptionCrypto;
  clock: () => number;
}

export interface SubscriptionRepository extends SubscriptionMetaOperations {
  transaction<T>(fn: () => T): T;
  listStates(): Map<string, boolean>;
  isEnabled(name: string): boolean;
  setState(name: string, enabled: boolean): { name: string; enabled: boolean };
  deleteState(name: string): void;
  getToken(name: string): string;
  hasToken(name: string): boolean;
  hasTokens(names: string[]): Set<string>;
  setToken(name: string, token: string): void;
  hiddenLinks(): Map<string, SubscriptionLinkRecord>;
  findHiddenLink(name: string): SubscriptionLinkRecord | null;
  createHiddenLink(name: string, token: string): SubscriptionLinkRecord;
  deleteHiddenLink(id: number): void;
  syncHiddenToken(name: string, token: string): void;
  deleteHiddenLinks(name: string): number[];
  listReferencedAggregateIds(name: string): number[];
  clearReferencedContentCaches(name: string, options?: ClearContentCachesOptions): number;
  deleteCheckData(name: string): void;
  findNameById(id: string): string | null;
  findSubscriptionNameById(id: number): string | null;
  localSubscriptionNames(): Set<string>;
  pendingCleanup(): PendingCleanupState;
  savePendingCleanup(state: PendingCleanupState): void;
  cleanProfileReferences(name: string): number;
  aggregateRowExists(id: number): boolean;
}

interface StateRow extends SqlRow {
  name: string;
  enabled: number;
}

interface TokenRow extends SqlRow {
  name: string;
  secret_encrypted: string | null;
}

interface HiddenLinkRow extends SqlRow {
  id: number;
  name: string;
  slug: string;
  config: string | null;
  enabled: number;
  has_key: number;
}

interface AggregateRow extends SqlRow {
  id: number;
  config: string | null;
}

interface ConfigRow extends SqlRow {
  config: string | null;
}

interface NameRow extends SqlRow {
  name: string;
}

interface SlugFoundRow extends SqlRow {
  found: number;
}

interface LinkRowInput {
  id: number | bigint;
  slug: string;
  name: string;
  enabled: number | bigint;
}

function nowIso(clock: () => number): string {
  return new Date(Number(clock())).toISOString();
}

export const PENDING_CLEANUP_META_KEY = 'subscription_engine_cleanup_v1';
const PENDING_MAX_ITEMS = 2000;
const CONTROL_TEXT_RE = /[\u0000-\u001f\u007f]/; // eslint-disable-line no-control-regex -- 拒绝控制字符

export interface PendingCleanupState {
  names: string[];
  hiddenIds: number[];
}

export function sanitizePendingNames(raw: unknown): string[] {
  const names: string[] = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    if (typeof item !== 'string') continue;
    const name = item.trim();
    if (!name || name.includes('/') || name.length > 128 || CONTROL_TEXT_RE.test(name)) continue;
    if (!names.includes(name)) names.push(name);
  }
  return names.slice(-PENDING_MAX_ITEMS);
}

export function sanitizePendingIds(raw: unknown): number[] {
  const ids: number[] = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    const id = Number(item);
    if (!Number.isInteger(id) || id <= 0 || ids.includes(id)) continue;
    ids.push(id);
  }
  return ids.slice(-PENDING_MAX_ITEMS);
}

/** 读待清理状态（app_meta 内部键；无秘密、限长、有界、可去重）。损坏/缺失按空处理。 */
export function readPendingCleanup(db: PlatformDatabase): PendingCleanupState {
  try {
    const row = db
      .prepare('SELECT value FROM app_meta WHERE key = ?')
      .get(PENDING_CLEANUP_META_KEY) as { value?: string } | undefined;
    if (!row?.value) return { names: [], hiddenIds: [] };
    const parsed = JSON.parse(row.value) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { names: [], hiddenIds: [] };
    }
    const record = parsed as Record<string, unknown>;
    return {
      names: sanitizePendingNames(record.names),
      hiddenIds: sanitizePendingIds(record.hiddenIds),
    };
  } catch {
    return { names: [], hiddenIds: [] };
  }
}

export function writePendingCleanup(
  db: PlatformDatabase,
  state: PendingCleanupState,
  now: string,
): void {
  const clean = {
    names: sanitizePendingNames(state.names),
    hiddenIds: sanitizePendingIds(state.hiddenIds),
  };
  if (!clean.names.length && !clean.hiddenIds.length) {
    db.prepare('DELETE FROM app_meta WHERE key = ?').run(PENDING_CLEANUP_META_KEY);
    return;
  }
  db.prepare(
    `INSERT INTO app_meta (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(PENDING_CLEANUP_META_KEY, JSON.stringify(clean), now);
}

export function mergePendingCleanup(
  db: PlatformDatabase,
  input: { names?: unknown; hiddenIds?: unknown },
  now: string,
): PendingCleanupState {
  const current = readPendingCleanup(db);
  const names = sanitizePendingNames([...current.names, ...(input.names as unknown[])]);
  const hiddenIds = sanitizePendingIds([...current.hiddenIds, ...(input.hiddenIds as unknown[])]);
  const next = { names, hiddenIds };
  writePendingCleanup(db, next, now);
  return next;
}

export function pendingCleanupNames(db: PlatformDatabase): Set<string> {
  return new Set(readPendingCleanup(db).names);
}

/** 本地显式订阅记录（state/token/体检/隐藏链接）；不读 profile/聚合 config 文本。 */
export function localSubscriptionNames(db: PlatformDatabase): Set<string> {
  const names = new Set<string>();
  const pending = pendingCleanupNames(db);
  const add = (value: unknown): void => {
    if (!value) return;
    const name = String(value);
    if (!pending.has(name)) names.add(name);
  };
  try {
    for (const row of db.prepare('SELECT name FROM subscription_states').all() as NameRow[]) {
      add(row?.name);
    }
    for (const row of db
      .prepare('SELECT name FROM subscription_access_tokens')
      .all() as NameRow[]) {
      add(row?.name);
    }
    for (const row of db
      .prepare('SELECT DISTINCT subscription_name AS name FROM subscription_checks')
      .all() as NameRow[]) {
      add(row?.name);
    }
    for (const row of db
      .prepare("SELECT config FROM aggregates WHERE kind = 'substore' AND hidden = 1")
      .all() as ConfigRow[]) {
      for (const name of subscriptionNamesOf(row)) add(name);
    }
  } catch {
    /* 读取本地索引失败按空集合处理 */
  }
  return names;
}

function parseConfig(value: string | null): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function linkFromRow(row: LinkRowInput, hasAccessToken: boolean): SubscriptionLinkRecord {
  return {
    id: Number(row.id),
    slug: row.slug,
    name: row.name,
    publicPath: `/sub/${row.slug}`,
    hasAccessToken,
    enabled: Boolean(row.enabled),
    hidden: true,
  };
}

function subscriptionNamesOf(row: { config: string | null }): string[] {
  const config = parseConfig(row.config);
  // 2.x 兼容：成员既可能是字符串，也可能是 {name,interval} 对象。
  return normalizeSubscriptionNames(config.subscriptions);
}

function listStates({ db }: SubscriptionRepositoryContext): Map<string, boolean> {
  const map = new Map<string, boolean>();
  for (const row of db
    .prepare('SELECT name, enabled FROM subscription_states')
    .all() as StateRow[]) {
    map.set(String(row.name), Boolean(row.enabled));
  }
  return map;
}

function setState(
  { db, clock }: SubscriptionRepositoryContext,
  name: string,
  enabled: boolean,
): { name: string; enabled: boolean } {
  db.prepare(
    `INSERT INTO subscription_states (name, enabled, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(name) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at`,
  ).run(String(name), enabled ? 1 : 0, nowIso(clock));
  return { name: String(name), enabled: Boolean(enabled) };
}

function deleteState({ db }: SubscriptionRepositoryContext, name: string): void {
  db.prepare('DELETE FROM subscription_states WHERE name = ?').run(String(name));
}

function getToken({ db, crypto }: SubscriptionRepositoryContext, name: string): string {
  const row = db
    .prepare('SELECT secret_encrypted FROM subscription_access_tokens WHERE name = ?')
    .get(String(name)) as TokenRow | undefined;
  if (!row?.secret_encrypted) return '';
  const plain = crypto.decryptSecret(row.secret_encrypted);
  return typeof plain === 'string' ? plain : '';
}

function setToken(
  { db, crypto, clock }: SubscriptionRepositoryContext,
  name: string,
  token: string,
): void {
  if (!token) {
    db.prepare('DELETE FROM subscription_access_tokens WHERE name = ?').run(String(name));
    return;
  }
  db.prepare(
    `INSERT INTO subscription_access_tokens (name, secret_encrypted, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(name) DO UPDATE SET secret_encrypted = excluded.secret_encrypted,
       updated_at = excluded.updated_at`,
  ).run(String(name), crypto.encryptSecret(token), nowIso(clock));
}

function hiddenLinks({ db }: SubscriptionRepositoryContext): Map<string, SubscriptionLinkRecord> {
  const map = new Map<string, SubscriptionLinkRecord>();
  const rows = db
    .prepare(
      `SELECT a.id, a.name, a.slug, a.config, a.enabled,
              EXISTS(SELECT 1 FROM aggregate_access_keys k
                      WHERE k.aggregate_id = a.id AND k.enabled = 1) AS has_key
         FROM aggregates a WHERE a.kind = 'substore' AND a.hidden = 1`,
    )
    .all() as HiddenLinkRow[];
  for (const row of rows) {
    const names = subscriptionNamesOf(row);
    if (names.length !== 1) continue;
    map.set(names[0], linkFromRow(row, Boolean(row.has_key)));
  }
  return map;
}

function slugExists({ db }: SubscriptionRepositoryContext, slug: string): boolean {
  const row = db
    .prepare(
      `SELECT 1 AS found FROM resources WHERE slug = ?
       UNION ALL SELECT 1 AS found FROM aggregates WHERE slug = ?
       LIMIT 1`,
    )
    .get(slug, slug) as SlugFoundRow | undefined;
  return Boolean(row);
}

function allocateHiddenSlug(ctx: SubscriptionRepositoryContext): string {
  try {
    return allocateSlug({ prefix: 'sub', exists: (slug) => slugExists(ctx, slug) });
  } catch (err) {
    const error = err as { code?: unknown } | null | undefined;
    if (error?.code === 'SLUG_COLLISION_EXHAUSTED') {
      throw new HttpError(409, '公开链接生成冲突过多，请稍后重试', {
        code: 'slug_collision_exhausted',
      });
    }
    throw err;
  }
}

const ACTIVE_TRANSACTIONS = new WeakMap<object, boolean>();

export function inSubscriptionTransaction<T>(db: PlatformDatabase, fn: () => T): T {
  if (ACTIVE_TRANSACTIONS.get(db as object)) return fn();
  db.exec('BEGIN IMMEDIATE');
  ACTIVE_TRANSACTIONS.set(db as object, true);
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 已回滚 */
    }
    throw err;
  } finally {
    ACTIVE_TRANSACTIONS.delete(db as object);
  }
}

const inTransaction = inSubscriptionTransaction;

function syncHiddenKey(
  db: PlatformDatabase,
  crypto: SubscriptionRepositoryContext['crypto'],
  id: unknown,
  token: string,
  now: string,
): void {
  syncHiddenAggregateAccessKey(
    db,
    crypto as Parameters<typeof syncHiddenAggregateAccessKey>[1],
    id,
    token,
    now,
  );
}

function createHiddenLink(
  ctx: SubscriptionRepositoryContext,
  name: string,
  token: string,
): SubscriptionLinkRecord {
  const { db, crypto, clock } = ctx;
  const slug = allocateHiddenSlug(ctx);
  const now = nowIso(clock);
  const displayName = `${String(name).slice(0, 70)} · 订阅链接`;
  const id = inTransaction(db, () => {
    const result = db
      .prepare(
        `INSERT INTO aggregates
           (slug, name, kind, collection, rule_ids, rule_policies, options, config,
            access_token, access_keys_migrated, enabled, hidden, revision, created_at, updated_at)
         VALUES (?, ?, 'substore', '', '[]', '{}', '{}', ?, NULL, 1, 1, 1, 1, ?, ?)`,
      )
      .run(slug, displayName, JSON.stringify({ subscriptions: [String(name)] }), now, now);
    const insertedId = Number(result.lastInsertRowid);
    syncHiddenKey(db, crypto, insertedId, token, now);
    return insertedId;
  });
  return linkFromRow({ id, slug, name: displayName, enabled: 1 }, Boolean(token));
}

function deleteHiddenLink({ db }: SubscriptionRepositoryContext, id: number): void {
  inTransaction(db, () => {
    db.prepare('DELETE FROM aggregate_access_keys WHERE aggregate_id = ?').run(Number(id));
    db.prepare('DELETE FROM aggregates WHERE id = ?').run(Number(id));
  });
}

function syncHiddenToken(
  { db, crypto, clock }: SubscriptionRepositoryContext,
  name: string,
  token: string,
): void {
  const rows = db
    .prepare(`SELECT id, config FROM aggregates WHERE kind = 'substore' AND hidden = 1`)
    .all() as AggregateRow[];
  const matching = rows.filter((row) => {
    const names = subscriptionNamesOf(row);
    return names.length === 1 && names[0] === String(name);
  });
  if (!matching.length) return;
  const now = nowIso(clock);
  inTransaction(db, () => {
    for (const row of matching) syncHiddenKey(db, crypto, row.id, token, now);
  });
}

/** 删除该订阅的隐藏链接，返回被删除的聚合 id（用于清引擎集合）。 */
function deleteHiddenLinks(ctx: SubscriptionRepositoryContext, name: string): number[] {
  const { db, clock } = ctx;
  const target = String(name);
  const rows = db
    .prepare(`SELECT id, config FROM aggregates WHERE kind = 'substore' AND hidden = 1`)
    .all() as AggregateRow[];
  const singleIds: number[] = [];
  const multiUpdates: Array<{ id: number; config: Record<string, unknown> }> = [];
  for (const row of rows) {
    const names = subscriptionNamesOf(row);
    if (!names.includes(target)) continue;
    if (names.length === 1) {
      singleIds.push(Number(row.id));
      continue;
    }
    const config = parseConfig(row.config);
    if (!Array.isArray(config.subscriptions)) continue;
    const remaining = config.subscriptions.filter(
      (item) => subscriptionMemberName(item) !== target,
    );
    if (remaining.length === config.subscriptions.length) continue;
    multiUpdates.push({ id: Number(row.id), config: { ...config, subscriptions: remaining } });
  }
  if (!singleIds.length && !multiUpdates.length) return singleIds;
  inTransaction(db, () => {
    const removeKeys = db.prepare('DELETE FROM aggregate_access_keys WHERE aggregate_id = ?');
    const remove = db.prepare('DELETE FROM aggregates WHERE id = ?');
    for (const id of singleIds) {
      removeKeys.run(id);
      remove.run(id);
    }
    const update = db.prepare(
      'UPDATE aggregates SET config = ?, revision = revision + 1, updated_at = ? WHERE id = ?',
    );
    const clearCache = db.prepare('DELETE FROM subscription_content_cache WHERE aggregate_id = ?');
    const now = nowIso(clock);
    for (const item of multiUpdates) {
      // 成员移除前先清空该多成员隐藏聚合的引用快照，避免旧成员内容继续回流（best-effort）。
      try {
        clearCache.run(Number(item.id));
      } catch (err) {
        moduleLogger('subscriptions').warn('清空引用聚合内容快照失败', {
          aggregateId: Number(item.id),
          error: clearFailureSummary(err),
        });
      }
      update.run(JSON.stringify(item.config), now, item.id);
    }
  });
  return singleIds;
}

/** 引用该订阅的非隐藏聚合 id（删除订阅时通知统计域使成员序列失效）。 */
function listReferencedAggregateIds({ db }: SubscriptionRepositoryContext, name: string): number[] {
  return (
    db
      .prepare(`SELECT id, config FROM aggregates WHERE kind = 'substore' AND hidden = 0`)
      .all() as AggregateRow[]
  )
    .filter((row) => subscriptionNamesOf(row).includes(String(name)))
    .map((row) => Number(row.id));
}

/** 清空仍引用该订阅名的普通聚合内容快照（更新联动传 includeHidden 含隐藏链接聚合）。 */
function clearReferencedContentCaches(
  ctx: SubscriptionRepositoryContext,
  name: string,
  options: ClearContentCachesOptions = {},
): number {
  return clearReferencedContentCacheRows(ctx.db, name, options);
}

function deleteCheckData({ db }: SubscriptionRepositoryContext, name: string): void {
  db.prepare('DELETE FROM subscription_checks WHERE subscription_name = ?').run(String(name));
}

function findSubscriptionNameById(
  { db }: SubscriptionRepositoryContext,
  id: number,
): string | null {
  const row = db
    .prepare("SELECT name FROM aggregates WHERE id = ? AND kind = 'substore'")
    .get(id) as { name?: unknown } | undefined;
  const name = String(row?.name || '').trim();
  return name || null;
}

/** 引擎不可达时按本地显式订阅记录反查名称（不读 profile/聚合 config 文本）。 */
function findNameById({ db }: SubscriptionRepositoryContext, id: string): string | null {
  for (const name of localSubscriptionNames(db)) {
    if (subscriptionIdForName(name) === String(id)) return name;
  }
  return null;
}

export function createSubscriptionRepository({
  db,
  crypto,
  clock = Date.now,
}: SubscriptionRepositoryContext): SubscriptionRepository {
  const ctx: SubscriptionRepositoryContext = { db, crypto, clock };
  return {
    transaction: (fn) => inTransaction(ctx.db, fn),
    listStates: () => listStates(ctx),
    isEnabled: (name) => listStates(ctx).get(String(name)) !== false,
    setState: (name, enabled) => setState(ctx, name, enabled),
    deleteState: (name) => deleteState(ctx, name),
    getToken: (name) => getToken(ctx, name),
    hasToken: (name) => Boolean(getToken(ctx, name)),
    hasTokens: (names) => hasTokens(ctx, names),
    setToken: (name, token) => setToken(ctx, name, token),
    hiddenLinks: () => hiddenLinks(ctx),
    findHiddenLink: (name) => hiddenLinks(ctx).get(String(name)) || null,
    createHiddenLink: (name, token) => createHiddenLink(ctx, name, token),
    deleteHiddenLink: (id) => deleteHiddenLink(ctx, id),
    syncHiddenToken: (name, token) => syncHiddenToken(ctx, name, token),
    deleteHiddenLinks: (name) => deleteHiddenLinks(ctx, name),
    listReferencedAggregateIds: (name) => listReferencedAggregateIds(ctx, name),
    clearReferencedContentCaches: (name, options) =>
      clearReferencedContentCaches(ctx, name, options),
    deleteCheckData: (name) => deleteCheckData(ctx, name),
    findNameById: (id) => findNameById(ctx, id),
    findSubscriptionNameById: (id) => findSubscriptionNameById(ctx, id),
    localSubscriptionNames: () => localSubscriptionNames(ctx.db),
    pendingCleanup: () => readPendingCleanup(ctx.db),
    savePendingCleanup: (state) => writePendingCleanup(ctx.db, state, nowIso(ctx.clock)),
    cleanProfileReferences: (name) => cleanProfileReferences(ctx.db, ctx.clock, name),
    aggregateRowExists: (id) => {
      const row = ctx.db.prepare('SELECT 1 AS found FROM aggregates WHERE id = ?').get(Number(id));
      return Boolean(row);
    },
    ...createSubscriptionMetaOperations(ctx.db, ctx.clock, (fn) => inTransaction(ctx.db, fn)),
  };
}
