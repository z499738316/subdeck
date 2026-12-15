/* B3b aggregates 3.0 repository（隐藏链接/订阅状态/版本/缓存/资源读取）。 */
import { normalizeSubscriptionNames } from '../subscription-id.js';
import {
  localSubscriptionNames as readLocalSubscriptionNames,
  pendingCleanupNames as readPendingCleanupNames,
} from '../subscriptions/repository.js';
import { chunksOf, cleanIds, parseJson } from './repository.js';
import { bindRepo } from './bind.js';
import type { PlatformDatabase, SqlRow } from '../../../types/db.js';

export interface HiddenAggregateRow extends SqlRow {
  id: number;
  slug: string;
  name: string;
  config: string | null;
  access_token: string | null;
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
      "SELECT id, slug, name, config, access_token, revision FROM aggregates WHERE hidden = 1 AND kind = 'substore' ORDER BY id ASC",
    )
    .all() as HiddenAggregateRow[];
}

function linkView(row: HiddenAggregateRow): HiddenLinkView {
  return {
    id: Number(row.id),
    slug: row.slug,
    name: row.name,
    publicPath: `/sub/${row.slug}`,
    accessToken: row.access_token || '',
    revision: Number(row.revision),
  };
}

function findHiddenLink(db: PlatformDatabase, name: unknown): HiddenLinkView | null {
  const row = hiddenRows(db).find((item) => subscriptionLinkNames(item).includes(String(name)));
  return row ? linkView(row) : null;
}

function listHiddenLinks(db: PlatformDatabase): HiddenLinkView[] {
  return hiddenRows(db).map(linkView);
}

function listHiddenLinkEntries(db: PlatformDatabase): HiddenLinkEntry[] {
  return hiddenRows(db).map((row) => ({
    link: linkView(row),
    subscriptionNames: subscriptionLinkNames(row),
  }));
}

function updateHiddenLinkToken(
  db: PlatformDatabase,
  name: unknown,
  token: string | null | undefined,
  now: string,
): number {
  const rows = hiddenRows(db).filter((row) => subscriptionLinkNames(row).includes(String(name)));
  for (const row of rows) {
    db.prepare('UPDATE aggregates SET access_token = ?, updated_at = ? WHERE id = ?').run(
      token || null,
      now,
      Number(row.id),
    );
  }
  return rows.length;
}

function updateHiddenLinkTokenById(
  db: PlatformDatabase,
  id: unknown,
  token: string | null | undefined,
  now: string,
): number {
  const result = db
    .prepare('UPDATE aggregates SET access_token = ?, updated_at = ? WHERE id = ?')
    .run(token || null, now, Number(id));
  return Number(result.changes || 0);
}

function insertHiddenLink(
  db: PlatformDatabase,
  { slug, name, subscriptionName, accessToken, now }: HiddenLinkInput,
): number {
  const result = db
    .prepare(
      `INSERT INTO aggregates
        (slug, name, kind, collection, rule_ids, rule_policies, options, config,
         access_token, enabled, hidden, revision, created_at, updated_at)
       VALUES (?, ?, 'substore', '', '[]', '{}', '{}', ?, ?, 1, 1, 1, ?, ?)`,
    )
    .run(
      slug,
      name,
      JSON.stringify({ subscriptions: [subscriptionName] }),
      accessToken || null,
      now,
      now,
    );
  return Number(result.lastInsertRowid);
}

function countHiddenLinksForSubscription(db: PlatformDatabase, name: unknown): number {
  return hiddenRows(db).filter((row) => subscriptionLinkNames(row).includes(String(name))).length;
}

function deleteHiddenLinksForSubscription(db: PlatformDatabase, name: unknown): number {
  const ids = hiddenRows(db)
    .filter((row) => subscriptionLinkNames(row).includes(String(name)))
    .map((row) => Number(row.id));
  if (!ids.length) return 0;
  const placeholders = ids.map(() => '?').join(',');
  return Number(
    db.prepare(`DELETE FROM aggregates WHERE id IN (${placeholders})`).run(...ids).changes,
  );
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

function countEnabledUpstreamKeys(db: PlatformDatabase, resourceId: unknown): number {
  return Number(
    (
      db
        .prepare('SELECT COUNT(*) AS n FROM ai_upstream_keys WHERE resource_id = ? AND enabled = 1')
        .get(Number(resourceId)) as { n?: number } | undefined
    )?.n || 0,
  );
}

function findAggregateVersionRow(
  db: PlatformDatabase,
  id: unknown,
  aggregateId: unknown,
): AggregateVersionRow | null {
  return (
    (db
      .prepare('SELECT * FROM aggregate_versions WHERE id = ? AND aggregate_id = ?')
      .get(Number(id), Number(aggregateId)) as AggregateVersionRow) || null
  );
}

function findAggregateVersionByHash(
  db: PlatformDatabase,
  aggregateId: unknown,
  hash: unknown,
): AggregateVersionRow | null {
  return (
    (db
      .prepare(
        'SELECT * FROM aggregate_versions WHERE aggregate_id = ? AND content_hash = ? ORDER BY version_no DESC LIMIT 1',
      )
      .get(Number(aggregateId), String(hash)) as AggregateVersionRow) || null
  );
}

function findLatestAggregateVersion(
  db: PlatformDatabase,
  aggregateId: unknown,
): AggregateVersionRow | null {
  return (
    (db
      .prepare(
        'SELECT * FROM aggregate_versions WHERE aggregate_id = ? ORDER BY version_no DESC LIMIT 1',
      )
      .get(Number(aggregateId)) as AggregateVersionRow) || null
  );
}

function insertAggregateVersion(
  db: PlatformDatabase,
  row: AggregateVersionInsert,
): AggregateVersionRow {
  const result = db
    .prepare(
      `INSERT INTO aggregate_versions
        (aggregate_id, version_no, created_at, actor, source, content_bytes, content_hash,
         summary, config_json, restored_from_version_no)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      Number(row.aggregateId),
      Number(row.versionNo),
      row.createdAt,
      row.actor || '',
      row.source,
      Number(row.contentBytes) || 0,
      row.contentHash,
      JSON.stringify(row.summary || {}),
      JSON.stringify(row.configJson || {}),
      row.restoredFromVersionNo ?? null,
    );
  return db
    .prepare('SELECT * FROM aggregate_versions WHERE id = ?')
    .get(result.lastInsertRowid) as AggregateVersionRow;
}

function listAggregateVersionRows(
  db: PlatformDatabase,
  aggregateId: unknown,
  limit: unknown,
  offset: unknown,
): AggregateVersionRow[] {
  return db
    .prepare(
      'SELECT * FROM aggregate_versions WHERE aggregate_id = ? ORDER BY version_no DESC LIMIT ? OFFSET ?',
    )
    .all(Number(aggregateId), Number(limit), Number(offset)) as AggregateVersionRow[];
}

function countAggregateVersions(db: PlatformDatabase, aggregateId: unknown): number {
  return Number(
    (
      db
        .prepare('SELECT COUNT(*) AS n FROM aggregate_versions WHERE aggregate_id = ?')
        .get(Number(aggregateId)) as { n?: number } | undefined
    )?.n || 0,
  );
}

function listAggregateVersionRowsForDiff(
  db: PlatformDatabase,
  aggregateId: unknown,
): AggregateVersionRow[] {
  return db
    .prepare('SELECT * FROM aggregate_versions WHERE aggregate_id = ? ORDER BY version_no DESC')
    .all(Number(aggregateId)) as AggregateVersionRow[];
}

function listAggregateVersionRowsForCleanup(
  db: PlatformDatabase,
  aggregateId: unknown,
): VersionCleanupRow[] {
  return db
    .prepare(
      'SELECT id, version_no, created_at FROM aggregate_versions WHERE aggregate_id = ? ORDER BY version_no DESC',
    )
    .all(Number(aggregateId)) as VersionCleanupRow[];
}

function deleteAggregateVersionRows(db: PlatformDatabase, ids: number[]) {
  if (!ids.length) return { changes: 0 };
  const placeholders = ids.map(() => '?').join(',');
  return db.prepare(`DELETE FROM aggregate_versions WHERE id IN (${placeholders})`).run(...ids);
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
  findHiddenLink,
  listHiddenLinks,
  listHiddenLinkEntries,
  updateHiddenLinkToken,
  updateHiddenLinkTokenById,
  insertHiddenLink,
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
  countEnabledUpstreamKeys,
  countAggregateKeys,
};
const VERSION_FNS = {
  findAggregateVersionRow,
  findAggregateVersionByHash,
  findLatestAggregateVersion,
  insertAggregateVersion,
  listAggregateVersionRows,
  countAggregateVersions,
  listAggregateVersionRowsForDiff,
  listAggregateVersionRowsForCleanup,
  deleteAggregateVersionRows,
};
const CACHE_FNS = {
  listSubscriptionContentCache,
  clearSubscriptionContentCache,
  getTvboxCacheInfo,
  listTvboxCacheInfo,
  clearTvboxCache,
};

export function createAggregateDataRepository(db: PlatformDatabase) {
  return {
    ...bindRepo(db, HIDDEN_FNS),
    ...bindRepo(db, STATE_FNS),
    ...bindRepo(db, RESOURCE_FNS),
    ...bindRepo(db, VERSION_FNS),
    ...bindRepo(db, CACHE_FNS),
  };
}
