/*
 * 流量统计（GET /api/stats/traffic 的唯一实现，S4-1 自 src/logs.js 拆出）。
 *
 * 本目录不 import src/logs.js：访问日志队列的 flushAccessLogs() 由 logs.js 的
 * getTrafficStats 薄包装在调用 computeTrafficStats 之前执行，避免导入环。
 * 只读查询，不写库；返回结构（含字段顺序）与拆分前逐字节一致。
 */
import { db } from '../../../db.js';
import { describeHolidayCalendar } from '../../holidays/service.js';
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

/*
 * S6-Opt-3：统计页的 10 条全窗口聚合结果做进程内短 TTL 缓存。
 * - 默认开启；只有 String(process.env.SUB_DECK_STATS_CACHE) === '0' 才关闭（每次调用实时读取）。
 * - 键 = 规范化 range + tz + 窗口起点 since；不含请求级数据（IP/UA/Cookie/session）。
 * - 错误不缓存（computeStats 抛错时不会写 Map）；条目数硬上限，过期即删。
 * - 命中只返回深克隆，避免同一个可变对象跨请求共享；调用方 getTrafficStats 仍先 flushAccessLogs。
 */
const STATS_CACHE_TTL_MS = 10_000;
const STATS_CACHE_MAX_ENTRIES = 32;
const statsCache = new Map();

function statsCacheEnabled() {
  return String(process.env.SUB_DECK_STATS_CACHE) !== '0';
}

export function trafficStatsCacheInfo() {
  return {
    ttlMs: STATS_CACHE_TTL_MS,
    maxEntries: STATS_CACHE_MAX_ENTRIES,
    size: statsCache.size,
    enabled: statsCacheEnabled(),
  };
}

export function clearTrafficStatsCache() {
  statsCache.clear();
}

function readCachedStats(key, nowMs) {
  const entry = statsCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= nowMs) {
    statsCache.delete(key);
    return null;
  }
  // 命中后移到队尾，淘汰时优先删除最久未使用的条目。
  statsCache.delete(key);
  statsCache.set(key, entry);
  return structuredClone(entry.value);
}

function writeCachedStats(key, value, nowMs) {
  statsCache.delete(key);
  statsCache.set(key, { expiresAt: nowMs + STATS_CACHE_TTL_MS, value: structuredClone(value) });
  while (statsCache.size > STATS_CACHE_MAX_ENTRIES) {
    statsCache.delete(statsCache.keys().next().value);
  }
}

function queryTotals(since) {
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

function querySeries(buckets, bucketExpr, since) {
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

function queryKinds(since) {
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

function queryTargets(since) {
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

function queryVariants(since) {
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

/* 节假日数据覆盖：当前北京年起 3 年（年份读真实时钟，与拆分前一致）。 */
function holidayDataRows() {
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

/*
 * AI Token 消耗趋势（1.13.1，1.30.0 第 16 组调整）：与上方图表同一窗口、
 * 同一时区分桶，口径与 aiTotals 一致——排除 count_tokens 行。柱高改为
 * 「输入（非缓存）+ 输出 + 缓存读取 + 缓存写入」四项之和，并保留原始输入
 * rawInput 供明细辅助展示。缓存读取 / 写入单列，不重复计入输入。
 */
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

/*
 * ai 对象的汇总段（requests … avgFirstByteMs），字段顺序即返回顺序。
 * ai.tokens（1.30.0 第 16 组）：input 仍是原始输入，语义不变；
 * billableInput 是非缓存输入；total 是四项之和，供统计页五张卡片与趋势
 * 头部汇总使用，前端不得用 input 重算，避免 OpenAI 缓存命中重复计数。
 */
function aiTotalsFields(aiTotals) {
  const aiRequests = Number(aiTotals?.requests) || 0;
  const aiStreamRequests = Number(aiTotals?.stream_requests) || 0;
  const aiBillableInput = nonNegInt(aiTotals?.billable_input_tokens);
  const aiOutput = nonNegInt(aiTotals?.output_tokens);
  const aiCacheRead = nonNegInt(aiTotals?.cache_read_tokens);
  const aiCacheWrite = nonNegInt(aiTotals?.cache_write_tokens);
  return {
    requests: aiRequests,
    /* 计费请求数：成功完成的推理 POST，口径见 AI_BILLABLE_REQUESTS_EXPR。 */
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
    /* 非对话单位用量（1.33.0 P2）：字符 / 音频秒 / 图片 / 视频秒与估算/未知计数。 */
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

/* AI 段：查询顺序与拆分前一致（汇总 → 模型 → 渠道 → 资源 → 费用 → 节假日 → 趋势）。 */
function buildAiStats({ since, buckets, bucketExpr }) {
  const aiTotals = queryAiTotals(since);
  const aiModels = queryAiModels(since);
  const aiChannels = queryAiChannels(since);
  const maps = buildResourceMaps(queryAiResources());
  const channelGroups = groupAiChannels(aiChannels, maps);
  const allAiChannelRows = buildAiChannelRows(channelGroups, maps.pricingById);
  const cost = summarizeAiCost(allAiChannelRows);
  /* 聚合维度明细（2026-12-01）：同窗口同条件，归一与费用口径见 ai-aggregates.js。 */
  const aggregateStats = buildAiAggregateStats(
    queryAiAggregateRows(since),
    buildAggregateMaps(queryAggregates()),
  );
  const holidayData = holidayDataRows();
  const aiAccessChannelRows = allAiChannelRows.map((row) => ({
    channelKey: row.channelKey,
    channel: row.channel,
    model: row.model,
    requests: row.requests,
  }));
  const aiSeries = buildAiSeries(buckets, queryAiSeriesRows(bucketExpr, since));
  return {
    ...aiTotalsFields(aiTotals),
    models: aiModels,
    channels: cost.aiChannelRows,
    /* 按聚合维度的明细（恒为数组）与未归属请求数（恒为数字），只加不改。 */
    aggregates: aggregateStats.aggregates,
    unattributedAggregateRequests: aggregateStats.unattributedAggregateRequests,
    /* 访问日志筛选用的未过滤渠道来源（1.26.0），仍包含「未记录渠道」。 */
    accessChannels: aiAccessChannelRows,
    unattributedRequests: cost.unattributedRequests,
    costStatus: cost.aiCostStatus,
    estimatedCost: cost.aiEstimatedCost,
    costPartial: cost.aiCostPartial,
    holidayData,
    series: aiSeries,
  };
}

/** 调用方需先 flushAccessLogs()（见 src/logs.js getTrafficStats）。 */
export function computeTrafficStats({ range: rawRange, now, tzMinutes }) {
  const range = normalizeRange(rawRange, TRAFFIC_RANGES, '24h');
  const tz = normalizeTzMinutes(tzMinutes);
  // 总量与图表使用同一个窗口，避免边界上的请求只计入总量却不显示在图表里。
  const since = windowStart(range, now, tz).toISOString();
  if (!statsCacheEnabled()) return computeStats({ range, since, now, tz });
  const key = JSON.stringify([range, tz, since]);
  const nowMs = Date.now();
  const cached = readCachedStats(key, nowMs);
  if (cached) return cached;
  const stats = computeStats({ range, since, now, tz });
  writeCachedStats(key, stats, nowMs);
  return stats;
}

function computeStats({ range, since, now, tz }) {
  const buckets = buildBuckets(range, now, tz);
  const totals = queryTotals(since);
  const bucketExpr = bucketExpression(range, tz);
  const series = querySeries(buckets, bucketExpr, since);
  const kinds = queryKinds(since);
  const targets = queryTargets(since);
  const variants = queryVariants(since);
  const ai = buildAiStats({ since, buckets, bucketExpr });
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
