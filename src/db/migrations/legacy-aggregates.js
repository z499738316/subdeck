import { db, dbLogger } from '../connection.js';

function migrateAggregate(row, { slugTaken, insert, readCache, writeCache, removeResource }) {
  let slug = String(row.slug || 'tvbox').trim() || 'tvbox';
  let candidate = slug;
  let index = 2;
  while (slugTaken.get(candidate)) {
    candidate = `${slug}-tvbox${index > 2 ? `-${index}` : ''}`;
    index += 1;
  }
  slug = candidate;
  const result = insert.run(
    slug,
    row.name,
    row.access_token || null,
    row.enabled ? 1 : 0,
    Number(row.revision) || 1,
    row.created_at,
    row.updated_at,
    row.content || '{}',
  );
  const cache = readCache.get(row.id);
  if (cache) {
    writeCache.run(
      result.lastInsertRowid,
      cache.content,
      cache.cached_at,
      cache.signature,
      cache.last_error || null,
    );
  }
  removeResource.run(row.id);
}

function createStatements() {
  return {
    slugTaken: db.prepare('SELECT id FROM aggregates WHERE slug = ?'),
    insert: db.prepare(
      `INSERT INTO aggregates
      (slug, name, collection, rule_ids, rule_policies, options, access_token,
       enabled, revision, created_at, updated_at, kind, config)
     VALUES (?, ?, '', '[]', '{}', '{}', ?, ?, ?, ?, ?, 'tvbox', ?)`,
    ),
    readCache: db.prepare('SELECT * FROM tvbox_cache WHERE resource_id = ?'),
    writeCache: db.prepare(
      `INSERT INTO aggregate_tvbox_cache
      (aggregate_id, content, cached_at, signature, last_error)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(aggregate_id) DO UPDATE SET
       content = excluded.content,
       cached_at = excluded.cached_at,
       signature = excluded.signature,
       last_error = excluded.last_error`,
    ),
    removeResource: db.prepare('DELETE FROM resources WHERE id = ?'),
  };
}

/*
 * 1.7.x 把影视仓聚合保存成 resources.kind='tvbox_aggregate'。
 * 1.8 起统一放进 aggregates（kind='tvbox'）。迁移时保留名称、访问密钥、
 * 发布状态与公开 slug，并把旧缓存复制到新表后再删除旧资源。
 */
export function migrateLegacyTvboxAggregates() {
  const rows = db
    .prepare("SELECT * FROM resources WHERE kind = 'tvbox_aggregate' ORDER BY id")
    .all();
  if (!rows.length) return;
  const statements = createStatements();
  let migrated = 0;
  for (const row of rows) {
    migrateAggregate(row, statements);
    migrated += 1;
  }
  dbLogger.info('已把影视仓聚合资源迁移为聚合配置', { migrated });
}
