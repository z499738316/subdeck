/*
 * AI 按访问密钥用量报表（AC-08，只读 access_logs 直查，不读 10 秒统计缓存）。
 *
 * 计入范围与密钥统计一致：kind=ai、非探活/OPTIONS//v1/models/视频查询下载、
 * 排除无密钥归属的 401/404；同一次客户端请求的重试/故障转移只落一条日志。
 * 分组键为（聚合 target_id，日志 detail.access_key_id）；当前密钥/聚合名
 * 优先取现表，已删除密钥回退到该组最新日志快照；无密钥历史行按聚合汇总为
 * 「未归属（历史）」。所有用户输入参数化，JSON 读取均在 json_valid 守卫内。
 */
import { HttpError } from '../../../infra/errors.js';
import { logMaskFromHint } from '../../../shared/ai/attribution.js';
import {
  AI_BILLABLE_REQUEST_CONDITION,
  AI_COST_CLASS_EXPR,
  AI_ROW_CACHE_READ_EXPR,
  AI_ROW_CACHE_WRITE_EXPR,
  AI_TOKEN_ROW_CONDITION,
  AI_UNIT_ESTIMATED_EXPR,
  AI_UNIT_SUM_EXPR,
} from '../../logs/traffic-stats/sql.js';
import { normalizeRange } from '../../logs/traffic-stats/window.js';
import { paginationOf, readPagination } from '../../b3b/pagination.js';
import type { PlatformDatabase } from '../../../types/db.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const KEY_USAGE_RANGES = ['24h', '7d', '30d'];
const RANGE_MS: Readonly<Record<string, number>> = {
  '24h': DAY_MS,
  '7d': 7 * DAY_MS,
  '30d': 30 * DAY_MS,
};
const RANGE_DAYS: Readonly<Record<string, number>> = {
  '24h': 1,
  '7d': 7,
  '30d': 30,
};
const DEFAULT_RETENTION_DAYS = 90;
const UNATTRIBUTED_NAME = '未归属（历史）';

export type KeyUsageQuery = {
  range?: unknown;
  aggregateId?: unknown;
  keyId?: unknown;
  page?: unknown;
  pageSize?: unknown;
};

export type KeyUsageStatus = 'enabled' | 'disabled' | 'deleted' | 'unattributed';
export type KeyCostStatus = 'known' | 'partial' | 'unknown' | 'none';

export type KeyUsageItem = {
  aggregateId: number | null;
  aggregateName: string;
  keyId: number | null;
  keyName: string;
  keyMask: string;
  keyStatus: KeyUsageStatus;
  requests: number;
  billableRequests: number;
  failures: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  characters: number;
  audioSeconds: number;
  images: number;
  videoSeconds: number;
  estimatedRequests: number;
  cost: number;
  costUnknown: number;
  costStatus: KeyCostStatus;
};

export type KeyUsagePage = {
  items: KeyUsageItem[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
    hasMore: boolean;
  };
  meta: {
    range: string;
    since: string;
    totalRequests: number;
    attributedRequests: number;
    unattributedRequests: number;
  };
};

type KeyUsageSqlRow = Record<string, unknown>;
interface CurrentKeyRow {
  aggregateId: number;
  name: string;
  enabled: boolean;
  keyHint: string;
}
interface Criteria {
  range: string;
  aggregateId: number | null;
  keyId: number | null;
  since: string;
}
const KEY_USAGE_SQL = `WITH base AS MATERIALIZED (
  SELECT id, created_at, target_id, target_name, status, method, path, input_tokens, output_tokens, detail,
         CASE WHEN json_valid(detail) THEN CAST(json_extract(detail, '$.access_key_id') AS INTEGER) END AS key_id_raw,
         CASE WHEN json_valid(detail) THEN json_extract(detail, '$.access_key_name') END AS log_key_name,
         CASE WHEN json_valid(detail) THEN json_extract(detail, '$.access_key_mask') END AS log_key_mask,
         CASE WHEN json_valid(detail) THEN json_type(detail, '$.cost') END AS cost_type,
         CASE WHEN json_valid(detail) THEN json_extract(detail, '$.cost') END AS cost_value,
         CASE WHEN json_valid(detail) THEN json_extract(detail, '$.cost_unknown') END AS cost_unknown,
         CASE WHEN json_valid(detail) THEN json_extract(detail, '$.cost_unbilled') END AS cost_unbilled,
         CASE WHEN json_valid(detail) THEN json_extract(detail, '$.stream_error') END AS stream_error,
         CASE WHEN json_valid(detail) THEN LOWER(COALESCE(json_extract(detail, '$.protocol'), '')) END AS protocol,
         CASE WHEN json_valid(detail) THEN CAST(json_extract(detail, '$.cache.read_tokens') AS INTEGER) END AS cache_read,
         CASE WHEN json_valid(detail) THEN CAST(json_extract(detail, '$.cache.creation_tokens') AS INTEGER) END AS cache_write
    FROM access_logs
   WHERE created_at >= ? AND kind = 'ai' AND NOT (variant = '/api/hello') AND method <> 'OPTIONS'
     AND NOT (path LIKE '%/v1/models%' OR variant = '/v1/models' OR variant LIKE '/v1/models/%')
     AND NOT (path LIKE '%/v1/videos/%') /*AGG*/
),
filtered AS MATERIALIZED (
  SELECT base.*, CASE WHEN key_id_raw > 0 THEN key_id_raw ELSE NULL END AS key_id FROM base
   WHERE NOT (status IN (401, 404) AND key_id_raw IS NULL) /*KEY*/
),
marked AS MATERIALIZED (
  SELECT filtered.*, CASE WHEN ${AI_BILLABLE_REQUEST_CONDITION} THEN 1 ELSE 0 END AS billable FROM filtered
),
classified AS MATERIALIZED (
  SELECT target_id, key_id, id, created_at, target_name, log_key_name, log_key_mask, status,
         method, path, input_tokens, output_tokens, detail, billable, cost_type, cost_value, cost_unknown, cost_unbilled,
         CASE WHEN ${AI_TOKEN_ROW_CONDITION} THEN 1 ELSE 0 END AS token_row, ${AI_COST_CLASS_EXPR} AS cost_class
    FROM marked
),
metrics AS (
  SELECT target_id, key_id, COUNT(*) AS requests, COALESCE(SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END), 0) AS failures,
         COALESCE(SUM(billable), 0) AS billable_requests,
         COALESCE(SUM(CASE WHEN ${AI_TOKEN_ROW_CONDITION} THEN input_tokens ELSE 0 END), 0) AS input_tokens,
         COALESCE(SUM(CASE WHEN ${AI_TOKEN_ROW_CONDITION} THEN output_tokens ELSE 0 END), 0) AS output_tokens,
         COALESCE(SUM(CASE WHEN ${AI_TOKEN_ROW_CONDITION} THEN ${AI_ROW_CACHE_READ_EXPR} ELSE 0 END), 0) AS cache_read_tokens,
         COALESCE(SUM(CASE WHEN ${AI_TOKEN_ROW_CONDITION} THEN ${AI_ROW_CACHE_WRITE_EXPR} ELSE 0 END), 0) AS cache_write_tokens,
         ${AI_UNIT_SUM_EXPR('characters')} AS unit_characters, ${AI_UNIT_SUM_EXPR('audio_seconds')} AS unit_audio_seconds,
         ${AI_UNIT_SUM_EXPR('images')} AS unit_images, ${AI_UNIT_SUM_EXPR('video_seconds')} AS unit_video_seconds,
         ${AI_UNIT_ESTIMATED_EXPR} AS unit_estimated_requests,
         COALESCE(SUM(CASE WHEN cost_class = 'known' THEN cost_value ELSE 0 END), 0) AS snapshot_cost,
         COALESCE(SUM(CASE WHEN cost_class = 'known' THEN 1 ELSE 0 END), 0) AS snapshot_known_requests,
         COALESCE(SUM(CASE WHEN cost_class = 'invalid' THEN 1 ELSE 0 END), 0) AS snapshot_invalid_requests,
         COALESCE(SUM(CASE WHEN cost_class = 'unknown_key' THEN 1 ELSE 0 END), 0) AS snapshot_unknown_requests,
         COALESCE(SUM(CASE WHEN cost_class = 'no_key' THEN 1 ELSE 0 END), 0) AS snapshot_no_key_requests
    FROM classified GROUP BY target_id, key_id
),
ranked AS (
  SELECT target_id, key_id, target_name, log_key_name, log_key_mask,
         ROW_NUMBER() OVER (PARTITION BY target_id, key_id ORDER BY created_at DESC, id DESC) AS rn FROM filtered
),
latest AS (SELECT target_id, key_id, target_name, log_key_name, log_key_mask FROM ranked WHERE rn = 1)
SELECT m.*, l.target_name AS hist_target_name, l.log_key_name AS hist_key_name, l.log_key_mask AS hist_key_mask
  FROM metrics m LEFT JOIN latest l ON l.target_id IS m.target_id AND l.key_id IS m.key_id
 ORDER BY m.target_id IS NULL, m.target_id, m.key_id IS NULL, m.key_id`;

function nonNegInt(value: unknown): number {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.round(number) : 0;
}
function nonNegNumber(value: unknown): number {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
}
function readRetentionDays(db: PlatformDatabase): number {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get('log_retention_days') as
    { value?: unknown } | undefined;
  const text = String(row?.value ?? '').trim();
  if (!/^\d+$/.test(text)) return DEFAULT_RETENTION_DAYS;
  const days = Number.parseInt(text, 10);
  return Number.isSafeInteger(days) && days >= 7 && days <= 365 ? days : DEFAULT_RETENTION_DAYS;
}
function assertRangeWithinRetention(db: PlatformDatabase, range: string): void {
  const days = RANGE_DAYS[range] ?? 1;
  const retention = readRetentionDays(db);
  if (days <= retention) return;
  const message = `查询范围超过当前保留期（${retention} 天）；改选较小范围，或到「日志设置」调整保留期。`;
  throw new HttpError(422, message, {
    code: 'invalid_range',
    fieldErrors: [{ path: 'query.range', message }],
  });
}
function optionalPositiveId(value: unknown, field: string): number | null {
  if (value === undefined || value === null || value === '') return null;
  const number = typeof value === 'number' ? value : Number(value);
  if (!Number.isSafeInteger(number) || number < 1) {
    throw new HttpError(422, '请求参数校验未通过', {
      code: 'validation_failed',
      fieldErrors: [{ path: `query.${field}`, message: '必须是正整数' }],
    });
  }
  return number;
}
function criteriaFrom(db: PlatformDatabase, query: KeyUsageQuery, now: number): Criteria {
  const range = normalizeRange(query.range, KEY_USAGE_RANGES, '24h');
  assertRangeWithinRetention(db, range);
  const aggregateId = optionalPositiveId(query.aggregateId, 'aggregateId');
  const keyId = optionalPositiveId(query.keyId, 'keyId');
  const since = new Date(now - (RANGE_MS[range] ?? DAY_MS)).toISOString();
  return { range, aggregateId, keyId, since };
}
function loadCurrentKeys(db: PlatformDatabase): Map<number, CurrentKeyRow> {
  const rows = db
    .prepare('SELECT id, aggregate_id, name, enabled, key_hint FROM aggregate_access_keys')
    .all() as unknown as KeyUsageSqlRow[];
  const map = new Map<number, CurrentKeyRow>();
  for (const row of rows) {
    map.set(Number(row.id), {
      aggregateId: Number(row.aggregate_id),
      name: String(row.name ?? ''),
      enabled: Boolean(Number(row.enabled)),
      keyHint: String(row.key_hint ?? ''),
    });
  }
  return map;
}
function loadAggregateNames(db: PlatformDatabase): Map<number, string> {
  const rows = db.prepare('SELECT id, name FROM aggregates').all() as unknown as KeyUsageSqlRow[];
  return new Map(rows.map((row) => [Number(row.id), String(row.name ?? '')]));
}
function queryRows(db: PlatformDatabase, criteria: Criteria): KeyUsageSqlRow[] {
  const sql = KEY_USAGE_SQL.replace(
    '/*AGG*/',
    criteria.aggregateId === null ? '' : 'AND target_id = ?',
  ).replace('/*KEY*/', criteria.keyId === null ? '' : 'AND key_id_raw = ?');
  const params: Array<string | number> = [criteria.since];
  if (criteria.aggregateId !== null) params.push(criteria.aggregateId);
  if (criteria.keyId !== null) params.push(criteria.keyId);
  return db.prepare(sql).all(...params) as unknown as KeyUsageSqlRow[];
}
function resolveKeyParts(
  row: KeyUsageSqlRow,
  aggregateId: number | null,
  keyId: number | null,
  keys: Map<number, CurrentKeyRow>,
): { keyName: string; keyMask: string; keyStatus: KeyUsageStatus } {
  const histKeyName = String(row.hist_key_name ?? '');
  const histKeyMask = String(row.hist_key_mask ?? '');
  if (keyId === null) {
    return { keyName: UNATTRIBUTED_NAME, keyMask: '', keyStatus: 'unattributed' };
  }
  const current = keys.get(keyId);
  if (current && aggregateId !== null && current.aggregateId === aggregateId) {
    const hint = current.keyHint.trim();
    const keyMask = !hint && histKeyMask ? histKeyMask : logMaskFromHint(hint);
    return {
      keyName: current.name,
      keyMask,
      keyStatus: current.enabled ? 'enabled' : 'disabled',
    };
  }
  return { keyName: histKeyName, keyMask: histKeyMask, keyStatus: 'deleted' };
}
function costParts(row: KeyUsageSqlRow): {
  cost: number;
  costUnknown: number;
  costStatus: KeyCostStatus;
} {
  const known = nonNegInt(row.snapshot_known_requests);
  const unknown =
    nonNegInt(row.snapshot_invalid_requests) +
    nonNegInt(row.snapshot_unknown_requests) +
    nonNegInt(row.snapshot_no_key_requests);
  if (known > 0) {
    return {
      cost: nonNegNumber(row.snapshot_cost),
      costUnknown: unknown,
      costStatus: unknown > 0 ? 'partial' : 'known',
    };
  }
  return {
    cost: 0,
    costUnknown: unknown,
    costStatus: unknown > 0 ? 'unknown' : 'none',
  };
}
function itemFromRow(
  row: KeyUsageSqlRow,
  keys: Map<number, CurrentKeyRow>,
  aggregateNames: Map<number, string>,
): KeyUsageItem {
  const aggregateId =
    row.target_id === null || row.target_id === undefined ? null : Number(row.target_id);
  const rawKeyId = row.key_id === null || row.key_id === undefined ? null : Number(row.key_id);
  const keyId =
    rawKeyId !== null && Number.isSafeInteger(rawKeyId) && rawKeyId > 0 ? rawKeyId : null;
  const currentName = aggregateId !== null ? aggregateNames.get(aggregateId) : undefined;
  const aggregateName =
    currentName !== undefined ? currentName : String(row.hist_target_name ?? '');
  const key = resolveKeyParts(row, aggregateId, keyId, keys);
  const cost = costParts(row);
  return {
    aggregateId: aggregateId !== null && Number.isSafeInteger(aggregateId) ? aggregateId : null,
    aggregateName,
    keyId,
    keyName: key.keyName,
    keyMask: key.keyMask,
    keyStatus: key.keyStatus,
    requests: nonNegInt(row.requests),
    billableRequests: nonNegInt(row.billable_requests),
    failures: nonNegInt(row.failures),
    inputTokens: nonNegInt(row.input_tokens),
    outputTokens: nonNegInt(row.output_tokens),
    cacheReadTokens: nonNegInt(row.cache_read_tokens),
    cacheWriteTokens: nonNegInt(row.cache_write_tokens),
    characters: nonNegNumber(row.unit_characters),
    audioSeconds: nonNegNumber(row.unit_audio_seconds),
    images: nonNegNumber(row.unit_images),
    videoSeconds: nonNegNumber(row.unit_video_seconds),
    estimatedRequests: nonNegInt(row.unit_estimated_requests),
    cost: cost.cost,
    costUnknown: cost.costUnknown,
    costStatus: cost.costStatus,
  };
}
function compareKeyItems(left: KeyUsageItem, right: KeyUsageItem): number {
  const byRequests = right.requests - left.requests;
  if (byRequests !== 0) return byRequests;
  const byAggregate = left.aggregateName.localeCompare(right.aggregateName);
  if (byAggregate !== 0) return byAggregate;
  const byKeyName = left.keyName.localeCompare(right.keyName);
  if (byKeyName !== 0) return byKeyName;
  if (left.keyId === right.keyId) return 0;
  if (left.keyId === null) return 1;
  if (right.keyId === null) return -1;
  return left.keyId - right.keyId;
}
function buildItems(db: PlatformDatabase, criteria: Criteria): KeyUsageItem[] {
  const rows = queryRows(db, criteria);
  const keys = loadCurrentKeys(db);
  const aggregateNames = loadAggregateNames(db);
  return rows.map((row) => itemFromRow(row, keys, aggregateNames)).sort(compareKeyItems);
}
function metaOf(items: KeyUsageItem[], criteria: Criteria): KeyUsagePage['meta'] {
  let totalRequests = 0;
  let attributedRequests = 0;
  let unattributedRequests = 0;
  for (const item of items) {
    totalRequests += item.requests;
    if (item.keyId === null) unattributedRequests += item.requests;
    else attributedRequests += item.requests;
  }
  return {
    range: criteria.range,
    since: criteria.since,
    totalRequests,
    attributedRequests,
    unattributedRequests,
  };
}
export function createAiUsageKeyService({
  db,
  clock = Date.now,
}: { db?: PlatformDatabase; clock?: () => number } = {}) {
  if (!db) throw new Error('AI 密钥用量服务需要 db');
  const database = db;
  function report(query: KeyUsageQuery = {}): KeyUsagePage {
    const criteria = criteriaFrom(database, query, clock());
    const items = buildItems(database, criteria);
    const pagination = readPagination({
      page: query.page,
      pageSize:
        query.pageSize === undefined || query.pageSize === null || query.pageSize === ''
          ? 20
          : query.pageSize,
    });
    const slice = items.slice(pagination.offset, pagination.offset + pagination.pageSize);
    return {
      items: slice,
      pagination: paginationOf({
        page: pagination.page,
        pageSize: pagination.pageSize,
        total: items.length,
      }),
      meta: metaOf(items, criteria),
    };
  }
  function all(query: KeyUsageQuery = {}): KeyUsageItem[] {
    const criteria = criteriaFrom(database, query, clock());
    return buildItems(database, criteria);
  }

  return { report, all };
}
