/* B3b 资源可用性：单 AI 模型资源的 access_logs 汇总（只读）。 */
import {
  TRAFFIC_RANGES,
  bucketExpression,
  buildBuckets,
  normalizeRange,
  normalizeTzMinutes,
  windowStart,
} from './window.js';
import type { PlatformDatabase, SqlRow, SqlValue } from '../../../types/db.js';
import type { ResourceRow } from './repository.js';

export interface AvailabilityOptions {
  range?: unknown;
  now?: number;
  tzMinutes?: unknown;
  model?: unknown;
  [key: string]: unknown;
}

const AI_OK_EXPR = `(status >= 200 AND status < 300 AND COALESCE(CASE WHEN json_valid(detail) THEN json_extract(detail, '$.stream_error') END, 0) = 0)`;
const AI_FAIL_EXPR = `(status >= 500 OR status = 429
      OR (status IN (400, 422) AND json_valid(detail) AND json_extract(detail, '$.error') IS NOT NULL)
      OR (json_valid(detail) AND COALESCE(json_extract(detail, '$.stream_error'), 0) = 1))`;

function availabilityOf(ok: number, fail: number) {
  const attempted = ok + fail;
  return { ok, fail, attempted, availability: attempted ? ok / attempted : null };
}

function totalsRow(row: Record<string, SqlValue> | null | undefined) {
  return {
    requests: Number(row?.requests) || 0,
    ...availabilityOf(Number(row?.ok) || 0, Number(row?.fail) || 0),
    avgFirstByteMs: Math.round(Number(row?.avg_first_byte_ms) || 0),
    avgDurationMs: Math.round(Number(row?.avg_duration_ms) || 0),
    latencySamples: Number(row?.latency_samples) || 0,
    lastSeenAt: row?.last_seen_at || null,
  };
}

function attribution(row: ResourceRow) {
  const clauses = [];
  const params = [];
  const id = Number(row.id);
  if (Number.isInteger(id) && id > 0) {
    clauses.push(`(json_valid(detail) AND json_extract(detail, '$.resource_id') = ?)`);
    params.push(id);
  }
  const slug = String(row.slug || '').trim();
  if (slug) {
    clauses.push(
      `(json_valid(detail) AND json_extract(detail, '$.resource_id') IS NULL AND json_extract(detail, '$.resource_slug') = ?)`,
    );
    params.push(slug);
  }
  const model = String(row.ai_model || '').trim();
  const name = String(row.name || '').trim();
  if (name && model) {
    clauses.push(
      `(json_valid(detail) AND json_extract(detail, '$.resource_id') IS NULL
        AND COALESCE(json_extract(detail, '$.resource_slug'), '') = ''
        AND json_extract(detail, '$.upstream_resource') = ? AND model = ?)`,
    );
    params.push(name, model);
  }
  return { clause: clauses.length ? `(${clauses.join(' OR ')})` : '0', params, model };
}

const TOTALS_SQL = `SELECT COUNT(*) AS requests,
  COALESCE(SUM(CASE WHEN ${AI_OK_EXPR} THEN 1 ELSE 0 END), 0) AS ok,
  COALESCE(SUM(CASE WHEN ${AI_FAIL_EXPR} THEN 1 ELSE 0 END), 0) AS fail,
  COALESCE(AVG(CASE WHEN first_byte_ms > 0 THEN first_byte_ms END), 0) AS avg_first_byte_ms,
  COALESCE(AVG(CASE WHEN duration_ms > 0 THEN duration_ms END), 0) AS avg_duration_ms,
  COALESCE(SUM(CASE WHEN first_byte_ms > 0 THEN 1 ELSE 0 END), 0) AS latency_samples,
  MAX(created_at) AS last_seen_at FROM access_logs WHERE `;

function series(buckets: Array<{ key: string; label: string }>, byKey: Map<unknown, SqlRow>) {
  return buckets.map((bucket) => {
    const row = byKey.get(bucket.key);
    const ok = Number(row?.ok) || 0;
    const fail = Number(row?.fail) || 0;
    return {
      bucket: bucket.key,
      label: bucket.label,
      requests: Number(row?.requests) || 0,
      ...availabilityOf(ok, fail),
      avgFirstByteMs: Math.round(Number(row?.avg_first_byte_ms) || 0),
      latencySamples: Number(row?.latency_samples) || 0,
    };
  });
}

export function queryAvailability(
  db: PlatformDatabase,
  row: ResourceRow,
  { range = '24h', now = Date.now(), tzMinutes = 0, model = '' }: AvailabilityOptions = {},
) {
  const selectedRange = normalizeRange(range, TRAFFIC_RANGES, '24h');
  const tz = normalizeTzMinutes(tzMinutes);
  const buckets = buildBuckets(selectedRange, now, tz);
  const since = windowStart(selectedRange, now, tz).toISOString();
  const currentSince = new Date(now - 60 * 60 * 1000).toISOString();
  const base = attribution(row);
  const selectedModel = String(model ?? '').trim();
  const filter = selectedModel ? ' AND model = ?' : '';
  const params: Array<string | number> = [
    ...base.params,
    ...(selectedModel ? [selectedModel] : []),
  ];
  const where = `kind = 'ai' AND created_at >= ? AND ${base.clause}${filter}`;
  const totals = totalsRow(db.prepare(TOTALS_SQL + where).get(since, ...params));
  const current = totalsRow(db.prepare(TOTALS_SQL + where).get(currentSince, ...params));
  const expr = bucketExpression(selectedRange, tz);
  const rows = db
    .prepare(
      `SELECT ${expr} AS bucket, COUNT(*) AS requests,
        COALESCE(SUM(CASE WHEN ${AI_OK_EXPR} THEN 1 ELSE 0 END), 0) AS ok,
        COALESCE(SUM(CASE WHEN ${AI_FAIL_EXPR} THEN 1 ELSE 0 END), 0) AS fail,
        COALESCE(AVG(CASE WHEN first_byte_ms > 0 THEN first_byte_ms END), 0) AS avg_first_byte_ms,
        COALESCE(SUM(CASE WHEN first_byte_ms > 0 THEN 1 ELSE 0 END), 0) AS latency_samples
       FROM access_logs WHERE ${where} GROUP BY bucket`,
    )
    .all(since, ...params);
  const byKey = new Map<unknown, SqlRow>(rows.map((item) => [item.bucket, item]));
  return {
    resourceId: Number(row.id),
    resourceName: row.name,
    model: selectedModel || base.model,
    range: selectedRange,
    since,
    labels: buckets.map((bucket) => bucket.label),
    buckets: series(buckets, byKey),
    current,
    totals,
  };
}
