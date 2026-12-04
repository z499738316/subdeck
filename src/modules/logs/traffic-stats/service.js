/*
 * 流量统计 3.0 服务（B3a 参数化）：查询 SQL、分桶与汇总字段只有这一份实现。
 * 旧门面 index.js 用旧 db/节假日缓存绑定默认实例；3.0 路由用 initDb 连接，
 * 并禁用进程内统计缓存，避免与旧库在同一进程时跨库串值。
 *
 * 本文件不 import 旧 src/db.js、src/logs.js、src/settings.js、src/holiday-fetch.js。
 */
import { nonNegInt } from '../../../infra/access-log-detail.js';
import {
  TRAFFIC_RANGES,
  bucketExpression,
  buildBuckets,
  normalizeRange,
  normalizeTzMinutes,
  windowStart,
} from './window.js';
import { AI_PROBE_EXCLUDED_CONDITION } from '../../../shared/access-log-stats.js';
import {
  queryAggregates,
  queryAiAggregateRows,
  queryAiChannels,
  queryAiModels,
  queryAiResources,
  queryAiSeriesRows,
  queryAiTotals,
} from './ai-queries.js';
import {
  buildAiChannelRows,
  buildResourceMaps,
  groupAiChannels,
  summarizeAiCost,
} from './ai-channels.js';
import { buildAggregateMaps, buildAiAggregateStats } from './ai-aggregates.js';

const STATS_CACHE_TTL_MS = 10_000;
const STATS_CACHE_MAX_ENTRIES = 32;

function createStatsCache() {
  const statsCache = new Map();
  return {
    info: () => ({
      ttlMs: STATS_CACHE_TTL_MS,
      maxEntries: STATS_CACHE_MAX_ENTRIES,
      size: statsCache.size,
    }),
    clear: () => statsCache.clear(),
    read(key, nowMs) {
      const entry = statsCache.get(key);
      if (!entry) return null;
      if (entry.expiresAt <= nowMs) {
        statsCache.delete(key);
        return null;
      }
      statsCache.delete(key);
      statsCache.set(key, entry);
      return structuredClone(entry.value);
    },
    write(key, value, nowMs) {
      statsCache.delete(key);
      statsCache.set(key, {
        expiresAt: nowMs + STATS_CACHE_TTL_MS,
        value: structuredClone(value),
      });
      while (statsCache.size > STATS_CACHE_MAX_ENTRIES) {
        statsCache.delete(statsCache.keys().next().value);
      }
    },
  };
}

function queryTotals(db, since) {
  return db
    .prepare(
      `SELECT
         COUNT(*) AS requests,
         COALESCE(SUM(bytes), 0) AS bytes,
         COALESCE(SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END), 0) AS errors,
         COUNT(DISTINCT target_type || ':' || COALESCE(target_id, -1)) AS targets,
         COALESCE(SUM(CASE WHEN kind = 'ai' THEN 1 ELSE 0 END), 0) AS ai_requests
       FROM access_logs
       WHERE created_at >= ? AND ${AI_PROBE_EXCLUDED_CONDITION}`,
    )
    .get(since);
}

function querySeries(db, buckets, bucketExpr, since) {
  const seriesRows = db
    .prepare(
      `SELECT ${bucketExpr} AS bucket,
              COUNT(*) AS requests,
              COALESCE(SUM(bytes), 0) AS bytes,
              COALESCE(SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END), 0) AS errors
         FROM access_logs
        WHERE created_at >= ? AND ${AI_PROBE_EXCLUDED_CONDITION}
        GROUP BY bucket
        ORDER BY bucket`,
    )
    .all(since);
  const byBucket = new Map(seriesRows.map((row) => [row.bucket, row]));
  return buckets.map((bucket) => {
    const row = byBucket.get(bucket.key);
    return {
      bucket: bucket.key,
      label: bucket.label,
      requests: Number(row?.requests) || 0,
      bytes: Number(row?.bytes) || 0,
      errors: Number(row?.errors) || 0,
    };
  });
}

function queryKinds(db, since) {
  return db
    .prepare(
      `SELECT kind,
              COUNT(*) AS requests,
              COALESCE(SUM(bytes), 0) AS bytes,
              COALESCE(SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END), 0) AS errors
         FROM access_logs
        WHERE created_at >= ? AND ${AI_PROBE_EXCLUDED_CONDITION}
        GROUP BY kind
        ORDER BY requests DESC, kind`,
    )
    .all(since)
    .map((row) => ({
      kind: row.kind,
      requests: Number(row.requests) || 0,
      bytes: Number(row.bytes) || 0,
      errors: Number(row.errors) || 0,
    }));
}

function queryTargets(db, since) {
  return db
    .prepare(
      `SELECT kind, target_type, target_id, target_name, slug,
              COUNT(*) AS requests,
              COALESCE(SUM(bytes), 0) AS bytes,
              COALESCE(SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END), 0) AS errors,
              MAX(created_at) AS last_at
         FROM access_logs
        WHERE created_at >= ? AND ${AI_PROBE_EXCLUDED_CONDITION}
        GROUP BY kind, target_type, target_id, target_name, slug
        ORDER BY requests DESC, bytes DESC
        LIMIT 12`,
    )
    .all(since)
    .map((row) => ({
      kind: row.kind,
      targetType: row.target_type,
      targetId: row.target_id == null ? null : Number(row.target_id),
      targetName: row.target_name,
      slug: row.slug,
      requests: Number(row.requests) || 0,
      bytes: Number(row.bytes) || 0,
      errors: Number(row.errors) || 0,
      lastAt: row.last_at,
    }));
}

function queryVariants(db, since) {
  return db
    .prepare(
      `SELECT kind, variant,
              COUNT(*) AS requests,
              COALESCE(SUM(bytes), 0) AS bytes
         FROM access_logs
        WHERE created_at >= ? AND ${AI_PROBE_EXCLUDED_CONDITION}
        GROUP BY kind, variant
        ORDER BY requests DESC, bytes DESC
        LIMIT 12`,
    )
    .all(since)
    .map((row) => ({
      kind: row.kind,
      variant: row.variant,
      requests: Number(row.requests) || 0,
      bytes: Number(row.bytes) || 0,
    }));
}

function holidayDataRows(describeHolidayCalendar) {
  const holidayCalendar = describeHolidayCalendar();
  const currentHolidayYear = new Date(Date.now() + 8 * 3600_000).getUTCFullYear();
  return (holidayCalendar.remote?.years || [])
    .filter((row) => row.year >= currentHolidayYear && row.year <= currentHolidayYear + 2)
    .map((row) => ({
      year: row.year,
      source: row.source,
      sourceLabel: row.sourceLabel,
      status: row.status,
    }));
}

function buildAiSeries(buckets, aiSeriesRows) {
  const aiByBucket = new Map(aiSeriesRows.map((row) => [row.bucket, row]));
  return buckets.map((bucket) => {
    const row = aiByBucket.get(bucket.key);
    const input = nonNegInt(row?.billable_input_tokens);
    const rawInput = nonNegInt(row?.input_tokens);
    const output = nonNegInt(row?.output_tokens);
    const cacheRead = nonNegInt(row?.cache_read_tokens);
    const cacheWrite = nonNegInt(row?.cache_write_tokens);
    return {
      bucket: bucket.key,
      label: bucket.label,
      input,
      rawInput,
      output,
      cacheRead,
      cacheWrite,
      total: input + output + cacheRead + cacheWrite,
    };
  });
}

function aiTotalsFields(aiTotals) {
  const aiRequests = Number(aiTotals?.requests) || 0;
  const aiStreamRequests = Number(aiTotals?.stream_requests) || 0;
  const aiBillableInput = nonNegInt(aiTotals?.billable_input_tokens);
  const aiOutput = nonNegInt(aiTotals?.output_tokens);
  const aiCacheRead = nonNegInt(aiTotals?.cache_read_tokens);
  const aiCacheWrite = nonNegInt(aiTotals?.cache_write_tokens);
  return {
    requests: aiRequests,
    billableRequests: Number(aiTotals?.billable_requests) || 0,
    countRequests: Number(aiTotals?.count_requests) || 0,
    errors: Number(aiTotals?.errors) || 0,
    tokens: {
      input: nonNegInt(aiTotals?.input_tokens),
      billableInput: aiBillableInput,
      output: aiOutput,
      cacheRead: aiCacheRead,
      cacheWrite: aiCacheWrite,
      total: aiBillableInput + aiOutput + aiCacheRead + aiCacheWrite,
    },
    streamRequests: aiStreamRequests,
    streamRatio: aiRequests ? aiStreamRequests / aiRequests : 0,
    units: {
      characters: nonNegInt(aiTotals?.unit_characters),
      audioSeconds: Math.max(0, Number(aiTotals?.unit_audio_seconds) || 0),
      images: nonNegInt(aiTotals?.unit_images),
      videoSeconds: Math.max(0, Number(aiTotals?.unit_video_seconds) || 0),
      requests: nonNegInt(aiTotals?.unit_requests),
      estimatedRequests: nonNegInt(aiTotals?.unit_estimated_requests),
      costUnknownRequests: nonNegInt(aiTotals?.unit_cost_unknown_requests),
    },
    avgFirstByteMs: Math.round(Number(aiTotals?.avg_first_byte_ms) || 0),
  };
}

function buildAiStats({ db, since, buckets, bucketExpr, describeHolidayCalendar }) {
  const aiTotals = queryAiTotals(db, since);
  const aiModels = queryAiModels(db, since);
  const aiChannels = queryAiChannels(db, since);
  const maps = buildResourceMaps(queryAiResources(db));
  const channelGroups = groupAiChannels(aiChannels, maps);
  const allAiChannelRows = buildAiChannelRows(channelGroups, maps.pricingById);
  const cost = summarizeAiCost(allAiChannelRows);
  const aggregateStats = buildAiAggregateStats(
    queryAiAggregateRows(db, since),
    buildAggregateMaps(queryAggregates(db)),
  );
  const holidayData = holidayDataRows(describeHolidayCalendar);
  const aiAccessChannelRows = allAiChannelRows.map((row) => ({
    channelKey: row.channelKey,
    channel: row.channel,
    model: row.model,
    requests: row.requests,
  }));
  const aiSeries = buildAiSeries(buckets, queryAiSeriesRows(db, bucketExpr, since));
  return {
    ...aiTotalsFields(aiTotals),
    models: aiModels,
    channels: cost.aiChannelRows,
    aggregates: aggregateStats.aggregates,
    unattributedAggregateRequests: aggregateStats.unattributedAggregateRequests,
    accessChannels: aiAccessChannelRows,
    unattributedRequests: cost.unattributedRequests,
    costStatus: cost.aiCostStatus,
    estimatedCost: cost.aiEstimatedCost,
    costPartial: cost.aiCostPartial,
    holidayData,
    series: aiSeries,
  };
}

function computeStats({ db, range, since, now, tz, describeHolidayCalendar }) {
  const buckets = buildBuckets(range, now, tz);
  const totals = queryTotals(db, since);
  const bucketExpr = bucketExpression(range, tz);
  const series = querySeries(db, buckets, bucketExpr, since);
  const kinds = queryKinds(db, since);
  const targets = queryTargets(db, since);
  const variants = queryVariants(db, since);
  const ai = buildAiStats({ db, since, buckets, bucketExpr, describeHolidayCalendar });
  return {
    range,
    since,
    totals: {
      requests: Number(totals?.requests) || 0,
      bytes: Number(totals?.bytes) || 0,
      errors: Number(totals?.errors) || 0,
      targets: Number(totals?.targets) || 0,
      aiRequests: Number(totals?.ai_requests) || 0,
    },
    series,
    kinds,
    targets,
    variants,
    ai,
  };
}

/**
 * @param {object} deps
 * @param {object} deps.db 3.0 / 旧库连接
 * @param {() => object} deps.describeHolidayCalendar 节假日描述（3.0 路由注入 3.0 实例）
 * @param {boolean} [deps.cacheEnabled] 是否启用进程内统计缓存；3.0 路由传 false
 */
export function createTrafficStatsService(deps) {
  const { db, describeHolidayCalendar, cacheEnabled = false, now = () => Date.now() } = deps;
  const cache = cacheEnabled ? createStatsCache() : null;

  function computeTrafficStats({ range: rawRange, now: inputNow, tzMinutes } = {}) {
    const nowMs = inputNow === undefined ? now() : inputNow;
    const range = normalizeRange(rawRange, TRAFFIC_RANGES, '24h');
    const tz = normalizeTzMinutes(tzMinutes);
    const since = windowStart(range, nowMs, tz).toISOString();
    const run = () => computeStats({ db, range, since, now: nowMs, tz, describeHolidayCalendar });
    if (!cache) return run();
    const key = JSON.stringify([range, tz, since]);
    const cached = cache.read(key, Date.now());
    if (cached) return cached;
    const stats = run();
    cache.write(key, stats, Date.now());
    return stats;
  }

  return {
    computeTrafficStats,
    cacheInfo: () => (cache ? cache.info() : { ttlMs: 0, maxEntries: 0, size: 0 }),
    clearCache: () => cache?.clear(),
  };
}
