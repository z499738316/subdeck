/* B3b aggregates 3.0 repository（隐藏链接/订阅状态/版本/缓存/资源读取）。 */
import { normalizeSubscriptionNames, subscriptionMemberName } from '../subscription-id.js';
import {
  localSubscriptionNames as readLocalSubscriptionNames,
  pendingCleanupNames as readPendingCleanupNames,
} from '../subscriptions/repository.js';
import { chunksOf, cleanIds, parseJson } from './repository.js';
import { versionRowFns } from './version-repository.js';
import { bindRepo } from './bind.js';
import { syncHiddenAggregateAccessKey } from './access-keys/migrate.js';
import type { B3bCrypto } from '../crypto.js';
import type { PlatformDatabase, SqlRow } from '../../../types/db.js';

export interface HiddenAggregateRow extends SqlRow {
  id: number;
  slug: string;
  name: string;
  config: string | null;
  key_cipher: string | null;
  revision: number;
}

export interface HiddenLinkView {
  id: number;
  slug: string;
  name: string;
  publicPath: string;
  accessToken: string;
  revision: number;
}
export interface HiddenLinkEntry {
  link: HiddenLinkView;
  subscriptionNames: string[];
}
export interface NodeStatsSummary {
  format: string;
  nodeCount: number;
  statsAt: string;
  partial: boolean;
}
export interface TvboxCacheInfo {
  cachedAt: string;
  bytes: number;
  lastError: string;
}

export interface ResourceRow extends SqlRow {
  id: number;
  kind: string;
  slug: string;
  name: string;
  rule_type: string;
  behavior: string;
  format: string;
  content: string;
  source_url: string;
  enabled: number;
  revision: number;
  updated_at: string;
  tvbox_epg_template: string;
  tvbox_logo_template: string;
  ai_protocol: string;
  ai_base_url: string;
  ai_model: string;
  ai_models: string;
  ai_model_type: string;
  ai_endpoints: string;
  ai_capabilities: string;
  ai_type_config: string;
  ai_limits: string;
  ai_auth: string;
}

export interface AggregateVersionRow extends SqlRow {
  id: number;
  aggregate_id: number;
  version_no: number;
  created_at: string;
  actor: string;
  source: string;
  content_bytes: number;
  content_hash: string;
  summary: string;
  config_json: string;
  restored_from_version_no: number | null;
}

export interface VersionCleanupRow extends SqlRow {
  id: number;
  version_no: number;
  created_at: string;
}

export interface AggregateVersionInsert {
  aggregateId: unknown;
  versionNo: number;
  createdAt: string;
  actor?: string;
  source: string;
  contentBytes: number;
  contentHash: string;
  summary?: unknown;
  configJson?: unknown;
  restoredFromVersionNo?: number | null;
}

export interface ContentCacheRow extends SqlRow {
  format_id: string;
  bytes: number;
  cached_at: string;
  last_failed_at: string | null;
  last_error: string | null;
}

export interface AggregateKeyCount {
  total?: unknown;
  enabled?: unknown;
}

export interface HiddenLinkInput {
  slug: string;
  name: string;
  subscriptionName: string;
  accessToken?: string | null;
  now: string;
}

function subscriptionLinkNames(row: HiddenAggregateRow): string[] {
  const config = parseJson(row?.config, {});
  return normalizeSubscriptionNames(
    Array.isArray(config.subscriptions) ? config.subscriptions : [],
  );
}

function hiddenRows(db: PlatformDatabase): HiddenAggregateRow[] {
  return db
    .prepare(
      `SELECT a.id, a.slug, a.name, a.config, a.revision,
              (SELECT k.key_cipher FROM aggregate_access_keys k
                WHERE k.aggregate_id = a.id AND k.enabled = 1
                ORDER BY k.is_legacy DESC, k.created_at ASC, k.id ASC LIMIT 1) AS key_cipher
         FROM aggregates a
        WHERE a.hidden = 1 AND a.kind = 'substore'
        ORDER BY a.id ASC`,
    )
    .all() as HiddenAggregateRow[];
}

function hiddenToken(crypto: B3bCrypto, row: HiddenAggregateRow): string {
  if (!row.key_cipher) return '';
  try {
    const value = crypto.decryptSecret(row.key_cipher);
    return typeof value === 'string' ? value : '';
  } catch {
    return '';
  }
}

function linkView(row: HiddenAggregateRow, crypto: B3bCrypto): HiddenLinkView {
  return {
    id: Number(row.id),
    slug: row.slug,
    name: row.name,
    publicPath: `/sub/${row.slug}`,
    accessToken: hiddenToken(crypto, row),
    revision: Number(row.revision),
  };
}

function updateHiddenLinkToken(
  db: PlatformDatabase,
  crypto: B3bCrypto,
  name: unknown,
  token: string | null | undefined,
  now: string,
): number {
  const rows = hiddenRows(db).filter((row) => subscriptionLinkNames(row).includes(String(name)));
  if (!rows.length) return 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const row of rows) {
      syncHiddenAggregateAccessKey(db, crypto, row.id, token, now);
    }
    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 已回滚 */
    }
    throw err;
  }
  return rows.length;
}

function updateHiddenLinkTokenById(
  db: PlatformDatabase,
  crypto: B3bCrypto,
  id: unknown,
  token: string | null | undefined,
  now: string,
): number {
  const row = db.prepare('SELECT id FROM aggregates WHERE id = ?').get(Number(id)) as
    { id: number } | undefined;
  if (!row) return 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    syncHiddenAggregateAccessKey(db, crypto, row.id, token, now);
    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 已回滚 */
    }
    throw err;
  }
  return 1;
}

function insertHiddenLink(
  db: PlatformDatabase,
  crypto: B3bCrypto,
  { slug, name, subscriptionName, accessToken, now }: HiddenLinkInput,
): number {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = db
      .prepare(
        `INSERT INTO aggregates
          (slug, name, kind, collection, rule_ids, rule_policies, options, config,
           access_token, access_keys_migrated, enabled, hidden, revision, created_at, updated_at)
         VALUES (?, ?, 'substore', '', '[]', '{}', '{}', ?, NULL, 1, 1, 1, 1, ?, ?)`,
      )
      .run(slug, name, JSON.stringify({ subscriptions: [subscriptionName] }), now, now);
    const id = Number(result.lastInsertRowid);
    syncHiddenAggregateAccessKey(db, crypto, id, accessToken, now);
    db.exec('COMMIT');
    return id;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 已回滚 */
    }
    throw err;
  }
}

function countHiddenLinksForSubscription(db: PlatformDatabase, name: unknown): number {
  return hiddenRows(db).filter((row) => subscriptionLinkNames(row).includes(String(name))).length;
}

function deleteHiddenLinksForSubscription(db: PlatformDatabase, name: unknown): number {
  const target = String(name);
  const rows = hiddenRows(db);
  const singleIds: number[] = [];
  const multiUpdates: Array<{ id: number; config: Record<string, unknown> }> = [];
  for (const row of rows) {
    const names = subscriptionLinkNames(row);
    if (!names.includes(target)) continue;
    if (names.length === 1) {
      singleIds.push(Number(row.id));
      continue;
    }
    const config = parseJson(row.config, {}) as Record<string, unknown>;
    if (!Array.isArray(config.subscriptions)) continue;
    const remaining = config.subscriptions.filter(
      (item) => subscriptionMemberName(item) !== target,
    );
    if (remaining.length === config.subscriptions.length) continue;
    multiUpdates.push({ id: Number(row.id), config: { ...config, subscriptions: remaining } });
  }
  if (!singleIds.length && !multiUpdates.length) return 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    if (singleIds.length) {
      const placeholders = singleIds.map(() => '?').join(',');
      db.prepare(`DELETE FROM aggregate_access_keys WHERE aggregate_id IN (${placeholders})`).run(
        ...singleIds,
      );
      db.prepare(`DELETE FROM aggregates WHERE id IN (${placeholders})`).run(...singleIds);
    }
    const update = db.prepare(
      'UPDATE aggregates SET config = ?, revision = revision + 1, updated_at = ? WHERE id = ?',
    );
    const now = new Date().toISOString();
    for (const item of multiUpdates) update.run(JSON.stringify(item.config), now, item.id);
    db.exec('COMMIT');
    return singleIds.length + multiUpdates.length;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 已回滚 */
    }
    throw err;
  }
}

function listSubscriptionStates(db: PlatformDatabase): Map<string, boolean> {
  return new Map(
    (
      db.prepare('SELECT name, enabled FROM subscription_states').all() as Array<{
        name: string;
        enabled: number;
      }>
    ).map((row): [string, boolean] => [String(row.name), Boolean(row.enabled)]),
  );
}

function isSubscriptionEnabled(db: PlatformDatabase, name: unknown): boolean {
  const key = String(name);
  if (readPendingCleanupNames(db).has(key)) return false;
  const row = db.prepare('SELECT enabled FROM subscription_states WHERE name = ?').get(key) as
    { enabled?: number } | undefined;
  return row ? Boolean(row.enabled) : true;
}

function listLocalSubscriptionNames(db: PlatformDatabase): string[] {
  return [...readLocalSubscriptionNames(db)];
}

function listPendingCleanupNames(db: PlatformDatabase): string[] {
  return [...readPendingCleanupNames(db)];
}

function listSubscriptionCheckNames(db: PlatformDatabase): string[] {
  const rows = db
    .prepare('SELECT DISTINCT subscription_name AS name FROM subscription_checks')
    .all() as Array<{ name?: string }>;
  return rows.map((row) => String(row.name ?? '')).filter(Boolean);
}

function findSubscriptionAccessToken(db: PlatformDatabase, name: unknown): string {
  return (
    (
      db
        .prepare('SELECT secret_encrypted FROM subscription_access_tokens WHERE name = ?')
        .get(String(name)) as { secret_encrypted?: string } | undefined
    )?.secret_encrypted || ''
  );
}

function findSubscriptionAccessTokens(db: PlatformDatabase, names: unknown): Map<string, string> {
  const out = new Map<string, string>();
  const clean = [...new Set((Array.isArray(names) ? names : []).map(String))];
  for (const group of chunksOf(clean)) {
    const marks = group.map(() => '?').join(',');
    const rows = db
      .prepare(
        `SELECT name, secret_encrypted FROM subscription_access_tokens WHERE name IN (${marks})`,
      )
      .all(...group) as Array<{ name: string; secret_encrypted: string | null }>;
    for (const row of rows) out.set(String(row.name), row.secret_encrypted || '');
  }
  return out;
}

function countAggregateKeys(db: PlatformDatabase, aggregateId: unknown): AggregateKeyCount {
  return db
    .prepare(
      `SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN enabled = 1 THEN 1 ELSE 0 END), 0) AS enabled
         FROM aggregate_access_keys WHERE aggregate_id = ?`,
    )
    .get(Number(aggregateId)) as AggregateKeyCount;
}

function listResourceRowsByKind(db: PlatformDatabase, kind: unknown): ResourceRow[] {
  return db
    .prepare('SELECT * FROM resources WHERE kind = ? AND merged_into IS NULL ORDER BY id ASC')
    .all(String(kind)) as ResourceRow[];
}

function findResourceRow(db: PlatformDatabase, id: unknown): ResourceRow | null {
  return (
    (db.prepare('SELECT * FROM resources WHERE id = ?').get(Number(id)) as ResourceRow) || null
  );
}

function listAggregateKeyCounts(
  db: PlatformDatabase,
  ids: unknown,
): Map<number, AggregateKeyCount> {
  const out = new Map<number, AggregateKeyCount>();
  for (const group of chunksOf(cleanIds(ids))) {
    const marks = group.map(() => '?').join(',');
    const rows = db
      .prepare(
        `SELECT aggregate_id, COUNT(*) AS total, COALESCE(SUM(CASE WHEN enabled = 1 THEN 1 ELSE 0 END), 0) AS enabled
           FROM aggregate_access_keys WHERE aggregate_id IN (${marks}) GROUP BY aggregate_id`,
      )
      .all(...group) as Array<{ aggregate_id: number; total: number; enabled: number }>;
    for (const row of rows) {
      out.set(Number(row.aggregate_id), { total: row.total, enabled: row.enabled });
    }
  }
  return out;
}

function countProtectedAggregates(db: PlatformDatabase): number {
  const row = db
    .prepare(
      `SELECT COUNT(DISTINCT k.aggregate_id) AS n
         FROM aggregate_access_keys k
         JOIN aggregates a ON a.id = k.aggregate_id
        WHERE a.hidden = 0 AND k.enabled = 1`,
    )
    .get() as { n?: number } | undefined;
  return Number(row?.n) || 0;
}

function countEnabledUpstreamKeys(db: PlatformDatabase, resourceId: unknown): number {
  return Number(
    (
      db
        .prepare('SELECT COUNT(*) AS n FROM ai_upstream_keys WHERE resource_id = ? AND enabled = 1')
        .get(Number(resourceId)) as { n?: number } | undefined
    )?.n || 0,
  );
}

function listSubscriptionContentCache(
  db: PlatformDatabase,
  aggregateId: unknown,
): ContentCacheRow[] {
  return db
    .prepare(
      'SELECT format_id, length(CAST(content AS BLOB)) AS bytes, cached_at, last_failed_at, last_error FROM subscription_content_cache WHERE aggregate_id = ? ORDER BY format_id ASC',
    )
    .all(Number(aggregateId)) as ContentCacheRow[];
}

function clearSubscriptionContentCache(db: PlatformDatabase, aggregateId: unknown): number {
  return Number(
    db
      .prepare('DELETE FROM subscription_content_cache WHERE aggregate_id = ?')
      .run(Number(aggregateId)).changes,
  );
}

function getTvboxCacheInfo(db: PlatformDatabase, aggregateId: unknown): TvboxCacheInfo {
  const row = db
    .prepare(
      'SELECT cached_at, length(CAST(content AS BLOB)) AS bytes, last_error FROM aggregate_tvbox_cache WHERE aggregate_id = ?',
    )
    .get(Number(aggregateId)) as
    { cached_at?: string; bytes?: number; last_error?: string } | undefined;
  if (!row) return { cachedAt: '', bytes: 0, lastError: '' };
  return {
    cachedAt: row.cached_at || '',
    bytes: Number(row.bytes) || 0,
    lastError: row.last_error || '',
  };
}

function listTvboxCacheInfo(db: PlatformDatabase, ids: unknown): Map<number, TvboxCacheInfo> {
  const out = new Map<number, TvboxCacheInfo>();
  for (const group of chunksOf(cleanIds(ids))) {
    const marks = group.map(() => '?').join(',');
    const rows = db
      .prepare(
        `SELECT aggregate_id, cached_at, length(CAST(content AS BLOB)) AS bytes, last_error FROM aggregate_tvbox_cache WHERE aggregate_id IN (${marks})`,
      )
      .all(...group) as Array<{
      aggregate_id: number;
      cached_at?: string;
      bytes?: number;
      last_error?: string;
    }>;
    for (const row of rows) {
      out.set(Number(row.aggregate_id), {
        cachedAt: row.cached_at || '',
        bytes: Number(row.bytes) || 0,
        lastError: row.last_error || '',
      });
    }
  }
  return out;
}

function clearTvboxCache(db: PlatformDatabase, aggregateId: unknown): void {
  db.prepare('DELETE FROM aggregate_tvbox_cache WHERE aggregate_id = ?').run(Number(aggregateId));
}

const HIDDEN_FNS = {
  countHiddenLinksForSubscription,
  deleteHiddenLinksForSubscription,
};
const STATE_FNS = {
  listSubscriptionStates,
  isSubscriptionEnabled,
  findSubscriptionAccessToken,
  findSubscriptionAccessTokens,
  listLocalSubscriptionNames,
  listPendingCleanupNames,
  listSubscriptionCheckNames,
};
const RESOURCE_FNS = {
  listResourceRowsByKind,
  findResourceRow,
  listAggregateKeyCounts,
  countProtectedAggregates,
  countEnabledUpstreamKeys,
  countAggregateKeys,
};
const CACHE_FNS = {
  listSubscriptionContentCache,
  clearSubscriptionContentCache,
  getTvboxCacheInfo,
  listTvboxCacheInfo,
  clearTvboxCache,
};

export function createAggregateDataRepository(db: PlatformDatabase, crypto: B3bCrypto) {
  if (!crypto) throw new Error('createAggregateDataRepository 需要 crypto');
  return {
    findHiddenLink: (name: unknown): HiddenLinkView | null => {
      const row = hiddenRows(db).find((item) => subscriptionLinkNames(item).includes(String(name)));
      return row ? linkView(row, crypto) : null;
    },
    listHiddenLinks: (): HiddenLinkView[] => hiddenRows(db).map((row) => linkView(row, crypto)),
    listHiddenLinkEntries: (): HiddenLinkEntry[] =>
      hiddenRows(db).map((row) => ({
        link: linkView(row, crypto),
        subscriptionNames: subscriptionLinkNames(row),
      })),
    ...bindRepo(db, HIDDEN_FNS),
    updateHiddenLinkToken: (name: unknown, token: string | null | undefined, now: string) =>
      updateHiddenLinkToken(db, crypto, name, token, now),
    updateHiddenLinkTokenById: (id: unknown, token: string | null | undefined, now: string) =>
      updateHiddenLinkTokenById(db, crypto, id, token, now),
    insertHiddenLink: (link: HiddenLinkInput) => insertHiddenLink(db, crypto, link),
    ...bindRepo(db, STATE_FNS),
    ...bindRepo(db, RESOURCE_FNS),
    ...versionRowFns(db),
    ...bindRepo(db, CACHE_FNS),
  };
}
