/*
 * 流量统计 3.0 服务（B3a 参数化）：查询 SQL、分桶与汇总字段只有这一份实现。
 * 旧门面 index.js 用旧 db/节假日缓存绑定默认实例；3.0 路由用 initDb 连接，
 * 缓存按 cacheEnabled 启用；b3a-services 传 true（10 秒 TTL 只影响统计页刷新）。
 *
 * 本文件不 import 旧 src/db.js、src/logs.js、src/settings.js、src/holiday-fetch.js。
 */
import type { PlatformDatabase } from '../../../types/db.js';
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

/* 统计查询的 SQL 行形状：数值/计数列由 SQL 聚合得出，读取方继续用 Number 归一。 */
interface TrafficTotalsRow {
  requests?: unknown;
  bytes?: unknown;
  errors?: unknown;
  targets?: unknown;
  ai_requests?: unknown;
}

interface SeriesSqlRow {
  bucket?: string | null;
  requests?: unknown;
  bytes?: unknown;
  errors?: unknown;
}

interface KindSqlRow {
  kind?: string | null;
  requests?: unknown;
  bytes?: unknown;
  errors?: unknown;
}

interface TargetSqlRow {
  kind?: string | null;
  target_type?: string | null;
  target_id?: unknown;
  target_name?: string | null;
  slug?: string | null;
  requests?: unknown;
  bytes?: unknown;
  errors?: unknown;
  last_at?: string | null;
}

interface VariantSqlRow {
  kind?: string | null;
  variant?: string | null;
  requests?: unknown;
  bytes?: unknown;
}

/* 节假日描述里流量统计只读取 remote.years 的年度状态。 */
interface HolidayCalendarYear {
  year: number;
  source?: unknown;
  sourceLabel?: unknown;
  status?: unknown;
}

interface HolidayCalendarDescription {
  remote?: { years?: ReadonlyArray<HolidayCalendarYear> } | null;
}

interface StatsBucket {
  key: string;
  label: string;
}

type AiSeriesRow = ReturnType<typeof queryAiSeriesRows>[number];

interface StatsCacheEntry<T> {
  expiresAt: number;
  value: T;
}

function createStatsCache<T>() {
  const statsCache = new Map<string, StatsCacheEntry<T>>();
  return {
    info: () => ({
      ttlMs: STATS_CACHE_TTL_MS,
      maxEntries: STATS_CACHE_MAX_ENTRIES,
      size: statsCache.size,
    }),
    clear: () => statsCache.clear(),
    read(key: string, nowMs: number): T | null {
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
    write(key: string, value: T, nowMs: number): void {
      statsCache.delete(key);
      statsCache.set(key, {
        expiresAt: nowMs + STATS_CACHE_TTL_MS,
        value: structuredClone(value),
      });
      while (statsCache.size > STATS_CACHE_MAX_ENTRIES) {
        const oldest = statsCache.keys().next().value;
        if (oldest === undefined) break;
        statsCache.delete(oldest);
      }
    },
  };
}

function queryTotals(db: PlatformDatabase, since: string): TrafficTotalsRow {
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
    .get(since) as TrafficTotalsRow; // SQL 聚合行形状（列名见上方 SELECT）
}

function querySeries(
  db: PlatformDatabase,
  buckets: ReadonlyArray<StatsBucket>,
  bucketExpr: string,
  since: string,
) {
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
    .all(since) as SeriesSqlRow[]; // SQL 列形状（bucket/requests/bytes/errors）
  const byBucket = new Map<string | null | undefined, SeriesSqlRow>(
    seriesRows.map((row): [string | null | undefined, SeriesSqlRow] => [row.bucket, row]),
  );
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

function queryKinds(db: PlatformDatabase, since: string) {
  return (
    (
      db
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
        // SQL 列形状（kind/requests/bytes/errors）。
        .all(since) as KindSqlRow[]
    ).map((row) => ({
      kind: row.kind,
      requests: Number(row.requests) || 0,
      bytes: Number(row.bytes) || 0,
      errors: Number(row.errors) || 0,
    }))
  );
}

function queryTargets(db: PlatformDatabase, since: string) {
  return (
    (
      db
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
        // SQL 列形状（列名见上方 SELECT）。
        .all(since) as TargetSqlRow[]
    ).map((row) => ({
      kind: row.kind,
      targetType: row.target_type,
      targetId: row.target_id == null ? null : Number(row.target_id),
      targetName: row.target_name,
      slug: row.slug,
      requests: Number(row.requests) || 0,
      bytes: Number(row.bytes) || 0,
      errors: Number(row.errors) || 0,
      lastAt: row.last_at,
    }))
  );
}

function queryVariants(db: PlatformDatabase, since: string) {
  return (
    (
      db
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
        // SQL 列形状（kind/variant/requests/bytes）。
        .all(since) as VariantSqlRow[]
    ).map((row) => ({
      kind: row.kind,
      variant: row.variant,
      requests: Number(row.requests) || 0,
      bytes: Number(row.bytes) || 0,
    }))
  );
}

function holidayDataRows(describeHolidayCalendar: () => HolidayCalendarDescription) {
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

function buildAiSeries(
  buckets: ReadonlyArray<StatsBucket>,
  aiSeriesRows: ReadonlyArray<AiSeriesRow>,
) {
  const aiByBucket = new Map<string | null | undefined, AiSeriesRow>(
    aiSeriesRows.map((row): [string | null | undefined, AiSeriesRow] => [row.bucket, row]),
  );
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

function aiTotalsFields(aiTotals: ReturnType<typeof queryAiTotals>) {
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

interface BuildAiStatsInput {
  db: PlatformDatabase;
  since: string;
  buckets: ReadonlyArray<StatsBucket>;
  bucketExpr: string;
  describeHolidayCalendar: () => HolidayCalendarDescription;
}

function buildAiStats({
  db,
  since,
  buckets,
  bucketExpr,
  describeHolidayCalendar,
}: BuildAiStatsInput) {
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

interface ComputeStatsInput {
  db: PlatformDatabase;
  range: string;
  since: string;
  now: number;
  tz: number;
  describeHolidayCalendar: () => HolidayCalendarDescription;
}

function computeStats({ db, range, since, now, tz, describeHolidayCalendar }: ComputeStatsInput) {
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

interface TrafficStatsQuery {
  range?: unknown;
  now?: number;
  tzMinutes?: unknown;
}

interface TrafficStatsServiceDeps {
  db: PlatformDatabase;
  describeHolidayCalendar: () => HolidayCalendarDescription;
  cacheEnabled?: boolean;
  now?: () => number;
}

/*
 * 统计服务工厂：describeHolidayCalendar 由 3.0 路由注入 3.0 节假日实例；
 * 缓存按 cacheEnabled 启用（默认 false），b3a-services 传 true，
 * 10 秒 TTL 只影响统计页刷新，不改变落库数据。
 */
export function createTrafficStatsService(deps: TrafficStatsServiceDeps) {
  const { db, describeHolidayCalendar, cacheEnabled = false, now = () => Date.now() } = deps;
  const cache = cacheEnabled ? createStatsCache<ReturnType<typeof computeStats>>() : null;

  function computeTrafficStats({
    range: rawRange,
    now: inputNow,
    tzMinutes,
  }: TrafficStatsQuery = {}) {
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
