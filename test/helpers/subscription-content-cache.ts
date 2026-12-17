// 代理订阅内容快照测试夹具：管理 API 建聚合 + 临时库读写快照行 + 日志查询。
// 只使用 `scf-` 前缀合成数据、临时 DATA_DIR 与本机桩引擎；不外呼、不碰仓库 data/。
import assert from 'node:assert/strict';
import path from 'node:path';
import { Database } from 'node:sqlite';
import { createB3bCrypto } from '../../src/modules/b3b/crypto.js';
import { syncHiddenAggregateAccessKey } from '../../src/modules/b3b/aggregates/access-keys/migrate.js';
import { subscriptionIdForName } from '../../src/modules/b3b/subscription-id.js';

export const SCF_PREFIX = 'scf-';
export const SCF_FORMAT_CONTENT = 'proxies:\n- name: scf-node\n  type: ss\n';

export type CacheRow = {
  aggregate_id: number;
  format_id: string;
  signature: string;
  content: string;
  cached_at: string;
  last_error: string | null;
  last_failed_at: string | null;
};

export interface CacheRequestOptions {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
  auth?: boolean;
}

export interface CacheResponse {
  status: number;
  text: string;
  headers: Record<string, string | undefined>;
  body: unknown;
}

export interface CacheInstance {
  dbPath: string;
  request(pathname: string, options?: CacheRequestOptions): Promise<CacheResponse>;
}

export interface DbPathInstance {
  dbPath: string;
}

export interface AccessLogRow {
  slug: string;
  status: number;
  method: string;
  path: string;
  detail: { cache?: string };
}

export interface AuditLogRow {
  action: string;
  targetType: string;
  targetId: number;
  detail: { cleared: number };
}

const CACHE_COLUMNS = new Set([
  'signature',
  'content',
  'cached_at',
  'last_error',
  'last_failed_at',
]);

export async function createAggregateViaApi(
  instance: CacheInstance,
  body: Record<string, unknown>,
) {
  const result = await instance.request('/api/v1/aggregates', {
    method: 'POST',
    body: { ...body, name: body.slug || body.name },
  });
  assert.equal(result.status, 201, result.text);
  return (result.body as { data: { aggregate: { id: number; slug: string } } }).data.aggregate;
}

export async function deleteAggregateQuietly(instance: CacheInstance, id: number) {
  if (!id) return;
  try {
    const detail = await instance.request(`/api/v1/aggregates/${id}`);
    const etag = detail.headers.etag;
    await instance.request(`/api/v1/aggregates/${id}`, {
      method: 'DELETE',
      headers: etag === undefined ? {} : { 'if-match': etag },
    });
  } catch {
    /* 清理失败不改变断言结论 */
  }
}

export async function setSubscriptionEnabled(
  instance: CacheInstance,
  name: string,
  enabled: boolean,
) {
  const result = await instance.request(
    `/api/v1/subscriptions/${subscriptionIdForName(name)}/enabled`,
    { method: 'PUT', body: { enabled } },
  );
  assert.equal(result.status, 200, result.text);
}

function openDb(dbPath: string) {
  const db = new Database(dbPath);
  db.exec('PRAGMA busy_timeout = 5000');
  return db;
}

export function readCacheRow(
  instance: DbPathInstance,
  aggregateId: number,
  formatId: string,
): CacheRow | null {
  const db = new Database(instance.dbPath, { readOnly: true });
  db.exec('PRAGMA busy_timeout = 5000');
  try {
    return (
      (db
        .prepare(
          `SELECT aggregate_id, format_id, signature, content, cached_at,
                  last_error, last_failed_at
             FROM subscription_content_cache
            WHERE aggregate_id = ? AND format_id = ?`,
        )
        .get(Number(aggregateId), String(formatId)) as CacheRow | undefined) || null
    );
  } finally {
    db.close();
  }
}

/** 把快照 cached_at 拨旧，用于跨过 30 秒成功内容 TTL 验证 stale 回退。 */
export function ageCache(
  instance: DbPathInstance,
  aggregateId: unknown,
  formatId: string,
  ageMs = 60_000,
): string {
  const db = new Database(instance.dbPath);
  db.exec('PRAGMA busy_timeout = 5000');
  try {
    const cachedAt = new Date(Date.now() - ageMs).toISOString();
    db.prepare(
      `UPDATE subscription_content_cache SET cached_at = ?
        WHERE aggregate_id = ? AND format_id = ?`,
    ).run(cachedAt, Number(aggregateId), String(formatId));
    return cachedAt;
  } finally {
    db.close();
  }
}

export function listCacheRows(instance: DbPathInstance, aggregateId: number): CacheRow[] {
  const db = new Database(instance.dbPath, { readOnly: true });
  db.exec('PRAGMA busy_timeout = 5000');
  try {
    return db
      .prepare(
        `SELECT aggregate_id, format_id, signature, content, cached_at,
                last_error, last_failed_at
           FROM subscription_content_cache
          WHERE aggregate_id = ?
          ORDER BY format_id ASC`,
      )
      .all(Number(aggregateId)) as CacheRow[];
  } finally {
    db.close();
  }
}

/** 直接改临时库快照行（测试注入 cached_at/last_failed_at/签名）；列名白名单。 */
export function updateCacheFields(
  instance: DbPathInstance,
  aggregateId: number,
  formatId: string,
  fields: Record<string, string | number | null>,
): number | bigint {
  const entries = Object.entries(fields);
  for (const [column] of entries) {
    if (!CACHE_COLUMNS.has(column)) throw new Error(`不允许直接改列 ${column}`);
  }
  const assignments = entries.map(([column]) => `${column} = ?`).join(', ');
  const db = openDb(instance.dbPath);
  try {
    return db
      .prepare(
        `UPDATE subscription_content_cache SET ${assignments}
          WHERE aggregate_id = ? AND format_id = ?`,
      )
      .run(...entries.map(([, value]) => value), Number(aggregateId), String(formatId)).changes;
  } finally {
    db.close();
  }
}

export function deleteCacheRows(instance: DbPathInstance, aggregateId: number): number | bigint {
  const db = openDb(instance.dbPath);
  try {
    return db
      .prepare('DELETE FROM subscription_content_cache WHERE aggregate_id = ?')
      .run(Number(aggregateId)).changes;
  } finally {
    db.close();
  }
}

export function insertLegacyAggregateRow(
  instance: DbPathInstance,
  {
    slug,
    name,
    kind = 'substore',
    config = {},
    collection = '',
  }: {
    slug: string;
    name: string;
    kind?: string;
    config?: Record<string, unknown>;
    collection?: string;
  },
): number {
  const db = openDb(instance.dbPath);
  const now = new Date().toISOString();
  try {
    const result = db
      .prepare(
        `INSERT INTO aggregates
           (slug, name, kind, collection, rule_ids, rule_policies, options, config,
            access_token, access_keys_migrated, enabled, hidden, revision, created_at, updated_at)
         VALUES (?, ?, ?, ?, '[]', '{}', '{}', ?, NULL, 1, 1, 0, 1, ?, ?)`,
      )
      .run(
        String(slug),
        String(name),
        String(kind),
        String(collection),
        JSON.stringify(config),
        now,
        now,
      );
    return Number(result.lastInsertRowid);
  } finally {
    db.close();
  }
}

export function setAggregateExpired(instance: DbPathInstance, aggregateId: number) {
  const db = openDb(instance.dbPath);
  try {
    db.prepare('UPDATE aggregates SET expires_at = ? WHERE id = ?').run(
      '2000-01-01T00:00:00.000Z',
      Number(aggregateId),
    );
  } finally {
    db.close();
  }
}

export function setAggregateToken(
  instance: DbPathInstance,
  aggregateId: number,
  token: string | null,
) {
  const db = openDb(instance.dbPath);
  try {
    const crypto = createB3bCrypto(path.join(path.dirname(instance.dbPath), 'secret.key'));
    syncHiddenAggregateAccessKey(db, crypto, aggregateId, token || '', new Date().toISOString());
  } finally {
    db.close();
  }
}

export function setAggregateRevision(
  instance: DbPathInstance,
  aggregateId: number,
  revision: number,
) {
  const db = openDb(instance.dbPath);
  try {
    db.prepare('UPDATE aggregates SET revision = ? WHERE id = ?').run(
      Number(revision),
      Number(aggregateId),
    );
  } finally {
    db.close();
  }
}

export function setAggregateSlug(instance: DbPathInstance, aggregateId: number, slug: string) {
  const db = openDb(instance.dbPath);
  try {
    db.prepare('UPDATE aggregates SET slug = ? WHERE id = ?').run(
      String(slug),
      Number(aggregateId),
    );
  } finally {
    db.close();
  }
}

export async function waitFor<T>(
  fn: () => T | Promise<T>,
  { timeoutMs = 4000, intervalMs = 25 }: { timeoutMs?: number; intervalMs?: number } = {},
): Promise<T | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  return null;
}

/** 走读接口：先 flush 再查，避免访问日志异步写入的时序抖动。 */
export async function findAccessLog(
  instance: CacheInstance,
  slug: string,
  { status = 0, method = '' }: { status?: number; method?: string } = {},
): Promise<AccessLogRow | null> {
  const path = `/api/v1/logs/access?range=90d&pageSize=100&kind=subscription&q=${encodeURIComponent(slug)}`;
  return waitFor(async () => {
    const result = await instance.request(path);
    if (result.status !== 200) return null;
    const items = (result.body as { data?: AccessLogRow[] })?.data || [];
    return (
      items.find(
        (item) =>
          item.slug === slug &&
          (!status || item.status === status) &&
          (!method || item.method === method),
      ) || null
    );
  });
}

export async function findAuditLog(
  instance: CacheInstance,
  query: string,
): Promise<AuditLogRow | null> {
  const path = `/api/v1/logs/audit?range=all&pageSize=100&q=${encodeURIComponent(query)}`;
  return waitFor(async () => {
    const result = await instance.request(path);
    if (result.status !== 200) return null;
    const items = (result.body as { data?: AuditLogRow[] })?.data || [];
    return items.find((item) => item.action === 'aggregate.content_cache_clear') || null;
  });
}

export function cacheHeaderValues(res: { headers: Record<string, string | undefined> }) {
  return {
    cache: res.headers['x-subdeck-cache'],
    age: res.headers['x-subdeck-cache-age'],
  };
}
