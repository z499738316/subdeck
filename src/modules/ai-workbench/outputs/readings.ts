/*
 * 看板组件只读读数（Phase 3 批次 2，R26 / AC-07 / AC-08）：
 * - 6 个受控指标键映射到预定义 SQL 聚合（access_logs 访问日志；AI 类取 AI 访问行，
 *   费用取日志中的费用定格值）；不以采样表为数据源；不开放任意 SQL / 表达式；
 * - 4 个窗口 × 分桶：1h→5m×12、24h→1h×24、7d→6h×28、30d→1d×30（本地时间对齐）；
 * - 保留期（log_retention_days，默认 90 天）盖不住的桶标缺失（value:null），不画 0；
 *   保留期内空桶为真实 0；整个窗口无数据返回空序列 + 空数据标记 + 覆盖说明（200）；
 * - 按 SQL GROUP BY 聚合（桶序号绑定参数），不载入原始行。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { AI_PROBE_EXCLUDED_CONDITION } from '../../../shared/access-log-stats.js';
import {
  OUTPUT_METRIC_KEYS,
  OUTPUT_WIDGET_RANGE_DEFAULT,
  OUTPUT_WIDGET_RANGES,
  type OutputMetricKey,
} from './constants.js';
import { formatLocal, readingsBucketsOf, type ReadingsRange } from './windows.js';
import { AI_COST_VALUE_EXPR, logRetentionDaysOf } from './report-data.js';
import { getOutputRow } from './store.js';

const DAY_MS = 24 * 60 * 60_000;

export interface ReadingsPoint {
  at: number;
  /** 数值；null = 该桶落在保留期之外（缺数据，不是 0）。 */
  value: number | null;
}

export interface ReadingsSummary {
  total: number;
  peak: number;
  trough: number;
}

export interface ReadingsMetricSeries {
  key: string;
  points: ReadingsPoint[];
  summary: ReadingsSummary | null;
  missing: boolean;
}

export interface OutputReadingsView {
  outputId: number;
  range: ReadingsRange;
  granularityMs: number;
  generatedAt: number;
  windowStart: number;
  windowEnd: number;
  /** 保留期最早可查时刻（数据覆盖起点）。 */
  coverageStart: number;
  empty: boolean;
  coverageNote: string | null;
  metrics: ReadingsMetricSeries[];
}

interface MetricQuery {
  valueExpr: string;
  aiOnly: boolean;
}

const METRIC_SQL: Readonly<Record<OutputMetricKey, MetricQuery>> = Object.freeze({
  'traffic.requests': { valueExpr: 'COUNT(*)', aiOnly: false },
  'traffic.bytes': { valueExpr: 'COALESCE(SUM(bytes), 0)', aiOnly: false },
  'traffic.errors': {
    valueExpr: 'COALESCE(SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END), 0)',
    aiOnly: false,
  },
  'ai.requests': { valueExpr: 'COUNT(*)', aiOnly: true },
  'ai.errors': {
    valueExpr: 'COALESCE(SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END), 0)',
    aiOnly: true,
  },
  'ai.cost': { valueExpr: `COALESCE(SUM(${AI_COST_VALUE_EXPR}), 0)`, aiOnly: true },
});

function metricValue(
  db: PlatformDatabase,
  key: OutputMetricKey,
  windowStartSec: number,
  stepSec: number,
  fromIso: string,
  toIso: string,
): Map<number, number> {
  const query = METRIC_SQL[key];
  const rows = db
    .prepare(
      `SELECT CAST((CAST(strftime('%s', created_at) AS INTEGER) - ?) / ? AS INTEGER) AS bucket,
              ${query.valueExpr} AS value
         FROM access_logs
        WHERE created_at >= ? AND created_at < ? AND ${AI_PROBE_EXCLUDED_CONDITION}
              ${query.aiOnly ? "AND kind = 'ai'" : ''}
        GROUP BY bucket`,
    )
    .all(windowStartSec, stepSec, fromIso, toIso) as Array<{
    bucket: unknown;
    value: unknown;
  }>;
  const map = new Map<number, number>();
  for (const row of rows) {
    const bucket = Number(row.bucket);
    const value = Number(row.value);
    if (Number.isInteger(bucket) && Number.isFinite(value)) map.set(bucket, value);
  }
  return map;
}

function summarize(points: Array<number | null>): ReadingsSummary | null {
  const values = points.filter((value): value is number => typeof value === 'number');
  if (values.length === 0) return null;
  return {
    total: values.reduce((sum, value) => sum + value, 0),
    peak: Math.max(...values),
    trough: Math.min(...values),
  };
}

function normalizeMetrics(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const keys = raw.filter(
    (key): key is string =>
      typeof key === 'string' && (OUTPUT_METRIC_KEYS as readonly string[]).includes(key),
  );
  return [...new Set(keys)];
}

function normalizeRange(raw: unknown): ReadingsRange {
  return typeof raw === 'string' && (OUTPUT_WIDGET_RANGES as readonly string[]).includes(raw)
    ? (raw as ReadingsRange)
    : OUTPUT_WIDGET_RANGE_DEFAULT;
}

function buildMetricSeries(
  key: string,
  map: Map<number, number>,
  starts: number[],
  coverageStart: number,
  empty: boolean,
): ReadingsMetricSeries {
  if (empty) return { key, points: [], summary: null, missing: true };
  const points: ReadingsPoint[] = starts.map((at, index) => {
    if (at < coverageStart) return { at, value: null };
    return { at, value: map.get(index) ?? 0 };
  });
  const values = points.map((point) => point.value);
  return {
    key,
    points,
    summary: summarize(values),
    missing: values.some((value) => value === null),
  };
}

function readingsInputs(definitionText: string): { keys: string[]; range: ReadingsRange } {
  let definition: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(definitionText) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      definition = parsed as Record<string, unknown>;
    }
  } catch {
    /* 定义损坏按空指标处理 */
  }
  return { keys: normalizeMetrics(definition.metrics), range: normalizeRange(definition.range) };
}

function queryAllMetrics(
  db: PlatformDatabase,
  keys: string[],
  buckets: ReturnType<typeof readingsBucketsOf>,
  effectiveStartMs: number,
  skip: boolean,
): { queries: Map<string, Map<number, number>>; hasAnyRow: boolean } {
  const queries = new Map<string, Map<number, number>>();
  let hasAnyRow = false;
  if (skip) return { queries, hasAnyRow };
  const windowStartSec = Math.floor(buckets.windowStart / 1000);
  const stepSec = Math.floor(buckets.stepMs / 1000);
  const fromIso = new Date(effectiveStartMs).toISOString();
  const toIso = new Date(buckets.windowEnd).toISOString();
  for (const key of keys) {
    const map = metricValue(db, key as OutputMetricKey, windowStartSec, stepSec, fromIso, toIso);
    queries.set(key, map);
    for (const value of map.values()) if (value > 0) hasAnyRow = true;
  }
  return { queries, hasAnyRow };
}

/** 计算单个 widget 的读数视图；调用方保证行存在且 type='widget'。 */
export function computeReadings(
  db: PlatformDatabase,
  row: { id: number; definition: string },
  now: number,
): OutputReadingsView {
  const { keys, range } = readingsInputs(row.definition);
  const buckets = readingsBucketsOf(range, now);
  const retentionDays = logRetentionDaysOf(db);
  const coverageStart = now - retentionDays * DAY_MS;
  const windowBeforeRetention = buckets.windowEnd <= coverageStart;
  const partial = !windowBeforeRetention && buckets.windowStart < coverageStart;
  const effectiveStartMs = Math.max(buckets.windowStart, coverageStart);
  const { queries, hasAnyRow } = queryAllMetrics(
    db,
    keys,
    buckets,
    effectiveStartMs,
    windowBeforeRetention,
  );
  const empty = windowBeforeRetention || !hasAnyRow;
  const coverageNote = windowBeforeRetention
    ? `本期无数据（数据保留期为最近 ${retentionDays} 天）`
    : partial
      ? `数据仅覆盖 ${formatLocal(effectiveStartMs)} 至 ${formatLocal(buckets.windowEnd)}`
      : empty
        ? '窗口内无数据'
        : null;
  const metrics = keys.map((key) =>
    buildMetricSeries(key, queries.get(key) ?? new Map(), buckets.starts, coverageStart, empty),
  );
  return {
    outputId: row.id,
    range,
    granularityMs: buckets.stepMs,
    generatedAt: now,
    windowStart: buckets.windowStart,
    windowEnd: buckets.windowEnd,
    coverageStart,
    empty,
    coverageNote,
    metrics,
  };
}

export type ReadingsLookup =
  { ok: true; view: OutputReadingsView } | { ok: false; reason: 'not_found' | 'wrong_type' };

/** 服务层入口：只读、无副作用（总开关与启停状态不影响查询）。 */
export function getOutputReadingsView(
  db: PlatformDatabase,
  id: number,
  now = Date.now(),
): ReadingsLookup {
  const row = getOutputRow(db, id);
  if (!row) return { ok: false, reason: 'not_found' };
  if (row.type !== 'widget') return { ok: false, reason: 'wrong_type' };
  return { ok: true, view: computeReadings(db, { id: row.id, definition: row.definition }, now) };
}
