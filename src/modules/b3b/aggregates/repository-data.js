/* B3b aggregates 3.0 repository（隐藏链接/订阅状态/版本/缓存/资源读取）。 */
import { parseJson } from './repository.js';
import { bindRepo } from './bind.js';

function subscriptionLinkNames(row) {
  const config = parseJson(row?.config, {});
  const list = Array.isArray(config.subscriptions) ? config.subscriptions : [];
  return list
    .map((item) => (item && typeof item === 'object' ? item.name : item))
    .map((name) => String(name ?? '').trim())
    .filter(Boolean);
}

function hiddenRows(db) {
  return db
    .prepare(
      "SELECT id, slug, name, config, access_token, revision FROM aggregates WHERE hidden = 1 AND kind = 'substore' ORDER BY id ASC",
    )
    .all();
}

function linkView(row) {
  return {
    id: Number(row.id),
    slug: row.slug,
    name: row.name,
    publicPath: `/sub/${row.slug}`,
    accessToken: row.access_token || '',
    revision: Number(row.revision),
  };
}

function findHiddenLink(db, name) {
  const row = hiddenRows(db).find((item) => subscriptionLinkNames(item).includes(String(name)));
  return row ? linkView(row) : null;
}

function listHiddenLinks(db) {
  return hiddenRows(db).map(linkView);
}

function updateHiddenLinkToken(db, name, token, now) {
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

function insertHiddenLink(db, { slug, name, subscriptionName, accessToken, now }) {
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

function countHiddenLinksForSubscription(db, name) {
  return hiddenRows(db).filter((row) => subscriptionLinkNames(row).includes(String(name))).length;
}

function deleteHiddenLinksForSubscription(db, name) {
  const ids = hiddenRows(db)
    .filter((row) => subscriptionLinkNames(row).includes(String(name)))
    .map((row) => Number(row.id));
  if (!ids.length) return 0;
  const placeholders = ids.map(() => '?').join(',');
  return Number(
    db.prepare(`DELETE FROM aggregates WHERE id IN (${placeholders})`).run(...ids).changes,
  );
}

function listSubscriptionStates(db) {
  return new Map(
    db
      .prepare('SELECT name, enabled FROM subscription_states')
      .all()
      .map((row) => [String(row.name), Boolean(row.enabled)]),
  );
}

function isSubscriptionEnabled(db, name) {
  const row = db
    .prepare('SELECT enabled FROM subscription_states WHERE name = ?')
    .get(String(name));
  return row ? Boolean(row.enabled) : true;
}

function findSubscriptionAccessToken(db, name) {
  return (
    db
      .prepare('SELECT secret_encrypted FROM subscription_access_tokens WHERE name = ?')
      .get(String(name))?.secret_encrypted || ''
  );
}

function countAggregateKeys(db, aggregateId) {
  return db
    .prepare(
      `SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN enabled = 1 THEN 1 ELSE 0 END), 0) AS enabled
         FROM aggregate_access_keys WHERE aggregate_id = ?`,
    )
    .get(Number(aggregateId));
}

function listResourceRowsByKind(db, kind) {
  return db
    .prepare('SELECT * FROM resources WHERE kind = ? AND merged_into IS NULL ORDER BY id ASC')
    .all(String(kind));
}

function findResourceRow(db, id) {
  return db.prepare('SELECT * FROM resources WHERE id = ?').get(Number(id)) || null;
}

function countEnabledUpstreamKeys(db, resourceId) {
  return Number(
    db
      .prepare('SELECT COUNT(*) AS n FROM ai_upstream_keys WHERE resource_id = ? AND enabled = 1')
      .get(Number(resourceId))?.n || 0,
  );
}

function findAggregateVersionRow(db, id, aggregateId) {
  return (
    db
      .prepare('SELECT * FROM aggregate_versions WHERE id = ? AND aggregate_id = ?')
      .get(Number(id), Number(aggregateId)) || null
  );
}

function findAggregateVersionByHash(db, aggregateId, hash) {
  return (
    db
      .prepare(
        'SELECT * FROM aggregate_versions WHERE aggregate_id = ? AND content_hash = ? ORDER BY version_no DESC LIMIT 1',
      )
      .get(Number(aggregateId), String(hash)) || null
  );
}

function findLatestAggregateVersion(db, aggregateId) {
  return (
    db
      .prepare(
        'SELECT * FROM aggregate_versions WHERE aggregate_id = ? ORDER BY version_no DESC LIMIT 1',
      )
      .get(Number(aggregateId)) || null
  );
}

function insertAggregateVersion(db, row) {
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
  return db.prepare('SELECT * FROM aggregate_versions WHERE id = ?').get(result.lastInsertRowid);
}

function listAggregateVersionRows(db, aggregateId, limit, offset) {
  return db
    .prepare(
      'SELECT * FROM aggregate_versions WHERE aggregate_id = ? ORDER BY version_no DESC LIMIT ? OFFSET ?',
    )
    .all(Number(aggregateId), Number(limit), Number(offset));
}

function countAggregateVersions(db, aggregateId) {
  return Number(
    db
      .prepare('SELECT COUNT(*) AS n FROM aggregate_versions WHERE aggregate_id = ?')
      .get(Number(aggregateId))?.n || 0,
  );
}

function listAggregateVersionRowsForDiff(db, aggregateId) {
  return db
    .prepare('SELECT * FROM aggregate_versions WHERE aggregate_id = ? ORDER BY version_no DESC')
    .all(Number(aggregateId));
}

function listAggregateVersionRowsForCleanup(db, aggregateId) {
  return db
    .prepare(
      'SELECT id, version_no, created_at FROM aggregate_versions WHERE aggregate_id = ? ORDER BY version_no DESC',
    )
    .all(Number(aggregateId));
}

function deleteAggregateVersionRows(db, ids) {
  if (!ids.length) return { changes: 0 };
  const placeholders = ids.map(() => '?').join(',');
  return db.prepare(`DELETE FROM aggregate_versions WHERE id IN (${placeholders})`).run(...ids);
}

function listSubscriptionContentCache(db, aggregateId) {
  return db
    .prepare(
      'SELECT format_id, length(content) AS bytes, cached_at, last_failed_at, last_error FROM subscription_content_cache WHERE aggregate_id = ? ORDER BY format_id ASC',
    )
    .all(Number(aggregateId));
}

function clearSubscriptionContentCache(db, aggregateId) {
  return Number(
    db
      .prepare('DELETE FROM subscription_content_cache WHERE aggregate_id = ?')
      .run(Number(aggregateId)).changes,
  );
}

function getTvboxCacheInfo(db, aggregateId) {
  const row = db
    .prepare(
      'SELECT cached_at, length(content) AS bytes, last_error FROM aggregate_tvbox_cache WHERE aggregate_id = ?',
    )
    .get(Number(aggregateId));
  if (!row) return { cachedAt: '', bytes: 0, lastError: '' };
  return {
    cachedAt: row.cached_at || '',
    bytes: Number(row.bytes) || 0,
    lastError: row.last_error || '',
  };
}

function clearTvboxCache(db, aggregateId) {
  db.prepare('DELETE FROM aggregate_tvbox_cache WHERE aggregate_id = ?').run(Number(aggregateId));
}

const HIDDEN_FNS = {
  findHiddenLink,
  listHiddenLinks,
  updateHiddenLinkToken,
  insertHiddenLink,
  countHiddenLinksForSubscription,
  deleteHiddenLinksForSubscription,
};
const STATE_FNS = { listSubscriptionStates, isSubscriptionEnabled, findSubscriptionAccessToken };
const RESOURCE_FNS = {
  listResourceRowsByKind,
  findResourceRow,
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
  clearTvboxCache,
};

export function createAggregateDataRepository(db) {
  return {
    ...bindRepo(db, HIDDEN_FNS),
    ...bindRepo(db, STATE_FNS),
    ...bindRepo(db, RESOURCE_FNS),
    ...bindRepo(db, VERSION_FNS),
    ...bindRepo(db, CACHE_FNS),
  };
}
