/*
 * 单个 AI 模型资源的可用性统计（S4-11 自 src/logs.js 原样移出）。读接口
 * 先落库（flushAccessLogs）的行为在 src/logs.js 门面包装中完成，保持拆分前
 * 「查询前先 flush、写入后立即可读」的口径。
 */
import { db } from '../../../db.js';
import {
  TRAFFIC_RANGES,
  bucketExpression,
  buildBuckets,
  normalizeRange,
  normalizeTzMinutes,
  windowStart,
} from '../traffic-stats/window.js';

/*
 * AI 模型可用性口径（资源卡片的「可用性」面板）：
 * - 成功：2xx 且无流式中途 error 帧；
 * - 失败（计入分母）：>=500 / 429 / 上游 400·422（detail.error 存在；
 *   本地校验 400 不带该键）/ 流式中途 error 帧（detail.stream_error=true，
 *   与状态码无关——流式响应头 200 之后再出错同样计失败）；
 * - 其余（本地 4xx、401/403/404、499 断开、status=0）反映客户端行为，
 *   不计入分母。
 * detail 为 TEXT NOT NULL DEFAULT '{}'，json_valid 守卫历史脏值。
 */
const AI_OK_EXPR = `(status >= 200 AND status < 300 AND COALESCE(CASE WHEN json_valid(detail) THEN json_extract(detail, '$.stream_error') END, 0) = 0)`;
const AI_FAIL_EXPR = `(status >= 500 OR status = 429
      OR (status IN (400, 422) AND json_valid(detail) AND json_extract(detail, '$.error') IS NOT NULL)
      OR (json_valid(detail) AND COALESCE(json_extract(detail, '$.stream_error'), 0) = 1))`;

function availabilityOf(ok, fail) {
  const attempted = ok + fail;
  return {
    ok,
    fail,
    attempted,
    availability: attempted ? ok / attempted : null,
  };
}

function availabilityTotalsRow(row) {
  const ok = Number(row?.ok) || 0;
  const fail = Number(row?.fail) || 0;
  return {
    requests: Number(row?.requests) || 0,
    ...availabilityOf(ok, fail),
    avgFirstByteMs: Math.round(Number(row?.avg_first_byte_ms) || 0),
    avgDurationMs: Math.round(Number(row?.avg_duration_ms) || 0),
    latencySamples: Number(row?.latency_samples) || 0,
    lastSeenAt: row?.last_seen_at || null,
  };
}

/*
 * 归属规则（按优先级）：
 * 1. detail.resource_id —— 1.13.2 起新写入的稳定资源 ID；
 * 2. detail.resource_slug —— 同版本的稳定 slug；
 * 3. detail.upstream_resource + model —— 1.13.0/1.13.1 的历史行（当时只记了
 *    资源名称和映射后模型名）。名称可能被改过，因此只作为兼容回退，并且要求
 *    模型名同时匹配，避免不同资源使用同名模型时把数据混在一起。
 */
function attributionFilters(resource) {
  const clauses = [];
  const params = [];
  const id = Number(resource?.id);
  if (Number.isInteger(id) && id > 0) {
    clauses.push(`(json_valid(detail) AND json_extract(detail, '$.resource_id') = ?)`);
    params.push(id);
  }
  const slug = String(resource?.slug || '').trim();
  if (slug) {
    // slug 只兜底没有 resource_id 的行：同一条日志一旦带 ID，就以 ID 为准，
    // 避免资源改名/改 slug 或旧数据复用 slug 时串到另一个资源。
    clauses.push(
      `(json_valid(detail) AND json_extract(detail, '$.resource_id') IS NULL AND json_extract(detail, '$.resource_slug') = ?)`,
    );
    params.push(slug);
  }
  const name = String(resource?.name || '').trim();
  const model = String(resource?.ai?.model || '').trim();
  if (name && model) {
    clauses.push(
      `(json_valid(detail) AND json_extract(detail, '$.resource_id') IS NULL
        AND COALESCE(json_extract(detail, '$.resource_slug'), '') = ''
        AND json_extract(detail, '$.upstream_resource') = ? AND model = ?)`,
    );
    params.push(name, model);
  }
  return {
    attribution: clauses.length ? `(${clauses.join(' OR ')})` : '0',
    params,
    id,
    name,
    model,
  };
}

function availabilityTotalsSql(where) {
  return `
      SELECT COUNT(*) AS requests,
             COALESCE(SUM(CASE WHEN ${AI_OK_EXPR} THEN 1 ELSE 0 END), 0) AS ok,
             COALESCE(SUM(CASE WHEN ${AI_FAIL_EXPR} THEN 1 ELSE 0 END), 0) AS fail,
             COALESCE(AVG(CASE WHEN first_byte_ms > 0 THEN first_byte_ms END), 0) AS avg_first_byte_ms,
             COALESCE(AVG(CASE WHEN duration_ms > 0 THEN duration_ms END), 0) AS avg_duration_ms,
             COALESCE(SUM(CASE WHEN first_byte_ms > 0 THEN 1 ELSE 0 END), 0) AS latency_samples,
             MAX(created_at) AS last_seen_at
        FROM access_logs
       WHERE ${where}`;
}

/*
 * 对外模型（映射）过滤：access_logs.model 存客户端可见名（映射名）。
 * 空/非字符串/纯空白 = 不按模型过滤（「全部模型」）。
 */
function availabilityModelFilter(rawModel) {
  const model = typeof rawModel === 'string' ? rawModel.trim() : '';
  return model
    ? { clause: ' AND model = ?', params: [model], model }
    : { clause: '', params: [], model: '' };
}

function availabilitySeries(buckets, byBucket) {
  return buckets.map((bucket) => {
    const row = byBucket.get(bucket.key);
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

/**
 * 单个 AI 模型资源的可用性（1.13.2）：资源卡片「可用性」按钮使用。
 * current 固定取最近 1 小时（与所选历史窗口无关），用于卡片上的「当前可用性
 * 和延迟」；buckets/totals 跟随 range（24h/7d/30d），供历史趋势图使用。
 * `model`（可选）= 对外名称（映射），非空时 totals/current/buckets 都追加
 * `AND model = ?`；响应 model 为选中值，未选时回退资源镜像 ai.model。
 */
export function queryResourceAvailability({
  resource,
  range: rawRange = '24h',
  now = Date.now(),
  tzMinutes = 0,
  model: rawModel = '',
} = {}) {
  const range = normalizeRange(rawRange, TRAFFIC_RANGES, '24h');
  const tz = normalizeTzMinutes(tzMinutes);
  const buckets = buildBuckets(range, now, tz);
  const since = windowStart(range, now, tz).toISOString();
  const currentSince = new Date(now - 60 * 60 * 1000).toISOString();
  const attribution = attributionFilters(resource);
  const modelFilter = availabilityModelFilter(rawModel);
  const where = `kind = 'ai' AND created_at >= ? AND ${attribution.attribution}${modelFilter.clause}`;
  const params = [...attribution.params, ...modelFilter.params];

  const totalsSql = availabilityTotalsSql(where);
  const totals = availabilityTotalsRow(db.prepare(totalsSql).get(since, ...params));
  const current = availabilityTotalsRow(db.prepare(totalsSql).get(currentSince, ...params));

  // 逐桶可用率与延迟。attempted=0 的桶 availability 为 null，前端折线在此处断开。
  const bucketExpr = bucketExpression(range, tz);
  const rows = db
    .prepare(
      `SELECT ${bucketExpr} AS bucket,
              COUNT(*) AS requests,
              COALESCE(SUM(CASE WHEN ${AI_OK_EXPR} THEN 1 ELSE 0 END), 0) AS ok,
              COALESCE(SUM(CASE WHEN ${AI_FAIL_EXPR} THEN 1 ELSE 0 END), 0) AS fail,
              COALESCE(AVG(CASE WHEN first_byte_ms > 0 THEN first_byte_ms END), 0) AS avg_first_byte_ms,
              COALESCE(SUM(CASE WHEN first_byte_ms > 0 THEN 1 ELSE 0 END), 0) AS latency_samples
         FROM access_logs
        WHERE ${where}
        GROUP BY bucket`,
    )
    .all(since, ...params);
  const byBucket = new Map(rows.map((row) => [row.bucket, row]));
  const series = availabilitySeries(buckets, byBucket);

  return {
    resourceId: Number.isInteger(attribution.id) && attribution.id > 0 ? attribution.id : null,
    resourceName: attribution.name,
    model: modelFilter.model || attribution.model,
    range,
    since,
    labels: buckets.map((bucket) => bucket.label),
    buckets: series,
    current,
    totals,
  };
}
